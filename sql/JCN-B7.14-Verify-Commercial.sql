-- Read-only post-install/activation inspection. No payment, order or inventory mutation.
BEGIN READ ONLY;
SELECT activation_enabled,commercial_promotion_enabled,commercial_full_payment_enabled,prepayment_enabled,
 authorized_test_order_id,environment,currency FROM jcn_order_private.bulk_production_configuration WHERE singleton;
SELECT n.nspname,p.proname,pg_get_userbyid(p.proowner) owner,p.prosecdef,p.provolatile,p.proacl
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='jcn_order_private' AND p.proname IN ('bulk_logistics_gateway_v1','bulk_commercial_readiness_gateway_v1','bulk_staff_gateway_v1','bulk_customer_summary_gateway_v1');
SELECT policyname,permissive,roles,with_check FROM pg_policies
 WHERE schemaname='jcn_order_private' AND tablename='bulk_payment_plans' AND policyname LIKE 'checkout_plan_insert%';
SELECT tgname,tgenabled FROM pg_trigger WHERE tgrelid='public.orders'::regclass AND NOT tgisinternal ORDER BY tgname;
SELECT order_id,tracking_number,aftership_tracking_id,claimed_at,bound_at,observed_at FROM jcn_order_private.bulk_shipments_v1 ORDER BY claimed_at DESC LIMIT 20;
SELECT p.pricing_policy,count(*) orders,sum(p.total_minor) original_minor,sum(p.discount_minor) configured_promotion_minor,
 sum(b.amount_paid_minor) actual_captured_minor,sum(b.outstanding_minor) scheduled_remaining_minor
 FROM jcn_order_private.bulk_payment_plans p JOIN jcn_order_private.bulk_payment_balances b USING(order_id) GROUP BY p.pricing_policy;
ROLLBACK;
