-- LOCAL FIXTURES ONLY.

DO $guard$
BEGIN
    IF current_user <> 'jcn_local_test'
       OR host(inet_server_addr())
          IS DISTINCT FROM '127.0.0.1' THEN
        RAISE EXCEPTION
            'Isolated PostgreSQL database required';
    END IF;
END;
$guard$;

CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;

GRANT USAGE ON SCHEMA public
TO anon, authenticated, service_role;

CREATE TABLE public.customer_users (
    id text PRIMARY KEY,
    status text NOT NULL
);

CREATE TABLE public.admin_users (
    id text PRIMARY KEY,
    role text NOT NULL,
    status text NOT NULL
);

CREATE TABLE public.staff_presence_sessions (
    id uuid PRIMARY KEY,
    staff_id text NOT NULL
        REFERENCES public.admin_users(id),
    login_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    logout_at timestamptz
);

GRANT SELECT, UPDATE ON
    public.customer_users,
    public.admin_users,
    public.staff_presence_sessions
TO service_role;

\ir ../sql/jcn_smart_support_foundation_REVIEW_ONLY.sql
\ir ../sql/jcn_smart_support_lifecycle_REVIEW_ONLY.sql
\ir ../sql/jcn_smart_support_customer_REVIEW_ONLY.sql


\ir ../sql/jcn_smart_support_dispatch_REVIEW_ONLY.sql


\ir ../sql/jcn_smart_support_worker_REVIEW_ONLY.sql


\ir ../sql/jcn_smart_support_hardening_REVIEW_ONLY.sql


\ir ../sql/jcn_smart_support_staff_REVIEW_ONLY.sql


\ir ../sql/jcn_smart_support_admin_settings_REVIEW_ONLY.sql

SET plpgsql.check_asserts = on;

INSERT INTO public.admin_users (
    id, role, status
)
VALUES

    ('admin-a', 'admin', 'active'),

    ('admin-b', 'admin', 'active'),

    ('cashier-a', 'cashier', 'active'),

    ('inventory-a', 'inventory_staff', 'active'),

    ('designer-a', 'graphic_designer', 'active'),

    ('restricted-a', 'admin', 'restricted');


INSERT INTO public.staff_presence_sessions (
    id, staff_id, last_seen_at, expires_at
)
VALUES

(
    '10000000-0000-4000-8000-000000000001',
    'admin-a',
    clock_timestamp(),
    clock_timestamp() + interval '1 hour'
),

(
    '10000000-0000-4000-8000-000000000002',
    'admin-b',
    clock_timestamp(),
    clock_timestamp() + interval '1 hour'
),

(
    '10000000-0000-4000-8000-000000000003',
    'cashier-a',
    clock_timestamp(),
    clock_timestamp() + interval '1 hour'
),

(
    '10000000-0000-4000-8000-000000000004',
    'inventory-a',
    clock_timestamp(),
    clock_timestamp() + interval '1 hour'
),

(
    '10000000-0000-4000-8000-000000000005',
    'designer-a',
    clock_timestamp(),
    clock_timestamp() + interval '1 hour'
),

(
    '10000000-0000-4000-8000-000000000006',
    'restricted-a',
    clock_timestamp(),
    clock_timestamp() + interval '1 hour'
);


SET ROLE service_role;


DO $tests$
DECLARE

    sa text :=
      '10000000-0000-4000-8000-000000000001';

    sb text :=
      '10000000-0000-4000-8000-000000000002';

    sc text :=
      '10000000-0000-4000-8000-000000000003';

    si text :=
      '10000000-0000-4000-8000-000000000004';

    sd text :=
      '10000000-0000-4000-8000-000000000005';

    sr text :=
      '10000000-0000-4000-8000-000000000006';

    r jsonb;
    before_update jsonb;

BEGIN

    -- 01: Default safe configuration.

    r := public.jcn_support_admin_settings_v1(
        'admin-a', sa,
        NULL, NULL, NULL, NULL, NULL
    );

    ASSERT r->>'outcome' = 'OK';
    ASSERT r->>'enabled' = 'false';
    ASSERT r->>'mode' = 'hybrid';
    ASSERT r->>'handover_timeout_seconds' = '60';
    ASSERT r->>'heartbeat_timeout_seconds' = '90';
    ASSERT r->>'settings_version' = '0';

    RAISE NOTICE
      'PASS 01: Safe defaults and disabled-state admin access';


    -- 02: No agent preference required.

    ASSERT NOT EXISTS (
        SELECT 1
        FROM public.jcn_support_agents
        WHERE agent_id = 'admin-a'
    );

    RAISE NOTICE
      'PASS 02: Admin settings independent of support preference';


    -- 03: Non-admin roles cannot read or update settings.

    ASSERT public.jcn_support_admin_settings_v1(
        'cashier-a', sc,
        NULL, NULL, NULL, NULL, NULL
    ) IS NULL;

    ASSERT public.jcn_support_admin_settings_v1(
        'inventory-a', si,
        0, true, 'hybrid', 60, 90
    ) IS NULL;

    ASSERT public.jcn_support_admin_settings_v1(
        'designer-a', sd,
        0, true, 'ai_only', 60, 90
    ) IS NULL;

    RAISE NOTICE
      'PASS 03: Non-admin staff cannot manage global settings';


    -- 04: Foreign session cannot be used.

    ASSERT public.jcn_support_admin_settings_v1(
        'admin-a', sb,
        0, true, 'hybrid', 60, 90
    ) IS NULL;

    RAISE NOTICE
      'PASS 04: Foreign admin session rejected';


    -- 05: Restricted administrator denied.

    ASSERT public.jcn_support_admin_settings_v1(
        'restricted-a', sr,
        NULL, NULL, NULL, NULL, NULL
    ) IS NULL;

    RAISE NOTICE
      'PASS 05: Restricted admin rejected';


    -- 06: Master enable switch.

    r := public.jcn_support_admin_settings_v1(
        'admin-a', sa,
        0, true, 'hybrid', 60, 90
    );

    ASSERT r->>'outcome' = 'OK';
    ASSERT r->>'enabled' = 'true';
    ASSERT r->>'settings_version' = '1';
    ASSERT r->>'updated_by' = 'admin-a';

    RAISE NOTICE
      'PASS 06: Admin enables support and records updater';


    -- 07: Stale version from another admin denied.

    r := public.jcn_support_admin_settings_v1(
        'admin-b', sb,
        0, true, 'ai_only', 60, 90
    );

    ASSERT r->>'outcome' = 'STATE_CONFLICT';

    r := public.jcn_support_admin_settings_v1(
        'admin-a', sa,
        NULL, NULL, NULL, NULL, NULL
    );

    ASSERT r->>'mode' = 'hybrid';
    ASSERT r->>'settings_version' = '1';

    RAISE NOTICE
      'PASS 07: Stale admin configuration cannot overwrite settings';


    -- 08: AI-only mode.

    r := public.jcn_support_admin_settings_v1(
        'admin-b', sb,
        1, true, 'ai_only', 60, 90
    );

    ASSERT r->>'outcome' = 'OK';
    ASSERT r->>'mode' = 'ai_only';
    ASSERT r->>'settings_version' = '2';
    ASSERT r->>'updated_by' = 'admin-b';

    RAISE NOTICE
      'PASS 08: AI-only mode saved';


    -- 09: Human-only mode.

    r := public.jcn_support_admin_settings_v1(
        'admin-a', sa,
        2, true, 'human_only', 60, 90
    );

    ASSERT r->>'mode' = 'human_only';
    ASSERT r->>'settings_version' = '3';

    RAISE NOTICE
      'PASS 09: Human-only mode saved';


    -- 10: Manual takeover mode and timeout changes.

    r := public.jcn_support_admin_settings_v1(
        'admin-a', sa,
        3, true, 'manual_takeover', 90, 120
    );

    ASSERT r->>'mode' = 'manual_takeover';
    ASSERT r->>'handover_timeout_seconds' = '90';
    ASSERT r->>'heartbeat_timeout_seconds' = '120';
    ASSERT r->>'settings_version' = '4';

    RAISE NOTICE
      'PASS 10: Manual takeover and timeout settings saved';


    -- 11: Invalid mode and incomplete update blocked.

    r := public.jcn_support_admin_settings_v1(
        'admin-a', sa,
        4, true, 'invalid-mode', 60, 90
    );

    ASSERT r->>'outcome' = 'INVALID_INPUT';

    r := public.jcn_support_admin_settings_v1(
        'admin-a', sa,
        4, true, NULL, 60, 90
    );

    ASSERT r->>'outcome' = 'INVALID_INPUT';

    r := public.jcn_support_admin_settings_v1(
        'admin-a', sa,
        NULL, true, 'hybrid', 60, 90
    );

    ASSERT r->>'outcome' = 'INVALID_INPUT';

    RAISE NOTICE
      'PASS 11: Invalid and incomplete updates rejected';


    -- 12: Timeout bounds.

    r := public.jcn_support_admin_settings_v1(
        'admin-a', sa,
        4, true, 'hybrid', 14, 90
    );

    ASSERT r->>'outcome' = 'INVALID_INPUT';

    r := public.jcn_support_admin_settings_v1(
        'admin-a', sa,
        4, true, 'hybrid', 301, 90
    );

    ASSERT r->>'outcome' = 'INVALID_INPUT';

    r := public.jcn_support_admin_settings_v1(
        'admin-a', sa,
        4, true, 'hybrid', 60, 59
    );

    ASSERT r->>'outcome' = 'INVALID_INPUT';

    r := public.jcn_support_admin_settings_v1(
        'admin-a', sa,
        4, true, 'hybrid', 60, 601
    );

    ASSERT r->>'outcome' = 'INVALID_INPUT';

    RAISE NOTICE
      'PASS 12: Invalid timeout ranges rejected';


    -- 13: Invalid updates preserved existing settings.

    before_update := public.jcn_support_admin_settings_v1(
        'admin-a', sa,
        NULL, NULL, NULL, NULL, NULL
    );

    ASSERT before_update->>'settings_version' = '4';
    ASSERT before_update->>'mode' = 'manual_takeover';
    ASSERT before_update->>'handover_timeout_seconds' = '90';
    ASSERT before_update->>'heartbeat_timeout_seconds' = '120';

    RAISE NOTICE
      'PASS 13: Rejected mutations leave settings unchanged';


    -- 14: Stale heartbeat rejected.

    UPDATE public.staff_presence_sessions

    SET last_seen_at =
        clock_timestamp() - interval '20 minutes'

    WHERE id::text = sa;

    ASSERT public.jcn_support_admin_settings_v1(
        'admin-a', sa,
        4, false, 'hybrid', 60, 90
    ) IS NULL;

    UPDATE public.staff_presence_sessions

    SET last_seen_at = clock_timestamp()

    WHERE id::text = sa;

    RAISE NOTICE
      'PASS 14: Stale admin heartbeat rejected';


    -- 15: Logged-out, expired and future session checks.

    UPDATE public.staff_presence_sessions

    SET logout_at = clock_timestamp()

    WHERE id::text = sb;

    ASSERT public.jcn_support_admin_settings_v1(
        'admin-b', sb,
        NULL, NULL, NULL, NULL, NULL
    ) IS NULL;

    UPDATE public.staff_presence_sessions

    SET logout_at = NULL,
        expires_at = clock_timestamp() - interval '1 second'

    WHERE id::text = sb;

    ASSERT public.jcn_support_admin_settings_v1(
        'admin-b', sb,
        NULL, NULL, NULL, NULL, NULL
    ) IS NULL;

    UPDATE public.staff_presence_sessions

    SET expires_at = clock_timestamp() + interval '1 hour',
        last_seen_at = clock_timestamp() + interval '1 minute'

    WHERE id::text = sb;

    ASSERT public.jcn_support_admin_settings_v1(
        'admin-b', sb,
        NULL, NULL, NULL, NULL, NULL
    ) IS NULL;

    UPDATE public.staff_presence_sessions

    SET last_seen_at = clock_timestamp()

    WHERE id::text = sb;

    RAISE NOTICE
      'PASS 15: Logged-out, expired and future-dated sessions denied';


    -- 16: Database role remains authoritative.

    UPDATE public.admin_users

    SET role = 'cashier'

    WHERE id = 'admin-b';

    ASSERT public.jcn_support_admin_settings_v1(
        'admin-b', sb,
        4, false, 'hybrid', 60, 90
    ) IS NULL;

    UPDATE public.admin_users

    SET role = 'admin'

    WHERE id = 'admin-b';

    RAISE NOTICE
      'PASS 16: Revoked admin role prevents settings changes';


    -- 17: Disable support, retain admin access,
    -- then verify re-enable is possible.

    r := public.jcn_support_admin_settings_v1(
        'admin-a', sa,
        4, false, 'hybrid', 60, 90
    );

    ASSERT r->>'enabled' = 'false';
    ASSERT r->>'settings_version' = '5';

    ASSERT public.jcn_support_staff_session_v1(
        'admin-a', sa
    ) IS NULL;

    r := public.jcn_support_admin_settings_v1(
        'admin-a', sa,
        NULL, NULL, NULL, NULL, NULL
    );

    ASSERT r->>'outcome' = 'OK';
    ASSERT r->>'enabled' = 'false';

    r := public.jcn_support_admin_settings_v1(
        'admin-a', sa,
        5, true, 'hybrid', 60, 90
    );

    ASSERT r->>'enabled' = 'true';
    ASSERT r->>'settings_version' = '6';

    -- Restore disabled state in test fixture.

    r := public.jcn_support_admin_settings_v1(
        'admin-a', sa,
        6, false, 'hybrid', 60, 90
    );

    ASSERT r->>'enabled' = 'false';
    ASSERT r->>'settings_version' = '7';

    RAISE NOTICE
      'PASS 17: Disable and re-enable lifecycle verified';

END;
$tests$;


RESET ROLE;


-- 18: Verify restricted function permissions.

DO $security$
DECLARE

    f text :=
      'public.jcn_support_admin_settings_v1(text,text,bigint,boolean,text,integer,integer)';

BEGIN

    ASSERT NOT has_function_privilege(
        'anon', f, 'EXECUTE'
    );

    ASSERT NOT has_function_privilege(
        'authenticated', f, 'EXECUTE'
    );

    ASSERT has_function_privilege(
        'service_role', f, 'EXECUTE'
    );

    ASSERT NOT (
        SELECT prosecdef
        FROM pg_proc
        WHERE oid = f::regprocedure
    );

    RAISE NOTICE
      'PASS 18: Restricted server-only invoker permissions';

END;
$security$;


-- 19: Actual unauthorized RPC execution denied.

SET ROLE authenticated;

DO $denied$
BEGIN

    BEGIN

        PERFORM public.jcn_support_admin_settings_v1(
            'admin-a',
            '10000000-0000-4000-8000-000000000001',
            7,
            true,
            'ai_only',
            60,
            90
        );

        RAISE EXCEPTION
          'Unauthorized settings execution permitted';

    EXCEPTION WHEN insufficient_privilege THEN

        RAISE NOTICE
          'PASS 19: Direct browser RPC execution rejected';

    END;

END;
$denied$;

RESET ROLE;


-- 20: Verify final configuration was not changed
-- by the unauthorized execution attempt.

DO $final$
BEGIN

    ASSERT EXISTS (

        SELECT 1

        FROM public.jcn_support_settings

        WHERE id = 1

          AND enabled = false

          AND mode = 'hybrid'

          AND settings_version = 7

          AND handover_timeout_seconds = 60

          AND heartbeat_timeout_seconds = 90
    );

    RAISE NOTICE
      'PASS 20: Final settings integrity verified';

END;
$final$;