CREATE FUNCTION public.jcn_variant_adjust_v1(
 p_product_id uuid,p_actor_id uuid,p_size text,p_color text,
 p_mode text,p_amount integer,p_revision bigint,p_expected integer,p_reason text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE
 p public.products%ROWTYPE;
 c public.jcn_product_variant_config%ROWTYPE;
 v_before integer; v_after bigint; v_total bigint; v_sizes jsonb;
BEGIN
 PERFORM 1 FROM public.admin_users WHERE id=p_actor_id AND lower(trim(status))='active'
 AND lower(trim(role)) IN ('admin','inventory_staff') FOR SHARE;

 IF NOT FOUND THEN
   RAISE EXCEPTION 'Unauthorized inventory actor' USING ERRCODE='42501';
 END IF;

 IF p_mode IS NULL OR p_mode NOT IN ('add','remove','set')
 OR p_amount IS NULL OR p_amount NOT BETWEEN 0 AND 1000000
 OR (p_mode<>'set' AND p_amount=0)
 OR p_expected IS NULL OR p_expected<0 OR p_revision IS NULL
 OR coalesce(length(trim(p_reason)),0) NOT BETWEEN 1 AND 300
 THEN
   RAISE EXCEPTION 'Invalid adjustment' USING ERRCODE='22023';
 END IF;

 SELECT * INTO STRICT p
 FROM public.products
 WHERE id=p_product_id FOR UPDATE;

 SELECT * INTO c
 FROM public.jcn_product_variant_config
 WHERE product_id=p_product_id FOR UPDATE;

 IF NOT FOUND OR c.inventory_mode<>'variant' THEN
   RAISE EXCEPTION 'Exact inventory is not active' USING ERRCODE='22023';
 END IF;

 IF c.revision IS DISTINCT FROM p_revision THEN
   RAISE EXCEPTION 'Stock revision changed' USING ERRCODE='40001';
 END IF;

 IF c.source_snapshot IS DISTINCT FROM
 jsonb_build_object('sizes',p.sizes,'colors',p.colors,'quantity',p.quantity)
 OR jsonb_typeof(p.sizes) IS DISTINCT FROM 'array'
 OR coalesce(cardinality(p.colors),0)=0
 OR (
   SELECT count(*)
   FROM public.jcn_product_variant_stock
   WHERE product_id=p.id
 )<>jsonb_array_length(p.sizes)*cardinality(p.colors)
 OR EXISTS (
   SELECT 1
   FROM public.jcn_product_variant_stock v
   WHERE v.product_id=p.id
   AND (
     NOT coalesce(v.color=ANY(p.colors),false)
     OR NOT EXISTS(
       SELECT 1
       FROM jsonb_array_elements(p.sizes) s
       WHERE s->>'size'=v.size
     )
   )
 )
 OR EXISTS (
   SELECT 1
   FROM jsonb_array_elements(p.sizes) s
   WHERE (s->>'qty')::bigint IS DISTINCT FROM (
     SELECT coalesce(sum(v.quantity),0)
     FROM public.jcn_product_variant_stock v
     WHERE v.product_id=p.id AND v.size=s->>'size'
   )
 )
 OR p.quantity IS DISTINCT FROM (
   SELECT sum(v.quantity)
   FROM public.jcn_product_variant_stock v
   WHERE v.product_id=p.id
 )
 THEN
   RAISE EXCEPTION 'Variant stock requires reconciliation' USING ERRCODE='22023';
 END IF;

 SELECT quantity INTO v_before
 FROM public.jcn_product_variant_stock
 WHERE product_id=p.id AND size=p_size AND color=p_color;

 IF NOT FOUND THEN
   RAISE EXCEPTION 'Unknown variant' USING ERRCODE='22023';
 END IF;

 IF v_before<>p_expected THEN
   RAISE EXCEPTION 'Stock changed' USING ERRCODE='40001';
 END IF;

 v_after:=CASE p_mode
   WHEN 'set' THEN p_amount
   WHEN 'add' THEN v_before::bigint+p_amount
   ELSE v_before::bigint-p_amount
 END;

 v_total:=p.quantity::bigint+v_after-v_before;

 IF v_after NOT BETWEEN 0 AND 2147483647
 OR v_total NOT BETWEEN 0 AND 2147483647
 OR v_after=v_before
 THEN
   RAISE EXCEPTION 'Invalid resulting stock' USING ERRCODE='22023';
 END IF;

 PERFORM set_config('jcn.stock_reason',trim(p_reason),true);
 PERFORM set_config('jcn.stock_actor',p_actor_id::text,true);

 UPDATE public.jcn_product_variant_stock
 SET quantity=v_after::integer,updated_at=now()
 WHERE product_id=p.id AND size=p_size AND color=p_color;

 SELECT jsonb_agg(
   jsonb_set(
     s,'{qty}',
     to_jsonb((
       SELECT sum(v.quantity)::integer
       FROM public.jcn_product_variant_stock v
       WHERE v.product_id=p.id AND v.size=s->>'size'
     ))
   ) ORDER BY n
 )
 INTO v_sizes
 FROM jsonb_array_elements(p.sizes)
 WITH ORDINALITY AS a(s,n);

 UPDATE public.products
 SET sizes=v_sizes,quantity=v_total::integer
 WHERE id=p.id;

 UPDATE public.jcn_product_variant_config
 SET revision=revision+1,
 updated_at=now(),
 source_snapshot=jsonb_build_object(
   'sizes',v_sizes,
   'colors',p.colors,
   'quantity',v_total::integer
 )
 WHERE product_id=p.id;

 RETURN jsonb_build_object(
   'success',true,
   'before',v_before,
   'after',v_after,
   'quantity',v_total,
   'revision',p_revision+1
 );
END
$fn$;

REVOKE ALL ON FUNCTION
public.jcn_variant_adjust_v1(uuid,uuid,text,text,text,integer,bigint,integer,text)
FROM PUBLIC,anon,authenticated;

GRANT EXECUTE ON FUNCTION
public.jcn_variant_adjust_v1(uuid,uuid,text,text,text,integer,bigint,integer,text)
TO service_role;

DO $patch$
DECLARE
 f regprocedure:='public.jcn_inventory_adjust(text,text,text,integer,integer,text,text)'::regprocedure;
 d text;
 a text:=' if not found then raise exception ''Product not found''; end if;';
 b text:=$body$
 if exists(select 1 from public.jcn_product_variant_config where product_id=prod.id and inventory_mode='variant') then
   raise exception 'Use exact size and color adjustment' using errcode='22023';
 end if;$body$;
BEGIN

 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f)
 IS DISTINCT FROM '3889b88c6f98601c5a2f584e9f35e1f0'
 THEN
   RAISE EXCEPTION 'Adjustment fingerprint mismatch';
 END IF;

 d:=pg_get_functiondef(f);

 IF (length(d)-length(replace(d,a,'')))/length(a)<>1 THEN
   RAISE EXCEPTION 'Adjustment anchor mismatch';
 END IF;

 EXECUTE replace(d,a,a||b);

END
$patch$;
