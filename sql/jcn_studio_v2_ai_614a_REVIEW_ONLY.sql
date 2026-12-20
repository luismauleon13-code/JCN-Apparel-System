-- Step 6.14A. Standalone upgrade for a fresh database or the original v1 review schema.
-- Requires separate approval. Historical reservations retain conservative holds.
BEGIN;
CREATE SCHEMA IF NOT EXISTS jcn_ai_private;
REVOKE ALL ON SCHEMA jcn_ai_private FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE IF NOT EXISTS jcn_ai_private.generations (
  customer_id uuid NOT NULL, request_id uuid NOT NULL, usage_day date NOT NULL,
  reserved_at timestamptz NOT NULL, finished_at timestamptz,
  PRIMARY KEY (customer_id,request_id)
);
ALTER TABLE jcn_ai_private.generations
  ADD COLUMN IF NOT EXISTS outcome text NOT NULL DEFAULT 'legacy'
    CHECK (outcome IN ('legacy','reserved','delivered','rejected','uncertain','invalid','cancelled')),
  ADD COLUMN IF NOT EXISTS estimate_micros integer NOT NULL DEFAULT 100000 CHECK (estimate_micros >= 0),
  ADD COLUMN IF NOT EXISTS owner_trial boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS generations_usage_day_idx ON jcn_ai_private.generations (usage_day,customer_id);
CREATE INDEX IF NOT EXISTS generations_reserved_idx ON jcn_ai_private.generations (reserved_at DESC);
CREATE TABLE IF NOT EXISTS jcn_ai_private.settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  enabled boolean NOT NULL DEFAULT false,
  customer_limit integer CHECK(customer_limit BETWEEN 1 AND 100),
  global_limit integer CHECK(global_limit BETWEEN 1 AND 1000),
  budget_cents integer NOT NULL DEFAULT 0 CHECK(budget_cents BETWEEN 0 AND 10000000),
  changed_by uuid, changed_at timestamptz
);
INSERT INTO jcn_ai_private.settings(singleton) VALUES(true) ON CONFLICT DO NOTHING;
ALTER TABLE jcn_ai_private.generations ENABLE ROW LEVEL SECURITY;
ALTER TABLE jcn_ai_private.settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON jcn_ai_private.settings,jcn_ai_private.generations FROM PUBLIC,anon,authenticated,service_role;
-- Previous servers must fail closed instead of reserving outside the budget.
DO $block$
BEGIN
  IF to_regprocedure('public.jcn_ai_reserve_v1(uuid,uuid,integer,integer)') IS NOT NULL THEN
    REVOKE EXECUTE ON FUNCTION public.jcn_ai_reserve_v1(uuid,uuid,integer,integer) FROM service_role;
  END IF;
  IF to_regprocedure('public.jcn_ai_finish_v1(uuid,uuid)') IS NOT NULL THEN
    REVOKE EXECUTE ON FUNCTION public.jcn_ai_finish_v1(uuid,uuid) FROM service_role;
  END IF;
END $block$;

-- Only the trusted backend supplies identity, access mode and environment defaults.
CREATE OR REPLACE FUNCTION public.jcn_ai_meter_v2(
  p_action text, p_customer uuid, p_request uuid, p_customer_limit integer,
  p_global_limit integer, p_owner uuid, p_trial_cap integer, p_options jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  cfg jcn_ai_private.settings%ROWTYPE;
  stamp timestamptz;
  today date;
  month_start date;
  used bigint;
  held bigint;
  daily bigint;
  spent bigint;
  trial_count bigint;
  reason text;
  result jsonb;
  price constant integer := 100000; -- USD microdollars, $0.10 conservative hold per Flare low square
  state text;
  billed integer;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR
    p_action IS NULL OR p_action NOT IN ('status','reserve','settle','admin','configure') OR
    p_customer IS NULL OR p_customer_limit IS NULL OR p_global_limit IS NULL OR
    p_customer_limit NOT BETWEEN 1 AND 100 OR p_global_limit NOT BETWEEN 1 AND 1000 OR
    p_trial_cap IS NULL OR p_trial_cap NOT BETWEEN 0 AND 10 OR
    (p_action IN ('reserve','settle') AND p_request IS NULL) THEN
    RAISE EXCEPTION 'Invalid usage request';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(52195,2);
  stamp := clock_timestamp();
  today := (stamp AT TIME ZONE 'Asia/Manila')::date;
  month_start := date_trunc('month',today::timestamp)::date;
  IF p_action='configure' THEN
    IF jsonb_typeof(p_options->'enabled') IS DISTINCT FROM 'boolean'
       OR p_options->>'customerLimit' IS NULL OR p_options->>'globalLimit' IS NULL
       OR p_options->>'budgetCents' IS NULL THEN RAISE EXCEPTION 'Invalid settings'; END IF;
    UPDATE jcn_ai_private.settings SET enabled=(p_options->>'enabled')::boolean,
      customer_limit=(p_options->>'customerLimit')::integer, global_limit=(p_options->>'globalLimit')::integer,
      budget_cents=(p_options->>'budgetCents')::integer,changed_by=p_customer,changed_at=stamp WHERE singleton;
  END IF;
  SELECT * INTO STRICT cfg FROM jcn_ai_private.settings WHERE singleton;
  cfg.customer_limit:=coalesce(cfg.customer_limit,p_customer_limit);
  cfg.global_limit:=coalesce(cfg.global_limit,p_global_limit);

  IF p_action='settle' THEN
    state:=p_options->>'outcome';
    IF state IS NULL OR state NOT IN ('delivered','rejected','uncertain','invalid','cancelled') THEN
      RAISE EXCEPTION 'Invalid settlement';
    END IF;
    billed:=CASE WHEN state IN ('rejected','cancelled') THEN 0
      WHEN state='delivered' THEN coalesce((p_options->>'micros')::integer,price)
      ELSE price END;
    IF billed<0 OR (state='delivered' AND billed=0) THEN RAISE EXCEPTION 'Invalid amount'; END IF;
    UPDATE jcn_ai_private.generations SET outcome=state,estimate_micros=billed,finished_at=stamp
      WHERE customer_id=p_customer AND request_id=p_request AND outcome='reserved';
    IF NOT FOUND AND NOT EXISTS(SELECT 1 FROM jcn_ai_private.generations WHERE customer_id=p_customer
      AND request_id=p_request AND outcome=state) THEN RAISE EXCEPTION 'Unknown or conflicting settlement'; END IF;
  END IF;

  SELECT count(*) FILTER (WHERE customer_id=p_customer AND usage_day=today AND outcome='delivered'),
    count(*) FILTER (WHERE customer_id=p_customer AND usage_day=today AND outcome IN ('reserved','legacy','uncertain')),
    count(*) FILTER (WHERE usage_day=today AND outcome NOT IN ('cancelled','rejected')),
    coalesce(sum(estimate_micros) FILTER (WHERE usage_day>=month_start),0),
    count(*) FILTER (WHERE owner_trial)
  INTO used,held,daily,spent,trial_count FROM jcn_ai_private.generations;
  reason:=CASE
    WHEN NOT cfg.enabled THEN 'paused'
    WHEN p_owner IS NOT NULL AND (p_owner<>p_customer OR trial_count>=p_trial_cap) THEN 'owner_restricted'
    WHEN spent+price>cfg.budget_cents::bigint*10000 THEN 'budget'
    WHEN daily>=cfg.global_limit THEN 'global_limit'
    WHEN used+held>=cfg.customer_limit THEN 'quota_exceeded'
    WHEN EXISTS (SELECT 1 FROM jcn_ai_private.generations WHERE customer_id=p_customer
      AND outcome='reserved' AND reserved_at>stamp-interval '3 minutes') THEN 'busy'
  END;
  IF p_action='reserve' THEN
    IF EXISTS(SELECT 1 FROM jcn_ai_private.generations WHERE customer_id=p_customer AND request_id=p_request)
      THEN RETURN to_jsonb('duplicate'::text); END IF;
    IF reason IS NOT NULL THEN RETURN to_jsonb(reason); END IF;
    INSERT INTO jcn_ai_private.generations(customer_id,request_id,usage_day,reserved_at,outcome,estimate_micros,owner_trial)
      VALUES(p_customer,p_request,today,stamp,'reserved',price,p_owner IS NOT NULL);
    RETURN to_jsonb('reserved'::text);
  END IF;

  IF p_action IN ('admin','configure') THEN
    SELECT jsonb_build_object('enabled',cfg.enabled,'customerLimit',cfg.customer_limit,'globalLimit',cfg.global_limit,
      'budgetCents',cfg.budget_cents,'estimatedMicros',spent,'suspended',spent+price>cfg.budget_cents::bigint*10000,
      'daily',daily,'trials',trial_count,'day',today,'reserveMicros',price,
      'successful',count(*) FILTER (WHERE outcome='delivered'),
      'failed',count(*) FILTER (WHERE outcome IN ('invalid','rejected')),
      'held',count(*) FILTER (WHERE outcome IN ('uncertain','reserved','legacy')),
      'history',coalesce((SELECT jsonb_agg(h ORDER BY h.reserved_at DESC) FROM
        (SELECT reserved_at,finished_at,outcome,estimate_micros,owner_trial,request_id FROM jcn_ai_private.generations
         ORDER BY reserved_at DESC LIMIT 50) h),'[]'::jsonb))
    INTO result FROM jcn_ai_private.generations WHERE usage_day>=month_start;
    RETURN result;
  END IF;
  RETURN jsonb_build_object('limit',cfg.customer_limit,'remaining',greatest(cfg.customer_limit-used-held,0),
    'held',held,'day',today,'reason',reason);
END;
$$;
REVOKE ALL ON FUNCTION public.jcn_ai_meter_v2(text,uuid,uuid,integer,integer,uuid,integer,jsonb)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_ai_meter_v2(text,uuid,uuid,integer,integer,uuid,integer,jsonb) TO service_role;
COMMIT;
