-- REVIEW ONLY. Rehearse on a fresh isolated PostgreSQL cluster.
-- Each accepted attempt consumes one daily slot, including failures and uncertain outcomes.
BEGIN;
CREATE SCHEMA IF NOT EXISTS jcn_ai_private;
REVOKE ALL ON SCHEMA jcn_ai_private FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS jcn_ai_private.generations (
  customer_id uuid NOT NULL,
  request_id uuid NOT NULL,
  usage_day date NOT NULL,
  reserved_at timestamptz NOT NULL,
  finished_at timestamptz,
  PRIMARY KEY (customer_id, request_id)
);
CREATE INDEX IF NOT EXISTS generations_usage_day_idx
  ON jcn_ai_private.generations (usage_day, customer_id);
CREATE INDEX IF NOT EXISTS generations_active_idx
  ON jcn_ai_private.generations (customer_id, reserved_at) WHERE finished_at IS NULL;
ALTER TABLE jcn_ai_private.generations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON jcn_ai_private.generations FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.jcn_ai_reserve_v1(
  p_customer uuid, p_request uuid, p_customer_limit integer, p_global_limit integer
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  started timestamptz;
  today date;
  customer_count bigint;
  global_count bigint;
BEGIN
  IF p_customer IS NULL OR p_request IS NULL OR p_customer_limit IS NULL OR p_global_limit IS NULL
     OR p_customer_limit NOT BETWEEN 1 AND 100 OR p_global_limit NOT BETWEEN 1 AND 1000
     OR current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Invalid reservation';
  END IF;
  -- Serialize the daily count and insert across workers. Release before calling the provider.
  PERFORM pg_catalog.pg_advisory_xact_lock(52195, 2);
  started := clock_timestamp();
  today := (started AT TIME ZONE 'Asia/Manila')::date;
  IF EXISTS (SELECT FROM jcn_ai_private.generations
             WHERE customer_id = p_customer AND request_id = p_request) THEN
    RETURN 'duplicate';
  END IF;
  IF EXISTS (SELECT FROM jcn_ai_private.generations WHERE customer_id = p_customer
             AND finished_at IS NULL AND reserved_at > started - interval '3 minutes') THEN
    RETURN 'busy';
  END IF;
  SELECT count(*), count(*) FILTER (WHERE customer_id = p_customer)
    INTO global_count, customer_count FROM jcn_ai_private.generations WHERE usage_day = today;
  IF customer_count >= p_customer_limit OR global_count >= p_global_limit THEN
    RETURN 'quota_exceeded';
  END IF;
  INSERT INTO jcn_ai_private.generations (customer_id, request_id, usage_day, reserved_at)
    VALUES (p_customer, p_request, today, started);
  RETURN 'reserved';
END;
$$;

CREATE OR REPLACE FUNCTION public.jcn_ai_finish_v1(p_customer uuid, p_request uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  UPDATE jcn_ai_private.generations SET finished_at = clock_timestamp()
    WHERE customer_id = p_customer AND request_id = p_request AND finished_at IS NULL;
$$;
REVOKE ALL ON FUNCTION public.jcn_ai_reserve_v1(uuid, uuid, integer, integer),
                       public.jcn_ai_finish_v1(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_ai_reserve_v1(uuid, uuid, integer, integer),
                          public.jcn_ai_finish_v1(uuid, uuid) TO service_role;
COMMIT;
