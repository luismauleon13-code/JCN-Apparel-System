-- JCN Step 11H.3: cancellation / expiry and legacy payment exclusion.
-- REVIEW DRAFT ONLY. Not a standalone migration. Do not deploy.
-- Requires 11B and 11D bulk ledger tables. These are temporary private clones,
-- not replacements for production functions. Keep the final ROLLBACK.
-- Refund processing is deliberately NOT implemented. Captured/uncertain orders
-- require reconciliation; no automatic refund or stock restoration is authorized.
-- Before activation: test complete stock restoration against variant inventory,
-- check all direct HTTP/database mutation paths, runtime ACLs and concurrent locks.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL check_function_bodies=on;
DO $prereq$
BEGIN
 IF to_regclass('jcn_order_private.bulk_payment_plans') IS NULL OR to_regclass('jcn_order_private.bulk_payment_attempts') IS NULL OR to_regclass('jcn_order_private.bulk_payment_captures') IS NULL THEN RAISE EXCEPTION 'Bulk ledger prerequisites missing'; END IF;
 IF EXISTS(SELECT 1 FROM pg_proc WHERE pronamespace='jcn_order_private'::regnamespace AND proname IN ('bulk_end_decision_v1','bulk_end_lookup_v1','bulk_end_unfulfilled_dryrun','bulk_due_expirations_dryrun','bulk_legacy_attempt_dryrun','bulk_legacy_settle_dryrun')) THEN RAISE EXCEPTION 'Existing guard objects detected'; END IF;
END $prereq$;

CREATE FUNCTION jcn_order_private.bulk_end_decision_v1(
 o jsonb,r jsonb,p jsonb,has_attempt boolean,has_capture boolean,action_name text,at_time timestamptz
) RETURNS text LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path TO ''
AS $fn$
DECLARE i jsonb; q numeric:=0; custom_qty numeric:=0; recognized boolean:=false;
BEGIN
 IF jsonb_typeof(o->'inventory_items')='array' THEN
  FOR i IN SELECT value FROM jsonb_array_elements(o->'inventory_items') LOOP
   IF i->>'source'='studio-v2' OR i->>'is_customized'='true' OR coalesce(i->>'approved_design_id','')<>'' OR coalesce(i->>'custom_design_request_id','')<>'' THEN
    recognized:=true;
    IF coalesce(i->>'quantity','') !~ '^[1-9][0-9]{0,5}$' THEN RETURN 'hold'; END IF;
    custom_qty:=custom_qty+(i->>'quantity')::numeric;
   END IF;
  END LOOP;
 END IF;
 IF p IS NULL AND custom_qty<10 AND has_attempt IS FALSE AND has_capture IS FALSE THEN RETURN 'regular'; END IF;
 IF p IS NULL OR NOT recognized OR custom_qty NOT BETWEEN 10 AND 30 OR p->>'environment' IS DISTINCT FROM 'sandbox' OR p->>'order_id' IS DISTINCT FROM o->>'id'
 OR (p->>'custom_quantity')::numeric IS DISTINCT FROM custom_qty
 OR o->>'payment_method' IS DISTINCT FROM 'PayPal'
 OR (o->>'subtotal')::numeric*100 IS DISTINCT FROM (p->>'subtotal_minor')::numeric
 OR (o->>'delivery_fee')::numeric*100 IS DISTINCT FROM (p->>'shipping_minor')::numeric
 OR (o->>'total_amount')::numeric*100 IS DISTINCT FROM (p->>'total_minor')::numeric
 OR o->>'checkout_request_id' IS NULL OR o->>'stock_reserved_at' IS NULL
 OR r IS NULL OR r->>'order_id' IS DISTINCT FROM o->>'id' OR r->>'customer_id' IS DISTINCT FROM o->>'user_id' OR r->>'request_id' IS DISTINCT FROM o->>'checkout_request_id'
 THEN RETURN 'hold'; END IF;
 FOR i IN SELECT value FROM jsonb_array_elements(o->'inventory_items') LOOP
  IF i->>'source' IS DISTINCT FROM 'studio-v2' OR i->'is_customized' IS DISTINCT FROM 'true'::jsonb
  OR i->>'approved_design_id' IS DISTINCT FROM o->>'checkout_request_id'
  OR i->>'custom_design_request_id' IS DISTINCT FROM o->>'checkout_request_id'
  OR coalesce(i->>'quantity','') !~ '^[1-9][0-9]?$' THEN RETURN 'hold'; END IF;
  q:=q+(i->>'quantity')::numeric;
 END LOOP;
 IF q IS DISTINCT FROM custom_qty THEN RETURN 'hold'; END IF;
 IF action_name IS NULL OR action_name NOT IN ('cancel','payment-expired') THEN RETURN 'hold'; END IF;
 IF has_attempt IS DISTINCT FROM false OR has_capture IS DISTINCT FROM false
 OR o->>'paypal_order_id' IS NOT NULL OR o->>'paypal_capture_id' IS NOT NULL OR o->>'paypal_refund_id' IS NOT NULL
 OR o->>'paypal_started_at' IS NOT NULL OR o->>'paypal_capture_started_at' IS NOT NULL OR o->>'paypal_verified_at' IS NOT NULL
 OR o->>'paypal_environment' IS NOT NULL OR o->>'paypal_amount_minor' IS NOT NULL
 OR o->>'cashier_verified_at' IS NOT NULL OR o->>'cashier_released_at' IS NOT NULL OR o->>'inventory_prepared_at' IS NOT NULL
 OR o->>'tracking_number' IS NOT NULL OR o->>'aftership_tracking_id' IS NOT NULL
 OR o->>'inventory_preparation' IS DISTINCT FROM 'Queued'
 THEN RETURN 'hold'; END IF;
 IF r->>'ended_at' IS NOT NULL THEN
  IF r->>'end_action'=action_name AND o->>'status'='Cancelled' AND (CASE WHEN action_name='payment-expired' THEN o->>'payment_status'='Expired' ELSE o->>'payment_status' IN ('Unpaid','Pending') END) THEN RETURN 'replay'; END IF;
  RETURN 'hold';
 END IF;
 IF o->>'status' IS NULL OR o->>'status' NOT IN ('Pending','Pending Payment') OR o->>'payment_status' IS NULL OR o->>'payment_status' NOT IN ('Unpaid','Pending')
 OR r->>'payment_expires_at' IS NULL OR at_time IS NULL THEN RETURN 'hold'; END IF;
 IF action_name='payment-expired' AND (r->>'payment_expires_at')::timestamptz>at_time THEN RETURN 'hold'; END IF;
 RETURN 'allow';
END $fn$;

CREATE FUNCTION jcn_order_private.bulk_end_lookup_v1(o jsonb,action_name text,at_time timestamptz)
RETURNS text LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path TO ''
AS $fn$
 SELECT jcn_order_private.bulk_end_decision_v1(o,
 (SELECT to_jsonb(r) FROM jcn_order_private.stock_reservations r WHERE r.order_id=(o->>'id')::uuid),
 (SELECT to_jsonb(p) FROM jcn_order_private.bulk_payment_plans p WHERE p.order_id=(o->>'id')::uuid),
 EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_attempts a WHERE a.order_id=(o->>'id')::uuid),
 EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_captures c WHERE c.order_id=(o->>'id')::uuid),
 action_name,at_time)
$fn$;
REVOKE ALL ON FUNCTION jcn_order_private.bulk_end_decision_v1(jsonb,jsonb,jsonb,boolean,boolean,text,timestamptz),jcn_order_private.bulk_end_lookup_v1(jsonb,text,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION jcn_order_private.bulk_end_decision_v1(jsonb,jsonb,jsonb,boolean,boolean,text,timestamptz),jcn_order_private.bulk_end_lookup_v1(jsonb,text,timestamptz) TO service_role;

DO $clone$
DECLARE f regprocedure; s text; t text; i int:=0; names text[]:=ARRAY['bulk_end_unfulfilled_dryrun','bulk_due_expirations_dryrun','bulk_legacy_attempt_dryrun','bulk_legacy_settle_dryrun'];
 sigs text[]:=ARRAY['public.jcn_end_unfulfilled_order(uuid,uuid,text)','public.jcn_due_order_expirations()','public.jcn_paypal_attempt(uuid,uuid,text,text,text)','public.jcn_paypal_settle_capture(uuid,uuid,boolean,text,text,text,bigint,text)'];
 hashes text[]:=ARRAY['c6574938f678c0914f3f5a27ea68cb4a','43f7ba01a5b285b40f890888d49dfe4c','6b81e0bb2e77afed3d135ad66ea85f79','904019e884430693bf7b533873280187'];
BEGIN
 FOR i IN 1..4 LOOP
  f:=to_regprocedure(sigs[i]); IF f IS NULL OR md5(pg_get_functiondef(f)) IS DISTINCT FROM hashes[i] THEN RAISE EXCEPTION 'Reviewed function changed: %',sigs[i]; END IF;
  s:=pg_get_functiondef(f);
  IF i=1 THEN
   t:=replace(s,'  if reservation.end_action = p_action',E'  if jcn_order_private.bulk_end_lookup_v1(to_jsonb(ord),p_action,statement_timestamp()) not in (''regular'',''allow'',''replay'') then raise exception ''Bulk order requires payment reconciliation.''; end if;\n  if reservation.end_action = p_action');
  ELSIF i=2 THEN
   t:=replace(s,'  order by r.payment_expires_at',E'    and jcn_order_private.bulk_end_lookup_v1(to_jsonb(o),''payment-expired'',statement_timestamp()) in (''regular'',''allow'')\n  order by r.payment_expires_at');
  ELSE
   t:=replace(s,E'  if not found then raise exception ''Order not found.'' using errcode = ''P0002''; end if;',E'  if not found then raise exception ''Order not found.'' using errcode = ''P0002''; end if;\n  if jcn_order_private.bulk_end_lookup_v1(to_jsonb(ord),''legacy-payment'',statement_timestamp()) <> ''regular'' then raise exception ''Use dedicated bulk payment workflow.''; end if;');
  END IF;
  IF t=s THEN RAISE EXCEPTION 'Missing clone anchor %',sigs[i]; END IF;
  t:=replace(t,'FUNCTION public.'||split_part(split_part(sigs[i],'.',2),'(',1)||'(','FUNCTION jcn_order_private.'||names[i]||'(');
  EXECUTE t;
  EXECUTE 'REVOKE ALL ON FUNCTION jcn_order_private.'||names[i]||'('||split_part(sigs[i],'(',2)||' FROM PUBLIC,anon,authenticated,service_role';
 END LOOP;
END $clone$;
ROLLBACK;
