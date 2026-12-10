-- Applied to main; historical migration. Do not re-run blindly.
-- Empty private tables only; no staging credentials, challenges, or reservation rows copied.
-- Existing password triggers and backend auth flows unchanged.
SET LOCAL lock_timeout = '5s';
CREATE SCHEMA jcn_auth_private;
CREATE SCHEMA jcn_order_private;
REVOKE ALL ON SCHEMA jcn_auth_private,jcn_order_private FROM PUBLIC,anon,authenticated,service_role;
GRANT USAGE ON SCHEMA jcn_auth_private,jcn_order_private TO service_role;
CREATE TABLE jcn_auth_private.challenges (
 scope text NOT NULL, key text NOT NULL, digest text NOT NULL, context jsonb NOT NULL,
 expires_at timestamptz NOT NULL, attempts integer NOT NULL DEFAULT 0,
 PRIMARY KEY (scope,key)
);
CREATE TABLE jcn_auth_private.rate_limits (
 key text PRIMARY KEY, expires_at timestamptz NOT NULL, attempts integer NOT NULL
);
CREATE INDEX challenges_expires_at_idx ON jcn_auth_private.challenges(expires_at);
CREATE INDEX rate_limits_expires_at_idx ON jcn_auth_private.rate_limits(expires_at);
CREATE TABLE jcn_order_private.stock_reservations (
 order_id uuid PRIMARY KEY REFERENCES public.orders(id) ON DELETE RESTRICT,
 customer_id uuid NOT NULL, request_id uuid NOT NULL, fingerprint text NOT NULL,
 items jsonb NOT NULL CHECK (jsonb_typeof(items)='array' AND jsonb_array_length(items)>0),
 payment_expires_at timestamptz, ended_at timestamptz, end_action text,
 UNIQUE (customer_id,request_id),
 CHECK ((ended_at IS NULL AND end_action IS NULL) OR (ended_at IS NOT NULL AND end_action IS NOT NULL AND end_action IN ('cancel','payment-failed','payment-expired')))
);
CREATE INDEX stock_reservations_due_idx ON jcn_order_private.stock_reservations(payment_expires_at) WHERE ended_at IS NULL AND payment_expires_at IS NOT NULL;
ALTER TABLE jcn_auth_private.challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE jcn_auth_private.rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE jcn_order_private.stock_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE jcn_auth_private.challenges,jcn_auth_private.rate_limits,jcn_order_private.stock_reservations FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE jcn_auth_private.challenges,jcn_auth_private.rate_limits TO service_role;
GRANT SELECT,INSERT,UPDATE ON TABLE jcn_order_private.stock_reservations TO service_role;

CREATE FUNCTION public.jcn_auth_challenge(p_scope text, p_key text, p_action text, p_digest text, p_context jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  challenge jcn_auth_private.challenges%rowtype;
begin
  if p_action = 'issue' then
    delete from jcn_auth_private.challenges where (scope, key) in (
      select scope, key from jcn_auth_private.challenges where expires_at <= clock_timestamp()
        order by expires_at limit 50 for update skip locked
    );
    insert into jcn_auth_private.challenges as saved (scope, key, digest, context, expires_at)
      values (p_scope, p_key, p_digest, p_context, clock_timestamp() + interval '5 minutes')
      on conflict (scope, key) do update set digest = excluded.digest, context = excluded.context,
        expires_at = excluded.expires_at, attempts = 0
        where saved.expires_at <= clock_timestamp() + interval '4 minutes 30 seconds';
    if found then return '{}'::jsonb; end if;
    return null;
  end if;
  if p_action = 'discard' then
    delete from jcn_auth_private.challenges where scope = p_scope and key = p_key and digest = p_digest;
    return null;
  end if;
  select * into challenge from jcn_auth_private.challenges where scope = p_scope and key = p_key for update;
  if not found or challenge.expires_at <= clock_timestamp() then return null; end if;
  if p_action = 'peek' then return challenge.context; end if;
  if p_action not in ('verify', 'consume') or challenge.attempts >= 5 then return null; end if;
  if challenge.digest is distinct from p_digest or (p_context is not null and challenge.context <> p_context) then
    update jcn_auth_private.challenges set attempts = attempts + 1 where scope = p_scope and key = p_key;
    return null;
  end if;
  if p_action = 'consume' then
    delete from jcn_auth_private.challenges where scope = p_scope and key = p_key;
  end if;
  return challenge.context;
end $function$;
REVOKE ALL ON FUNCTION public.jcn_auth_challenge(p_scope text, p_key text, p_action text, p_digest text, p_context jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_auth_challenge(p_scope text, p_key text, p_action text, p_digest text, p_context jsonb) TO service_role;

CREATE FUNCTION public.jcn_auth_rate_limit(p_key text, p_limit integer, p_window_seconds integer)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare checked_at timestamptz := clock_timestamp();
begin
  delete from jcn_auth_private.rate_limits where key in (
    select key from jcn_auth_private.rate_limits where expires_at <= checked_at
      order by expires_at limit 50 for update skip locked
  );
  insert into jcn_auth_private.rate_limits as limit_row (key, expires_at, attempts)
    values (p_key, checked_at + make_interval(secs => p_window_seconds), 1)
    on conflict (key) do update set
      expires_at = case when limit_row.expires_at <= clock_timestamp() then excluded.expires_at else limit_row.expires_at end,
      attempts = case when limit_row.expires_at <= clock_timestamp() then 1 else limit_row.attempts + 1 end
      where limit_row.expires_at <= clock_timestamp() or limit_row.attempts < p_limit;
  return found;
end $function$;
REVOKE ALL ON FUNCTION public.jcn_auth_rate_limit(p_key text, p_limit integer, p_window_seconds integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_auth_rate_limit(p_key text, p_limit integer, p_window_seconds integer) TO service_role;
