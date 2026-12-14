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

INSERT INTO public.customer_users (id, status)
VALUES
    ('customer-a', 'active'),
    ('customer-b', 'active');

INSERT INTO public.admin_users (id, role, status)
VALUES
    ('agent-a', 'admin', 'active');

INSERT INTO public.jcn_support_agents (
    agent_id, role, accepting, availability
)
VALUES
    ('agent-a', 'admin', true, 'available');

INSERT INTO public.staff_presence_sessions (
    id, staff_id, last_seen_at, expires_at
)
VALUES (
    '10000000-0000-4000-8000-000000000001',
    'agent-a',
    clock_timestamp(),
    clock_timestamp() + interval '1 hour'
);

SET plpgsql.check_asserts = on;

SET ROLE service_role;

DO $tests$
DECLARE

    c uuid;
    c2 uuid;

    m1 uuid;
    m2 uuid;
    m3 uuid;
    m4 uuid;
    m5 uuid;
    m6 uuid;

    r jsonb;
    q jsonb;

    v bigint;
    lease uuid;
    human_reply uuid;

    sid text :=
        '10000000-0000-4000-8000-000000000001';

BEGIN

    -- 01: Disabled dispatch.

    INSERT INTO public.jcn_support_conversations (
        customer_id
    )
    VALUES ('customer-a')
    RETURNING id INTO c;

    ASSERT public.jcn_support_dispatch_v1(c, 0)
        IS NULL, '01 disabled dispatch';

    RAISE NOTICE 'PASS 01: Disabled dispatch blocked';

    UPDATE public.jcn_support_settings
    SET enabled = true
    WHERE id = 1;

    r := public.jcn_support_append_customer_v1(
        'customer-a', c, gen_random_uuid(),
        'First customer question'
    );

    m1 := (r->>'message_id')::uuid;
    v := (r->>'version')::bigint;

    -- 02: Stale version.

    ASSERT public.jcn_support_dispatch_v1(c, v - 1)
        IS NULL, '02 stale version';

    RAISE NOTICE 'PASS 02: Stale dispatch rejected';

    -- 03: First response must be AI.

    r := public.jcn_support_dispatch_v1(c, v);

    ASSERT r->>'action' = 'CLAIM_AI'
        AND (r->>'message_id')::uuid = m1,
        '03 first response';

    lease := (r->>'claim_token')::uuid;

    RAISE NOTICE 'PASS 03: AI first response despite online agent';

    -- 04: Append during active AI claim.

    r := public.jcn_support_append_customer_v1(
        'customer-a', c, gen_random_uuid(),
        'Second customer question'
    );

    m2 := (r->>'message_id')::uuid;
    v := (r->>'version')::bigint;

    r := public.jcn_support_dispatch_v1(c, v);

    ASSERT r->>'action' = 'DEFER',
        '04 duplicate AI dispatch';

    RAISE NOTICE 'PASS 04: Active AI lease prevents overlap';

    -- 05: Complete first reply and advance FIFO.

    ASSERT public.jcn_support_finish_ai_v1(
        c, lease, 'First AI reply', '{}'::jsonb
    ) IS NOT NULL, '05 AI completion';

    ASSERT public.jcn_support_pending_message_v1(c)
        = m2, '05 pending message';

    RAISE NOTICE 'PASS 05: Completed message removed from pending queue';

    SELECT version INTO v
    FROM public.jcn_support_conversations
    WHERE id = c;

    -- 06: Follow-up enters human queue.

    q := public.jcn_support_dispatch_v1(c, v);

    ASSERT q->>'action' = 'WAIT_HUMAN'
        AND (q->>'message_id')::uuid = m2,
        '06 human queue';

    v := (q->>'version')::bigint;

    RAISE NOTICE 'PASS 06: Follow-up routed to available human';

    -- 07: Preserve queue deadline.

    r := public.jcn_support_dispatch_v1(c, v);

    ASSERT r->>'waiting_since' = q->>'waiting_since'
        AND r->>'deadline' = q->>'deadline'
        AND (r->>'version')::bigint = v,
        '07 waiting deadline';

    RAISE NOTICE 'PASS 07: Existing deadline preserved';

    -- 08: Simulate elapsed handover timeout.

    UPDATE public.jcn_support_conversations
    SET waiting_since =
        clock_timestamp() - interval '61 seconds'
    WHERE id = c;

    r := public.jcn_support_dispatch_v1(c, v);

    ASSERT r->>'action' = 'CLAIM_AI'
        AND (r->>'message_id')::uuid = m2,
        '08 timeout fallback';

    lease := (r->>'claim_token')::uuid;

    RAISE NOTICE 'PASS 08: Timeout grants AI ownership';

    ASSERT public.jcn_support_finish_ai_v1(
        c, lease, 'Second AI reply', '{}'::jsonb
    ) IS NOT NULL, '08 complete fallback';

    -- 09: No duplicate response after completion.

    SELECT version INTO v
    FROM public.jcn_support_conversations
    WHERE id = c;

    r := public.jcn_support_dispatch_v1(c, v);

    ASSERT r->>'action' = 'IDLE'
        AND public.jcn_support_pending_message_v1(c)
            IS NULL, '09 empty pending queue';

    RAISE NOTICE 'PASS 09: Answered conversation becomes idle';

    -- Prepare two new pending messages.

    r := public.jcn_support_append_customer_v1(
        'customer-a', c, gen_random_uuid(),
        'Third customer question'
    );

    m3 := (r->>'message_id')::uuid;

    r := public.jcn_support_append_customer_v1(
        'customer-a', c, gen_random_uuid(),
        'Fourth customer question'
    );

    m4 := (r->>'message_id')::uuid;
    v := (r->>'version')::bigint;

    r := public.jcn_support_dispatch_v1(c, v);

    ASSERT r->>'action' = 'WAIT_HUMAN',
        'Queue preparation';

    v := (r->>'version')::bigint;

    -- 10: Accept conversation.

    r := public.jcn_support_lifecycle_v1(
        c, v, 'accept',
        'agent-a', sid,
        NULL, NULL, NULL
    );

    ASSERT r->>'state' = 'human',
        '10 agent assignment';

    v := (r->>'version')::bigint;

    r := public.jcn_support_dispatch_v1(c, v);

    ASSERT r->>'action' = 'HUMAN_OWNED',
        '10 human ownership';

    RAISE NOTICE 'PASS 10: Assigned human retains conversation';

    -- 11: Human response binds to oldest message.

    r := public.jcn_support_lifecycle_v1(
        c, v, 'reply',
        'agent-a', sid,
        NULL, 'Human support reply', gen_random_uuid()
    );

    human_reply := (r->>'message_id')::uuid;
    v := (r->>'version')::bigint;

    ASSERT EXISTS (
        SELECT 1
        FROM public.jcn_support_messages
        WHERE id = human_reply
          AND reply_to_id = m3
    ), '11 human reply association';

    RAISE NOTICE 'PASS 11: Human response linked to oldest pending message';

    -- 12: Other messages remain pending.

    ASSERT public.jcn_support_pending_message_v1(c)
        = m4, '12 pending follow-up';

    RAISE NOTICE 'PASS 12: Other unanswered messages retained';

    -- 13: Explicit return to AI.

    r := public.jcn_support_lifecycle_v1(
        c, v, 'return_ai',
        'agent-a', sid,
        NULL, NULL, NULL
    );

    v := (r->>'version')::bigint;

    r := public.jcn_support_dispatch_v1(c, v);

    ASSERT r->>'action' = 'CLAIM_AI'
        AND (r->>'message_id')::uuid = m4,
        '13 return to AI';

    lease := (r->>'claim_token')::uuid;

    RAISE NOTICE 'PASS 13: Return-to-AI bypasses immediate requeue';

    -- 14: Resume intention clears after success.

    ASSERT public.jcn_support_finish_ai_v1(
        c, lease, 'Resumed AI reply', '{}'::jsonb
    ) IS NOT NULL, '14 AI completion';

    ASSERT EXISTS (
        SELECT 1
        FROM public.jcn_support_conversations
        WHERE id = c
          AND resume_ai_once = false
    ), '14 resume intention';

    RAISE NOTICE 'PASS 14: Successful AI reply clears resume intention';

    -- Prepare offline recovery scenario.

    r := public.jcn_support_append_customer_v1(
        'customer-a', c, gen_random_uuid(),
        'Fifth customer question'
    );

    m5 := (r->>'message_id')::uuid;
    v := (r->>'version')::bigint;

    r := public.jcn_support_dispatch_v1(c, v);

    v := (r->>'version')::bigint;

    r := public.jcn_support_lifecycle_v1(
        c, v, 'accept',
        'agent-a', sid,
        NULL, NULL, NULL
    );

    v := (r->>'version')::bigint;

    UPDATE public.staff_presence_sessions
    SET logout_at = clock_timestamp()
    WHERE id::text = sid;

    -- 15: Offline owner recovery.

    r := public.jcn_support_dispatch_v1(c, v);

    ASSERT r->>'action' = 'RECHECK'
        AND r->>'state' = 'ai',
        '15 offline recovery';

    v := (r->>'version')::bigint;

    RAISE NOTICE 'PASS 15: Disconnected owner released';

    -- 16: Pending question moves to AI.

    r := public.jcn_support_dispatch_v1(c, v);

    ASSERT r->>'action' = 'CLAIM_AI'
        AND (r->>'message_id')::uuid = m5,
        '16 offline fallback';

    lease := (r->>'claim_token')::uuid;

    ASSERT public.jcn_support_finish_ai_v1(
        c, lease, 'Offline fallback reply', '{}'::jsonb
    ) IS NOT NULL, '16 complete offline fallback';

    RAISE NOTICE 'PASS 16: Pending message processed after offline recovery';

    -- 17: Human-only mode.

    UPDATE public.jcn_support_settings
    SET mode = 'human_only'
    WHERE id = 1;

    r := public.jcn_support_open_customer_v1(
        'customer-b'
    );

    c2 := (r->>'conversation_id')::uuid;

    r := public.jcn_support_append_customer_v1(
        'customer-b', c2, gen_random_uuid(),
        'Human-only question'
    );

    m6 := (r->>'message_id')::uuid;
    v := (r->>'version')::bigint;

    r := public.jcn_support_dispatch_v1(c2, v);

    ASSERT r->>'action' = 'WAIT_HUMAN'
        AND r->>'deadline' IS NULL,
        '17 human-only queue';

    v := (r->>'version')::bigint;

    RAISE NOTICE 'PASS 17: Human-only mode queues without online agents';

    -- 18: Human-only cannot time out to AI.

    UPDATE public.jcn_support_conversations
    SET waiting_since =
        clock_timestamp() - interval '10 minutes'
    WHERE id = c2;

    r := public.jcn_support_dispatch_v1(c2, v);

    ASSERT r->>'action' = 'WAIT_HUMAN'
        AND r->>'deadline' IS NULL,
        '18 human-only timeout';

    RAISE NOTICE 'PASS 18: Human-only mode never falls back to AI';

    -- Restore a simulated live session.

    UPDATE public.staff_presence_sessions
    SET logout_at = NULL,
        last_seen_at = clock_timestamp()
    WHERE id::text = sid;

    r := public.jcn_support_lifecycle_v1(
        c2, v, 'accept',
        'agent-a', sid,
        NULL, NULL, NULL
    );

    ASSERT r->>'state' = 'human',
        'Mode transition preparation';

    v := (r->>'version')::bigint;

    -- 19: Reconcile owner after mode change.

    UPDATE public.jcn_support_settings
    SET mode = 'ai_only'
    WHERE id = 1;

    r := public.jcn_support_dispatch_v1(c2, v);

    ASSERT r->>'action' = 'RECHECK'
        AND r->>'state' = 'ai',
        '19 mode reconciliation';

    v := (r->>'version')::bigint;

    RAISE NOTICE 'PASS 19: AI-only mode releases human ownership';

    -- 20: Process pending message in AI-only mode.

    r := public.jcn_support_dispatch_v1(c2, v);

    ASSERT r->>'action' = 'CLAIM_AI'
        AND (r->>'message_id')::uuid = m6,
        '20 AI-only claim';

    lease := (r->>'claim_token')::uuid;

    ASSERT public.jcn_support_finish_ai_v1(
        c2, lease, 'AI-only reply', '{}'::jsonb
    ) IS NOT NULL, '20 AI-only completion';

    RAISE NOTICE 'PASS 20: AI-only mode processes pending message';

    -- 21: Reject duplicate linked response.

    BEGIN

        INSERT INTO public.jcn_support_messages (
            conversation_id,
            sender_type,
            content,
            reply_to_id
        )
        VALUES (
            c2,
            'ai',
            'Duplicate AI reply',
            m6
        );

        RAISE EXCEPTION
            '21 duplicate response was allowed';

    EXCEPTION WHEN unique_violation THEN

        RAISE NOTICE
            'PASS 21: Duplicate linked response rejected';

    END;

    -- 22: Restricted customer blocks dispatch.

    UPDATE public.customer_users
    SET status = 'restricted'
    WHERE id = 'customer-a';

    SELECT version INTO v
    FROM public.jcn_support_conversations
    WHERE id = c;

    ASSERT public.jcn_support_dispatch_v1(c, v)
        IS NULL, '22 restricted account';

    RAISE NOTICE 'PASS 22: Restricted customer dispatch blocked';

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
            'public.jcn_support_pending_message_v1(uuid)',
            'public.jcn_support_resume_intent_v1()',
            'public.jcn_support_link_response_v1()',
            'public.jcn_support_complete_resume_v1()',
            'public.jcn_support_dispatch_v1(uuid,bigint)'
        ]
        LOOP

            ASSERT NOT has_function_privilege(
                r, f, 'EXECUTE'
            ), '23 unauthorized function permission';

        END LOOP;

    END LOOP;

    RAISE NOTICE 'PASS 23: Browser execution privileges denied';

END;
$security$;

SET ROLE authenticated;

DO $deny$
BEGIN

    BEGIN

        PERFORM public.jcn_support_dispatch_v1(
            gen_random_uuid(), 0
        );

        RAISE EXCEPTION
            '24 unauthorized dispatch allowed';

    EXCEPTION WHEN insufficient_privilege THEN

        RAISE NOTICE
            'PASS 24: Direct browser dispatch rejected';

    END;

END;
$deny$;

RESET ROLE;