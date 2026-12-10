CREATE FUNCTION public.jcn_variant_apply_checkout_v1(
 p_product_id uuid,p_items jsonb,p_next_sizes jsonb,p_next_total integer
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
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
$fn$;

REVOKE ALL ON FUNCTION public.jcn_variant_apply_checkout_v1(uuid,jsonb,jsonb,integer) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.jcn_variant_apply_checkout_v1(uuid,jsonb,jsonb,integer) TO service_role;

DO $patch$
DECLARE
 v_id regprocedure := 'public.jcn_inventory_create_order(jsonb)'::regprocedure;
 v_def text;
 v_old text := '   UPDATE public.products SET sizes=patched.sizes,quantity=total_qty WHERE id=prod.id;';
 v_new text := $body$   IF public.jcn_variant_apply_checkout_v1(prod.id,
     (SELECT jsonb_agg(x) FROM jsonb_array_elements(normalized) x WHERE x->>'product_id'=product_key),
     patched.sizes,total_qty) THEN
     SELECT jsonb_agg(CASE WHEN x->>'product_id'=product_key THEN x || jsonb_build_object('jcn_stock_mode','variant') ELSE x END ORDER BY ord)
       INTO normalized FROM jsonb_array_elements(normalized) WITH ORDINALITY AS a(x,ord);
   END IF;
   UPDATE public.products SET sizes=patched.sizes,quantity=total_qty WHERE id=prod.id;$body$;
 v_input text := 'jsonb_build_array(item || jsonb_build_object(';
BEGIN
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=v_id) IS DISTINCT FROM 'b0cb611b6cc6d22c6de2878ca3d8f963'
 THEN RAISE EXCEPTION 'Checkout fingerprint mismatch'; END IF;
 v_def:=pg_get_functiondef(v_id);
 IF (length(v_def)-length(replace(v_def,v_old,'')))/length(v_old)<>1
 OR (length(v_def)-length(replace(v_def,v_input,'')))/length(v_input)<>1
 THEN RAISE EXCEPTION 'Checkout source anchor mismatch'; END IF;
 v_def:=replace(v_def,v_input,'jsonb_build_array((item - ''jcn_stock_mode'') || jsonb_build_object(');
 EXECUTE replace(v_def,v_old,v_new);
END
$patch$;
