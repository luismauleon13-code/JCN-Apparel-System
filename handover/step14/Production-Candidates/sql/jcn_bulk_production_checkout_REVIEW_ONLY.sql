-- REVIEW ONLY: compose inside isolated rehearsal.
-- Requires reviewed live-compatible transaction core.
-- Do not execute directly on main Supabase.

CREATE FUNCTION public.jcn_bulk_production_commit_v1(
    p_customer_id uuid,
    p_review_id uuid,
    p_version integer,
    p_request_id uuid,
    p_expected_design jsonb,
    p_expected_address jsonb,
    p_payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    result jsonb;
    saved_order_id uuid;
BEGIN
    PERFORM jcn_order_private.assert_bulk_customer_v1(
        p_customer_id
    );

    IF p_review_id IS NULL
       OR p_request_id IS DISTINCT FROM p_review_id
       OR p_version IS NULL
       OR p_version < 1
       OR p_payload->>'payment_method'
            IS DISTINCT FROM 'PayPal'
       OR p_payload->>'user_id'
            IS DISTINCT FROM p_customer_id::text
    THEN
        RAISE EXCEPTION 'Invalid production checkout';
    END IF;

    PERFORM 1
    FROM public.graphic_design_requests
    WHERE id = p_review_id
      AND user_id = p_customer_id
      AND revision = p_version
      AND status = 'Finalized'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Approved design unavailable';
    END IF;

    result := public.jcn_studio_v2_commit_bulk_v1(
        p_customer_id,
        p_review_id,
        p_version,
        p_request_id,
        p_expected_design,
        p_expected_address,
        p_payload
    );

    SELECT order_id
    INTO saved_order_id
    FROM public.graphic_design_requests
    WHERE id = p_review_id
      AND user_id = p_customer_id;

    IF saved_order_id IS NULL THEN
        RAISE EXCEPTION 'Order linkage unavailable';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.orders o
        JOIN jcn_order_private.bulk_payment_plans p
          ON p.order_id = o.id
        WHERE o.id = saved_order_id
          AND o.user_id = p_customer_id
          AND o.checkout_request_id = p_request_id
          AND o.payment_method = 'PayPal'
          AND p.environment = 'live'
          AND p.custom_quantity BETWEEN 10 AND 30
          AND p.subtotal_minor = o.subtotal * 100
          AND p.shipping_minor = o.delivery_fee * 100
          AND p.total_minor = o.total_amount * 100
    ) THEN
        RAISE EXCEPTION
            'Production ledger verification failed';
    END IF;

    RETURN result;
END;
$function$;

REVOKE ALL ON FUNCTION
    public.jcn_bulk_production_commit_v1(
        uuid,uuid,integer,uuid,jsonb,jsonb,jsonb
    )
    FROM PUBLIC, anon, authenticated, service_role;

-- No EXECUTE grant until production core validation.