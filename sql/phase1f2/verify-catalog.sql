-- Read-only assertions; PUBLIC privileges are checked without creating any role.
BEGIN READ ONLY;
DO $$
DECLARE r record; v_oid oid; v_role text; v_priv text; v_owner oid;
BEGIN
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname LIKE 'jcn_studio_v2_%') <> 3 THEN
    RAISE EXCEPTION 'Expected exactly three Studio functions';
  END IF;
  FOR r IN SELECT unnest(ARRAY[
    'public.jcn_studio_v2_manifest_commit_v1(uuid,uuid,integer,jsonb)',
    'public.jcn_studio_v2_manifest_read_v1(uuid,uuid,integer)',
    'public.jcn_studio_v2_review_submit_once_v1(uuid,uuid,integer,jsonb)']) AS signature LOOP
    v_oid := to_regprocedure(r.signature);
    IF v_oid IS NULL OR NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=v_oid AND prosecdef
        AND pg_get_userbyid(proowner)='postgres' AND prorettype='jsonb'::regtype
        AND proconfig @> ARRAY['search_path=""']) THEN
      RAISE EXCEPTION 'Unexpected function definition: %',r.signature;
    END IF;
    IF NOT has_function_privilege('service_role',v_oid,'EXECUTE') THEN RAISE EXCEPTION 'Service EXECUTE missing'; END IF;
    FOREACH v_role IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF has_function_privilege(v_role,v_oid,'EXECUTE') THEN RAISE EXCEPTION 'Unauthorized function permission'; END IF;
    END LOOP;
    -- grantee=0 is PUBLIC; allow only function owner and service_role, including default ACLs.
    IF EXISTS(SELECT 1 FROM pg_proc p, LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
      WHERE p.oid=v_oid AND a.grantee NOT IN (p.proowner,(SELECT oid FROM pg_roles WHERE rolname='service_role'))) THEN
      RAISE EXCEPTION 'Unexpected function ACL, including PUBLIC';
    END IF;
  END LOOP;
  FOR r IN SELECT unnest(ARRAY['public.jcn_studio_v2_artwork_manifests','public.jcn_studio_v2_review_keys']) AS name LOOP
    v_oid := to_regclass(r.name);
    IF v_oid IS NULL OR NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=v_oid AND relkind='r'
      AND relrowsecurity AND pg_get_userbyid(relowner)='postgres') THEN RAISE EXCEPTION 'Missing table/RLS'; END IF;
    IF EXISTS(SELECT 1 FROM pg_policy WHERE polrelid=v_oid) THEN RAISE EXCEPTION 'Unexpected RLS policy'; END IF;
    IF NOT has_table_privilege('service_role',v_oid,'SELECT') OR NOT has_table_privilege('service_role',v_oid,'INSERT') THEN
      RAISE EXCEPTION 'Service table grants missing';
    END IF;
    FOREACH v_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
      FOREACH v_priv IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] LOOP
        IF v_role='service_role' AND v_priv IN ('SELECT','INSERT') THEN CONTINUE; END IF;
        IF has_table_privilege(v_role,v_oid,v_priv) THEN RAISE EXCEPTION 'Unexpected table permission'; END IF;
      END LOOP;
    END LOOP;
    IF EXISTS(SELECT 1 FROM pg_class c, LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
      WHERE c.oid=v_oid AND a.grantee NOT IN (c.relowner,(SELECT oid FROM pg_roles WHERE rolname='service_role'))) THEN
      RAISE EXCEPTION 'Unexpected table ACL, including PUBLIC';
    END IF;
    IF EXISTS(SELECT 1 FROM pg_attribute a, LATERAL aclexplode(a.attacl) acl
      WHERE a.attrelid=v_oid AND acl.grantee <> (SELECT relowner FROM pg_class WHERE oid=v_oid)) THEN
      RAISE EXCEPTION 'Unexpected column-level grants';
    END IF;
    IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=v_oid AND contype='p'
      AND pg_get_constraintdef(oid)='PRIMARY KEY (customer_id, draft_id, draft_revision)') THEN RAISE EXCEPTION 'Revision key missing'; END IF;
    IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=v_oid AND contype='c'
      AND pg_get_constraintdef(oid)='CHECK ((draft_revision >= 1))') THEN RAISE EXCEPTION 'Revision check missing'; END IF;
  END LOOP;
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.jcn_studio_v2_review_keys'::regclass
    AND contype='f' AND confrelid='public.graphic_design_requests'::regclass AND condeferrable AND condeferred
    AND pg_get_constraintdef(oid)='FOREIGN KEY (request_id) REFERENCES graphic_design_requests(id) DEFERRABLE INITIALLY DEFERRED') THEN
    RAISE EXCEPTION 'Deferred request FK missing';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.jcn_studio_v2_review_keys'::regclass
    AND contype='u' AND pg_get_constraintdef(oid)='UNIQUE (request_id)') THEN RAISE EXCEPTION 'Request uniqueness missing'; END IF;
  -- Refuse unexpected cascading/trigger/rule effects before synthetic writes or cleanup.
  IF EXISTS(SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN
    ('public.customer_users'::regclass,'public.graphic_design_requests'::regclass,'storage.objects'::regclass,
     'public.jcn_studio_v2_artwork_manifests'::regclass,'public.jcn_studio_v2_review_keys'::regclass))
    OR EXISTS(SELECT 1 FROM pg_rewrite WHERE ev_class IN
    ('public.customer_users'::regclass,'public.graphic_design_requests'::regclass,'storage.objects'::regclass,
     'public.jcn_studio_v2_artwork_manifests'::regclass,'public.jcn_studio_v2_review_keys'::regclass)) THEN
    RAISE EXCEPTION 'Unexpected fixture triggers/rules';
  END IF;
  IF EXISTS(SELECT 1 FROM pg_constraint WHERE contype='f' AND confrelid IN
    ('public.customer_users'::regclass,'public.graphic_design_requests'::regclass,'storage.objects'::regclass,
     'public.jcn_studio_v2_artwork_manifests'::regclass,'public.jcn_studio_v2_review_keys'::regclass)
    AND NOT (conrelid='public.jcn_studio_v2_review_keys'::regclass AND conname='jcn_v2_review_request_fk')) THEN
    RAISE EXCEPTION 'Unexpected referencing FK; cleanup must be reviewed';
  END IF;
END $$;
SELECT jsonb_build_object('catalog_verification','PASS');
COMMIT;
