-- Run manually in the existing Supabase SQL Editor. Metadata only: no customer,
-- order, payment, storage object, secret, or environment values are selected.
-- Returns one JSON document so SQL Editor's final-result display loses nothing.
-- Review function definitions/default expressions for embedded secrets before sharing.
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '30s';

WITH RECURSIVE
seed_tables AS (
  SELECT c.oid
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m')
    AND (c.relname IN ('orders','order_items','products','customer_users','admin_users',
      'graphic_design_requests','custom_designs','cashier_payments','admin_settings',
      'jcn_notifications','jcn_email_queue')
      OR c.relname ~ '(inventory|stock|payment|checkout|cashier|shipment|tracking|studio_v2)')
),
-- Include both sides of relevant foreign keys. No table rows are read.
table_closure(oid) AS (
  SELECT oid FROM seed_tables
  UNION
  SELECT CASE WHEN k.conrelid=t.oid THEN k.confrelid ELSE k.conrelid END
  FROM table_closure t JOIN pg_catalog.pg_constraint k
    ON k.contype='f' AND (k.conrelid=t.oid OR k.confrelid=t.oid)
),
tables AS (
  SELECT c.*, n.nspname FROM table_closure t
  JOIN pg_catalog.pg_class c ON c.oid=t.oid
  JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname NOT IN ('pg_catalog','information_schema')
),
functions AS (
  SELECT p.*, n.nspname FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
  WHERE p.prokind IN ('f','p') AND (
    (n.nspname='public' AND p.proname ~ '(jcn_|order|inventory|stock|cashier|payment|paypal|shipping|tracking|notification)')
    OR p.oid IN (SELECT tgfoid FROM pg_catalog.pg_trigger WHERE tgrelid IN (SELECT oid FROM tables) AND NOT tgisinternal)
  )
),
function_closure(oid) AS (
  SELECT oid FROM functions
  UNION
  SELECT d.refobjid FROM function_closure f JOIN pg_catalog.pg_depend d ON d.objid=f.oid
    AND d.classid='pg_proc'::regclass AND d.refclassid='pg_proc'::regclass
),
all_functions AS (
  SELECT p.*,n.nspname FROM function_closure f JOIN pg_catalog.pg_proc p ON p.oid=f.oid
  JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND p.prokind IN ('f','p')
)
SELECT jsonb_pretty(jsonb_build_object(
  'inspection_version',1,
  'read_only',current_setting('transaction_read_only'),
  'postgres_version',current_setting('server_version'),
  'tables',COALESCE((SELECT jsonb_agg(jsonb_build_object(
    'schema',t.nspname,'name',t.relname,'kind',t.relkind,
    'rls_enabled',t.relrowsecurity,'rls_forced',t.relforcerowsecurity,
    'owner',pg_get_userbyid(t.relowner),'grants',t.relacl,
    'columns',(SELECT jsonb_agg(jsonb_build_object(
      'name',a.attname,'type',format_type(a.atttypid,a.atttypmod),'not_null',a.attnotnull,
      'identity',a.attidentity,'generated',a.attgenerated,
      'default',pg_get_expr(d.adbin,d.adrelid)) ORDER BY a.attnum)
      FROM pg_catalog.pg_attribute a LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
      WHERE a.attrelid=t.oid AND a.attnum>0 AND NOT a.attisdropped),
    'constraints',(SELECT jsonb_agg(jsonb_build_object('name',k.conname,'type',k.contype,
      'definition',pg_get_constraintdef(k.oid,true))) FROM pg_catalog.pg_constraint k WHERE k.conrelid=t.oid),
    'indexes',(SELECT jsonb_agg(pg_get_indexdef(i.indexrelid)) FROM pg_catalog.pg_index i WHERE i.indrelid=t.oid),
    'triggers',(SELECT jsonb_agg(jsonb_build_object('name',g.tgname,'enabled',g.tgenabled,
      'definition',pg_get_triggerdef(g.oid,true))) FROM pg_catalog.pg_trigger g WHERE g.tgrelid=t.oid AND NOT g.tgisinternal),
    'policies',(SELECT jsonb_agg(jsonb_build_object('name',p.polname,'command',p.polcmd,
      'permissive',p.polpermissive,'roles',(SELECT jsonb_agg(CASE WHEN r=0 THEN 'PUBLIC' ELSE pg_get_userbyid(r) END) FROM unnest(p.polroles) r),
      'using',pg_get_expr(p.polqual,p.polrelid),'with_check',pg_get_expr(p.polwithcheck,p.polrelid)))
      FROM pg_catalog.pg_policy p WHERE p.polrelid=t.oid),
    'view_definition',CASE WHEN t.relkind IN ('v','m') THEN pg_get_viewdef(t.oid,true) END
  ) ORDER BY t.nspname,t.relname) FROM tables t),'[]'::jsonb),
  'functions',COALESCE((SELECT jsonb_agg(jsonb_build_object(
    'schema',p.nspname,'name',p.proname,'identity_arguments',pg_get_function_identity_arguments(p.oid),
    'arguments',pg_get_function_arguments(p.oid),'result',pg_get_function_result(p.oid),
    'security_definer',p.prosecdef,'owner',pg_get_userbyid(p.proowner),
    'settings',p.proconfig,'grants',p.proacl,'definition',pg_get_functiondef(p.oid)
  ) ORDER BY p.nspname,p.proname,p.oid) FROM all_functions p),'[]'::jsonb),
  'enums',COALESCE((SELECT jsonb_agg(jsonb_build_object('schema',n.nspname,'name',t.typname,
    'values',(SELECT jsonb_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_catalog.pg_enum e WHERE e.enumtypid=t.oid)))
    FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid=t.typnamespace
    WHERE t.typtype='e' AND n.nspname='public'),'[]'::jsonb),
  'sequences',COALESCE((SELECT jsonb_agg(jsonb_build_object('schema',n.nspname,'name',c.relname,
    'type',format_type(s.seqtypid,NULL),'start',s.seqstart,'increment',s.seqincrement,
    'minimum',s.seqmin,'maximum',s.seqmax,'cache',s.seqcache,'cycle',s.seqcycle,'grants',c.relacl))
    FROM pg_catalog.pg_sequence s JOIN pg_catalog.pg_class c ON c.oid=s.seqrelid
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public'),'[]'::jsonb),
  'default_privileges',COALESCE((SELECT jsonb_agg(jsonb_build_object('owner',pg_get_userbyid(d.defaclrole),
    'schema',n.nspname,'object_type',d.defaclobjtype,'grants',d.defaclacl))
    FROM pg_catalog.pg_default_acl d LEFT JOIN pg_catalog.pg_namespace n ON n.oid=d.defaclnamespace
    WHERE n.nspname='public' OR d.defaclnamespace=0),'[]'::jsonb),
  'notes','Function bodies can call dynamic SQL or functions not tracked by pg_depend. Inspect definitions and request missing dependencies before migration. No application rows or credentials were queried.'
)) AS schema_inspection;
COMMIT;
