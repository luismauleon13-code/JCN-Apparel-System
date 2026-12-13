-- JCN Studio V2 PayPal cancellation
-- Draft only. No permanent installation.

BEGIN;

CREATE FUNCTION public.jcn_studio_v2_cancel_paypal_v1(
    p_order_id uuid,
    p_actor_id uuid,
    p_action text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $function$

DECLARE
    ord public.orders%ROWTYPE;
    result jsonb;

BEGIN

    -- 01. Verify authorized actor.

    IF p_action = 'cancel' THEN

        PERFORM 1
        FROM public.customer_users
        WHERE id = p_actor_id
          AND lower(trim(status)) = 'active'
        FOR SHARE;

    ELSIF p_action = 'payment-expired' THEN

        PERFORM 1
        FROM public.admin_users
        WHERE id = p_actor_id
          AND status = 'active'
          AND role = 'admin'
        FOR SHARE;

    ELSE

        RAISE EXCEPTION 'Invalid cancellation action';

    END IF;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unauthorized cancellation';
    END IF;

    -- 02. Lock the order against concurrent payment.

    SELECT *
    INTO ord
    FROM public.orders
    WHERE id = p_order_id
      AND (
          p_action <> 'cancel'
          OR user_id = p_actor_id
      )
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Order not found';
    END IF;

    -- 03. Accept customized PayPal orders only.

    IF ord.payment_method IS DISTINCT FROM 'PayPal'
       OR ord.stock_reserved_at IS NULL
       OR ord.checkout_request_id IS NULL
       OR jsonb_typeof(ord.inventory_items)
          IS DISTINCT FROM 'array'
    THEN
        RAISE EXCEPTION 'Invalid customized payment order';
    END IF;

    IF jsonb_array_length(ord.inventory_items) = 0
       OR EXISTS (
           SELECT 1
           FROM jsonb_array_elements(ord.inventory_items) x
           WHERE x->>'source'
                 IS DISTINCT FROM 'studio-v2'
              OR x->>'is_customized'
                 IS DISTINCT FROM 'true'
              OR x->>'approved_design_id'
                 IS DISTINCT FROM ord.checkout_request_id::text
       )
    THEN
        RAISE EXCEPTION 'Invalid approved design references';
    END IF;

    -- 04. Block uncertain or existing payment attempts.

    IF ord.paypal_order_id IS NOT NULL
       OR ord.paypal_capture_id IS NOT NULL
       OR ord.paypal_started_at IS NOT NULL
       OR ord.paypal_capture_started_at IS NOT NULL
       OR ord.paypal_verified_at IS NOT NULL
       OR ord.paypal_environment IS NOT NULL
       OR ord.paypal_amount_minor IS NOT NULL
    THEN
        RAISE EXCEPTION
            'Payment reconciliation required before cancellation';
    END IF;

    -- 05. Reuse existing atomic stock restoration.
    -- Existing function checks order status, payment
    -- status, reservation, expiry and duplicate release.

    result := public.jcn_end_unfulfilled_order(
        p_order_id,
        p_actor_id,
        p_action
    );

    -- 06. Confirm the final result.

    IF result->>'id' IS DISTINCT FROM p_order_id::text
       OR result->>'status' IS DISTINCT FROM 'Cancelled'
    THEN
        RAISE EXCEPTION 'Cancellation not confirmed';
    END IF;

    RETURN result;

END;

$function$;

-- 07. Server-only execution.

REVOKE ALL ON FUNCTION
public.jcn_studio_v2_cancel_paypal_v1(uuid, uuid, text)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
public.jcn_studio_v2_cancel_paypal_v1(uuid, uuid, text)
TO service_role;

-- Mandatory rollback during development.

ROLLBACK;
