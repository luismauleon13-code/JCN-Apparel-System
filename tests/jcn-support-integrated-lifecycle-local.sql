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

INSERT INTO public.admin_users(id,role,status) VALUES
('integration-admin','admin','active'),
('integration-cashier','cashier','active'),
('integration-designer','graphic_designer','active');

INSERT INTO public.staff_presence_sessions
(id,staff_id,last_seen_at,expires_at) VALUES
('10000000-0000-4000-8000-000000000001',
 'integration-admin',clock_timestamp(),clock_timestamp()+interval '1 hour'),
('10000000-0000-4000-8000-000000000002',
 'integration-cashier',clock_timestamp(),clock_timestamp()+interval '1 hour'),
('10000000-0000-4000-8000-000000000003',
 'integration-designer',clock_timestamp(),clock_timestamp()+interval '1 hour');

INSERT INTO public.customer_users(id,status) VALUES
('90000000-0000-4000-8000-000000000001','active'),
('90000000-0000-4000-8000-000000000002','active'),
('90000000-0000-4000-8000-000000000003','active'),
('90000000-0000-4000-8000-000000000004','active');

SET ROLE service_role;

DO $integration$
DECLARE
    a text := 'integration-admin';
    b text := 'integration-cashier';
    d text := 'integration-designer';
    sa text := '10000000-0000-4000-8000-000000000001';
    sb text := '10000000-0000-4000-8000-000000000002';
    sd text := '10000000-0000-4000-8000-000000000003';
    c text := '90000000-0000-4000-8000-000000000001';
    other_c text := '90000000-0000-4000-8000-000000000002';
    human_c text := '90000000-0000-4000-8000-000000000003';
    manual_c text := '90000000-0000-4000-8000-000000000004';
    chat uuid;
    human_chat uuid;
    manual_chat uuid;
    k uuid;
    pending uuid;
    ai_msg uuid;
    agent_msg uuid;
    claim uuid;
    lease uuid;
    v bigint;
    sv bigint;
    r jsonb;
    h jsonb;
    design jsonb := '{
      "title":"Urban Expression",
      "text":"MAKE YOUR MARK",
      "description":"Bold typography.",
      "placement":"front"
    }'::jsonb;
BEGIN
    r := public.jcn_support_admin_settings_v1(
        a,sa,NULL,NULL,NULL,NULL,NULL);
    ASSERT r->>'enabled' = 'false';
    sv := (r->>'settings_version')::bigint;

    r := public.jcn_support_admin_settings_v1(
        a,sa,sv,true,'hybrid',60,90);
    ASSERT r->>'outcome' = 'OK';

    r := public.jcn_support_staff_availability_v1(
        b,sb,true,'available');
    ASSERT r->>'accepting' = 'true';

    r := public.jcn_support_staff_availability_v1(
        d,sd,true,'available');
    ASSERT r->>'accepting' = 'true';

    RAISE NOTICE 'PASS 01: Admin configuration and staff availability';

    r := public.jcn_support_worker_acquire_v1();
    lease := (r->>'lease_token')::uuid;
    ASSERT lease IS NOT NULL;
    ASSERT public.jcn_support_worker_acquire_v1() IS NULL;

    r := public.jcn_support_worker_finish_v1(
        lease,true,NULL);
    ASSERT r IS NOT NULL;

    ASSERT EXISTS (
        SELECT 1 FROM public.jcn_support_worker_checkpoint
        WHERE id=1 AND lease_token IS NULL
        AND last_outcome='success'
        AND consecutive_failures=0
    );
    RAISE NOTICE 'PASS 02: Scheduler lease and checkpoint';

    r := public.jcn_support_open_customer_v1(c);
    chat := (r->>'conversation_id')::uuid;
    ASSERT chat IS NOT NULL;

    r := public.jcn_support_open_customer_v1(c);
    ASSERT (r->>'conversation_id')::uuid = chat;

    k := gen_random_uuid();
    r := public.jcn_support_append_customer_v1(
        c,chat,k,'Suggest a streetwear design.');
    pending := (r->>'message_id')::uuid;
    v := (r->>'version')::bigint;

    r := public.jcn_support_append_customer_v1(
        c,chat,k,'Suggest a streetwear design.');
    ASSERT r->>'duplicate' = 'true';
    ASSERT (r->>'message_id')::uuid = pending;
    ASSERT (
        SELECT count(*) FROM public.jcn_support_messages
        WHERE conversation_id=chat AND sender_type='customer'
    ) = 1;
    RAISE NOTICE 'PASS 03: Conversation and duplicate-send protection';

    r := public.jcn_support_dispatch_v1(chat,v);
    ASSERT r->>'action' = 'CLAIM_AI';
    claim := (r->>'claim_token')::uuid;

    ai_msg := public.jcn_support_finish_ai_v1(
        chat,claim,'Suggested design: Urban Expression.',
        jsonb_build_object(
            'design_concept',design,
            'private_fixture_field','not-for-browser'));

    ASSERT ai_msg IS NOT NULL;
    ASSERT public.jcn_support_finish_ai_v1(
        chat,claim,'Duplicate reply','{}'::jsonb) IS NULL;
    ASSERT EXISTS (
        SELECT 1 FROM public.jcn_support_conversations
        WHERE id=chat AND first_answered
        AND ai_claim_token IS NULL
    );
    RAISE NOTICE 'PASS 04: AI-first response and one-time completion';

    h := public.jcn_support_customer_history_v1(
        c,chat,NULL,50);
    ASSERT jsonb_array_length(h->'messages') = 2;

    ASSERT EXISTS (
        SELECT 1 FROM jsonb_array_elements(h->'messages') m
        WHERE m->>'id'=ai_msg::text
        AND m->'design_concept'=design
        AND NOT (m ? 'metadata')
    );

    ASSERT public.jcn_support_customer_history_v1(
        other_c,chat,NULL,50) IS NULL;
    RAISE NOTICE 'PASS 05: Authorized design history';

    r := public.jcn_support_append_customer_v1(
        c,chat,gen_random_uuid(),'Can staff assist me?');
    pending := (r->>'message_id')::uuid;
    v := (r->>'version')::bigint;

    r := public.jcn_support_dispatch_v1(chat,v);
    ASSERT r->>'action' = 'WAIT_HUMAN';

    SELECT version INTO v
    FROM public.jcn_support_conversations
    WHERE id=chat AND state='waiting';
    ASSERT FOUND;

    r := public.jcn_support_staff_inbox_v1(b,sb,NULL,50);
    ASSERT EXISTS (
        SELECT 1 FROM jsonb_array_elements(r->'conversations') q
        WHERE q->>'conversation_id'=chat::text
        AND q->>'assigned_to_me'='false'
    );
    ASSERT public.jcn_support_staff_history_v1(
        b,sb,chat,NULL,50) IS NULL;
    RAISE NOTICE 'PASS 06: Human queue and private history';

    r := public.jcn_support_lifecycle_v1(
        chat,v,'accept',b,sb,NULL,NULL,NULL);
    ASSERT r->>'state' = 'human';
    ASSERT r->>'assigned_agent_id' = b;
    v := (r->>'version')::bigint;

    ASSERT public.jcn_support_lifecycle_v1(
        chat,v,'accept',d,sd,NULL,NULL,NULL) IS NULL;

    ASSERT public.jcn_support_staff_history_v1(
        d,sd,chat,NULL,50) IS NULL;

    ASSERT public.jcn_support_staff_history_v1(
        b,sb,chat,NULL,50) IS NOT NULL;

    RAISE NOTICE 'PASS 07: Exclusive agent ownership';

    r := public.jcn_support_lifecycle_v1(
        chat,v,'reply',b,sb,NULL,
        'Hello po! I can assist you.',gen_random_uuid());
    agent_msg := (r->>'message_id')::uuid;
    v := (r->>'version')::bigint;

    ASSERT EXISTS (
        SELECT 1 FROM public.jcn_support_messages
        WHERE id=agent_msg AND conversation_id=chat
        AND sender_type='agent' AND reply_to_id=pending
    );

    h := public.jcn_support_customer_history_v1(c,chat,NULL,50);
    ASSERT EXISTS (
        SELECT 1 FROM jsonb_array_elements(h->'messages') m
        WHERE m->>'id'=agent_msg::text
        AND m->>'sender_type'='agent'
    );
    RAISE NOTICE 'PASS 08: Human reply reaches customer history';
    r := public.jcn_support_lifecycle_v1(
        chat,v,'transfer',b,sb,d,NULL,NULL);
    ASSERT r->>'assigned_agent_id' = d;

    ASSERT public.jcn_support_staff_history_v1(
        b,sb,chat,NULL,50) IS NULL;
    ASSERT public.jcn_support_staff_history_v1(
        d,sd,chat,NULL,50) IS NOT NULL;
    RAISE NOTICE 'PASS 09: Transfer revokes previous ownership';

    r := public.jcn_support_append_customer_v1(
        c,chat,gen_random_uuid(),'Suggest another print.');
    v := (r->>'version')::bigint;

    r := public.jcn_support_staff_availability_v1(
        b,sb,false,'away');

    UPDATE public.staff_presence_sessions
    SET last_seen_at=clock_timestamp()-interval '10 minutes'
    WHERE id::text=sd;

    r := public.jcn_support_dispatch_v1(chat,v);
    ASSERT r->>'action'='RECHECK';

    SELECT version INTO v
    FROM public.jcn_support_conversations
    WHERE id=chat AND state='ai'
    AND assigned_agent_id IS NULL;
    ASSERT FOUND;

    r := public.jcn_support_dispatch_v1(chat,v);
    ASSERT r->>'action'='CLAIM_AI';
    claim := (r->>'claim_token')::uuid;

    ASSERT public.jcn_support_finish_ai_v1(
        chat,claim,'AI resumes assistance.','{}'::jsonb)
        IS NOT NULL;
    RAISE NOTICE 'PASS 10: Offline agent recovery';

    r := public.jcn_support_staff_availability_v1(
        b,sb,true,'available');

    r := public.jcn_support_append_customer_v1(
        c,chat,gen_random_uuid(),'Another question.');
    v := (r->>'version')::bigint;

    r := public.jcn_support_dispatch_v1(chat,v);
    ASSERT r->>'action'='WAIT_HUMAN';

    UPDATE public.jcn_support_conversations
    SET waiting_since=clock_timestamp()-interval '61 seconds'
    WHERE id=chat AND state='waiting';
    ASSERT FOUND;

    SELECT version INTO v
    FROM public.jcn_support_conversations WHERE id=chat;

    ASSERT public.jcn_support_lifecycle_v1(
        chat,v,'accept',b,sb,NULL,NULL,NULL) IS NULL;

    r := public.jcn_support_dispatch_v1(chat,v);
    ASSERT r->>'action'='CLAIM_AI';
    claim := (r->>'claim_token')::uuid;

    ASSERT public.jcn_support_finish_ai_v1(
        chat,claim,'AI timeout fallback.','{}'::jsonb)
        IS NOT NULL;
    RAISE NOTICE 'PASS 11: Expired handover AI fallback';

    SELECT settings_version INTO sv
    FROM public.jcn_support_settings WHERE id=1;

    r := public.jcn_support_admin_settings_v1(
        a,sa,sv,true,'human_only',60,90);
    ASSERT r->>'outcome'='OK';

    r := public.jcn_support_open_customer_v1(human_c);
    human_chat := (r->>'conversation_id')::uuid;

    r := public.jcn_support_append_customer_v1(
        human_c,human_chat,gen_random_uuid(),'Human assistance.');
    v := (r->>'version')::bigint;

    r := public.jcn_support_dispatch_v1(human_chat,v);
    ASSERT r->>'action'='WAIT_HUMAN';

    UPDATE public.jcn_support_conversations
    SET waiting_since=clock_timestamp()-interval '120 seconds'
    WHERE id=human_chat AND state='waiting';

    SELECT version INTO v
    FROM public.jcn_support_conversations WHERE id=human_chat;

    r := public.jcn_support_dispatch_v1(human_chat,v);
    ASSERT r->>'action'='WAIT_HUMAN';

    ASSERT EXISTS (
        SELECT 1 FROM public.jcn_support_conversations
        WHERE id=human_chat AND state='waiting'
        AND ai_claim_token IS NULL
    );
    RAISE NOTICE 'PASS 12: Human-only mode';

    SELECT settings_version INTO sv
    FROM public.jcn_support_settings WHERE id=1;

    r := public.jcn_support_admin_settings_v1(
        a,sa,sv,true,'manual_takeover',60,90);
    ASSERT r->>'outcome'='OK';

    r := public.jcn_support_open_customer_v1(manual_c);
    manual_chat := (r->>'conversation_id')::uuid;

    r := public.jcn_support_append_customer_v1(
        manual_c,manual_chat,gen_random_uuid(),'Order assistance.');
    v := (r->>'version')::bigint;

    r := public.jcn_support_dispatch_v1(manual_chat,v);
    ASSERT r->>'action'='CLAIM_AI';
    claim := (r->>'claim_token')::uuid;

    ASSERT public.jcn_support_finish_ai_v1(
        manual_chat,claim,'How can I help?','{}'::jsonb)
        IS NOT NULL;

    r := public.jcn_support_append_customer_v1(
        manual_c,manual_chat,gen_random_uuid(),'Request human.');
    v := (r->>'version')::bigint;

    r := public.jcn_support_lifecycle_v1(
        manual_chat,v,'accept',b,sb,NULL,NULL,NULL);
    ASSERT r->>'state'='human';
    v := (r->>'version')::bigint;

    r := public.jcn_support_lifecycle_v1(
        manual_chat,v,'reply',b,sb,NULL,
        'Inquiry handled.',gen_random_uuid());
    ASSERT r IS NOT NULL;
    v := (r->>'version')::bigint;

    r := public.jcn_support_lifecycle_v1(
        manual_chat,v,'resolve',b,sb,NULL,NULL,NULL);
    ASSERT r->>'state'='resolved';

    ASSERT public.jcn_support_append_customer_v1(
        manual_c,manual_chat,gen_random_uuid(),'Late message')
        IS NULL;

    h := public.jcn_support_customer_history_v1(
        manual_c,manual_chat,NULL,50);
    ASSERT h->>'state'='resolved';
    RAISE NOTICE 'PASS 13: Manual takeover and resolution';

    SELECT settings_version INTO sv
    FROM public.jcn_support_settings WHERE id=1;

    r := public.jcn_support_admin_settings_v1(
        a,sa,sv,true,'ai_only',60,90);
    ASSERT r->>'outcome'='OK';

    r := public.jcn_support_append_customer_v1(
        c,chat,gen_random_uuid(),'AI-only inquiry.');
    v := (r->>'version')::bigint;

    r := public.jcn_support_dispatch_v1(chat,v);
    ASSERT r->>'action'='CLAIM_AI';
    claim := (r->>'claim_token')::uuid;

    SELECT settings_version INTO sv
    FROM public.jcn_support_settings WHERE id=1;

    r := public.jcn_support_admin_settings_v1(
        a,sa,sv,false,'hybrid',60,90);
    ASSERT r->>'enabled'='false';

    ASSERT public.jcn_support_finish_ai_v1(
        chat,claim,'Forbidden late reply','{}'::jsonb)
        IS NULL;

    ASSERT public.jcn_support_worker_acquire_v1() IS NULL;
    ASSERT public.jcn_support_open_customer_v1(c) IS NULL;

    r := public.jcn_support_admin_settings_v1(
        a,sa,NULL,NULL,NULL,NULL,NULL);
    ASSERT r->>'enabled'='false';

    ASSERT EXISTS (
        SELECT 1 FROM public.jcn_support_messages
        WHERE id=ai_msg AND conversation_id=chat
    );
    RAISE NOTICE 'PASS 14: AI-only mode and master disable';

END;
$integration$;

RESET ROLE;

DO $integrity$
BEGIN
    ASSERT NOT EXISTS (
        SELECT conversation_id,reply_to_id
        FROM public.jcn_support_messages
        WHERE sender_type IN ('ai','agent')
        AND reply_to_id IS NOT NULL
        GROUP BY conversation_id,reply_to_id
        HAVING count(*)>1
    );

    ASSERT NOT EXISTS (
        SELECT customer_id FROM public.jcn_support_conversations
        WHERE state<>'resolved'
        GROUP BY customer_id HAVING count(*)>1
    );

    ASSERT NOT EXISTS (
        SELECT 1 FROM public.jcn_support_messages
        WHERE content IN ('Forbidden late reply','Duplicate reply')
    );

    ASSERT NOT EXISTS (
        SELECT 1 FROM public.jcn_support_conversations
        WHERE state='human' AND assigned_agent_id IS NULL
    );

    RAISE NOTICE 'PASS 15: Final persistence integrity';
END;
$integrity$;