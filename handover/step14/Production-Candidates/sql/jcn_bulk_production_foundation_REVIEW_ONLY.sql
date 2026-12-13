-- JCN Step 14B.5B.2
-- Production migration foundation.
-- REVIEW ONLY: not authorized for main execution.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $preflight$
BEGIN
    IF to_regclass('public.orders') IS NULL
       OR to_regclass('public.customer_users') IS NULL
       OR to_regclass('public.admin_users') IS NULL
       OR to_regclass('public.graphic_design_requests') IS NULL
       OR to_regnamespace('jcn_order_private') IS NULL
    THEN
        RAISE EXCEPTION 'Required JCN schema unavailable';
    END IF;
END
$preflight$;

CREATE TABLE jcn_order_private.bulk_production_configuration (
    singleton boolean PRIMARY KEY DEFAULT true
        CHECK (singleton IS TRUE),

    contract_version integer NOT NULL DEFAULT 1
        CHECK (contract_version = 1),

    environment text NOT NULL DEFAULT 'live'
        CHECK (environment = 'live'),

    currency text NOT NULL DEFAULT 'PHP'
        CHECK (currency = 'PHP'),

    activation_enabled boolean NOT NULL DEFAULT false,

    created_at timestamptz NOT NULL
        DEFAULT statement_timestamp(),

    activated_at timestamptz,

    CHECK (
        activation_enabled IS FALSE
        OR activated_at IS NOT NULL
    )
);

ALTER TABLE
    jcn_order_private.bulk_production_configuration
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
    jcn_order_private.bulk_production_configuration
    FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO
    jcn_order_private.bulk_production_configuration
    (singleton, activation_enabled)
VALUES
    (true, false);

CREATE FUNCTION public.jcn_bulk_production_contract_v1()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
    SELECT jsonb_build_object(
        'version', contract_version,
        'identity', 'jcn-bulk-main-production-v1',
        'environment', environment,
        'currency', currency,
        'ready', false
    )
    FROM jcn_order_private.bulk_production_configuration
    WHERE singleton IS TRUE;
$function$;

REVOKE ALL ON FUNCTION
    public.jcn_bulk_production_contract_v1()
    FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.jcn_bulk_production_contract_v1()
    TO service_role;

-- Activation deliberately unavailable in this foundation.
-- Transaction RPCs and permissions require separate review.

ROLLBACK;