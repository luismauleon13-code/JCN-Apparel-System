
CREATE FUNCTION public.jcn_variant_apply_restock_v1(
    p_product_id uuid,
    p_items jsonb,
    p_next_sizes jsonb,
    p_next_total integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path=''
AS $fn$
DECLARE
    v_product public.products%ROWTYPE;
    v_config public.jcn_product_variant_config%ROWTYPE;
    v_stock jsonb;
    v_next jsonb := '[]'::jsonb;
    v_row jsonb;
    v_restore bigint;
    v_quantity bigint;
BEGIN

    SELECT * INTO STRICT v_product
    FROM public.products
    WHERE id=p_product_id
    FOR UPDATE;

    SELECT * INTO v_config
    FROM public.jcn_product_variant_config
    WHERE product_id=p_product_id
    FOR UPDATE;

    IF NOT FOUND OR v_config.inventory_mode='legacy' THEN

        IF EXISTS (
            SELECT 1
            FROM jsonb_array_elements(p_items) r
            WHERE r->>'jcn_stock_mode'='variant'
        ) THEN
            RAISE EXCEPTION 'Exact reservation requires active variant inventory';
        END IF;

        RETURN false;

    END IF;

    IF v_config.inventory_mode IS DISTINCT FROM 'variant' THEN
        RAISE EXCEPTION 'Unsupported inventory mode';
    END IF;

    IF jsonb_typeof(p_items) IS DISTINCT FROM 'array'
       OR jsonb_array_length(p_items)=0
       OR EXISTS (
           SELECT 1
           FROM jsonb_array_elements(p_items) r
           WHERE r->>'jcn_stock_mode' IS DISTINCT FROM 'variant'
              OR coalesce(r->>'size','')=''
              OR coalesce(r->>'color','')=''
              OR coalesce(r->>'quantity','') !~ '^[1-9][0-9]*$'
       )
    THEN
        RAISE EXCEPTION 'Verified exact reservation required';
    END IF;

    SELECT coalesce(
        jsonb_agg(
            jsonb_build_object(
                'size',size,
                'color',color,
                'quantity',quantity
            )
            ORDER BY size,color
        ),
        '[]'::jsonb
    )
    INTO v_stock
    FROM public.jcn_product_variant_stock
    WHERE product_id=p_product_id;

    IF jsonb_typeof(v_product.sizes) IS DISTINCT FROM 'array'
       OR coalesce(cardinality(v_product.colors),0)=0
       OR jsonb_array_length(v_stock) <>
          jsonb_array_length(v_product.sizes) *
          cardinality(v_product.colors)
       OR EXISTS (
           SELECT 1
           FROM jsonb_array_elements(v_stock) r
           WHERE NOT coalesce(
               (r->>'color')=ANY(v_product.colors),false
           )
           OR NOT EXISTS (
               SELECT 1
               FROM jsonb_array_elements(v_product.sizes) s
               WHERE s->>'size'=r->>'size'
           )
       )
       OR EXISTS (
           SELECT 1
           FROM jsonb_array_elements(v_product.sizes) s
           WHERE (s->>'qty')::bigint IS DISTINCT FROM (
               SELECT coalesce(sum((r->>'quantity')::bigint),0)
               FROM jsonb_array_elements(v_stock) r
               WHERE r->>'size'=s->>'size'
           )
       )
       OR v_product.quantity IS DISTINCT FROM (
           SELECT sum((r->>'quantity')::bigint)
           FROM jsonb_array_elements(v_stock) r
       )
    THEN
        RAISE EXCEPTION 'Variant stock requires reconciliation';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(p_items) i
        WHERE NOT EXISTS (
            SELECT 1
            FROM jsonb_array_elements(v_stock) s
            WHERE s->>'size'=i->>'size'
              AND lower(s->>'color')=lower(i->>'color')
        )
    ) THEN
        RAISE EXCEPTION 'Reserved variant no longer exists';
    END IF;

    FOR v_row IN
        SELECT value
        FROM jsonb_array_elements(v_stock)
    LOOP

        SELECT coalesce(
            sum((i->>'quantity')::bigint),0
        )
        INTO v_restore
        FROM jsonb_array_elements(p_items) i
        WHERE i->>'size'=v_row->>'size'
          AND lower(i->>'color')=lower(v_row->>'color');

        v_quantity :=
            (v_row->>'quantity')::bigint + v_restore;

        IF v_quantity>2147483647 THEN
            RAISE EXCEPTION 'Restock quantity overflow';
        END IF;

        v_next := v_next || jsonb_build_array(
            jsonb_set(
                v_row,
                '{quantity}',
                to_jsonb(v_quantity)
            )
        );

    END LOOP;

    IF jsonb_typeof(p_next_sizes) IS DISTINCT FROM 'array'
       OR jsonb_array_length(p_next_sizes)
          <>jsonb_array_length(v_product.sizes)
       OR EXISTS (
           SELECT 1
           FROM jsonb_array_elements(p_next_sizes) s
           WHERE (s->>'qty')::bigint IS DISTINCT FROM (
               SELECT coalesce(sum((r->>'quantity')::bigint),0)
               FROM jsonb_array_elements(v_next) r
               WHERE r->>'size'=s->>'size'
           )
       )
       OR p_next_total IS DISTINCT FROM (
           SELECT sum((r->>'quantity')::bigint)
           FROM jsonb_array_elements(v_next) r
       )
    THEN
        RAISE EXCEPTION 'Restock totals do not reconcile';
    END IF;

    UPDATE public.jcn_product_variant_stock s
    SET quantity=(r->>'quantity')::integer,
        updated_at=now()
    FROM jsonb_array_elements(v_next) r
    WHERE s.product_id=p_product_id
      AND s.size=r->>'size'
      AND s.color=r->>'color'
      AND s.quantity IS DISTINCT FROM
          (r->>'quantity')::integer;

    UPDATE public.jcn_product_variant_config
    SET revision=revision+1,
        updated_at=now(),
        source_snapshot=jsonb_build_object(
            'sizes',p_next_sizes,
            'colors',v_product.colors,
            'quantity',p_next_total
        )
    WHERE product_id=p_product_id;

    RETURN true;

END
$fn$;

REVOKE ALL ON FUNCTION
public.jcn_variant_apply_restock_v1(uuid,jsonb,jsonb,integer)
FROM PUBLIC,anon,authenticated;

GRANT EXECUTE ON FUNCTION
public.jcn_variant_apply_restock_v1(uuid,jsonb,jsonb,integer)
TO service_role;


DO $patch$
DECLARE
    v_checkout regprocedure :=
        'public.jcn_order_checkout(uuid,uuid,text,jsonb)'::regprocedure;

    v_cancel regprocedure :=
        'public.jcn_end_unfulfilled_order(uuid,uuid,text)'::regprocedure;

    v_def text;
    v_start integer;
    v_end integer;
    v_block_length integer;
    v_actual_block text;

    v_old text := $old$  select jsonb_agg(to_jsonb(r) order by r.product_id, r.size) into reserved_items
  from (
    select (line->>'product_id')::uuid as product_id, line->>'size' as size,
      sum((line->>'quantity')::integer)::integer as quantity
    from jsonb_array_elements(saved->'inventory_items') line
    group by 1, 2
  ) r;$old$;

    v_new text := $new$  select jsonb_agg(jsonb_strip_nulls(to_jsonb(r)) order by r.product_id,r.size,r.color)
  into reserved_items
  from (
    select (line->>'product_id')::uuid as product_id,
      line->>'size' as size,
      case when line->>'jcn_stock_mode'='variant'
           then lower(line->>'color') end as color,
      case when line->>'jcn_stock_mode'='variant'
           then 'variant' end as jcn_stock_mode,
      sum((line->>'quantity')::integer)::integer as quantity
    from jsonb_array_elements(saved->'inventory_items') line
    group by 1,2,3,4
  ) r;$new$;

    v_cancel_old text :=
        '    update public.products set sizes = updated_sizes, quantity = total_qty where id = product_key;';

    v_cancel_new text := $body$    perform public.jcn_variant_apply_restock_v1(
      product_key,
      (select jsonb_agg(item)
       from jsonb_array_elements(reservation.items) item
       where (item->>'product_id')::uuid=product_key),
      updated_sizes,
      total_qty
    );
    update public.products set sizes = updated_sizes, quantity = total_qty where id = product_key;$body$;

BEGIN

    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=v_checkout)
       IS DISTINCT FROM '88ddbb687caa1fb375f442067aa7937e'
    THEN
        RAISE EXCEPTION 'Checkout fingerprint mismatch';
    END IF;

    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=v_cancel)
       IS DISTINCT FROM '0b0aea2b727b3a662c259297bfa48bb5'
    THEN
        RAISE EXCEPTION 'Cancellation fingerprint mismatch';
    END IF;


    v_def:=pg_get_functiondef(v_checkout);

    v_start:=strpos(
        v_def,
        'select jsonb_agg(to_jsonb(r) order by r.product_id, r.size) into reserved_items'
    );

    IF v_start=0 THEN
        RAISE EXCEPTION 'Checkout reservation start not found';
    END IF;

    v_end:=strpos(
        substr(v_def,v_start),
        ') r;'
    );

    IF v_end=0 THEN
        RAISE EXCEPTION 'Checkout reservation end not found';
    END IF;

    v_block_length:=v_end+length(') r;')-1;

    v_actual_block:=substr(
        v_def,
        v_start,
        v_block_length
    );

    IF btrim(regexp_replace(
        v_actual_block,
        '[[:space:]]+',' ','g'
    )) IS DISTINCT FROM btrim(regexp_replace(
        v_old,
        '[[:space:]]+',' ','g'
    )) THEN
        RAISE EXCEPTION 'Checkout reservation content mismatch';
    END IF;

    v_def:=overlay(
        v_def
        placing replace(ltrim(v_new),chr(13),'')
        from v_start
        for v_block_length
    );

    EXECUTE v_def;


    v_def:=pg_get_functiondef(v_cancel);

    IF (length(v_def)-length(replace(v_def,v_cancel_old,'')))
       /length(v_cancel_old)<>1
    THEN
        RAISE EXCEPTION 'Cancellation anchor mismatch';
    END IF;

    EXECUTE replace(v_def,v_cancel_old,v_cancel_new);

END
$patch$;
