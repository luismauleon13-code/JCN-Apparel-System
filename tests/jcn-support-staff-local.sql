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

SET plpgsql.check_asserts = on;

INSERT INTO public.admin_users (
    id, role, status
)
VALUES
    ('agent-a', 'admin', 'active'),
    ('agent-b', 'cashier', 'active'),
    ('agent-c', 'inventory_staff', 'active'),
    ('agent-d', 'graphic_designer', 'active'),
    ('agent-e', 'admin', 'restricted');

INSERT INTO public.staff_presence_sessions (
    id, staff_id, last_seen_at, expires_at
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
    clock_timestamp(),
    clock_timestamp() + interval '1 hour'
),
(
    '10000000-0000-4000-8000-000000000004',
    'agent-d',
    clock_timestamp(),
    clock_timestamp() + interval '1 hour'
),
(
    '10000000-0000-4000-8000-000000000005',
    'agent-e',
    clock_timestamp(),
    clock_timestamp() + interval '1 hour'
);

INSERT INTO public.jcn_support_agents (
    agent_id, role, accepting, availability
)
VALUES
    ('agent-a', 'admin', true, 'available'),
    ('agent-b', 'cashier', true, 'available');

INSERT INTO public.customer_users (
    id, status
)
VALUES
    ('customer-queue', 'active'),
    ('customer-a', 'active'),
    ('customer-b', 'active'),
    ('customer-late', 'active'),
    ('customer-restricted', 'restricted'),
    ('customer-manual', 'active'),
    ('customer-resolved', 'active');

INSERT INTO public.jcn_support_conversations (
    id,
    customer_id,
    state,
    first_answered,
    assigned_agent_id,
    waiting_since,
    resolved_at
)
VALUES
(
    '20000000-0000-4000-8000-000000000001',
    'customer-queue',
    'waiting', true, NULL,
    clock_timestamp(), NULL
),
(
    '20000000-0000-4000-8000-000000000002',
    'customer-a',
    'human', true, 'agent-a',
    NULL, NULL
),
(
    '20000000-0000-4000-8000-000000000003',
    'customer-b',
    'human', true, 'agent-b',
    NULL, NULL
),
(
    '20000000-0000-4000-8000-000000000004',
    'customer-late',
    'waiting', true, NULL,
    clock_timestamp() - interval '70 seconds',
    NULL
),
(
    '20000000-0000-4000-8000-000000000005',
    'customer-restricted',
    'waiting', true, NULL,
    clock_timestamp(), NULL
),
(
    '20000000-0000-4000-8000-000000000006',
    'customer-manual',
    'ai', false, NULL,
    NULL, NULL
),
(
    '20000000-0000-4000-8000-000000000007',
    'customer-resolved',
    'resolved', true, NULL,
    NULL, clock_timestamp()
);

-- Local-only message fixtures.

INSERT INTO public.jcn_support_messages (
    conversation_id,
    sender_type,
    sender_id,
    content,
    client_message_id
)
SELECT
    id,
    'customer',
    customer_id,
    'Private customer question',
    gen_random_uuid()
FROM public.jcn_support_conversations;

SET ROLE service_role;

DO $tests$
DECLARE

    sa text :=
        '10000000-0000-4000-8000-000000000001';

    sb text :=
        '10000000-0000-4000-8000-000000000002';

    sc text :=
        '10000000-0000-4000-8000-000000000003';

    sd text :=
        '10000000-0000-4000-8000-000000000004';

    se text :=
        '10000000-0000-4000-8000-000000000005';

    cq uuid :=
        '20000000-0000-4000-8000-000000000001';

    ca uuid :=
        '20000000-0000-4000-8000-000000000002';

    cb uuid :=
        '20000000-0000-4000-8000-000000000003';

    cl uuid :=
        '20000000-0000-4000-8000-000000000004';

    cm uuid :=
        '20000000-0000-4000-8000-000000000006';

    cr uuid :=
        '20000000-0000-4000-8000-000000000007';

    r jsonb;
    p jsonb;
    foreign_message uuid;

BEGIN

    -- 01: Disabled feature.

    ASSERT public.jcn_support_staff_session_v1(
        'agent-a', sa
    ) IS NULL, '01 disabled support';

    RAISE NOTICE 'PASS 01: Disabled feature blocks staff access';

    UPDATE public.jcn_support_settings
    SET enabled = true,
        mode = 'hybrid'
    WHERE id = 1;


    -- 02: All management roles.

    ASSERT public.jcn_support_staff_session_v1(
        'agent-a', sa
    ) = 'admin', '02 admin';

    ASSERT public.jcn_support_staff_session_v1(
        'agent-b', sb
    ) = 'cashier', '02 cashier';

    ASSERT public.jcn_support_staff_session_v1(
        'agent-c', sc
    ) = 'inventory_staff', '02 inventory';

    ASSERT public.jcn_support_staff_session_v1(
        'agent-d', sd
    ) = 'graphic_designer', '02 designer';

    RAISE NOTICE 'PASS 02: All four management roles authorized';


    -- 03: Wrong session and restricted account.

    ASSERT public.jcn_support_staff_session_v1(
        'agent-a', sb
    ) IS NULL, '03 wrong session';

    ASSERT public.jcn_support_staff_session_v1(
        'agent-e', se
    ) IS NULL, '03 restricted agent';

    RAISE NOTICE 'PASS 03: Foreign session and restricted staff rejected';


    -- 04: Missing preference has safe defaults.

    r := public.jcn_support_staff_availability_v1(
        'agent-c', sc, NULL, NULL
    );

    ASSERT r->>'accepting' = 'false'
       AND r->>'availability' = 'available'
       AND r->>'online' = 'true',
       '04 default preference';

    RAISE NOTICE 'PASS 04: New agent does not automatically accept chats';


    -- 05: Create own availability preference.

    r := public.jcn_support_staff_availability_v1(
        'agent-c', sc, true, 'available'
    );

    ASSERT r->>'role' = 'inventory_staff'
       AND r->>'accepting' = 'true',
       '05 preference creation';

    ASSERT EXISTS (
        SELECT 1
        FROM public.jcn_support_agents
        WHERE agent_id = 'agent-c'
          AND role = 'inventory_staff'
          AND accepting = true
    ), '05 preference storage';

    RAISE NOTICE 'PASS 05: Own availability preference persisted';


    -- 06: Reject invalid preference combinations.

    ASSERT public.jcn_support_staff_availability_v1(
        'agent-c', sc, true, 'busy'
    ) IS NULL, '06 busy accepting';

    ASSERT public.jcn_support_staff_availability_v1(
        'agent-c', sc, false, 'offline'
    ) IS NULL, '06 fake offline status';

    ASSERT public.jcn_support_staff_availability_v1(
        'agent-c', sc, NULL, 'available'
    ) IS NULL, '06 incomplete preference';

    RAISE NOTICE 'PASS 06: Invalid availability combinations rejected';


    -- 07: Inbox contains own chat and eligible queue.

    r := public.jcn_support_staff_inbox_v1(
        'agent-a', sa, NULL, 50
    );

    ASSERT jsonb_array_length(
        r->'conversations'
    ) = 2, '07 incorrect inbox count';

    ASSERT (
        r->'conversations'->0->>'conversation_id'
    )::uuid = cq, '07 queue missing';

    ASSERT (
        r->'conversations'->1->>'conversation_id'
    )::uuid = ca, '07 own conversation missing';

    RAISE NOTICE 'PASS 07: Eligible queue and owned conversation returned';


    -- 08: Queue metadata only.

    ASSERT NOT EXISTS (

        SELECT 1

        FROM jsonb_array_elements(
            r->'conversations'
        ) AS q(item)

        WHERE item ? 'customer_id'
           OR item ? 'content'
           OR item ? 'ai_claim_token'
           OR item ? 'ai_reply_to'

    ), '08 sensitive inbox fields';

    RAISE NOTICE 'PASS 08: Inbox excludes private chat content and credentials';


    -- 09: Pagination.

    r := public.jcn_support_staff_inbox_v1(
        'agent-a', sa, NULL, 1
    );

    p := public.jcn_support_staff_inbox_v1(
        'agent-a',
        sa,
        (r->>'next_after_id')::uuid,
        1
    );

    ASSERT (
        r->'conversations'->0->>'conversation_id'
    )::uuid = cq, '09 first page';

    ASSERT (
        p->'conversations'->0->>'conversation_id'
    )::uuid = ca, '09 second page';

    RAISE NOTICE 'PASS 09: Inbox pagination verified';


    -- 10: Busy agent retains own conversations.

    r := public.jcn_support_staff_availability_v1(
        'agent-a', sa, false, 'busy'
    );

    ASSERT r->>'availability' = 'busy',
        '10 busy preference';

    r := public.jcn_support_staff_inbox_v1(
        'agent-a', sa, NULL, 50
    );

    ASSERT jsonb_array_length(
        r->'conversations'
    ) = 1, '10 busy inbox count';

    ASSERT (
        r->'conversations'->0->>'conversation_id'
    )::uuid = ca, '10 owner lost';

    RAISE NOTICE 'PASS 10: Busy agent retains assigned chat only';


    -- 11: Away also blocks new conversations.

    r := public.jcn_support_staff_availability_v1(
        'agent-a', sa, false, 'away'
    );

    r := public.jcn_support_staff_inbox_v1(
        'agent-a', sa, NULL, 50
    );

    ASSERT jsonb_array_length(
        r->'conversations'
    ) = 1, '11 away queue';

    RAISE NOTICE 'PASS 11: Away agent excluded from new queue';

    r := public.jcn_support_staff_availability_v1(
        'agent-a', sa, true, 'available'
    );


    -- 12: Queue history cannot be read
    -- before ownership is acquired.

    ASSERT public.jcn_support_staff_history_v1(
        'agent-a', sa, cq, NULL, 50
    ) IS NULL, '12 pre-accept history';

    RAISE NOTICE 'PASS 12: Unaccepted conversation history protected';


    -- 13: Staff cannot read another owner's chat.

    ASSERT public.jcn_support_staff_history_v1(
        'agent-a', sa, cb, NULL, 50
    ) IS NULL, '13 foreign owner history';

    RAISE NOTICE 'PASS 13: Cross-agent conversation history blocked';


    -- 14: Assigned owner can retrieve history.

    r := public.jcn_support_staff_history_v1(
        'agent-a', sa, ca, NULL, 50
    );

    ASSERT jsonb_array_length(
        r->'messages'
    ) = 1, '14 owner history unavailable';

    ASSERT (
        r->'messages'->0->>'content'
    ) = 'Private customer question',
        '14 missing content';

    ASSERT NOT (
        r->'messages'->0 ? 'client_message_id'
    ), '14 client key leaked';

    RAISE NOTICE 'PASS 14: Authorized history returned without retry keys';


    -- 15: History requires exact live session.

    ASSERT public.jcn_support_staff_history_v1(
        'agent-a', sb, ca, NULL, 50
    ) IS NULL, '15 wrong history session';

    RAISE NOTICE 'PASS 15: Staff history requires authenticated session';


    -- 16: Foreign message cursor rejected.

    SELECT id INTO foreign_message
    FROM public.jcn_support_messages
    WHERE conversation_id = cb
    LIMIT 1;

    ASSERT public.jcn_support_staff_history_v1(
        'agent-a', sa, ca, foreign_message, 50
    ) IS NULL, '16 foreign message cursor';

    RAISE NOTICE 'PASS 16: Foreign history cursor rejected';


    -- 17: Resolved conversation protected.

    ASSERT public.jcn_support_staff_history_v1(
        'agent-a', sa, cr, NULL, 50
    ) IS NULL, '17 resolved history';

    RAISE NOTICE 'PASS 17: Resolved chat excluded from active staff history';


    -- 18: Human-only mode includes
    -- waiting conversations without AI deadline.

    UPDATE public.jcn_support_settings
    SET mode = 'human_only'
    WHERE id = 1;

    r := public.jcn_support_staff_inbox_v1(
        'agent-a', sa, NULL, 50
    );

    ASSERT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
            r->'conversations'
        ) AS q(item)
        WHERE (item->>'conversation_id')::uuid = cl
    ), '18 human-only queue';

    RAISE NOTICE 'PASS 18: Human-only waiting queue retained';


    -- 19: AI-only mode removes takeover queue.

    UPDATE public.jcn_support_settings
    SET mode = 'ai_only'
    WHERE id = 1;

    r := public.jcn_support_staff_inbox_v1(
        'agent-a', sa, NULL, 50
    );

    ASSERT jsonb_array_length(
        r->'conversations'
    ) = 1, '19 AI-only takeover queue';

    RAISE NOTICE 'PASS 19: AI-only mode hides unassigned queue';


    -- 20: Manual takeover mode exposes
    -- eligible AI conversations.

    UPDATE public.jcn_support_settings
    SET mode = 'manual_takeover'
    WHERE id = 1;

    r := public.jcn_support_staff_inbox_v1(
        'agent-a', sa, NULL, 50
    );

    ASSERT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
            r->'conversations'
        ) AS q(item)
        WHERE (item->>'conversation_id')::uuid = cm
    ), '20 manual takeover candidate';

    RAISE NOTICE 'PASS 20: Manual takeover candidates available';


    -- 21: Active AI lease excludes takeover.

    r := public.jcn_support_dispatch_v1(cm, 0);

    ASSERT r->>'action' = 'CLAIM_AI',
        '21 AI lease preparation';

    r := public.jcn_support_staff_inbox_v1(
        'agent-a', sa, NULL, 50
    );

    ASSERT NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
            r->'conversations'
        ) AS q(item)
        WHERE (item->>'conversation_id')::uuid = cm
    ), '21 active AI lease exposed';

    RAISE NOTICE 'PASS 21: Active AI claim hides takeover candidate';


    -- 22: Customer restriction applies to
    -- previously assigned staff history.

    UPDATE public.customer_users
    SET status = 'restricted'
    WHERE id = 'customer-a';

    ASSERT public.jcn_support_staff_history_v1(
        'agent-a', sa, ca, NULL, 50
    ) IS NULL, '22 restricted customer history';

    RAISE NOTICE 'PASS 22: Restricted customer history blocked';

    UPDATE public.customer_users
    SET status = 'active'
    WHERE id = 'customer-a';


    -- 23: Stale heartbeat blocks staff access.

    UPDATE public.staff_presence_sessions
    SET last_seen_at =
        clock_timestamp() - interval '10 minutes'
    WHERE id::text = sa;

    ASSERT public.jcn_support_staff_inbox_v1(
        'agent-a', sa, NULL, 50
    ) IS NULL, '23 stale inbox session';

    ASSERT public.jcn_support_staff_availability_v1(
        'agent-a', sa, true, 'available'
    ) IS NULL, '23 stale preference session';

    RAISE NOTICE 'PASS 23: Stale heartbeat blocks staff operations';


    -- 24: Logged-out staff cannot read inbox.

    UPDATE public.staff_presence_sessions
    SET logout_at = clock_timestamp()
    WHERE id::text = sb;

    ASSERT public.jcn_support_staff_inbox_v1(
        'agent-b', sb, NULL, 50
    ) IS NULL, '24 logged-out session';

    RAISE NOTICE 'PASS 24: Logged-out staff access blocked';

END;
$tests$;

RESET ROLE;


DO $security$
DECLARE

    r text;
    f text;

BEGIN

    FOREACH r IN ARRAY
        ARRAY['anon', 'authenticated']

    LOOP

        FOREACH f IN ARRAY ARRAY[

            'public.jcn_support_staff_session_v1(text,text)',

            'public.jcn_support_staff_availability_v1(text,text,boolean,text)',

            'public.jcn_support_staff_inbox_v1(text,text,uuid,integer)',

            'public.jcn_support_staff_history_v1(text,text,uuid,uuid,integer)'

        ]

        LOOP

            ASSERT NOT has_function_privilege(
                r, f, 'EXECUTE'
            ), '25 unauthorized RPC permission';

        END LOOP;

    END LOOP;

    RAISE NOTICE 'PASS 25: Browser RPC privileges denied';

END;
$security$;


SET ROLE authenticated;

DO $deny$
BEGIN

    BEGIN

        PERFORM public.jcn_support_staff_inbox_v1(
            'agent-a',
            '10000000-0000-4000-8000-000000000001',
            NULL,
            50
        );

        RAISE EXCEPTION
            '26 unauthorized execution permitted';

    EXCEPTION WHEN insufficient_privilege THEN

        RAISE NOTICE
            'PASS 26: Direct browser inbox execution rejected';

    END;

END;
$deny$;

RESET ROLE;