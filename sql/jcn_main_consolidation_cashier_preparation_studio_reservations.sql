-- Historical main migration; do not re-run blindly.
-- Preserve main cashier and preparation business logic. Add reservation for new Studio COD orders only.
-- Existing orders, payment mode, and gated write RPC permissions unchanged.
SET LOCAL lock_timeout = '5s';
ALTER FUNCTION public.jcn_cashier_order_action(uuid,uuid,text,integer,text) SET search_path TO pg_catalog;
REVOKE ALL ON FUNCTION public.jcn_cashier_order_action(uuid,uuid,text,integer,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_cashier_order_action(uuid,uuid,text,integer,text) TO service_role;
ALTER FUNCTION public.jcn_inventory_prepare(text,text,integer,jsonb,text) SET search_path TO pg_catalog;
REVOKE ALL ON FUNCTION public.jcn_inventory_prepare(text,text,integer,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_inventory_prepare(text,text,integer,jsonb,text) TO service_role;
CREATE OR REPLACE FUNCTION public.jcn_studio_v2_create_cod_order_v1(p_customer_id uuid, p_review_id uuid, p_version integer, p_request_id uuid, p_expected_design jsonb, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$

DECLARE

  v_review public.graphic_design_requests%ROWTYPE;
  v_order public.orders%ROWTYPE;

  v_result jsonb;
  v_approval jsonb;
  v_items jsonb;
  v_item jsonb;

  v_quantity integer := 0;
  v_subtotal numeric := 0;

BEGIN

  /* 01. REQUIRED REFERENCES */

  IF p_customer_id IS NULL
     OR p_review_id IS NULL
     OR p_version IS NULL
     OR p_version < 1
     OR p_request_id IS NULL THEN

    RAISE EXCEPTION 'Invalid checkout reference';

  END IF;


  /* 02. SERIALIZE THE CHECKOUT REQUEST */

  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      p_customer_id::text || ':' ||
      p_request_id::text,
      0
    )
  );


  /* 03. LOCK THE APPROVED DESIGN */

  SELECT *
  INTO v_review
  FROM public.graphic_design_requests
  WHERE id = p_review_id
    AND user_id = p_customer_id
  FOR UPDATE;

  IF NOT FOUND THEN

    RAISE EXCEPTION 'Design not found';

  END IF;


  /* 04. VERIFY EXACT APPROVED VERSION */

  IF v_review.status IS DISTINCT FROM 'Finalized'
     OR v_review.revision IS DISTINCT FROM p_version
     OR v_review.design_data->>'source'
        IS DISTINCT FROM 'studio-v2'
     OR v_review.design_data
        IS DISTINCT FROM p_expected_design THEN

    RAISE EXCEPTION
      'Approved design changed. Refresh checkout';

  END IF;


  /* 05. PREVENT REUSING AN ORDERED DESIGN */

  IF v_review.order_id IS NOT NULL THEN

    SELECT *
    INTO v_order
    FROM public.orders
    WHERE id = v_review.order_id
      AND user_id = p_customer_id
      AND checkout_request_id = p_request_id
    FOR SHARE;

    -- The inventory RPC refreshes title; all other item fields must match.
    -- Match the complete server-verified item set, not just the total.
    IF FOUND
       AND p_payload->>'user_id' = p_customer_id::text
       AND p_payload->>'payment_method' = 'COD'
       AND v_order.payment_method = 'COD'
       AND lower(coalesce(v_order.status, '')) NOT IN ('cancelled', 'canceled')
       AND v_order.total_amount =
           (p_payload->>'total_amount')::numeric
       AND v_order.customer_phone =
           p_payload->>'customer_phone'
       AND v_order.shipping_address =
           p_payload->>'shipping_address'
       AND jsonb_typeof(v_order.inventory_items) = 'array'
       AND jsonb_typeof(p_payload->'items') = 'array'
       AND (
         SELECT jsonb_agg(x - 'title' - 'jcn_stock_mode' ORDER BY (x - 'title' - 'jcn_stock_mode')::text)
         FROM jsonb_array_elements(v_order.inventory_items) AS a(x)
       ) IS NOT DISTINCT FROM (
         SELECT jsonb_agg(x - 'title' - 'jcn_stock_mode' ORDER BY (x - 'title' - 'jcn_stock_mode')::text)
         FROM jsonb_array_elements(p_payload->'items') AS a(x)
       ) THEN

      RETURN jsonb_build_object(
        'id', v_order.id,
        'order_number', v_order.order_number,
        'total_amount', v_order.total_amount,
        'status', v_order.status
      );

    END IF;

    RAISE EXCEPTION
      'This approved design already belongs to an order';

  END IF;


  /* 06. PREVENT DUPLICATE REQUEST IDS */

  IF EXISTS (
    SELECT 1
    FROM public.orders
    WHERE user_id = p_customer_id
      AND checkout_request_id = p_request_id
  ) THEN

    RAISE EXCEPTION 'Checkout request already used';

  END IF;


  /* 07. VERIFY PAYMENT AND CUSTOMER */

  IF p_payload->>'payment_method'
       IS DISTINCT FROM 'COD'
     OR p_payload->>'user_id'
       IS DISTINCT FROM p_customer_id::text THEN

    RAISE EXCEPTION 'Invalid COD checkout';

  END IF;


  /* 08. LOAD APPROVAL AND ITEMS */

  v_approval :=
    v_review.design_data->'studio_approval';

  v_items := p_payload->'items';

  IF v_approval IS NULL
     OR v_approval->>'signature' IS NULL
     OR (v_approval->>'version')::integer
        IS DISTINCT FROM p_version
     OR v_approval->>'snapshot_sha256'
        IS DISTINCT FROM
        v_review.design_data->'production'->>'sha256' THEN

    RAISE EXCEPTION 'Approved snapshot is invalid';

  END IF;

  IF v_items IS NULL
     OR jsonb_typeof(v_items) <> 'array'
     OR jsonb_array_length(v_items) = 0 THEN

    RAISE EXCEPTION 'Invalid checkout items';

  END IF;


  /* 09. VERIFY APPROVED VARIANTS AND PRICES */

  FOR v_item IN

    SELECT value
    FROM jsonb_array_elements(v_items)

  LOOP

    IF v_item->>'source'
         IS DISTINCT FROM 'studio-v2'
       OR v_item->>'approved_design_id'
         IS DISTINCT FROM p_review_id::text
       OR (v_item->>'approved_design_version')::integer
         IS DISTINCT FROM p_version
       OR v_item->>'product_id'
         IS DISTINCT FROM
         v_review.design_data->>'product_id'
       OR (v_item->>'price')::numeric
         IS DISTINCT FROM
         (v_approval->>'unit_price')::numeric
       OR COALESCE(v_item->>'quantity', '')
         !~ '^[1-9][0-9]*$' THEN

      RAISE EXCEPTION
        'Order items do not match approved design';

    END IF;

    v_quantity :=
      v_quantity + (v_item->>'quantity')::integer;

    v_subtotal :=
      v_subtotal +
      (v_item->>'price')::numeric *
      (v_item->>'quantity')::integer;

  END LOOP;


  /* EXACT SIZE, COLOR AND QUANTITY SET */

  IF (
    SELECT jsonb_agg(
      jsonb_build_array(
        x->>'size',
        lower(x->>'color'),
        (x->>'quantity')::integer
      )
      ORDER BY
        x->>'size',
        lower(x->>'color')
    )
    FROM jsonb_array_elements(v_items) x
  ) IS DISTINCT FROM (
    SELECT jsonb_agg(
      jsonb_build_array(
        x->>'size',
        lower(x->>'color'),
        (x->>'quantity')::integer
      )
      ORDER BY
        x->>'size',
        lower(x->>'color')
    )
    FROM jsonb_array_elements(
      v_review.design_data->'variants'
    ) x
  ) THEN

    RAISE EXCEPTION
      'Approved garment variants changed';

  END IF;


  /* 10. COD BULK RESTRICTION */

  IF v_quantity < 1
     OR v_quantity >= 10
     OR v_quantity IS DISTINCT FROM
        (v_approval->>'total_quantity')::integer THEN

    RAISE EXCEPTION
      'Bulk customized orders require online downpayment';

  END IF;


  /* 11. VERIFY ORDER AMOUNTS */

  IF v_subtotal IS DISTINCT FROM
       (v_approval->>'subtotal')::numeric

     OR v_subtotal IS DISTINCT FROM
       (p_payload->>'subtotal')::numeric

     OR (p_payload->>'delivery_fee') IS NULL

     OR (p_payload->>'delivery_fee')::numeric < 0

     OR v_subtotal +
       (p_payload->>'delivery_fee')::numeric
       IS DISTINCT FROM
       (p_payload->>'total_amount')::numeric THEN

    RAISE EXCEPTION 'Order amounts do not match';

  END IF;


  /* 12. CREATE ORDER AND DEDUCT STOCK */

  v_result :=
    public.jcn_inventory_create_order(p_payload);

  IF v_result->>'id' IS NULL THEN

    RAISE EXCEPTION 'Order creation not confirmed';

  END IF;


  /* 13. SAVE CHECKOUT REQUEST ID */

  UPDATE public.orders
  SET checkout_request_id = p_request_id
  WHERE id = (v_result->>'id')::uuid
    AND user_id = p_customer_id
  RETURNING *
  INTO v_order;

  IF NOT FOUND THEN

    RAISE EXCEPTION 'Order confirmation failed';

  END IF;


  -- Record only newly created reservations; do not backfill legacy orders.
  INSERT INTO jcn_order_private.stock_reservations
    (order_id,customer_id,request_id,fingerprint,items,payment_expires_at)
  SELECT v_order.id,p_customer_id,p_request_id,
    'studio-v2:' || p_review_id::text || ':' || p_version::text,
    jsonb_agg(jsonb_strip_nulls(to_jsonb(r)) ORDER BY r.product_id,r.size,r.color),
    NULL
  FROM (
    SELECT (x->>'product_id')::uuid AS product_id,
      x->>'size' AS size,
      CASE WHEN x->>'jcn_stock_mode'='variant' THEN lower(x->>'color') END AS color,
      CASE WHEN x->>'jcn_stock_mode'='variant' THEN 'variant' END AS jcn_stock_mode,
      sum((x->>'quantity')::integer)::integer AS quantity
    FROM jsonb_array_elements(v_order.inventory_items) x
    GROUP BY 1,2,3,4
  ) r;
  UPDATE public.orders SET stock_reserved_at=statement_timestamp()
    WHERE id=v_order.id RETURNING * INTO v_order;

  /* 14. BIND APPROVED DESIGN TO ORDER */

  UPDATE public.graphic_design_requests
  SET order_id = v_order.id
  WHERE id = p_review_id
    AND user_id = p_customer_id
    AND revision = p_version
    AND order_id IS NULL;

  IF NOT FOUND THEN

    RAISE EXCEPTION 'Design binding failed';

  END IF;


  /* 15. SAFE RESPONSE */

  RETURN jsonb_build_object(
    'id', v_order.id,
    'order_number', v_order.order_number,
    'total_amount', v_order.total_amount,
    'status', v_order.status
  );

END;

$function$;
REVOKE ALL ON FUNCTION public.jcn_studio_v2_create_cod_order_v1(uuid,uuid,integer,uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_studio_v2_create_cod_order_v1(uuid,uuid,integer,uuid,jsonb,jsonb) TO service_role;
