-- JCN SMART SUPPORT
-- STEP 2.3E.1
-- REVIEW ONLY - DO NOT INSTALL IN PRODUCTION YET.

BEGIN;

-- Validate server-supplied customer identity.
-- Hold account and settings locks during the operation.

CREATE FUNCTION public.jcn_support_customer_allowed_v1(
    p_customer_id text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN

    IF p_customer_id IS NULL
       OR length(btrim(p_customer_id))
          NOT BETWEEN 1 AND 128 THEN
        RETURN false;
    END IF;

    PERFORM 1
    FROM public.jcn_support_settings
    WHERE id = 1
      AND enabled = true
    FOR SHARE;

    IF NOT FOUND THEN
        RETURN false;
    END IF;

    PERFORM 1
    FROM public.customer_users
    WHERE id::text = p_customer_id
      AND status::text = 'active'
    FOR SHARE;

    RETURN FOUND;

END;
$function$;


-- Open or retrieve the customer's existing conversation.

CREATE FUNCTION public.jcn_support_open_customer_v1(
    p_customer_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
    v_chat public.jcn_support_conversations%ROWTYPE;
BEGIN

    IF NOT public.jcn_support_customer_allowed_v1(
        p_customer_id
    ) THEN
        RETURN NULL;
    END IF;

    SELECT *
    INTO v_chat
    FROM public.jcn_support_conversations
    WHERE customer_id = p_customer_id
      AND state <> 'resolved'
    FOR UPDATE;

    IF NOT FOUND THEN

        -- The original partial unique index prevents
        -- concurrent creation of two open chats.

        INSERT INTO public.jcn_support_conversations (
            customer_id
        )
        VALUES (
            p_customer_id
        )
        ON CONFLICT (customer_id)
            WHERE state <> 'resolved'
        DO NOTHING
        RETURNING * INTO v_chat;

        IF NOT FOUND THEN

            SELECT *
            INTO v_chat
            FROM public.jcn_support_conversations
            WHERE customer_id = p_customer_id
              AND state <> 'resolved'
            FOR UPDATE;

            IF NOT FOUND THEN
                RETURN NULL;
            END IF;

        END IF;

    END IF;

    RETURN jsonb_build_object(
        'conversation_id', v_chat.id,
        'state', v_chat.state,
        'category', v_chat.category,
        'version', v_chat.version,
        'first_answered', v_chat.first_answered,
        'created_at', v_chat.created_at
    );

END;
$function$;


-- Append a customer message exactly once per
-- conversation and client-generated message ID.

CREATE FUNCTION public.jcn_support_append_customer_v1(
    p_customer_id text,
    p_conversation_id uuid,
    p_client_message_id uuid,
    p_content text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
    v_chat public.jcn_support_conversations%ROWTYPE;
    v_message public.jcn_support_messages%ROWTYPE;
    v_content text;
    v_version bigint;
BEGIN

    IF p_conversation_id IS NULL
       OR p_client_message_id IS NULL
       OR p_content IS NULL
       OR length(p_content) > 600
       OR p_content !~ '[^[:space:]]' THEN
        RETURN NULL;
    END IF;

    v_content := btrim(p_content);

    IF NOT public.jcn_support_customer_allowed_v1(
        p_customer_id
    ) THEN
        RETURN NULL;
    END IF;

    SELECT *
    INTO v_chat
    FROM public.jcn_support_conversations
    WHERE id = p_conversation_id
      AND customer_id = p_customer_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    -- Retry with the same key and same content
    -- returns the original stored message.

    SELECT *
    INTO v_message
    FROM public.jcn_support_messages
    WHERE conversation_id = p_conversation_id
      AND client_message_id = p_client_message_id;

    IF FOUND THEN

        IF v_message.sender_type <> 'customer'
           OR v_message.sender_id
              IS DISTINCT FROM p_customer_id
           OR v_message.content
              IS DISTINCT FROM v_content THEN
            RETURN NULL;
        END IF;

        RETURN jsonb_build_object(
            'conversation_id', v_chat.id,
            'message_id', v_message.id,
            'client_message_id', p_client_message_id,
            'version', v_chat.version,
            'state', v_chat.state,
            'duplicate', true
        );

    END IF;

    -- A resolved conversation cannot accept
    -- new messages.

    IF v_chat.state = 'resolved' THEN
        RETURN NULL;
    END IF;

    INSERT INTO public.jcn_support_messages (
        conversation_id,
        sender_type,
        sender_id,
        content,
        client_message_id,
        created_at
    )
    VALUES (
        p_conversation_id,
        'customer',
        p_customer_id,
        v_content,
        p_client_message_id,
        clock_timestamp()
    )
    RETURNING * INTO v_message;

    -- Preserve existing human assignment,
    -- waiting deadline and AI claim.

    UPDATE public.jcn_support_conversations
    SET version = version + 1,
        updated_at = clock_timestamp()
    WHERE id = p_conversation_id
    RETURNING version INTO v_version;

    RETURN jsonb_build_object(
        'conversation_id', v_chat.id,
        'message_id', v_message.id,
        'client_message_id', p_client_message_id,
        'version', v_version,
        'state', v_chat.state,
        'duplicate', false
    );

END;
$function$;


-- Bounded, customer-owned chat history.
-- Read newest messages first.

CREATE FUNCTION public.jcn_support_customer_history_v1(
    p_customer_id text,
    p_conversation_id uuid,
    p_before_message_id uuid,
    p_limit integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
    v_chat public.jcn_support_conversations%ROWTYPE;
    v_before timestamptz;
    v_messages jsonb;
    v_count integer;
    v_next uuid;
BEGIN

    IF p_limit IS NULL
       OR p_limit NOT BETWEEN 1 AND 50
       OR p_conversation_id IS NULL THEN
        RETURN NULL;
    END IF;

    IF NOT public.jcn_support_customer_allowed_v1(
        p_customer_id
    ) THEN
        RETURN NULL;
    END IF;

    SELECT *
    INTO v_chat
    FROM public.jcn_support_conversations
    WHERE id = p_conversation_id
      AND customer_id = p_customer_id
    FOR SHARE;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    IF p_before_message_id IS NOT NULL THEN

        SELECT created_at
        INTO v_before
        FROM public.jcn_support_messages
        WHERE id = p_before_message_id
          AND conversation_id = p_conversation_id;

        IF NOT FOUND THEN
            RETURN NULL;
        END IF;

    END IF;

    SELECT
        coalesce(
            jsonb_agg(
                jsonb_build_object(
                    'id', m.id,
                    'sender_type', m.sender_type,
                    'content', m.content,
                    'created_at', m.created_at,
                    'reply_to_id', m.reply_to_id,
                    'client_message_id',
                        CASE
                            WHEN m.sender_type = 'customer'
                            THEN m.client_message_id
                            ELSE NULL
                        END
                )
                ORDER BY m.created_at DESC, m.id DESC
            ),
            '[]'::jsonb
        ),
        count(*)::integer
    INTO v_messages, v_count
    FROM (
        SELECT *
        FROM public.jcn_support_messages
        WHERE conversation_id = p_conversation_id
          AND (
              p_before_message_id IS NULL
              OR (created_at, id) <
                 (v_before, p_before_message_id)
          )
        ORDER BY created_at DESC, id DESC
        LIMIT p_limit
    ) m;

    IF v_count = p_limit THEN

        v_next := (
            v_messages->(v_count - 1)->>'id'
        )::uuid;

    END IF;

    RETURN jsonb_build_object(
        'conversation_id', v_chat.id,
        'state', v_chat.state,
        'version', v_chat.version,
        'messages', v_messages,
        'next_before_message_id', v_next
    );

END;
$function$;


-- Server-side execution only.

REVOKE ALL ON FUNCTION
public.jcn_support_customer_allowed_v1(text)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
public.jcn_support_open_customer_v1(text)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
public.jcn_support_append_customer_v1(
    text, uuid, uuid, text
)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
public.jcn_support_customer_history_v1(
    text, uuid, uuid, integer
)
FROM PUBLIC, anon, authenticated;


GRANT EXECUTE ON FUNCTION
public.jcn_support_customer_allowed_v1(text)
TO service_role;

GRANT EXECUTE ON FUNCTION
public.jcn_support_open_customer_v1(text)
TO service_role;

GRANT EXECUTE ON FUNCTION
public.jcn_support_append_customer_v1(
    text, uuid, uuid, text
)
TO service_role;

GRANT EXECUTE ON FUNCTION
public.jcn_support_customer_history_v1(
    text, uuid, uuid, integer
)
TO service_role;

COMMIT;