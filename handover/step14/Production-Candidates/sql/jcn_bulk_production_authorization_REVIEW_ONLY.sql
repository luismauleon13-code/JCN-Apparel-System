-- REVIEW ONLY.
-- Requires production foundation within the same
-- isolated rehearsal transaction.

CREATE FUNCTION jcn_order_private.assert_bulk_production_v1()
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $function$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM jcn_order_private.bulk_production_configuration
        WHERE singleton IS TRUE
          AND contract_version = 1
          AND environment = 'live'
          AND currency = 'PHP'
          AND activation_enabled IS TRUE
          AND activated_at IS NOT NULL
    ) THEN
        RAISE EXCEPTION
            'Production bulk transactions disabled'
            USING ERRCODE = '42501';
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION
    jcn_order_private.assert_bulk_production_v1()
    FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION jcn_order_private.assert_bulk_customer_v1(
    p_customer_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $function$
BEGIN
    PERFORM jcn_order_private.assert_bulk_production_v1();

    PERFORM 1
    FROM public.customer_users
    WHERE id = p_customer_id
      AND lower(trim(status)) = 'active'
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Active customer required'
            USING ERRCODE = '42501';
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION
    jcn_order_private.assert_bulk_customer_v1(uuid)
    FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION jcn_order_private.assert_bulk_staff_v1(
    p_actor_id uuid,
    p_action text
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $function$
DECLARE
    actor_role text;
BEGIN
    PERFORM jcn_order_private.assert_bulk_production_v1();

    SELECT lower(trim(role))
    INTO actor_role
    FROM public.admin_users
    WHERE id = p_actor_id
      AND lower(trim(status)) = 'active'
    FOR SHARE;

    IF NOT FOUND OR actor_role IS NULL THEN
        RAISE EXCEPTION 'Active staff required'
            USING ERRCODE = '42501';
    END IF;

    IF p_action IS NULL OR NOT (
        CASE
            WHEN p_action IN ('verify-order', 'release')
                THEN actor_role IN ('cashier', 'admin')
            WHEN p_action IN ('start', 'ready')
                THEN actor_role IN ('inventory_staff', 'admin')
            WHEN p_action IN ('refund', 'report', 'close-refund')
                THEN actor_role = 'admin'
            ELSE false
        END
    ) THEN
        RAISE EXCEPTION 'Staff action not authorized'
            USING ERRCODE = '42501';
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION
    jcn_order_private.assert_bulk_staff_v1(uuid,text)
    FROM PUBLIC, anon, authenticated, service_role;

-- Mandatory composition with the protected migration.
-- No independent production execution.