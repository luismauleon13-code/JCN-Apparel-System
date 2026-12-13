-- JCN STEP 14B.5B.9
-- CONSOLIDATED PRODUCTION REHEARSAL CANDIDATE
-- DISPOSABLE POSTGRESQL DATABASE ONLY
-- NEVER EXECUTE ON MAIN SUPABASE

BEGIN;


-- COMPONENT: jcn_bulk_live_core_REHEARSAL_ONLY.sql
-- STEP 14B.5B.6 CORRECTED
-- LIVE-ENVIRONMENT TRANSACTION CORE REHEARSAL
-- DISPOSABLE DATABASE ONLY
-- NO PRODUCTION EXECUTION AUTHORIZED


-- REVIEW ONLY. No production use. Mandatory rollback.
-- JCN Step 11H.6.3: PROPOSED atomic guard promotion. REVIEW ONLY, not a deployment migration.
-- Must not run on main Supabase. Not executed or validated on PostgreSQL by author.
-- Requires previously reconstructed main metadata in a disposable local database.
-- Use an isolated cluster and rollback on error; never strip the guard or ROLLBACK.
DO $isolation$ BEGIN
 IF current_database() <> 'jcn_main_schema_fixture' OR current_user <> 'jcn_fixture_admin'
 OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
 OR current_setting('data_directory') NOT LIKE '%JCN-11H55-%'
 OR to_regclass('public.orders') IS NULL OR to_regclass('jcn_order_private.bulk_payment_plans') IS NOT NULL
 THEN RAISE EXCEPTION 'STOP: local reconstructed fixture only'; END IF;
END $isolation$;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='60s';
SET LOCAL check_function_bodies=on;
-- ISOLATED TEST ONLY. Must run inside the fresh-cluster outer transaction. No COMMIT.
-- Derived from reviewed six components; Step 12.5 changes only inventory classification and fail-closed guards.
-- =====================================================
-- 01. BULK PAYMENT PLANS
-- =====================================================

CREATE TABLE jcn_order_private.bulk_payment_plans (

    order_id uuid PRIMARY KEY
        REFERENCES public.orders(id)
        ON DELETE RESTRICT,

    custom_quantity integer NOT NULL
        CHECK (custom_quantity >= 10),

    environment text NOT NULL
        CHECK (environment = 'live'),

    subtotal_minor bigint NOT NULL
        CHECK (
            subtotal_minor BETWEEN 2 AND 9007199254740991
        ),

    shipping_minor bigint NOT NULL
        CHECK (
            shipping_minor BETWEEN 0 AND 9007199254740991
        ),

    total_minor bigint GENERATED ALWAYS AS (
        subtotal_minor + shipping_minor
    ) STORED,

    downpayment_minor bigint GENERATED ALWAYS AS (
        (subtotal_minor + 1) / 2
    ) STORED,

    initial_due_minor bigint GENERATED ALWAYS AS (
        (subtotal_minor + 1) / 2 + shipping_minor
    ) STORED,

    balance_due_minor bigint GENERATED ALWAYS AS (
        subtotal_minor / 2
    ) STORED,

    created_at timestamptz NOT NULL
        DEFAULT statement_timestamp(),

    CHECK (
        subtotal_minor + shipping_minor
            <= 9007199254740991
    ),

    UNIQUE (
        order_id,
        environment,
        subtotal_minor,
        shipping_minor
    )
);

-- =====================================================
-- 02. VERIFIED PAYMENT CAPTURES
-- =====================================================

CREATE TABLE jcn_order_private.bulk_payment_captures (

    order_id uuid NOT NULL,

    environment text NOT NULL
        CHECK (environment = 'live'),

    subtotal_minor bigint NOT NULL,

    shipping_minor bigint NOT NULL,

    stage text NOT NULL
        CHECK (stage IN ('deposit', 'balance')),

    predecessor_stage text GENERATED ALWAYS AS (
        CASE
            WHEN stage = 'balance'
                THEN 'deposit'::text
            ELSE NULL::text
        END
    ) STORED,

    request_id uuid NOT NULL UNIQUE,

    paypal_order_id text NOT NULL
        CHECK (
            paypal_order_id ~ '^[A-Za-z0-9_-]{1,64}$'
        ),

    paypal_capture_id text NOT NULL
        CHECK (
            paypal_capture_id ~ '^[A-Za-z0-9_-]{1,64}$'
        ),

    currency text NOT NULL
        CHECK (currency = 'PHP'),

    amount_minor bigint NOT NULL
        CHECK (amount_minor > 0),

    verified_at timestamptz NOT NULL
        CHECK (isfinite(verified_at)),

    PRIMARY KEY (
        order_id,
        stage
    ),

    UNIQUE (
        environment,
        paypal_order_id
    ),

    UNIQUE (
        environment,
        paypal_capture_id
    ),

    FOREIGN KEY (
        order_id,
        environment,
        subtotal_minor,
        shipping_minor
    )
    REFERENCES jcn_order_private.bulk_payment_plans (
        order_id,
        environment,
        subtotal_minor,
        shipping_minor
    )
    ON DELETE RESTRICT,

    FOREIGN KEY (
        order_id,
        predecessor_stage
    )
    REFERENCES jcn_order_private.bulk_payment_captures (
        order_id,
        stage
    )
    ON DELETE RESTRICT,

    CHECK (

        amount_minor = CASE

            WHEN stage = 'deposit'
            THEN (subtotal_minor + 1) / 2
                + shipping_minor

            ELSE subtotal_minor / 2

        END
    )
);

-- =====================================================
-- 03. COMPUTED PAYMENT BALANCES
-- =====================================================

CREATE VIEW jcn_order_private.bulk_payment_balances

WITH (security_invoker = true)

AS

SELECT

    p.order_id,

    p.custom_quantity,

    p.environment,

    p.subtotal_minor,

    p.shipping_minor,

    p.total_minor,

    p.downpayment_minor,

    p.initial_due_minor,

    p.balance_due_minor,

    COALESCE(
        SUM(c.amount_minor),
        0
    )::bigint AS amount_paid_minor,

    (
        p.total_minor -
        COALESCE(SUM(c.amount_minor), 0)
    )::bigint AS outstanding_minor,

    CASE

        WHEN COUNT(c.stage) = 0
            THEN 'Unpaid'

        WHEN COUNT(c.stage) = 2
            THEN 'Paid'

        ELSE 'Partially Paid'

    END AS payment_status

FROM jcn_order_private.bulk_payment_plans p

LEFT JOIN jcn_order_private.bulk_payment_captures c

    ON c.order_id = p.order_id

GROUP BY p.order_id;

-- =====================================================
-- 04. SECURITY
-- =====================================================

ALTER TABLE jcn_order_private.bulk_payment_plans
ENABLE ROW LEVEL SECURITY;

ALTER TABLE jcn_order_private.bulk_payment_captures
ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON

    jcn_order_private.bulk_payment_plans,

    jcn_order_private.bulk_payment_captures,

    jcn_order_private.bulk_payment_balances

FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT, INSERT ON

    jcn_order_private.bulk_payment_plans,

    jcn_order_private.bulk_payment_captures

TO service_role;

GRANT SELECT ON

    jcn_order_private.bulk_payment_balances

TO service_role;

-- =====================================================
-- 05. MANDATORY DEVELOPMENT ROLLBACK
-- =====================================================

DO $checkout_consolidated$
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
         WHERE bp.order_id=v_order.id AND bp.environment='live'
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
  VALUES(v_order.id,v_quantity,'live',(v_order.subtotal*100)::bigint,(v_order.delivery_fee*100)::bigint);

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
END $checkout_consolidated$;

DO $prerequisite$
BEGIN
 IF to_regclass('jcn_order_private.bulk_payment_plans') IS NULL
 OR to_regclass('jcn_order_private.bulk_payment_captures') IS NULL THEN
   RAISE EXCEPTION 'Step 11B ledger dependency missing; do not execute this draft standalone';
 END IF;
END
$prerequisite$;

CREATE TABLE jcn_order_private.bulk_payment_attempts (
 order_id uuid NOT NULL REFERENCES jcn_order_private.bulk_payment_plans(order_id) ON DELETE RESTRICT,
 stage text NOT NULL CHECK(stage IN ('deposit','balance')),
 request_id uuid NOT NULL UNIQUE,
 paypal_order_id text UNIQUE CHECK(paypal_order_id ~ '^[A-Za-z0-9_-]{1,64}$'),
 expected_minor bigint NOT NULL CHECK(expected_minor>0),
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 claimed_at timestamptz,
 PRIMARY KEY(order_id,stage),
 CHECK(claimed_at IS NULL OR paypal_order_id IS NOT NULL)
);
ALTER TABLE jcn_order_private.bulk_payment_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON jcn_order_private.bulk_payment_attempts FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON jcn_order_private.bulk_payment_attempts TO service_role;
GRANT UPDATE(paypal_order_id,claimed_at) ON jcn_order_private.bulk_payment_attempts TO service_role;

-- Step 12.6 reconciliation hold. REVIEW ONLY; no refund execution or stock restoration.
CREATE TABLE jcn_order_private.bulk_reconciliation_cases (
 order_id uuid PRIMARY KEY REFERENCES jcn_order_private.bulk_payment_plans(order_id) ON DELETE RESTRICT,
 customer_id uuid NOT NULL REFERENCES public.customer_users(id) ON DELETE RESTRICT,
 reason text NOT NULL CHECK(reason IN ('refund-request','uncertain-payment')),
 captured_minor_at_request bigint NOT NULL CHECK(captured_minor_at_request >= 0),
 uncertain_at_request boolean NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK(isfinite(created_at)),
 CHECK(captured_minor_at_request > 0 OR uncertain_at_request)
);
ALTER TABLE jcn_order_private.bulk_reconciliation_cases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON jcn_order_private.bulk_reconciliation_cases FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON jcn_order_private.bulk_reconciliation_cases TO service_role;

-- Owner-only until actual application authorization and refund policy are reviewed.
-- Idempotent one open hold per order; no arbitrary amount or receipt from browser.
CREATE FUNCTION public.jcn_studio_v2_bulk_request_reconciliation_v1(p_customer_id uuid,p_order_id uuid,p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO '' AS $hold$
DECLARE o public.orders%ROWTYPE; p jcn_order_private.bulk_payment_plans%ROWTYPE;
 c jcn_order_private.bulk_reconciliation_cases%ROWTYPE; paid bigint; uncertain boolean;
BEGIN
 IF p_reason IS NULL OR p_reason NOT IN ('refund-request','uncertain-payment') THEN RAISE EXCEPTION 'Invalid reconciliation reason'; END IF;
 PERFORM 1 FROM public.customer_users WHERE id=p_customer_id AND lower(trim(status))='active' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Customer unavailable'; END IF;
 SELECT * INTO o FROM public.orders WHERE id=p_order_id AND user_id=p_customer_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Owned bulk order required'; END IF;
 SELECT * INTO p FROM jcn_order_private.bulk_payment_plans WHERE order_id=o.id;
 IF NOT FOUND OR p.environment IS DISTINCT FROM 'live' OR o.payment_method IS DISTINCT FROM 'PayPal'
 OR o.subtotal*100 IS DISTINCT FROM p.subtotal_minor::numeric OR o.delivery_fee*100 IS DISTINCT FROM p.shipping_minor::numeric
 OR o.total_amount*100 IS DISTINCT FROM p.total_minor::numeric OR o.paypal_refund_id IS NOT NULL
 THEN RAISE EXCEPTION 'Bulk reconciliation unavailable'; END IF;
 SELECT * INTO c FROM jcn_order_private.bulk_reconciliation_cases WHERE order_id=o.id;
 IF NOT FOUND THEN
  SELECT coalesce(sum(amount_minor),0)::bigint INTO paid FROM jcn_order_private.bulk_payment_captures WHERE order_id=o.id;
  SELECT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_attempts a
    WHERE a.order_id=o.id AND NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_captures b WHERE b.order_id=a.order_id AND b.stage=a.stage)) INTO uncertain;
  IF (p_reason='refund-request' AND paid=0) OR (paid=0 AND NOT uncertain) OR (p_reason='uncertain-payment' AND NOT uncertain) THEN RAISE EXCEPTION 'No eligible payment evidence'; END IF;
  INSERT INTO jcn_order_private.bulk_reconciliation_cases(order_id,customer_id,reason,captured_minor_at_request,uncertain_at_request)
  VALUES(o.id,p_customer_id,p_reason,paid,uncertain) RETURNING * INTO c;
 END IF;
 IF c.customer_id IS DISTINCT FROM p_customer_id THEN RAISE EXCEPTION 'Reconciliation ownership mismatch'; END IF;
 RETURN jsonb_build_object('order_id',c.order_id,'reason',c.reason,'captured_minor_at_request',c.captured_minor_at_request,'uncertain_at_request',c.uncertain_at_request,'created_at',c.created_at,'status','review-required','refund_enabled',false);
END $hold$;
REVOKE ALL ON FUNCTION public.jcn_studio_v2_bulk_request_reconciliation_v1(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.jcn_studio_v2_bulk_payment_v1(
 p_order_id uuid,p_customer_id uuid,p_stage text,p_action text,
 p_request_id uuid,p_paypal_id text DEFAULT NULL,
 p_capture_id text DEFAULT NULL,p_amount_minor bigint DEFAULT NULL,
 p_currency text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO ''
AS $fn$
DECLARE
 o public.orders%ROWTYPE;
 r jcn_order_private.stock_reservations%ROWTYPE;
 p jcn_order_private.bulk_payment_plans%ROWTYPE;
 a jcn_order_private.bulk_payment_attempts%ROWTYPE;
 c jcn_order_private.bulk_payment_captures%ROWTYPE;
 due bigint;
 paid bigint;
 claimed boolean:=false;
BEGIN
 IF p_stage IS NULL OR p_stage NOT IN ('deposit','balance')
   OR p_action IS NULL OR p_action NOT IN ('prepare','bind','claim','settle')
   OR p_request_id IS NULL
   OR (p_action<>'prepare' AND coalesce(p_paypal_id,'') !~ '^[A-Za-z0-9_-]{1,64}$')
   OR (p_action='settle' AND (coalesce(p_capture_id,'') !~ '^[A-Za-z0-9_-]{1,64}$' OR p_currency IS DISTINCT FROM 'PHP' OR p_amount_minor IS NULL))
 THEN RAISE EXCEPTION 'Invalid bulk payment request'; END IF;
 PERFORM 1 FROM public.customer_users WHERE id=p_customer_id AND lower(trim(status))='active' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unauthorized customer'; END IF;
 SELECT * INTO o FROM public.orders WHERE id=p_order_id AND user_id=p_customer_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Order not found'; END IF;
 SELECT * INTO r FROM jcn_order_private.stock_reservations WHERE order_id=o.id FOR UPDATE;
 IF NOT FOUND OR r.ended_at IS NOT NULL OR r.customer_id IS DISTINCT FROM p_customer_id OR r.request_id IS DISTINCT FROM o.checkout_request_id THEN RAISE EXCEPTION 'Reservation unavailable'; END IF;
 SELECT * INTO p FROM jcn_order_private.bulk_payment_plans WHERE order_id=o.id;
 IF NOT FOUND OR p.environment IS DISTINCT FROM 'live' OR p.custom_quantity NOT BETWEEN 10 AND 30
   OR o.payment_method IS DISTINCT FROM 'PayPal' OR o.stock_reserved_at IS NULL
   OR o.subtotal*100 IS DISTINCT FROM p.subtotal_minor::numeric
   OR o.delivery_fee*100 IS DISTINCT FROM p.shipping_minor::numeric
   OR o.total_amount*100 IS DISTINCT FROM p.total_minor::numeric
   OR o.paypal_order_id IS NOT NULL OR o.paypal_capture_id IS NOT NULL OR o.paypal_refund_id IS NOT NULL
   OR (o.paypal_environment IS NOT NULL AND o.paypal_environment IS DISTINCT FROM 'live')
   OR lower(coalesce(o.status,'')) IN ('cancelled','canceled','completed') OR o.cashier_released_at IS NOT NULL
 THEN RAISE EXCEPTION 'Bulk order requires reconciliation'; END IF;
 IF p_action IN ('prepare','claim') AND EXISTS(SELECT 1 FROM jcn_order_private.bulk_reconciliation_cases h WHERE h.order_id=o.id) THEN RAISE EXCEPTION 'Bulk reconciliation hold'; END IF;
 due:=CASE WHEN p_stage='deposit' THEN p.initial_due_minor ELSE p.balance_due_minor END;
 SELECT * INTO a FROM jcn_order_private.bulk_payment_attempts WHERE order_id=o.id AND stage=p_stage FOR UPDATE;
 SELECT * INTO c FROM jcn_order_private.bulk_payment_captures WHERE order_id=o.id AND stage=p_stage;
 IF p_action<>'prepare' AND (a.create_claimed_at IS NULL OR NOT isfinite(a.create_claimed_at)) THEN RAISE EXCEPTION 'Provider creation claim required'; END IF;
 IF c.order_id IS NOT NULL THEN
   IF p_action<>'settle' OR c.request_id IS DISTINCT FROM p_request_id OR c.paypal_order_id IS DISTINCT FROM p_paypal_id OR c.paypal_capture_id IS DISTINCT FROM p_capture_id OR c.amount_minor IS DISTINCT FROM p_amount_minor THEN RAISE EXCEPTION 'Stage already settled'; END IF;
 ELSE
   IF p_stage='deposit' THEN
     IF o.status NOT IN ('Pending','Pending Payment') OR o.status IS NULL OR o.payment_status NOT IN ('Unpaid','Pending') OR o.payment_status IS NULL THEN RAISE EXCEPTION 'Deposit unavailable'; END IF;
     IF p_action='prepare' AND a.order_id IS NULL AND (r.payment_expires_at IS NULL OR r.payment_expires_at<=clock_timestamp()) THEN RAISE EXCEPTION 'Payment deadline passed'; END IF;
   ELSE
     IF o.payment_status IS DISTINCT FROM 'Partially Paid' OR NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_captures WHERE order_id=o.id AND stage='deposit') THEN RAISE EXCEPTION 'Deposit required'; END IF;
   END IF;
   IF p_action='prepare' THEN
     IF a.order_id IS NULL THEN
       INSERT INTO jcn_order_private.bulk_payment_attempts(order_id,stage,request_id,expected_minor) VALUES(o.id,p_stage,p_request_id,due) RETURNING * INTO a;
       UPDATE jcn_order_private.stock_reservations SET payment_expires_at=NULL WHERE order_id=o.id;
       UPDATE public.orders SET paypal_environment='live',paypal_started_at=coalesce(paypal_started_at,statement_timestamp()) WHERE id=o.id;
     ELSIF a.request_id IS DISTINCT FROM p_request_id OR a.expected_minor IS DISTINCT FROM due THEN RAISE EXCEPTION 'Existing attempt mismatch'; END IF;
   ELSE
     IF a.order_id IS NULL OR a.request_id IS DISTINCT FROM p_request_id OR a.expected_minor IS DISTINCT FROM due THEN RAISE EXCEPTION 'Existing attempt mismatch'; END IF;
     IF p_action='bind' THEN
       IF a.paypal_order_id IS NOT NULL AND a.paypal_order_id<>p_paypal_id THEN RAISE EXCEPTION 'Provider order mismatch'; END IF;
       IF EXISTS(SELECT 1 FROM public.orders WHERE paypal_order_id=p_paypal_id) THEN RAISE EXCEPTION 'Provider reference already used'; END IF;
       IF a.paypal_order_id IS NULL THEN UPDATE jcn_order_private.bulk_payment_attempts SET paypal_order_id=p_paypal_id WHERE order_id=o.id AND stage=p_stage RETURNING * INTO a; END IF;
     ELSE
       IF a.paypal_order_id IS DISTINCT FROM p_paypal_id THEN RAISE EXCEPTION 'Provider order mismatch'; END IF;
       IF p_action='claim' THEN
         IF a.claimed_at IS NULL THEN UPDATE jcn_order_private.bulk_payment_attempts SET claimed_at=clock_timestamp() WHERE order_id=o.id AND stage=p_stage RETURNING * INTO a; claimed:=true; END IF;
       ELSE
         IF a.claimed_at IS NULL OR p_amount_minor IS DISTINCT FROM due OR EXISTS(SELECT 1 FROM public.orders WHERE paypal_capture_id=p_capture_id) THEN RAISE EXCEPTION 'Capture requires reconciliation'; END IF;
         INSERT INTO jcn_order_private.bulk_payment_captures(order_id,environment,subtotal_minor,shipping_minor,stage,request_id,paypal_order_id,paypal_capture_id,currency,amount_minor,verified_at)
         VALUES(o.id,p.environment,p.subtotal_minor,p.shipping_minor,p_stage,p_request_id,p_paypal_id,p_capture_id,'PHP',due,clock_timestamp());
         UPDATE public.orders SET payment_status=CASE WHEN p_stage='deposit' THEN 'Partially Paid' ELSE 'Paid' END,
           status=CASE WHEN p_stage='deposit' THEN 'Processing' ELSE status END WHERE id=o.id RETURNING * INTO o;
       END IF;
     END IF;
   END IF;
 END IF;
 SELECT coalesce(sum(amount_minor),0)::bigint INTO paid FROM jcn_order_private.bulk_payment_captures WHERE order_id=o.id;
 RETURN jsonb_build_object('order_id',o.id,'stage',p_stage,'request_id',p_request_id,'paypal_order_id',a.paypal_order_id,'expected_minor',due,'capture_claimed',claimed,'amount_paid_minor',paid,'outstanding_minor',p.total_minor-paid,'payment_status',CASE WHEN paid=0 THEN 'Unpaid' WHEN paid=p.total_minor THEN 'Paid' ELSE 'Partially Paid' END);
END
$fn$;
REVOKE ALL ON FUNCTION public.jcn_studio_v2_bulk_payment_v1(uuid,uuid,text,text,uuid,text,text,bigint,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.jcn_studio_v2_bulk_payment_v1(uuid,uuid,text,text,uuid,text,text,bigint,text) TO service_role;

ALTER TABLE jcn_order_private.bulk_payment_attempts ADD COLUMN create_claimed_at timestamptz;
ALTER TABLE jcn_order_private.bulk_payment_attempts ADD CONSTRAINT bulk_provider_create_claim_required CHECK (
 (create_claimed_at IS NULL OR isfinite(create_claimed_at))
 AND (paypal_order_id IS NULL OR create_claimed_at IS NOT NULL)
);
GRANT UPDATE(create_claimed_at) ON jcn_order_private.bulk_payment_attempts TO service_role;

CREATE FUNCTION jcn_order_private.bulk_legacy_block_v1(p_order_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO ''
AS $fn$ SELECT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_plans WHERE order_id=p_order_id) $fn$;

CREATE FUNCTION public.jcn_studio_v2_bulk_read_v1(p_customer_id uuid,p_order_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO ''
AS $fn$
 SELECT jsonb_build_object(
 'order_id',o.id,'customer_id',o.user_id,'reservation_active',true,
 'reconciliation_required',EXISTS(SELECT 1 FROM jcn_order_private.bulk_reconciliation_cases h WHERE h.order_id=o.id),
 'custom_quantity',p.custom_quantity,'environment',p.environment,
 'subtotal_minor',p.subtotal_minor,'shipping_minor',p.shipping_minor,
 'total_minor',p.total_minor,'initial_due_minor',p.initial_due_minor,'balance_due_minor',p.balance_due_minor,
 'amount_paid_minor',coalesce(c.paid,0),'outstanding_minor',p.total_minor-coalesce(c.paid,0),
 'payment_status',CASE WHEN c.n=0 THEN 'Unpaid' ELSE o.payment_status END,'attempts',coalesce(a.attempts,'{}'::jsonb))
 FROM public.orders o
 JOIN public.customer_users u ON u.id=o.user_id AND lower(trim(u.status))='active'
 JOIN jcn_order_private.bulk_payment_plans p ON p.order_id=o.id
 JOIN jcn_order_private.stock_reservations r ON r.order_id=o.id AND r.customer_id=o.user_id
   AND r.request_id=o.checkout_request_id AND r.ended_at IS NULL
 LEFT JOIN LATERAL (
  SELECT sum(x.amount_minor)::bigint AS paid,count(*) AS n
  FROM jcn_order_private.bulk_payment_captures x
  WHERE x.order_id=o.id
 ) c ON true
 LEFT JOIN LATERAL (
  SELECT jsonb_object_agg(x.stage,jsonb_build_object('request_id',x.request_id,'paypal_order_id',x.paypal_order_id,'claimed_at',x.claimed_at,'create_claimed_at',x.create_claimed_at)) AS attempts
  FROM jcn_order_private.bulk_payment_attempts x WHERE x.order_id=o.id
 ) a ON true
 WHERE o.id=p_order_id AND o.user_id=p_customer_id
 AND p.environment='live' AND p.custom_quantity BETWEEN 10 AND 30
 AND o.payment_method='PayPal' AND o.stock_reserved_at IS NOT NULL
 AND o.subtotal*100=p.subtotal_minor AND o.delivery_fee*100=p.shipping_minor AND o.total_amount*100=p.total_minor
 AND o.paypal_order_id IS NULL AND o.paypal_capture_id IS NULL AND o.paypal_refund_id IS NULL
 AND o.status IN ('Pending Payment','Pending','Processing','Preparing','To Ship')
 AND ((c.n=0 AND o.payment_status IN ('Pending','Unpaid') AND o.status IN ('Pending Payment','Pending'))
   OR (c.n=1 AND c.paid=p.initial_due_minor AND o.payment_status='Partially Paid')
   OR (c.n=2 AND c.paid=p.total_minor AND o.payment_status='Paid'))
 AND (c.n=0 OR o.paypal_environment='live')
 AND NOT EXISTS (
 SELECT 1 FROM jcn_order_private.bulk_payment_captures x
 LEFT JOIN jcn_order_private.bulk_payment_attempts y ON y.order_id=x.order_id AND y.stage=x.stage
 WHERE x.order_id=o.id AND (y.create_claimed_at IS NULL OR NOT isfinite(y.create_claimed_at) OR y.request_id IS DISTINCT FROM x.request_id OR y.paypal_order_id IS DISTINCT FROM x.paypal_order_id OR y.claimed_at IS NULL OR x.verified_at<y.claimed_at OR x.currency IS DISTINCT FROM 'PHP' OR x.environment IS DISTINCT FROM p.environment OR x.amount_minor IS DISTINCT FROM y.expected_minor OR x.amount_minor IS DISTINCT FROM CASE WHEN x.stage='deposit' THEN p.initial_due_minor ELSE p.balance_due_minor END)
 )
$fn$;

CREATE FUNCTION public.jcn_studio_v2_bulk_claim_create_v1(p_customer_id uuid,p_order_id uuid,p_stage text,p_request_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path TO ''
AS $fn$
DECLARE a jcn_order_private.bulk_payment_attempts%ROWTYPE; s jsonb;
BEGIN
 IF p_stage IS NULL OR p_stage NOT IN ('deposit','balance') OR p_request_id IS NULL THEN RAISE EXCEPTION 'Invalid create claim'; END IF;
 PERFORM 1 FROM public.customer_users WHERE id=p_customer_id AND lower(trim(status))='active' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Customer unavailable'; END IF;
 PERFORM 1 FROM public.orders WHERE id=p_order_id AND user_id=p_customer_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Order unavailable'; END IF;
 PERFORM 1 FROM jcn_order_private.stock_reservations WHERE order_id=p_order_id AND customer_id=p_customer_id AND ended_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Reservation unavailable'; END IF;
 IF EXISTS(SELECT 1 FROM jcn_order_private.bulk_reconciliation_cases h WHERE h.order_id=p_order_id) THEN RAISE EXCEPTION 'Bulk reconciliation hold'; END IF;
 s:=public.jcn_studio_v2_bulk_read_v1(p_customer_id,p_order_id);
 IF s IS NULL OR (p_stage='deposit' AND s->>'payment_status'<>'Unpaid') OR (p_stage='balance' AND s->>'payment_status'<>'Partially Paid') THEN RAISE EXCEPTION 'Stage unavailable'; END IF;
 SELECT * INTO a FROM jcn_order_private.bulk_payment_attempts WHERE order_id=p_order_id AND stage=p_stage FOR UPDATE;
 IF NOT FOUND OR a.request_id IS DISTINCT FROM p_request_id OR a.expected_minor IS DISTINCT FROM (s->>CASE WHEN p_stage='deposit' THEN 'initial_due_minor' ELSE 'balance_due_minor' END)::bigint THEN RAISE EXCEPTION 'Attempt mismatch'; END IF;
 IF a.create_claimed_at IS NOT NULL OR a.paypal_order_id IS NOT NULL THEN RETURN false; END IF;
 UPDATE jcn_order_private.bulk_payment_attempts SET create_claimed_at=clock_timestamp() WHERE order_id=p_order_id AND stage=p_stage;
 RETURN true;
END
$fn$;
REVOKE ALL ON FUNCTION jcn_order_private.bulk_legacy_block_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.jcn_studio_v2_bulk_read_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.jcn_studio_v2_bulk_claim_create_v1(uuid,uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION jcn_order_private.bulk_legacy_block_v1(uuid),public.jcn_studio_v2_bulk_read_v1(uuid,uuid),public.jcn_studio_v2_bulk_claim_create_v1(uuid,uuid,text,uuid) TO service_role;

DO $prerequisite$
BEGIN
 IF to_regclass('jcn_order_private.bulk_payment_plans') IS NULL
 OR to_regclass('jcn_order_private.bulk_payment_attempts') IS NULL
 OR to_regclass('jcn_order_private.bulk_payment_captures') IS NULL THEN
   RAISE EXCEPTION 'STOP: assemble the ledger dependencies in a consolidated rollback transaction first';
 END IF;
END $prerequisite$;

CREATE FUNCTION jcn_order_private.bulk_staff_guard_v1(o jsonb, action_name text, actor_id text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path TO ''
AS $fn$
DECLARE
 p jcn_order_private.bulk_payment_plans%ROWTYPE; r jcn_order_private.stock_reservations%ROWTYPE;
 i jsonb; items jsonb; first_item jsonb; q numeric:=0; cq numeric:=0; merch numeric:=0; has_plan boolean;
 paid numeric; dc int; bc int; oid uuid:=(o->>'id')::uuid;
BEGIN
 IF EXISTS(SELECT 1 FROM jcn_order_private.bulk_reconciliation_cases h WHERE h.order_id=oid) THEN RAISE EXCEPTION 'Bulk reconciliation hold'; END IF;
 SELECT * INTO p FROM jcn_order_private.bulk_payment_plans WHERE order_id=oid; has_plan:=FOUND;
 items:=o->'inventory_items';
 IF items IS NULL OR items='null'::jsonb THEN items:='[]'::jsonb;
 ELSIF jsonb_typeof(items)='string' THEN
  BEGIN items:=(items#>>'{}')::jsonb;
  EXCEPTION WHEN invalid_text_representation THEN RAISE EXCEPTION 'Invalid order inventory snapshot'; END;
 END IF;
 IF jsonb_typeof(items) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid order inventory snapshot'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(items) AS e(value) WHERE jsonb_typeof(e.value) IS DISTINCT FROM 'object') THEN RAISE EXCEPTION 'Invalid order inventory snapshot'; END IF;
 IF jsonb_typeof(items)='array' THEN
  FOR i IN SELECT value FROM jsonb_array_elements(items) LOOP
   IF i->>'source'='studio-v2' OR EXISTS(SELECT 1 FROM jsonb_each(i) AS k(key,value) WHERE k.key IN ('is_customized','customized','design_id','custom_design','design_data','customization','customization_id','custom_design_request_id','approved_design_id','approved_design_version','design_version','production_snapshot','studio_design_id','studio_approval','model_id') AND k.value NOT IN ('null'::jsonb,'false'::jsonb)) THEN
    IF coalesce(i->>'quantity','') !~ '^[1-9][0-9]{0,5}$' THEN RAISE EXCEPTION 'Invalid customized quantity'; END IF;
    cq:=cq+(i->>'quantity')::numeric;
   END IF;
  END LOOP;
 END IF;
 IF NOT has_plan THEN
  IF cq>=10 OR lower(trim(coalesce(o->>'payment_status','')))='partially paid' OR o->>'payment_plan'='deposit' OR (o->'bulk_payment' IS NOT NULL AND o->'bulk_payment'<>'null'::jsonb) THEN RAISE EXCEPTION 'Bulk ledger required'; END IF;
  IF o->>'required_downpayment' IS NOT NULL THEN
   IF o->>'required_downpayment' !~ '^[0-9]+([.][0-9]{1,2})?$' THEN RAISE EXCEPTION 'Invalid downpayment'; END IF;
   IF (o->>'required_downpayment')::numeric>0 THEN RAISE EXCEPTION 'Bulk ledger required'; END IF;
  END IF;
  RETURN false;
 END IF;
 IF action_name IS NULL OR action_name NOT IN ('verify-order','start','ready','release') THEN RAISE EXCEPTION 'Bulk staff action blocked'; END IF;
 IF p.environment IS DISTINCT FROM 'live' OR p.custom_quantity NOT BETWEEN 10 AND 30
 OR o->>'payment_method' IS DISTINCT FROM 'PayPal' OR coalesce(o->>'status','') NOT IN ('Processing','Preparing','To Ship')
 OR o->>'stock_reserved_at' IS NULL OR o->>'paypal_environment' IS DISTINCT FROM 'live'
 OR o->>'paypal_order_id' IS NOT NULL OR o->>'paypal_capture_id' IS NOT NULL OR o->>'paypal_refund_id' IS NOT NULL
 OR (o->>'subtotal')::numeric*100 IS DISTINCT FROM p.subtotal_minor::numeric
 OR (o->>'delivery_fee')::numeric*100 IS DISTINCT FROM p.shipping_minor::numeric
 OR (o->>'total_amount')::numeric*100 IS DISTINCT FROM p.total_minor::numeric
 THEN RAISE EXCEPTION 'Bulk order requires reconciliation'; END IF;
 SELECT * INTO r FROM jcn_order_private.stock_reservations WHERE order_id=oid FOR UPDATE;
 IF NOT FOUND OR r.ended_at IS NOT NULL OR r.customer_id IS DISTINCT FROM (o->>'user_id')::uuid OR r.request_id IS DISTINCT FROM (o->>'checkout_request_id')::uuid THEN RAISE EXCEPTION 'Bulk reservation invalid'; END IF;
 IF jsonb_typeof(o->'inventory_items') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Bulk items invalid'; END IF;
 first_item:=items->0;
 IF coalesce(first_item->>'approved_design_version','') !~ '^[1-9][0-9]{0,8}$' OR coalesce(first_item->>'product_id','') !~ '^[0-9a-fA-F-]{36}$' OR coalesce(first_item->>'approved_snapshot_sha256','') !~ '^[0-9a-fA-F]{64}$' OR o->>'checkout_request_id' IS NULL THEN RAISE EXCEPTION 'Bulk approval invalid'; END IF;
 FOR i IN SELECT value FROM jsonb_array_elements(items) LOOP
  IF i->>'source' IS DISTINCT FROM 'studio-v2' OR i->'is_customized' IS DISTINCT FROM 'true'::jsonb
  OR i->>'approved_design_id' IS DISTINCT FROM o->>'checkout_request_id' OR i->>'custom_design_request_id' IS DISTINCT FROM o->>'checkout_request_id'
  OR i->>'approved_design_version' IS DISTINCT FROM first_item->>'approved_design_version' OR i->>'product_id' IS DISTINCT FROM first_item->>'product_id'
  OR i->>'approved_snapshot_sha256' IS DISTINCT FROM first_item->>'approved_snapshot_sha256'
  OR coalesce(i->>'quantity','') !~ '^[1-9][0-9]?$' OR coalesce(i->>'price','') !~ '^[0-9]{1,12}([.][0-9]{1,2})?$' THEN RAISE EXCEPTION 'Bulk items invalid'; END IF;
  q:=q+(i->>'quantity')::numeric; merch:=merch+(i->>'price')::numeric*100*(i->>'quantity')::numeric;
 END LOOP;
 IF q IS DISTINCT FROM p.custom_quantity::numeric OR merch IS DISTINCT FROM p.subtotal_minor::numeric THEN RAISE EXCEPTION 'Bulk quantity or price mismatch'; END IF;
 IF EXISTS (SELECT 1 FROM jcn_order_private.bulk_payment_captures c LEFT JOIN jcn_order_private.bulk_payment_attempts a ON a.order_id=c.order_id AND a.stage=c.stage
 WHERE c.order_id=oid AND (c.stage NOT IN ('deposit','balance') OR c.environment IS DISTINCT FROM p.environment OR c.currency IS DISTINCT FROM 'PHP'
 OR c.subtotal_minor IS DISTINCT FROM p.subtotal_minor OR c.shipping_minor IS DISTINCT FROM p.shipping_minor OR c.request_id IS DISTINCT FROM a.request_id OR c.paypal_order_id IS DISTINCT FROM a.paypal_order_id
 OR coalesce(c.paypal_order_id,'') !~ '^[A-Za-z0-9_-]{1,64}$' OR coalesce(c.paypal_capture_id,'') !~ '^[A-Za-z0-9_-]{1,64}$'
 OR a.claimed_at IS NULL OR c.verified_at IS NULL OR NOT isfinite(c.verified_at) OR NOT isfinite(a.claimed_at) OR c.verified_at<a.claimed_at
 OR a.expected_minor IS DISTINCT FROM c.amount_minor OR c.amount_minor IS DISTINCT FROM CASE WHEN c.stage='deposit' THEN p.initial_due_minor ELSE p.balance_due_minor END))
 THEN RAISE EXCEPTION 'Bulk capture invalid'; END IF;
 SELECT coalesce(sum(amount_minor),0),count(*) FILTER(WHERE stage='deposit'),count(*) FILTER(WHERE stage='balance') INTO paid,dc,bc FROM jcn_order_private.bulk_payment_captures WHERE order_id=oid;
 IF dc<>1 OR bc NOT IN (0,1) OR (bc=0 AND (paid IS DISTINCT FROM p.initial_due_minor::numeric OR o->>'payment_status' IS DISTINCT FROM 'Partially Paid')) OR (bc=1 AND (paid IS DISTINCT FROM p.total_minor::numeric OR o->>'payment_status' IS DISTINCT FROM 'Paid')) THEN RAISE EXCEPTION 'Verified bulk deposit required'; END IF;
 IF EXISTS (SELECT 1 FROM jcn_order_private.bulk_payment_captures WHERE order_id=oid GROUP BY paypal_capture_id HAVING count(*)>1) OR EXISTS (SELECT 1 FROM jcn_order_private.bulk_payment_captures WHERE order_id=oid GROUP BY paypal_order_id HAVING count(*)>1) THEN RAISE EXCEPTION 'Duplicate bulk receipt'; END IF;
 IF action_name IN ('start','ready') THEN
  IF coalesce(actor_id,'') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN RAISE EXCEPTION 'Bulk inventory actor UUID required'; END IF;
  PERFORM 1 FROM public.admin_users WHERE id=actor_id::uuid AND lower(trim(status))='active' AND lower(trim(role)) IN ('inventory_staff','admin') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active bulk inventory staff required'; END IF;
 END IF;
 IF action_name IN ('start','ready','release') AND o->>'cashier_verified_at' IS NULL THEN RAISE EXCEPTION 'Bulk cashier verification required'; END IF;
 IF action_name='release' AND (bc<>1 OR o->>'inventory_prepared_at' IS NULL OR lower(coalesce(o->>'inventory_preparation','')) NOT IN ('ready','ready to ship','prepared')) THEN RAISE EXCEPTION 'Bulk full payment and preparation required'; END IF;
 RETURN true;
END $fn$;
REVOKE ALL ON FUNCTION jcn_order_private.bulk_staff_guard_v1(jsonb,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION jcn_order_private.bulk_staff_guard_v1(jsonb,text,text) TO service_role;

DO $clones$
DECLARE
 ca regprocedure:='public.jcn_cashier_order_action(uuid,uuid,text,integer,text)'::regprocedure;
 iv regprocedure:='public.jcn_inventory_prepare(text,text,integer,jsonb,text)'::regprocedure;
 lc regprocedure:='public.jcn_cashier_order_lifecycle(uuid,uuid,text,integer,text,text,text)'::regprocedure;
 s text; t text; f regprocedure; ca_sql text; iv_sql text; lc_sql text;
BEGIN
 IF md5(pg_get_functiondef(ca))<>'8ddfedca2ed31cc9e942ec4f67a3c6f4' OR md5(pg_get_functiondef(iv))<>'9ec0a13743b6af9b50264d5e7c4bfc0e' OR md5(pg_get_functiondef(lc))<>'0ae4f58b2940fb42b4f9910726b52a88' THEN RAISE EXCEPTION 'STOP: reviewed definitions changed'; END IF;
 IF EXISTS(SELECT 1 FROM pg_proc WHERE pronamespace='jcn_order_private'::regnamespace AND proname IN ('bulk_cashier_action_dryrun','bulk_inventory_prepare_dryrun','bulk_cashier_lifecycle_dryrun')) THEN RAISE EXCEPTION 'STOP existing clone objects'; END IF;
 s:=replace(pg_get_functiondef(ca),E'\r\n',E'\n'); t:=replace(s,'  v_role text;',E'  v_bulk boolean;\n  v_role text;'); IF t=s THEN RAISE EXCEPTION 'Cashier declaration anchor'; END IF; s:=t;
 t:=replace(s,'  -- 05. PREVENT DUPLICATE VERIFICATION',E'  v_bulk := jcn_order_private.bulk_staff_guard_v1(to_jsonb(v_order),p_action,p_actor_id::text);\n  -- 05. PREVENT DUPLICATE VERIFICATION'); IF t=s THEN RAISE EXCEPTION 'Cashier lock anchor'; END IF; s:=t;
 t:=replace(s,'AND v_payment_status <> ''paid'' THEN','AND v_payment_status <> ''paid'' AND NOT v_bulk THEN'); IF t=s THEN RAISE EXCEPTION 'Cashier payment anchor'; END IF; ca_sql:=t;
 s:=replace(pg_get_functiondef(iv),E'\r\n',E'\n'); t:=replace(s,'    item_count integer;',E'    bulk_allowed boolean;\n    item_count integer;'); IF t=s THEN RAISE EXCEPTION 'Inventory declaration anchor'; END IF; s:=t;
 t:=replace(s,'    -- 05. CHECK REVISION',E'    bulk_allowed := jcn_order_private.bulk_staff_guard_v1(to_jsonb(ord),p_action,p_actor);\n    -- 05. CHECK REVISION'); IF t=s THEN RAISE EXCEPTION 'Inventory lock anchor'; END IF; s:=t;
 t:=replace(s,'AND payment_status_value = ''paid''','AND (payment_status_value = ''paid'' OR bulk_allowed)'); IF t=s THEN RAISE EXCEPTION 'Inventory payment anchor'; END IF; iv_sql:=t;
 s:=pg_get_functiondef(lc); t:=replace(s,'  action_state := lower(trim(coalesce(ord.status, '''')));',E'  PERFORM jcn_order_private.bulk_staff_guard_v1(to_jsonb(ord),p_action,p_actor_id::text);\n  action_state := lower(trim(coalesce(ord.status, '''')));'); IF t=s THEN RAISE EXCEPTION 'Lifecycle guard anchor'; END IF; lc_sql:=t;
 EXECUTE replace(ca_sql,'FUNCTION public.jcn_cashier_order_action(','FUNCTION jcn_order_private.bulk_cashier_action_dryrun(');
 EXECUTE replace(iv_sql,'FUNCTION public.jcn_inventory_prepare(','FUNCTION jcn_order_private.bulk_inventory_prepare_dryrun(');
 EXECUTE replace(replace(lc_sql,'FUNCTION public.jcn_cashier_order_lifecycle(','FUNCTION jcn_order_private.bulk_cashier_lifecycle_dryrun('),'public.jcn_cashier_order_action(','jcn_order_private.bulk_cashier_action_dryrun(');
 FOREACH f IN ARRAY ARRAY['jcn_order_private.bulk_cashier_action_dryrun(uuid,uuid,text,integer,text)'::regprocedure,'jcn_order_private.bulk_inventory_prepare_dryrun(text,text,integer,jsonb,text)'::regprocedure,'jcn_order_private.bulk_cashier_lifecycle_dryrun(uuid,uuid,text,integer,text,text,text)'::regprocedure] LOOP
 EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role',f);
 IF has_function_privilege('anon',f::oid,'EXECUTE') OR has_function_privilege('authenticated',f::oid,'EXECUTE') OR has_function_privilege('service_role',f::oid,'EXECUTE') THEN RAISE EXCEPTION 'Unsafe clone ACL'; END IF; END LOOP;
 IF NOT has_function_privilege('service_role','jcn_order_private.bulk_staff_guard_v1(jsonb,text,text)','EXECUTE') OR has_function_privilege('anon','jcn_order_private.bulk_staff_guard_v1(jsonb,text,text)','EXECUTE') OR has_function_privilege('authenticated','jcn_order_private.bulk_staff_guard_v1(jsonb,text,text)','EXECUTE') THEN RAISE EXCEPTION 'Unsafe guard ACL'; END IF;
END $clones$;

DO $prereq$
BEGIN
 IF to_regclass('jcn_order_private.bulk_payment_plans') IS NULL OR to_regclass('jcn_order_private.bulk_payment_attempts') IS NULL OR to_regclass('jcn_order_private.bulk_payment_captures') IS NULL THEN RAISE EXCEPTION 'Bulk ledger prerequisites missing'; END IF;
 IF EXISTS(SELECT 1 FROM pg_proc WHERE pronamespace='jcn_order_private'::regnamespace AND proname IN ('bulk_end_decision_v1','bulk_end_lookup_v1','bulk_end_unfulfilled_dryrun','bulk_due_expirations_dryrun','bulk_legacy_attempt_dryrun','bulk_legacy_settle_dryrun')) THEN RAISE EXCEPTION 'Existing guard objects detected'; END IF;
END $prereq$;

CREATE FUNCTION jcn_order_private.bulk_end_decision_v1(
 o jsonb,r jsonb,p jsonb,has_attempt boolean,has_capture boolean,action_name text,at_time timestamptz
) RETURNS text LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path TO ''
AS $fn$
DECLARE i jsonb; items jsonb; q numeric:=0; custom_qty numeric:=0; recognized boolean:=false;
BEGIN
 items:=o->'inventory_items';
 IF items IS NULL OR items='null'::jsonb THEN items:='[]'::jsonb;
 ELSIF jsonb_typeof(items)='string' THEN
  BEGIN items:=(items#>>'{}')::jsonb;
  EXCEPTION WHEN invalid_text_representation THEN RETURN 'hold'; END;
 END IF;
 IF jsonb_typeof(items) IS DISTINCT FROM 'array' THEN RETURN 'hold'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(items) AS e(value) WHERE jsonb_typeof(e.value) IS DISTINCT FROM 'object') THEN RETURN 'hold'; END IF;
 IF jsonb_typeof(items)='array' THEN
  FOR i IN SELECT value FROM jsonb_array_elements(items) LOOP
   IF i->>'source'='studio-v2' OR EXISTS(SELECT 1 FROM jsonb_each(i) AS k(key,value) WHERE k.key IN ('is_customized','customized','design_id','custom_design','design_data','customization','customization_id','custom_design_request_id','approved_design_id','approved_design_version','design_version','production_snapshot','studio_design_id','studio_approval','model_id') AND k.value NOT IN ('null'::jsonb,'false'::jsonb)) THEN
    recognized:=true;
    IF coalesce(i->>'quantity','') !~ '^[1-9][0-9]{0,5}$' THEN RETURN 'hold'; END IF;
    custom_qty:=custom_qty+(i->>'quantity')::numeric;
   END IF;
  END LOOP;
 END IF;
 IF p IS NULL AND custom_qty<10 AND has_attempt IS FALSE AND has_capture IS FALSE THEN
  IF lower(trim(coalesce(o->>'payment_status','')))='partially paid' OR o->>'payment_plan'='deposit' OR (o->'bulk_payment' IS NOT NULL AND o->'bulk_payment'<>'null'::jsonb) THEN RETURN 'hold'; END IF;
  IF o->>'required_downpayment' IS NOT NULL THEN
   IF o->>'required_downpayment' !~ '^[0-9]+([.][0-9]{1,2})?$' THEN RETURN 'hold'; END IF;
   IF (o->>'required_downpayment')::numeric>0 THEN RETURN 'hold'; END IF;
  END IF;
  RETURN 'regular';
 END IF;
 IF jsonb_typeof(o->'inventory_items') IS DISTINCT FROM 'array' THEN RETURN 'hold'; END IF;
 IF p IS NULL OR NOT recognized OR custom_qty NOT BETWEEN 10 AND 30 OR p->>'environment' IS DISTINCT FROM 'live' OR p->>'order_id' IS DISTINCT FROM o->>'id'
 OR (p->>'custom_quantity')::numeric IS DISTINCT FROM custom_qty
 OR o->>'payment_method' IS DISTINCT FROM 'PayPal'
 OR (o->>'subtotal')::numeric*100 IS DISTINCT FROM (p->>'subtotal_minor')::numeric
 OR (o->>'delivery_fee')::numeric*100 IS DISTINCT FROM (p->>'shipping_minor')::numeric
 OR (o->>'total_amount')::numeric*100 IS DISTINCT FROM (p->>'total_minor')::numeric
 OR o->>'checkout_request_id' IS NULL OR o->>'stock_reserved_at' IS NULL
 OR r IS NULL OR r->>'order_id' IS DISTINCT FROM o->>'id' OR r->>'customer_id' IS DISTINCT FROM o->>'user_id' OR r->>'request_id' IS DISTINCT FROM o->>'checkout_request_id'
 THEN RETURN 'hold'; END IF;
 FOR i IN SELECT value FROM jsonb_array_elements(items) LOOP
  IF i->>'source' IS DISTINCT FROM 'studio-v2' OR i->'is_customized' IS DISTINCT FROM 'true'::jsonb
  OR i->>'approved_design_id' IS DISTINCT FROM o->>'checkout_request_id'
  OR i->>'custom_design_request_id' IS DISTINCT FROM o->>'checkout_request_id'
  OR coalesce(i->>'quantity','') !~ '^[1-9][0-9]?$' THEN RETURN 'hold'; END IF;
  q:=q+(i->>'quantity')::numeric;
 END LOOP;
 IF q IS DISTINCT FROM custom_qty THEN RETURN 'hold'; END IF;
 IF action_name IS NULL OR action_name NOT IN ('cancel','payment-expired') THEN RETURN 'hold'; END IF;
 IF has_attempt IS DISTINCT FROM false OR has_capture IS DISTINCT FROM false
 OR o->>'paypal_order_id' IS NOT NULL OR o->>'paypal_capture_id' IS NOT NULL OR o->>'paypal_refund_id' IS NOT NULL
 OR o->>'paypal_started_at' IS NOT NULL OR o->>'paypal_capture_started_at' IS NOT NULL OR o->>'paypal_verified_at' IS NOT NULL
 OR o->>'paypal_environment' IS NOT NULL OR o->>'paypal_amount_minor' IS NOT NULL
 OR o->>'cashier_verified_at' IS NOT NULL OR o->>'cashier_released_at' IS NOT NULL OR o->>'inventory_prepared_at' IS NOT NULL
 OR o->>'tracking_number' IS NOT NULL OR o->>'aftership_tracking_id' IS NOT NULL
 OR o->>'inventory_preparation' IS DISTINCT FROM 'Queued'
 THEN RETURN 'hold'; END IF;
 IF r->>'ended_at' IS NOT NULL THEN
  IF r->>'end_action'=action_name AND o->>'status'='Cancelled' AND (CASE WHEN action_name='payment-expired' THEN o->>'payment_status'='Expired' ELSE o->>'payment_status' IN ('Unpaid','Pending') END) THEN RETURN 'replay'; END IF;
  RETURN 'hold';
 END IF;
 IF o->>'status' IS NULL OR o->>'status' NOT IN ('Pending','Pending Payment') OR o->>'payment_status' IS NULL OR o->>'payment_status' NOT IN ('Unpaid','Pending')
 OR r->>'payment_expires_at' IS NULL OR at_time IS NULL THEN RETURN 'hold'; END IF;
 IF action_name='payment-expired' AND (r->>'payment_expires_at')::timestamptz>at_time THEN RETURN 'hold'; END IF;
 RETURN 'allow';
END $fn$;

CREATE FUNCTION jcn_order_private.bulk_end_lookup_v1(o jsonb,action_name text,at_time timestamptz)
RETURNS text LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path TO ''
AS $fn$
 SELECT CASE WHEN EXISTS(SELECT 1 FROM jcn_order_private.bulk_reconciliation_cases h WHERE h.order_id=(o->>'id')::uuid) THEN 'hold' ELSE jcn_order_private.bulk_end_decision_v1(o,
 (SELECT to_jsonb(r) FROM jcn_order_private.stock_reservations r WHERE r.order_id=(o->>'id')::uuid),
 (SELECT to_jsonb(p) FROM jcn_order_private.bulk_payment_plans p WHERE p.order_id=(o->>'id')::uuid),
 EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_attempts a WHERE a.order_id=(o->>'id')::uuid),
 EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_captures c WHERE c.order_id=(o->>'id')::uuid),
 action_name,at_time) END
$fn$;
REVOKE ALL ON FUNCTION jcn_order_private.bulk_end_decision_v1(jsonb,jsonb,jsonb,boolean,boolean,text,timestamptz),jcn_order_private.bulk_end_lookup_v1(jsonb,text,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION jcn_order_private.bulk_end_decision_v1(jsonb,jsonb,jsonb,boolean,boolean,text,timestamptz),jcn_order_private.bulk_end_lookup_v1(jsonb,text,timestamptz) TO service_role;

DO $clone$
DECLARE f regprocedure; s text; t text; i int:=0; names text[]:=ARRAY['bulk_end_unfulfilled_dryrun','bulk_due_expirations_dryrun','bulk_legacy_attempt_dryrun','bulk_legacy_settle_dryrun'];
 sigs text[]:=ARRAY['public.jcn_end_unfulfilled_order(uuid,uuid,text)','public.jcn_due_order_expirations()','public.jcn_paypal_attempt(uuid,uuid,text,text,text)','public.jcn_paypal_settle_capture(uuid,uuid,boolean,text,text,text,bigint,text)'];
 hashes text[]:=ARRAY['c6574938f678c0914f3f5a27ea68cb4a','43f7ba01a5b285b40f890888d49dfe4c','6b81e0bb2e77afed3d135ad66ea85f79','904019e884430693bf7b533873280187'];
BEGIN
 FOR i IN 1..4 LOOP
  f:=to_regprocedure(sigs[i]); IF f IS NULL OR md5(pg_get_functiondef(f)) IS DISTINCT FROM hashes[i] THEN RAISE EXCEPTION 'Reviewed function changed: %',sigs[i]; END IF;
  s:=pg_get_functiondef(f);
  IF i=1 THEN
   t:=replace(s,'  if reservation.end_action = p_action',E'  if jcn_order_private.bulk_end_lookup_v1(to_jsonb(ord),p_action,statement_timestamp()) not in (''regular'',''allow'',''replay'') then raise exception ''Bulk order requires payment reconciliation.''; end if;\n  if reservation.end_action = p_action');
  ELSIF i=2 THEN
   t:=replace(s,'  order by r.payment_expires_at',E'    and jcn_order_private.bulk_end_lookup_v1(to_jsonb(o),''payment-expired'',statement_timestamp()) in (''regular'',''allow'')\n  order by r.payment_expires_at');
  ELSE
   t:=replace(s,E'  if not found then raise exception ''Order not found.'' using errcode = ''P0002''; end if;',E'  if not found then raise exception ''Order not found.'' using errcode = ''P0002''; end if;\n  if jcn_order_private.bulk_end_lookup_v1(to_jsonb(ord),''legacy-payment'',statement_timestamp()) <> ''regular'' then raise exception ''Use dedicated bulk payment workflow.''; end if;');
  END IF;
  IF t=s THEN RAISE EXCEPTION 'Missing clone anchor %',sigs[i]; END IF;
  t:=replace(t,'FUNCTION public.'||split_part(split_part(sigs[i],'.',2),'(',1)||'(','FUNCTION jcn_order_private.'||names[i]||'(');
  EXECUTE t;
  EXECUTE 'REVOKE ALL ON FUNCTION jcn_order_private.'||names[i]||'('||split_part(sigs[i],'(',2)||' FROM PUBLIC,anon,authenticated,service_role';
 END LOOP;
END $clone$;
DO $acl_verify$ DECLARE f record; n int:=0; BEGIN
    IF (SELECT count(*) FROM pg_class WHERE relnamespace='jcn_order_private'::regnamespace AND relname IN ('bulk_payment_plans','bulk_payment_captures','bulk_payment_attempts','bulk_payment_balances'))<>4 THEN RAISE EXCEPTION 'Ledger objects missing'; END IF;
    FOR f IN SELECT oid,proname,prosecdef FROM pg_proc WHERE pronamespace IN ('public'::regnamespace,'jcn_order_private'::regnamespace) AND proname IN ('bulk_shipping_fee_v1','create_studio_bulk_order_v1','jcn_studio_v2_commit_bulk_v1','jcn_studio_v2_bulk_payment_v1','bulk_legacy_block_v1','jcn_studio_v2_bulk_read_v1','jcn_studio_v2_bulk_claim_create_v1','bulk_staff_guard_v1','bulk_cashier_action_dryrun','bulk_inventory_prepare_dryrun','bulk_cashier_lifecycle_dryrun','bulk_end_decision_v1','bulk_end_lookup_v1','bulk_end_unfulfilled_dryrun','bulk_due_expirations_dryrun','bulk_legacy_attempt_dryrun','bulk_legacy_settle_dryrun') LOOP
      IF f.prosecdef OR has_function_privilege('anon',f.oid,'EXECUTE') OR has_function_privilege('authenticated',f.oid,'EXECUTE') OR has_function_privilege('service_role',f.oid,'EXECUTE') IS DISTINCT FROM (f.proname NOT LIKE '%_dryrun') THEN RAISE EXCEPTION 'Unexpected function ACL: %',f.proname; END IF;
      n:=n+1;
    END LOOP;
    IF n<>17 THEN RAISE EXCEPTION 'Expected 17 temporary functions, found %',n; END IF;
    IF EXISTS(SELECT 1 FROM pg_class WHERE relnamespace='jcn_order_private'::regnamespace AND relname IN ('bulk_payment_plans','bulk_payment_attempts','bulk_payment_captures') AND NOT relrowsecurity) THEN RAISE EXCEPTION 'Missing RLS'; END IF;
    IF EXISTS(SELECT 1 FROM pg_class WHERE relnamespace='jcn_order_private'::regnamespace AND relname IN ('bulk_payment_plans','bulk_payment_captures','bulk_payment_attempts','bulk_payment_balances') AND (has_table_privilege('anon',oid,'SELECT') OR has_table_privilege('authenticated',oid,'SELECT') OR has_table_privilege('anon',oid,'INSERT') OR has_table_privilege('authenticated',oid,'INSERT'))) THEN RAISE EXCEPTION 'Unexpected browser access'; END IF;
END $acl_verify$;
SELECT 'PASS: corrected candidate assembly and original 17 function ACL checks';

-- Step 12.5: normalized classification, invalid snapshots fail closed; active bulk rows still require native arrays.
-- Proposed atomic application route guard promotion. Review only. No production activation.
-- The exact cloned RPCs above were previously tested in isolation. Here we propose
-- promoting their guard bodies to existing RPC names while preserving their ACL.
DO $promote_review$
DECLARE x record; old_oid regprocedure; clone_oid regprocedure; old_acl aclitem[]; definition text; marker text; replacement text;
BEGIN
 FOR x IN SELECT * FROM (VALUES
 ('public.jcn_cashier_order_action(uuid,uuid,text,integer,text)','jcn_order_private.bulk_cashier_action_dryrun(uuid,uuid,text,integer,text)','8ddfedca2ed31cc9e942ec4f67a3c6f4',true),
 ('public.jcn_inventory_prepare(text,text,integer,jsonb,text)','jcn_order_private.bulk_inventory_prepare_dryrun(text,text,integer,jsonb,text)','9ec0a13743b6af9b50264d5e7c4bfc0e',true),
 ('public.jcn_cashier_order_lifecycle(uuid,uuid,text,integer,text,text,text)','jcn_order_private.bulk_cashier_lifecycle_dryrun(uuid,uuid,text,integer,text,text,text)','0ae4f58b2940fb42b4f9910726b52a88',false),
 ('public.jcn_end_unfulfilled_order(uuid,uuid,text)','jcn_order_private.bulk_end_unfulfilled_dryrun(uuid,uuid,text)','c6574938f678c0914f3f5a27ea68cb4a',false),
 ('public.jcn_due_order_expirations()','jcn_order_private.bulk_due_expirations_dryrun()','43f7ba01a5b285b40f890888d49dfe4c',true),
 ('public.jcn_paypal_attempt(uuid,uuid,text,text,text)','jcn_order_private.bulk_legacy_attempt_dryrun(uuid,uuid,text,text,text)','6b81e0bb2e77afed3d135ad66ea85f79',false),
 ('public.jcn_paypal_settle_capture(uuid,uuid,boolean,text,text,text,bigint,text)','jcn_order_private.bulk_legacy_settle_dryrun(uuid,uuid,boolean,text,text,text,bigint,text)','904019e884430693bf7b533873280187',false)
 ) AS v(original,clone,expected_hash,service_allowed) LOOP
  old_oid:=to_regprocedure(x.original);clone_oid:=to_regprocedure(x.clone);
  IF old_oid IS NULL OR clone_oid IS NULL OR md5(pg_get_functiondef(old_oid)) IS DISTINCT FROM x.expected_hash OR has_function_privilege('service_role',old_oid,'EXECUTE') IS DISTINCT FROM x.service_allowed OR has_function_privilege('anon',old_oid,'EXECUTE') OR has_function_privilege('authenticated',old_oid,'EXECUTE') THEN RAISE EXCEPTION 'STOP: unreviewed original %',x.original; END IF;
  SELECT proacl INTO old_acl FROM pg_proc WHERE oid=old_oid;
  definition:=pg_get_functiondef(clone_oid);
  marker:='FUNCTION '||split_part(x.clone,'(',1)||'(';
  replacement:='FUNCTION '||split_part(x.original,'(',1)||'(';
  IF (length(definition)-length(replace(definition,marker,'')))/length(marker)<>1 THEN RAISE EXCEPTION 'STOP: clone definition anchor %',x.clone; END IF;
  definition:=replace(definition,marker,replacement);
  IF x.original LIKE 'public.jcn_cashier_order_lifecycle(%' THEN
   definition:=replace(definition,'jcn_order_private.bulk_cashier_action_dryrun(','public.jcn_cashier_order_action(');
  END IF;
  EXECUTE definition;
  IF (SELECT proacl FROM pg_proc WHERE oid=old_oid) IS DISTINCT FROM old_acl OR has_function_privilege('service_role',old_oid,'EXECUTE') IS DISTINCT FROM x.service_allowed OR has_function_privilege('anon',old_oid,'EXECUTE') OR has_function_privilege('authenticated',old_oid,'EXECUTE') THEN RAISE EXCEPTION 'STOP: original ACL changed %',x.original; END IF;
 END LOOP;
END $promote_review$;
-- Block bulk creation and settlement in this rehearsal. Do not grant the private clones.
REVOKE EXECUTE ON FUNCTION public.jcn_studio_v2_commit_bulk_v1(uuid,uuid,integer,uuid,jsonb,jsonb,jsonb), public.jcn_studio_v2_bulk_payment_v1(uuid,uuid,text,text,uuid,text,text,bigint,text), public.jcn_studio_v2_bulk_claim_create_v1(uuid,uuid,text,uuid), jcn_order_private.create_studio_bulk_order_v1(uuid,uuid,integer,uuid,jsonb,jsonb) FROM service_role;
DO $locked$ BEGIN
 IF has_function_privilege('service_role','public.jcn_studio_v2_commit_bulk_v1(uuid,uuid,integer,uuid,jsonb,jsonb,jsonb)','EXECUTE') OR has_function_privilege('service_role','public.jcn_studio_v2_bulk_payment_v1(uuid,uuid,text,text,uuid,text,text,bigint,text)','EXECUTE') OR has_function_privilege('service_role','public.jcn_studio_v2_bulk_claim_create_v1(uuid,uuid,text,uuid)','EXECUTE') THEN RAISE EXCEPTION 'STOP: bulk mutations not locked'; END IF;
END $locked$;
SELECT 'REVIEW: 7 proposed existing-RPC guard promotions preserve audited ACL; mutations locked';

DO $reconciliation_acl$ BEGIN
 IF has_function_privilege('service_role','public.jcn_studio_v2_bulk_request_reconciliation_v1(uuid,uuid,text)','EXECUTE') OR has_function_privilege('anon','public.jcn_studio_v2_bulk_request_reconciliation_v1(uuid,uuid,text)','EXECUTE') OR has_function_privilege('authenticated','public.jcn_studio_v2_bulk_request_reconciliation_v1(uuid,uuid,text)','EXECUTE') OR has_table_privilege('service_role','jcn_order_private.bulk_reconciliation_cases','INSERT') OR has_table_privilege('service_role','jcn_order_private.bulk_reconciliation_cases','UPDATE') OR has_table_privilege('service_role','jcn_order_private.bulk_reconciliation_cases','DELETE') THEN RAISE EXCEPTION 'Reconciliation ACL unsafe'; END IF;
END $reconciliation_acl$;
SELECT 'PASS: reconciliation journal owner-only write gates';





-- COMPONENT: jcn_bulk_production_foundation_REVIEW_ONLY.sql
-- JCN Step 14B.5B.2
-- Production migration foundation.
-- REVIEW ONLY: not authorized for main execution.



SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $preflight$
BEGIN
    IF to_regclass('public.orders') IS NULL
       OR to_regclass('public.customer_users') IS NULL
       OR to_regclass('public.admin_users') IS NULL
       OR to_regclass('public.graphic_design_requests') IS NULL
       OR to_regnamespace('jcn_order_private') IS NULL
    THEN
        RAISE EXCEPTION 'Required JCN schema unavailable';
    END IF;
END
$preflight$;

CREATE TABLE jcn_order_private.bulk_production_configuration (
    singleton boolean PRIMARY KEY DEFAULT true
        CHECK (singleton IS TRUE),

    contract_version integer NOT NULL DEFAULT 1
        CHECK (contract_version = 1),

    environment text NOT NULL DEFAULT 'live'
        CHECK (environment = 'live'),

    currency text NOT NULL DEFAULT 'PHP'
        CHECK (currency = 'PHP'),

    activation_enabled boolean NOT NULL DEFAULT false,

    created_at timestamptz NOT NULL
        DEFAULT statement_timestamp(),

    activated_at timestamptz,

    CHECK (
        activation_enabled IS FALSE
        OR activated_at IS NOT NULL
    )
);

ALTER TABLE
    jcn_order_private.bulk_production_configuration
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
    jcn_order_private.bulk_production_configuration
    FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO
    jcn_order_private.bulk_production_configuration
    (singleton, activation_enabled)
VALUES
    (true, false);

CREATE FUNCTION public.jcn_bulk_production_contract_v1()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
    SELECT jsonb_build_object(
        'version', contract_version,
        'identity', 'jcn-bulk-main-production-v1',
        'environment', environment,
        'currency', currency,
        'ready', false
    )
    FROM jcn_order_private.bulk_production_configuration
    WHERE singleton IS TRUE;
$function$;

REVOKE ALL ON FUNCTION
    public.jcn_bulk_production_contract_v1()
    FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.jcn_bulk_production_contract_v1()
    TO service_role;

-- Activation deliberately unavailable in this foundation.
-- Transaction RPCs and permissions require separate review.



-- COMPONENT: jcn_bulk_production_authorization_REVIEW_ONLY.sql
-- REVIEW ONLY.
-- Requires production foundation within the same
-- isolated rehearsal transaction.

CREATE FUNCTION jcn_order_private.assert_bulk_production_v1()
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $function$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM jcn_order_private.bulk_production_configuration
        WHERE singleton IS TRUE
          AND contract_version = 1
          AND environment = 'live'
          AND currency = 'PHP'
          AND activation_enabled IS TRUE
          AND activated_at IS NOT NULL
    ) THEN
        RAISE EXCEPTION
            'Production bulk transactions disabled'
            USING ERRCODE = '42501';
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION
    jcn_order_private.assert_bulk_production_v1()
    FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION jcn_order_private.assert_bulk_customer_v1(
    p_customer_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $function$
BEGIN
    PERFORM jcn_order_private.assert_bulk_production_v1();

    PERFORM 1
    FROM public.customer_users
    WHERE id = p_customer_id
      AND lower(trim(status)) = 'active'
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Active customer required'
            USING ERRCODE = '42501';
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION
    jcn_order_private.assert_bulk_customer_v1(uuid)
    FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION jcn_order_private.assert_bulk_staff_v1(
    p_actor_id uuid,
    p_action text
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $function$
DECLARE
    actor_role text;
BEGIN
    PERFORM jcn_order_private.assert_bulk_production_v1();

    SELECT lower(trim(role))
    INTO actor_role
    FROM public.admin_users
    WHERE id = p_actor_id
      AND lower(trim(status)) = 'active'
    FOR SHARE;

    IF NOT FOUND OR actor_role IS NULL THEN
        RAISE EXCEPTION 'Active staff required'
            USING ERRCODE = '42501';
    END IF;

    IF p_action IS NULL OR NOT (
        CASE
            WHEN p_action IN ('verify-order', 'release')
                THEN actor_role IN ('cashier', 'admin')
            WHEN p_action IN ('start', 'ready')
                THEN actor_role IN ('inventory_staff', 'admin')
            WHEN p_action IN ('refund', 'report', 'close-refund')
                THEN actor_role = 'admin'
            ELSE false
        END
    ) THEN
        RAISE EXCEPTION 'Staff action not authorized'
            USING ERRCODE = '42501';
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION
    jcn_order_private.assert_bulk_staff_v1(uuid,text)
    FROM PUBLIC, anon, authenticated, service_role;

-- Mandatory composition with the protected migration.
-- No independent production execution.

-- COMPONENT: jcn_bulk_production_checkout_REVIEW_ONLY.sql
-- REVIEW ONLY: compose inside isolated rehearsal.
-- Requires reviewed live-compatible transaction core.
-- Do not execute directly on main Supabase.

CREATE FUNCTION public.jcn_bulk_production_commit_v1(
    p_customer_id uuid,
    p_review_id uuid,
    p_version integer,
    p_request_id uuid,
    p_expected_design jsonb,
    p_expected_address jsonb,
    p_payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    result jsonb;
    saved_order_id uuid;
BEGIN
    PERFORM jcn_order_private.assert_bulk_customer_v1(
        p_customer_id
    );

    IF p_review_id IS NULL
       OR p_request_id IS DISTINCT FROM p_review_id
       OR p_version IS NULL
       OR p_version < 1
       OR p_payload->>'payment_method'
            IS DISTINCT FROM 'PayPal'
       OR p_payload->>'user_id'
            IS DISTINCT FROM p_customer_id::text
    THEN
        RAISE EXCEPTION 'Invalid production checkout';
    END IF;

    PERFORM 1
    FROM public.graphic_design_requests
    WHERE id = p_review_id
      AND user_id = p_customer_id
      AND revision = p_version
      AND status = 'Finalized'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Approved design unavailable';
    END IF;

    result := public.jcn_studio_v2_commit_bulk_v1(
        p_customer_id,
        p_review_id,
        p_version,
        p_request_id,
        p_expected_design,
        p_expected_address,
        p_payload
    );

    SELECT order_id
    INTO saved_order_id
    FROM public.graphic_design_requests
    WHERE id = p_review_id
      AND user_id = p_customer_id;

    IF saved_order_id IS NULL THEN
        RAISE EXCEPTION 'Order linkage unavailable';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.orders o
        JOIN jcn_order_private.bulk_payment_plans p
          ON p.order_id = o.id
        WHERE o.id = saved_order_id
          AND o.user_id = p_customer_id
          AND o.checkout_request_id = p_request_id
          AND o.payment_method = 'PayPal'
          AND p.environment = 'live'
          AND p.custom_quantity BETWEEN 10 AND 30
          AND p.subtotal_minor = o.subtotal * 100
          AND p.shipping_minor = o.delivery_fee * 100
          AND p.total_minor = o.total_amount * 100
    ) THEN
        RAISE EXCEPTION
            'Production ledger verification failed';
    END IF;

    RETURN result;
END;
$function$;

REVOKE ALL ON FUNCTION
    public.jcn_bulk_production_commit_v1(
        uuid,uuid,integer,uuid,jsonb,jsonb,jsonb
    )
    FROM PUBLIC, anon, authenticated, service_role;

-- No EXECUTE grant until production core validation.

-- COMPONENT: jcn_bulk_production_transactions_REVIEW_ONLY.sql
-- REVIEW ONLY.
-- Requires live transaction core and production authorization.
-- No production execution or grants authorized.

CREATE FUNCTION public.jcn_bulk_production_payment_v1(
    p_order_id uuid,
    p_customer_id uuid,
    p_stage text,
    p_action text,
    p_request_id uuid,
    p_paypal_id text DEFAULT NULL,
    p_capture_id text DEFAULT NULL,
    p_amount_minor bigint DEFAULT NULL,
    p_currency text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
    PERFORM jcn_order_private.assert_bulk_customer_v1(
        p_customer_id
    );

    PERFORM 1
    FROM public.orders o
    JOIN jcn_order_private.bulk_payment_plans p
      ON p.order_id = o.id
    WHERE o.id = p_order_id
      AND o.user_id = p_customer_id
      AND p.environment = 'live'
    FOR UPDATE OF o;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Owned live bulk order required';
    END IF;

    IF p_stage IS NULL
       OR p_stage NOT IN ('deposit','balance')
       OR p_action IS NULL
       OR p_action NOT IN ('prepare','bind','claim','settle')
       OR p_request_id IS NULL
    THEN
        RAISE EXCEPTION 'Invalid payment operation';
    END IF;

    IF p_action = 'settle' AND (
        p_currency IS DISTINCT FROM 'PHP'
        OR p_amount_minor IS NULL
        OR p_amount_minor <= 0
        OR coalesce(p_capture_id,'') !~ '^[A-Za-z0-9_-]{1,64}$'
    ) THEN
        RAISE EXCEPTION 'Invalid settlement evidence';
    END IF;

    RETURN public.jcn_studio_v2_bulk_payment_v1(
        p_order_id,
        p_customer_id,
        p_stage,
        p_action,
        p_request_id,
        p_paypal_id,
        p_capture_id,
        p_amount_minor,
        p_currency
    );
END;
$function$;

CREATE FUNCTION public.jcn_bulk_production_claim_v1(
    p_customer_id uuid,
    p_order_id uuid,
    p_stage text,
    p_request_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
    PERFORM jcn_order_private.assert_bulk_customer_v1(
        p_customer_id
    );

    PERFORM 1
    FROM public.orders o
    JOIN jcn_order_private.bulk_payment_plans p
      ON p.order_id = o.id
    WHERE o.id = p_order_id
      AND o.user_id = p_customer_id
      AND p.environment = 'live'
    FOR UPDATE OF o;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Owned live bulk order required';
    END IF;

    RETURN public.jcn_studio_v2_bulk_claim_create_v1(
        p_customer_id,
        p_order_id,
        p_stage,
        p_request_id
    );
END;
$function$;

CREATE FUNCTION public.jcn_bulk_production_reconciliation_v1(
    p_customer_id uuid,
    p_order_id uuid,
    p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
    PERFORM jcn_order_private.assert_bulk_customer_v1(
        p_customer_id
    );

    PERFORM 1
    FROM public.orders o
    JOIN jcn_order_private.bulk_payment_plans p
      ON p.order_id = o.id
    WHERE o.id = p_order_id
      AND o.user_id = p_customer_id
      AND p.environment = 'live'
    FOR UPDATE OF o;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Owned live bulk order required';
    END IF;

    IF p_reason IS NULL OR
       p_reason NOT IN ('refund-request','uncertain-payment')
    THEN
        RAISE EXCEPTION 'Invalid reconciliation reason';
    END IF;

    RETURN public.jcn_studio_v2_bulk_request_reconciliation_v1(
        p_customer_id,
        p_order_id,
        p_reason
    );
END;
$function$;

CREATE FUNCTION public.jcn_bulk_production_staff_v1(
    p_order_id uuid,
    p_actor_id uuid,
    p_action text,
    p_revision integer,
    p_key text,
    p_checked jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    result jsonb;
BEGIN
    PERFORM jcn_order_private.assert_bulk_staff_v1(
        p_actor_id,
        p_action
    );

    IF p_action IS NULL OR p_action NOT IN (
        'verify-order','release','start','ready'
    ) THEN
        RAISE EXCEPTION 'Invalid staff operation';
    END IF;

    IF p_revision IS NULL OR p_revision < 0 THEN
        RAISE EXCEPTION 'Invalid order revision';
    END IF;

    PERFORM 1
    FROM public.orders o
    JOIN jcn_order_private.bulk_payment_plans p
      ON p.order_id = o.id
    WHERE o.id = p_order_id
      AND p.environment = 'live'
    FOR UPDATE OF o;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Live bulk order required';
    END IF;

    IF p_action IN ('verify-order','release') THEN
        result := public.jcn_cashier_order_action(
            p_order_id,
            p_actor_id,
            p_action,
            p_revision,
            p_key
        );

        RETURN jsonb_build_object(
            'order_id', result->'id',
            'status', result->'status',
            'revision', result->'cashier_revision',
            'verified',
                result->>'cashier_verified_at' IS NOT NULL,
            'released',
                result->>'cashier_released_at' IS NOT NULL
        );
    END IF;

    result := public.jcn_inventory_prepare(
        p_order_id::text,
        p_action,
        p_revision,
        p_checked,
        p_actor_id::text
    );

    RETURN jsonb_build_object(
        'order_id', p_order_id,
        'status', result->'status',
        'revision', result->'revision',
        'preparation', result->'preparation'
    );
END;
$function$;

REVOKE ALL ON FUNCTION
    public.jcn_bulk_production_payment_v1(
        uuid,uuid,text,text,uuid,text,text,bigint,text
    ),
    public.jcn_bulk_production_claim_v1(
        uuid,uuid,text,uuid
    ),
    public.jcn_bulk_production_reconciliation_v1(
        uuid,uuid,text
    ),
    public.jcn_bulk_production_staff_v1(
        uuid,uuid,text,integer,text,jsonb
    )
FROM PUBLIC, anon, authenticated, service_role;

-- All production entry points remain locked.

-- COMPONENT: jcn_bulk_production_finance_REVIEW_ONLY.sql
-- STEP 14B.5B.8
-- FINANCIAL TRANSACTION CANDIDATE
-- REVIEW ONLY.
-- Requires guarded disposable transaction assembly.
-- Do not execute independently or on main Supabase.

CREATE TABLE jcn_order_private.bulk_refund_receipts (
 order_id uuid NOT NULL, stage text NOT NULL,
 request_id uuid NOT NULL UNIQUE, actor_id uuid NOT NULL REFERENCES public.admin_users(id),
 capture_id text NOT NULL, amount_minor bigint NOT NULL CHECK(amount_minor>0),
 refund_id text UNIQUE CHECK(refund_id ~ '^[A-Za-z0-9_-]{1,64}$'),
 claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(), verified_at timestamptz,
 PRIMARY KEY(order_id,stage), FOREIGN KEY(order_id,stage) REFERENCES jcn_order_private.bulk_payment_captures(order_id,stage),
 CHECK(verified_at IS NULL OR refund_id IS NOT NULL)
);
ALTER TABLE jcn_order_private.bulk_refund_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON jcn_order_private.bulk_refund_receipts FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.jcn_bulk_production_refund_v1(p_order_id uuid,p_actor_id uuid,p_stage text,p_action text,p_request_id uuid DEFAULT NULL,p_refund_id text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE o public.orders%ROWTYPE; p jcn_order_private.bulk_payment_plans%ROWTYPE; c jcn_order_private.bulk_payment_captures%ROWTYPE; r jcn_order_private.bulk_refund_receipts%ROWTYPE; claimed boolean:=false;
BEGIN
 PERFORM jcn_order_private.assert_bulk_production_v1();
 PERFORM 1 FROM public.admin_users WHERE id=p_actor_id AND lower(trim(role))='admin' AND lower(trim(status))='active' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Admin required'; END IF;
 IF p_stage IS NULL OR p_stage NOT IN ('deposit','balance') OR p_action IS NULL OR p_action NOT IN ('claim','read','bind','settle') THEN RAISE EXCEPTION 'Invalid refund action'; END IF;
 SELECT * INTO o FROM public.orders WHERE id=p_order_id FOR UPDATE;
 IF NOT FOUND OR o.cashier_released_at IS NOT NULL OR coalesce(o.status,'') NOT IN ('Pending','Pending Payment','Processing','Preparing') OR o.paypal_refund_id IS NOT NULL OR o.payment_method IS DISTINCT FROM 'PayPal' OR o.paypal_environment IS DISTINCT FROM 'live' THEN RAISE EXCEPTION 'Order not eligible for automated refund'; END IF;
 SELECT * INTO p FROM jcn_order_private.bulk_payment_plans WHERE order_id=o.id AND environment='live';
 IF NOT FOUND OR o.subtotal*100 IS DISTINCT FROM p.subtotal_minor::numeric OR o.delivery_fee*100 IS DISTINCT FROM p.shipping_minor::numeric OR o.total_amount*100 IS DISTINCT FROM p.total_minor::numeric THEN RAISE EXCEPTION 'Refund plan mismatch'; END IF;
 IF NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_reconciliation_cases h WHERE h.order_id=o.id AND h.customer_id=o.user_id AND h.reason='refund-request') THEN RAISE EXCEPTION 'Customer refund request required'; END IF;
 IF EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_attempts a WHERE a.order_id=o.id AND NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_captures x WHERE x.order_id=a.order_id AND x.stage=a.stage)) THEN RAISE EXCEPTION 'Unresolved payment attempt'; END IF;
 SELECT * INTO c FROM jcn_order_private.bulk_payment_captures WHERE order_id=o.id AND stage=p_stage AND environment='live' AND currency='PHP';
 IF NOT FOUND THEN RAISE EXCEPTION 'Verified capture required'; END IF;
 SELECT * INTO r FROM jcn_order_private.bulk_refund_receipts WHERE order_id=o.id AND stage=p_stage FOR UPDATE;
 IF NOT FOUND THEN
  IF p_action<>'claim' OR p_request_id IS NULL THEN RAISE EXCEPTION 'Refund not claimed'; END IF;
  INSERT INTO jcn_order_private.bulk_refund_receipts(order_id,stage,request_id,actor_id,capture_id,amount_minor) VALUES(o.id,p_stage,p_request_id,p_actor_id,c.paypal_capture_id,c.amount_minor) RETURNING * INTO r;
  claimed:=true;
 END IF;
 IF r.capture_id IS DISTINCT FROM c.paypal_capture_id OR r.amount_minor IS DISTINCT FROM c.amount_minor THEN RAISE EXCEPTION 'Refund capture mismatch'; END IF;
 IF p_action IN ('bind','settle') THEN
  IF p_request_id IS DISTINCT FROM r.request_id OR coalesce(p_refund_id,'') !~ '^[A-Za-z0-9_-]{1,64}$' OR (r.refund_id IS NOT NULL AND r.refund_id<>p_refund_id) THEN RAISE EXCEPTION 'Refund reference mismatch'; END IF;
  UPDATE jcn_order_private.bulk_refund_receipts SET refund_id=p_refund_id,verified_at=CASE WHEN p_action='settle' THEN coalesce(verified_at,clock_timestamp()) ELSE verified_at END WHERE order_id=o.id AND stage=p_stage RETURNING * INTO r;
 END IF;
 RETURN jsonb_build_object('order_id',o.id,'stage',p_stage,'request_id',r.request_id,'capture_id',r.capture_id,'amount_minor',r.amount_minor,'refund_id',r.refund_id,'claimed',claimed,'status',CASE WHEN r.verified_at IS NOT NULL THEN 'completed' WHEN r.refund_id IS NOT NULL THEN 'pending' ELSE 'uncertain' END);
END $f$;
CREATE FUNCTION public.jcn_bulk_production_refund_status_v1(p_customer_id uuid,p_order_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE paid bigint; refunded bigint; held boolean; uncertain boolean;
BEGIN
 PERFORM jcn_order_private.assert_bulk_production_v1();
 IF NOT EXISTS(SELECT 1 FROM public.orders o JOIN public.customer_users u ON u.id=o.user_id JOIN jcn_order_private.bulk_payment_plans p ON p.order_id=o.id WHERE o.id=p_order_id AND o.user_id=p_customer_id AND lower(trim(u.status))='active' AND p.environment='live') THEN RAISE EXCEPTION 'Owned bulk order required'; END IF;
 SELECT coalesce(sum(amount_minor),0) INTO paid FROM jcn_order_private.bulk_payment_captures WHERE order_id=p_order_id;
 SELECT coalesce(sum(amount_minor),0) INTO refunded FROM jcn_order_private.bulk_refund_receipts WHERE order_id=p_order_id AND verified_at IS NOT NULL;
 SELECT EXISTS(SELECT 1 FROM jcn_order_private.bulk_reconciliation_cases WHERE order_id=p_order_id) INTO held;
 SELECT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_attempts a WHERE a.order_id=p_order_id AND NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_captures c WHERE c.order_id=a.order_id AND c.stage=a.stage)) INTO uncertain;
 RETURN jsonb_build_object('order_id',p_order_id,'captured_minor',paid,'refunded_minor',refunded,'net_paid_minor',paid-refunded,'hold',held,'status',CASE WHEN held AND paid>0 AND refunded=paid AND NOT uncertain THEN 'refund-confirmed' WHEN held THEN 'review-required' ELSE 'no-hold' END);
END $f$;
REVOKE ALL ON FUNCTION public.jcn_bulk_production_refund_v1(uuid,uuid,text,text,uuid,text),public.jcn_bulk_production_refund_status_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Separate read-only staff projection; no browser role has direct access.
CREATE FUNCTION public.jcn_bulk_production_staff_view_v1(p_actor_id uuid,p_order_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE role_name text; o public.orders%ROWTYPE; p jcn_order_private.bulk_payment_plans%ROWTYPE; paid bigint; refunded bigint; held boolean; receipts jsonb; items jsonb; can_work boolean;
BEGIN
 PERFORM jcn_order_private.assert_bulk_production_v1();
 SELECT lower(trim(role)) INTO role_name FROM public.admin_users WHERE id=p_actor_id AND lower(trim(status))='active';
 IF NOT FOUND OR coalesce(role_name,'') NOT IN ('admin','cashier','inventory_staff') THEN RAISE EXCEPTION 'Staff role not authorized'; END IF;
 SELECT * INTO o FROM public.orders WHERE id=p_order_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Bulk order unavailable'; END IF;
 SELECT * INTO p FROM jcn_order_private.bulk_payment_plans WHERE order_id=o.id AND environment='live';
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT coalesce(sum(amount_minor),0),coalesce(jsonb_agg(jsonb_build_object('stage',stage,'amount_minor',amount_minor,'verified_at',verified_at) ORDER BY stage),'[]'::jsonb) INTO paid,receipts FROM jcn_order_private.bulk_payment_captures WHERE order_id=o.id;
 SELECT coalesce(sum(amount_minor),0) INTO refunded FROM jcn_order_private.bulk_refund_receipts WHERE order_id=o.id AND verified_at IS NOT NULL;
 SELECT EXISTS(SELECT 1 FROM jcn_order_private.bulk_reconciliation_cases WHERE order_id=o.id) INTO held;
 items:=to_jsonb(o)->'inventory_items';
 IF jsonb_typeof(items) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Bulk items invalid'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('title',x.value->>'title','size',x.value->>'size','color',x.value->>'color','quantity',x.value->'quantity') ORDER BY x.n),'[]'::jsonb) INTO items FROM jsonb_array_elements(items) WITH ORDINALITY x(value,n);
 can_work:=NOT held AND paid>=p.initial_due_minor AND o.status IN ('Processing','Preparing','To Ship') AND o.cashier_released_at IS NULL;
 RETURN jsonb_build_object('order_id',o.id,'role',role_name,'captured_minor',paid,'outstanding_minor',p.total_minor-paid,'refunded_minor',refunded,'hold',held,'receipts',receipts,'items',items,
 'cashier_revision',o.cashier_revision,'inventory_revision',o.inventory_revision,
 'can_verify',can_work AND o.cashier_verified_at IS NULL AND role_name IN ('admin','cashier'),
 'can_release',can_work AND paid=p.total_minor AND o.cashier_verified_at IS NOT NULL AND o.inventory_prepared_at IS NOT NULL AND lower(coalesce(o.inventory_preparation,'')) IN ('ready','ready to ship','prepared') AND role_name IN ('admin','cashier'),
 'can_start',can_work AND o.cashier_verified_at IS NOT NULL AND lower(coalesce(o.inventory_preparation,''))='queued' AND role_name IN ('admin','inventory_staff'),
 'can_ready',can_work AND o.cashier_verified_at IS NOT NULL AND lower(coalesce(o.inventory_preparation,''))='preparing' AND role_name IN ('admin','inventory_staff'),
 'can_refund',role_name='admin' AND held AND o.cashier_released_at IS NULL AND o.status IN ('Pending','Pending Payment','Processing','Preparing') AND EXISTS(SELECT 1 FROM jcn_order_private.bulk_reconciliation_cases WHERE order_id=o.id AND reason='refund-request') AND NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_attempts a WHERE a.order_id=o.id AND NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_captures x WHERE x.order_id=a.order_id AND x.stage=a.stage)));
END $f$;
REVOKE ALL ON FUNCTION public.jcn_bulk_production_staff_view_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;


-- Local rehearsal only. No live stock restoration or provider call.
-- Activation remains disabled during schema assembly.
CREATE TABLE jcn_order_private.bulk_refund_dispositions (
 order_id uuid PRIMARY KEY REFERENCES jcn_order_private.bulk_payment_plans(order_id),
 actor_id uuid NOT NULL REFERENCES public.admin_users(id),
 request_id uuid NOT NULL UNIQUE,
 refunded_minor bigint NOT NULL CHECK(refunded_minor>0),
 disposition text NOT NULL CHECK(disposition='quarantine'),
 finalized_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE jcn_order_private.bulk_refund_dispositions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON jcn_order_private.bulk_refund_dispositions FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.jcn_bulk_production_close_refund_v1(p_order_id uuid,p_actor_id uuid,p_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE o public.orders%ROWTYPE; p jcn_order_private.bulk_payment_plans%ROWTYPE; r jcn_order_private.stock_reservations%ROWTYPE; d jcn_order_private.bulk_refund_dispositions%ROWTYPE; paid bigint; refunded bigint;
BEGIN
 PERFORM jcn_order_private.assert_bulk_production_v1();
 PERFORM 1 FROM public.admin_users WHERE id=p_actor_id AND lower(trim(role))='admin' AND lower(trim(status))='active' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Admin required'; END IF;
 IF p_request_id IS NULL THEN RAISE EXCEPTION 'Request required'; END IF;
 SELECT * INTO o FROM public.orders WHERE id=p_order_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Order unavailable'; END IF;
 SELECT * INTO d FROM jcn_order_private.bulk_refund_dispositions WHERE order_id=o.id;
 IF FOUND THEN
  IF o.status IS DISTINCT FROM 'Cancelled' OR o.payment_status IS DISTINCT FROM 'Refunded' OR o.refunded_at IS NULL THEN RAISE EXCEPTION 'Disposition requires reconciliation'; END IF;
  RETURN jsonb_build_object('order_id',o.id,'status','Cancelled','disposition',d.disposition,'refunded_minor',d.refunded_minor,'replayed',true);
 END IF;
 IF o.cashier_released_at IS NOT NULL OR nullif(trim(coalesce(o.tracking_number,'')),'') IS NOT NULL OR coalesce(o.status,'') NOT IN ('Pending','Pending Payment','Processing','Preparing') OR o.payment_method IS DISTINCT FROM 'PayPal' OR o.paypal_environment IS DISTINCT FROM 'live' OR o.refunded_at IS NOT NULL OR o.paypal_refund_id IS NOT NULL OR o.stock_reserved_at IS NULL THEN RAISE EXCEPTION 'Order not eligible for refund closure'; END IF;
 SELECT * INTO p FROM jcn_order_private.bulk_payment_plans WHERE order_id=o.id AND environment='live';
 IF NOT FOUND OR o.total_amount*100 IS DISTINCT FROM p.total_minor::numeric THEN RAISE EXCEPTION 'Plan mismatch'; END IF;
 SELECT * INTO r FROM jcn_order_private.stock_reservations WHERE order_id=o.id FOR UPDATE;
 IF NOT FOUND OR r.customer_id IS DISTINCT FROM o.user_id OR r.ended_at IS NOT NULL OR r.end_action IS NOT NULL THEN RAISE EXCEPTION 'Reservation unavailable'; END IF;
 IF NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_reconciliation_cases h WHERE h.order_id=o.id AND h.customer_id=o.user_id AND h.reason='refund-request') THEN RAISE EXCEPTION 'Refund request required'; END IF;
 IF EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_attempts a WHERE a.order_id=o.id AND NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_captures c WHERE c.order_id=a.order_id AND c.stage=a.stage)) THEN RAISE EXCEPTION 'Unresolved payment attempt'; END IF;
 SELECT coalesce(sum(c.amount_minor),0),coalesce(sum(q.amount_minor) FILTER(WHERE q.verified_at IS NOT NULL AND q.capture_id=c.paypal_capture_id AND q.amount_minor=c.amount_minor AND q.refund_id IS NOT NULL),0) INTO paid,refunded FROM jcn_order_private.bulk_payment_captures c LEFT JOIN jcn_order_private.bulk_refund_receipts q ON q.order_id=c.order_id AND q.stage=c.stage WHERE c.order_id=o.id AND c.environment='live' AND c.currency='PHP';
 IF paid<=0 OR paid>p.total_minor OR refunded<>paid OR EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_captures c WHERE c.order_id=o.id AND (c.environment IS DISTINCT FROM 'live' OR c.currency IS DISTINCT FROM 'PHP')) THEN RAISE EXCEPTION 'Full verified refund required'; END IF;
 INSERT INTO jcn_order_private.bulk_refund_dispositions(order_id,actor_id,request_id,refunded_minor,disposition) VALUES(o.id,p_actor_id,p_request_id,refunded,'quarantine');
 UPDATE public.orders SET status='Cancelled',payment_status='Refunded',refunded_at=clock_timestamp() WHERE id=o.id;
 -- Retain hold and reservation. Physical stock disposition is a separate authorized operation.
 RETURN jsonb_build_object('order_id',o.id,'status','Cancelled','disposition','quarantine','refunded_minor',refunded,'replayed',false);
END $f$;
CREATE FUNCTION public.jcn_bulk_production_financial_report_v1(p_actor_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE result jsonb;
BEGIN
 PERFORM jcn_order_private.assert_bulk_production_v1();
 PERFORM 1 FROM public.admin_users WHERE id=p_actor_id AND lower(trim(role))='admin' AND lower(trim(status))='active';
 IF NOT FOUND THEN RAISE EXCEPTION 'Admin required'; END IF;
 WITH ledger AS (
  SELECT p.order_id,o.order_number,o.status,p.total_minor,
   coalesce(c.paid,0)::bigint AS captured_minor,coalesce(q.refunded,0)::bigint AS refunded_minor,
   EXISTS(SELECT 1 FROM jcn_order_private.bulk_reconciliation_cases h WHERE h.order_id=p.order_id) AS hold,
   d.disposition,d.finalized_at,
   (d.order_id IS NULL AND o.status IN ('Pending','Pending Payment','Processing','Preparing') AND o.cashier_released_at IS NULL AND nullif(trim(coalesce(o.tracking_number,'')),'') IS NULL AND coalesce(c.paid,0)>0 AND coalesce(c.paid,0)=coalesce(q.refunded,0) AND EXISTS(SELECT 1 FROM jcn_order_private.bulk_reconciliation_cases h WHERE h.order_id=p.order_id AND h.reason='refund-request') AND NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_attempts a WHERE a.order_id=p.order_id AND NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_captures x WHERE x.order_id=a.order_id AND x.stage=a.stage))) AS can_close
  FROM jcn_order_private.bulk_payment_plans p JOIN public.orders o ON o.id=p.order_id
  LEFT JOIN LATERAL (SELECT sum(amount_minor) AS paid FROM jcn_order_private.bulk_payment_captures WHERE order_id=p.order_id AND environment='live' AND currency='PHP') c ON true
  LEFT JOIN LATERAL (SELECT sum(amount_minor) AS refunded FROM jcn_order_private.bulk_refund_receipts WHERE order_id=p.order_id AND verified_at IS NOT NULL) q ON true
  LEFT JOIN jcn_order_private.bulk_refund_dispositions d ON d.order_id=p.order_id WHERE p.environment='live'
 ), page AS (SELECT * FROM ledger ORDER BY order_id LIMIT 100)
 SELECT jsonb_build_object('currency','PHP','environment','live','order_count',(SELECT count(*) FROM ledger),'captured_minor',(SELECT coalesce(sum(captured_minor),0) FROM ledger),'refunded_minor',(SELECT coalesce(sum(refunded_minor),0) FROM ledger),'net_paid_minor',(SELECT coalesce(sum(captured_minor-refunded_minor),0) FROM ledger),'rows',(SELECT coalesce(jsonb_agg(to_jsonb(page) ORDER BY order_id),'[]'::jsonb) FROM page)) INTO result;
 RETURN result;
END $f$;
REVOKE ALL ON FUNCTION public.jcn_bulk_production_close_refund_v1(uuid,uuid,uuid),public.jcn_bulk_production_financial_report_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;



ROLLBACK;
