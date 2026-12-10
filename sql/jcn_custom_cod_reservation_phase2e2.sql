DO $patch$
DECLARE
 v_id regprocedure := 'public.jcn_studio_v2_create_cod_order_v1(uuid,uuid,integer,uuid,jsonb,jsonb)'::regprocedure;
 v_def text;
 v_marker text := '  /* 14. BIND APPROVED DESIGN TO ORDER */';
 v_insert text := $body$  INSERT INTO jcn_order_private.stock_reservations
    (order_id,customer_id,request_id,fingerprint,items,payment_expires_at)
  SELECT v_order.id,p_customer_id,p_request_id,
    'studio-v2:' || p_review_id::text || ':' || p_version::text,
    jsonb_agg(jsonb_strip_nulls(to_jsonb(r)) ORDER BY r.product_id,r.size,r.color),
    NULL
  FROM (
    SELECT (x->>'product_id')::uuid AS product_id,
      x->>'size' AS size,
      CASE WHEN x->>'jcn_stock_mode'='variant' THEN lower(x->>'color') END AS color,
      CASE WHEN x->>'jcn_stock_mode'='variant' THEN 'variant' END AS jcn_stock_mode,
      sum((x->>'quantity')::integer)::integer AS quantity
    FROM jsonb_array_elements(v_order.inventory_items) x
    GROUP BY 1,2,3,4
  ) r;

  UPDATE public.orders SET stock_reserved_at=statement_timestamp()
    WHERE id=v_order.id RETURNING * INTO v_order;

$body$;
 v_old text := 'SELECT jsonb_agg(x - ''title'' ORDER BY (x - ''title'')::text)';
 v_new text := 'SELECT jsonb_agg(x - ''title'' - ''jcn_stock_mode'' ORDER BY (x - ''title'' - ''jcn_stock_mode'')::text)';
BEGIN
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=v_id) IS DISTINCT FROM '7e477b6a281b3d2245a86accba31aafd' THEN
   RAISE EXCEPTION 'Customized checkout fingerprint mismatch';
 END IF;
 v_def:=pg_get_functiondef(v_id);
 IF (length(v_def)-length(replace(v_def,v_marker,'')))/length(v_marker)<>1
 OR (length(v_def)-length(replace(v_def,v_old,'')))/length(v_old)<>2 THEN
   RAISE EXCEPTION 'Customized checkout anchor mismatch';
 END IF;
 v_def:=replace(v_def,v_old,v_new);
 EXECUTE replace(v_def,v_marker,v_insert||v_marker);
END
$patch$;
