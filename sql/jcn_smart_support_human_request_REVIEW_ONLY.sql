-- REVIEW ONLY. NOT APPLIED. Requires explicit migration approval.
-- Prepared from current MAIN dispatch/lifecycle definitions (2026-12-15).
-- Keep jcn_support_settings.enabled=false throughout installation.
BEGIN;

-- JCN MIGRATION SAFETY GUARD
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $migration_guard$
DECLARE
    v_enabled boolean;
BEGIN
    SELECT enabled
    INTO STRICT v_enabled
    FROM public.jcn_support_settings
    WHERE id = 1
    FOR UPDATE;

    IF v_enabled IS DISTINCT FROM false THEN
        RAISE EXCEPTION
            'Smart Support must be disabled before migration';
    END IF;
END;
$migration_guard$;

ALTER TABLE public.jcn_support_conversations
    ADD COLUMN human_requested boolean NOT NULL DEFAULT false;

CREATE FUNCTION public.jcn_support_clear_human_request_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $function$
BEGIN
    IF NEW.state <> 'waiting' THEN NEW.human_requested := false; END IF;
    RETURN NEW;
END;
$function$;
CREATE TRIGGER jcn_support_clear_human_request
BEFORE UPDATE ON public.jcn_support_conversations
FOR EACH ROW EXECUTE FUNCTION public.jcn_support_clear_human_request_v1();

CREATE FUNCTION public.jcn_support_request_human_v1(
    p_customer_id text, p_conversation_id uuid,
    p_client_message_id uuid, p_content text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $function$
DECLARE
    s public.jcn_support_settings%ROWTYPE;
    c public.jcn_support_conversations%ROWTYPE;
    result jsonb;
    notice text;
BEGIN
    -- Same lock order as dispatch: settings, authorization, conversation.
    SELECT * INTO s FROM public.jcn_support_settings WHERE id=1 FOR SHARE;
    IF NOT FOUND OR NOT s.enabled THEN RETURN NULL; END IF;
    IF NOT public.jcn_support_customer_allowed_v1(p_customer_id) THEN RETURN NULL; END IF;
    SELECT * INTO c FROM public.jcn_support_conversations
        WHERE id=p_conversation_id AND customer_id=p_customer_id FOR UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    result := public.jcn_support_append_customer_v1(
        p_customer_id, p_conversation_id, p_client_message_id, p_content);
    IF result IS NULL OR (result->>'duplicate')::boolean THEN RETURN result; END IF;
    IF c.state = 'human' THEN RETURN result; END IF;
    IF s.mode = 'ai_only' THEN
        notice := 'Staff requests are unavailable in the current AI-only mode. AI support remains available.';
    ELSE
        UPDATE public.jcn_support_conversations
        SET state='waiting', human_requested=true, assigned_agent_id=NULL,
            waiting_since=CASE WHEN c.human_requested THEN c.waiting_since ELSE clock_timestamp() END,
            ai_claim_token=NULL, ai_claim_expires_at=NULL, ai_reply_to=NULL,
            resume_ai_once=false, version=version+1, updated_at=clock_timestamp()
        WHERE id=c.id RETURNING * INTO c;
        result := result || jsonb_build_object('state',c.state,'version',c.version);
        notice := 'Your staff assistance request is queued. No staff member has accepted yet.';
    END IF;
    INSERT INTO public.jcn_support_messages(conversation_id,sender_type,content)
        VALUES(c.id,'system',notice);
    RETURN result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.jcn_support_dispatch_v1(p_conversation_id uuid, p_expected_version bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE

    s public.jcn_support_settings%ROWTYPE;
    c public.jcn_support_conversations%ROWTYPE;

    v_customer text;
    v_pending uuid;
    v_agent text;
    v_online boolean := false;
    v_wait boolean := false;

    v_deadline timestamptz;
    v_token uuid;
    v_result jsonb;

BEGIN

    SELECT *
    INTO s
    FROM public.jcn_support_settings
    WHERE id = 1
    FOR SHARE;

    IF NOT FOUND OR NOT s.enabled THEN
        RETURN NULL;
    END IF;

    SELECT customer_id
    INTO v_customer
    FROM public.jcn_support_conversations
    WHERE id = p_conversation_id;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    IF NOT public.jcn_support_customer_allowed_v1(
        v_customer
    ) THEN
        RETURN NULL;
    END IF;

    SELECT *
    INTO c
    FROM public.jcn_support_conversations
    WHERE id = p_conversation_id
      AND customer_id = v_customer
    FOR UPDATE;

    IF NOT FOUND
       OR c.version IS DISTINCT FROM p_expected_version THEN
        RETURN NULL;
    END IF;

    IF c.state = 'resolved' THEN

        RETURN jsonb_build_object(
            'action', 'CLOSED',
            'version', c.version,
            'state', c.state
        );

    END IF;

    IF c.ai_claim_token IS NOT NULL
       AND c.ai_claim_expires_at > clock_timestamp() THEN

        RETURN jsonb_build_object(
            'action', 'DEFER',
            'version', c.version,
            'state', c.state,
            'retry_at', c.ai_claim_expires_at
        );

    END IF;

    -- Explicit requests wait before the first AI answer without claiming
    -- that staff are available. AI-only remains the administrator override.
    IF c.human_requested AND c.state = 'waiting' THEN
        IF s.mode <> 'ai_only' AND (
            s.mode = 'human_only' OR clock_timestamp() <
            c.waiting_since + make_interval(secs => s.handover_timeout_seconds)
        ) THEN
            RETURN jsonb_build_object(
                'action', 'WAIT_HUMAN', 'version', c.version, 'state', c.state,
                'message_id', public.jcn_support_pending_message_v1(c.id),
                'waiting_since', c.waiting_since,
                'deadline', CASE WHEN s.mode = 'human_only' THEN NULL ELSE
                    c.waiting_since + make_interval(secs => s.handover_timeout_seconds) END
            );
        END IF;
        UPDATE public.jcn_support_conversations
        SET human_requested = false WHERE id = c.id;
        c.human_requested := false;
        INSERT INTO public.jcn_support_messages(conversation_id, sender_type, content)
        VALUES(c.id, 'system', CASE WHEN s.mode = 'ai_only'
            THEN 'Staff requests are unavailable in AI-only mode. AI support will continue.'
            ELSE 'No staff member accepted within the waiting period. AI support will continue; you can request staff again.' END);
    END IF;

    v_pending :=
        public.jcn_support_pending_message_v1(c.id);

    -- Reconcile existing human ownership.

    IF c.state = 'human' THEN

        IF s.mode = 'ai_only' THEN

            UPDATE public.jcn_support_conversations
            SET state = 'ai',
                assigned_agent_id = NULL,
                version = version + 1,
                updated_at = clock_timestamp()
            WHERE id = c.id
            RETURNING * INTO c;

            RETURN jsonb_build_object(
                'action', 'RECHECK',
                'version', c.version,
                'state', c.state
            );

        END IF;

        IF NOT public.jcn_support_live_agent_v1(
            c.assigned_agent_id,
            NULL,
            false,
            s.heartbeat_timeout_seconds
        ) THEN

            v_result :=
                public.jcn_support_lifecycle_v1(
                    c.id,
                    c.version,
                    'recover_offline',
                    NULL, NULL, NULL, NULL, NULL
                );

            IF v_result IS NULL THEN
                RETURN NULL;
            END IF;

            RETURN v_result ||
                jsonb_build_object(
                    'action', 'RECHECK'
                );

        END IF;

        RETURN jsonb_build_object(
            'action', 'HUMAN_OWNED',
            'version', c.version,
            'state', c.state,
            'agent_id', c.assigned_agent_id,
            'message_id', v_pending
        );

    END IF;

    IF v_pending IS NULL THEN

        RETURN jsonb_build_object(
            'action', 'IDLE',
            'version', c.version,
            'state', c.state
        );

    END IF;

    -- Human-only mode never automatically
    -- falls back to AI.

    IF s.mode = 'human_only' THEN

        v_wait := true;

    ELSIF s.mode = 'hybrid'
          AND c.first_answered
          AND NOT c.resume_ai_once THEN

        IF c.state = 'waiting' THEN

            v_deadline :=
                c.waiting_since +
                make_interval(
                    secs => s.handover_timeout_seconds
                );

        END IF;

        -- Check actual account status, role,
        -- presence session and preferences.

        IF v_deadline IS NULL
           OR clock_timestamp() < v_deadline THEN

            FOR v_agent IN

                SELECT agent_id
                FROM public.jcn_support_agents
                WHERE accepting = true
                  AND availability = 'available'
                ORDER BY agent_id

            LOOP

                IF public.jcn_support_live_agent_v1(
                    v_agent,
                    NULL,
                    true,
                    s.heartbeat_timeout_seconds
                ) THEN

                    v_online := true;
                    EXIT;

                END IF;

            END LOOP;

        END IF;

        v_wait :=
            v_online AND (
                v_deadline IS NULL
                OR clock_timestamp() < v_deadline
            );

    END IF;

    IF v_wait THEN

        IF c.state <> 'waiting' THEN

            v_result :=
                public.jcn_support_lifecycle_v1(
                    c.id,
                    c.version,
                    'queue',
                    NULL, NULL, NULL, NULL, NULL
                );

            IF v_result IS NULL THEN
                RETURN NULL;
            END IF;

            SELECT *
            INTO c
            FROM public.jcn_support_conversations
            WHERE id = p_conversation_id;

        END IF;

        v_deadline := NULL;

        IF s.mode = 'hybrid' THEN

            v_deadline :=
                c.waiting_since +
                make_interval(
                    secs => s.handover_timeout_seconds
                );

        END IF;

        RETURN jsonb_build_object(
            'action', 'WAIT_HUMAN',
            'version', c.version,
            'state', c.state,
            'message_id', v_pending,
            'waiting_since', c.waiting_since,
            'deadline', v_deadline
        );

    END IF;

    -- Establish the AI claim under the same
    -- conversation row lock used for routing.

    v_token := gen_random_uuid();

    UPDATE public.jcn_support_conversations
    SET state = 'ai',
        assigned_agent_id = NULL,
        waiting_since = NULL,
        ai_claim_token = v_token,
        ai_claim_expires_at =
            clock_timestamp() + interval '45 seconds',
        ai_reply_to = v_pending,
        version = version + 1,
        updated_at = clock_timestamp()
    WHERE id = c.id
    RETURNING * INTO c;

    RETURN jsonb_build_object(
        'action', 'CLAIM_AI',
        'version', c.version,
        'state', c.state,
        'message_id', v_pending,
        'claim_token', v_token,
        'expires_at', c.ai_claim_expires_at
    );

END;
$function$;


CREATE OR REPLACE FUNCTION public.jcn_support_lifecycle_v1(p_conversation_id uuid, p_expected_version bigint, p_action text, p_actor_id text, p_session_id text, p_target_agent_id text, p_content text, p_client_message_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
    v_settings public.jcn_support_settings%ROWTYPE;
    v_customer text;
    v_chat public.jcn_support_conversations%ROWTYPE;
    v_state text;
    v_owner text;
    v_waiting timestamptz;
    v_resolved timestamptz;
    v_version bigint;
    v_message_id uuid;
BEGIN

    IF p_action IS NULL
       OR p_action NOT IN (
           'queue',
           'accept',
           'reply',
           'transfer',
           'return_ai',
           'resolve',
           'recover_offline'
       ) THEN
        RETURN NULL;
    END IF;

    -- Reject unrelated action payloads.

    IF p_action <> 'transfer'
       AND p_target_agent_id IS NOT NULL THEN
        RETURN NULL;
    END IF;

    IF p_action <> 'reply'
       AND (
           p_content IS NOT NULL
           OR p_client_message_id IS NOT NULL
       ) THEN
        RETURN NULL;
    END IF;

    SELECT *
    INTO v_settings
    FROM public.jcn_support_settings
    WHERE id = 1
    FOR SHARE;

    IF NOT FOUND
       OR v_settings.enabled IS DISTINCT FROM true THEN
        RETURN NULL;
    END IF;

    -- Check customer eligibility before locking
    -- the conversation. Keep the account lock
    -- until the lifecycle transaction completes.

    SELECT customer_id
    INTO v_customer
    FROM public.jcn_support_conversations
    WHERE id = p_conversation_id;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    IF NOT public.jcn_support_customer_allowed_v1(
        v_customer
    ) THEN
        RETURN NULL;
    END IF;

    -- Serialize changes for this conversation.

    SELECT *
    INTO v_chat
    FROM public.jcn_support_conversations
    WHERE id = p_conversation_id
      AND customer_id = v_customer
    FOR UPDATE;

    IF NOT FOUND
       OR v_chat.version IS DISTINCT FROM p_expected_version
       OR v_chat.state = 'resolved' THEN
        RETURN NULL;
    END IF;

    -- Server-only actions do not use a staff actor.
    -- The API must never expose these as arbitrary
    -- customer-controlled operations.

    IF p_action IN ('queue', 'recover_offline') THEN

        IF p_actor_id IS NOT NULL
           OR p_session_id IS NOT NULL THEN
            RETURN NULL;
        END IF;

    ELSE

        -- Staff actions require the actual authenticated
        -- account and its own live presence session.

        IF p_actor_id IS NULL
           OR p_session_id IS NULL
           OR btrim(p_session_id) = '' THEN
            RETURN NULL;
        END IF;

        IF NOT public.jcn_support_live_agent_v1(
            p_actor_id,
            p_session_id,
            p_action = 'accept',
            v_settings.heartbeat_timeout_seconds
        ) THEN
            RETURN NULL;
        END IF;

    END IF;

    v_state := v_chat.state;
    v_owner := v_chat.assigned_agent_id;
    v_waiting := v_chat.waiting_since;
    v_resolved := v_chat.resolved_at;

    CASE p_action

    WHEN 'queue' THEN

        IF v_settings.mode NOT IN (
            'hybrid', 'human_only'
        ) THEN
            RETURN NULL;
        END IF;

        IF v_chat.state <> 'ai'
           OR v_chat.assigned_agent_id IS NOT NULL THEN
            RETURN NULL;
        END IF;

        IF v_chat.ai_claim_token IS NOT NULL
           AND v_chat.ai_claim_expires_at >
               clock_timestamp() THEN
            RETURN NULL;
        END IF;

        IF v_settings.mode = 'hybrid'
           AND NOT v_chat.first_answered THEN
            RETURN NULL;
        END IF;

        v_state := 'waiting';
        v_waiting := clock_timestamp();

    WHEN 'accept' THEN
        IF v_chat.human_requested AND v_settings.mode <> 'human_only'
           AND clock_timestamp() >= v_chat.waiting_since +
               make_interval(secs => v_settings.handover_timeout_seconds) THEN
            RETURN NULL;
        END IF;


        IF v_chat.state <> 'waiting'
           AND NOT (
               v_settings.mode = 'manual_takeover'
               AND v_chat.state = 'ai'
           ) THEN
            RETURN NULL;
        END IF;

        -- Reuse the tested atomic claim foundation.
        -- Existing mode, version, deadline and AI-lock
        -- protections remain in effect.

                IF v_settings.mode = 'ai_only'
           OR (
               v_chat.ai_claim_token IS NOT NULL
               AND v_chat.ai_claim_expires_at >
                   clock_timestamp()
           ) THEN

            RETURN NULL;

        END IF;

        IF v_settings.mode = 'hybrid' THEN

            IF (NOT v_chat.first_answered AND NOT v_chat.human_requested)

               OR (v_chat.resume_ai_once AND NOT v_chat.human_requested)

               OR v_chat.waiting_since IS NULL

               OR clock_timestamp() >=
                  v_chat.waiting_since +
                  make_interval(
                      secs =>
                      v_settings.handover_timeout_seconds
                  ) THEN

                RETURN NULL;

            END IF;

        END IF;

        UPDATE public.jcn_support_conversations
        SET
            state = 'human',
            assigned_agent_id = p_actor_id,
            waiting_since = NULL,
            ai_claim_token = NULL,
            ai_claim_expires_at = NULL,
            ai_reply_to = NULL,
            version = version + 1,
            updated_at = clock_timestamp()
        WHERE id = p_conversation_id
          AND version = p_expected_version
        RETURNING version INTO v_version;

        IF v_version IS NULL THEN
            RETURN NULL;
        END IF;

        RETURN jsonb_build_object(
            'version', v_version,
            'state', 'human',
            'assigned_agent_id', p_actor_id,
            'message_id', NULL
        );

    WHEN 'reply' THEN

        IF v_settings.mode = 'ai_only'
           OR v_chat.state <> 'human'
           OR v_chat.assigned_agent_id
               IS DISTINCT FROM p_actor_id THEN
            RETURN NULL;
        END IF;

        IF p_content IS NULL
           OR length(btrim(p_content))
               NOT BETWEEN 1 AND 6000
           OR p_client_message_id IS NULL THEN
            RETURN NULL;
        END IF;

        INSERT INTO public.jcn_support_messages (
            conversation_id,
            sender_type,
            sender_id,
            content,
            client_message_id
        )
        VALUES (
            p_conversation_id,
            'agent',
            p_actor_id,
            btrim(p_content),
            p_client_message_id
        )
        ON CONFLICT (
            conversation_id,
            client_message_id
        )
        DO NOTHING
        RETURNING id INTO v_message_id;

        IF v_message_id IS NULL THEN
            RETURN NULL;
        END IF;

    WHEN 'transfer' THEN

        IF v_settings.mode = 'ai_only'
           OR v_chat.state <> 'human'
           OR v_chat.assigned_agent_id
               IS DISTINCT FROM p_actor_id
           OR p_target_agent_id IS NULL
           OR p_target_agent_id = p_actor_id THEN
            RETURN NULL;
        END IF;

        IF NOT public.jcn_support_live_agent_v1(
            p_target_agent_id,
            NULL,
            true,
            v_settings.heartbeat_timeout_seconds
        ) THEN
            RETURN NULL;
        END IF;

        v_owner := p_target_agent_id;

    WHEN 'return_ai' THEN

        IF v_settings.mode = 'human_only'
           OR v_chat.state <> 'human'
           OR v_chat.assigned_agent_id
               IS DISTINCT FROM p_actor_id THEN
            RETURN NULL;
        END IF;

        v_state := 'ai';
        v_owner := NULL;
        v_waiting := NULL;

    WHEN 'resolve' THEN

        IF v_chat.state <> 'human'
           OR v_chat.assigned_agent_id
               IS DISTINCT FROM p_actor_id THEN
            RETURN NULL;
        END IF;

        v_state := 'resolved';
        v_owner := NULL;
        v_waiting := NULL;
        v_resolved := clock_timestamp();

    WHEN 'recover_offline' THEN

        IF v_chat.state <> 'human'
           OR v_chat.assigned_agent_id IS NULL THEN
            RETURN NULL;
        END IF;

        -- Busy and away are not necessarily offline.
        -- A valid online owner retains its conversation.

        IF public.jcn_support_live_agent_v1(
            v_chat.assigned_agent_id,
            NULL,
            false,
            v_settings.heartbeat_timeout_seconds
        ) THEN
            RETURN NULL;
        END IF;

        v_owner := NULL;

        IF v_settings.mode = 'human_only' THEN

            v_state := 'waiting';
            v_waiting := clock_timestamp();

        ELSE

            v_state := 'ai';
            v_waiting := NULL;

        END IF;

    END CASE;

    UPDATE public.jcn_support_conversations
    SET
        state = v_state,
        assigned_agent_id = v_owner,
        waiting_since = v_waiting,
        resolved_at = v_resolved,
        ai_claim_token = NULL,
        ai_claim_expires_at = NULL,
        ai_reply_to = NULL,
        version = version + 1,
        updated_at = clock_timestamp()
    WHERE id = p_conversation_id
    RETURNING version INTO v_version;

    RETURN jsonb_build_object(
        'version', v_version,
        'state', v_state,
        'assigned_agent_id', v_owner,
        'message_id', v_message_id
    );

END;
$function$;


CREATE OR REPLACE FUNCTION public.jcn_support_staff_inbox_v1(p_agent_id text, p_session_id text, p_after_id uuid, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE

    s public.jcn_support_settings%ROWTYPE;

    v_role text;
    v_available boolean;
    v_rows jsonb;
    v_count integer;
    v_next uuid;

BEGIN

    IF p_limit IS NULL
       OR p_limit NOT BETWEEN 1 AND 50 THEN

        RETURN NULL;

    END IF;

    SELECT *
    INTO s
    FROM public.jcn_support_settings
    WHERE id = 1
      AND enabled = true
    FOR SHARE;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    v_role :=
        public.jcn_support_staff_session_v1(
            p_agent_id,
            p_session_id
        );

    IF v_role IS NULL THEN
        RETURN NULL;
    END IF;

    v_available :=
        public.jcn_support_live_agent_v1(
            p_agent_id,
            p_session_id,
            true,
            s.heartbeat_timeout_seconds
        );

    SELECT

        coalesce(
            jsonb_agg(
                jsonb_build_object(

                    'conversation_id', q.id,

                    'state', q.state,

                    'category', q.category,

                    'version', q.version,

                    'assigned_to_me',
                        q.assigned_agent_id
                        IS NOT DISTINCT FROM p_agent_id,

                    'waiting_since',
                        q.waiting_since,

                    'updated_at',
                        q.updated_at,

                    'has_pending_message',
                        q.pending_id IS NOT NULL
                )
                ORDER BY q.id
            ),
            '[]'::jsonb
        ),

        count(*)::integer

    INTO v_rows, v_count

    FROM (

        SELECT
            c.*,
            public.jcn_support_pending_message_v1(c.id)
                AS pending_id

        FROM public.jcn_support_conversations c

        WHERE (
            p_after_id IS NULL
            OR c.id > p_after_id
        )

        AND EXISTS (
            SELECT 1
            FROM public.customer_users u
            WHERE u.id::text = c.customer_id
              AND u.status::text = 'active'
        )

        AND (

            -- Existing assigned conversation.

            (
                c.state = 'human'
                AND c.assigned_agent_id = p_agent_id
            )

            OR

            -- Eligible unassigned conversation.

            (
                v_available = true

                AND c.assigned_agent_id IS NULL

                AND (
                    c.ai_claim_token IS NULL
                    OR c.ai_claim_expires_at <=
                        clock_timestamp()
                )

                AND public.jcn_support_pending_message_v1(c.id)
                    IS NOT NULL

                AND (

                    (
                        s.mode = 'human_only'
                        AND c.state = 'waiting'
                    )

                    OR

                    (
                        s.mode = 'hybrid'
                        AND c.state = 'waiting'
                        AND (c.first_answered = true OR c.human_requested = true)
                        AND c.resume_ai_once = false
                        AND clock_timestamp() <
                            c.waiting_since +
                            make_interval(
                                secs =>
                                s.handover_timeout_seconds
                            )
                    )

                    OR

                    (
                        s.mode = 'manual_takeover'
                        AND c.state IN ('waiting', 'ai')
                    )

                )

            )

        )

        ORDER BY c.id

        LIMIT p_limit

    ) q;

    IF v_count = p_limit THEN

        v_next := (
            v_rows->(v_count - 1)->>'conversation_id'
        )::uuid;

    END IF;

    RETURN jsonb_build_object(
        'conversations', v_rows,
        'next_after_id', v_next,
        'mode', s.mode
    );

END;
$function$;


REVOKE ALL ON FUNCTION public.jcn_support_request_human_v1(text,uuid,uuid,text),
    public.jcn_support_clear_human_request_v1()
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_support_request_human_v1(text,uuid,uuid,text),
    public.jcn_support_clear_human_request_v1() TO service_role;
-- Existing function ACLs remain unchanged under CREATE OR REPLACE.
COMMIT;

