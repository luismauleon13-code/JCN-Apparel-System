-- FINAL ACTIVATION ONLY: MAIN wxnhqntrydzzwzwrqghk, Express stopped.
-- Run after JCN-B7.13H-B7.14-Commercial-Integration.sql and disabled readiness pass.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
LOCK TABLE jcn_order_private.bulk_production_configuration IN ACCESS EXCLUSIVE MODE;
DO $ready$
DECLARE fn text; role_name text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_production_configuration WHERE singleton AND environment='live'
   AND currency='PHP' AND contract_version=1 AND prepayment_enabled AND authorized_test_order_id IS NULL) THEN RAISE EXCEPTION 'MAIN commercial configuration mismatch'; END IF;
 IF to_regprocedure('jcn_order_private.bulk_logistics_gateway_v1(uuid,uuid,text,text,text,jsonb)') IS NULL
   OR to_regprocedure('jcn_order_private.bulk_commercial_readiness_gateway_v1()') IS NULL
   OR to_regclass('jcn_order_private.bulk_shipments_v1') IS NULL THEN RAISE EXCEPTION 'B7.14 integration must be installed first'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid='jcn_order_private.bulk_logistics_gateway_v1(uuid,uuid,text,text,text,jsonb)'::regprocedure
   AND proowner='jcn_bulk_staff_executor_v1'::regrole AND prosecdef)
   OR NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid='jcn_order_private.bulk_commercial_readiness_gateway_v1()'::regprocedure
   AND proowner='jcn_bulk_checkout_executor_v1'::regrole AND prosecdef AND provolatile='s') THEN RAISE EXCEPTION 'Dedicated ownership mismatch'; END IF;
 IF (SELECT count(*) FROM pg_policies WHERE schemaname='jcn_order_private' AND tablename='bulk_payment_plans'
   AND policyname IN ('checkout_plan_insert','checkout_plan_insert_restrict') AND strpos(with_check,'bulk-one-peso-full-v1')>0)<>2 THEN RAISE EXCEPTION 'Full-payment checkout policies missing'; END IF;
 IF (SELECT count(*) FROM pg_trigger WHERE tgrelid='public.orders'::regclass AND tgenabled='O'
   AND tgname IN ('jcn_bulk_legacy_order_guard_v1','jcn_tracking_assignment_guard_v1','jcn_regular_paypal_pricing_guard_v1'))<>3 THEN RAISE EXCEPTION 'Required order guards missing'; END IF;
 IF strpos(pg_get_functiondef('jcn_order_private.bulk_b51_staff_action_v1(uuid,uuid,text,integer,text,jsonb)'::regprocedure),
   'Verified bulk logistics binding required before handover')=0 THEN RAISE EXCEPTION 'Dedicated handover guard missing'; END IF;
 FOREACH fn IN ARRAY ARRAY['jcn_order_private.bulk_logistics_gateway_v1(uuid,uuid,text,text,text,jsonb)',
   'jcn_order_private.bulk_commercial_readiness_gateway_v1()'] LOOP
   FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
     IF has_function_privilege(role_name,fn,'EXECUTE') THEN RAISE EXCEPTION 'Unexpected caller % for %',role_name,fn; END IF;
   END LOOP;
 END LOOP;
 IF NOT has_function_privilege('jcn_bulk_staff_caller_v1','jcn_order_private.bulk_logistics_gateway_v1(uuid,uuid,text,text,text,jsonb)','EXECUTE')
   OR NOT has_function_privilege('jcn_bulk_checkout_caller_v1','jcn_order_private.bulk_commercial_readiness_gateway_v1()','EXECUTE')
   OR pg_has_role('jcn_bulk_staff_login_v1','jcn_bulk_staff_executor_v1','MEMBER')
   OR pg_has_role('jcn_bulk_checkout_login_v1','jcn_bulk_checkout_executor_v1','MEMBER')
   OR pg_has_role('postgres','jcn_bulk_staff_executor_v1','SET') OR pg_has_role('postgres','jcn_bulk_checkout_executor_v1','SET') THEN RAISE EXCEPTION 'Dedicated permission mismatch'; END IF;
END $ready$;
UPDATE jcn_order_private.bulk_production_configuration
 SET activation_enabled=true,commercial_promotion_enabled=true,commercial_full_payment_enabled=true
 WHERE singleton AND authorized_test_order_id IS NULL;
COMMIT;
SELECT activation_enabled,commercial_promotion_enabled,commercial_full_payment_enabled,prepayment_enabled,authorized_test_order_id
 FROM jcn_order_private.bulk_production_configuration WHERE singleton;
