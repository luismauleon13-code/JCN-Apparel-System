-- JCN SMART SUPPORT
-- STEP 2.3D.1
-- REVIEW ONLY: DO NOT INSTALL IN PRODUCTION YET.

BEGIN;

CREATE FUNCTION public.jcn_support_live_agent_v1(
    p_agent_id text,
    p_session_id text,
    p_require_available boolean,
    p_ttl_seconds integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN

    IF p_agent_id IS NULL
       OR p_ttl_seconds IS NULL
       OR p_ttl_seconds NOT BETWEEN 30 AND 600
       OR p_require_available IS NULL THEN
        RETURN false;
    END IF;

    PERFORM 1
    FROM public.admin_users a
    JOIN public.staff_presence_sessions s
      ON s.staff_id::text = a.id::text
    JOIN public.jcn_support_agents p
      ON p.agent_id = a.id::text
    WHERE a.id::text = p_agent_id
      AND a.status::text = 'active'
      AND a.role::text = p.role
      AND a.role::text IN (
          'admin',
          'cashier',
          'inventory_staff',
          'graphic_designer'
      )
      AND (
          p_session_id IS NULL
          OR s.id::text = p_session_id
      )
      AND s.logout_at IS NULL
      AND s.expires_at > clock_timestamp()
      AND s.last_seen_at <= clock_timestamp()
      AND s.last_seen_at >
          clock_timestamp() -
          make_interval(secs => p_ttl_seconds)
      AND (
          NOT p_require_available
          OR (
              p.accepting = true
              AND p.availability = 'available'
          )
      )
    ORDER BY s.id
    LIMIT 1
    FOR SHARE OF a, s, p;

    RETURN FOUND;

END;
$function$;


CREATE FUNCTION public.jcn_support_lifecycle_v1(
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

    -- Serialize changes for this conversation.

    SELECT *
    INTO v_chat
    FROM public.jcn_support_conversations
    WHERE id = p_conversation_id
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

        v_version :=
            public.jcn_support_try_claim_v1(
                p_conversation_id,
                p_expected_version,
                'human',
                p_actor_id,
                NULL,
                NULL
            );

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


REVOKE ALL ON FUNCTION
public.jcn_support_live_agent_v1(
    text, text, boolean, integer
)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
public.jcn_support_lifecycle_v1(
    uuid, bigint, text, text,
    text, text, text, uuid
)
FROM PUBLIC, anon, authenticated;


GRANT EXECUTE ON FUNCTION
public.jcn_support_live_agent_v1(
    text, text, boolean, integer
)
TO service_role;

GRANT EXECUTE ON FUNCTION
public.jcn_support_lifecycle_v1(
    uuid, bigint, text, text,
    text, text, text, uuid
)
TO service_role;

COMMIT;