-- JCN Studio V2 — Step 11C atomic bulk checkout draft.
-- Rollback-only. Creates and tests temporary definitions in a subtransaction.
-- No live payment, real order creation, or stock change is permitted here.
-- The plan table is the exact Step 11B dependency, not a second permanent ledger.
-- Before activation, combine with the complete Step 11B ledger and audit settlement,
-- service-role runtime privileges, cancellation, expiration, and all successful paths.

DO $dry$
DECLARE
  base regprocedure := 'public.jcn_studio_v2_create_cod_order_v1(uuid,uuid,integer,uuid,jsonb,jsonb)'::regprocedure;
  wrapper regprocedure := 'public.jcn_studio_v2_commit_cod_v2(uuid,uuid,integer,uuid,jsonb,jsonb,jsonb)'::regprocedure;
  baseline jsonb;
  after_state jsonb;
  s text;
  m text;
  f regprocedure;
  t record;
  n integer:=0;
  source_rates integer[][] := ARRAY[ARRAY[500,85,95,100,105,115],
    ARRAY[1000,155,165,180,195,205],
    ARRAY[3000,180,190,200,220,230],
    ARRAY[4000,200,210,280,300,310],
    ARRAY[5000,220,220,320,320,330],
    ARRAY[6000,275,255,365,365,375],
    ARRAY[7000,335,295,435,435,445],
    ARRAY[8000,395,335,505,505,515],
    ARRAY[9000,455,375,575,575,585],
    ARRAY[10000,515,415,645,645,655],
    ARRAY[11000,575,455,715,715,725],
    ARRAY[12000,635,495,785,785,795],
    ARRAY[13000,695,535,855,855,865],
    ARRAY[14000,755,575,925,925,935],
    ARRAY[15000,815,615,995,995,1005],
    ARRAY[16000,875,655,1065,1065,1075],
    ARRAY[17000,935,695,1135,1135,1145],
    ARRAY[18000,995,735,1205,1205,1215],
    ARRAY[19000,1055,775,1275,1275,1285],
    ARRAY[20000,1115,815,1345,1345,1355],
    ARRAY[21000,1175,855,1415,1415,1425],
    ARRAY[22000,1235,895,1485,1485,1495],
    ARRAY[23000,1295,935,1555,1555,1565],
    ARRAY[24000,1355,975,1625,1625,1635],
    ARRAY[25000,1415,1015,1695,1695,1705],
    ARRAY[26000,1475,1055,1765,1765,1775],
    ARRAY[27000,1535,1095,1835,1835,1845],
    ARRAY[28000,1595,1135,1905,1905,1915],
    ARRAY[29000,1655,1175,1975,1975,1985],
    ARRAY[30000,1715,1215,2045,2045,2055],
    ARRAY[31000,1775,1255,2115,2115,2125],
    ARRAY[32000,1835,1295,2185,2185,2195],
    ARRAY[33000,1895,1335,2255,2255,2265]];
BEGIN
  IF md5(pg_get_functiondef(base)) <> 'ebec591718f1e537ceb7b8f242c791de'
    OR md5(pg_get_functiondef(wrapper)) <> '739e17690b57342bb142c02c70ea60a1'
    OR md5(pg_get_functiondef('public.jcn_inventory_create_order(jsonb)'::regprocedure)) <> 'cb5a3d74987cf332e25165f71310e2df'
  THEN RAISE EXCEPTION 'STOP: reviewed definitions changed'; END IF;
  IF to_regclass('jcn_order_private.bulk_payment_plans') IS NOT NULL OR EXISTS(
    SELECT 1 FROM pg_proc WHERE (pronamespace='public'::regnamespace AND proname='jcn_studio_v2_commit_bulk_v1')
      OR (pronamespace='jcn_order_private'::regnamespace AND proname IN ('bulk_shipping_fee_v1','create_studio_bulk_order_v1'))
  ) THEN RAISE EXCEPTION 'STOP: bulk objects already exist'; END IF;
  SELECT jsonb_object_agg(oid::text,jsonb_build_array(md5(pg_get_functiondef(oid)),proacl::text)) INTO baseline FROM pg_proc WHERE oid IN (base::oid,wrapper::oid,'public.jcn_inventory_create_order(jsonb)'::regprocedure::oid,'public.jcn_paypal_settle_capture(uuid,uuid,boolean,text,text,text,bigint,text)'::regprocedure::oid);
  BEGIN
    PERFORM set_config('lock_timeout','3s',true);
    PERFORM set_config('check_function_bodies','on',true);
    CREATE TABLE jcn_order_private.bulk_payment_plans (
      order_id uuid PRIMARY KEY REFERENCES public.orders(id) ON DELETE RESTRICT,
      custom_quantity integer NOT NULL CHECK(custom_quantity>=10),
      environment text NOT NULL CHECK(environment IN ('sandbox','live')),
      subtotal_minor bigint NOT NULL CHECK(subtotal_minor BETWEEN 2 AND 9007199254740991),
      shipping_minor bigint NOT NULL CHECK(shipping_minor BETWEEN 0 AND 9007199254740991),
      total_minor bigint GENERATED ALWAYS AS (subtotal_minor+shipping_minor) STORED,
      downpayment_minor bigint GENERATED ALWAYS AS ((subtotal_minor+1)/2) STORED,
      initial_due_minor bigint GENERATED ALWAYS AS ((subtotal_minor+1)/2+shipping_minor) STORED,
      balance_due_minor bigint GENERATED ALWAYS AS (subtotal_minor/2) STORED,
      created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      CHECK(subtotal_minor+shipping_minor<=9007199254740991),
      UNIQUE(order_id,environment,subtotal_minor,shipping_minor)
    );
    ALTER TABLE jcn_order_private.bulk_payment_plans ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON jcn_order_private.bulk_payment_plans FROM PUBLIC,anon,authenticated,service_role;
    GRANT SELECT,INSERT ON jcn_order_private.bulk_payment_plans TO service_role;
    EXECUTE $ddl$
      CREATE FUNCTION jcn_order_private.bulk_shipping_fee_v1(p_quantity integer,p_unit_grams integer,p_region text)
      RETURNS numeric LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path TO ''
      AS $fn$
        SELECT CASE p_region WHEN 'Luzon' THEN luzon WHEN 'NCR' THEN ncr WHEN 'Visayas' THEN visayas WHEN 'Mindanao' THEN mindanao WHEN 'Island' THEN island END::numeric
        FROM (VALUES (500,85,95,100,105,115),
          (1000,155,165,180,195,205),
          (3000,180,190,200,220,230),
          (4000,200,210,280,300,310),
          (5000,220,220,320,320,330),
          (6000,275,255,365,365,375),
          (7000,335,295,435,435,445),
          (8000,395,335,505,505,515),
          (9000,455,375,575,575,585),
          (10000,515,415,645,645,655),
          (11000,575,455,715,715,725),
          (12000,635,495,785,785,795),
          (13000,695,535,855,855,865),
          (14000,755,575,925,925,935),
          (15000,815,615,995,995,1005),
          (16000,875,655,1065,1065,1075),
          (17000,935,695,1135,1135,1145),
          (18000,995,735,1205,1205,1215),
          (19000,1055,775,1275,1275,1285),
          (20000,1115,815,1345,1345,1355),
          (21000,1175,855,1415,1415,1425),
          (22000,1235,895,1485,1485,1495),
          (23000,1295,935,1555,1555,1565),
          (24000,1355,975,1625,1625,1635),
          (25000,1415,1015,1695,1695,1705),
          (26000,1475,1055,1765,1765,1775),
          (27000,1535,1095,1835,1835,1845),
          (28000,1595,1135,1905,1905,1915),
          (29000,1655,1175,1975,1975,1985),
          (30000,1715,1215,2045,2045,2055),
          (31000,1775,1255,2115,2115,2125),
          (32000,1835,1295,2185,2185,2195),
          (33000,1895,1335,2255,2255,2265)) AS r(max_grams,luzon,ncr,visayas,mindanao,island)
        WHERE p_quantity BETWEEN 10 AND 30 AND p_unit_grams>0
          AND p_quantity::bigint*p_unit_grams::bigint<=max_grams
        ORDER BY max_grams LIMIT 1
      $fn$
    $ddl$;
    s := pg_get_functiondef(base);
    s := replace(s,'CREATE OR REPLACE FUNCTION public.jcn_studio_v2_create_cod_order_v1(','CREATE FUNCTION jcn_order_private.create_studio_bulk_order_v1(');
    s := replace(s,'''COD''','''PayPal''');
    s := replace(s,'Invalid COD checkout','Invalid bulk PayPal checkout');
    m := E'  /* 05. PREVENT REUSING AN ORDERED DESIGN */';
    IF (length(s)-length(replace(s,m,'')))/length(m)<>1 THEN RAISE EXCEPTION 'STOP: base guard marker'; END IF;
    s := replace(s,m,$inject$
  IF p_request_id IS DISTINCT FROM p_review_id
     OR p_payload->>'payment_method' IS DISTINCT FROM 'PayPal'
     OR p_payload->>'user_id' IS DISTINCT FROM p_customer_id::text
     OR coalesce(v_review.design_data->'studio_approval'->>'total_quantity','') !~ '^(1[0-9]|2[0-9]|30)$'
  THEN RAISE EXCEPTION 'Invalid bulk checkout request'; END IF;
  PERFORM 1 FROM public.customer_users WHERE id=p_customer_id AND lower(trim(status))='active' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Customer account unavailable'; END IF;

$inject$||m);
    m := E'       AND v_order.payment_method = ''PayPal''';
    IF (length(s)-length(replace(s,m,'')))/length(m)<>1 THEN RAISE EXCEPTION 'STOP: replay marker'; END IF;
    s := replace(s,m,m||$inject$
       AND EXISTS (
         SELECT 1 FROM jcn_order_private.bulk_payment_plans bp
         WHERE bp.order_id=v_order.id AND bp.environment='sandbox'
           AND bp.custom_quantity=(v_review.design_data->'studio_approval'->>'total_quantity')::integer
           AND bp.subtotal_minor=v_order.subtotal*100
           AND bp.shipping_minor=v_order.delivery_fee*100
           AND bp.total_minor=v_order.total_amount*100
       )
       AND EXISTS (
         SELECT 1 FROM jcn_order_private.stock_reservations r
         WHERE r.order_id=v_order.id AND r.customer_id=p_customer_id AND r.request_id=p_request_id AND r.ended_at IS NULL
       )$inject$);
    m := E'  IF v_quantity < 1\n     OR v_quantity >= 10';
    IF (length(s)-length(replace(s,m,'')))/length(m)<>1 THEN RAISE EXCEPTION 'STOP: base quantity marker'; END IF;
    s := replace(s,m,E'  IF v_quantity < 10\n     OR v_quantity > 30');
    s := replace(s,'Bulk customized orders require online downpayment','Bulk checkout requires 10-30 approved pieces');
    m := E'    NULL\n  FROM (';
    IF (length(s)-length(replace(s,m,'')))/length(m)<>1 THEN RAISE EXCEPTION 'STOP: expiry marker'; END IF;
    s := replace(s,m,E'    statement_timestamp() + interval ''30 minutes''\n  FROM (');
    m := '  /* 14. BIND APPROVED DESIGN TO ORDER */';
    IF (length(s)-length(replace(s,m,'')))/length(m)<>1 THEN RAISE EXCEPTION 'STOP: plan marker'; END IF;
    s := replace(s,m,$inject$
  -- Ledger plan and stock reservation commit with the same order.
  IF v_order.payment_method IS DISTINCT FROM 'PayPal'
     OR v_order.user_id IS DISTINCT FROM p_customer_id
     OR v_order.subtotal IS DISTINCT FROM v_subtotal
     OR v_order.delivery_fee IS DISTINCT FROM (p_payload->>'delivery_fee')::numeric
     OR v_order.total_amount IS DISTINCT FROM v_order.subtotal+v_order.delivery_fee
     OR v_order.subtotal*100 IS DISTINCT FROM trunc(v_order.subtotal*100)
     OR v_order.delivery_fee*100 IS DISTINCT FROM trunc(v_order.delivery_fee*100)
  THEN RAISE EXCEPTION 'Saved bulk amount mismatch'; END IF;
  INSERT INTO jcn_order_private.bulk_payment_plans(order_id,custom_quantity,environment,subtotal_minor,shipping_minor)
  VALUES(v_order.id,v_quantity,'sandbox',(v_order.subtotal*100)::bigint,(v_order.delivery_fee*100)::bigint);

$inject$||m);
    m := E'    IF v_item->>''source''\n         IS DISTINCT FROM ''studio-v2''';
    IF (length(s)-length(replace(s,m,'')))/length(m)<>1 THEN RAISE EXCEPTION 'STOP: item marker'; END IF;
    s := replace(s,m,m||$inject$
       OR v_item->>'is_customized' IS DISTINCT FROM 'true'
       OR v_item->>'custom_design_request_id' IS DISTINCT FROM p_review_id::text
       OR v_item->>'approved_snapshot_sha256' IS DISTINCT FROM v_review.design_data->'production'->>'sha256'$inject$);
    EXECUTE s;
    s:=pg_get_functiondef(wrapper);
    s:=replace(s,'CREATE OR REPLACE FUNCTION public.jcn_studio_v2_commit_cod_v2(','CREATE FUNCTION public.jcn_studio_v2_commit_bulk_v1(');
    s:=replace(s,'public.jcn_studio_v2_create_cod_order_v1(','jcn_order_private.create_studio_bulk_order_v1(');
    m:='  /* 01. CHECKOUT REQUEST LOCK */';
    IF (length(s)-length(replace(s,m,'')))/length(m)<>1 THEN RAISE EXCEPTION 'STOP: wrapper guard marker'; END IF;
    s:=replace(s,m,$inject$
  IF p_request_id IS DISTINCT FROM p_review_id
     OR p_payload->>'payment_method' IS DISTINCT FROM 'PayPal'
     OR p_payload->>'user_id' IS DISTINCT FROM p_customer_id::text
     OR coalesce(p_expected_design->'studio_approval'->>'total_quantity','') !~ '^(1[0-9]|2[0-9]|30)$'
  THEN RAISE EXCEPTION 'Invalid bulk checkout request'; END IF;

$inject$||m);
    m:=E'  IF v_quantity IS NULL\n     OR v_quantity < 1\n     OR v_quantity >= 10';
    IF (length(s)-length(replace(s,m,'')))/length(m)<>1 THEN RAISE EXCEPTION 'STOP: wrapper quantity marker'; END IF;
    s:=replace(s,m,E'  IF v_quantity IS NULL\n     OR v_quantity < 10\n     OR v_quantity > 30');
    s:=replace(s,'Only non-bulk COD orders are supported','Bulk checkout requires 10-30 approved pieces');
    m:='  IF v_weight > 3000';
    IF (length(s)-length(replace(s,m,'')))/length(m)<>1 THEN RAISE EXCEPTION 'STOP: weight marker'; END IF;
    s:=replace(s,m,'  IF v_weight > 33000');
    m:=substring(s FROM '  SELECT fee\n  INTO v_shipping[\s\S]+?  LIMIT 1;');
    IF m IS NULL OR position('AS rates(max_grams, region, fee)' IN m)=0 THEN RAISE EXCEPTION 'STOP: shipping marker'; END IF;
    s:=replace(s,m,$inject$  v_shipping := jcn_order_private.bulk_shipping_fee_v1(v_quantity,v_product.weight_grams,p_payload->>'shipping_region');$inject$);
    EXECUTE s;
    FOREACH f IN ARRAY ARRAY[
      'jcn_order_private.bulk_shipping_fee_v1(integer,integer,text)'::regprocedure,
      'jcn_order_private.create_studio_bulk_order_v1(uuid,uuid,integer,uuid,jsonb,jsonb)'::regprocedure,
      'public.jcn_studio_v2_commit_bulk_v1(uuid,uuid,integer,uuid,jsonb,jsonb,jsonb)'::regprocedure
    ] LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role',f);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',f);
      IF NOT has_function_privilege('service_role',f::oid,'EXECUTE') OR has_function_privilege('anon',f::oid,'EXECUTE') OR has_function_privilege('authenticated',f::oid,'EXECUTE')
        OR EXISTS(SELECT 1 FROM pg_proc WHERE oid=f::oid AND prosecdef)
        OR EXISTS(SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid=f::oid AND a.grantee=0 AND a.privilege_type='EXECUTE')
      THEN RAISE EXCEPTION 'STOP: function permissions %',f; END IF;
    END LOOP;
    FOR t IN SELECT i,j,(ARRAY['Luzon','NCR','Visayas','Mindanao','Island'])[j-1] AS region FROM generate_subscripts(source_rates,1) i CROSS JOIN generate_series(2,6) j LOOP
      IF jcn_order_private.bulk_shipping_fee_v1(10,source_rates[t.i][1]/10,t.region) IS DISTINCT FROM source_rates[t.i][t.j]::numeric THEN RAISE EXCEPTION 'STOP: rate % %',t.i,t.region; END IF;
      n:=n+1;
    END LOOP;
    FOR t IN SELECT * FROM (VALUES (9,150,'Luzon',NULL::numeric),(31,150,'Luzon',NULL),(10,0,'Luzon',NULL),(10,3301,'Luzon',NULL),(10,150,'unknown',NULL),(30,150,'Luzon',220),(10,51,'Luzon',155),(10,101,'Luzon',180),(30,285,'Luzon',455)) AS v(q,w,r,expected) LOOP
      IF jcn_order_private.bulk_shipping_fee_v1(t.q,t.w,t.r) IS DISTINCT FROM t.expected THEN RAISE EXCEPTION 'STOP: boundary fixture %',row_to_json(t); END IF;
      n:=n+1;
    END LOOP;
    FOR t IN SELECT * FROM (VALUES ('9','PayPal'),('31','PayPal'),('10','COD'),('bad','PayPal')) AS v(q,method) LOOP
      BEGIN
        PERFORM public.jcn_studio_v2_commit_bulk_v1(NULL,NULL,1,NULL,jsonb_build_object('studio_approval',jsonb_build_object('total_quantity',t.q)),NULL,jsonb_build_object('payment_method',t.method));
        RAISE EXCEPTION USING ERRCODE='ZX002',MESSAGE='STOP: invalid request accepted';
      EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'Invalid bulk checkout request' THEN RAISE; END IF;
      END;
      n:=n+1;
    END LOOP;
    IF n<>178 THEN RAISE EXCEPTION 'STOP: fixture count %',n; END IF;
    RAISE EXCEPTION USING ERRCODE='ZX001',MESSAGE='JCN mandatory bulk checkout rollback';
  EXCEPTION WHEN SQLSTATE 'ZX001' THEN
    IF SQLERRM<>'JCN mandatory bulk checkout rollback' THEN RAISE; END IF;
  END;
  SELECT jsonb_object_agg(oid::text,jsonb_build_array(md5(pg_get_functiondef(oid)),proacl::text)) INTO after_state FROM pg_proc WHERE oid IN (base::oid,wrapper::oid,'public.jcn_inventory_create_order(jsonb)'::regprocedure::oid,'public.jcn_paypal_settle_capture(uuid,uuid,boolean,text,text,text,bigint,text)'::regprocedure::oid);
  IF after_state IS DISTINCT FROM baseline OR to_regclass('jcn_order_private.bulk_payment_plans') IS NOT NULL OR EXISTS(SELECT 1 FROM pg_proc WHERE (pronamespace='public'::regnamespace AND proname='jcn_studio_v2_commit_bulk_v1') OR (pronamespace='jcn_order_private'::regnamespace AND proname IN ('bulk_shipping_fee_v1','create_studio_bulk_order_v1'))) THEN RAISE EXCEPTION 'STOP: rollback verification failed'; END IF;
END
$dry$;
SELECT 'PASS: 165 rate checks, 9 shipping/quantity boundaries, 4 early rejection checks, 3 function ACLs, mandatory rollback' AS result;
