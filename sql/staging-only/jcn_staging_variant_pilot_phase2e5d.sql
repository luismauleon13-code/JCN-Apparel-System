DO $activate$
DECLARE
 p public.products%ROWTYPE;
 actor uuid;
 snap jsonb;
 allocation jsonb;
 r jsonb;
BEGIN
 SELECT * INTO STRICT p
 FROM public.products
 WHERE id='05b19409-2c8c-421a-8446-6019ff531023'::uuid
 AND title='D5 Synthetic Classic Regular'
 FOR UPDATE;

 IF p.quantity<>16
 OR p.colors IS DISTINCT FROM ARRAY['Black','White']::text[]
 OR p.sizes IS DISTINCT FROM
 '[{"qty":8,"size":"M","width":20,"length":26},{"qty":8,"size":"L","width":22,"length":28}]'::jsonb
 OR EXISTS(
   SELECT 1 FROM public.jcn_product_variant_config
 )
 OR EXISTS(
   SELECT 1
   FROM jcn_order_private.stock_reservations r
   WHERE r.ended_at IS NULL
   AND EXISTS(
     SELECT 1
     FROM jsonb_array_elements(r.items) x
     WHERE x->>'product_id'=p.id::text
   )
 )
 OR EXISTS(
   SELECT 1
   FROM public.orders o
   WHERE lower(trim(coalesce(o.status,'')))
   NOT IN ('completed','cancelled','canceled')
   AND EXISTS(
     SELECT 1
     FROM jsonb_array_elements(
       CASE WHEN jsonb_typeof(o.inventory_items)='array'
       THEN o.inventory_items ELSE '[]'::jsonb END
     ) x
     WHERE x->>'product_id'=p.id::text
   )
 )
 THEN
   RAISE EXCEPTION 'Staging fixture is not eligible for activation';
 END IF;

 SELECT id INTO actor
 FROM public.admin_users
 WHERE lower(trim(status))='active'
 AND lower(trim(role)) IN ('admin','inventory_staff')
 ORDER BY id
 LIMIT 1;

 IF actor IS NULL THEN
   RAISE EXCEPTION 'No authorized staging actor';
 END IF;

 snap:=jsonb_build_object(
   'sizes',p.sizes,
   'colors',p.colors,
   'quantity',p.quantity
 );

 allocation:='[
   {"size":"M","color":"Black","quantity":5},
   {"size":"M","color":"White","quantity":3},
   {"size":"L","color":"Black","quantity":0},
   {"size":"L","color":"White","quantity":8}
 ]'::jsonb;

 r:=public.jcn_variant_allocation_draft_v1(
   p.id,actor,snap,0,allocation
 );

 IF (r->>'revision')::bigint IS DISTINCT FROM 1 THEN
   RAISE EXCEPTION 'Draft allocation failed';
 END IF;

 ALTER TABLE public.jcn_product_variant_config
 DROP CONSTRAINT jcn_variant_config_legacy_only;

 ALTER TABLE public.jcn_product_variant_config
 ADD CONSTRAINT jcn_variant_config_staging_pilot_only
 CHECK(
   inventory_mode='legacy'
   OR (
     inventory_mode='variant'
     AND product_id='05b19409-2c8c-421a-8446-6019ff531023'::uuid
   )
 );

 UPDATE public.jcn_product_variant_config
 SET inventory_mode='variant',
 revision=revision+1,
 updated_at=now()
 WHERE product_id=p.id;
END
$activate$;