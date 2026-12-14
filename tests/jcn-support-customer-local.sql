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

INSERT INTO public.customer_users
    (id, status)
VALUES
    ('customer-a', 'active'),
    ('customer-b', 'active'),
    ('customer-c', 'restricted');

SET ROLE service_role;

DO $tests$
DECLARE
    c uuid;
    c2 uuid;
    other_chat uuid;

    msg1 uuid;
    msg2 uuid;
    other_msg uuid;

    key1 uuid := gen_random_uuid();
    key2 uuid := gen_random_uuid();
    lease uuid := gen_random_uuid();

    r jsonb;
    page1 jsonb;
    page2 jsonb;

    original_wait timestamptz;
BEGIN

    -- 01: Disabled feature.

    IF public.jcn_support_open_customer_v1(
        'customer-a'
    ) IS NOT NULL THEN
        RAISE EXCEPTION '01 disabled feature';
    END IF;

    RAISE NOTICE 'PASS 01: Disabled feature blocked';

    UPDATE public.jcn_support_settings
    SET enabled = true
    WHERE id = 1;

    -- 02: Unknown customer.

    IF public.jcn_support_open_customer_v1(
        'unknown-customer'
    ) IS NOT NULL THEN
        RAISE EXCEPTION '02 unknown customer accepted';
    END IF;

    RAISE NOTICE 'PASS 02: Unknown customer blocked';

    -- 03: Restricted customer.

    IF public.jcn_support_open_customer_v1(
        'customer-c'
    ) IS NOT NULL THEN
        RAISE EXCEPTION '03 restricted customer accepted';
    END IF;

    RAISE NOTICE 'PASS 03: Restricted customer blocked';

    -- 04: Open conversation.

    r := public.jcn_support_open_customer_v1(
        'customer-a'
    );

    c := (r->>'conversation_id')::uuid;

    IF c IS NULL
       OR r->>'state' IS DISTINCT FROM 'ai'
       OR r->>'version' IS DISTINCT FROM '0' THEN
        RAISE EXCEPTION '04 open failed';
    END IF;

    RAISE NOTICE 'PASS 04: Customer conversation created';

    -- 05: Reuse open conversation.

    r := public.jcn_support_open_customer_v1(
        'customer-a'
    );

    IF (r->>'conversation_id')::uuid
       IS DISTINCT FROM c THEN
        RAISE EXCEPTION '05 duplicate chat created';
    END IF;

    RAISE NOTICE 'PASS 05: Existing open chat reused';

    -- 06: Save customer message.

    r := public.jcn_support_append_customer_v1(
        'customer-a', c, key1, 'Original question'
    );

    msg1 := (r->>'message_id')::uuid;

    IF msg1 IS NULL
       OR r->>'duplicate' IS DISTINCT FROM 'false'
       OR r->>'version' IS DISTINCT FROM '1' THEN
        RAISE EXCEPTION '06 append failed';
    END IF;

    RAISE NOTICE 'PASS 06: Customer message persisted';

    -- 07: Same-key retry.

    r := public.jcn_support_append_customer_v1(
        'customer-a', c, key1, 'Original question'
    );

    IF (r->>'message_id')::uuid
          IS DISTINCT FROM msg1
       OR r->>'duplicate' IS DISTINCT FROM 'true'
       OR r->>'version' IS DISTINCT FROM '1' THEN
        RAISE EXCEPTION '07 retry failed';
    END IF;

    RAISE NOTICE 'PASS 07: Retry returned original message';

    -- 08: Same key with different text.

    IF public.jcn_support_append_customer_v1(
        'customer-a', c, key1, 'Different message'
    ) IS NOT NULL THEN
        RAISE EXCEPTION '08 conflicting retry accepted';
    END IF;

    RAISE NOTICE 'PASS 08: Conflicting message key rejected';

    -- 09: Another customer cannot append.

    IF public.jcn_support_append_customer_v1(
        'customer-b', c, gen_random_uuid(), 'Unauthorized'
    ) IS NOT NULL THEN
        RAISE EXCEPTION '09 foreign conversation modified';
    END IF;

    RAISE NOTICE 'PASS 09: Cross-customer append rejected';

    -- 10: Invalid messages.

    IF public.jcn_support_append_customer_v1(
        'customer-a', c, gen_random_uuid(), repeat('x', 601)
    ) IS NOT NULL

    OR public.jcn_support_append_customer_v1(
        'customer-a', c, gen_random_uuid(), E' \n\t '
    ) IS NOT NULL

    OR public.jcn_support_append_customer_v1(
        'customer-a', c, NULL, 'Missing key'
    ) IS NOT NULL THEN

        RAISE EXCEPTION '10 invalid input accepted';

    END IF;

    RAISE NOTICE 'PASS 10: Invalid messages blocked';

    -- 11: Acquire existing AI lease.

    IF public.jcn_support_try_claim_v1(
        c, 1, 'ai', NULL, lease, msg1
    ) IS DISTINCT FROM 2 THEN
        RAISE EXCEPTION '11 AI claim failed';
    END IF;

    RAISE NOTICE 'PASS 11: AI lease acquired';

    -- 12: Append while AI response is processing.

    r := public.jcn_support_append_customer_v1(
        'customer-a', c, key2, 'Follow-up question'
    );

    msg2 := (r->>'message_id')::uuid;

    IF msg2 IS NULL
       OR r->>'version' IS DISTINCT FROM '3'
       OR NOT EXISTS (
           SELECT 1
           FROM public.jcn_support_conversations
           WHERE id = c
             AND ai_claim_token = lease
             AND ai_reply_to = msg1
       ) THEN
        RAISE EXCEPTION '12 AI claim was disturbed';
    END IF;

    RAISE NOTICE 'PASS 12: New message preserves AI lease';

    -- 13: Existing AI completion still succeeds.

    IF public.jcn_support_finish_ai_v1(
        c, lease, 'AI test response', '{}'::jsonb
    ) IS NULL THEN
        RAISE EXCEPTION '13 AI completion failed';
    END IF;

    RAISE NOTICE 'PASS 13: AI completion remains compatible';

    -- 14: Customer history.

    r := public.jcn_support_customer_history_v1(
        'customer-a', c, NULL, 50
    );

    IF jsonb_array_length(r->'messages')
       IS DISTINCT FROM 3 THEN
        RAISE EXCEPTION '14 incorrect history';
    END IF;

    RAISE NOTICE 'PASS 14: Complete history retrieved';

    -- 15: Cross-account read denied.

    IF public.jcn_support_customer_history_v1(
        'customer-b', c, NULL, 50
    ) IS NOT NULL THEN
        RAISE EXCEPTION '15 customer history leaked';
    END IF;

    RAISE NOTICE 'PASS 15: Foreign customer history blocked';

    -- 16: Pagination.

    page1 := public.jcn_support_customer_history_v1(
        'customer-a', c, NULL, 2
    );

    page2 := public.jcn_support_customer_history_v1(
        'customer-a',
        c,
        (page1->>'next_before_message_id')::uuid,
        2
    );

    IF jsonb_array_length(page1->'messages')
          IS DISTINCT FROM 2
       OR jsonb_array_length(page2->'messages')
          IS DISTINCT FROM 1 THEN
        RAISE EXCEPTION '16 pagination failed';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
            page1->'messages'
        ) AS a(item)
        JOIN jsonb_array_elements(
            page2->'messages'
        ) AS b(item)
          ON a.item->>'id' = b.item->>'id'
    ) THEN
        RAISE EXCEPTION '16 duplicate page messages';
    END IF;

    RAISE NOTICE 'PASS 16: History pagination verified';

    -- 17: Cursor from another conversation.

    r := public.jcn_support_open_customer_v1(
        'customer-b'
    );

    other_chat := (r->>'conversation_id')::uuid;

    r := public.jcn_support_append_customer_v1(
        'customer-b',
        other_chat,
        gen_random_uuid(),
        'Other customer message'
    );

    other_msg := (r->>'message_id')::uuid;

    IF other_msg IS NULL
       OR public.jcn_support_customer_history_v1(
           'customer-a', c, other_msg, 50
       ) IS NOT NULL THEN
        RAISE EXCEPTION '17 foreign cursor accepted';
    END IF;

    RAISE NOTICE 'PASS 17: Foreign history cursor blocked';

    -- 18: Queue deadline remains unchanged.

    r := public.jcn_support_lifecycle_v1(
        c, 4, 'queue',
        NULL, NULL, NULL, NULL, NULL
    );

    IF r->>'version' IS DISTINCT FROM '5' THEN
        RAISE EXCEPTION '18 queue preparation failed';
    END IF;

    SELECT waiting_since
    INTO original_wait
    FROM public.jcn_support_conversations
    WHERE id = c;

    r := public.jcn_support_append_customer_v1(
        'customer-a',
        c,
        gen_random_uuid(),
        'Another follow-up while waiting'
    );

    IF r->>'state' IS DISTINCT FROM 'waiting'
       OR r->>'version' IS DISTINCT FROM '6'
       OR NOT EXISTS (
           SELECT 1
           FROM public.jcn_support_conversations
           WHERE id = c
             AND waiting_since = original_wait
       ) THEN
        RAISE EXCEPTION '18 queue deadline changed';
    END IF;

    RAISE NOTICE 'PASS 18: Waiting deadline preserved';

    -- 19: Resolved conversation rejects new content.
    -- Direct state update is a local test fixture.

    UPDATE public.jcn_support_conversations
    SET state = 'resolved',
        waiting_since = NULL,
        resolved_at = clock_timestamp(),
        version = version + 1
    WHERE id = c;

    IF public.jcn_support_append_customer_v1(
        'customer-a',
        c,
        gen_random_uuid(),
        'Message after resolution'
    ) IS NOT NULL THEN
        RAISE EXCEPTION '19 resolved chat modified';
    END IF;

    RAISE NOTICE 'PASS 19: Resolved chat protected';

    -- 20: Original retry remains identifiable.

    r := public.jcn_support_append_customer_v1(
        'customer-a', c, key1, 'Original question'
    );

    IF (r->>'message_id')::uuid
          IS DISTINCT FROM msg1
       OR r->>'duplicate' IS DISTINCT FROM 'true' THEN
        RAISE EXCEPTION '20 original retry lost';
    END IF;

    RAISE NOTICE 'PASS 20: Closed chat retry preserved';

    -- 21: Closed conversation remains readable.

    r := public.jcn_support_customer_history_v1(
        'customer-a', c, NULL, 50
    );

    IF r->>'state' IS DISTINCT FROM 'resolved'
       OR jsonb_array_length(r->'messages')
          IS DISTINCT FROM 4 THEN
        RAISE EXCEPTION '21 closed history lost';
    END IF;

    RAISE NOTICE 'PASS 21: Resolved history retained';

    -- 22: New conversation after resolution.

    r := public.jcn_support_open_customer_v1(
        'customer-a'
    );

    c2 := (r->>'conversation_id')::uuid;

    IF c2 IS NULL OR c2 = c THEN
        RAISE EXCEPTION '22 new chat failed';
    END IF;

    RAISE NOTICE 'PASS 22: New conversation permitted';

    -- 23: Restriction takes effect on existing history.

    UPDATE public.customer_users
    SET status = 'restricted'
    WHERE id = 'customer-a';

    IF public.jcn_support_customer_history_v1(
        'customer-a', c, NULL, 50
    ) IS NOT NULL THEN
        RAISE EXCEPTION '23 restricted read allowed';
    END IF;

    RAISE NOTICE 'PASS 23: Restricted history access blocked';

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
            'public.jcn_support_customer_allowed_v1(text)',
            'public.jcn_support_open_customer_v1(text)',
            'public.jcn_support_append_customer_v1(text,uuid,uuid,text)',
            'public.jcn_support_customer_history_v1(text,uuid,uuid,integer)'
        ]
        LOOP

            IF has_function_privilege(
                r, f, 'EXECUTE'
            ) THEN
                RAISE EXCEPTION
                    '24 unauthorized RPC permission';
            END IF;

        END LOOP;

    END LOOP;

    RAISE NOTICE 'PASS 24: Browser RPC privileges denied';

END;
$security$;

SET ROLE authenticated;

DO $deny$
BEGIN

    BEGIN

        PERFORM public.jcn_support_open_customer_v1(
            'customer-b'
        );

        RAISE EXCEPTION
            '25 unauthorized execution allowed';

    EXCEPTION WHEN insufficient_privilege THEN

        RAISE NOTICE
            'PASS 25: Direct browser RPC rejected';

    END;

END;
$deny$;

RESET ROLE;