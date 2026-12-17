-- JCN STEP 4.13E: controlled MAIN activation.
-- Apply once in the verified JCN MAIN project; no existing messages modified.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
DO $preflight$
BEGIN
 IF to_regclass('public.jcn_support_read_receipts') IS NOT NULL OR
    to_regprocedure('public.jcn_support_unread_v1(uuid,text,text,text,uuid[])') IS NOT NULL THEN
   RAISE EXCEPTION 'Unread objects already exist; inspect before retrying';
 END IF;
 IF to_regprocedure('public.jcn_support_typing_v1(uuid,text,text,text,boolean)') IS NULL OR
    NOT EXISTS (SELECT 1 FROM public.jcn_support_settings WHERE id=1 AND enabled IS TRUE AND mode='hybrid') THEN
   RAISE EXCEPTION 'Expected active hybrid support and typing foundation missing';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role' AND rolbypassrls) OR
    NOT has_table_privilege('service_role','public.jcn_support_messages','SELECT') OR
    NOT has_table_privilege('service_role','public.jcn_support_conversations','SELECT') OR
    NOT has_table_privilege('service_role','public.jcn_support_conversations','UPDATE') OR
    NOT has_table_privilege('service_role','public.customer_users','SELECT') OR
    NOT has_table_privilege('service_role','public.jcn_support_settings','SELECT') OR
    NOT has_function_privilege('service_role','public.jcn_support_live_agent_v1(text,text,boolean,integer)','EXECUTE') THEN
   RAISE EXCEPTION 'Required service authorization missing';
 END IF;
END;
$preflight$;
CREATE TABLE public.jcn_support_read_receipts (
  message_id uuid NOT NULL REFERENCES public.jcn_support_messages(id) ON DELETE CASCADE,
  reader_side text NOT NULL CHECK (reader_side IN ('customer','staff')),
  reader_id text NOT NULL CHECK (length(reader_id) BETWEEN 1 AND 128),
  read_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (message_id, reader_side, reader_id)
);
ALTER TABLE public.jcn_support_read_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.jcn_support_read_receipts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.jcn_support_read_receipts TO service_role;
-- p_seen_ids: null = read count; array = mark only messages actually rendered.
-- Trusted server supplies actor identity. Browser roles cannot call this RPC.
CREATE FUNCTION public.jcn_support_unread_v1(p_conversation_id uuid, p_side text, p_actor_id text, p_session_id text, p_seen_ids uuid[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO '' AS $$
DECLARE c public.jcn_support_conversations%ROWTYPE;
 s public.jcn_support_settings%ROWTYPE;
 v_count bigint;
BEGIN
 IF p_conversation_id IS NULL OR p_side IS NULL OR p_side NOT IN ('customer','staff')
 OR p_actor_id IS NULL OR length(p_actor_id) NOT BETWEEN 1 AND 128
 OR coalesce(cardinality(p_seen_ids),0)>100 OR array_position(p_seen_ids,NULL::uuid) IS NOT NULL THEN RETURN NULL; END IF;
 SELECT * INTO s FROM public.jcn_support_settings WHERE id=1;
 IF NOT FOUND OR s.enabled IS DISTINCT FROM true THEN RETURN NULL; END IF;
 SELECT * INTO c FROM public.jcn_support_conversations WHERE id=p_conversation_id;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.customer_users u WHERE u.id::text=c.customer_id AND u.status='active') THEN RETURN NULL; END IF;
 IF p_side='customer' THEN
   IF p_session_id IS NOT NULL OR c.customer_id IS DISTINCT FROM p_actor_id THEN RETURN NULL; END IF;
 ELSE
   IF c.state IS DISTINCT FROM 'human' OR c.assigned_agent_id IS DISTINCT FROM p_actor_id OR p_session_id IS NULL
   OR NOT coalesce(public.jcn_support_live_agent_v1(p_actor_id,p_session_id,false,s.heartbeat_timeout_seconds),false) THEN RETURN NULL; END IF;
 END IF;
 -- Revalidate assignment and lifecycle after presence verification.
 PERFORM 1 FROM public.jcn_support_conversations x WHERE x.id=c.id AND x.version=c.version AND x.state=c.state
 AND x.customer_id=c.customer_id AND x.assigned_agent_id IS NOT DISTINCT FROM c.assigned_agent_id FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF p_seen_ids IS NOT NULL THEN
   -- Reject the entire batch if any ID is outside this conversation or not incoming.
   IF EXISTS(SELECT 1 FROM unnest(p_seen_ids) AS i(id) WHERE NOT EXISTS(
     SELECT 1 FROM public.jcn_support_messages m WHERE m.id=i.id AND m.conversation_id=c.id
     AND ((p_side='staff' AND m.sender_type='customer') OR (p_side='customer' AND m.sender_type IN ('ai','agent')))
   )) THEN RETURN NULL; END IF;
   INSERT INTO public.jcn_support_read_receipts(message_id,reader_side,reader_id)
     SELECT DISTINCT i.id,p_side,p_actor_id FROM unnest(p_seen_ids) AS i(id)
     ON CONFLICT DO NOTHING;
 END IF;
 SELECT count(*) INTO v_count FROM public.jcn_support_messages m
 WHERE m.conversation_id=c.id AND ((p_side='staff' AND m.sender_type='customer') OR (p_side='customer' AND m.sender_type IN ('ai','agent')))
 AND NOT EXISTS(SELECT 1 FROM public.jcn_support_read_receipts r WHERE r.message_id=m.id AND r.reader_side=p_side AND r.reader_id=p_actor_id);
 RETURN jsonb_build_object('unreadCount',v_count);
END $$;
REVOKE ALL ON FUNCTION public.jcn_support_unread_v1(uuid,text,text,text,uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_support_unread_v1(uuid,text,text,text,uuid[]) TO service_role;
-- Fail closed on unexpected permissions. All DDL rolls back on failure.
DO $verify$
DECLARE r text; p text;
BEGIN
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.jcn_support_read_receipts'::regclass) OR
    (SELECT prosecdef FROM pg_proc WHERE oid='public.jcn_support_unread_v1(uuid,text,text,text,uuid[])'::regprocedure) THEN
   RAISE EXCEPTION 'RLS or invoker verification failed';
 END IF;
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
  FOREACH p IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] LOOP
   IF has_table_privilege(r,'public.jcn_support_read_receipts',p) THEN
    RAISE EXCEPTION 'Unexpected browser table privilege: % %',r,p;
   END IF;
  END LOOP;
  IF has_function_privilege(r,'public.jcn_support_unread_v1(uuid,text,text,text,uuid[])','EXECUTE') THEN
   RAISE EXCEPTION 'Unexpected browser RPC privilege: %',r;
  END IF;
 END LOOP;
 IF NOT has_table_privilege('service_role','public.jcn_support_read_receipts','SELECT') OR
    NOT has_table_privilege('service_role','public.jcn_support_read_receipts','INSERT') OR
    NOT has_function_privilege('service_role','public.jcn_support_unread_v1(uuid,text,text,text,uuid[])','EXECUTE') THEN
   RAISE EXCEPTION 'Missing required service-role access';
 END IF;
END;
$verify$;
SET LOCAL ROLE service_role;
DO $smoke$
BEGIN
 IF public.jcn_support_unread_v1(NULL,'customer','activation-check',NULL,NULL) IS NOT NULL THEN
   RAISE EXCEPTION 'Invalid conversation was not rejected';
 END IF;
 IF EXISTS (SELECT 1 FROM public.jcn_support_read_receipts) THEN
   RAISE EXCEPTION 'New receipt table unexpectedly contains records';
 END IF;
END;
$smoke$;
RESET ROLE;
NOTIFY pgrst, 'reload schema';
COMMIT;
SELECT 'PASS: STEP 4.13E UNREAD DATABASE ACTIVATED' AS result;
