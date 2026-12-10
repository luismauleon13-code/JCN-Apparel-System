-- Main consolidation: additive functions only. No triggers attached or stock activated.
-- Restrict execution to trusted server role. Historical migration: do not re-run blindly.
CREATE FUNCTION public.jcn_active_variant_catalog_v1()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 SELECT coalesce(jsonb_agg(jsonb_build_object(
 'product_id',p.id,'inventory_mode','variant','revision',c.revision,
 'snapshot',jsonb_build_object('sizes',p.sizes,'colors',p.colors,'quantity',p.quantity),
 'variant_stock',(SELECT coalesce(jsonb_agg(jsonb_build_object('size',v.size,'color',v.color,'quantity',v.quantity) ORDER BY v.size,v.color),'[]'::jsonb) FROM public.jcn_product_variant_stock v WHERE v.product_id=p.id)
 ) ORDER BY p.id),'[]'::jsonb)
 FROM public.products p JOIN public.jcn_product_variant_config c ON c.product_id=p.id
 WHERE c.inventory_mode='variant';
$function$;
REVOKE ALL ON FUNCTION public.jcn_active_variant_catalog_v1() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_active_variant_catalog_v1() TO service_role;

CREATE FUNCTION public.jcn_guard_variant_product_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.jcn_product_variant_config c WHERE c.product_id=OLD.id AND c.inventory_mode='variant') THEN RETURN NEW; END IF;
 IF NEW.colors IS DISTINCT FROM OLD.colors OR
 (SELECT jsonb_agg(s-'qty' ORDER BY n) FROM jsonb_array_elements(NEW.sizes) WITH ORDINALITY a(s,n)) IS DISTINCT FROM
 (SELECT jsonb_agg(s-'qty' ORDER BY n) FROM jsonb_array_elements(OLD.sizes) WITH ORDINALITY a(s,n))
 THEN RAISE EXCEPTION 'Active variant product configuration is locked' USING ERRCODE='22023'; END IF;
 IF jsonb_typeof(NEW.sizes) IS DISTINCT FROM 'array'
 OR (SELECT count(*) FROM public.jcn_product_variant_stock v WHERE v.product_id=OLD.id)<>jsonb_array_length(NEW.sizes)*cardinality(NEW.colors)
 OR EXISTS(SELECT 1 FROM public.jcn_product_variant_stock v WHERE v.product_id=OLD.id AND
 (NOT coalesce(v.color=ANY(NEW.colors),false) OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.sizes) s WHERE s->>'size'=v.size)))
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.sizes) s WHERE (s->>'qty')::bigint IS DISTINCT FROM
 (SELECT coalesce(sum(v.quantity),0) FROM public.jcn_product_variant_stock v WHERE v.product_id=OLD.id AND v.size=s->>'size'))
 OR NEW.quantity IS DISTINCT FROM (SELECT sum(v.quantity) FROM public.jcn_product_variant_stock v WHERE v.product_id=OLD.id)
 THEN RAISE EXCEPTION 'Use atomic variant inventory operations' USING ERRCODE='22023'; END IF;
 RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION public.jcn_guard_variant_product_v1() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_guard_variant_product_v1() TO service_role;

CREATE FUNCTION public.jcn_variant_adjust_v1(p_product_id uuid, p_actor_id uuid, p_size text, p_color text, p_mode text, p_amount integer, p_revision bigint, p_expected integer, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
 p public.products%ROWTYPE;
 c public.jcn_product_variant_config%ROWTYPE;
 v_before integer; v_after bigint; v_total bigint; v_sizes jsonb;
BEGIN
 PERFORM 1 FROM public.admin_users WHERE id=p_actor_id AND lower(trim(status))='active'
 AND lower(trim(role)) IN ('admin','inventory_staff') FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unauthorized inventory actor' USING ERRCODE='42501'; END IF;
 IF p_mode IS NULL OR p_mode NOT IN ('add','remove','set') OR p_amount IS NULL OR p_amount NOT BETWEEN 0 AND 1000000
 OR (p_mode<>'set' AND p_amount=0) OR p_expected IS NULL OR p_expected<0 OR p_revision IS NULL
 OR coalesce(length(trim(p_reason)),0) NOT BETWEEN 1 AND 300
 THEN RAISE EXCEPTION 'Invalid adjustment' USING ERRCODE='22023'; END IF;
 SELECT * INTO STRICT p FROM public.products WHERE id=p_product_id FOR UPDATE;
 SELECT * INTO c FROM public.jcn_product_variant_config WHERE product_id=p_product_id FOR UPDATE;
 IF NOT FOUND OR c.inventory_mode<>'variant' THEN RAISE EXCEPTION 'Exact inventory is not active' USING ERRCODE='22023'; END IF;
 IF c.revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'Stock revision changed' USING ERRCODE='40001'; END IF;
 IF c.source_snapshot IS DISTINCT FROM jsonb_build_object('sizes',p.sizes,'colors',p.colors,'quantity',p.quantity)
 OR jsonb_typeof(p.sizes) IS DISTINCT FROM 'array' OR coalesce(cardinality(p.colors),0)=0
 OR (SELECT count(*) FROM public.jcn_product_variant_stock WHERE product_id=p.id)<>jsonb_array_length(p.sizes)*cardinality(p.colors)
 OR EXISTS (SELECT 1 FROM public.jcn_product_variant_stock v WHERE v.product_id=p.id AND
 (NOT coalesce(v.color=ANY(p.colors),false) OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p.sizes) s WHERE s->>'size'=v.size)))
 OR EXISTS (SELECT 1 FROM jsonb_array_elements(p.sizes) s WHERE (s->>'qty')::bigint IS DISTINCT FROM
 (SELECT coalesce(sum(v.quantity),0) FROM public.jcn_product_variant_stock v WHERE v.product_id=p.id AND v.size=s->>'size'))
 OR p.quantity IS DISTINCT FROM (SELECT sum(v.quantity) FROM public.jcn_product_variant_stock v WHERE v.product_id=p.id)
 THEN RAISE EXCEPTION 'Variant stock requires reconciliation' USING ERRCODE='22023'; END IF;
 SELECT quantity INTO v_before FROM public.jcn_product_variant_stock WHERE product_id=p.id AND size=p_size AND color=p_color;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown variant' USING ERRCODE='22023'; END IF;
 IF v_before<>p_expected THEN RAISE EXCEPTION 'Stock changed' USING ERRCODE='40001'; END IF;
 v_after:=CASE p_mode WHEN 'set' THEN p_amount WHEN 'add' THEN v_before::bigint+p_amount ELSE v_before::bigint-p_amount END;
 v_total:=p.quantity::bigint+v_after-v_before;
 IF v_after NOT BETWEEN 0 AND 2147483647 OR v_total NOT BETWEEN 0 AND 2147483647 OR v_after=v_before
 THEN RAISE EXCEPTION 'Invalid resulting stock' USING ERRCODE='22023'; END IF;
 PERFORM set_config('jcn.stock_reason',trim(p_reason),true);
 PERFORM set_config('jcn.stock_actor',p_actor_id::text,true);
 UPDATE public.jcn_product_variant_stock SET quantity=v_after::integer,updated_at=now()
 WHERE product_id=p.id AND size=p_size AND color=p_color;
 SELECT jsonb_agg(jsonb_set(s,'{qty}',to_jsonb((SELECT sum(v.quantity)::integer FROM public.jcn_product_variant_stock v WHERE v.product_id=p.id AND v.size=s->>'size'))) ORDER BY n)
 INTO v_sizes FROM jsonb_array_elements(p.sizes) WITH ORDINALITY AS a(s,n);
 UPDATE public.products SET sizes=v_sizes,quantity=v_total::integer WHERE id=p.id;
 UPDATE public.jcn_product_variant_config SET revision=revision+1,updated_at=now(),
 source_snapshot=jsonb_build_object('sizes',v_sizes,'colors',p.colors,'quantity',v_total::integer) WHERE product_id=p.id;
 RETURN jsonb_build_object('success',true,'before',v_before,'after',v_after,'quantity',v_total,'revision',p_revision+1);
END
$function$;
REVOKE ALL ON FUNCTION public.jcn_variant_adjust_v1(p_product_id uuid, p_actor_id uuid, p_size text, p_color text, p_mode text, p_amount integer, p_revision bigint, p_expected integer, p_reason text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_variant_adjust_v1(p_product_id uuid, p_actor_id uuid, p_size text, p_color text, p_mode text, p_amount integer, p_revision bigint, p_expected integer, p_reason text) TO service_role;

CREATE FUNCTION public.jcn_variant_apply_checkout_v1(p_product_id uuid, p_items jsonb, p_next_sizes jsonb, p_next_total integer)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
 v_product public.products%ROWTYPE;
 v_config public.jcn_product_variant_config%ROWTYPE;
 v_stock jsonb;
 v_next jsonb;
BEGIN
 SELECT * INTO STRICT v_product FROM public.products WHERE id=p_product_id FOR UPDATE;
 SELECT * INTO v_config FROM public.jcn_product_variant_config WHERE product_id=p_product_id FOR UPDATE;
 IF NOT FOUND OR v_config.inventory_mode='legacy' THEN RETURN false; END IF;
 IF v_config.inventory_mode IS DISTINCT FROM 'variant' THEN RAISE EXCEPTION 'Unsupported inventory mode'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('size',size,'color',color,'quantity',quantity) ORDER BY size,color),'[]'::jsonb)
 INTO v_stock FROM public.jcn_product_variant_stock WHERE product_id=p_product_id;
 IF jsonb_typeof(v_product.sizes) IS DISTINCT FROM 'array' OR coalesce(cardinality(v_product.colors),0)=0
 OR jsonb_array_length(v_stock) <> jsonb_array_length(v_product.sizes)*cardinality(v_product.colors)
 OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_stock) r
 WHERE NOT coalesce((r->>'color')=ANY(v_product.colors),false)
 OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_product.sizes) s WHERE s->>'size'=r->>'size'))
 OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_product.sizes) s
 WHERE (s->>'qty')::bigint IS DISTINCT FROM (SELECT coalesce(sum((r->>'quantity')::bigint),0) FROM jsonb_array_elements(v_stock) r WHERE r->>'size'=s->>'size'))
 OR v_product.quantity IS DISTINCT FROM (SELECT sum((r->>'quantity')::bigint) FROM jsonb_array_elements(v_stock) r)
 THEN RAISE EXCEPTION 'Variant stock reconciliation required' USING ERRCODE='22023'; END IF;
 v_next:=public.jcn_variant_debit_plan_v1(v_stock,p_items);
 IF jsonb_typeof(p_next_sizes) IS DISTINCT FROM 'array'
 OR jsonb_array_length(p_next_sizes)<>jsonb_array_length(v_product.sizes)
 OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_next_sizes) s
 WHERE (s->>'qty')::bigint IS DISTINCT FROM (SELECT coalesce(sum((r->>'quantity')::bigint),0) FROM jsonb_array_elements(v_next) r WHERE r->>'size'=s->>'size'))
 OR p_next_total IS DISTINCT FROM (SELECT sum((r->>'quantity')::bigint) FROM jsonb_array_elements(v_next) r)
 THEN RAISE EXCEPTION 'Variant and size debit disagree' USING ERRCODE='22023'; END IF;
 UPDATE public.jcn_product_variant_stock s SET quantity=(r->>'quantity')::integer,updated_at=now()
 FROM jsonb_array_elements(v_next) r
 WHERE s.product_id=p_product_id AND s.size=r->>'size' AND s.color=r->>'color'
 AND s.quantity IS DISTINCT FROM (r->>'quantity')::integer;
 UPDATE public.jcn_product_variant_config SET revision=revision+1,updated_at=now(),
 source_snapshot=jsonb_build_object('sizes',p_next_sizes,'colors',v_product.colors,'quantity',p_next_total)
 WHERE product_id=p_product_id;
 RETURN true;
END
$function$;
REVOKE ALL ON FUNCTION public.jcn_variant_apply_checkout_v1(p_product_id uuid, p_items jsonb, p_next_sizes jsonb, p_next_total integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_variant_apply_checkout_v1(p_product_id uuid, p_items jsonb, p_next_sizes jsonb, p_next_total integer) TO service_role;

CREATE FUNCTION public.jcn_variant_apply_restock_v1(p_product_id uuid, p_items jsonb, p_next_sizes jsonb, p_next_total integer)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
$function$;
REVOKE ALL ON FUNCTION public.jcn_variant_apply_restock_v1(p_product_id uuid, p_items jsonb, p_next_sizes jsonb, p_next_total integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_variant_apply_restock_v1(p_product_id uuid, p_items jsonb, p_next_sizes jsonb, p_next_total integer) TO service_role;
