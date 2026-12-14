-- JCN SMART SUPPORT
-- STEP 2.4C.1
-- REVIEW ONLY - DO NOT INSTALL IN PRODUCTION.

BEGIN;


-- Validate staff identity and the specific
-- authenticated presence session.
--
-- No existing support preference is required.

CREATE FUNCTION public.jcn_support_staff_session_v1(
    p_agent_id text,
    p_session_id text
)
RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
    v_ttl integer;
    v_role text;
BEGIN

    IF p_agent_id IS NULL
       OR length(btrim(p_agent_id))
          NOT BETWEEN 1 AND 128
       OR p_session_id IS NULL
       OR length(btrim(p_session_id))
          NOT BETWEEN 1 AND 128 THEN
        RETURN NULL;
    END IF;

    SELECT heartbeat_timeout_seconds
    INTO v_ttl
    FROM public.jcn_support_settings
    WHERE id = 1
      AND enabled = true
    FOR SHARE;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    SELECT a.role::text
    INTO v_role
    FROM public.admin_users a
    JOIN public.staff_presence_sessions s
      ON s.staff_id::text = a.id::text
    WHERE a.id::text = p_agent_id
      AND s.id::text = p_session_id
      AND a.status::text = 'active'
      AND a.role::text IN (
          'admin',
          'cashier',
          'inventory_staff',
          'graphic_designer'
      )
      AND s.logout_at IS NULL
      AND s.expires_at > clock_timestamp()
      AND s.last_seen_at <= clock_timestamp()
      AND s.last_seen_at >
          clock_timestamp() -
          make_interval(secs => v_ttl)
    FOR SHARE OF a, s;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    RETURN v_role;

END;
$function$;


-- Read or update the authenticated staff
-- member's own support availability.
--
-- NULL/NULL means read-only.

CREATE FUNCTION public.jcn_support_staff_availability_v1(
    p_agent_id text,
    p_session_id text,
    p_accepting boolean,
    p_availability text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE

    v_role text;
    v_agent public.jcn_support_agents%ROWTYPE;

BEGIN

    v_role :=
        public.jcn_support_staff_session_v1(
            p_agent_id,
            p_session_id
        );

    IF v_role IS NULL THEN
        RETURN NULL;
    END IF;

    IF p_accepting IS NULL
       AND p_availability IS NULL THEN

        SELECT *
        INTO v_agent
        FROM public.jcn_support_agents
        WHERE agent_id = p_agent_id
          AND role = v_role
        FOR SHARE;

        IF NOT FOUND THEN

            RETURN jsonb_build_object(
                'agent_id', p_agent_id,
                'role', v_role,
                'online', true,
                'accepting', false,
                'availability', 'available'
            );

        END IF;

    ELSE

        IF p_accepting IS NULL
           OR p_availability IS NULL
           OR p_availability NOT IN (
               'available', 'away', 'busy'
           )
           OR (
               p_accepting
               AND p_availability <> 'available'
           ) THEN

            RETURN NULL;

        END IF;

        INSERT INTO public.jcn_support_agents (
            agent_id,
            role,
            accepting,
            availability,
            updated_at
        )
        VALUES (
            p_agent_id,
            v_role,
            p_accepting,
            p_availability,
            clock_timestamp()
        )
        ON CONFLICT (agent_id)
        DO UPDATE SET
            role = EXCLUDED.role,
            accepting = EXCLUDED.accepting,
            availability = EXCLUDED.availability,
            updated_at = EXCLUDED.updated_at
        RETURNING * INTO v_agent;

    END IF;

    RETURN jsonb_build_object(
        'agent_id', v_agent.agent_id,
        'role', v_role,
        'online', true,
        'accepting', v_agent.accepting,
        'availability', v_agent.availability
    );

END;
$function$;


-- Return only eligible queue metadata and
-- conversations assigned to this agent.
--
-- Do not expose message content, customer
-- identity or internal AI claim credentials.

CREATE FUNCTION public.jcn_support_staff_inbox_v1(
    p_agent_id text,
    p_session_id text,
    p_after_id uuid,
    p_limit integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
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
                        AND c.first_answered = true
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


-- Full history is restricted to the current
-- assigned human owner.
--
-- Lock ordering:
-- settings -> customer -> conversation -> staff.

CREATE FUNCTION public.jcn_support_staff_history_v1(
    p_agent_id text,
    p_session_id text,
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

    v_customer text;
    v_result jsonb;
    v_messages jsonb;

BEGIN

    IF p_limit IS NULL
       OR p_limit NOT BETWEEN 1 AND 50
       OR p_conversation_id IS NULL
       OR p_agent_id IS NULL THEN

        RETURN NULL;

    END IF;

    SELECT customer_id
    INTO v_customer
    FROM public.jcn_support_conversations
    WHERE id = p_conversation_id
      AND state = 'human'
      AND assigned_agent_id = p_agent_id;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    IF NOT public.jcn_support_customer_allowed_v1(
        v_customer
    ) THEN

        RETURN NULL;

    END IF;

    -- Recheck ownership under a row lock.

    PERFORM 1
    FROM public.jcn_support_conversations
    WHERE id = p_conversation_id
      AND customer_id = v_customer
      AND state = 'human'
      AND assigned_agent_id = p_agent_id
    FOR SHARE;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    IF public.jcn_support_staff_session_v1(
        p_agent_id,
        p_session_id
    ) IS NULL THEN

        RETURN NULL;

    END IF;

    -- Reuse the verified history pagination.

    v_result :=
        public.jcn_support_customer_history_v1(
            v_customer,
            p_conversation_id,
            p_before_message_id,
            p_limit
        );

    IF v_result IS NULL THEN
        RETURN NULL;
    END IF;

    -- Customer retry keys are not needed
    -- by the staff interface.

    SELECT coalesce(

        jsonb_agg(
            item - 'client_message_id'
            ORDER BY position
        ),

        '[]'::jsonb

    )
    INTO v_messages

    FROM jsonb_array_elements(
        v_result->'messages'
    )
    WITH ORDINALITY AS m(item, position);

    RETURN jsonb_set(
        v_result,
        '{messages}',
        v_messages
    );

END;
$function$;


REVOKE ALL ON FUNCTION

    public.jcn_support_staff_session_v1(
        text, text
    ),

    public.jcn_support_staff_availability_v1(
        text, text, boolean, text
    ),

    public.jcn_support_staff_inbox_v1(
        text, text, uuid, integer
    ),

    public.jcn_support_staff_history_v1(
        text, text, uuid, uuid, integer
    )

FROM PUBLIC, anon, authenticated;


GRANT EXECUTE ON FUNCTION

    public.jcn_support_staff_session_v1(
        text, text
    ),

    public.jcn_support_staff_availability_v1(
        text, text, boolean, text
    ),

    public.jcn_support_staff_inbox_v1(
        text, text, uuid, integer
    ),

    public.jcn_support_staff_history_v1(
        text, text, uuid, uuid, integer
    )

TO service_role;

COMMIT;