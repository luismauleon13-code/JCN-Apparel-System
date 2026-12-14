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


\ir ../sql/jcn_smart_support_design_metadata_REVIEW_ONLY.sql

SET plpgsql.check_asserts = on;

SET ROLE service_role;

DO $tests$
DECLARE

    concept jsonb := '{
      "title":"Minimal Typography",
      "text":"CREATE",
      "description":"Clean typography.",
      "placement":"front"
    }'::jsonb;

    metadata jsonb;

BEGIN

    metadata := jsonb_build_object(
        'design_concept',
        concept || '{"secret":"private"}'::jsonb,
        'private_token',
        'synthetic-secret'
    );

    ASSERT public.jcn_support_public_design_v1(
        'ai', metadata
    ) = concept;

    RAISE NOTICE 'PASS 01: Valid AI design projected';


    ASSERT public.jcn_support_public_design_v1(
        'customer', metadata
    ) IS NULL;

    ASSERT public.jcn_support_public_design_v1(
        'agent', metadata
    ) IS NULL;

    ASSERT public.jcn_support_public_design_v1(
        'system', metadata
    ) IS NULL;

    RAISE NOTICE 'PASS 02: Non-AI metadata excluded';


    ASSERT public.jcn_support_public_design_v1(
        'ai', '{}'::jsonb
    ) IS NULL;

    ASSERT public.jcn_support_public_design_v1(
        'ai', NULL
    ) IS NULL;

    RAISE NOTICE 'PASS 03: Missing optional design supported';


    ASSERT public.jcn_support_public_design_v1(
        'ai', '{"design_concept":[]}'::jsonb
    ) IS NULL;

    ASSERT public.jcn_support_public_design_v1(
        'ai', '{"design_concept":"invalid"}'::jsonb
    ) IS NULL;

    RAISE NOTICE 'PASS 04: Invalid design structures rejected';


    ASSERT public.jcn_support_public_design_v1(
        'ai',
        jsonb_build_object(
            'design_concept',
            concept - 'text'
        )
    ) IS NULL;

    RAISE NOTICE 'PASS 05: Missing required design fields rejected';


    ASSERT public.jcn_support_public_design_v1(
        'ai',
        jsonb_build_object(
            'design_concept',
            concept || '{"placement":"back"}'::jsonb
        )
    ) IS NULL;

    RAISE NOTICE 'PASS 06: Unsupported placement rejected';


    ASSERT public.jcn_support_public_design_v1(
        'ai',
        jsonb_build_object(
            'design_concept',
            concept || jsonb_build_object(
                'title', repeat('x', 61)
            )
        )
    ) IS NULL;

    ASSERT public.jcn_support_public_design_v1(
        'ai',
        jsonb_build_object(
            'design_concept',
            concept || jsonb_build_object(
                'text', repeat('x', 41)
            )
        )
    ) IS NULL;

    ASSERT public.jcn_support_public_design_v1(
        'ai',
        jsonb_build_object(
            'design_concept',
            concept || jsonb_build_object(
                'description', repeat('x', 241)
            )
        )
    ) IS NULL;

    RAISE NOTICE 'PASS 07: Design length limits enforced';


    ASSERT public.jcn_support_public_design_v1(
        'ai',
        jsonb_build_object(
            'design_concept',
            concept || '{"text":"<script>"}'::jsonb
        )
    ) IS NULL;

    RAISE NOTICE 'PASS 08: Markup rejected';


    ASSERT public.jcn_support_public_design_v1(
        'ai',
        jsonb_build_object(
            'design_concept',
            concept || '{"text":"javascript:alert(1)"}'::jsonb
        )
    ) IS NULL;

    ASSERT public.jcn_support_public_design_v1(
        'ai',
        jsonb_build_object(
            'design_concept',
            concept || '{"text":"https://example.invalid"}'::jsonb
        )
    ) IS NULL;

    RAISE NOTICE 'PASS 09: Unsafe URL content rejected';


    ASSERT public.jcn_support_public_design_v1(
        'ai', metadata
    )->>'secret' IS NULL;

    ASSERT public.jcn_support_public_design_v1(
        'ai', metadata
    )->>'private_token' IS NULL;

    RAISE NOTICE 'PASS 10: Private and unknown metadata excluded';

END;
$tests$;

RESET ROLE;


-- Exercise the actual persistence and history RPCs.

INSERT INTO public.customer_users (id, status)
VALUES
    ('90000000-0000-4000-8000-000000000001', 'active'),
    ('90000000-0000-4000-8000-000000000002', 'active');

UPDATE public.jcn_support_settings
SET enabled = true,
    mode = 'hybrid'
WHERE id = 1;

SET ROLE service_role;

DO $history$
DECLARE

    customer_id text :=
        '90000000-0000-4000-8000-000000000001';

    other_id text :=
        '90000000-0000-4000-8000-000000000002';

    cid uuid;
    r jsonb;
    claim uuid;
    ai_id uuid;
    message jsonb;

    concept jsonb := '{
      "title":"Urban Expression",
      "text":"MAKE YOUR MARK",
      "description":"Bold typography.",
      "placement":"front"
    }'::jsonb;

BEGIN

    r := public.jcn_support_open_customer_v1(
        customer_id
    );

    ASSERT r IS NOT NULL;

    cid := (r->>'conversation_id')::uuid;

    r := public.jcn_support_append_customer_v1(
        customer_id,
        cid,
        '91000000-0000-4000-8000-000000000001',
        'Suggest a streetwear design.'
    );

    ASSERT r IS NOT NULL;

    r := public.jcn_support_dispatch_v1(
        cid,
        (r->>'version')::bigint
    );

    ASSERT r->>'action' = 'CLAIM_AI';

    claim := (r->>'claim_token')::uuid;

    ai_id := public.jcn_support_finish_ai_v1(
        cid,
        claim,
        'Suggested design: Urban Expression.',
        jsonb_build_object(
            'source', 'jcn_smart_support',
            'design_concept', concept,
            'internal_secret', 'synthetic-secret'
        )
    );

    ASSERT ai_id IS NOT NULL;

    RAISE NOTICE 'PASS 11: Actual AI persistence contract';


    r := public.jcn_support_customer_history_v1(
        customer_id,
        cid,
        NULL,
        50
    );

    ASSERT jsonb_array_length(r->'messages') = 2;

    SELECT value
    INTO message
    FROM jsonb_array_elements(r->'messages')
    WHERE value->>'id' = ai_id::text;

    ASSERT message->'design_concept' = concept;

    ASSERT NOT (message ? 'metadata');

    ASSERT NOT (message ? 'internal_secret');

    RAISE NOTICE 'PASS 12: History returns safe persisted design';


    SELECT value
    INTO message
    FROM jsonb_array_elements(r->'messages')
    WHERE value->>'sender_type' = 'customer';

    ASSERT message->>'design_concept' IS NULL;

    RAISE NOTICE 'PASS 13: Ordinary messages preserved';


    ASSERT public.jcn_support_customer_history_v1(
        other_id,
        cid,
        NULL,
        50
    ) IS NULL;

    RAISE NOTICE 'PASS 14: Foreign customer history denied';


    r := public.jcn_support_customer_history_v1(
        customer_id,
        cid,
        NULL,
        1
    );

    ASSERT jsonb_array_length(r->'messages') = 1;

    ASSERT r->'messages'->0->'design_concept' = concept;

    r := public.jcn_support_customer_history_v1(
        customer_id,
        cid,
        (r->>'next_before_message_id')::uuid,
        1
    );

    ASSERT r->'messages'->0->>'sender_type' = 'customer';

    RAISE NOTICE 'PASS 15: Existing history pagination preserved';

END;
$history$;

RESET ROLE;

DO $security$
BEGIN

    ASSERT NOT has_function_privilege(
        'anon',
        'public.jcn_support_public_design_v1(text,jsonb)',
        'EXECUTE'
    );

    ASSERT NOT has_function_privilege(
        'authenticated',
        'public.jcn_support_public_design_v1(text,jsonb)',
        'EXECUTE'
    );

    ASSERT NOT has_function_privilege(
        'authenticated',
        'public.jcn_support_customer_history_v1(text,uuid,uuid,integer)',
        'EXECUTE'
    );

    ASSERT has_function_privilege(
        'service_role',
        'public.jcn_support_public_design_v1(text,jsonb)',
        'EXECUTE'
    );

    RAISE NOTICE 'PASS 16: Server-only RPC permissions preserved';

END;
$security$;