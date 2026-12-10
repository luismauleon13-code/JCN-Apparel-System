CREATE FUNCTION public.jcn_guard_variant_product_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path=''
AS $fn$
BEGIN

 IF NOT EXISTS(
   SELECT 1
   FROM public.jcn_product_variant_config c
   WHERE c.product_id=OLD.id
   AND c.inventory_mode='variant'
 ) THEN
   RETURN NEW;
 END IF;

 IF NEW.colors IS DISTINCT FROM OLD.colors OR
 (
   SELECT jsonb_agg(s-'qty' ORDER BY n)
   FROM jsonb_array_elements(NEW.sizes)
   WITH ORDINALITY a(s,n)
 ) IS DISTINCT FROM
 (
   SELECT jsonb_agg(s-'qty' ORDER BY n)
   FROM jsonb_array_elements(OLD.sizes)
   WITH ORDINALITY a(s,n)
 )
 THEN
   RAISE EXCEPTION
   'Active variant product configuration is locked'
   USING ERRCODE='22023';
 END IF;

 IF jsonb_typeof(NEW.sizes) IS DISTINCT FROM 'array'
 OR (
   SELECT count(*)
   FROM public.jcn_product_variant_stock v
   WHERE v.product_id=OLD.id
 )<>jsonb_array_length(NEW.sizes)*cardinality(NEW.colors)
 OR EXISTS(
   SELECT 1
   FROM public.jcn_product_variant_stock v
   WHERE v.product_id=OLD.id
   AND (
     NOT coalesce(v.color=ANY(NEW.colors),false)
     OR NOT EXISTS(
       SELECT 1
       FROM jsonb_array_elements(NEW.sizes) s
       WHERE s->>'size'=v.size
     )
   )
 )
 OR EXISTS(
   SELECT 1
   FROM jsonb_array_elements(NEW.sizes) s
   WHERE (s->>'qty')::bigint IS DISTINCT FROM (
     SELECT coalesce(sum(v.quantity),0)
     FROM public.jcn_product_variant_stock v
     WHERE v.product_id=OLD.id
     AND v.size=s->>'size'
   )
 )
 OR NEW.quantity IS DISTINCT FROM (
   SELECT sum(v.quantity)
   FROM public.jcn_product_variant_stock v
   WHERE v.product_id=OLD.id
 )
 THEN
   RAISE EXCEPTION
   'Use atomic variant inventory operations'
   USING ERRCODE='22023';
 END IF;

 RETURN NEW;

END
$fn$;

REVOKE ALL ON FUNCTION
public.jcn_guard_variant_product_v1()
FROM PUBLIC,anon,authenticated;

GRANT EXECUTE ON FUNCTION
public.jcn_guard_variant_product_v1()
TO service_role;

CREATE TRIGGER jcn_guard_variant_product_v1
BEFORE UPDATE OF sizes,colors,quantity
ON public.products
FOR EACH ROW
EXECUTE FUNCTION public.jcn_guard_variant_product_v1();


CREATE FUNCTION public.jcn_active_variant_catalog_v1()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path=''
AS $fn$

 SELECT coalesce(
   jsonb_agg(
     jsonb_build_object(
       'product_id',p.id,
       'inventory_mode','variant',
       'revision',c.revision,
       'snapshot',jsonb_build_object(
         'sizes',p.sizes,
         'colors',p.colors,
         'quantity',p.quantity
       ),
       'variant_stock',(
         SELECT coalesce(
           jsonb_agg(
             jsonb_build_object(
               'size',v.size,
               'color',v.color,
               'quantity',v.quantity
             )
             ORDER BY v.size,v.color
           ),
           '[]'::jsonb
         )
         FROM public.jcn_product_variant_stock v
         WHERE v.product_id=p.id
       )
     )
     ORDER BY p.id
   ),
   '[]'::jsonb
 )
 FROM public.products p
 JOIN public.jcn_product_variant_config c
 ON c.product_id=p.id
 WHERE c.inventory_mode='variant';

$fn$;

REVOKE ALL ON FUNCTION
public.jcn_active_variant_catalog_v1()
FROM PUBLIC,anon,authenticated;

GRANT EXECUTE ON FUNCTION
public.jcn_active_variant_catalog_v1()
TO service_role;


DO $patch$
DECLARE

 f regprocedure:=
 'public.jcn_variant_allocation_draft_v1(uuid,uuid,jsonb,bigint,jsonb)'::regprocedure;

 d text;

 a text:='   v_revision := v_config.revision;';

 b text:=$body$   IF v_config.inventory_mode IS DISTINCT FROM 'legacy' THEN
     RAISE EXCEPTION 'Active inventory cannot be edited as a draft' USING ERRCODE='22023';
   END IF;
$body$;

BEGIN

 IF (
   SELECT md5(prosrc)
   FROM pg_proc
   WHERE oid=f
 ) IS DISTINCT FROM '3a4305a2355c54ce1bde783d719a0d16'
 THEN
   RAISE EXCEPTION 'Allocation fingerprint mismatch';
 END IF;

 d:=pg_get_functiondef(f);

 IF (length(d)-length(replace(d,a,'')))
 /length(a)<>1
 THEN
   RAISE EXCEPTION 'Allocation anchor mismatch';
 END IF;

 EXECUTE replace(d,a,b||a);

END
$patch$;
