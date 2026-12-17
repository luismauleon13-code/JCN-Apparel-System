-- Stop Express first. This closes payment/logistics gates without undoing ledgers or reservations.
BEGIN;
SET LOCAL lock_timeout='5s';
UPDATE jcn_order_private.bulk_production_configuration
 SET activation_enabled=false,commercial_promotion_enabled=false,commercial_full_payment_enabled=false
 WHERE singleton;
COMMIT;
SELECT activation_enabled,commercial_promotion_enabled,commercial_full_payment_enabled,authorized_test_order_id
 FROM jcn_order_private.bulk_production_configuration WHERE singleton;
