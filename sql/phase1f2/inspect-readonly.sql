-- Metadata only: no credentials, customer rows, or object contents are selected.
BEGIN READ ONLY;
SELECT jsonb_build_object('database',current_database(),'role',current_user,
  'host',inet_server_addr(),'port',inet_server_port(),'version',current_setting('server_version'));
SELECT jsonb_build_object('roles',coalesce(jsonb_agg(jsonb_build_object(
  'name',rolname,'login',rolcanlogin,'superuser',rolsuper,'bypassrls',rolbypassrls,
  'create_role',rolcreaterole,'create_db',rolcreatedb)), '[]'))
FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role');
SELECT jsonb_build_object('role_memberships',coalesce(jsonb_agg(jsonb_build_object(
  'role',r.rolname,'member',m.rolname)), '[]'))
FROM pg_auth_members a JOIN pg_roles r ON r.oid=a.roleid JOIN pg_roles m ON m.oid=a.member
WHERE m.rolname IN ('anon','authenticated','service_role');
SELECT jsonb_build_object('columns',coalesce(jsonb_agg(jsonb_build_object(
  'schema',n.nspname,'table',c.relname,'column',a.attname,'type',format_type(a.atttypid,a.atttypmod),
  'not_null',a.attnotnull,'has_default',a.atthasdef,'identity',a.attidentity)), '[]'))
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
WHERE a.attnum>0 AND NOT a.attisdropped AND
 ((n.nspname='public' AND c.relname IN ('customer_users','graphic_design_requests',
 'jcn_studio_v2_artwork_manifests','jcn_studio_v2_review_keys')) OR (n.nspname='storage' AND c.relname='objects'));
SELECT jsonb_build_object('constraints',coalesce(jsonb_agg(jsonb_build_object(
  'table',conrelid::regclass::text,'name',conname,'type',contype,'definition',pg_get_constraintdef(oid))), '[]'))
FROM pg_constraint WHERE conrelid IN (to_regclass('public.customer_users'),to_regclass('public.graphic_design_requests'),
 to_regclass('storage.objects'),to_regclass('public.jcn_studio_v2_artwork_manifests'),to_regclass('public.jcn_studio_v2_review_keys'));
SELECT jsonb_build_object('table_security',coalesce(jsonb_agg(jsonb_build_object(
  'table',c.relname,'owner',pg_get_userbyid(c.relowner),'rls',c.relrowsecurity,'force_rls',c.relforcerowsecurity,'acl',c.relacl)), '[]'))
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relname IN ('graphic_design_requests','jcn_studio_v2_artwork_manifests','jcn_studio_v2_review_keys');
SELECT jsonb_build_object('functions',coalesce(jsonb_agg(jsonb_build_object(
  'signature',p.oid::regprocedure::text,'definer',p.prosecdef,'owner',pg_get_userbyid(p.proowner),
  'config',p.proconfig,'acl',p.proacl)), '[]'))
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname='public' AND p.proname LIKE 'jcn_studio_v2_%';
SELECT jsonb_build_object('public_schema',jsonb_build_object('owner',pg_get_userbyid(nspowner),'acl',nspacl))
FROM pg_namespace WHERE nspname='public';
SELECT jsonb_build_object('base_triggers',coalesce(jsonb_agg(jsonb_build_object(
  'table',tgrelid::regclass::text,'name',tgname,'enabled',tgenabled)), '[]'))
FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN
 (to_regclass('public.customer_users'),to_regclass('public.graphic_design_requests'),to_regclass('storage.objects'));
COMMIT;
\ir preflight.sql
