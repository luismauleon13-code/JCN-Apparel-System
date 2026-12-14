-- JCN SMART SUPPORT
-- STEP 2.4A
-- REVIEW ONLY - NOT FOR PRODUCTION.

BEGIN;

CREATE OR REPLACE FUNCTION public.jcn_support_lifecycle_v1(
    p_conversation_id uuid,
    p_expected_version bigint,
    p_action text,
    p_actor_id text,
    p_session_id text,
    p_target_agent_id text,
    p_content text,
    p_client_message_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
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

            IF NOT v_chat.first_answered

               OR v_chat.resume_ai_once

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

CREATE OR REPLACE FUNCTION public.jcn_support_finish_ai_v1(
    p_conversation_id uuid,
    p_claim_token uuid,
    p_content text,
    p_metadata jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE

    s public.jcn_support_settings%ROWTYPE;
    c public.jcn_support_conversations%ROWTYPE;

    v_customer text;
    v_message uuid;
    v_target uuid;

BEGIN

    IF p_claim_token IS NULL

       OR p_content IS NULL

       OR length(btrim(p_content))
           NOT BETWEEN 1 AND 6000

       OR p_content !~ '[^[:space:]]' THEN

        RETURN NULL;

    END IF;

    SELECT *
    INTO s
    FROM public.jcn_support_settings
    WHERE id = 1
    FOR SHARE;

    IF NOT FOUND
       OR NOT s.enabled
       OR s.mode = 'human_only' THEN

        RETURN NULL;

    END IF;

    SELECT customer_id
    INTO v_customer
    FROM public.jcn_support_conversations
    WHERE id = p_conversation_id;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    -- Atomic customer eligibility verification.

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

       OR c.state <> 'ai'

       OR c.ai_claim_token
          IS DISTINCT FROM p_claim_token

       OR c.ai_claim_expires_at IS NULL

       OR c.ai_claim_expires_at <=
          clock_timestamp()

       OR c.ai_reply_to IS NULL THEN

        RETURN NULL;

    END IF;

    v_target :=
        public.jcn_support_pending_message_v1(c.id);

    IF v_target IS DISTINCT FROM c.ai_reply_to THEN

        RETURN NULL;

    END IF;

    UPDATE public.jcn_support_conversations
    SET
        first_answered = true,
        ai_claim_token = NULL,
        ai_claim_expires_at = NULL,
        ai_reply_to = NULL,
        version = version + 1,
        updated_at = clock_timestamp()
    WHERE id = c.id;

    INSERT INTO public.jcn_support_messages (
        conversation_id,
        sender_type,
        content,
        reply_to_id,
        metadata,
        created_at
    )
    VALUES (
        c.id,
        'ai',
        btrim(p_content),
        v_target,
        coalesce(p_metadata, '{}'::jsonb),
        clock_timestamp()
    )
    RETURNING id INTO v_message;

    RETURN v_message;

END;
$function$;


-- All AI claims must now use atomic dispatch.
-- Human claims must use authenticated lifecycle.

REVOKE ALL ON FUNCTION
    public.jcn_support_try_claim_v1(
        uuid, bigint, text, text, uuid, uuid
    )
FROM PUBLIC, anon, authenticated, service_role;


REVOKE ALL ON FUNCTION
    public.jcn_support_finish_ai_v1(
        uuid, uuid, text, jsonb
    ),
    public.jcn_support_lifecycle_v1(
        uuid, bigint, text, text,
        text, text, text, uuid
    )
FROM PUBLIC, anon, authenticated;


GRANT EXECUTE ON FUNCTION
    public.jcn_support_finish_ai_v1(
        uuid, uuid, text, jsonb
    ),
    public.jcn_support_lifecycle_v1(
        uuid, bigint, text, text,
        text, text, text, uuid
    )
TO service_role;

COMMIT;