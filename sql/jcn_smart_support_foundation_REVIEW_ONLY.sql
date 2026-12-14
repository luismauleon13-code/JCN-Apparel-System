-- =========================================================
-- JCN SMART SUPPORT
-- STEP 2.2A - DATABASE FOUNDATION
-- REVIEW ONLY
-- NOT APPROVED FOR PRODUCTION EXECUTION
-- =========================================================

BEGIN;

-- =========================================================
-- 01. GLOBAL SUPPORT SETTINGS
-- =========================================================

CREATE TABLE public.jcn_support_settings (
    id smallint PRIMARY KEY DEFAULT 1
        CHECK (id = 1),

    enabled boolean NOT NULL DEFAULT false,

    mode text NOT NULL DEFAULT 'hybrid'
        CHECK (
            mode IN (
                'hybrid',
                'ai_only',
                'human_only',
                'manual_takeover'
            )
        ),

    handover_timeout_seconds integer
        NOT NULL DEFAULT 60
        CHECK (
            handover_timeout_seconds
            BETWEEN 15 AND 300
        ),

    heartbeat_timeout_seconds integer
        NOT NULL DEFAULT 90
        CHECK (
            heartbeat_timeout_seconds
            BETWEEN 30 AND 600
        ),

    updated_at timestamptz
        NOT NULL DEFAULT now(),

    updated_by text
);

INSERT INTO public.jcn_support_settings (id)
VALUES (1);

-- =========================================================
-- 02. SUPPORT AGENT PREFERENCES
-- Actual presence must be verified by the server.
-- =========================================================

CREATE TABLE public.jcn_support_agents (
    agent_id text PRIMARY KEY
        CHECK (length(btrim(agent_id)) > 0),

    role text NOT NULL
        CHECK (
            role IN (
                'admin',
                'cashier',
                'inventory_staff',
                'graphic_designer'
            )
        ),

    accepting boolean
        NOT NULL DEFAULT false,

    availability text
        NOT NULL DEFAULT 'available'
        CHECK (
            availability IN (
                'available',
                'away',
                'busy'
            )
        ),

    updated_at timestamptz
        NOT NULL DEFAULT now()
);

-- =========================================================
-- 03. SUPPORT CONVERSATIONS
-- =========================================================

CREATE TABLE public.jcn_support_conversations (
    id uuid PRIMARY KEY
        DEFAULT gen_random_uuid(),

    customer_id text NOT NULL
        CHECK (length(btrim(customer_id)) > 0),

    category text NOT NULL
        DEFAULT 'general',

    state text NOT NULL DEFAULT 'ai'
        CHECK (
            state IN (
                'ai',
                'waiting',
                'human',
                'resolved'
            )
        ),

    assigned_agent_id text
        REFERENCES public.jcn_support_agents(agent_id),

    first_answered boolean
        NOT NULL DEFAULT false,

    version bigint NOT NULL DEFAULT 0
        CHECK (version >= 0),

    waiting_since timestamptz,

    ai_claim_token uuid,

    ai_claim_expires_at timestamptz,

    ai_reply_to uuid,

    created_at timestamptz
        NOT NULL DEFAULT now(),

    updated_at timestamptz
        NOT NULL DEFAULT now(),

    resolved_at timestamptz,

    CHECK (
        (state = 'human') =
        (assigned_agent_id IS NOT NULL)
    ),

    CHECK (
        (state = 'waiting') =
        (waiting_since IS NOT NULL)
    ),

    CHECK (
        (state = 'resolved') =
        (resolved_at IS NOT NULL)
    ),

    CHECK (
        (ai_claim_token IS NULL) =
        (ai_claim_expires_at IS NULL)
    ),

    CHECK (
        (ai_claim_token IS NULL) =
        (ai_reply_to IS NULL)
    ),

    CHECK (
        ai_claim_token IS NULL
        OR state = 'ai'
    )
);

-- Only one unresolved conversation per customer.

CREATE UNIQUE INDEX jcn_support_one_open_chat
ON public.jcn_support_conversations(customer_id)
WHERE state <> 'resolved';

CREATE INDEX jcn_support_queue_idx
ON public.jcn_support_conversations(
    state,
    waiting_since
);

CREATE INDEX jcn_support_agent_idx
ON public.jcn_support_conversations(
    assigned_agent_id,
    updated_at DESC
);

-- =========================================================
-- 04. PERMANENT MESSAGE HISTORY
-- =========================================================

CREATE TABLE public.jcn_support_messages (
    id uuid PRIMARY KEY
        DEFAULT gen_random_uuid(),

    conversation_id uuid NOT NULL
        REFERENCES public.jcn_support_conversations(id),

    sender_type text NOT NULL
        CHECK (
            sender_type IN (
                'customer',
                'ai',
                'agent',
                'system'
            )
        ),

    sender_id text,

    content text NOT NULL
        CHECK (
            length(btrim(content))
            BETWEEN 1 AND 6000
        ),

    client_message_id uuid,

    reply_to_id uuid,

    metadata jsonb NOT NULL
        DEFAULT '{}'::jsonb,

    created_at timestamptz
        NOT NULL DEFAULT now(),

    CHECK (
        CASE
            WHEN sender_type IN ('customer', 'agent')
            THEN sender_id IS NOT NULL
                AND length(btrim(sender_id)) > 0
            ELSE sender_id IS NULL
        END
    ),

    CHECK (
        sender_type <> 'customer'
        OR length(content) <= 600
    ),

    UNIQUE (conversation_id, id),

    UNIQUE (
        conversation_id,
        client_message_id
    ),

    FOREIGN KEY (conversation_id, reply_to_id)
        REFERENCES public.jcn_support_messages(
            conversation_id,
            id
        )
);

CREATE INDEX jcn_support_message_history_idx
ON public.jcn_support_messages(
    conversation_id,
    created_at,
    id
);

-- Prevent duplicate AI replies for the same question.

CREATE UNIQUE INDEX jcn_support_unique_ai_reply
ON public.jcn_support_messages(
    conversation_id,
    reply_to_id
)
WHERE sender_type = 'ai'
AND reply_to_id IS NOT NULL;

ALTER TABLE public.jcn_support_conversations
ADD CONSTRAINT jcn_support_ai_target_fk
FOREIGN KEY (id, ai_reply_to)
REFERENCES public.jcn_support_messages(
    conversation_id,
    id
);

-- =========================================================
-- 05. ATOMIC AI OR HUMAN CLAIM
--
-- Returns the new version on success.
-- Returns NULL when the claim loses or is rejected.
--
-- Caller must verify identity, role and current presence.
-- =========================================================

CREATE FUNCTION public.jcn_support_try_claim_v1(
    p_conversation_id uuid,
    p_expected_version bigint,
    p_kind text,
    p_agent_id text,
    p_claim_token uuid,
    p_message_id uuid
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
    v_version bigint;
    v_mode text;
    v_enabled boolean;
    v_timeout integer;
    v_now timestamptz;
BEGIN

    SELECT
        enabled,
        mode,
        handover_timeout_seconds
    INTO
        v_enabled,
        v_mode,
        v_timeout
    FROM public.jcn_support_settings
    WHERE id = 1
    FOR SHARE;

    IF v_enabled IS DISTINCT FROM true THEN
        RETURN NULL;
    END IF;

    v_now := clock_timestamp();

    IF p_kind = 'human' THEN

        IF v_mode = 'ai_only'
            OR p_agent_id IS NULL
            OR p_claim_token IS NOT NULL
            OR p_message_id IS NOT NULL
        THEN
            RETURN NULL;
        END IF;

        IF NOT EXISTS (
            SELECT 1
            FROM public.jcn_support_agents
            WHERE agent_id = p_agent_id
              AND accepting = true
              AND availability = 'available'
        ) THEN
            RETURN NULL;
        END IF;

        UPDATE public.jcn_support_conversations AS c
        SET
            state = 'human',
            assigned_agent_id = p_agent_id,
            waiting_since = NULL,
            ai_claim_token = NULL,
            ai_claim_expires_at = NULL,
            ai_reply_to = NULL,
            version = c.version + 1,
            updated_at = clock_timestamp()
        WHERE c.id = p_conversation_id
          AND c.version = p_expected_version
          AND c.state IN ('ai', 'waiting')
          AND c.assigned_agent_id IS NULL
          AND (
              c.ai_claim_token IS NULL
              OR c.ai_claim_expires_at <= clock_timestamp()
          )
          AND (
              v_mode <> 'hybrid'
              OR c.first_answered = true
          )
          AND (
              v_mode <> 'hybrid'
              OR c.waiting_since IS NULL
              OR clock_timestamp() <
                 c.waiting_since +
                 make_interval(secs => v_timeout)
          )
        RETURNING c.version INTO v_version;

        RETURN v_version;

    ELSIF p_kind = 'ai' THEN

        IF v_mode = 'human_only'
            OR p_agent_id IS NOT NULL
            OR p_claim_token IS NULL
            OR p_message_id IS NULL
        THEN
            RETURN NULL;
        END IF;

        UPDATE public.jcn_support_conversations AS c
        SET
            state = 'ai',
            assigned_agent_id = NULL,
            waiting_since = NULL,
            ai_claim_token = p_claim_token,
            ai_claim_expires_at =
                clock_timestamp() + interval '45 seconds',
            ai_reply_to = p_message_id,
            version = c.version + 1,
            updated_at = clock_timestamp()
        WHERE c.id = p_conversation_id
          AND c.version = p_expected_version
          AND c.state IN ('ai', 'waiting')
          AND c.assigned_agent_id IS NULL
          AND (
              c.ai_claim_token IS NULL
              OR c.ai_claim_expires_at <= clock_timestamp()
          )
          AND EXISTS (
              SELECT 1
              FROM public.jcn_support_messages AS m
              WHERE m.id = p_message_id
                AND m.conversation_id = c.id
                AND m.sender_type = 'customer'
                AND m.sender_id = c.customer_id
          )
          AND NOT EXISTS (
              SELECT 1
              FROM public.jcn_support_messages AS m
              WHERE m.conversation_id = c.id
                AND m.sender_type = 'ai'
                AND m.reply_to_id = p_message_id
          )
        RETURNING c.version INTO v_version;

        RETURN v_version;

    END IF;

    RETURN NULL;

END;
$function$;

-- =========================================================
-- 06. ATOMIC AI RESPONSE COMPLETION
--
-- Old or expired AI claims cannot publish replies.
-- Message insertion and claim release are transactional.
-- =========================================================

CREATE FUNCTION public.jcn_support_finish_ai_v1(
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
    v_reply_to uuid;
    v_message_id uuid;
BEGIN

    IF p_content IS NULL
        OR length(btrim(p_content)) NOT BETWEEN 1 AND 6000
        OR p_claim_token IS NULL
    THEN
        RETURN NULL;
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.jcn_support_settings
        WHERE id = 1
          AND enabled = true
          AND mode <> 'human_only'
        FOR SHARE
    ) THEN
        RETURN NULL;
    END IF;

    SELECT ai_reply_to
    INTO v_reply_to
    FROM public.jcn_support_conversations
    WHERE id = p_conversation_id
      AND state = 'ai'
      AND ai_claim_token = p_claim_token
      AND ai_claim_expires_at > clock_timestamp()
    FOR UPDATE;

    IF NOT FOUND OR v_reply_to IS NULL THEN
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
    WHERE id = p_conversation_id
      AND ai_claim_token = p_claim_token
      AND ai_claim_expires_at > clock_timestamp();

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    INSERT INTO public.jcn_support_messages (
        conversation_id,
        sender_type,
        content,
        reply_to_id,
        metadata
    )
    VALUES (
        p_conversation_id,
        'ai',
        p_content,
        v_reply_to,
        coalesce(p_metadata, '{}'::jsonb)
    )
    RETURNING id INTO v_message_id;

    RETURN v_message_id;

END;
$function$;

-- =========================================================
-- 07. DATABASE ACCESS PROTECTION
-- Existing Express backend only.
-- =========================================================

ALTER TABLE public.jcn_support_settings
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.jcn_support_agents
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.jcn_support_conversations
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.jcn_support_messages
ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
    public.jcn_support_settings,
    public.jcn_support_agents,
    public.jcn_support_conversations,
    public.jcn_support_messages
FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE ON TABLE
    public.jcn_support_settings,
    public.jcn_support_agents,
    public.jcn_support_conversations,
    public.jcn_support_messages
TO service_role;

REVOKE ALL ON FUNCTION
    public.jcn_support_try_claim_v1(
        uuid, bigint, text, text, uuid, uuid
    )
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
    public.jcn_support_finish_ai_v1(
        uuid, uuid, text, jsonb
    )
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.jcn_support_try_claim_v1(
        uuid, bigint, text, text, uuid, uuid
    )
TO service_role;

GRANT EXECUTE ON FUNCTION
    public.jcn_support_finish_ai_v1(
        uuid, uuid, text, jsonb
    )
TO service_role;

COMMIT;

-- =========================================================
-- END OF REVIEW-ONLY SQL
-- =========================================================