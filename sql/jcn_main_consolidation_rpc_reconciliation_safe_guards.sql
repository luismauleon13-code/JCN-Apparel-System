-- Historical main migration; do not re-run blindly.
-- Preserve existing trigger body and legacy allocation flow; prevent draft changes to active inventory.
SET LOCAL lock_timeout = '5s';
ALTER FUNCTION public.jcn_bump_cashier_revision() SET search_path TO pg_catalog;
REVOKE ALL ON FUNCTION public.jcn_bump_cashier_revision() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.jcn_variant_allocation_draft_v1(p_product_id uuid, p_actor_id uuid, p_expected jsonb, p_revision bigint, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
 v_product public.products%ROWTYPE;
 v_config public.jcn_product_variant_config%ROWTYPE;
 v_snapshot jsonb;
 v_rows jsonb;
 v_revision bigint := 0;
 v_stale boolean := false;
BEGIN
 PERFORM 1 FROM public.admin_users
 WHERE id=p_actor_id AND lower(trim(role)) IN ('admin','inventory_staff')
 AND lower(trim(status))='active' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unauthorized inventory actor' USING ERRCODE='42501'; END IF;

 SELECT * INTO v_product FROM public.products WHERE id=p_product_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Product not found' USING ERRCODE='P0002'; END IF;

 v_snapshot := jsonb_build_object('sizes',v_product.sizes,'colors',v_product.colors,'quantity',v_product.quantity);
 SELECT * INTO v_config FROM public.jcn_product_variant_config WHERE product_id=p_product_id FOR UPDATE;
 IF FOUND THEN
   IF v_config.inventory_mode IS DISTINCT FROM 'legacy' THEN
     RAISE EXCEPTION 'Active inventory cannot be edited as a draft' USING ERRCODE='22023';
   END IF;
   v_revision := v_config.revision;
   v_stale := v_config.source_snapshot IS DISTINCT FROM v_snapshot;
 END IF;

 IF p_rows IS NULL THEN
   SELECT coalesce(jsonb_agg(jsonb_build_object('size',size,'color',color,'quantity',quantity) ORDER BY size,color),'[]'::jsonb)
   INTO v_rows FROM public.jcn_product_variant_stock WHERE product_id=p_product_id;
   RETURN jsonb_build_object('snapshot',v_snapshot,'revision',v_revision,'stale',v_stale,'rows',CASE WHEN v_stale THEN '[]'::jsonb ELSE v_rows END,'mode','legacy');
 END IF;

 IF p_expected IS DISTINCT FROM v_snapshot OR p_revision IS DISTINCT FROM v_revision THEN
   RAISE EXCEPTION 'Stock or allocation changed; reload product' USING ERRCODE='40001';
 END IF;
 IF jsonb_typeof(v_product.sizes) IS DISTINCT FROM 'array' OR coalesce(cardinality(v_product.colors),0)=0 OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
   RAISE EXCEPTION 'Invalid product or allocation' USING ERRCODE='22023';
 END IF;
 IF jsonb_array_length(v_product.sizes)=0 OR jsonb_array_length(p_rows)>500 OR
 jsonb_array_length(p_rows) <> jsonb_array_length(v_product.sizes)*cardinality(v_product.colors) THEN
   RAISE EXCEPTION 'Incomplete allocation' USING ERRCODE='22023';
 END IF;
 IF EXISTS (
 SELECT 1 FROM jsonb_array_elements(v_product.sizes) s
 WHERE coalesce(s->>'size','') !~ '^[A-Z0-9_-]{1,16}$'
 OR coalesce(s->>'qty','') !~ '^[0-9]{1,10}$'
 OR (s->>'qty')::numeric > 2147483647
 ) OR EXISTS (SELECT 1 FROM unnest(v_product.colors) c WHERE c IS NULL OR char_length(c) NOT BETWEEN 1 AND 100 OR c<>btrim(c))
 OR (SELECT count(DISTINCT s->>'size') FROM jsonb_array_elements(v_product.sizes) s) <> jsonb_array_length(v_product.sizes)
 OR (SELECT count(DISTINCT lower(c)) FROM unnest(v_product.colors) c) <> cardinality(v_product.colors)
 OR v_product.quantity IS DISTINCT FROM (SELECT sum((s->>'qty')::bigint) FROM jsonb_array_elements(v_product.sizes) s) THEN
   RAISE EXCEPTION 'Existing stock requires reconciliation' USING ERRCODE='22023';
 END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) r
 WHERE jsonb_typeof(r) IS DISTINCT FROM 'object'
 OR jsonb_typeof(r->'quantity') IS DISTINCT FROM 'number'
 OR coalesce(r->>'quantity','') !~ '^[0-9]{1,10}$'
 OR (r->>'quantity')::numeric > 2147483647
 OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_product.sizes) s WHERE s->>'size'=r->>'size')
 OR NOT coalesce((r->>'color')=ANY(v_product.colors),false))
 OR (SELECT count(DISTINCT (r->>'size',r->>'color')) FROM jsonb_array_elements(p_rows) r) <> jsonb_array_length(p_rows) THEN
   RAISE EXCEPTION 'Invalid or duplicate variants' USING ERRCODE='22023';
 END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_product.sizes) s
 WHERE (s->>'qty')::bigint <> (SELECT coalesce(sum((r->>'quantity')::bigint),0) FROM jsonb_array_elements(p_rows) r WHERE r->>'size'=s->>'size')) THEN
   RAISE EXCEPTION 'Allocation must match existing size stock' USING ERRCODE='22023';
 END IF;
 INSERT INTO public.jcn_product_variant_config(product_id,revision,source_snapshot)
 VALUES(p_product_id,v_revision+1,v_snapshot)
 ON CONFLICT(product_id) DO UPDATE SET revision=excluded.revision,source_snapshot=excluded.source_snapshot,updated_at=now();
 DELETE FROM public.jcn_product_variant_stock WHERE product_id=p_product_id;
 INSERT INTO public.jcn_product_variant_stock(product_id,size,color,quantity)
 SELECT p_product_id,r->>'size',r->>'color',(r->>'quantity')::integer FROM jsonb_array_elements(p_rows) r;
 RETURN jsonb_build_object('snapshot',v_snapshot,'revision',v_revision+1,'stale',false,'rows',p_rows,'mode','legacy');
END
$function$;
REVOKE ALL ON FUNCTION public.jcn_variant_allocation_draft_v1(uuid,uuid,jsonb,bigint,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_variant_allocation_draft_v1(uuid,uuid,jsonb,bigint,jsonb) TO service_role;
