-- Applied to main; historical migration. Do not re-run blindly.
-- Preserve existing SECURITY DEFINER mode and live order numbering triggers.
-- No stock activation, data backfill, payment activation or catalog configuration changes.
SET LOCAL lock_timeout = '5s';
CREATE OR REPLACE FUNCTION public.jcn_inventory_adjust(p_product_id text, p_size text, p_mode text, p_amount integer, p_expected integer, p_reason text, p_actor text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
declare prod public.products%rowtype; patched public.products%rowtype;
 sizes_json jsonb; item jsonb; current_qty integer; next_qty integer; total_qty integer;
begin
 if p_mode is null or p_mode not in ('add','remove','set') or p_amount is null or p_amount<0 or p_amount>1000000
   or (p_mode<>'set' and p_amount=0) or p_expected is null then raise exception 'Invalid adjustment'; end if;
 if coalesce(length(trim(p_reason)),0) not between 1 and 300 then raise exception 'Reason is required (maximum 300 characters)'; end if;
 select * into prod from public.products where id::text=p_product_id for update;
 if not found then raise exception 'Product not found'; end if;
 if exists(select 1 from public.jcn_product_variant_config where product_id=prod.id and inventory_mode='variant') then
   raise exception 'Use exact size and color adjustment' using errcode='22023';
 end if;
 sizes_json := coalesce(to_jsonb(prod.sizes),'[]'::jsonb);
 if jsonb_typeof(sizes_json)='string' then sizes_json := (sizes_json #>> '{}')::jsonb; end if;
 if jsonb_typeof(sizes_json)<>'array' then raise exception 'Invalid size data'; end if;
 if (select count(*) from jsonb_array_elements(sizes_json) x where x->>'size'=p_size)<>1 then raise exception 'Size missing or duplicated'; end if;
 select (x->>'qty')::integer into current_qty from jsonb_array_elements(sizes_json) x where x->>'size'=p_size;
 if current_qty is null or current_qty<0 then raise exception 'Invalid current quantity'; end if;
 if current_qty<>p_expected then raise exception 'Stock changed. Refresh and try again.'; end if;
 next_qty := case p_mode when 'set' then p_amount when 'add' then current_qty+p_amount else current_qty-p_amount end;
 if next_qty<0 then raise exception 'Insufficient stock'; end if;
 if next_qty=current_qty then raise exception 'No stock change to record'; end if;
 select jsonb_agg(case when x->>'size'=p_size then jsonb_set(x,'{qty}',to_jsonb(next_qty)) else x end order by ord)
 into sizes_json from jsonb_array_elements(sizes_json) with ordinality as v(x,ord);
 select sum((x->>'qty')::integer)::integer into total_qty from jsonb_array_elements(sizes_json) x;
 if total_qty<0 then raise exception 'Invalid total quantity'; end if;
 -- Adapts the JSON value to the actual products.sizes column type (json/jsonb/text).
 patched := jsonb_populate_record(prod,jsonb_build_object('sizes',sizes_json,'quantity',total_qty));
 perform set_config('jcn.stock_reason',trim(p_reason),true);
 perform set_config('jcn.stock_actor',p_actor,true);
 update public.products set sizes=patched.sizes,quantity=total_qty where id=prod.id;
 return jsonb_build_object('success',true,'before',current_qty,'after',next_qty,'quantity',total_qty);
end $function$;
REVOKE ALL ON FUNCTION public.jcn_inventory_adjust(p_product_id text, p_size text, p_mode text, p_amount integer, p_expected integer, p_reason text, p_actor text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_inventory_adjust(p_product_id text, p_size text, p_mode text, p_amount integer, p_expected integer, p_reason text, p_actor text) TO service_role;

CREATE OR REPLACE FUNCTION public.jcn_inventory_create_order(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$

DECLARE

  prod public.products%rowtype;
  patched public.products%rowtype;

  draft public.orders%rowtype;
  saved public.orders%rowtype;

  items jsonb;
  item jsonb;

  normalized jsonb := '[]'::jsonb;

  sizes_json jsonb;
  product_key text;
  size_key text;

  requested integer;
  stock_qty integer;
  total_qty integer;

  r record;

  new_order_number text;
  number_limit integer;

BEGIN

  -- =====================================================
  -- 01. ORDER VALIDATION
  -- =====================================================

  items := p_payload->'items';

  IF items IS NULL
     OR jsonb_typeof(items) <> 'array' THEN

    RAISE EXCEPTION 'Order items are required';

  END IF;

  IF jsonb_array_length(items) = 0
     OR jsonb_array_length(items) > 200 THEN

    RAISE EXCEPTION 'Invalid number of order items';

  END IF;

  IF coalesce(p_payload->>'user_id', '') = '' THEN

    RAISE EXCEPTION 'Customer is required';

  END IF;

  IF coalesce(
    trim(p_payload->>'shipping_address'), ''
  ) = '' THEN

    RAISE EXCEPTION 'Shipping address is required';

  END IF;

  IF coalesce(
    p_payload->>'payment_method', ''
  ) NOT IN ('PayPal', 'COD') THEN

    RAISE EXCEPTION 'Invalid payment method';

  END IF;

  IF coalesce(
    p_payload->>'total_amount', ''
  ) !~ '^[0-9]+(\.[0-9]{1,2})?$' THEN

    RAISE EXCEPTION 'Invalid total amount';

  END IF;

  IF (p_payload->>'total_amount')::numeric <= 0 THEN

    RAISE EXCEPTION 'Invalid total amount';

  END IF;


  -- =====================================================
  -- 02. NORMALIZE ORDER ITEMS
  -- =====================================================

  FOR item IN

    SELECT value
    FROM jsonb_array_elements(items)

  LOOP

    product_key := coalesce(
      item->>'product_id',
      item->>'id'
    );

    size_key := item->>'size';

    IF coalesce(product_key, '') = ''
       OR coalesce(size_key, '') = '' THEN

      RAISE EXCEPTION
        'Product and size are required';

    END IF;

    IF coalesce(
      item->>'quantity',
      item->>'qty',
      ''
    ) !~ '^[1-9][0-9]*$' THEN

      RAISE EXCEPTION
        'Item quantity must be a positive integer';

    END IF;

    requested := coalesce(
      item->>'quantity',
      item->>'qty'
    )::integer;

    IF requested > 1000000 THEN

      RAISE EXCEPTION
        'Item quantity is too large';

    END IF;

    normalized := normalized || jsonb_build_array(

      (item - 'jcn_stock_mode') || jsonb_build_object(

        'product_id', product_key,
        'size', size_key,
        'quantity', requested

      )

    );

  END LOOP;


  -- =====================================================
  -- 03. LOCK PRODUCTS
  -- PREVENT DUPLICATE STOCK DEDUCTION RACES
  -- =====================================================

  FOR product_key IN

    SELECT DISTINCT x->>'product_id'
    FROM jsonb_array_elements(normalized) x
    ORDER BY 1

  LOOP

    PERFORM 1

    FROM public.products

    WHERE id::text = product_key

    FOR UPDATE;

    IF NOT FOUND THEN

      RAISE EXCEPTION 'Product not found';

    END IF;

  END LOOP;


  -- =====================================================
  -- 04. STOCK HISTORY INFORMATION
  -- =====================================================

  PERFORM set_config(
    'jcn.stock_actor',
    'System / checkout',
    true
  );

  PERFORM set_config(
    'jcn.stock_reason',
    'Order creation',
    true
  );


  -- =====================================================
  -- 05. INVENTORY VALIDATION AND STOCK DEDUCTION
  -- =====================================================

  FOR product_key IN

    SELECT DISTINCT x->>'product_id'
    FROM jsonb_array_elements(normalized) x
    ORDER BY 1

  LOOP

    SELECT *

    INTO prod

    FROM public.products

    WHERE id::text = product_key;


    sizes_json := coalesce(

      to_jsonb(prod.sizes),
      '[]'::jsonb

    );


    IF jsonb_typeof(sizes_json) = 'string' THEN

      sizes_json := (
        sizes_json #>> '{}'
      )::jsonb;

    END IF;


    IF jsonb_typeof(sizes_json) <> 'array' THEN

      RAISE EXCEPTION
        'Invalid product size data';

    END IF;


    -- CHECK REQUESTED SIZE AND QUANTITY

    FOR r IN

      SELECT

        x->>'size' AS size,

        sum(
          (x->>'quantity')::integer
        )::integer AS qty

      FROM jsonb_array_elements(normalized) x

      WHERE x->>'product_id' = product_key

      GROUP BY x->>'size'

    LOOP

      IF (

        SELECT count(*)

        FROM jsonb_array_elements(sizes_json) x

        WHERE x->>'size' = r.size

      ) <> 1 THEN

        RAISE EXCEPTION
          'Size missing or duplicated';

      END IF;


      SELECT (x->>'qty')::integer

      INTO stock_qty

      FROM jsonb_array_elements(sizes_json) x

      WHERE x->>'size' = r.size;


      IF stock_qty IS NULL
         OR stock_qty < r.qty THEN

        RAISE EXCEPTION

          'Insufficient stock for % / %',

          prod.title,

          r.size;

      END IF;


      -- DEDUCT STOCK PER SIZE

      SELECT jsonb_agg(

        CASE

          WHEN x->>'size' = r.size THEN

            jsonb_set(

              x,

              '{qty}',

              to_jsonb(stock_qty - r.qty)

            )

          ELSE x

        END

        ORDER BY ord

      )

      INTO sizes_json

      FROM jsonb_array_elements(sizes_json)

      WITH ORDINALITY AS a(x, ord);

    END LOOP;


    -- CALCULATE UPDATED TOTAL QUANTITY

    SELECT sum(

      (x->>'qty')::integer

    )::integer

    INTO total_qty

    FROM jsonb_array_elements(sizes_json) x;


    patched := jsonb_populate_record(

      prod,

      jsonb_build_object(

        'sizes', sizes_json,

        'quantity', total_qty

      )

    );


    -- Apply exact variant debit only for explicitly active variant inventory.
    IF public.jcn_variant_apply_checkout_v1(prod.id,
      (SELECT jsonb_agg(x) FROM jsonb_array_elements(normalized) x WHERE x->>'product_id'=product_key),
      patched.sizes,total_qty) THEN
      SELECT jsonb_agg(CASE WHEN x->>'product_id'=product_key THEN x || jsonb_build_object('jcn_stock_mode','variant') ELSE x END ORDER BY ord)
      INTO normalized FROM jsonb_array_elements(normalized) WITH ORDINALITY AS a(x,ord);
    END IF;

    -- UPDATE PRODUCT STOCK

    UPDATE public.products

    SET

      sizes = patched.sizes,

      quantity = total_qty

    WHERE id = prod.id;


    -- UPDATE PRODUCT TITLE IN ORDER ITEMS

    SELECT jsonb_agg(

      CASE

        WHEN x->>'product_id' = product_key THEN

          x || jsonb_build_object(

            'title', prod.title

          )

        ELSE x

      END

      ORDER BY ord

    )

    INTO normalized

    FROM jsonb_array_elements(normalized)

    WITH ORDINALITY AS a(x, ord);

  END LOOP;


  -- =====================================================
  -- 06. GENERATE UNIQUE JCN ORDER NUMBER
  -- =====================================================

  SELECT character_maximum_length

  INTO number_limit

  FROM information_schema.columns

  WHERE table_schema = 'public'

    AND table_name = 'orders'

    AND column_name = 'order_number';


  IF coalesce(number_limit, 36) < 10 THEN

    RAISE EXCEPTION
      'Order number column is too short';

  END IF;


  PERFORM pg_advisory_xact_lock(

    hashtextextended('jcn-order-number', 0)

  );


  LOOP

    new_order_number :=

      'JCN-' ||

      left(

        upper(

          replace(

            gen_random_uuid()::text,

            '-',

            ''

          )

        ),

        least(

          coalesce(number_limit, 36) - 4,

          16

        )

      );


    EXIT WHEN NOT EXISTS (

      SELECT 1

      FROM public.orders

      WHERE order_number = new_order_number

    );

  END LOOP;


  -- =====================================================
  -- 07. PREPARE CUSTOMER AND ORDER INFORMATION
  -- =====================================================

  draft := jsonb_populate_record(

    null::public.orders,

    jsonb_build_object(

      'user_id',
      p_payload->'user_id',

      'customer_name',
      p_payload->'customer_name',

      'customer_email',
      p_payload->'customer_email',

      'customer_phone',
      p_payload->'customer_phone',

      'shipping_address',
      p_payload->'shipping_address',

      'order_number',
      new_order_number,

      'total_amount',
      p_payload->'total_amount',

      'payment_method',
      p_payload->'payment_method'

    )

  );


  -- =====================================================
  -- 08. CREATE ORDER
  -- UPDATED INITIAL ORDER STATUS
  --
  -- COD    = Pending
  -- PayPal = Pending Payment
  --
  -- Cashier verification is required before Preparing.
  -- =====================================================

  INSERT INTO public.orders (

    user_id,

    order_number,

    customer_name,

    customer_email,

    customer_phone,

    shipping_address,

    total_amount,

    payment_method,

    payment_status,
     status,
     inventory_items,
     subtotal,
     delivery_fee,
     total_weight_grams,
     shipping_region
    )

  VALUES (

    draft.user_id,

    draft.order_number,

    draft.customer_name,

    draft.customer_email,

    draft.customer_phone,

    draft.shipping_address,

    draft.total_amount,

    draft.payment_method,


    -- INITIAL PAYMENT STATUS

    'Pending',


    -- INITIAL ORDER STATUS

    CASE

      WHEN draft.payment_method = 'PayPal'
      THEN 'Pending Payment'

      ELSE 'Pending'

    END,


    normalized,

     (p_payload->>'subtotal')::numeric,

     (p_payload->>'delivery_fee')::numeric,

     (p_payload->>'total_weight_grams')::integer,

     p_payload->>'shipping_region'

    )

    RETURNING * INTO saved;


  -- =====================================================
  -- 09. RETURN SUCCESSFULLY CREATED ORDER
  -- =====================================================

  RETURN to_jsonb(saved);

END;

$function$;
REVOKE ALL ON FUNCTION public.jcn_inventory_create_order(p_payload jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_inventory_create_order(p_payload jsonb) TO service_role;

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
     OR COALESCE(v_product.category::text, '')
        NOT IN ('T-Shirt', 'Hoodie', 'Sweatshirt', 'Polo Shirt')
     OR (
        v_product.category::text <> 'T-Shirt'
        AND v_review.apparel_type::text IS DISTINCT FROM v_product.category::text
     ) THEN

    RAISE EXCEPTION 'Garment is no longer eligible';

  END IF;


  /* 07. PRODUCT PRICE VALIDATION

     Initial controlled COD testing excludes sale items.
  */

  IF v_product.price IS NULL
     OR v_product.price <= 0
     OR (
       coalesce(v_product.sale_percent, 0) <> 0
       AND (
         v_product.sale_end IS NULL
         OR v_product.sale_end >= (statement_timestamp() AT TIME ZONE 'UTC')
       )
     ) THEN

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
REVOKE ALL ON FUNCTION public.jcn_studio_v2_commit_cod_v2(p_customer_id uuid, p_review_id uuid, p_version integer, p_request_id uuid, p_expected_design jsonb, p_expected_address jsonb, p_payload jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_studio_v2_commit_cod_v2(p_customer_id uuid, p_review_id uuid, p_version integer, p_request_id uuid, p_expected_design jsonb, p_expected_address jsonb, p_payload jsonb) TO service_role;

ALTER FUNCTION public.jcn_log_stock_change() SET search_path TO pg_catalog;
REVOKE ALL ON FUNCTION public.jcn_log_stock_change() FROM PUBLIC, anon, authenticated;

