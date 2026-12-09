-- JCN customized COD installation candidate, hardened replay (2026-12-09).
-- Main columns and existing inventory RPC inspected. Do not replace inventory RPC.
-- The original staging-tested SQL is retained separately.
-- New replay comparison requires staging regression / authenticated HTTP verification.
-- Installation does not enable checkout. Keep JCN_STUDIO_V2_COD_ENABLED=false.
-- Run only after backup and five-role compatibility checks; no data rows modified.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $preflight$
BEGIN
  IF NOT has_function_privilege('service_role',
    'public.jcn_inventory_create_order(jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Existing inventory RPC is unavailable to backend';
  END IF;
  IF has_function_privilege('anon',
    'public.jcn_inventory_create_order(jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated',
    'public.jcn_inventory_create_order(jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Inventory RPC is publicly executable';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname IN ('orders','customer_users','graphic_design_requests')
      AND (NOT c.relrowsecurity
        OR has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE')
        OR has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE'))
  ) THEN
    RAISE EXCEPTION 'Private table protection not verified';
  END IF;
END;
$preflight$;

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
         SELECT jsonb_agg(x - 'title' ORDER BY (x - 'title')::text)
         FROM jsonb_array_elements(v_order.inventory_items) AS a(x)
       ) IS NOT DISTINCT FROM (
         SELECT jsonb_agg(x - 'title' ORDER BY (x - 'title')::text)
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

CREATE OR REPLACE FUNCTION public.jcn_studio_v2_commit_cod_v2(p_customer_id uuid, p_review_id uuid, p_version integer, p_request_id uuid, p_expected_design jsonb, p_expected_address jsonb, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$

DECLARE

  v_review public.graphic_design_requests%ROWTYPE;
  v_product public.products%ROWTYPE;
  v_customer public.customer_users%ROWTYPE;
  v_config public.jcn_studio_v2_product_config%ROWTYPE;

  v_print jsonb;
  v_approval jsonb;

  v_width numeric;
  v_height numeric;
  v_print_name text;

  v_rate numeric;
  v_rate_count integer;
  v_print_total numeric := 0;

  v_unit_price numeric;
  v_quantity integer;
  v_weight integer;
  v_shipping numeric;

BEGIN

  /* 01. CHECKOUT REQUEST LOCK */

  IF p_customer_id IS NULL
     OR p_review_id IS NULL
     OR p_request_id IS NULL
     OR p_version IS NULL
     OR p_version < 1 THEN

    RAISE EXCEPTION 'Invalid checkout request';

  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      p_customer_id::text || ':' ||
      p_request_id::text,
      0
    )
  );


  /* 02. APPROVED DESIGN LOCK */

  SELECT *
  INTO v_review
  FROM public.graphic_design_requests
  WHERE id = p_review_id
    AND user_id = p_customer_id
  FOR UPDATE;

  IF NOT FOUND THEN

    RAISE EXCEPTION 'Design not found';

  END IF;

  IF v_review.status IS DISTINCT FROM 'Finalized'
     OR v_review.revision IS DISTINCT FROM p_version
     OR v_review.design_data->>'source'
        IS DISTINCT FROM 'studio-v2'
     OR v_review.design_data
        IS DISTINCT FROM p_expected_design THEN

    RAISE EXCEPTION 'Approved design changed';

  END IF;


  /* 03. EXISTING ORDER REPLAY */

  IF v_review.order_id IS NOT NULL THEN

    RETURN public.jcn_studio_v2_create_cod_order_v1(
      p_customer_id,
      p_review_id,
      p_version,
      p_request_id,
      p_expected_design,
      p_payload
    );

  END IF;


  /* 04. CUSTOMER AND ADDRESS LOCK */

  SELECT *
  INTO v_customer
  FROM public.customer_users
  WHERE id = p_customer_id
  FOR SHARE;

  IF NOT FOUND
     OR lower(v_customer.status)
        IS DISTINCT FROM 'active' THEN

    RAISE EXCEPTION 'Customer account unavailable';

  END IF;

  IF jsonb_build_object(
    'house_street', v_customer.house_street,
    'barangay', v_customer.barangay,
    'city', v_customer.city,
    'province', v_customer.province,
    'region', v_customer.region
  ) IS DISTINCT FROM p_expected_address THEN

    RAISE EXCEPTION
      'Delivery address changed. Refresh checkout';

  END IF;


  /* 05. PRODUCT AND INVENTORY LOCK */

  SELECT *
  INTO v_product
  FROM public.products
  WHERE id = (
    v_review.design_data->>'product_id'
  )::uuid
  FOR UPDATE;

  IF NOT FOUND THEN

    RAISE EXCEPTION 'Product unavailable';

  END IF;


  /* 06. GARMENT CONFIGURATION LOCK */

  SELECT *
  INTO v_config
  FROM public.jcn_studio_v2_product_config
  WHERE product_id = v_product.id
  FOR SHARE;

  IF NOT FOUND
     OR v_config.is_plain IS DISTINCT FROM true
     OR v_config.is_customizable
        IS DISTINCT FROM true
     OR v_config.garment_model_id
        IS DISTINCT FROM
        v_review.design_data->'production'->>'model_id'
     OR v_product.category
        IS DISTINCT FROM 'T-Shirt' THEN

    RAISE EXCEPTION 'Garment is no longer eligible';

  END IF;


  /* 07. PRODUCT PRICE VALIDATION

     Initial controlled COD testing excludes sale items.
  */

  IF v_product.price IS NULL
     OR v_product.price <= 0
     OR coalesce(v_product.sale_percent, 0) <> 0 THEN

    RAISE EXCEPTION
      'Product pricing requires another verification';

  END IF;


  /* 08. LOCK DTF PRICE TABLE */

  LOCK TABLE public.print_pricing IN SHARE MODE;

  FOR v_print IN

    SELECT value
    FROM jsonb_array_elements(
      v_review.design_data->'prints'
    )

  LOOP

    CASE v_print->>'format'

      WHEN 'pocket_3x3' THEN

        v_print_name := 'Pocket Size 3x3';
        v_width := 3;
        v_height := 3;

      WHEN 'pocket_3_5x3_5' THEN

        v_print_name := 'Pocket Size 3.5x3.5';
        v_width := 3.5;
        v_height := 3.5;

      WHEN 'across_chest_4x12' THEN

        v_print_name := 'Across Chest';
        v_width := 4;
        v_height := 12;

      WHEN 'smaller_than_a4_8_2x6' THEN

        v_print_name := 'Smaller than A4';
        v_width := 8.2;
        v_height := 6;

      WHEN 'a4_8_2x11_6' THEN

        v_print_name := 'A4 Size';
        v_width := 8.2;
        v_height := 11.6;

      WHEN 'side_print_4x15' THEN

        v_print_name := 'Side Print Size';
        v_width := 4;
        v_height := 15;

      WHEN 'a3_11_6x16_5' THEN

        v_print_name := 'A3 Size';
        v_width := 11.6;
        v_height := 16.5;

      WHEN 'a2_16x20' THEN

        v_print_name := 'A2 Size';
        v_width := 16;
        v_height := 20;

      ELSE

        RAISE EXCEPTION
          'Unsupported printing format';

    END CASE;

    SELECT count(*), max(price)

    INTO v_rate_count, v_rate

    FROM public.print_pricing

    WHERE name = v_print_name
      AND width_inches = v_width
      AND height_inches = v_height
      AND is_active IS TRUE;

    IF v_rate_count <> 1
       OR v_rate IS NULL
       OR v_rate < 0 THEN

      RAISE EXCEPTION
        'Printing rate unavailable or duplicated';

    END IF;

    v_print_total := v_print_total + v_rate;

  END LOOP;


  /* 09. VERIFIED APPROVAL PRICE */

  v_approval :=
    v_review.design_data->'studio_approval';

  v_unit_price :=
    round(v_product.price + v_print_total, 2);

  v_quantity :=
    (v_approval->>'total_quantity')::integer;

  IF v_quantity IS NULL
     OR v_quantity < 1
     OR v_quantity >= 10 THEN

    RAISE EXCEPTION
      'Only non-bulk COD orders are supported';

  END IF;

  IF v_unit_price IS DISTINCT FROM
       (v_approval->>'unit_price')::numeric
     OR v_unit_price * v_quantity
        IS DISTINCT FROM
        (v_approval->>'subtotal')::numeric THEN

    RAISE EXCEPTION
      'Approved price changed. New review required';

  END IF;


  /* 10. LOCKED COLOR VALIDATION */

  IF EXISTS (

    SELECT 1

    FROM jsonb_array_elements(
      v_review.design_data->'variants'
    ) x

    WHERE NOT EXISTS (

      SELECT 1
      FROM unnest(v_product.colors) c(color)

      WHERE lower(c.color) =
            lower(x->>'color')

    )

  ) THEN

    RAISE EXCEPTION 'Selected color unavailable';

  END IF;


  /* 11. SHIPPING WEIGHT VALIDATION */

  IF v_product.weight_grams IS NULL
     OR v_product.weight_grams <= 0 THEN

    RAISE EXCEPTION 'Product weight unavailable';

  END IF;

  v_weight :=
    v_product.weight_grams * v_quantity;

  IF v_weight > 3000
     OR v_weight IS DISTINCT FROM
        (p_payload->>'total_weight_grams')::integer THEN

    RAISE EXCEPTION
      'Shipping weight requires another quotation';

  END IF;


  /* 12. SHIPPING RATE VALIDATION

     Limited to the first three existing JCN
     shipping brackets for this initial COD pilot.
  */

  SELECT fee
  INTO v_shipping

  FROM (

    VALUES
      (500,  'Luzon',     85),
      (500,  'NCR',       95),
      (500,  'Visayas',  100),
      (500,  'Mindanao', 105),
      (500,  'Island',   115),

      (1000, 'Luzon',    155),
      (1000, 'NCR',      165),
      (1000, 'Visayas',  180),
      (1000, 'Mindanao', 195),
      (1000, 'Island',   205),

      (3000, 'Luzon',    180),
      (3000, 'NCR',      190),
      (3000, 'Visayas',  200),
      (3000, 'Mindanao', 220),
      (3000, 'Island',   230)

  ) AS rates(max_grams, region, fee)

  WHERE region = p_payload->>'shipping_region'
    AND max_grams >= v_weight

  ORDER BY max_grams

  LIMIT 1;

  IF v_shipping IS NULL
     OR v_shipping IS DISTINCT FROM
        (p_payload->>'delivery_fee')::numeric THEN

    RAISE EXCEPTION 'Shipping fee changed';

  END IF;


  /* 13. ATOMIC ORDER CREATION */

  RETURN public.jcn_studio_v2_create_cod_order_v1(

    p_customer_id,
    p_review_id,
    p_version,
    p_request_id,
    p_expected_design,
    p_payload

  );

END;

$function$;

REVOKE ALL ON FUNCTION public.jcn_studio_v2_create_cod_order_v1(uuid,uuid,integer,uuid,jsonb,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_studio_v2_create_cod_order_v1(uuid,uuid,integer,uuid,jsonb,jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.jcn_studio_v2_commit_cod_v2(uuid,uuid,integer,uuid,jsonb,jsonb,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_studio_v2_commit_cod_v2(uuid,uuid,integer,uuid,jsonb,jsonb,jsonb) TO service_role;

COMMIT;
