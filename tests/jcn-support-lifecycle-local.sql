-- LOCAL ACCEPTANCE FIXTURES ONLY.
-- Never execute this file on the main database.

DO $guard$
BEGIN

    IF current_user <> 'jcn_local_test'
       OR host(inet_server_addr())
           IS DISTINCT FROM '127.0.0.1' THEN

        RAISE EXCEPTION
            'Isolated test database required';

    END IF;

END;
$guard$;

CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;

GRANT USAGE ON SCHEMA public
TO anon, authenticated, service_role;

-- Simulated existing JCN account/presence schema.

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
    public.admin_users,
    public.staff_presence_sessions
TO service_role;

\ir ../sql/jcn_smart_support_foundation_REVIEW_ONLY.sql
\ir ../sql/jcn_smart_support_lifecycle_REVIEW_ONLY.sql

INSERT INTO public.admin_users
    (id, role, status)
VALUES
    ('agent-a', 'admin', 'active'),
    ('agent-b', 'cashier', 'active'),
    ('agent-c', 'inventory_staff', 'active');

INSERT INTO public.jcn_support_agents
    (agent_id, role, accepting, availability)
VALUES
    ('agent-a', 'admin', true, 'available'),
    ('agent-b', 'cashier', true, 'available'),
    ('agent-c', 'inventory_staff', true, 'available');

INSERT INTO public.staff_presence_sessions (
    id,
    staff_id,
    last_seen_at,
    expires_at
)
VALUES
(
    '10000000-0000-4000-8000-000000000001',
    'agent-a',
    clock_timestamp(),
    clock_timestamp() + interval '1 hour'
),
(
    '10000000-0000-4000-8000-000000000002',
    'agent-b',
    clock_timestamp(),
    clock_timestamp() + interval '1 hour'
),
(
    '10000000-0000-4000-8000-000000000003',
    'agent-c',
    clock_timestamp() - interval '5 minutes',
    clock_timestamp() + interval '1 hour'
);

SET ROLE service_role;

DO $tests$
DECLARE
    c uuid;
    c2 uuid;
    r jsonb;
    message_key uuid := gen_random_uuid();

    session_a text :=
        '10000000-0000-4000-8000-000000000001';

    session_b text :=
        '10000000-0000-4000-8000-000000000002';

    session_c text :=
        '10000000-0000-4000-8000-000000000003';

    original_wait timestamptz;

BEGIN

    INSERT INTO public.jcn_support_conversations (
        customer_id,
        first_answered
    )
    VALUES ('customer-lifecycle-1', true)
    RETURNING id INTO c;

    INSERT INTO public.jcn_support_messages (
        conversation_id,
        sender_type,
        sender_id,
        content
    )
    VALUES (
        c,
        'customer',
        'customer-lifecycle-1',
        'Customer follow-up question'
    );

    -- 01: Disabled feature.

    IF public.jcn_support_lifecycle_v1(
        c, 0, 'queue',
        NULL, NULL, NULL, NULL, NULL
    ) IS NOT NULL THEN
        RAISE EXCEPTION '01 disabled feature';
    END IF;

    RAISE NOTICE 'PASS 01: Disabled lifecycle blocked';

    UPDATE public.jcn_support_settings
    SET enabled = true
    WHERE id = 1;

    -- 02: Queue.

    r := public.jcn_support_lifecycle_v1(
        c, 0, 'queue',
        NULL, NULL, NULL, NULL, NULL
    );

    IF r->>'state' IS DISTINCT FROM 'waiting'
       OR r->>'version' IS DISTINCT FROM '1' THEN
        RAISE EXCEPTION '02 queue failed';
    END IF;

    RAISE NOTICE 'PASS 02: Conversation queued';

    SELECT waiting_since INTO original_wait
    FROM public.jcn_support_conversations
    WHERE id = c;

    -- 03: Preserve original waiting deadline.

    IF public.jcn_support_lifecycle_v1(
        c, 1, 'queue',
        NULL, NULL, NULL, NULL, NULL
    ) IS NOT NULL THEN
        RAISE EXCEPTION '03 duplicate queue accepted';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.jcn_support_conversations
        WHERE id = c
          AND waiting_since = original_wait
          AND version = 1
    ) THEN
        RAISE EXCEPTION '03 deadline changed';
    END IF;

    RAISE NOTICE 'PASS 03: Queue deadline preserved';

    -- 04: Wrong session ownership.

    IF public.jcn_support_lifecycle_v1(
        c, 1, 'accept',
        'agent-a', session_b,
        NULL, NULL, NULL
    ) IS NOT NULL THEN
        RAISE EXCEPTION '04 wrong session accepted';
    END IF;

    RAISE NOTICE 'PASS 04: Wrong session rejected';

    -- 05: Stale heartbeat.

    IF public.jcn_support_lifecycle_v1(
        c, 1, 'accept',
        'agent-c', session_c,
        NULL, NULL, NULL
    ) IS NOT NULL THEN
        RAISE EXCEPTION '05 offline claim accepted';
    END IF;

    RAISE NOTICE 'PASS 05: Offline agent rejected';

    -- 06: Valid assignment.

    r := public.jcn_support_lifecycle_v1(
        c, 1, 'accept',
        'agent-a', session_a,
        NULL, NULL, NULL
    );

    IF r->>'assigned_agent_id'
           IS DISTINCT FROM 'agent-a'
       OR r->>'version' IS DISTINCT FROM '2' THEN
        RAISE EXCEPTION '06 accept failed';
    END IF;

    RAISE NOTICE 'PASS 06: Authorized agent assigned';

    -- 07: Reject outdated conversation version.

    IF public.jcn_support_lifecycle_v1(
        c, 1, 'reply',
        'agent-a', session_a,
        NULL, 'Stale response', gen_random_uuid()
    ) IS NOT NULL THEN
        RAISE EXCEPTION '07 stale reply accepted';
    END IF;

    RAISE NOTICE 'PASS 07: Stale version rejected';

    -- 08: Another agent cannot reply.

    IF public.jcn_support_lifecycle_v1(
        c, 2, 'reply',
        'agent-b', session_b,
        NULL, 'Unauthorized reply', gen_random_uuid()
    ) IS NOT NULL THEN
        RAISE EXCEPTION '08 wrong owner accepted';
    END IF;

    RAISE NOTICE 'PASS 08: Wrong owner rejected';

    -- 09: Busy owner can reply.

    UPDATE public.jcn_support_agents
    SET availability = 'busy'
    WHERE agent_id = 'agent-a';

    r := public.jcn_support_lifecycle_v1(
        c, 2, 'reply',
        'agent-a', session_a,
        NULL, 'Authorized staff response', message_key
    );

    IF r->>'message_id' IS NULL
       OR r->>'version' IS DISTINCT FROM '3' THEN
        RAISE EXCEPTION '09 reply failed';
    END IF;

    RAISE NOTICE 'PASS 09: Owner reply saved';

    -- 10: Reject duplicate messages.

    IF public.jcn_support_lifecycle_v1(
        c, 3, 'reply',
        'agent-a', session_a,
        NULL, 'Duplicate response', message_key
    ) IS NOT NULL THEN
        RAISE EXCEPTION '10 duplicate accepted';
    END IF;

    IF (
        SELECT count(*)
        FROM public.jcn_support_messages
        WHERE conversation_id = c
          AND client_message_id = message_key
    ) <> 1 THEN
        RAISE EXCEPTION '10 message count incorrect';
    END IF;

    RAISE NOTICE 'PASS 10: Duplicate reply rejected';

    -- 11: Offline transfer rejected.

    IF public.jcn_support_lifecycle_v1(
        c, 3, 'transfer',
        'agent-a', session_a,
        'agent-c', NULL, NULL
    ) IS NOT NULL THEN
        RAISE EXCEPTION '11 offline transfer accepted';
    END IF;

    RAISE NOTICE 'PASS 11: Offline transfer rejected';

    -- 12: Transfer to available staff.

    r := public.jcn_support_lifecycle_v1(
        c, 3, 'transfer',
        'agent-a', session_a,
        'agent-b', NULL, NULL
    );

    IF r->>'assigned_agent_id'
           IS DISTINCT FROM 'agent-b'
       OR r->>'version' IS DISTINCT FROM '4' THEN
        RAISE EXCEPTION '12 transfer failed';
    END IF;

    RAISE NOTICE 'PASS 12: Conversation transferred';

    -- 13: Old owner no longer authorized.

    IF public.jcn_support_lifecycle_v1(
        c, 4, 'reply',
        'agent-a', session_a,
        NULL, 'Old owner reply', gen_random_uuid()
    ) IS NOT NULL THEN
        RAISE EXCEPTION '13 old owner accepted';
    END IF;

    RAISE NOTICE 'PASS 13: Previous owner blocked';

    -- 14: Return conversation to AI.

    r := public.jcn_support_lifecycle_v1(
        c, 4, 'return_ai',
        'agent-b', session_b,
        NULL, NULL, NULL
    );

    IF r->>'state' IS DISTINCT FROM 'ai'
       OR r->>'version' IS DISTINCT FROM '5'
       OR r->>'assigned_agent_id' IS NOT NULL THEN
        RAISE EXCEPTION '14 return to AI failed';
    END IF;

    RAISE NOTICE 'PASS 14: Returned to AI state';

    -- Prepare another assignment.

    r := public.jcn_support_lifecycle_v1(
        c, 5, 'queue',
        NULL, NULL, NULL, NULL, NULL
    );

    IF r->>'version' IS DISTINCT FROM '6' THEN
        RAISE EXCEPTION 'Requeue failed';
    END IF;

    r := public.jcn_support_lifecycle_v1(
        c, 6, 'accept',
        'agent-b', session_b,
        NULL, NULL, NULL
    );

    IF r->>'version' IS DISTINCT FROM '7' THEN
        RAISE EXCEPTION 'Reassignment failed';
    END IF;

    -- 15: Online owner cannot be recovered.

    UPDATE public.jcn_support_agents
    SET availability = 'away'
    WHERE agent_id = 'agent-b';

    IF public.jcn_support_lifecycle_v1(
        c, 7, 'recover_offline',
        NULL, NULL, NULL, NULL, NULL
    ) IS NOT NULL THEN
        RAISE EXCEPTION '15 online owner removed';
    END IF;

    RAISE NOTICE 'PASS 15: Online owner retained';

    -- 16: Logged-out owner recovery.

    UPDATE public.staff_presence_sessions
    SET logout_at = clock_timestamp()
    WHERE id::text = session_b;

    r := public.jcn_support_lifecycle_v1(
        c, 7, 'recover_offline',
        NULL, NULL, NULL, NULL, NULL
    );

    IF r->>'state' IS DISTINCT FROM 'ai'
       OR r->>'version' IS DISTINCT FROM '8' THEN
        RAISE EXCEPTION '16 offline recovery failed';
    END IF;

    RAISE NOTICE 'PASS 16: Offline owner released';

    UPDATE public.jcn_support_agents
    SET availability = 'available'
    WHERE agent_id = 'agent-a';

    r := public.jcn_support_lifecycle_v1(
        c, 8, 'queue',
        NULL, NULL, NULL, NULL, NULL
    );

    IF r->>'version' IS DISTINCT FROM '9' THEN
        RAISE EXCEPTION 'Recovery queue failed';
    END IF;

    r := public.jcn_support_lifecycle_v1(
        c, 9, 'accept',
        'agent-a', session_a,
        NULL, NULL, NULL
    );

    IF r->>'version' IS DISTINCT FROM '10' THEN
        RAISE EXCEPTION 'Recovery claim failed';
    END IF;

    -- 17: Resolve conversation.

    r := public.jcn_support_lifecycle_v1(
        c, 10, 'resolve',
        'agent-a', session_a,
        NULL, NULL, NULL
    );

    IF r->>'state' IS DISTINCT FROM 'resolved'
       OR r->>'version' IS DISTINCT FROM '11' THEN
        RAISE EXCEPTION '17 resolution failed';
    END IF;

    RAISE NOTICE 'PASS 17: Conversation resolved';

    -- 18: Resolved conversation remains closed.

    IF public.jcn_support_lifecycle_v1(
        c, 11, 'queue',
        NULL, NULL, NULL, NULL, NULL
    ) IS NOT NULL THEN
        RAISE EXCEPTION '18 resolved chat reopened';
    END IF;

    RAISE NOTICE 'PASS 18: Resolved chat protected';

    -- 19: Previous message history remains.

    IF (
        SELECT count(*)
        FROM public.jcn_support_messages
        WHERE conversation_id = c
    ) <> 2 THEN
        RAISE EXCEPTION '19 history lost';
    END IF;

    RAISE NOTICE 'PASS 19: Conversation history preserved';

    -- 20: Customer can start a new conversation.

    INSERT INTO public.jcn_support_conversations (
        customer_id
    )
    VALUES ('customer-lifecycle-1')
    RETURNING id INTO c2;

    IF c2 IS NULL OR c2 = c THEN
        RAISE EXCEPTION '20 new conversation failed';
    END IF;

    RAISE NOTICE 'PASS 20: New conversation permitted';

    -- 21: Human-only mode prevents AI return.

    UPDATE public.jcn_support_settings
    SET mode = 'human_only'
    WHERE id = 1;

    r := public.jcn_support_lifecycle_v1(
        c2, 0, 'queue',
        NULL, NULL, NULL, NULL, NULL
    );

    IF r->>'version' IS DISTINCT FROM '1' THEN
        RAISE EXCEPTION 'Human-only queue failed';
    END IF;

    r := public.jcn_support_lifecycle_v1(
        c2, 1, 'accept',
        'agent-a', session_a,
        NULL, NULL, NULL
    );

    IF r->>'version' IS DISTINCT FROM '2' THEN
        RAISE EXCEPTION 'Human-only accept failed';
    END IF;

    IF public.jcn_support_lifecycle_v1(
        c2, 2, 'return_ai',
        'agent-a', session_a,
        NULL, NULL, NULL
    ) IS NOT NULL THEN
        RAISE EXCEPTION '21 human-only AI return accepted';
    END IF;

    RAISE NOTICE 'PASS 21: Human-only mode enforced';

    -- 22: Restricted owner cannot reply.

    UPDATE public.admin_users
    SET status = 'restricted'
    WHERE id = 'agent-a';

    IF public.jcn_support_lifecycle_v1(
        c2, 2, 'reply',
        'agent-a', session_a,
        NULL, 'Restricted reply', gen_random_uuid()
    ) IS NOT NULL THEN
        RAISE EXCEPTION '22 restricted agent accepted';
    END IF;

    RAISE NOTICE 'PASS 22: Restricted agent blocked';

    -- 23: Human-only recovery returns to queue.

    r := public.jcn_support_lifecycle_v1(
        c2, 2, 'recover_offline',
        NULL, NULL, NULL, NULL, NULL
    );

    IF r->>'state' IS DISTINCT FROM 'waiting'
       OR r->>'version' IS DISTINCT FROM '3'
       OR r->>'assigned_agent_id' IS NOT NULL THEN
        RAISE EXCEPTION '23 human-only recovery failed';
    END IF;

    RAISE NOTICE 'PASS 23: Human-only recovery queued';

END;
$tests$;

RESET ROLE;

DO $security$
DECLARE
    r text;
BEGIN

    FOREACH r IN ARRAY
        ARRAY['anon', 'authenticated']
    LOOP

        IF has_function_privilege(
            r,
            'public.jcn_support_lifecycle_v1(uuid,bigint,text,text,text,text,text,uuid)',
            'EXECUTE'
        ) OR has_function_privilege(
            r,
            'public.jcn_support_live_agent_v1(text,text,boolean,integer)',
            'EXECUTE'
        ) THEN
            RAISE EXCEPTION
                '24 unauthorized execution';
        END IF;

    END LOOP;

    RAISE NOTICE 'PASS 24: Browser role RPC access denied';

END;
$security$;

SET ROLE authenticated;

DO $deny$
BEGIN

    BEGIN

        PERFORM public.jcn_support_lifecycle_v1(
            gen_random_uuid(),
            0,
            'resolve',
            'agent-a',
            'fake-session',
            NULL,
            NULL,
            NULL
        );

        RAISE EXCEPTION
            '25 unauthorized RPC allowed';

    EXCEPTION WHEN insufficient_privilege THEN

        RAISE NOTICE
            'PASS 25: Direct unauthorized RPC rejected';

    END;

END;
$deny$;

RESET ROLE;