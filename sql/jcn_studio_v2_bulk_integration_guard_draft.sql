-- JCN 11G.1. Draft only; never deploy or execute standalone.
-- Requires 11B and 11D tables in the same rollback transaction.
-- The legacy helper must be called under the order lock by ALL old mutation paths.
-- Runtime role privileges and concurrent transactions still require integration tests.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL check_function_bodies = on;
ALTER TABLE jcn_order_private.bulk_payment_attempts ADD COLUMN create_claimed_at timestamptz;
GRANT UPDATE(create_claimed_at) ON jcn_order_private.bulk_payment_attempts TO service_role;

CREATE FUNCTION jcn_order_private.bulk_legacy_block_v1(p_order_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO ''
AS $fn$ SELECT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_plans WHERE order_id=p_order_id) $fn$;

CREATE FUNCTION public.jcn_studio_v2_bulk_read_v1(p_customer_id uuid,p_order_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO ''
AS $fn$
 SELECT jsonb_build_object(
 'order_id',o.id,'customer_id',o.user_id,'reservation_active',true,
 'custom_quantity',p.custom_quantity,'environment',p.environment,
 'subtotal_minor',p.subtotal_minor,'shipping_minor',p.shipping_minor,
 'total_minor',p.total_minor,'initial_due_minor',p.initial_due_minor,'balance_due_minor',p.balance_due_minor,
 'amount_paid_minor',coalesce(c.paid,0),'outstanding_minor',p.total_minor-coalesce(c.paid,0),
 'payment_status',o.payment_status,'attempts',coalesce(a.attempts,'{}'::jsonb))
 FROM public.orders o
 JOIN public.customer_users u ON u.id=o.user_id AND lower(trim(u.status))='active'
 JOIN jcn_order_private.bulk_payment_plans p ON p.order_id=o.id
 JOIN jcn_order_private.stock_reservations r ON r.order_id=o.id AND r.customer_id=o.user_id
   AND r.request_id=o.checkout_request_id AND r.ended_at IS NULL
 LEFT JOIN LATERAL (
  SELECT sum(x.amount_minor)::bigint AS paid,count(*) AS n
  FROM jcn_order_private.bulk_payment_captures x
  WHERE x.order_id=o.id
 ) c ON true
 LEFT JOIN LATERAL (
  SELECT jsonb_object_agg(x.stage,jsonb_build_object('request_id',x.request_id,'paypal_order_id',x.paypal_order_id,'claimed_at',x.claimed_at,'create_claimed_at',x.create_claimed_at)) AS attempts
  FROM jcn_order_private.bulk_payment_attempts x WHERE x.order_id=o.id
 ) a ON true
 WHERE o.id=p_order_id AND o.user_id=p_customer_id
 AND p.environment='sandbox' AND p.custom_quantity BETWEEN 10 AND 30
 AND o.payment_method='PayPal' AND o.stock_reserved_at IS NOT NULL
 AND o.subtotal*100=p.subtotal_minor AND o.delivery_fee*100=p.shipping_minor AND o.total_amount*100=p.total_minor
 AND o.paypal_order_id IS NULL AND o.paypal_capture_id IS NULL AND o.paypal_refund_id IS NULL
 AND o.status IN ('Pending Payment','Pending','Processing','Preparing','To Ship')
 AND o.payment_status=CASE WHEN c.n=0 THEN 'Unpaid' WHEN c.n=1 AND c.paid=p.initial_due_minor THEN 'Partially Paid' WHEN c.n=2 AND c.paid=p.total_minor THEN 'Paid' END
 AND (c.n=0 OR o.paypal_environment='sandbox')
 AND NOT EXISTS (
 SELECT 1 FROM jcn_order_private.bulk_payment_captures x
 LEFT JOIN jcn_order_private.bulk_payment_attempts y ON y.order_id=x.order_id AND y.stage=x.stage
 WHERE x.order_id=o.id AND (y.request_id IS DISTINCT FROM x.request_id OR y.paypal_order_id IS DISTINCT FROM x.paypal_order_id OR y.claimed_at IS NULL OR x.verified_at<y.claimed_at OR x.currency IS DISTINCT FROM 'PHP' OR x.environment IS DISTINCT FROM p.environment OR x.amount_minor IS DISTINCT FROM y.expected_minor OR x.amount_minor IS DISTINCT FROM CASE WHEN x.stage='deposit' THEN p.initial_due_minor ELSE p.balance_due_minor END)
 )
$fn$;

CREATE FUNCTION public.jcn_studio_v2_bulk_claim_create_v1(p_customer_id uuid,p_order_id uuid,p_stage text,p_request_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path TO ''
AS $fn$
DECLARE a jcn_order_private.bulk_payment_attempts%ROWTYPE; s jsonb;
BEGIN
 IF p_stage IS NULL OR p_stage NOT IN ('deposit','balance') OR p_request_id IS NULL THEN RAISE EXCEPTION 'Invalid create claim'; END IF;
 PERFORM 1 FROM public.customer_users WHERE id=p_customer_id AND lower(trim(status))='active' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Customer unavailable'; END IF;
 PERFORM 1 FROM public.orders WHERE id=p_order_id AND user_id=p_customer_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Order unavailable'; END IF;
 PERFORM 1 FROM jcn_order_private.stock_reservations WHERE order_id=p_order_id AND customer_id=p_customer_id AND ended_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Reservation unavailable'; END IF;
 s:=public.jcn_studio_v2_bulk_read_v1(p_customer_id,p_order_id);
 IF s IS NULL OR (p_stage='deposit' AND s->>'payment_status'<>'Unpaid') OR (p_stage='balance' AND s->>'payment_status'<>'Partially Paid') THEN RAISE EXCEPTION 'Stage unavailable'; END IF;
 SELECT * INTO a FROM jcn_order_private.bulk_payment_attempts WHERE order_id=p_order_id AND stage=p_stage FOR UPDATE;
 IF NOT FOUND OR a.request_id IS DISTINCT FROM p_request_id OR a.expected_minor IS DISTINCT FROM (s->>CASE WHEN p_stage='deposit' THEN 'initial_due_minor' ELSE 'balance_due_minor' END)::bigint THEN RAISE EXCEPTION 'Attempt mismatch'; END IF;
 IF a.create_claimed_at IS NOT NULL OR a.paypal_order_id IS NOT NULL THEN RETURN false; END IF;
 UPDATE jcn_order_private.bulk_payment_attempts SET create_claimed_at=clock_timestamp() WHERE order_id=p_order_id AND stage=p_stage;
 RETURN true;
END
$fn$;
REVOKE ALL ON FUNCTION jcn_order_private.bulk_legacy_block_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.jcn_studio_v2_bulk_read_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.jcn_studio_v2_bulk_claim_create_v1(uuid,uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION jcn_order_private.bulk_legacy_block_v1(uuid),public.jcn_studio_v2_bulk_read_v1(uuid,uuid),public.jcn_studio_v2_bulk_claim_create_v1(uuid,uuid,text,uuid) TO service_role;
ROLLBACK;
