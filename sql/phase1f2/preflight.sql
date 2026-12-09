-- Read-only prerequisite assertions. A mismatch stops; this file never repairs unknown schemas.
-- Prerequisites must exist already; this file creates or repairs nothing.
DO $$
DECLARE r record; v_type text; v_extra text;
BEGIN
  IF current_database() IS DISTINCT FROM 'jcn_studio_v2_test' THEN RAISE EXCEPTION 'Wrong database'; END IF;
  FOR r IN SELECT * FROM (VALUES
    ('public.customer_users','id','uuid'),('public.customer_users','full_name','text'),
    ('public.customer_users','email','text'),('public.customer_users','status','text'),
    ('public.graphic_design_requests','id','uuid'),('public.graphic_design_requests','user_id','uuid'),
    ('public.graphic_design_requests','customer_name','text'),('public.graphic_design_requests','customer_email','text'),
    ('public.graphic_design_requests','apparel_type','text'),('public.graphic_design_requests','apparel_size','text'),
    ('public.graphic_design_requests','apparel_color','text'),('public.graphic_design_requests','design_text','text'),
    ('public.graphic_design_requests','design_notes','text'),('public.graphic_design_requests','design_data','jsonb'),
    ('public.graphic_design_requests','status','text'),('public.graphic_design_requests','revision','integer'),
    ('storage.objects','bucket_id','text'),('storage.objects','name','text')
  ) AS required(relation_name,column_name,type_name) LOOP
    SELECT format_type(atttypid,atttypmod) INTO v_type FROM pg_attribute
      WHERE attrelid=to_regclass(r.relation_name) AND attname=r.column_name AND attnum>0 AND NOT attisdropped;
    IF v_type IS DISTINCT FROM r.type_name THEN
      RAISE EXCEPTION 'Schema mismatch: %.% expected %, found %',r.relation_name,r.column_name,r.type_name,v_type;
    END IF;
  END LOOP;
  FOR r IN SELECT * FROM (VALUES ('public.customer_users'),('public.graphic_design_requests')) AS t(name) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attname='id'
      WHERE i.indrelid=to_regclass(r.name) AND i.indisunique AND i.indisvalid AND i.indnkeyatts=1
        AND i.indkey[0]=a.attnum AND i.indpred IS NULL) THEN RAISE EXCEPTION 'Unique ID required: %',r.name; END IF;
  END LOOP;
  SELECT string_agg(attname,',') INTO v_extra FROM pg_attribute
    WHERE attrelid='public.graphic_design_requests'::regclass AND attnum>0 AND NOT attisdropped
      AND attnotnull AND NOT atthasdef AND attidentity='' AND attgenerated=''
      AND attname NOT IN ('id','user_id','customer_name','customer_email','apparel_type','apparel_size',
        'apparel_color','design_text','design_notes','design_data','status','revision');
  IF v_extra IS NOT NULL THEN RAISE EXCEPTION 'Additional required review fields: %',v_extra; END IF;
  IF to_regprocedure('pg_catalog.gen_random_uuid()') IS NULL THEN RAISE EXCEPTION 'UUID function missing'; END IF;
  IF EXISTS(SELECT 1 FROM pg_event_trigger WHERE evtenabled <> 'D') THEN
    RAISE EXCEPTION 'Unexpected enabled event trigger; review before migration';
  END IF;
  FOR r IN SELECT unnest(ARRAY['anon','authenticated','service_role']) AS name LOOP
    IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r.name AND NOT rolsuper AND NOT rolcanlogin
      AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolbypassrls) THEN
      RAISE EXCEPTION 'Expected unprivileged NOLOGIN local mock role: %',r.name;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=r.name)) THEN
      RAISE EXCEPTION 'Unexpected inherited role membership: %',r.name;
    END IF;
    IF NOT has_schema_privilege(r.name,'public','USAGE') THEN RAISE EXCEPTION 'Schema USAGE missing: %',r.name; END IF;
    IF has_schema_privilege(r.name,'public','CREATE') THEN RAISE EXCEPTION 'Unexpected schema CREATE privilege: %',r.name; END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN
    ('public.customer_users'::regclass,'public.graphic_design_requests'::regclass,'storage.objects'::regclass)) THEN
    RAISE EXCEPTION 'Unexpected triggers in isolated fixtures; review before writes';
  END IF;
END $$;
SELECT jsonb_build_object('prerequisites','PASS','roles','existing roles only');
