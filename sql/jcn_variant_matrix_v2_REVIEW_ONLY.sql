-- Review only. Run once on the verified MAIN baseline, never as an automatic startup task.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.jcn_product_variant_config IN SHARE ROW EXCLUSIVE MODE;
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.jcn_product_variant_config'::regclass
   AND conname='jcn_variant_config_scoped_mode_v1' AND convalidated AND pg_get_constraintdef(oid)=$scope$CHECK (((inventory_mode = 'legacy'::text) OR ((inventory_mode = 'variant'::text) AND (product_id = 'fe307f6f-01ca-46ad-a7a1-5e942c9ad391'::uuid))))$scope$)
 OR (SELECT count(*) FROM pg_trigger WHERE tgrelid IN ('public.products'::regclass,
   'public.jcn_product_variant_stock'::regclass,'public.jcn_product_variant_config'::regclass)
   AND tgname IN ('jcn_active_product_integrity_v1','jcn_active_stock_integrity_v1','jcn_active_config_integrity_v1')
   AND tgdeferrable AND tginitdeferred AND tgenabled='O')<>3
 OR to_regprocedure('public.jcn_variant_apply_checkout_v1(uuid,jsonb,jsonb,integer)') IS NULL
 OR to_regprocedure('public.jcn_variant_apply_restock_v1(uuid,jsonb,jsonb,integer)') IS NULL
 OR to_regprocedure('public.jcn_variant_adjust_v1(uuid,uuid,text,text,text,integer,bigint,integer,text)') IS NULL
 OR to_regprocedure('public.jcn_variant_allocation_draft_v1(uuid,uuid,jsonb,bigint,jsonb)') IS NULL
 OR to_regprocedure('public.jcn_active_variant_catalog_v1()') IS NULL
 THEN RAISE EXCEPTION 'Unexpected pilot scope or missing inventory prerequisites'; END IF;
END $$;

-- Keep a product allowlist outside the Data API. Direct mode flips are never sufficient.
CREATE TABLE jcn_order_private.variant_approval_v2 (
 product_id uuid PRIMARY KEY REFERENCES public.products(id) ON DELETE RESTRICT,
 source text NOT NULL CHECK(source IN ('pilot','new','reviewed')),
 approved_at timestamptz NOT NULL DEFAULT now(), actor uuid, evidence text
);
REVOKE ALL ON jcn_order_private.variant_approval_v2 FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE jcn_order_private.variant_approval_v2 ENABLE ROW LEVEL SECURITY;
INSERT INTO jcn_order_private.variant_approval_v2(product_id,source)
 SELECT product_id,'pilot' FROM public.jcn_product_variant_config WHERE inventory_mode='variant';
DO $$ DECLARE k uuid; BEGIN
 FOR k IN SELECT product_id FROM jcn_order_private.variant_approval_v2 LOOP
   PERFORM jcn_order_private.assert_active_variant_integrity_v1(k);
 END LOOP;
END $$;
CREATE FUNCTION jcn_order_private.require_variant_approval_v2() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NEW.inventory_mode='variant' AND NOT EXISTS(
   SELECT 1 FROM jcn_order_private.variant_approval_v2 WHERE product_id=NEW.product_id)
 THEN RAISE EXCEPTION 'Product not approved for exact stock' USING ERRCODE='55000'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION jcn_order_private.require_variant_approval_v2() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER jcn_variant_approval_v2 BEFORE INSERT OR UPDATE OF product_id,inventory_mode
 ON public.jcn_product_variant_config FOR EACH ROW EXECUTE FUNCTION jcn_order_private.require_variant_approval_v2();
ALTER TABLE public.jcn_product_variant_config
 ADD CONSTRAINT jcn_variant_config_mode_v2 CHECK (inventory_mode IN ('legacy','variant')),
 DROP CONSTRAINT jcn_variant_config_scoped_mode_v1;

-- DBA only. No API grant. Review the exact rows, revision, size totals and physical counts first.
CREATE FUNCTION jcn_order_private.approve_variant_v2(p_id uuid,p_revision bigint,p_snapshot jsonb,p_rows jsonb,p_evidence text)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE p public.products%ROWTYPE; c public.jcn_product_variant_config%ROWTYPE; actual jsonb;
BEGIN
 SELECT * INTO STRICT p FROM public.products WHERE id=p_id FOR UPDATE;
 SELECT * INTO STRICT c FROM public.jcn_product_variant_config WHERE product_id=p_id FOR UPDATE;
 SELECT jsonb_agg(jsonb_build_object('size',size,'color',color,'quantity',quantity) ORDER BY size,color)
 INTO actual FROM public.jcn_product_variant_stock WHERE product_id=p_id;
 IF c.inventory_mode IS DISTINCT FROM 'legacy' OR c.revision IS DISTINCT FROM p_revision
 OR c.source_snapshot IS DISTINCT FROM jsonb_build_object('sizes',p.sizes,'colors',p.colors,'quantity',p.quantity)
 OR c.source_snapshot IS DISTINCT FROM p_snapshot OR actual IS NULL OR actual IS DISTINCT FROM p_rows
 OR nullif(btrim(p_evidence),'') IS NULL OR EXISTS(
   SELECT 1 FROM jcn_order_private.stock_reservations r, jsonb_array_elements(r.items) item
   WHERE r.ended_at IS NULL AND (item->>'product_id')::uuid=p_id)
 THEN RAISE EXCEPTION 'Stock, approval or reservations require reconciliation' USING ERRCODE='55000'; END IF;
 INSERT INTO jcn_order_private.variant_approval_v2(product_id,source,evidence) VALUES(p_id,'reviewed',p_evidence);
 UPDATE public.jcn_product_variant_config SET inventory_mode='variant',revision=revision+1,updated_at=now()
 WHERE product_id=p_id;
 PERFORM jcn_order_private.assert_active_variant_integrity_v1(p_id);
END $$;
REVOKE ALL ON FUNCTION jcn_order_private.approve_variant_v2(uuid,bigint,jsonb,jsonb,text) FROM PUBLIC,anon,authenticated,service_role;

-- Preserve stale evidence before a verified physical recount. No automatic redistribution.
CREATE TABLE jcn_order_private.variant_recount_v2 (
 product_id uuid NOT NULL, prior_revision bigint NOT NULL, actor uuid NOT NULL,
 previous_snapshot jsonb, previous_rows jsonb NOT NULL, live_snapshot jsonb NOT NULL,
 corrected_rows jsonb NOT NULL, reason text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(product_id,prior_revision)
);
ALTER TABLE jcn_order_private.variant_recount_v2 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON jcn_order_private.variant_recount_v2 FROM PUBLIC,anon,authenticated,service_role;

-- One server-only entry point. No product identifier is accepted on create.
CREATE FUNCTION public.jcn_variant_matrix_v2(p_action text,p_actor_id uuid,p_product_id uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
 p public.products%ROWTYPE; c public.jcn_product_variant_config%ROWTYPE;
 meta jsonb:=p_payload->'product'; cells jsonb:=p_payload->'rows'; incoming jsonb;
 snap jsonb; saved jsonb; is_stale boolean; sizes_next jsonb; colors_next text[];
 total integer; creating boolean:=p_action='create'; reason text:=btrim(p_payload->>'reason');
BEGIN
 PERFORM 1 FROM public.admin_users WHERE id=p_actor_id AND lower(trim(role)) IN ('admin','inventory_staff')
 AND lower(trim(status))='active' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Inventory permission required' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.jcn_product_variant_config'::regclass
   AND tgname='jcn_variant_approval_v2' AND tgenabled='O') THEN
   RAISE EXCEPTION 'Approval guard missing' USING ERRCODE='55000'; END IF;
 IF p_action='ready' THEN RETURN '{"ready":true}'::jsonb; END IF;
 IF p_action IS NULL OR p_action NOT IN ('create','edit','read') OR creating<>(p_product_id IS NULL)
 THEN RAISE EXCEPTION 'Invalid matrix request' USING ERRCODE='22023'; END IF;
 IF NOT creating THEN
   SELECT * INTO STRICT p FROM public.products WHERE id=p_product_id FOR UPDATE;
   SELECT * INTO c FROM public.jcn_product_variant_config WHERE product_id=p_product_id FOR UPDATE;
   snap:=jsonb_build_object('sizes',p.sizes,'colors',p.colors,'quantity',p.quantity);
   is_stale:=c.product_id IS NOT NULL AND c.source_snapshot IS DISTINCT FROM snap;
   IF c.inventory_mode='variant' THEN PERFORM jcn_order_private.assert_active_variant_integrity_v1(p.id); END IF;
   SELECT coalesce(jsonb_agg(jsonb_build_object('size',size,'color',color,'quantity',quantity)
    ORDER BY size,color),'[]'::jsonb) INTO saved FROM public.jcn_product_variant_stock WHERE product_id=p.id;
   IF p_action='read' THEN
     RETURN jsonb_build_object('mode',coalesce(c.inventory_mode,'legacy'),'revision',coalesce(c.revision,0),
       'snapshot',snap,'rows',saved,'stale',is_stale);
   END IF;
   IF is_stale IS DISTINCT FROM (p_payload->'recount' IS NOT DISTINCT FROM 'true'::jsonb)
      OR p_payload->'snapshot' IS DISTINCT FROM snap
      OR (p_payload->>'revision')::bigint IS DISTINCT FROM coalesce(c.revision,0)
      OR p_payload->>'mode' IS DISTINCT FROM coalesce(c.inventory_mode,'legacy')
   THEN RAISE EXCEPTION 'Reload and reconcile inventory' USING ERRCODE='40001'; END IF;
 END IF;
 incoming:=meta->'sizes';
 IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_typeof(incoming) IS DISTINCT FROM 'array'
 OR jsonb_typeof(meta->'colors') IS DISTINCT FROM 'array' THEN
   RAISE EXCEPTION 'Missing matrix' USING ERRCODE='22023'; END IF;
 colors_next:=ARRAY(SELECT jsonb_array_elements_text(meta->'colors'));
 IF jsonb_array_length(cells) NOT BETWEEN 1 AND 500
 OR jsonb_array_length(cells)<>jsonb_array_length(incoming)*cardinality(colors_next)
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(incoming) s WHERE coalesce(s->>'size','') !~ '^[A-Z0-9_-]{1,16}$')
 OR (SELECT count(DISTINCT s->>'size') FROM jsonb_array_elements(incoming)s)<>jsonb_array_length(incoming)
 OR EXISTS(SELECT 1 FROM unnest(colors_next) col WHERE col IS NULL OR col<>btrim(col) OR length(col) NOT BETWEEN 1 AND 100)
 OR (SELECT count(DISTINCT lower(col)) FROM unnest(colors_next) col)<>cardinality(colors_next)
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(cells) r WHERE jsonb_typeof(r->'quantity') IS DISTINCT FROM 'number'
   OR coalesce(r->>'quantity','') !~ '^[0-9]{1,10}$'
   OR NOT coalesce((r->>'color')=ANY(colors_next),false)
   OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(incoming)s WHERE s->>'size'=r->>'size'))
 OR (SELECT count(DISTINCT (r->>'size',r->>'color')) FROM jsonb_array_elements(cells) r)<>jsonb_array_length(cells)
 THEN RAISE EXCEPTION 'Incomplete or invalid stock' USING ERRCODE='22023'; END IF;
 SELECT sum((r->>'quantity')::bigint)::integer INTO total FROM jsonb_array_elements(cells)r;
 SELECT jsonb_agg(s || jsonb_build_object('qty',(SELECT sum((r->>'quantity')::integer)
   FROM jsonb_array_elements(cells) r WHERE r->>'size'=s->>'size')) ORDER BY n)
 INTO sizes_next FROM jsonb_array_elements(incoming) WITH ORDINALITY a(s,n);
 IF is_stale THEN
   IF c.inventory_mode IS DISTINCT FROM 'legacy' OR coalesce(length(reason),0) NOT BETWEEN 1 AND 300
      OR p_payload->'previousRows' IS DISTINCT FROM saved
      OR cardinality(colors_next)<>cardinality(p.colors) OR jsonb_array_length(sizes_next)<>jsonb_array_length(p.sizes)
   THEN RAISE EXCEPTION 'A verified recount of this draft is required' USING ERRCODE='22023'; END IF;
   INSERT INTO jcn_order_private.variant_recount_v2(product_id,prior_revision,actor,previous_snapshot,
     previous_rows,live_snapshot,corrected_rows,reason)
   VALUES(p.id,c.revision,p_actor_id,c.source_snapshot,saved,snap,cells,reason);
 END IF;
 IF creating THEN
   INSERT INTO public.products(title,description,price,weight_grams,category,quantity,product_image,colors,garment_specs,sizes)
   VALUES(meta->>'title',meta->>'description',(meta->>'price')::numeric,(meta->>'weight_grams')::int,
     meta->>'category',total,meta->>'product_image',colors_next,coalesce(meta->'garment_specs','{}'),sizes_next)
   RETURNING * INTO p;
 ELSE
   IF NOT colors_next @> p.colors OR EXISTS(SELECT 1 FROM jsonb_array_elements(p.sizes) old_size
    WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(sizes_next) s WHERE s->>'size'=old_size->>'size'
     AND (c.inventory_mode='variant' OR (s->>'qty')::int=(old_size->>'qty')::int)))
   THEN RAISE EXCEPTION 'Do not drop variants or rewrite existing legacy totals' USING ERRCODE='22023'; END IF;
   IF c.inventory_mode='variant' THEN
     IF EXISTS(SELECT 1 FROM public.jcn_product_variant_stock v JOIN jsonb_array_elements(cells) r
       ON v.size=r->>'size' AND v.color=r->>'color' WHERE v.product_id=p.id AND v.quantity<>(r->>'quantity')::int)
       AND coalesce(length(reason),0) NOT BETWEEN 1 AND 300
     THEN RAISE EXCEPTION 'Stock change reason required' USING ERRCODE='22023'; END IF;
     PERFORM set_config('jcn.stock_reason',coalesce(nullif(reason,''),'New size or color'),true);
     PERFORM set_config('jcn.stock_actor',p_actor_id::text,true);
     INSERT INTO public.jcn_product_variant_stock AS v(product_id,size,color,quantity)
       SELECT p.id,r->>'size',r->>'color',(r->>'quantity')::int FROM jsonb_array_elements(cells) r
       ON CONFLICT(product_id,size,color) DO UPDATE SET quantity=excluded.quantity,updated_at=now()
       WHERE v.quantity IS DISTINCT FROM excluded.quantity;
   END IF;
   UPDATE public.products SET
     title=coalesce(meta->>'title',title),description=coalesce(meta->>'description',description),
     price=coalesce((meta->>'price')::numeric,price),category=coalesce(meta->>'category',category),
     weight_grams=coalesce((meta->>'weight_grams')::int,weight_grams),product_image=coalesce(meta->>'product_image',product_image),
     garment_specs=coalesce(meta->'garment_specs',garment_specs),sizes=sizes_next,colors=colors_next,quantity=total
   WHERE id=p_product_id RETURNING * INTO p;
 END IF;
 snap:=jsonb_build_object('sizes',p.sizes,'colors',p.colors,'quantity',p.quantity);
 IF creating OR c.inventory_mode IS DISTINCT FROM 'variant' THEN
   PERFORM public.jcn_variant_allocation_draft_v1(p.id,p_actor_id,snap,coalesce(c.revision,0),cells);
   IF creating THEN
     INSERT INTO jcn_order_private.variant_approval_v2(product_id,source,actor) VALUES(p.id,'new',p_actor_id);
     UPDATE public.jcn_product_variant_config SET inventory_mode='variant' WHERE product_id=p.id;
   END IF;
 ELSE
   UPDATE public.jcn_product_variant_config SET revision=revision+1,source_snapshot=snap,updated_at=now()
     WHERE product_id=p.id;
 END IF;
 SELECT * INTO STRICT c FROM public.jcn_product_variant_config WHERE product_id=p.id;
 IF c.inventory_mode='variant' THEN PERFORM jcn_order_private.assert_active_variant_integrity_v1(p.id); END IF;
 RETURN jsonb_build_object('product',to_jsonb(p),'mode',c.inventory_mode,'revision',c.revision);
END $$;
REVOKE ALL ON FUNCTION public.jcn_variant_matrix_v2(text,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_variant_matrix_v2(text,uuid,uuid,jsonb) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
