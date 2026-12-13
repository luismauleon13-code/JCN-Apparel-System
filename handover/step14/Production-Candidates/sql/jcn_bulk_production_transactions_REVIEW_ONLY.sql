-- REVIEW ONLY.
-- Requires live transaction core and production authorization.
-- No production execution or grants authorized.

CREATE FUNCTION public.jcn_bulk_production_payment_v1(
    p_order_id uuid,
    p_customer_id uuid,
    p_stage text,
    p_action text,
    p_request_id uuid,
    p_paypal_id text DEFAULT NULL,
    p_capture_id text DEFAULT NULL,
    p_amount_minor bigint DEFAULT NULL,
    p_currency text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
    PERFORM jcn_order_private.assert_bulk_customer_v1(
        p_customer_id
    );

    PERFORM 1
    FROM public.orders o
    JOIN jcn_order_private.bulk_payment_plans p
      ON p.order_id = o.id
    WHERE o.id = p_order_id
      AND o.user_id = p_customer_id
      AND p.environment = 'live'
    FOR UPDATE OF o;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Owned live bulk order required';
    END IF;

    IF p_stage IS NULL
       OR p_stage NOT IN ('deposit','balance')
       OR p_action IS NULL
       OR p_action NOT IN ('prepare','bind','claim','settle')
       OR p_request_id IS NULL
    THEN
        RAISE EXCEPTION 'Invalid payment operation';
    END IF;

    IF p_action = 'settle' AND (
        p_currency IS DISTINCT FROM 'PHP'
        OR p_amount_minor IS NULL
        OR p_amount_minor <= 0
        OR coalesce(p_capture_id,'') !~ '^[A-Za-z0-9_-]{1,64}$'
    ) THEN
        RAISE EXCEPTION 'Invalid settlement evidence';
    END IF;

    RETURN public.jcn_studio_v2_bulk_payment_v1(
        p_order_id,
        p_customer_id,
        p_stage,
        p_action,
        p_request_id,
        p_paypal_id,
        p_capture_id,
        p_amount_minor,
        p_currency
    );
END;
$function$;

CREATE FUNCTION public.jcn_bulk_production_claim_v1(
    p_customer_id uuid,
    p_order_id uuid,
    p_stage text,
    p_request_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
    PERFORM jcn_order_private.assert_bulk_customer_v1(
        p_customer_id
    );

    PERFORM 1
    FROM public.orders o
    JOIN jcn_order_private.bulk_payment_plans p
      ON p.order_id = o.id
    WHERE o.id = p_order_id
      AND o.user_id = p_customer_id
      AND p.environment = 'live'
    FOR UPDATE OF o;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Owned live bulk order required';
    END IF;

    RETURN public.jcn_studio_v2_bulk_claim_create_v1(
        p_customer_id,
        p_order_id,
        p_stage,
        p_request_id
    );
END;
$function$;

CREATE FUNCTION public.jcn_bulk_production_reconciliation_v1(
    p_customer_id uuid,
    p_order_id uuid,
    p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
    PERFORM jcn_order_private.assert_bulk_customer_v1(
        p_customer_id
    );

    PERFORM 1
    FROM public.orders o
    JOIN jcn_order_private.bulk_payment_plans p
      ON p.order_id = o.id
    WHERE o.id = p_order_id
      AND o.user_id = p_customer_id
      AND p.environment = 'live'
    FOR UPDATE OF o;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Owned live bulk order required';
    END IF;

    IF p_reason IS NULL OR
       p_reason NOT IN ('refund-request','uncertain-payment')
    THEN
        RAISE EXCEPTION 'Invalid reconciliation reason';
    END IF;

    RETURN public.jcn_studio_v2_bulk_request_reconciliation_v1(
        p_customer_id,
        p_order_id,
        p_reason
    );
END;
$function$;

CREATE FUNCTION public.jcn_bulk_production_staff_v1(
    p_order_id uuid,
    p_actor_id uuid,
    p_action text,
    p_revision integer,
    p_key text,
    p_checked jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    result jsonb;
BEGIN
    PERFORM jcn_order_private.assert_bulk_staff_v1(
        p_actor_id,
        p_action
    );

    IF p_action IS NULL OR p_action NOT IN (
        'verify-order','release','start','ready'
    ) THEN
        RAISE EXCEPTION 'Invalid staff operation';
    END IF;

    IF p_revision IS NULL OR p_revision < 0 THEN
        RAISE EXCEPTION 'Invalid order revision';
    END IF;

    PERFORM 1
    FROM public.orders o
    JOIN jcn_order_private.bulk_payment_plans p
      ON p.order_id = o.id
    WHERE o.id = p_order_id
      AND p.environment = 'live'
    FOR UPDATE OF o;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Live bulk order required';
    END IF;

    IF p_action IN ('verify-order','release') THEN
        result := public.jcn_cashier_order_action(
            p_order_id,
            p_actor_id,
            p_action,
            p_revision,
            p_key
        );

        RETURN jsonb_build_object(
            'order_id', result->'id',
            'status', result->'status',
            'revision', result->'cashier_revision',
            'verified',
                result->>'cashier_verified_at' IS NOT NULL,
            'released',
                result->>'cashier_released_at' IS NOT NULL
        );
    END IF;

    result := public.jcn_inventory_prepare(
        p_order_id::text,
        p_action,
        p_revision,
        p_checked,
        p_actor_id::text
    );

    RETURN jsonb_build_object(
        'order_id', p_order_id,
        'status', result->'status',
        'revision', result->'revision',
        'preparation', result->'preparation'
    );
END;
$function$;

REVOKE ALL ON FUNCTION
    public.jcn_bulk_production_payment_v1(
        uuid,uuid,text,text,uuid,text,text,bigint,text
    ),
    public.jcn_bulk_production_claim_v1(
        uuid,uuid,text,uuid
    ),
    public.jcn_bulk_production_reconciliation_v1(
        uuid,uuid,text
    ),
    public.jcn_bulk_production_staff_v1(
        uuid,uuid,text,integer,text,jsonb
    )
FROM PUBLIC, anon, authenticated, service_role;

-- All production entry points remain locked.