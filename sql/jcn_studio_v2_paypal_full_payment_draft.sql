-- JCN CUSTOMIZED PAYPAL RECOVERY
-- Initial scope: 1-9 customized pieces, full payment.
-- REVIEW ONLY: This script ends with ROLLBACK.

BEGIN;

DO $recovery$
DECLARE
    base_sql text;
    commit_sql text;
    expiry_marker text;
BEGIN

    -- 01. Retrieve exact existing COD implementations.

    base_sql := pg_get_functiondef(
        'public.jcn_studio_v2_create_cod_order_v1(uuid,uuid,integer,uuid,jsonb,jsonb)'::regprocedure
    );

    commit_sql := pg_get_functiondef(
        'public.jcn_studio_v2_commit_cod_v2(uuid,uuid,integer,uuid,jsonb,jsonb,jsonb)'::regprocedure
    );

    -- 02. Reject unexpected database source changes.

    IF md5(base_sql) <>
        'ebec591718f1e537ceb7b8f242c791de'
    THEN
        RAISE EXCEPTION 'Base COD source changed';
    END IF;

    IF md5(commit_sql) <>
        '739e17690b57342bb142c02c70ea60a1'
    THEN
        RAISE EXCEPTION 'Commit COD source changed';
    END IF;

    -- 03. Create a separate PayPal implementation.
    -- Never replace the original COD functions.

    base_sql := replace(
        base_sql,
        'CREATE OR REPLACE FUNCTION',
        'CREATE FUNCTION'
    );

    base_sql := replace(
        base_sql,
        'jcn_studio_v2_create_cod_order_v1',
        'jcn_studio_v2_create_paypal_order_v1'
    );

    -- Preserve all approval and variant checks,
    -- but require PayPal instead of COD.

    base_sql := replace(
        base_sql,
        '''COD''',
        '''PayPal'''
    );

    base_sql := replace(
        base_sql,
        'Invalid COD checkout',
        'Invalid customized PayPal checkout'
    );

    -- 04. Add payment reservation deadline.

    expiry_marker := E'    NULL\n  FROM (';

    IF strpos(base_sql, expiry_marker) = 0 THEN
        RAISE EXCEPTION
            'Reservation expiry marker not found';
    END IF;

    base_sql := replace(
        base_sql,
        expiry_marker,
        E'    statement_timestamp() + interval ''30 minutes''\n  FROM ('
    );

    -- 05. Create the separate verification wrapper.

    commit_sql := replace(
        commit_sql,
        'CREATE OR REPLACE FUNCTION',
        'CREATE FUNCTION'
    );

    commit_sql := replace(
        commit_sql,
        'jcn_studio_v2_commit_cod_v2',
        'jcn_studio_v2_commit_paypal_v1'
    );

    commit_sql := replace(
        commit_sql,
        'jcn_studio_v2_create_cod_order_v1',
        'jcn_studio_v2_create_paypal_order_v1'
    );

    commit_sql := replace(
        commit_sql,
        'Only non-bulk COD orders are supported',
        'Only non-bulk PayPal orders are supported'
    );

    EXECUTE base_sql;
    EXECUTE commit_sql;

END
$recovery$;

-- 06. Server-only permissions.

REVOKE ALL ON FUNCTION
public.jcn_studio_v2_create_paypal_order_v1(
    uuid, uuid, integer, uuid, jsonb, jsonb
)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
public.jcn_studio_v2_create_paypal_order_v1(
    uuid, uuid, integer, uuid, jsonb, jsonb
)
TO service_role;

REVOKE ALL ON FUNCTION
public.jcn_studio_v2_commit_paypal_v1(
    uuid, uuid, integer, uuid, jsonb, jsonb, jsonb
)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
public.jcn_studio_v2_commit_paypal_v1(
    uuid, uuid, integer, uuid, jsonb, jsonb, jsonb
)
TO service_role;

-- 07. Review function definitions and permissions.

SELECT
    proname,
    prosecdef,
    proacl
FROM pg_proc
WHERE pronamespace = 'public'::regnamespace
AND proname IN (
    'jcn_studio_v2_create_paypal_order_v1',
    'jcn_studio_v2_commit_paypal_v1'
);

-- DO NOT INSTALL until integration tests are complete.

ROLLBACK;
