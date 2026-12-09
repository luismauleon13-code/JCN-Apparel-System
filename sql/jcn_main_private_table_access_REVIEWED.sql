-- JCN Main: private table access hardening (reviewed manual SQL).
-- Target Main project wxnhqntrydzzwzwrqghk. Run only after project identity
-- is checked in the dashboard and a backup/recovery plan is available.
-- Existing JCN Express backend uses the service_role client.
-- No customer rows, product quantities, passwords, or orders are modified.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.graphic_design_requests ENABLE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES ON TABLE
  public.orders,
  public.customer_users,
  public.admin_users,
  public.admin_settings,
  public.graphic_design_requests
FROM PUBLIC, anon, authenticated;

-- Abort if an inherited grant remains, or backend CRUD access is lost.
DO $verify$
DECLARE
  target regclass;
  role_name text;
  privilege_name text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'service_role' AND rolbypassrls
  ) THEN
    RAISE EXCEPTION 'Backend service role does not bypass RLS';
  END IF;
  FOREACH target IN ARRAY ARRAY[
    'public.orders'::regclass,
    'public.customer_users'::regclass,
    'public.admin_users'::regclass,
    'public.admin_settings'::regclass,
    'public.graphic_design_requests'::regclass
  ] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = target) THEN
      RAISE EXCEPTION 'RLS is not enabled on %', target;
    END IF;
    FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
      FOREACH privilege_name IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] LOOP
        IF has_table_privilege(role_name, target, privilege_name) THEN
          RAISE EXCEPTION 'Unexpected access: % % %', role_name, privilege_name, target;
        END IF;
      END LOOP;
      IF has_any_column_privilege(role_name, target, 'SELECT,INSERT,UPDATE,REFERENCES') THEN
        RAISE EXCEPTION 'Unexpected column access: % %', role_name, target;
      END IF;
    END LOOP;
    FOREACH privilege_name IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE'] LOOP
      IF NOT has_table_privilege('service_role', target, privilege_name) THEN
        RAISE EXCEPTION 'Backend privilege missing: % %', privilege_name, target;
      END IF;
    END LOOP;
  END LOOP;
END;
$verify$;

COMMIT;
