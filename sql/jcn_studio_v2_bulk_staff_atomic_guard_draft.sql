-- JCN 11H.2 | DEVELOPMENT DRAFT ONLY | DO NOT DEPLOY
-- Requires the actual 11B ledger and 11D attempt schema, assembled in a later
-- consolidated rollback transaction. This file preserves the tested guard and
-- hash-pinned clone construction; it is not the standalone fixture test suite.
-- All callers must acquire the order row lock before invoking the guard.
-- Before activation: atomic replacement of legacy RPCs, authenticated inventory
-- actor UUID routing, service-role runtime tests, refund/cancel/expiry protection,
-- concurrency tests and complete sandbox verification. Never remove ROLLBACK.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL check_function_bodies = on;
DO $prerequisite$
BEGIN
 IF to_regclass('jcn_order_private.bulk_payment_plans') IS NULL
 OR to_regclass('jcn_order_private.bulk_payment_attempts') IS NULL
 OR to_regclass('jcn_order_private.bulk_payment_captures') IS NULL THEN
   RAISE EXCEPTION 'STOP: assemble the ledger dependencies in a consolidated rollback transaction first';
 END IF;
END $prerequisite$;

CREATE FUNCTION jcn_order_private.bulk_staff_guard_v1(o jsonb, action_name text, actor_id text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path TO ''
AS $fn$
DECLARE
 p jcn_order_private.bulk_payment_plans%ROWTYPE; r jcn_order_private.stock_reservations%ROWTYPE;
 i jsonb; first_item jsonb; q numeric:=0; cq numeric:=0; merch numeric:=0; has_plan boolean;
 paid numeric; dc int; bc int; oid uuid:=(o->>'id')::uuid;
BEGIN
 SELECT * INTO p FROM jcn_order_private.bulk_payment_plans WHERE order_id=oid; has_plan:=FOUND;
 IF jsonb_typeof(o->'inventory_items')='array' THEN
  FOR i IN SELECT value FROM jsonb_array_elements(o->'inventory_items') LOOP
   IF i->>'source'='studio-v2' OR i->>'is_customized'='true' OR coalesce(i->>'approved_design_id','')<>'' OR coalesce(i->>'custom_design_request_id','')<>'' THEN
    IF coalesce(i->>'quantity','') !~ '^[0-9]{1,6}$' THEN RAISE EXCEPTION 'Invalid customized quantity'; END IF;
    cq:=cq+(i->>'quantity')::numeric;
   END IF;
  END LOOP;
 END IF;
 IF NOT has_plan THEN IF cq>=10 THEN RAISE EXCEPTION 'Bulk ledger required'; END IF; RETURN false; END IF;
 IF action_name IS NULL OR action_name NOT IN ('verify-order','start','ready','release') THEN RAISE EXCEPTION 'Bulk staff action blocked'; END IF;
 IF p.environment IS DISTINCT FROM 'sandbox' OR p.custom_quantity NOT BETWEEN 10 AND 30
 OR o->>'payment_method' IS DISTINCT FROM 'PayPal' OR coalesce(o->>'status','') NOT IN ('Processing','Preparing','To Ship')
 OR o->>'stock_reserved_at' IS NULL OR o->>'paypal_environment' IS DISTINCT FROM 'sandbox'
 OR o->>'paypal_order_id' IS NOT NULL OR o->>'paypal_capture_id' IS NOT NULL OR o->>'paypal_refund_id' IS NOT NULL
 OR (o->>'subtotal')::numeric*100 IS DISTINCT FROM p.subtotal_minor::numeric
 OR (o->>'delivery_fee')::numeric*100 IS DISTINCT FROM p.shipping_minor::numeric
 OR (o->>'total_amount')::numeric*100 IS DISTINCT FROM p.total_minor::numeric
 THEN RAISE EXCEPTION 'Bulk order requires reconciliation'; END IF;
 SELECT * INTO r FROM jcn_order_private.stock_reservations WHERE order_id=oid FOR UPDATE;
 IF NOT FOUND OR r.ended_at IS NOT NULL OR r.customer_id IS DISTINCT FROM (o->>'user_id')::uuid OR r.request_id IS DISTINCT FROM (o->>'checkout_request_id')::uuid THEN RAISE EXCEPTION 'Bulk reservation invalid'; END IF;
 IF jsonb_typeof(o->'inventory_items') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Bulk items invalid'; END IF;
 first_item:=o->'inventory_items'->0;
 IF coalesce(first_item->>'approved_design_version','') !~ '^[1-9][0-9]{0,8}$' OR coalesce(first_item->>'product_id','') !~ '^[0-9a-fA-F-]{36}$' OR coalesce(first_item->>'approved_snapshot_sha256','') !~ '^[0-9a-fA-F]{64}$' OR o->>'checkout_request_id' IS NULL THEN RAISE EXCEPTION 'Bulk approval invalid'; END IF;
 FOR i IN SELECT value FROM jsonb_array_elements(o->'inventory_items') LOOP
  IF i->>'source' IS DISTINCT FROM 'studio-v2' OR i->'is_customized' IS DISTINCT FROM 'true'::jsonb
  OR i->>'approved_design_id' IS DISTINCT FROM o->>'checkout_request_id' OR i->>'custom_design_request_id' IS DISTINCT FROM o->>'checkout_request_id'
  OR i->>'approved_design_version' IS DISTINCT FROM first_item->>'approved_design_version' OR i->>'product_id' IS DISTINCT FROM first_item->>'product_id'
  OR i->>'approved_snapshot_sha256' IS DISTINCT FROM first_item->>'approved_snapshot_sha256'
  OR coalesce(i->>'quantity','') !~ '^[1-9][0-9]?$' OR coalesce(i->>'price','') !~ '^[0-9]{1,12}([.][0-9]{1,2})?$' THEN RAISE EXCEPTION 'Bulk items invalid'; END IF;
  q:=q+(i->>'quantity')::numeric; merch:=merch+(i->>'price')::numeric*100*(i->>'quantity')::numeric;
 END LOOP;
 IF q IS DISTINCT FROM p.custom_quantity::numeric OR merch IS DISTINCT FROM p.subtotal_minor::numeric THEN RAISE EXCEPTION 'Bulk quantity or price mismatch'; END IF;
 IF EXISTS (SELECT 1 FROM jcn_order_private.bulk_payment_captures c LEFT JOIN jcn_order_private.bulk_payment_attempts a ON a.order_id=c.order_id AND a.stage=c.stage
 WHERE c.order_id=oid AND (c.stage NOT IN ('deposit','balance') OR c.environment IS DISTINCT FROM p.environment OR c.currency IS DISTINCT FROM 'PHP'
 OR c.subtotal_minor IS DISTINCT FROM p.subtotal_minor OR c.shipping_minor IS DISTINCT FROM p.shipping_minor OR c.request_id IS DISTINCT FROM a.request_id OR c.paypal_order_id IS DISTINCT FROM a.paypal_order_id
 OR coalesce(c.paypal_order_id,'') !~ '^[A-Za-z0-9_-]{1,64}$' OR coalesce(c.paypal_capture_id,'') !~ '^[A-Za-z0-9_-]{1,64}$'
 OR a.claimed_at IS NULL OR c.verified_at IS NULL OR NOT isfinite(c.verified_at) OR NOT isfinite(a.claimed_at) OR c.verified_at<a.claimed_at
 OR a.expected_minor IS DISTINCT FROM c.amount_minor OR c.amount_minor IS DISTINCT FROM CASE WHEN c.stage='deposit' THEN p.initial_due_minor ELSE p.balance_due_minor END))
 THEN RAISE EXCEPTION 'Bulk capture invalid'; END IF;
 SELECT coalesce(sum(amount_minor),0),count(*) FILTER(WHERE stage='deposit'),count(*) FILTER(WHERE stage='balance') INTO paid,dc,bc FROM jcn_order_private.bulk_payment_captures WHERE order_id=oid;
 IF dc<>1 OR bc NOT IN (0,1) OR (bc=0 AND (paid IS DISTINCT FROM p.initial_due_minor::numeric OR o->>'payment_status' IS DISTINCT FROM 'Partially Paid')) OR (bc=1 AND (paid IS DISTINCT FROM p.total_minor::numeric OR o->>'payment_status' IS DISTINCT FROM 'Paid')) THEN RAISE EXCEPTION 'Verified bulk deposit required'; END IF;
 IF EXISTS (SELECT 1 FROM jcn_order_private.bulk_payment_captures WHERE order_id=oid GROUP BY paypal_capture_id HAVING count(*)>1) OR EXISTS (SELECT 1 FROM jcn_order_private.bulk_payment_captures WHERE order_id=oid GROUP BY paypal_order_id HAVING count(*)>1) THEN RAISE EXCEPTION 'Duplicate bulk receipt'; END IF;
 IF action_name IN ('start','ready') THEN
  IF coalesce(actor_id,'') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN RAISE EXCEPTION 'Bulk inventory actor UUID required'; END IF;
  PERFORM 1 FROM public.admin_users WHERE id=actor_id::uuid AND lower(trim(status))='active' AND lower(trim(role)) IN ('inventory_staff','admin') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active bulk inventory staff required'; END IF;
 END IF;
 IF action_name IN ('start','ready','release') AND o->>'cashier_verified_at' IS NULL THEN RAISE EXCEPTION 'Bulk cashier verification required'; END IF;
 IF action_name='release' AND (bc<>1 OR o->>'inventory_prepared_at' IS NULL OR lower(coalesce(o->>'inventory_preparation','')) NOT IN ('ready','ready to ship','prepared')) THEN RAISE EXCEPTION 'Bulk full payment and preparation required'; END IF;
 RETURN true;
END $fn$;
REVOKE ALL ON FUNCTION jcn_order_private.bulk_staff_guard_v1(jsonb,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION jcn_order_private.bulk_staff_guard_v1(jsonb,text,text) TO service_role;

DO $clones$
DECLARE
 ca regprocedure:='public.jcn_cashier_order_action(uuid,uuid,text,integer,text)'::regprocedure;
 iv regprocedure:='public.jcn_inventory_prepare(text,text,integer,jsonb,text)'::regprocedure;
 lc regprocedure:='public.jcn_cashier_order_lifecycle(uuid,uuid,text,integer,text,text,text)'::regprocedure;
 s text; t text; f regprocedure; ca_sql text; iv_sql text; lc_sql text;
BEGIN
 IF md5(pg_get_functiondef(ca))<>'8ddfedca2ed31cc9e942ec4f67a3c6f4' OR md5(pg_get_functiondef(iv))<>'9ec0a13743b6af9b50264d5e7c4bfc0e' OR md5(pg_get_functiondef(lc))<>'0ae4f58b2940fb42b4f9910726b52a88' THEN RAISE EXCEPTION 'STOP: reviewed definitions changed'; END IF;
 IF EXISTS(SELECT 1 FROM pg_proc WHERE pronamespace='jcn_order_private'::regnamespace AND proname IN ('bulk_cashier_action_dryrun','bulk_inventory_prepare_dryrun','bulk_cashier_lifecycle_dryrun')) THEN RAISE EXCEPTION 'STOP existing clone objects'; END IF;
 s:=replace(pg_get_functiondef(ca),E'\r\n',E'\n'); t:=replace(s,'  v_role text;',E'  v_bulk boolean;\n  v_role text;'); IF t=s THEN RAISE EXCEPTION 'Cashier declaration anchor'; END IF; s:=t;
 t:=replace(s,'  -- 05. PREVENT DUPLICATE VERIFICATION',E'  v_bulk := jcn_order_private.bulk_staff_guard_v1(to_jsonb(v_order),p_action,p_actor_id::text);\n  -- 05. PREVENT DUPLICATE VERIFICATION'); IF t=s THEN RAISE EXCEPTION 'Cashier lock anchor'; END IF; s:=t;
 t:=replace(s,'AND v_payment_status <> ''paid'' THEN','AND v_payment_status <> ''paid'' AND NOT v_bulk THEN'); IF t=s THEN RAISE EXCEPTION 'Cashier payment anchor'; END IF; ca_sql:=t;
 s:=replace(pg_get_functiondef(iv),E'\r\n',E'\n'); t:=replace(s,'    item_count integer;',E'    bulk_allowed boolean;\n    item_count integer;'); IF t=s THEN RAISE EXCEPTION 'Inventory declaration anchor'; END IF; s:=t;
 t:=replace(s,'    -- 05. CHECK REVISION',E'    bulk_allowed := jcn_order_private.bulk_staff_guard_v1(to_jsonb(ord),p_action,p_actor);\n    -- 05. CHECK REVISION'); IF t=s THEN RAISE EXCEPTION 'Inventory lock anchor'; END IF; s:=t;
 t:=replace(s,'AND payment_status_value = ''paid''','AND (payment_status_value = ''paid'' OR bulk_allowed)'); IF t=s THEN RAISE EXCEPTION 'Inventory payment anchor'; END IF; iv_sql:=t;
 s:=pg_get_functiondef(lc); t:=replace(s,'  action_state := lower(trim(coalesce(ord.status, '''')));',E'  PERFORM jcn_order_private.bulk_staff_guard_v1(to_jsonb(ord),p_action,p_actor_id::text);\n  action_state := lower(trim(coalesce(ord.status, '''')));'); IF t=s THEN RAISE EXCEPTION 'Lifecycle guard anchor'; END IF; lc_sql:=t;
 EXECUTE replace(ca_sql,'FUNCTION public.jcn_cashier_order_action(','FUNCTION jcn_order_private.bulk_cashier_action_dryrun(');
 EXECUTE replace(iv_sql,'FUNCTION public.jcn_inventory_prepare(','FUNCTION jcn_order_private.bulk_inventory_prepare_dryrun(');
 EXECUTE replace(replace(lc_sql,'FUNCTION public.jcn_cashier_order_lifecycle(','FUNCTION jcn_order_private.bulk_cashier_lifecycle_dryrun('),'public.jcn_cashier_order_action(','jcn_order_private.bulk_cashier_action_dryrun(');
 FOREACH f IN ARRAY ARRAY['jcn_order_private.bulk_cashier_action_dryrun(uuid,uuid,text,integer,text)'::regprocedure,'jcn_order_private.bulk_inventory_prepare_dryrun(text,text,integer,jsonb,text)'::regprocedure,'jcn_order_private.bulk_cashier_lifecycle_dryrun(uuid,uuid,text,integer,text,text,text)'::regprocedure] LOOP
 EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role',f);
 IF has_function_privilege('anon',f::oid,'EXECUTE') OR has_function_privilege('authenticated',f::oid,'EXECUTE') OR has_function_privilege('service_role',f::oid,'EXECUTE') THEN RAISE EXCEPTION 'Unsafe clone ACL'; END IF; END LOOP;
 IF NOT has_function_privilege('service_role','jcn_order_private.bulk_staff_guard_v1(jsonb,text,text)','EXECUTE') OR has_function_privilege('anon','jcn_order_private.bulk_staff_guard_v1(jsonb,text,text)','EXECUTE') OR has_function_privilege('authenticated','jcn_order_private.bulk_staff_guard_v1(jsonb,text,text)','EXECUTE') THEN RAISE EXCEPTION 'Unsafe guard ACL'; END IF;
END $clones$;
ROLLBACK;
