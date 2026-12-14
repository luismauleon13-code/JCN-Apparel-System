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

SET plpgsql.check_asserts = on;

INSERT INTO public.customer_users (id, status)
VALUES
    ('test-customer', 'active'),
    ('race-human', 'active'),
    ('race-ai', 'active'),
    ('race-restrict', 'active');

INSERT INTO public.admin_users (id, role, status)
VALUES ('agent-a', 'admin', 'active');

INSERT INTO public.jcn_support_agents (
    agent_id, role, accepting, availability
)
VALUES ('agent-a', 'admin', true, 'available');

INSERT INTO public.staff_presence_sessions (
    id, staff_id, last_seen_at, expires_at
)
VALUES (
    '10000000-0000-4000-8000-000000000001',
    'agent-a',
    clock_timestamp(),
    clock_timestamp() + interval '1 hour'
);

SET ROLE service_role;

DO $tests$
DECLARE

    c uuid;
    m uuid;
    r jsonb;
    v bigint;
    lease uuid;
    old_lease uuid;
    saved uuid;

    sid text :=
        '10000000-0000-4000-8000-000000000001';

BEGIN

    -- 01: Legacy claim privilege retired.

    ASSERT NOT has_function_privilege(
        current_user,
        'public.jcn_support_try_claim_v1(uuid,bigint,text,text,uuid,uuid)',
        'EXECUTE'
    ), '01 legacy permission remains';

    RAISE NOTICE 'PASS 01: Legacy claim privilege retired';

    -- 02: Actual unauthorized legacy call.

    BEGIN

        PERFORM public.jcn_support_try_claim_v1(
            gen_random_uuid(),
            0,
            'ai',
            NULL,
            gen_random_uuid(),
            gen_random_uuid()
        );

        RAISE EXCEPTION '02 legacy bypass permitted';

    EXCEPTION WHEN insufficient_privilege THEN

        RAISE NOTICE 'PASS 02: Direct legacy claim blocked';

    END;

    UPDATE public.jcn_support_settings
    SET enabled = true
    WHERE id = 1;

    r := public.jcn_support_open_customer_v1(
        'test-customer'
    );

    c := (r->>'conversation_id')::uuid;

    r := public.jcn_support_append_customer_v1(
        'test-customer',
        c,
        gen_random_uuid(),
        'First support question'
    );

    m := (r->>'message_id')::uuid;
    v := (r->>'version')::bigint;

    -- 03: Current dispatch remains operational.

    r := public.jcn_support_dispatch_v1(c, v);

    ASSERT r->>'action' = 'CLAIM_AI',
        '03 dispatch failed';

    lease := (r->>'claim_token')::uuid;

    RAISE NOTICE 'PASS 03: Current atomic dispatch remains operational';

    -- 04: Foreign lease cannot finish.

    ASSERT public.jcn_support_finish_ai_v1(
        c, gen_random_uuid(),
        'Invalid completion', '{}'::jsonb
    ) IS NULL, '04 foreign token';

    RAISE NOTICE 'PASS 04: Foreign AI token rejected';

    -- 05: Restricted customer cannot receive
    -- completion from previously acquired lease.

    UPDATE public.customer_users
    SET status = 'restricted'
    WHERE id = 'test-customer';

    ASSERT public.jcn_support_finish_ai_v1(
        c, lease,
        'Restricted completion', '{}'::jsonb
    ) IS NULL, '05 restricted completion';

    ASSERT public.jcn_support_pending_message_v1(c)
        = m, '05 pending message lost';

    RAISE NOTICE 'PASS 05: Restricted customer completion blocked';

    UPDATE public.customer_users
    SET status = 'active'
    WHERE id = 'test-customer';

    -- 06: Expired lease cannot finish.

    UPDATE public.jcn_support_conversations
    SET ai_claim_expires_at =
        clock_timestamp() - interval '1 second'
    WHERE id = c;

    ASSERT public.jcn_support_finish_ai_v1(
        c, lease,
        'Expired completion', '{}'::jsonb
    ) IS NULL, '06 expired completion';

    RAISE NOTICE 'PASS 06: Expired AI completion rejected';

    -- 07: Recover expired lease.

    old_lease := lease;

    SELECT version INTO v
    FROM public.jcn_support_conversations
    WHERE id = c;

    r := public.jcn_support_dispatch_v1(c, v);

    lease := (r->>'claim_token')::uuid;

    ASSERT r->>'action' = 'CLAIM_AI'
        AND lease <> old_lease
        AND (r->>'message_id')::uuid = m,
        '07 lease recovery';

    ASSERT public.jcn_support_finish_ai_v1(
        c, old_lease,
        'Old worker completion', '{}'::jsonb
    ) IS NULL, '07 replaced token';

    RAISE NOTICE 'PASS 07: Expired lease replaced and fenced';

    -- 08: Successful completion is atomic.

    saved := public.jcn_support_finish_ai_v1(
        c, lease, 'Valid AI response', '{}'::jsonb
    );

    ASSERT saved IS NOT NULL,
        '08 completion failed';

    ASSERT public.jcn_support_pending_message_v1(c)
        IS NULL, '08 pending response';

    ASSERT public.jcn_support_finish_ai_v1(
        c, lease,
        'Duplicate completion', '{}'::jsonb
    ) IS NULL, '08 duplicate completion';

    RAISE NOTICE 'PASS 08: Atomic completion and duplicate protection';

    r := public.jcn_support_append_customer_v1(
        'test-customer',
        c,
        gen_random_uuid(),
        'Human follow-up question'
    );

    m := (r->>'message_id')::uuid;
    v := (r->>'version')::bigint;

    r := public.jcn_support_dispatch_v1(c, v);

    ASSERT r->>'action' = 'WAIT_HUMAN',
        'Queue preparation failed';

    v := (r->>'version')::bigint;

    -- 09: Restriction applies to staff lifecycle.

    UPDATE public.customer_users
    SET status = 'restricted'
    WHERE id = 'test-customer';

    ASSERT public.jcn_support_lifecycle_v1(
        c, v, 'accept',
        'agent-a', sid,
        NULL, NULL, NULL
    ) IS NULL, '09 restricted acceptance';

    RAISE NOTICE 'PASS 09: Restricted customer lifecycle blocked';

    UPDATE public.customer_users
    SET status = 'active'
    WHERE id = 'test-customer';

    -- 10: Human lifecycle works without legacy claim.

    r := public.jcn_support_lifecycle_v1(
        c, v, 'accept',
        'agent-a', sid,
        NULL, NULL, NULL
    );

    ASSERT r->>'state' = 'human',
        '10 acceptance failed';

    v := (r->>'version')::bigint;

    r := public.jcn_support_lifecycle_v1(
        c, v, 'reply',
        'agent-a', sid,
        NULL,
        'Authorized human response',
        gen_random_uuid()
    );

    saved := (r->>'message_id')::uuid;

    ASSERT saved IS NOT NULL,
        '10 human reply failed';

    ASSERT EXISTS (
        SELECT 1
        FROM public.jcn_support_messages
        WHERE id = saved
          AND reply_to_id = m
    ), '10 human response association';

    RAISE NOTICE 'PASS 10: Hardened human acceptance and reply';

END;
$tests$;

RESET ROLE;

-- Independent concurrency fixtures.

UPDATE public.jcn_support_settings
SET mode = 'manual_takeover'
WHERE id = 1;

INSERT INTO public.jcn_support_conversations (
    id, customer_id
)
VALUES
(
    '11000000-0000-4000-8000-000000000001',
    'race-human'
),
(
    '11000000-0000-4000-8000-000000000002',
    'race-ai'
),
(
    '11000000-0000-4000-8000-000000000003',
    'race-restrict'
);

SET ROLE service_role;

DO $prepare$
DECLARE
    c record;
    r jsonb;
BEGIN

    FOR c IN
        SELECT id, customer_id
        FROM public.jcn_support_conversations
        WHERE customer_id IN (
            'race-human',
            'race-ai',
            'race-restrict'
        )
    LOOP

        r := public.jcn_support_append_customer_v1(
            c.customer_id,
            c.id,
            gen_random_uuid(),
            'Concurrency test message'
        );

        ASSERT r->>'version' = '1',
            'Concurrency fixture preparation failed';

    END LOOP;

END;
$prepare$;

RESET ROLE;