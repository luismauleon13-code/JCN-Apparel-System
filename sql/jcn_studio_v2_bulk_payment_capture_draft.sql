-- JCN Studio V2 / Step 11D: sandbox bulk payment stage RPC.
-- DEVELOPMENT DRAFT ONLY. Do not deploy or remove the rollback.
-- Requires the Step 11B plan and capture tables in the same test transaction.
-- This is a schema/RPC draft, NOT a standalone test or deployment migration.
-- Before activation: integrate legacy checkout/cancel/expiry guards, trusted
-- provider verification, staff eligibility, refund and reconciliation policy.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL check_function_bodies = on;

DO $prerequisite$
BEGIN
 IF to_regclass('jcn_order_private.bulk_payment_plans') IS NULL
 OR to_regclass('jcn_order_private.bulk_payment_captures') IS NULL THEN
   RAISE EXCEPTION 'Step 11B ledger dependency missing; do not execute this draft standalone';
 END IF;
END
$prerequisite$;

CREATE TABLE jcn_order_private.bulk_payment_attempts (
 order_id uuid NOT NULL REFERENCES jcn_order_private.bulk_payment_plans(order_id) ON DELETE RESTRICT,
 stage text NOT NULL CHECK(stage IN ('deposit','balance')),
 request_id uuid NOT NULL UNIQUE,
 paypal_order_id text UNIQUE CHECK(paypal_order_id ~ '^[A-Za-z0-9_-]{1,64}$'),
 expected_minor bigint NOT NULL CHECK(expected_minor>0),
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 claimed_at timestamptz,
 PRIMARY KEY(order_id,stage),
 CHECK(claimed_at IS NULL OR paypal_order_id IS NOT NULL)
);
ALTER TABLE jcn_order_private.bulk_payment_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON jcn_order_private.bulk_payment_attempts FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON jcn_order_private.bulk_payment_attempts TO service_role;
GRANT UPDATE(paypal_order_id,claimed_at) ON jcn_order_private.bulk_payment_attempts TO service_role;

CREATE FUNCTION public.jcn_studio_v2_bulk_payment_v1(
 p_order_id uuid,p_customer_id uuid,p_stage text,p_action text,
 p_request_id uuid,p_paypal_id text DEFAULT NULL,
 p_capture_id text DEFAULT NULL,p_amount_minor bigint DEFAULT NULL,
 p_currency text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO ''
AS $fn$
DECLARE
 o public.orders%ROWTYPE;
 r jcn_order_private.stock_reservations%ROWTYPE;
 p jcn_order_private.bulk_payment_plans%ROWTYPE;
 a jcn_order_private.bulk_payment_attempts%ROWTYPE;
 c jcn_order_private.bulk_payment_captures%ROWTYPE;
 due bigint;
 paid bigint;
 claimed boolean:=false;
BEGIN
 IF p_stage IS NULL OR p_stage NOT IN ('deposit','balance')
   OR p_action IS NULL OR p_action NOT IN ('prepare','bind','claim','settle')
   OR p_request_id IS NULL
   OR (p_action<>'prepare' AND coalesce(p_paypal_id,'') !~ '^[A-Za-z0-9_-]{1,64}$')
   OR (p_action='settle' AND (coalesce(p_capture_id,'') !~ '^[A-Za-z0-9_-]{1,64}$' OR p_currency IS DISTINCT FROM 'PHP' OR p_amount_minor IS NULL))
 THEN RAISE EXCEPTION 'Invalid bulk payment request'; END IF;
 PERFORM 1 FROM public.customer_users WHERE id=p_customer_id AND lower(trim(status))='active' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unauthorized customer'; END IF;
 SELECT * INTO o FROM public.orders WHERE id=p_order_id AND user_id=p_customer_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Order not found'; END IF;
 SELECT * INTO r FROM jcn_order_private.stock_reservations WHERE order_id=o.id FOR UPDATE;
 IF NOT FOUND OR r.ended_at IS NOT NULL OR r.customer_id IS DISTINCT FROM p_customer_id OR r.request_id IS DISTINCT FROM o.checkout_request_id THEN RAISE EXCEPTION 'Reservation unavailable'; END IF;
 SELECT * INTO p FROM jcn_order_private.bulk_payment_plans WHERE order_id=o.id;
 IF NOT FOUND OR p.environment IS DISTINCT FROM 'sandbox' OR p.custom_quantity NOT BETWEEN 10 AND 30
   OR o.payment_method IS DISTINCT FROM 'PayPal' OR o.stock_reserved_at IS NULL
   OR o.subtotal*100 IS DISTINCT FROM p.subtotal_minor::numeric
   OR o.delivery_fee*100 IS DISTINCT FROM p.shipping_minor::numeric
   OR o.total_amount*100 IS DISTINCT FROM p.total_minor::numeric
   OR o.paypal_order_id IS NOT NULL OR o.paypal_capture_id IS NOT NULL OR o.paypal_refund_id IS NOT NULL
   OR (o.paypal_environment IS NOT NULL AND o.paypal_environment IS DISTINCT FROM 'sandbox')
   OR lower(coalesce(o.status,'')) IN ('cancelled','canceled','completed') OR o.cashier_released_at IS NOT NULL
 THEN RAISE EXCEPTION 'Bulk order requires reconciliation'; END IF;
 due:=CASE WHEN p_stage='deposit' THEN p.initial_due_minor ELSE p.balance_due_minor END;
 SELECT * INTO a FROM jcn_order_private.bulk_payment_attempts WHERE order_id=o.id AND stage=p_stage FOR UPDATE;
 SELECT * INTO c FROM jcn_order_private.bulk_payment_captures WHERE order_id=o.id AND stage=p_stage;
 IF c.order_id IS NOT NULL THEN
   IF p_action<>'settle' OR c.request_id IS DISTINCT FROM p_request_id OR c.paypal_order_id IS DISTINCT FROM p_paypal_id OR c.paypal_capture_id IS DISTINCT FROM p_capture_id OR c.amount_minor IS DISTINCT FROM p_amount_minor THEN RAISE EXCEPTION 'Stage already settled'; END IF;
 ELSE
   IF p_stage='deposit' THEN
     IF o.status NOT IN ('Pending','Pending Payment') OR o.status IS NULL OR o.payment_status NOT IN ('Unpaid','Pending') OR o.payment_status IS NULL THEN RAISE EXCEPTION 'Deposit unavailable'; END IF;
     IF p_action='prepare' AND a.order_id IS NULL AND (r.payment_expires_at IS NULL OR r.payment_expires_at<=clock_timestamp()) THEN RAISE EXCEPTION 'Payment deadline passed'; END IF;
   ELSE
     IF o.payment_status IS DISTINCT FROM 'Partially Paid' OR NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_captures WHERE order_id=o.id AND stage='deposit') THEN RAISE EXCEPTION 'Deposit required'; END IF;
   END IF;
   IF p_action='prepare' THEN
     IF a.order_id IS NULL THEN
       INSERT INTO jcn_order_private.bulk_payment_attempts(order_id,stage,request_id,expected_minor) VALUES(o.id,p_stage,p_request_id,due) RETURNING * INTO a;
       UPDATE jcn_order_private.stock_reservations SET payment_expires_at=NULL WHERE order_id=o.id;
       UPDATE public.orders SET paypal_environment='sandbox',paypal_started_at=coalesce(paypal_started_at,statement_timestamp()) WHERE id=o.id;
     ELSIF a.request_id IS DISTINCT FROM p_request_id OR a.expected_minor IS DISTINCT FROM due THEN RAISE EXCEPTION 'Existing attempt mismatch'; END IF;
   ELSE
     IF a.order_id IS NULL OR a.request_id IS DISTINCT FROM p_request_id OR a.expected_minor IS DISTINCT FROM due THEN RAISE EXCEPTION 'Existing attempt mismatch'; END IF;
     IF p_action='bind' THEN
       IF a.paypal_order_id IS NOT NULL AND a.paypal_order_id<>p_paypal_id THEN RAISE EXCEPTION 'Provider order mismatch'; END IF;
       IF EXISTS(SELECT 1 FROM public.orders WHERE paypal_order_id=p_paypal_id) THEN RAISE EXCEPTION 'Provider reference already used'; END IF;
       IF a.paypal_order_id IS NULL THEN UPDATE jcn_order_private.bulk_payment_attempts SET paypal_order_id=p_paypal_id WHERE order_id=o.id AND stage=p_stage RETURNING * INTO a; END IF;
     ELSE
       IF a.paypal_order_id IS DISTINCT FROM p_paypal_id THEN RAISE EXCEPTION 'Provider order mismatch'; END IF;
       IF p_action='claim' THEN
         IF a.claimed_at IS NULL THEN UPDATE jcn_order_private.bulk_payment_attempts SET claimed_at=statement_timestamp() WHERE order_id=o.id AND stage=p_stage RETURNING * INTO a; claimed:=true; END IF;
       ELSE
         IF a.claimed_at IS NULL OR p_amount_minor IS DISTINCT FROM due OR EXISTS(SELECT 1 FROM public.orders WHERE paypal_capture_id=p_capture_id) THEN RAISE EXCEPTION 'Capture requires reconciliation'; END IF;
         INSERT INTO jcn_order_private.bulk_payment_captures(order_id,environment,subtotal_minor,shipping_minor,stage,request_id,paypal_order_id,paypal_capture_id,currency,amount_minor,verified_at)
         VALUES(o.id,p.environment,p.subtotal_minor,p.shipping_minor,p_stage,p_request_id,p_paypal_id,p_capture_id,'PHP',due,statement_timestamp());
         UPDATE public.orders SET payment_status=CASE WHEN p_stage='deposit' THEN 'Partially Paid' ELSE 'Paid' END,
           status=CASE WHEN p_stage='deposit' THEN 'Processing' ELSE status END WHERE id=o.id RETURNING * INTO o;
       END IF;
     END IF;
   END IF;
 END IF;
 SELECT coalesce(sum(amount_minor),0)::bigint INTO paid FROM jcn_order_private.bulk_payment_captures WHERE order_id=o.id;
 RETURN jsonb_build_object('order_id',o.id,'stage',p_stage,'request_id',p_request_id,'paypal_order_id',a.paypal_order_id,'expected_minor',due,'capture_claimed',claimed,'amount_paid_minor',paid,'outstanding_minor',p.total_minor-paid,'payment_status',CASE WHEN paid=0 THEN 'Unpaid' WHEN paid=p.total_minor THEN 'Paid' ELSE 'Partially Paid' END);
END
$fn$;
REVOKE ALL ON FUNCTION public.jcn_studio_v2_bulk_payment_v1(uuid,uuid,text,text,uuid,text,text,bigint,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.jcn_studio_v2_bulk_payment_v1(uuid,uuid,text,text,uuid,text,text,bigint,text) TO service_role;

ROLLBACK;
