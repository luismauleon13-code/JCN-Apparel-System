-- JCN SMART SUPPORT - STEP 2.7A.2
-- REVIEW ONLY - NOT FOR PRODUCTION INSTALLATION.

BEGIN;

CREATE FUNCTION public.jcn_support_public_design_v1(
    p_sender text,
    p_metadata jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
    v_concept jsonb;
    v_result jsonb := '{}'::jsonb;
    v_key text;
    v_text text;
    v_max integer;
BEGIN

    -- Only AI-authored messages can expose a design.

    IF p_sender IS DISTINCT FROM 'ai' THEN
        RETURN NULL;
    END IF;

    v_concept := p_metadata->'design_concept';

    IF jsonb_typeof(v_concept)
           IS DISTINCT FROM 'object'
       OR v_concept->>'placement'
           IS DISTINCT FROM 'front' THEN

        RETURN NULL;

    END IF;

    FOREACH v_key IN ARRAY
        ARRAY['title', 'text', 'description']
    LOOP

        IF jsonb_typeof(v_concept->v_key)
              IS DISTINCT FROM 'string' THEN

            RETURN NULL;

        END IF;

        v_text := btrim(
            v_concept->>v_key
        );

        v_max := CASE v_key
            WHEN 'title' THEN 60
            WHEN 'text' THEN 40
            ELSE 240
        END;

        IF char_length(v_text)
              NOT BETWEEN 1 AND v_max

           OR v_text ~ '[<>{}[:cntrl:]]'

           OR v_text ~* '(https?://|javascript:|data:)'
        THEN

            RETURN NULL;

        END IF;

        v_result := v_result ||
            jsonb_build_object(
                v_key,
                v_text
            );

    END LOOP;

    RETURN v_result ||
        jsonb_build_object(
            'placement', 'front'
        );

END;
$function$;

REVOKE ALL ON FUNCTION
public.jcn_support_public_design_v1(text, jsonb)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
public.jcn_support_public_design_v1(text, jsonb)
TO service_role;

CREATE OR REPLACE FUNCTION public.jcn_support_customer_history_v1(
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
                        END,
                    'design_concept',
                        public.jcn_support_public_design_v1(
                            m.sender_type::text,
                            m.metadata
                        )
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

REVOKE ALL ON FUNCTION
public.jcn_support_customer_history_v1(
    text, uuid, uuid, integer
)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
public.jcn_support_customer_history_v1(
    text, uuid, uuid, integer
)
TO service_role;

COMMIT;