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

SET plpgsql.check_asserts = on;

SET ROLE service_role;

DO $tests$
DECLARE

    r jsonb;

    w public.jcn_support_worker_checkpoint%ROWTYPE;

    lease uuid;
    old_lease uuid;
    new_lease uuid;

    cursor_a uuid :=
        '10000000-0000-4000-8000-000000000001';

    cursor_b uuid :=
        '10000000-0000-4000-8000-000000000002';

    i integer;

BEGIN

    -- 01: Safe initial checkpoint.

    SELECT * INTO w
    FROM public.jcn_support_worker_checkpoint
    WHERE id = 1;

    ASSERT w.scan_cursor IS NULL
        AND w.lease_token IS NULL
        AND w.consecutive_failures = 0,
        '01 unsafe defaults';

    RAISE NOTICE 'PASS 01: Safe initial checkpoint';


    -- 02: Disabled support.

    ASSERT public.jcn_support_worker_acquire_v1()
        IS NULL, '02 disabled worker';

    RAISE NOTICE 'PASS 02: Disabled feature blocks worker';

    UPDATE public.jcn_support_settings
    SET enabled = true
    WHERE id = 1;


    -- 03: Acquire scheduler lease.

    r := public.jcn_support_worker_acquire_v1();

    lease := (r->>'lease_token')::uuid;

    ASSERT lease IS NOT NULL
        AND r->>'scan_cursor' IS NULL
        AND (r->>'expires_at')::timestamptz
            > clock_timestamp(),
        '03 acquire failed';

    RAISE NOTICE 'PASS 03: Scheduler lease acquired';


    -- 04: Active lease blocks another worker.

    ASSERT public.jcn_support_worker_acquire_v1()
        IS NULL, '04 overlapping acquisition';

    RAISE NOTICE 'PASS 04: Active worker ownership protected';


    -- 05: Wrong token.

    ASSERT public.jcn_support_worker_finish_v1(
        gen_random_uuid(),
        true,
        cursor_a
    ) IS NULL, '05 wrong token';

    RAISE NOTICE 'PASS 05: Foreign lease token rejected';


    -- 06: Persist successful checkpoint.

    r := public.jcn_support_worker_finish_v1(
        lease,
        true,
        cursor_a
    );

    ASSERT (r->>'scan_cursor')::uuid = cursor_a
        AND r->>'outcome' = 'success',
        '06 checkpoint failed';

    ASSERT EXISTS (
        SELECT 1
        FROM public.jcn_support_worker_checkpoint
        WHERE id = 1
          AND lease_token IS NULL
          AND lease_expires_at IS NULL
          AND scan_cursor = cursor_a
    ), '06 lease not released';

    RAISE NOTICE 'PASS 06: Successful cursor persisted';


    -- 07: Prevent immediate scheduler retry.

    ASSERT public.jcn_support_worker_acquire_v1()
        IS NULL, '07 minimum delay';

    RAISE NOTICE 'PASS 07: Minimum scheduling delay enforced';


    -- Local fixture: simulate elapsed time.

    UPDATE public.jcn_support_worker_checkpoint
    SET next_run_at =
        clock_timestamp() - interval '1 second'
    WHERE id = 1;


    -- 08: A new worker resumes saved cursor.

    r := public.jcn_support_worker_acquire_v1();

    lease := (r->>'lease_token')::uuid;

    ASSERT lease IS NOT NULL
        AND (r->>'scan_cursor')::uuid = cursor_a,
        '08 restart recovery';

    RAISE NOTICE 'PASS 08: New worker resumes persisted cursor';


    -- 09: Invalid cursor transitions.

    ASSERT public.jcn_support_worker_finish_v1(
        lease, true, cursor_a
    ) IS NULL, '09 non-advancing cursor';

    ASSERT public.jcn_support_worker_finish_v1(
        lease,
        true,
        '00000000-0000-4000-8000-000000000001'
    ) IS NULL, '09 backwards cursor';

    ASSERT public.jcn_support_worker_finish_v1(
        lease, false, cursor_b
    ) IS NULL, '09 failure cursor advancement';

    RAISE NOTICE 'PASS 09: Invalid cursor transitions rejected';


    -- 10: Failed batch retains cursor.

    r := public.jcn_support_worker_finish_v1(
        lease, false, NULL
    );

    ASSERT r->>'outcome' = 'failure'
        AND (r->>'scan_cursor')::uuid = cursor_a
        AND (r->>'consecutive_failures')::integer = 1,
        '10 failed batch';

    ASSERT EXISTS (
        SELECT 1
        FROM public.jcn_support_worker_checkpoint
        WHERE id = 1
          AND next_run_at - last_finished_at
              = interval '10 seconds'
    ), '10 retry delay';

    RAISE NOTICE 'PASS 10: Failure preserves cursor with backoff';


    -- 11: Backoff blocks immediate execution.

    ASSERT public.jcn_support_worker_acquire_v1()
        IS NULL, '11 backoff ignored';

    RAISE NOTICE 'PASS 11: Immediate retry blocked';


    UPDATE public.jcn_support_worker_checkpoint
    SET next_run_at =
        clock_timestamp() - interval '1 second'
    WHERE id = 1;


    -- 12: Retry after backoff.

    r := public.jcn_support_worker_acquire_v1();

    lease := (r->>'lease_token')::uuid;

    ASSERT lease IS NOT NULL
        AND (r->>'scan_cursor')::uuid = cursor_a,
        '12 retry failed';

    RAISE NOTICE 'PASS 12: Worker resumes after backoff';


    -- 13: Repeated failure increases delay.

    r := public.jcn_support_worker_finish_v1(
        lease, false, NULL
    );

    ASSERT (r->>'consecutive_failures')::integer = 2,
        '13 failure counter';

    ASSERT EXISTS (
        SELECT 1
        FROM public.jcn_support_worker_checkpoint
        WHERE id = 1
          AND next_run_at - last_finished_at
              = interval '20 seconds'
    ), '13 increasing delay';

    RAISE NOTICE 'PASS 13: Repeated failure increases backoff';


    -- 14: Retry delay has a bounded maximum.

    FOR i IN 1..6 LOOP

        UPDATE public.jcn_support_worker_checkpoint
        SET next_run_at =
            clock_timestamp() - interval '1 second'
        WHERE id = 1;

        r := public.jcn_support_worker_acquire_v1();

        lease := (r->>'lease_token')::uuid;

        ASSERT lease IS NOT NULL,
            '14 retry acquisition';

        r := public.jcn_support_worker_finish_v1(
            lease, false, NULL
        );

        ASSERT r->>'outcome' = 'failure',
            '14 failure recording';

    END LOOP;

    ASSERT EXISTS (
        SELECT 1
        FROM public.jcn_support_worker_checkpoint
        WHERE id = 1
          AND consecutive_failures = 6
          AND next_run_at - last_finished_at
              = interval '60 seconds'
          AND scan_cursor = cursor_a
    ), '14 backoff limit';

    RAISE NOTICE 'PASS 14: Retry delay capped at sixty seconds';


    -- 15: Interrupted worker lease recovery.

    UPDATE public.jcn_support_worker_checkpoint
    SET next_run_at =
        clock_timestamp() - interval '1 second'
    WHERE id = 1;

    r := public.jcn_support_worker_acquire_v1();

    old_lease := (r->>'lease_token')::uuid;

    ASSERT old_lease IS NOT NULL,
        '15 interrupted acquisition';

    UPDATE public.jcn_support_worker_checkpoint
    SET lease_expires_at =
        clock_timestamp() - interval '1 second'
    WHERE id = 1;

    ASSERT public.jcn_support_worker_finish_v1(
        old_lease, true, cursor_b
    ) IS NULL, '15 expired token accepted';

    r := public.jcn_support_worker_acquire_v1();

    new_lease := (r->>'lease_token')::uuid;

    ASSERT new_lease IS NOT NULL
        AND new_lease <> old_lease
        AND (r->>'scan_cursor')::uuid = cursor_a,
        '15 expired lease recovery';

    ASSERT public.jcn_support_worker_finish_v1(
        old_lease, true, cursor_b
    ) IS NULL, '15 replaced token accepted';

    ASSERT EXISTS (
        SELECT 1
        FROM public.jcn_support_worker_checkpoint
        WHERE id = 1
          AND lease_token = new_lease
          AND scan_cursor = cursor_a
    ), '15 new ownership disturbed';

    RAISE NOTICE 'PASS 15: Expired worker recovered and old token fenced';


    -- 16: Complete a sweep.

    r := public.jcn_support_worker_finish_v1(
        new_lease, true, NULL
    );

    ASSERT r->>'outcome' = 'success'
        AND r->>'scan_cursor' IS NULL
        AND (r->>'consecutive_failures')::integer = 0,
        '16 sweep completion';

    RAISE NOTICE 'PASS 16: Completed sweep resets cursor and backoff';


    -- 17: Disabling support during execution.

    UPDATE public.jcn_support_worker_checkpoint
    SET next_run_at =
        clock_timestamp() - interval '1 second'
    WHERE id = 1;

    r := public.jcn_support_worker_acquire_v1();

    lease := (r->>'lease_token')::uuid;

    ASSERT lease IS NOT NULL,
        '17 acquire before disable';

    UPDATE public.jcn_support_settings
    SET enabled = false
    WHERE id = 1;

    r := public.jcn_support_worker_finish_v1(
        lease, true, cursor_b
    );

    ASSERT r->>'outcome' = 'success',
        '17 disabled worker could not release';

    UPDATE public.jcn_support_worker_checkpoint
    SET next_run_at =
        clock_timestamp() - interval '1 second'
    WHERE id = 1;

    ASSERT public.jcn_support_worker_acquire_v1()
        IS NULL, '17 disabled reacquisition';

    RAISE NOTICE 'PASS 17: Disabled worker releases lease safely';

END;
$tests$;

RESET ROLE;


-- 18: Verify database access privileges.

DO $security$
DECLARE
    role_name text;
BEGIN

    ASSERT EXISTS (
        SELECT 1
        FROM pg_class c
        JOIN pg_namespace n
          ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname =
              'jcn_support_worker_checkpoint'
          AND c.relrowsecurity
    ), '18 RLS disabled';

    FOREACH role_name IN ARRAY
        ARRAY['anon', 'authenticated']
    LOOP

        ASSERT NOT has_table_privilege(
            role_name,
            'public.jcn_support_worker_checkpoint',
            'SELECT'
        ), '18 checkpoint read permission';

        ASSERT NOT has_table_privilege(
            role_name,
            'public.jcn_support_worker_checkpoint',
            'UPDATE'
        ), '18 checkpoint update permission';

        ASSERT NOT has_function_privilege(
            role_name,
            'public.jcn_support_worker_acquire_v1()',
            'EXECUTE'
        ), '18 acquire permission';

        ASSERT NOT has_function_privilege(
            role_name,
            'public.jcn_support_worker_finish_v1(uuid,boolean,uuid)',
            'EXECUTE'
        ), '18 finish permission';

    END LOOP;

    RAISE NOTICE 'PASS 18: Worker RLS and restricted privileges verified';

END;
$security$;


-- 19: Real unauthorized execution attempt.

SET ROLE authenticated;

DO $deny$
BEGIN

    BEGIN

        PERFORM
            public.jcn_support_worker_acquire_v1();

        RAISE EXCEPTION
            '19 unauthorized worker execution';

    EXCEPTION WHEN insufficient_privilege THEN

        NULL;

    END;

    BEGIN

        PERFORM lease_token
        FROM public.jcn_support_worker_checkpoint;

        RAISE EXCEPTION
            '19 unauthorized checkpoint read';

    EXCEPTION WHEN insufficient_privilege THEN

        NULL;

    END;

    RAISE NOTICE
        'PASS 19: Browser worker access directly rejected';

END;
$deny$;

RESET ROLE;