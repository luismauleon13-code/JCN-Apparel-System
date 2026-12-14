-- JCN SMART SUPPORT
-- STEP 2.3F.2
-- REVIEW ONLY - NOT FOR PRODUCTION INSTALLATION.

BEGIN;

ALTER TABLE public.jcn_support_conversations
ADD COLUMN resume_ai_once boolean NOT NULL DEFAULT false;

-- A customer message can have only one linked
-- AI or human response.

CREATE UNIQUE INDEX jcn_support_one_linked_response
ON public.jcn_support_messages (
    conversation_id,
    reply_to_id
)
WHERE sender_type IN ('ai', 'agent')
  AND reply_to_id IS NOT NULL;


CREATE FUNCTION public.jcn_support_pending_message_v1(
    p_conversation_id uuid
)
RETURNS uuid
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $function$

    SELECT m.id
    FROM public.jcn_support_messages m
    WHERE m.conversation_id = p_conversation_id
      AND m.sender_type = 'customer'
      AND NOT EXISTS (
          SELECT 1
          FROM public.jcn_support_messages r
          WHERE r.conversation_id = m.conversation_id
            AND r.reply_to_id = m.id
            AND r.sender_type IN ('ai', 'agent')
      )
    ORDER BY m.created_at, m.id
    LIMIT 1;

$function$;


-- Maintain the intention to resume AI after
-- a human releases a conversation.

CREATE FUNCTION public.jcn_support_resume_intent_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN

    IF OLD.state = 'human'
       AND NEW.state = 'ai' THEN

        NEW.resume_ai_once := true;

    ELSIF NEW.state <> 'ai' THEN

        NEW.resume_ai_once := false;

    END IF;

    RETURN NEW;

END;
$function$;


CREATE TRIGGER jcn_support_resume_intent
BEFORE UPDATE
ON public.jcn_support_conversations
FOR EACH ROW
EXECUTE FUNCTION public.jcn_support_resume_intent_v1();


-- Associate an authorized human reply with
-- the oldest unanswered customer message.

CREATE FUNCTION public.jcn_support_link_response_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE

    v_state text;
    v_owner text;
    v_pending uuid;

BEGIN

    SELECT state, assigned_agent_id
    INTO v_state, v_owner
    FROM public.jcn_support_conversations
    WHERE id = NEW.conversation_id
    FOR UPDATE;

    IF NOT FOUND THEN

        RAISE EXCEPTION 'Conversation unavailable'
        USING ERRCODE = '23514';

    END IF;

    IF NEW.sender_type = 'agent' THEN

        IF v_state <> 'human'
           OR v_owner IS DISTINCT FROM NEW.sender_id THEN

            RAISE EXCEPTION 'Invalid human ownership'
            USING ERRCODE = '23514';

        END IF;

        v_pending :=
            public.jcn_support_pending_message_v1(
                NEW.conversation_id
            );

        IF NEW.reply_to_id IS NULL THEN

            NEW.reply_to_id := v_pending;

        ELSIF NEW.reply_to_id
              IS DISTINCT FROM v_pending THEN

            RAISE EXCEPTION 'Unexpected reply target'
            USING ERRCODE = '23514';

        END IF;

    ELSIF NEW.sender_type = 'ai' THEN

        IF v_state <> 'ai'
           OR NEW.reply_to_id IS NULL THEN

            RAISE EXCEPTION 'Invalid AI response target'
            USING ERRCODE = '23514';

        END IF;

    END IF;

    IF NEW.reply_to_id IS NOT NULL
       AND NOT EXISTS (
           SELECT 1
           FROM public.jcn_support_messages
           WHERE id = NEW.reply_to_id
             AND conversation_id = NEW.conversation_id
             AND sender_type = 'customer'
       ) THEN

        RAISE EXCEPTION 'Invalid customer message reference'
        USING ERRCODE = '23514';

    END IF;

    RETURN NEW;

END;
$function$;


CREATE TRIGGER jcn_support_link_response
BEFORE INSERT
ON public.jcn_support_messages
FOR EACH ROW
WHEN (NEW.sender_type IN ('ai', 'agent'))
EXECUTE FUNCTION public.jcn_support_link_response_v1();


-- Clear resume intention only after an AI
-- response has been successfully inserted.

CREATE FUNCTION public.jcn_support_complete_resume_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN

    UPDATE public.jcn_support_conversations
    SET resume_ai_once = false
    WHERE id = NEW.conversation_id
      AND resume_ai_once = true;

    RETURN NEW;

END;
$function$;


CREATE TRIGGER jcn_support_complete_resume
AFTER INSERT
ON public.jcn_support_messages
FOR EACH ROW
WHEN (NEW.sender_type = 'ai')
EXECUTE FUNCTION public.jcn_support_complete_resume_v1();


-- Execute routing against current database state.
-- Never trust browser-supplied routing decisions.
--
-- Returned AI claim tokens are server-only.

CREATE FUNCTION public.jcn_support_dispatch_v1(
    p_conversation_id uuid,
    p_expected_version bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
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


REVOKE ALL ON FUNCTION
    public.jcn_support_pending_message_v1(uuid),
    public.jcn_support_resume_intent_v1(),
    public.jcn_support_link_response_v1(),
    public.jcn_support_complete_resume_v1(),
    public.jcn_support_dispatch_v1(uuid, bigint)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.jcn_support_pending_message_v1(uuid),
    public.jcn_support_resume_intent_v1(),
    public.jcn_support_link_response_v1(),
    public.jcn_support_complete_resume_v1(),
    public.jcn_support_dispatch_v1(uuid, bigint)
TO service_role;

COMMIT;