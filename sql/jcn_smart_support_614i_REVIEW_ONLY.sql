-- 6.14I. Separate MAIN approval required. No changes to conversation or message rows.
-- The v1 inbox stays available to older servers and all non-admin roles.
BEGIN;

CREATE OR REPLACE FUNCTION public.jcn_support_answered_ai_v1(p_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT FROM public.jcn_support_conversations c
    JOIN public.customer_users u ON u.id::text = c.customer_id AND u.status::text = 'active'
    WHERE c.id = p_id AND c.state = 'ai' AND c.assigned_agent_id IS NULL
      AND c.resolved_at IS NULL AND NOT c.resume_ai_once
      AND NOT c.human_requested AND c.ai_claim_token IS NULL
      AND public.jcn_support_pending_message_v1(c.id) IS NULL
      AND EXISTS (SELECT FROM public.jcn_support_messages m
                  WHERE m.conversation_id = c.id AND m.sender_type = 'ai')
  );
$$;

CREATE OR REPLACE FUNCTION public.jcn_support_admin_inbox_v1(
  p_agent_id text, p_session_id text, p_after_id uuid, p_limit integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  base jsonb;
  page jsonb;
BEGIN
  IF public.jcn_support_staff_session_v1(p_agent_id,p_session_id) IS DISTINCT FROM 'admin'
    THEN RETURN NULL; END IF;
  base := public.jcn_support_staff_inbox_v1(p_agent_id,p_session_id,p_after_id,p_limit);
  IF base IS NULL OR base->>'mode' <> 'hybrid' THEN RETURN base; END IF;
  -- Merge both sources before choosing the cursor. Never grant ownership in a read.
  WITH ordinary AS (
    SELECT (item->>'conversation_id')::uuid AS id, item
    FROM jsonb_array_elements(base->'conversations') AS rows(item)
  ), answered AS (
    SELECT c.id, jsonb_build_object(
      'conversation_id', c.id, 'state', c.state, 'category', c.category,
      'customer_name', left(nullif(btrim(u.full_name::text),''),120),
      'version', c.version, 'assigned_to_me', false, 'waiting_since', null,
      'updated_at', c.updated_at, 'has_pending_message', false, 'can_preview', true
    ) AS item
    FROM public.jcn_support_conversations c
    JOIN public.customer_users u ON u.id::text = c.customer_id
    WHERE c.state = 'ai' AND (p_after_id IS NULL OR c.id > p_after_id)
      AND public.jcn_support_answered_ai_v1(c.id)
      AND NOT EXISTS (SELECT FROM ordinary o WHERE o.id = c.id)
    ORDER BY c.id LIMIT p_limit
  ), combined AS (
    SELECT * FROM ordinary UNION ALL SELECT * FROM answered ORDER BY id LIMIT p_limit
  )
  SELECT coalesce(jsonb_agg(item ORDER BY id),'[]'::jsonb) INTO page FROM combined;
  RETURN jsonb_build_object('mode','hybrid','conversations',page,'next_after_id',
    CASE WHEN jsonb_array_length(page) = p_limit THEN page->-1->>'conversation_id' END);
END;
$$;

CREATE OR REPLACE FUNCTION public.jcn_support_admin_history_v1(
  p_agent_id text, p_session_id text, p_conversation_id uuid, p_before_message_id uuid, p_limit integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  customer text;
  result jsonb;
  safe_messages jsonb;
BEGIN
  IF public.jcn_support_staff_session_v1(p_agent_id,p_session_id) IS DISTINCT FROM 'admin'
     OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN RETURN NULL; END IF;
  SELECT c.customer_id INTO customer FROM public.jcn_support_conversations c
    WHERE c.id = p_conversation_id AND c.state = 'ai';
  IF NOT FOUND THEN
    RETURN public.jcn_support_staff_history_v1(p_agent_id,p_session_id,p_conversation_id,p_before_message_id,p_limit);
  END IF;
  IF NOT EXISTS (SELECT FROM public.jcn_support_settings WHERE id=1 AND enabled AND mode='hybrid')
     OR NOT public.jcn_support_customer_allowed_v1(customer) THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.jcn_support_conversations
    WHERE id=p_conversation_id AND customer_id=customer AND state='ai' FOR SHARE;
  IF NOT FOUND OR NOT public.jcn_support_answered_ai_v1(p_conversation_id) THEN RETURN NULL; END IF;
  result := public.jcn_support_customer_history_v1(customer,p_conversation_id,p_before_message_id,p_limit);
  IF result IS NULL OR result->>'state' IS DISTINCT FROM 'ai' THEN RETURN NULL; END IF;
  SELECT coalesce(jsonb_agg(item - 'client_message_id' ORDER BY n),'[]'::jsonb)
    INTO safe_messages FROM jsonb_array_elements(result->'messages') WITH ORDINALITY AS m(item,n);
  RETURN jsonb_set(result,'{messages}',safe_messages) || '{"can_preview":true}'::jsonb;
END;
$$;

-- Older clients retain their original accept behavior. For an answered,
-- unassigned hybrid thread, repeat all eligibility checks under row locks.
CREATE OR REPLACE FUNCTION public.jcn_support_admin_accept_v1(
  p_conversation_id uuid, p_expected_version bigint, p_actor_id text, p_session_id text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  s public.jcn_support_settings%ROWTYPE;
  c public.jcn_support_conversations%ROWTYPE;
  customer text;
BEGIN
  SELECT * INTO s FROM public.jcn_support_settings WHERE id=1 AND enabled FOR SHARE;
  IF NOT FOUND OR public.jcn_support_staff_session_v1(p_actor_id,p_session_id) IS DISTINCT FROM 'admin'
    THEN RETURN NULL; END IF;
  IF s.mode <> 'hybrid' OR NOT public.jcn_support_answered_ai_v1(p_conversation_id) THEN
    RETURN public.jcn_support_lifecycle_v1(p_conversation_id,p_expected_version,'accept',
      p_actor_id,p_session_id,NULL,NULL,NULL);
  END IF;
  SELECT customer_id INTO customer FROM public.jcn_support_conversations WHERE id=p_conversation_id;
  IF NOT FOUND OR NOT public.jcn_support_customer_allowed_v1(customer) THEN RETURN NULL; END IF;
  SELECT * INTO c FROM public.jcn_support_conversations
    WHERE id=p_conversation_id AND customer_id=customer FOR UPDATE;
  IF NOT FOUND OR c.version IS DISTINCT FROM p_expected_version
    OR NOT public.jcn_support_answered_ai_v1(c.id)
    OR public.jcn_support_live_agent_v1(p_actor_id,p_session_id,true,s.heartbeat_timeout_seconds)
       IS DISTINCT FROM true THEN RETURN NULL; END IF;
  UPDATE public.jcn_support_conversations SET state='human', assigned_agent_id=p_actor_id,
    waiting_since=NULL, ai_claim_token=NULL, ai_claim_expires_at=NULL, ai_reply_to=NULL,
    version=version+1, updated_at=clock_timestamp()
    WHERE id=c.id AND version=p_expected_version AND state='ai' AND assigned_agent_id IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('state','human','version',c.version+1,
    'assigned_agent_id',p_actor_id,'message_id',NULL);
END;
$$;

REVOKE ALL ON FUNCTION public.jcn_support_answered_ai_v1(uuid),
  public.jcn_support_admin_accept_v1(uuid,bigint,text,text),
  public.jcn_support_admin_inbox_v1(text,text,uuid,integer),
  public.jcn_support_admin_history_v1(text,text,uuid,uuid,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_support_answered_ai_v1(uuid),
  public.jcn_support_admin_accept_v1(uuid,bigint,text,text),
  public.jcn_support_admin_inbox_v1(text,text,uuid,integer),
  public.jcn_support_admin_history_v1(text,text,uuid,uuid,integer) TO service_role;
COMMIT;
