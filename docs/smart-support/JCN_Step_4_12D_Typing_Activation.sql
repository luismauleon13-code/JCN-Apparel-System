-- JCN Step 4.12D: controlled activation after isolated rehearsal.
-- Run only in the verified MAIN project SQL Editor (wxnhqntrydzzwzwrqghk).
-- Creates two new objects only. No existing conversation or message changes.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
DO $preflight$
BEGIN
  IF to_regclass('public.jcn_support_typing_signals') IS NOT NULL
     OR to_regprocedure('public.jcn_support_typing_v1(uuid,text,text,text,boolean)') IS NOT NULL THEN
    RAISE EXCEPTION 'Typing object already exists; stop and inspect before rerunning';
  END IF;
  IF to_regprocedure('public.jcn_support_live_agent_v1(text,text,boolean,integer)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.jcn_support_settings WHERE id=1 AND enabled IS TRUE AND mode <> 'ai_only') THEN
    RAISE EXCEPTION 'Support prerequisites missing or disabled';
  END IF;
  IF NOT has_function_privilege('service_role','public.jcn_support_live_agent_v1(text,text,boolean,integer)','EXECUTE')
     OR NOT has_table_privilege('service_role','public.jcn_support_conversations','SELECT')
     OR NOT has_table_privilege('service_role','public.jcn_support_conversations','UPDATE')
     OR NOT has_table_privilege('service_role','public.jcn_support_settings','SELECT')
     OR NOT has_table_privilege('service_role','public.customer_users','SELECT')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role' AND rolbypassrls) THEN
    RAISE EXCEPTION 'Service role prerequisites missing';
  END IF;
END;
$preflight$;


CREATE TABLE public.jcn_support_typing_signals (
    conversation_id uuid NOT NULL REFERENCES public.jcn_support_conversations(id) ON DELETE CASCADE,
    side text NOT NULL CHECK (side IN ('customer','staff')),
    agent_id text NOT NULL,
    conversation_version bigint NOT NULL CHECK (conversation_version >= 0),
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (conversation_id, side)
);
ALTER TABLE public.jcn_support_typing_signals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.jcn_support_typing_signals FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.jcn_support_typing_signals TO service_role;

-- p_typing NULL = read only; true = renew; false = clear.
-- Actor and session arguments must come exclusively from verified server middleware.
CREATE FUNCTION public.jcn_support_typing_v1(
    p_conversation_id uuid,
    p_side text,
    p_actor_id text,
    p_session_id text,
    p_typing boolean
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path TO ''
AS $function$
DECLARE
    c public.jcn_support_conversations%ROWTYPE;
    s public.jcn_support_settings%ROWTYPE;
    v_peer text;
    v_now timestamptz;
    v_peer_typing boolean;
BEGIN
    IF p_conversation_id IS NULL OR p_side IS NULL
       OR p_side NOT IN ('customer','staff')
       OR p_actor_id IS NULL OR length(p_actor_id) NOT BETWEEN 1 AND 128 THEN
        RETURN NULL;
    END IF;

    SELECT * INTO s FROM public.jcn_support_settings WHERE id = 1;
    IF NOT FOUND OR s.enabled IS DISTINCT FROM true OR s.mode = 'ai_only' THEN
        RETURN NULL;
    END IF;

    -- Snapshot the assignment; the conversation version fences stale signals.
    SELECT * INTO c FROM public.jcn_support_conversations WHERE id = p_conversation_id;
    IF NOT FOUND OR c.state IS DISTINCT FROM 'human' OR c.assigned_agent_id IS NULL THEN
        RETURN NULL;
    END IF;

    IF p_side = 'customer' THEN
        IF p_session_id IS NOT NULL OR c.customer_id IS DISTINCT FROM p_actor_id
           OR NOT EXISTS (SELECT 1 FROM public.customer_users u
                          WHERE u.id::text = p_actor_id AND u.status = 'active') THEN
            RETURN NULL;
        END IF;
        IF NOT public.jcn_support_live_agent_v1(c.assigned_agent_id, NULL, false, s.heartbeat_timeout_seconds) THEN
            RETURN jsonb_build_object('peerTyping', false);
        END IF;
        v_peer := 'staff';
    ELSE
        IF p_session_id IS NULL OR c.assigned_agent_id IS DISTINCT FROM p_actor_id
           OR NOT public.jcn_support_live_agent_v1(p_actor_id, p_session_id, false, s.heartbeat_timeout_seconds) THEN
            RETURN NULL;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM public.customer_users u
                       WHERE u.id::text = c.customer_id AND u.status = 'active') THEN
            RETURN NULL;
        END IF;
        v_peer := 'customer';
    END IF;

    -- Re-read under a shared conversation lock after presence validation.
    -- No action is taken if the assignment/version changed during authorization.
    PERFORM 1 FROM public.jcn_support_conversations x
      WHERE x.id = c.id AND x.state = 'human'
        AND x.version = c.version AND x.assigned_agent_id = c.assigned_agent_id
        AND x.customer_id = c.customer_id FOR SHARE;
    IF NOT FOUND THEN RETURN NULL; END IF;

    v_now := clock_timestamp();
    IF p_typing IS TRUE THEN
        INSERT INTO public.jcn_support_typing_signals AS existing
            (conversation_id, side, agent_id, conversation_version, expires_at)
        VALUES (c.id, p_side, c.assigned_agent_id, c.version, v_now + interval '6 seconds')
        ON CONFLICT (conversation_id, side) DO UPDATE
          SET agent_id = EXCLUDED.agent_id,
              conversation_version = EXCLUDED.conversation_version,
              expires_at = EXCLUDED.expires_at
          WHERE existing.conversation_version <= EXCLUDED.conversation_version;
    ELSIF p_typing IS FALSE THEN
        DELETE FROM public.jcn_support_typing_signals t
         WHERE t.conversation_id = c.id AND t.side = p_side
           AND t.agent_id = c.assigned_agent_id AND t.conversation_version = c.version;
    END IF;

    SELECT EXISTS (SELECT 1 FROM public.jcn_support_typing_signals t
                   WHERE t.conversation_id = c.id AND t.side = v_peer
                     AND t.agent_id = c.assigned_agent_id
                     AND t.conversation_version = c.version
                     AND t.expires_at > clock_timestamp()) INTO v_peer_typing;
    RETURN jsonb_build_object('peerTyping', v_peer_typing);
END;
$function$;
REVOKE ALL ON FUNCTION public.jcn_support_typing_v1(uuid,text,text,text,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_support_typing_v1(uuid,text,text,text,boolean) TO service_role;
-- Verify permissions before committing. Failures roll back both new objects.
DO $verify$
DECLARE r text; p text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.jcn_support_typing_signals'::regclass) THEN
    RAISE EXCEPTION 'RLS missing';
  END IF;
  IF (SELECT prosecdef FROM pg_proc WHERE oid='public.jcn_support_typing_v1(uuid,text,text,text,boolean)'::regprocedure) THEN
    RAISE EXCEPTION 'Function must use security invoker';
  END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    FOREACH p IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] LOOP
      IF has_table_privilege(r,'public.jcn_support_typing_signals',p) THEN
        RAISE EXCEPTION 'Browser table privilege found: % %', r,p;
      END IF;
    END LOOP;
    IF has_function_privilege(r,'public.jcn_support_typing_v1(uuid,text,text,text,boolean)','EXECUTE') THEN
      RAISE EXCEPTION 'Browser RPC privilege found: %', r;
    END IF;
  END LOOP;
  FOREACH p IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE'] LOOP
    IF NOT has_table_privilege('service_role','public.jcn_support_typing_signals',p) THEN
      RAISE EXCEPTION 'Service table privilege missing: %',p;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('service_role','public.jcn_support_typing_v1(uuid,text,text,text,boolean)','EXECUTE') THEN
    RAISE EXCEPTION 'Service RPC privilege missing';
  END IF;
END;
$verify$;
SET LOCAL ROLE service_role;
DO $smoke$
BEGIN
  IF public.jcn_support_typing_v1(NULL,'customer','activation-check',NULL,NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'Invalid request was not rejected';
  END IF;
  IF EXISTS (SELECT 1 FROM public.jcn_support_typing_signals) THEN
    RAISE EXCEPTION 'Unexpected existing typing signal';
  END IF;
END;
$smoke$;
RESET ROLE;
COMMIT;
NOTIFY pgrst, 'reload schema';
SELECT 'PASS: STEP 4.12D TYPING DATABASE ACTIVATED' AS result;
