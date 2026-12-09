-- Main COD: permit the trusted backend to acquire a row lock on garment configuration.
-- PostgreSQL SELECT FOR SHARE requires UPDATE privilege on at least one column.
-- Keep RLS and public permissions unchanged. No data changes.
BEGIN;
GRANT UPDATE (is_plain) ON TABLE public.jcn_studio_v2_product_config TO service_role;
DO $verify$
BEGIN
  IF NOT has_column_privilege('service_role','public.jcn_studio_v2_product_config','is_plain','UPDATE')
     OR has_any_column_privilege('anon','public.jcn_studio_v2_product_config','INSERT,UPDATE,REFERENCES')
     OR has_any_column_privilege('authenticated','public.jcn_studio_v2_product_config','INSERT,UPDATE,REFERENCES')
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.jcn_studio_v2_product_config'::regclass)
  THEN
    RAISE EXCEPTION 'Garment configuration permissions failed verification';
  END IF;
END;
$verify$;
-- Exercise the actual row-lock permission as the backend role.
SET LOCAL ROLE service_role;
SELECT 1 AS row_lock_verified
FROM public.jcn_studio_v2_product_config
LIMIT 1
FOR SHARE;
RESET ROLE;
COMMIT;
