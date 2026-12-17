-- MAIN wxnhqntrydzzwzwrqghk. Run manually with Express stopped.
-- B7.13G prerequisite. Installs integration only; DOES NOT activate payments.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '90s';
LOCK TABLE jcn_order_private.bulk_production_configuration IN ACCESS EXCLUSIVE MODE;
DO $preflight$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM jcn_order_private.bulk_production_configuration WHERE singleton
   AND NOT activation_enabled AND NOT commercial_promotion_enabled AND NOT commercial_full_payment_enabled
   AND authorized_test_order_id IS NULL AND environment='live' AND currency='PHP') THEN
   RAISE EXCEPTION 'Disable commercial activation before installing'; END IF;
 IF pg_has_role('postgres','jcn_bulk_staff_executor_v1','SET')
   OR pg_has_role('postgres','jcn_bulk_checkout_executor_v1','SET')
   OR has_schema_privilege('jcn_bulk_staff_executor_v1','jcn_order_private','CREATE')
   OR has_schema_privilege('jcn_bulk_checkout_executor_v1','jcn_order_private','CREATE') THEN
   RAISE EXCEPTION 'Unexpected dedicated role state'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid='jcn_order_private.bulk_staff_gateway_v1(uuid,uuid,text,integer,text,jsonb)'::regprocedure
   AND proowner='jcn_bulk_staff_executor_v1'::regrole AND prosecdef) THEN RAISE EXCEPTION 'Unexpected staff gateway owner'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid='jcn_order_private.bulk_customer_summary_gateway_v1(uuid,uuid)'::regprocedure
   AND proowner='jcn_bulk_checkout_executor_v1'::regrole AND prosecdef) THEN RAISE EXCEPTION 'Unexpected summary owner'; END IF;
 IF strpos(pg_get_functiondef('jcn_order_private.bulk_b51_staff_action_v1(uuid,uuid,text,integer,text,jsonb)'::regprocedure),
   'Registered courier tracking required before handover')=0 THEN RAISE EXCEPTION 'B7.13G required'; END IF;
END $preflight$;

-- Fix both policies: a permissive policy alone cannot override the restrictive policy.
ALTER POLICY checkout_plan_insert ON jcn_order_private.bulk_payment_plans
 WITH CHECK (environment='live' AND pricing_policy IN ('bulk-one-peso-per-stage-v1','bulk-one-peso-full-v1'));
ALTER POLICY checkout_plan_insert_restrict ON jcn_order_private.bulk_payment_plans
 WITH CHECK (environment='live' AND pricing_policy IN ('bulk-one-peso-per-stage-v1','bulk-one-peso-full-v1'));

CREATE TABLE jcn_order_private.bulk_shipments_v1 (
 order_id uuid PRIMARY KEY REFERENCES public.orders(id),
 tracking_number text NOT NULL CHECK (tracking_number ~ '^[A-Za-z0-9-]{4,100}$'),
 aftership_tracking_id text UNIQUE,
 claimed_by uuid NOT NULL REFERENCES public.admin_users(id),
 claimed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 bound_at timestamptz,
 observed_at timestamptz,
 CHECK ((aftership_tracking_id IS NULL) = (bound_at IS NULL))
);
CREATE UNIQUE INDEX bulk_shipments_tracking_unique ON jcn_order_private.bulk_shipments_v1(lower(tracking_number));
ALTER TABLE jcn_order_private.bulk_shipments_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON jcn_order_private.bulk_shipments_v1 FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON jcn_order_private.bulk_shipments_v1 TO jcn_bulk_staff_executor_v1;
CREATE POLICY logistics_executor ON jcn_order_private.bulk_shipments_v1 TO jcn_bulk_staff_executor_v1 USING (true) WITH CHECK (true);
GRANT UPDATE (tracking_number,courier,aftership_tracking_id,tracking_status,tracking_location,tracking_message,tracking_updated_at)
 ON public.orders TO jcn_bulk_staff_executor_v1;
GRANT SELECT(id,status) ON public.customer_users TO jcn_bulk_staff_executor_v1;
CREATE POLICY bulk_logistics_customer_active_read ON public.customer_users FOR SELECT TO jcn_bulk_staff_executor_v1 USING (true);
GRANT EXECUTE ON FUNCTION jcn_order_private.bulk_exact_reservation_matches_v1(jsonb,jsonb) TO jcn_bulk_staff_executor_v1;

-- Preserve historical duplicates; prevent new collisions, including claims not yet bound.
-- This trigger only validates. It never performs an order write or bypasses the legacy guard.
CREATE FUNCTION jcn_order_private.tracking_assignment_guard_v1() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN
 IF TG_OP='UPDATE' AND NEW.tracking_number IS NOT DISTINCT FROM OLD.tracking_number THEN RETURN NEW; END IF;
 IF nullif(trim(NEW.tracking_number),'') IS NULL THEN RETURN NEW; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('jcn-tracking:'||lower(trim(NEW.tracking_number)),0));
 IF EXISTS (SELECT 1 FROM public.orders o WHERE o.id<>NEW.id AND lower(trim(o.tracking_number))=lower(trim(NEW.tracking_number)))
 OR EXISTS (SELECT 1 FROM jcn_order_private.bulk_shipments_v1 s WHERE s.order_id<>NEW.id AND lower(s.tracking_number)=lower(trim(NEW.tracking_number))) THEN
   RAISE EXCEPTION 'Tracking number already assigned to another order' USING ERRCODE='23505'; END IF;
 RETURN NEW;
END $function$;
REVOKE ALL ON FUNCTION jcn_order_private.tracking_assignment_guard_v1() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER jcn_tracking_assignment_guard_v1 BEFORE INSERT OR UPDATE OF tracking_number ON public.orders
 FOR EACH ROW EXECUTE FUNCTION jcn_order_private.tracking_assignment_guard_v1();

-- Create as the existing restricted executor, then restore its original role restrictions.
GRANT jcn_bulk_staff_executor_v1 TO postgres WITH SET TRUE;
GRANT CREATE ON SCHEMA jcn_order_private TO jcn_bulk_staff_executor_v1;
SET LOCAL ROLE jcn_bulk_staff_executor_v1;
CREATE FUNCTION jcn_order_private.bulk_logistics_gateway_v1(
 p_order_id uuid,p_actor_id uuid,p_actor_kind text,p_action text,p_tracking_number text,p_snapshot jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE
 o public.orders%ROWTYPE; p jcn_order_private.bulk_payment_plans%ROWTYPE;
 r jcn_order_private.stock_reservations%ROWTYPE; s jcn_order_private.bulk_shipments_v1%ROWTYPE;
 b record; created boolean:=false; observed timestamptz; scan_time timestamptz; tag text;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM jcn_order_private.bulk_production_configuration WHERE singleton AND activation_enabled
   AND commercial_promotion_enabled AND commercial_full_payment_enabled AND authorized_test_order_id IS NULL
   AND environment='live' AND currency='PHP') THEN RAISE EXCEPTION 'Bulk logistics disabled' USING ERRCODE='55000'; END IF;
 IF p_order_id IS NULL OR p_actor_id IS NULL OR p_actor_kind IS NULL OR p_actor_kind NOT IN ('staff','customer')
   OR p_action IS NULL OR p_action NOT IN ('read','claim','bind','sync','complete')
   OR p_tracking_number IS NULL OR p_tracking_number !~ '^[A-Za-z0-9-]{4,100}$'
   OR (p_action IN ('read','claim') AND p_snapshot IS NOT NULL)
   OR (p_action IN ('claim','bind') AND p_actor_kind<>'staff')
   OR (p_action='complete' AND p_actor_kind<>'customer') THEN RAISE EXCEPTION 'Invalid logistics request' USING ERRCODE='22023'; END IF;
 IF p_actor_kind='staff' THEN
   PERFORM 1 FROM public.admin_users WHERE id=p_actor_id AND lower(trim(status))='active' AND role IN ('admin','inventory_staff') FOR SHARE;
 ELSE
   -- No row lock needed: customer activation is rechecked on every operation.
   PERFORM 1 FROM public.customer_users WHERE id=p_actor_id AND lower(trim(status))='active';
 END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'Active authorized actor required' USING ERRCODE='42501'; END IF;
 SELECT * INTO o FROM public.orders WHERE id=p_order_id FOR UPDATE;
 IF NOT FOUND OR (p_actor_kind='customer' AND o.user_id IS DISTINCT FROM p_actor_id) THEN
   RAISE EXCEPTION 'Order unavailable' USING ERRCODE='42501'; END IF;
 IF EXISTS (SELECT 1 FROM jcn_order_private.bulk_refund_holds_v1 WHERE order_id=o.id) THEN
   RAISE EXCEPTION 'Refund hold active' USING ERRCODE='55000'; END IF;
 SELECT * INTO p FROM jcn_order_private.bulk_payment_plans WHERE order_id=o.id;
 IF NOT FOUND OR p.environment IS DISTINCT FROM 'live' OR p.custom_quantity NOT BETWEEN 10 AND 30
   OR p.pricing_policy NOT IN ('bulk-one-peso-per-stage-v1','bulk-one-peso-full-v1')
   OR p.initial_due_minor IS DISTINCT FROM 100::bigint
   OR p.balance_due_minor IS DISTINCT FROM CASE WHEN p.pricing_policy='bulk-one-peso-full-v1' THEN 0::bigint ELSE 100::bigint END
   OR o.subtotal*100 IS DISTINCT FROM p.subtotal_minor::numeric OR o.delivery_fee*100 IS DISTINCT FROM p.shipping_minor::numeric
   OR o.total_amount*100 IS DISTINCT FROM p.total_minor::numeric OR o.payment_method IS DISTINCT FROM 'PayPal'
   OR o.payment_status IS DISTINCT FROM 'Paid' OR o.paypal_order_id IS NOT NULL OR o.paypal_capture_id IS NOT NULL
   OR o.paypal_refund_id IS NOT NULL OR o.refunded_at IS NOT NULL THEN RAISE EXCEPTION 'Invalid settled bulk order' USING ERRCODE='55000'; END IF;
 SELECT * INTO r FROM jcn_order_private.stock_reservations WHERE order_id=o.id;
 IF NOT FOUND OR r.ended_at IS NOT NULL OR r.customer_id IS DISTINCT FROM o.user_id
   OR r.request_id IS DISTINCT FROM o.checkout_request_id OR o.stock_reserved_at IS NULL
   OR NOT jcn_order_private.bulk_exact_reservation_matches_v1(o.inventory_items,r.items) THEN
   RAISE EXCEPTION 'Exact active reservation required' USING ERRCODE='55000'; END IF;
 SELECT * INTO b FROM jcn_order_private.bulk_payment_balances WHERE order_id=o.id;
 IF NOT FOUND OR b.payment_status IS DISTINCT FROM 'Paid' OR b.outstanding_minor IS DISTINCT FROM 0::bigint
   OR b.amount_paid_minor IS DISTINCT FROM p.initial_due_minor+p.balance_due_minor
   OR (SELECT count(*) FROM jcn_order_private.bulk_payment_captures WHERE order_id=o.id) <> CASE WHEN p.balance_due_minor=0 THEN 1 ELSE 2 END
   OR NOT EXISTS (SELECT 1 FROM jcn_order_private.bulk_payment_captures c JOIN jcn_order_private.bulk_payment_attempts a USING(order_id,stage)
     WHERE c.order_id=o.id AND c.stage='deposit' AND c.currency='PHP' AND c.amount_minor=100 AND a.claimed_at IS NOT NULL AND c.verified_at>=a.claimed_at)
   OR (p.balance_due_minor=100 AND NOT EXISTS (SELECT 1 FROM jcn_order_private.bulk_payment_captures c JOIN jcn_order_private.bulk_payment_attempts a USING(order_id,stage)
     WHERE c.order_id=o.id AND c.stage='balance' AND c.currency='PHP' AND c.amount_minor=100 AND a.claimed_at IS NOT NULL AND c.verified_at>=a.claimed_at))
   OR (p.balance_due_minor=0 AND EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_attempts WHERE order_id=o.id AND stage='balance')) THEN
   RAISE EXCEPTION 'Verified final settlement required' USING ERRCODE='55000'; END IF;
 IF o.status IS NULL OR o.status NOT IN ('To Ship','To Receive','Completed') OR o.cashier_verified_at IS NULL
   OR o.inventory_preparation IS DISTINCT FROM 'Ready to Ship' OR o.inventory_prepared_at IS NULL THEN
   RAISE EXCEPTION 'Verified preparation required' USING ERRCODE='55000'; END IF;
 SELECT * INTO s FROM jcn_order_private.bulk_shipments_v1 WHERE order_id=o.id FOR UPDATE;
 IF p_action='claim' THEN
   IF o.status<>'To Ship' OR o.cashier_released_at IS NOT NULL THEN RAISE EXCEPTION 'Order already handed over' USING ERRCODE='55000'; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended('jcn-tracking:'||lower(p_tracking_number),0));
   IF EXISTS (SELECT 1 FROM public.orders WHERE id<>o.id AND lower(trim(tracking_number))=lower(p_tracking_number)) THEN
     RAISE EXCEPTION 'Tracking number already assigned' USING ERRCODE='23505'; END IF;
   IF s.order_id IS NULL THEN
     IF o.tracking_number IS NOT NULL OR o.aftership_tracking_id IS NOT NULL THEN RAISE EXCEPTION 'Existing tracking needs reconciliation'; END IF;
     INSERT INTO jcn_order_private.bulk_shipments_v1(order_id,tracking_number,claimed_by)
       VALUES(o.id,p_tracking_number,p_actor_id) RETURNING * INTO s;
     created:=true;
   END IF;
 END IF;
 IF s.order_id IS NULL OR s.tracking_number IS DISTINCT FROM p_tracking_number THEN
   RAISE EXCEPTION 'Tracking claim unavailable or immutable' USING ERRCODE='55000'; END IF;
 IF p_action NOT IN ('claim','bind') AND (s.aftership_tracking_id IS NULL OR o.aftership_tracking_id IS DISTINCT FROM s.aftership_tracking_id
   OR o.tracking_number IS DISTINCT FROM s.tracking_number) THEN RAISE EXCEPTION 'Tracking binding mismatch'; END IF;
 IF p_action IN ('bind','sync','complete') THEN
   IF jsonb_typeof(p_snapshot) IS DISTINCT FROM 'object' OR
     (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_snapshot) k) IS DISTINCT FROM ARRAY['checkpoint_at','id','location','message','observed_at','status']::text[]
     OR coalesce(p_snapshot->>'id','') !~ '^[A-Za-z0-9_-]{1,128}$'
     OR coalesce(p_snapshot->>'status','') NOT IN ('Pending','InfoReceived','InTransit','OutForDelivery','AttemptFail','AvailableForPickup','Exception','Delivered','Expired')
     OR length(coalesce(p_snapshot->>'location',''))>500 OR length(coalesce(p_snapshot->>'message',''))>2000 THEN
     RAISE EXCEPTION 'Invalid provider snapshot' USING ERRCODE='22023'; END IF;
   observed:=(p_snapshot->>'observed_at')::timestamptz;
   scan_time:=(p_snapshot->>'checkpoint_at')::timestamptz;
   IF observed IS NULL OR observed>statement_timestamp()+interval '30 seconds' OR observed<statement_timestamp()-interval '5 minutes' THEN
     RAISE EXCEPTION 'Stale provider observation'; END IF;
   IF s.aftership_tracking_id IS NOT NULL AND s.aftership_tracking_id IS DISTINCT FROM p_snapshot->>'id' THEN RAISE EXCEPTION 'Immutable provider binding'; END IF;
   IF p_action='bind' THEN
     IF o.cashier_released_at IS NOT NULL OR o.status<>'To Ship' THEN RAISE EXCEPTION 'Order already handed over'; END IF;
     IF o.tracking_number IS NOT NULL AND o.tracking_number IS DISTINCT FROM p_tracking_number THEN RAISE EXCEPTION 'Immutable tracking number'; END IF;
     IF o.aftership_tracking_id IS NOT NULL AND o.aftership_tracking_id IS DISTINCT FROM p_snapshot->>'id' THEN RAISE EXCEPTION 'Immutable tracking id'; END IF;
     UPDATE jcn_order_private.bulk_shipments_v1 SET aftership_tracking_id=p_snapshot->>'id',bound_at=coalesce(bound_at,statement_timestamp()) WHERE order_id=o.id;
   END IF;
   IF p_action='complete' AND (p_snapshot->>'status'<>'Delivered' OR o.cashier_released_at IS NULL
      OR (s.observed_at IS NOT NULL AND observed<s.observed_at)) THEN RAISE EXCEPTION 'Verified delivery and cashier handover required'; END IF;
   IF s.observed_at IS NULL OR observed>=s.observed_at THEN
     tag:=p_snapshot->>'status';
     -- Do not regress delivered scans or an already advancing shipment.
     IF o.tracking_status='Delivered' THEN tag:='Delivered'; END IF;
     IF o.tracking_status IN ('InTransit','OutForDelivery','AttemptFail','AvailableForPickup','Exception') AND tag IN ('Pending','InfoReceived') THEN tag:=o.tracking_status; END IF;
     IF scan_time IS NOT NULL AND o.tracking_updated_at IS NOT NULL AND scan_time<o.tracking_updated_at THEN tag:=o.tracking_status; END IF;
     UPDATE public.orders SET tracking_number=p_tracking_number,courier='J&T Express',aftership_tracking_id=p_snapshot->>'id',
       tracking_status=tag,
       tracking_location=CASE WHEN scan_time IS NULL OR tracking_updated_at IS NULL OR scan_time>=tracking_updated_at THEN p_snapshot->>'location' ELSE tracking_location END,
       tracking_message=CASE WHEN scan_time IS NULL OR tracking_updated_at IS NULL OR scan_time>=tracking_updated_at THEN p_snapshot->>'message' ELSE tracking_message END,
       tracking_updated_at=coalesce(greatest(tracking_updated_at,scan_time),tracking_updated_at),
       status=CASE WHEN status='Completed' OR p_action='complete' THEN 'Completed'
         WHEN cashier_released_at IS NOT NULL AND (status='To Receive' OR tag IN ('InTransit','OutForDelivery','AttemptFail','AvailableForPickup','Exception','Delivered')) THEN 'To Receive'
         ELSE 'To Ship' END WHERE id=o.id RETURNING * INTO o;
     UPDATE jcn_order_private.bulk_shipments_v1 SET observed_at=observed WHERE order_id=o.id;
   END IF;
 END IF;
 RETURN jsonb_build_object('order_id',o.id,'tracking_number',p_tracking_number,'aftership_tracking_id',coalesce(o.aftership_tracking_id,s.aftership_tracking_id),
   'create_allowed',created,'order',to_jsonb(o));
END $function$;
REVOKE ALL ON FUNCTION jcn_order_private.bulk_logistics_gateway_v1(uuid,uuid,text,text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION jcn_order_private.bulk_logistics_gateway_v1(uuid,uuid,text,text,text,jsonb) TO jcn_bulk_staff_caller_v1;
RESET ROLE;
REVOKE CREATE ON SCHEMA jcn_order_private FROM jcn_bulk_staff_executor_v1;
GRANT jcn_bulk_staff_executor_v1 TO postgres WITH SET FALSE;

-- Extend the existing handover check; keep its owner, revision, ledger and refund checks.
DO $handover$
DECLARE d text; anchor text:='UPDATE public.orders SET cashier_released_at=statement_timestamp()';
BEGIN
 d:=replace(pg_get_functiondef('jcn_order_private.bulk_b51_staff_action_v1(uuid,uuid,text,integer,text,jsonb)'::regprocedure),chr(13),'');
 IF (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Unexpected handover source'; END IF;
 EXECUTE replace(d,anchor,$a$IF NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_shipments_v1 s WHERE s.order_id=o.id AND s.tracking_number=o.tracking_number AND s.aftership_tracking_id=o.aftership_tracking_id AND s.bound_at IS NOT NULL) THEN RAISE EXCEPTION 'Verified bulk logistics binding required before handover' USING ERRCODE='55000'; END IF;
     UPDATE public.orders SET cashier_released_at=statement_timestamp()$a$);
END $handover$;

-- Customer commercial summaries remain available after handover and completion.
GRANT jcn_bulk_checkout_executor_v1 TO postgres WITH SET TRUE;
GRANT CREATE ON SCHEMA jcn_order_private TO jcn_bulk_checkout_executor_v1;
SET LOCAL ROLE jcn_bulk_checkout_executor_v1;
CREATE FUNCTION jcn_order_private.bulk_commercial_readiness_gateway_v1() RETURNS jsonb
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $function$
 SELECT jsonb_build_object('contract_version',contract_version,'environment',environment,'currency',currency,
   'activation_enabled',activation_enabled,'prepayment_enabled',prepayment_enabled,
   'commercial_promotion_enabled',commercial_promotion_enabled,'commercial_full_payment_enabled',commercial_full_payment_enabled,
   'single_order_restriction',authorized_test_order_id IS NOT NULL,'integration_version','B7.14')
 FROM jcn_order_private.bulk_production_configuration WHERE singleton;
$function$;
REVOKE ALL ON FUNCTION jcn_order_private.bulk_commercial_readiness_gateway_v1() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION jcn_order_private.bulk_commercial_readiness_gateway_v1() TO jcn_bulk_checkout_caller_v1;
DO $summary$
DECLARE d text; old_text text:=$a$AND o.status IN ('Pending Payment','Pending','Preparing','Processing','To Ship') AND o.payment_status IN ('Pending','Unpaid','Partially Paid','Paid') AND o.cashier_released_at IS NULL$a$;
BEGIN
 d:=replace(pg_get_functiondef('jcn_order_private.bulk_customer_summary_gateway_v1(uuid,uuid)'::regprocedure),chr(13),'');
 IF (length(d)-length(replace(d,old_text,'')))/length(old_text)<>1 THEN RAISE EXCEPTION 'Unexpected B7.13F summary source'; END IF;
 EXECUTE replace(d,old_text,$b$AND o.status IN ('Pending Payment','Pending','Preparing','Processing','To Ship','To Receive','Completed') AND o.payment_status IN ('Pending','Unpaid','Partially Paid','Paid')$b$);
END $summary$;
RESET ROLE;
REVOKE CREATE ON SCHEMA jcn_order_private FROM jcn_bulk_checkout_executor_v1;
GRANT jcn_bulk_checkout_executor_v1 TO postgres WITH SET FALSE;

DO $verify$
BEGIN
 IF pg_has_role('postgres','jcn_bulk_staff_executor_v1','SET') OR pg_has_role('postgres','jcn_bulk_checkout_executor_v1','SET')
   OR has_schema_privilege('jcn_bulk_staff_executor_v1','jcn_order_private','CREATE') OR has_schema_privilege('jcn_bulk_checkout_executor_v1','jcn_order_private','CREATE') THEN RAISE EXCEPTION 'Role restoration failed'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid='jcn_order_private.bulk_logistics_gateway_v1(uuid,uuid,text,text,text,jsonb)'::regprocedure AND proowner='jcn_bulk_staff_executor_v1'::regrole AND prosecdef)
   OR NOT has_function_privilege('jcn_bulk_staff_caller_v1','jcn_order_private.bulk_logistics_gateway_v1(uuid,uuid,text,text,text,jsonb)','EXECUTE')
   OR has_function_privilege('service_role','jcn_order_private.bulk_logistics_gateway_v1(uuid,uuid,text,text,text,jsonb)','EXECUTE')
   OR has_function_privilege('anon','jcn_order_private.bulk_logistics_gateway_v1(uuid,uuid,text,text,text,jsonb)','EXECUTE')
   OR has_function_privilege('authenticated','jcn_order_private.bulk_logistics_gateway_v1(uuid,uuid,text,text,text,jsonb)','EXECUTE')
   OR has_function_privilege('jcn_bulk_checkout_caller_v1','jcn_order_private.bulk_logistics_gateway_v1(uuid,uuid,text,text,text,jsonb)','EXECUTE') THEN RAISE EXCEPTION 'Logistics privilege regression'; END IF;
 IF has_any_column_privilege('jcn_bulk_staff_caller_v1','public.orders','UPDATE')
   OR has_any_column_privilege('jcn_bulk_staff_login_v1','public.orders','UPDATE')
   OR pg_has_role('jcn_bulk_staff_login_v1','jcn_bulk_staff_executor_v1','MEMBER') THEN RAISE EXCEPTION 'Raw staff access is forbidden'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.orders'::regclass AND tgname='jcn_bulk_legacy_order_guard_v1' AND tgenabled='O')
   OR NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_production_configuration WHERE singleton AND NOT activation_enabled AND NOT commercial_promotion_enabled AND NOT commercial_full_payment_enabled AND authorized_test_order_id IS NULL) THEN RAISE EXCEPTION 'Security/activation regression'; END IF;
END $verify$;
COMMIT;
SELECT 'B7.13H/B7.14 integration installed; activation remains OFF' result;
