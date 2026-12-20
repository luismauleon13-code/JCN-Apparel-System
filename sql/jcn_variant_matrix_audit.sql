-- Read-only. Keep results private. An unended reservation is a reconciliation blocker.
WITH counts AS (
  SELECT p.id, p.title, p.quantity, c.inventory_mode, c.revision,
         c.source_snapshot = jsonb_build_object('sizes',p.sizes,'colors',p.colors,'quantity',p.quantity) AS snapshot_matches,
         jsonb_array_length(p.sizes)*cardinality(p.colors) AS expected_cells,
         (SELECT count(*) FROM public.jcn_product_variant_stock v WHERE v.product_id=p.id) AS saved_cells,
         (SELECT sum(quantity) FROM public.jcn_product_variant_stock v WHERE v.product_id=p.id) AS saved_quantity,
         (SELECT count(*) FROM jsonb_array_elements(p.sizes) s CROSS JOIN unnest(p.colors) col
           WHERE NOT EXISTS (SELECT 1 FROM public.jcn_product_variant_stock v
                             WHERE v.product_id=p.id AND v.size=s->>'size' AND v.color=col AND v.quantity>=0)) AS missing_cells,
         (SELECT jsonb_agg(jsonb_build_object('size',s->>'size','live',s->'qty','allocated',q.total))
          FROM jsonb_array_elements(p.sizes) s
          CROSS JOIN LATERAL (SELECT sum(v.quantity) AS total FROM public.jcn_product_variant_stock v
                              WHERE v.product_id=p.id AND v.size=s->>'size') q
          WHERE (s->>'qty')::bigint IS DISTINCT FROM q.total) AS size_differences,
         (SELECT count(*) FROM jcn_order_private.stock_reservations r WHERE r.ended_at IS NULL
           AND EXISTS (SELECT 1 FROM jsonb_array_elements(r.items) item WHERE item->>'product_id'=p.id::text)) AS unended
  FROM public.products p LEFT JOIN public.jcn_product_variant_config c ON c.product_id=p.id
)
SELECT *, CASE
  WHEN inventory_mode IS NULL THEN 'Physical allocation required'
  WHEN NOT coalesce(snapshot_matches,false) OR saved_cells<>expected_cells OR missing_cells<>0
    OR size_differences IS NOT NULL OR saved_quantity IS DISTINCT FROM quantity THEN 'Reconcile before proceeding'
  WHEN inventory_mode='variant' THEN 'Active'
  WHEN unended>0 THEN 'Review open reservations'
  ELSE 'Requires physical verification and approval'
END AS next_step FROM counts ORDER BY title,id;
