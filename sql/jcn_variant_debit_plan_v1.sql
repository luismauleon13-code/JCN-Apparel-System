CREATE FUNCTION public.jcn_variant_debit_plan_v1(p_stock jsonb, p_items jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = '' AS $fn$
DECLARE
 v_row jsonb;
 v_result jsonb := '[]'::jsonb;
 v_requested bigint;
BEGIN
 IF jsonb_typeof(p_stock) IS DISTINCT FROM 'array' OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
   RAISE EXCEPTION 'Invalid variant stock or order items' USING ERRCODE='22023';
 END IF;
 IF jsonb_array_length(p_stock) NOT BETWEEN 1 AND 500 OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 200 THEN
   RAISE EXCEPTION 'Invalid variant or order item count' USING ERRCODE='22023';
 END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_stock) s
 WHERE jsonb_typeof(s) IS DISTINCT FROM 'object'
 OR coalesce(s->>'size','') !~ '^[A-Z0-9_-]{1,16}$'
 OR coalesce(char_length(s->>'color'),0) NOT BETWEEN 1 AND 100
 OR s->>'color' <> btrim(s->>'color')
 OR jsonb_typeof(s->'quantity') IS DISTINCT FROM 'number'
 OR coalesce(s->>'quantity','') !~ '^[0-9]{1,10}$'
 OR (s->>'quantity')::numeric > 2147483647)
 OR (SELECT count(DISTINCT (s->>'size',lower(s->>'color'))) FROM jsonb_array_elements(p_stock) s) <> jsonb_array_length(p_stock) THEN
   RAISE EXCEPTION 'Invalid or duplicate stock variant' USING ERRCODE='22023';
 END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) i
 WHERE jsonb_typeof(i) IS DISTINCT FROM 'object'
 OR coalesce(i->>'size','') !~ '^[A-Z0-9_-]{1,16}$'
 OR coalesce(char_length(i->>'color'),0) NOT BETWEEN 1 AND 100
 OR i->>'color' <> btrim(i->>'color')
 OR jsonb_typeof(i->'quantity') IS DISTINCT FROM 'number'
 OR coalesce(i->>'quantity','') !~ '^[1-9][0-9]{0,6}$'
 OR (i->>'quantity')::numeric > 1000000
 OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_stock) s
 WHERE s->>'size'=i->>'size' AND lower(s->>'color')=lower(i->>'color'))) THEN
   RAISE EXCEPTION 'Invalid or unconfigured order variant' USING ERRCODE='22023';
 END IF;
 FOR v_row IN SELECT value FROM jsonb_array_elements(p_stock) LOOP
   SELECT coalesce(sum((i->>'quantity')::bigint),0) INTO v_requested
   FROM jsonb_array_elements(p_items) i
   WHERE i->>'size'=v_row->>'size' AND lower(i->>'color')=lower(v_row->>'color');
   IF v_requested > (v_row->>'quantity')::bigint THEN
     RAISE EXCEPTION 'Insufficient stock for % / %',v_row->>'size',v_row->>'color' USING ERRCODE='22023';
   END IF;
   v_result := v_result || jsonb_build_array(
     jsonb_set(v_row,'{quantity}',to_jsonb((v_row->>'quantity')::bigint-v_requested)));
 END LOOP;
 RETURN v_result;
END
$fn$;
REVOKE ALL ON FUNCTION public.jcn_variant_debit_plan_v1(jsonb,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_variant_debit_plan_v1(jsonb,jsonb) TO service_role;
