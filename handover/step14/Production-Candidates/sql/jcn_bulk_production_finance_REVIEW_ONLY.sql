-- STEP 14B.5B.8
-- FINANCIAL TRANSACTION CANDIDATE
-- REVIEW ONLY.
-- Requires guarded disposable transaction assembly.
-- Do not execute independently or on main Supabase.

CREATE TABLE jcn_order_private.bulk_refund_receipts (
 order_id uuid NOT NULL, stage text NOT NULL,
 request_id uuid NOT NULL UNIQUE, actor_id uuid NOT NULL REFERENCES public.admin_users(id),
 capture_id text NOT NULL, amount_minor bigint NOT NULL CHECK(amount_minor>0),
 refund_id text UNIQUE CHECK(refund_id ~ '^[A-Za-z0-9_-]{1,64}$'),
 claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(), verified_at timestamptz,
 PRIMARY KEY(order_id,stage), FOREIGN KEY(order_id,stage) REFERENCES jcn_order_private.bulk_payment_captures(order_id,stage),
 CHECK(verified_at IS NULL OR refund_id IS NOT NULL)
);
ALTER TABLE jcn_order_private.bulk_refund_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON jcn_order_private.bulk_refund_receipts FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.jcn_bulk_production_refund_v1(p_order_id uuid,p_actor_id uuid,p_stage text,p_action text,p_request_id uuid DEFAULT NULL,p_refund_id text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE o public.orders%ROWTYPE; p jcn_order_private.bulk_payment_plans%ROWTYPE; c jcn_order_private.bulk_payment_captures%ROWTYPE; r jcn_order_private.bulk_refund_receipts%ROWTYPE; claimed boolean:=false;
BEGIN
 PERFORM jcn_order_private.assert_bulk_production_v1();
 PERFORM 1 FROM public.admin_users WHERE id=p_actor_id AND lower(trim(role))='admin' AND lower(trim(status))='active' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Admin required'; END IF;
 IF p_stage IS NULL OR p_stage NOT IN ('deposit','balance') OR p_action IS NULL OR p_action NOT IN ('claim','read','bind','settle') THEN RAISE EXCEPTION 'Invalid refund action'; END IF;
 SELECT * INTO o FROM public.orders WHERE id=p_order_id FOR UPDATE;
 IF NOT FOUND OR o.cashier_released_at IS NOT NULL OR coalesce(o.status,'') NOT IN ('Pending','Pending Payment','Processing','Preparing') OR o.paypal_refund_id IS NOT NULL OR o.payment_method IS DISTINCT FROM 'PayPal' OR o.paypal_environment IS DISTINCT FROM 'live' THEN RAISE EXCEPTION 'Order not eligible for automated refund'; END IF;
 SELECT * INTO p FROM jcn_order_private.bulk_payment_plans WHERE order_id=o.id AND environment='live';
 IF NOT FOUND OR o.subtotal*100 IS DISTINCT FROM p.subtotal_minor::numeric OR o.delivery_fee*100 IS DISTINCT FROM p.shipping_minor::numeric OR o.total_amount*100 IS DISTINCT FROM p.total_minor::numeric THEN RAISE EXCEPTION 'Refund plan mismatch'; END IF;
 IF NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_reconciliation_cases h WHERE h.order_id=o.id AND h.customer_id=o.user_id AND h.reason='refund-request') THEN RAISE EXCEPTION 'Customer refund request required'; END IF;
 IF EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_attempts a WHERE a.order_id=o.id AND NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_captures x WHERE x.order_id=a.order_id AND x.stage=a.stage)) THEN RAISE EXCEPTION 'Unresolved payment attempt'; END IF;
 SELECT * INTO c FROM jcn_order_private.bulk_payment_captures WHERE order_id=o.id AND stage=p_stage AND environment='live' AND currency='PHP';
 IF NOT FOUND THEN RAISE EXCEPTION 'Verified capture required'; END IF;
 SELECT * INTO r FROM jcn_order_private.bulk_refund_receipts WHERE order_id=o.id AND stage=p_stage FOR UPDATE;
 IF NOT FOUND THEN
  IF p_action<>'claim' OR p_request_id IS NULL THEN RAISE EXCEPTION 'Refund not claimed'; END IF;
  INSERT INTO jcn_order_private.bulk_refund_receipts(order_id,stage,request_id,actor_id,capture_id,amount_minor) VALUES(o.id,p_stage,p_request_id,p_actor_id,c.paypal_capture_id,c.amount_minor) RETURNING * INTO r;
  claimed:=true;
 END IF;
 IF r.capture_id IS DISTINCT FROM c.paypal_capture_id OR r.amount_minor IS DISTINCT FROM c.amount_minor THEN RAISE EXCEPTION 'Refund capture mismatch'; END IF;
 IF p_action IN ('bind','settle') THEN
  IF p_request_id IS DISTINCT FROM r.request_id OR coalesce(p_refund_id,'') !~ '^[A-Za-z0-9_-]{1,64}$' OR (r.refund_id IS NOT NULL AND r.refund_id<>p_refund_id) THEN RAISE EXCEPTION 'Refund reference mismatch'; END IF;
  UPDATE jcn_order_private.bulk_refund_receipts SET refund_id=p_refund_id,verified_at=CASE WHEN p_action='settle' THEN coalesce(verified_at,clock_timestamp()) ELSE verified_at END WHERE order_id=o.id AND stage=p_stage RETURNING * INTO r;
 END IF;
 RETURN jsonb_build_object('order_id',o.id,'stage',p_stage,'request_id',r.request_id,'capture_id',r.capture_id,'amount_minor',r.amount_minor,'refund_id',r.refund_id,'claimed',claimed,'status',CASE WHEN r.verified_at IS NOT NULL THEN 'completed' WHEN r.refund_id IS NOT NULL THEN 'pending' ELSE 'uncertain' END);
END $f$;
CREATE FUNCTION public.jcn_bulk_production_refund_status_v1(p_customer_id uuid,p_order_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE paid bigint; refunded bigint; held boolean; uncertain boolean;
BEGIN
 PERFORM jcn_order_private.assert_bulk_production_v1();
 IF NOT EXISTS(SELECT 1 FROM public.orders o JOIN public.customer_users u ON u.id=o.user_id JOIN jcn_order_private.bulk_payment_plans p ON p.order_id=o.id WHERE o.id=p_order_id AND o.user_id=p_customer_id AND lower(trim(u.status))='active' AND p.environment='live') THEN RAISE EXCEPTION 'Owned bulk order required'; END IF;
 SELECT coalesce(sum(amount_minor),0) INTO paid FROM jcn_order_private.bulk_payment_captures WHERE order_id=p_order_id;
 SELECT coalesce(sum(amount_minor),0) INTO refunded FROM jcn_order_private.bulk_refund_receipts WHERE order_id=p_order_id AND verified_at IS NOT NULL;
 SELECT EXISTS(SELECT 1 FROM jcn_order_private.bulk_reconciliation_cases WHERE order_id=p_order_id) INTO held;
 SELECT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_attempts a WHERE a.order_id=p_order_id AND NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_captures c WHERE c.order_id=a.order_id AND c.stage=a.stage)) INTO uncertain;
 RETURN jsonb_build_object('order_id',p_order_id,'captured_minor',paid,'refunded_minor',refunded,'net_paid_minor',paid-refunded,'hold',held,'status',CASE WHEN held AND paid>0 AND refunded=paid AND NOT uncertain THEN 'refund-confirmed' WHEN held THEN 'review-required' ELSE 'no-hold' END);
END $f$;
REVOKE ALL ON FUNCTION public.jcn_bulk_production_refund_v1(uuid,uuid,text,text,uuid,text),public.jcn_bulk_production_refund_status_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Separate read-only staff projection; no browser role has direct access.
CREATE FUNCTION public.jcn_bulk_production_staff_view_v1(p_actor_id uuid,p_order_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE role_name text; o public.orders%ROWTYPE; p jcn_order_private.bulk_payment_plans%ROWTYPE; paid bigint; refunded bigint; held boolean; receipts jsonb; items jsonb; can_work boolean;
BEGIN
 PERFORM jcn_order_private.assert_bulk_production_v1();
 SELECT lower(trim(role)) INTO role_name FROM public.admin_users WHERE id=p_actor_id AND lower(trim(status))='active';
 IF NOT FOUND OR coalesce(role_name,'') NOT IN ('admin','cashier','inventory_staff') THEN RAISE EXCEPTION 'Staff role not authorized'; END IF;
 SELECT * INTO o FROM public.orders WHERE id=p_order_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Bulk order unavailable'; END IF;
 SELECT * INTO p FROM jcn_order_private.bulk_payment_plans WHERE order_id=o.id AND environment='live';
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT coalesce(sum(amount_minor),0),coalesce(jsonb_agg(jsonb_build_object('stage',stage,'amount_minor',amount_minor,'verified_at',verified_at) ORDER BY stage),'[]'::jsonb) INTO paid,receipts FROM jcn_order_private.bulk_payment_captures WHERE order_id=o.id;
 SELECT coalesce(sum(amount_minor),0) INTO refunded FROM jcn_order_private.bulk_refund_receipts WHERE order_id=o.id AND verified_at IS NOT NULL;
 SELECT EXISTS(SELECT 1 FROM jcn_order_private.bulk_reconciliation_cases WHERE order_id=o.id) INTO held;
 items:=to_jsonb(o)->'inventory_items';
 IF jsonb_typeof(items) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Bulk items invalid'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('title',x.value->>'title','size',x.value->>'size','color',x.value->>'color','quantity',x.value->'quantity') ORDER BY x.n),'[]'::jsonb) INTO items FROM jsonb_array_elements(items) WITH ORDINALITY x(value,n);
 can_work:=NOT held AND paid>=p.initial_due_minor AND o.status IN ('Processing','Preparing','To Ship') AND o.cashier_released_at IS NULL;
 RETURN jsonb_build_object('order_id',o.id,'role',role_name,'captured_minor',paid,'outstanding_minor',p.total_minor-paid,'refunded_minor',refunded,'hold',held,'receipts',receipts,'items',items,
 'cashier_revision',o.cashier_revision,'inventory_revision',o.inventory_revision,
 'can_verify',can_work AND o.cashier_verified_at IS NULL AND role_name IN ('admin','cashier'),
 'can_release',can_work AND paid=p.total_minor AND o.cashier_verified_at IS NOT NULL AND o.inventory_prepared_at IS NOT NULL AND lower(coalesce(o.inventory_preparation,'')) IN ('ready','ready to ship','prepared') AND role_name IN ('admin','cashier'),
 'can_start',can_work AND o.cashier_verified_at IS NOT NULL AND lower(coalesce(o.inventory_preparation,''))='queued' AND role_name IN ('admin','inventory_staff'),
 'can_ready',can_work AND o.cashier_verified_at IS NOT NULL AND lower(coalesce(o.inventory_preparation,''))='preparing' AND role_name IN ('admin','inventory_staff'),
 'can_refund',role_name='admin' AND held AND o.cashier_released_at IS NULL AND o.status IN ('Pending','Pending Payment','Processing','Preparing') AND EXISTS(SELECT 1 FROM jcn_order_private.bulk_reconciliation_cases WHERE order_id=o.id AND reason='refund-request') AND NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_attempts a WHERE a.order_id=o.id AND NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_captures x WHERE x.order_id=a.order_id AND x.stage=a.stage)));
END $f$;
REVOKE ALL ON FUNCTION public.jcn_bulk_production_staff_view_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;


-- Local rehearsal only. No live stock restoration or provider call.
-- Activation remains disabled during schema assembly.
CREATE TABLE jcn_order_private.bulk_refund_dispositions (
 order_id uuid PRIMARY KEY REFERENCES jcn_order_private.bulk_payment_plans(order_id),
 actor_id uuid NOT NULL REFERENCES public.admin_users(id),
 request_id uuid NOT NULL UNIQUE,
 refunded_minor bigint NOT NULL CHECK(refunded_minor>0),
 disposition text NOT NULL CHECK(disposition='quarantine'),
 finalized_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE jcn_order_private.bulk_refund_dispositions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON jcn_order_private.bulk_refund_dispositions FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.jcn_bulk_production_close_refund_v1(p_order_id uuid,p_actor_id uuid,p_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE o public.orders%ROWTYPE; p jcn_order_private.bulk_payment_plans%ROWTYPE; r jcn_order_private.stock_reservations%ROWTYPE; d jcn_order_private.bulk_refund_dispositions%ROWTYPE; paid bigint; refunded bigint;
BEGIN
 PERFORM jcn_order_private.assert_bulk_production_v1();
 PERFORM 1 FROM public.admin_users WHERE id=p_actor_id AND lower(trim(role))='admin' AND lower(trim(status))='active' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Admin required'; END IF;
 IF p_request_id IS NULL THEN RAISE EXCEPTION 'Request required'; END IF;
 SELECT * INTO o FROM public.orders WHERE id=p_order_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Order unavailable'; END IF;
 SELECT * INTO d FROM jcn_order_private.bulk_refund_dispositions WHERE order_id=o.id;
 IF FOUND THEN
  IF o.status IS DISTINCT FROM 'Cancelled' OR o.payment_status IS DISTINCT FROM 'Refunded' OR o.refunded_at IS NULL THEN RAISE EXCEPTION 'Disposition requires reconciliation'; END IF;
  RETURN jsonb_build_object('order_id',o.id,'status','Cancelled','disposition',d.disposition,'refunded_minor',d.refunded_minor,'replayed',true);
 END IF;
 IF o.cashier_released_at IS NOT NULL OR nullif(trim(coalesce(o.tracking_number,'')),'') IS NOT NULL OR coalesce(o.status,'') NOT IN ('Pending','Pending Payment','Processing','Preparing') OR o.payment_method IS DISTINCT FROM 'PayPal' OR o.paypal_environment IS DISTINCT FROM 'live' OR o.refunded_at IS NOT NULL OR o.paypal_refund_id IS NOT NULL OR o.stock_reserved_at IS NULL THEN RAISE EXCEPTION 'Order not eligible for refund closure'; END IF;
 SELECT * INTO p FROM jcn_order_private.bulk_payment_plans WHERE order_id=o.id AND environment='live';
 IF NOT FOUND OR o.total_amount*100 IS DISTINCT FROM p.total_minor::numeric THEN RAISE EXCEPTION 'Plan mismatch'; END IF;
 SELECT * INTO r FROM jcn_order_private.stock_reservations WHERE order_id=o.id FOR UPDATE;
 IF NOT FOUND OR r.customer_id IS DISTINCT FROM o.user_id OR r.ended_at IS NOT NULL OR r.end_action IS NOT NULL THEN RAISE EXCEPTION 'Reservation unavailable'; END IF;
 IF NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_reconciliation_cases h WHERE h.order_id=o.id AND h.customer_id=o.user_id AND h.reason='refund-request') THEN RAISE EXCEPTION 'Refund request required'; END IF;
 IF EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_attempts a WHERE a.order_id=o.id AND NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_captures c WHERE c.order_id=a.order_id AND c.stage=a.stage)) THEN RAISE EXCEPTION 'Unresolved payment attempt'; END IF;
 SELECT coalesce(sum(c.amount_minor),0),coalesce(sum(q.amount_minor) FILTER(WHERE q.verified_at IS NOT NULL AND q.capture_id=c.paypal_capture_id AND q.amount_minor=c.amount_minor AND q.refund_id IS NOT NULL),0) INTO paid,refunded FROM jcn_order_private.bulk_payment_captures c LEFT JOIN jcn_order_private.bulk_refund_receipts q ON q.order_id=c.order_id AND q.stage=c.stage WHERE c.order_id=o.id AND c.environment='live' AND c.currency='PHP';
 IF paid<=0 OR paid>p.total_minor OR refunded<>paid OR EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_captures c WHERE c.order_id=o.id AND (c.environment IS DISTINCT FROM 'live' OR c.currency IS DISTINCT FROM 'PHP')) THEN RAISE EXCEPTION 'Full verified refund required'; END IF;
 INSERT INTO jcn_order_private.bulk_refund_dispositions(order_id,actor_id,request_id,refunded_minor,disposition) VALUES(o.id,p_actor_id,p_request_id,refunded,'quarantine');
 UPDATE public.orders SET status='Cancelled',payment_status='Refunded',refunded_at=clock_timestamp() WHERE id=o.id;
 -- Retain hold and reservation. Physical stock disposition is a separate authorized operation.
 RETURN jsonb_build_object('order_id',o.id,'status','Cancelled','disposition','quarantine','refunded_minor',refunded,'replayed',false);
END $f$;
CREATE FUNCTION public.jcn_bulk_production_financial_report_v1(p_actor_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE result jsonb;
BEGIN
 PERFORM jcn_order_private.assert_bulk_production_v1();
 PERFORM 1 FROM public.admin_users WHERE id=p_actor_id AND lower(trim(role))='admin' AND lower(trim(status))='active';
 IF NOT FOUND THEN RAISE EXCEPTION 'Admin required'; END IF;
 WITH ledger AS (
  SELECT p.order_id,o.order_number,o.status,p.total_minor,
   coalesce(c.paid,0)::bigint AS captured_minor,coalesce(q.refunded,0)::bigint AS refunded_minor,
   EXISTS(SELECT 1 FROM jcn_order_private.bulk_reconciliation_cases h WHERE h.order_id=p.order_id) AS hold,
   d.disposition,d.finalized_at,
   (d.order_id IS NULL AND o.status IN ('Pending','Pending Payment','Processing','Preparing') AND o.cashier_released_at IS NULL AND nullif(trim(coalesce(o.tracking_number,'')),'') IS NULL AND coalesce(c.paid,0)>0 AND coalesce(c.paid,0)=coalesce(q.refunded,0) AND EXISTS(SELECT 1 FROM jcn_order_private.bulk_reconciliation_cases h WHERE h.order_id=p.order_id AND h.reason='refund-request') AND NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_attempts a WHERE a.order_id=p.order_id AND NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_captures x WHERE x.order_id=a.order_id AND x.stage=a.stage))) AS can_close
  FROM jcn_order_private.bulk_payment_plans p JOIN public.orders o ON o.id=p.order_id
  LEFT JOIN LATERAL (SELECT sum(amount_minor) AS paid FROM jcn_order_private.bulk_payment_captures WHERE order_id=p.order_id AND environment='live' AND currency='PHP') c ON true
  LEFT JOIN LATERAL (SELECT sum(amount_minor) AS refunded FROM jcn_order_private.bulk_refund_receipts WHERE order_id=p.order_id AND verified_at IS NOT NULL) q ON true
  LEFT JOIN jcn_order_private.bulk_refund_dispositions d ON d.order_id=p.order_id WHERE p.environment='live'
 ), page AS (SELECT * FROM ledger ORDER BY order_id LIMIT 100)
 SELECT jsonb_build_object('currency','PHP','environment','live','order_count',(SELECT count(*) FROM ledger),'captured_minor',(SELECT coalesce(sum(captured_minor),0) FROM ledger),'refunded_minor',(SELECT coalesce(sum(refunded_minor),0) FROM ledger),'net_paid_minor',(SELECT coalesce(sum(captured_minor-refunded_minor),0) FROM ledger),'rows',(SELECT coalesce(jsonb_agg(to_jsonb(page) ORDER BY order_id),'[]'::jsonb) FROM page)) INTO result;
 RETURN result;
END $f$;
REVOKE ALL ON FUNCTION public.jcn_bulk_production_close_refund_v1(uuid,uuid,uuid),public.jcn_bulk_production_financial_report_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;


