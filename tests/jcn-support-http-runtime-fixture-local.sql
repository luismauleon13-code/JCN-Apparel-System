-- LOCAL FIXTURES ONLY.

DO $guard$
BEGIN
    IF current_user <> 'jcn_local_test'
       OR host(inet_server_addr())
          IS DISTINCT FROM '127.0.0.1' THEN
        RAISE EXCEPTION
            'Isolated PostgreSQL database required';
    END IF;
END;
$guard$;

CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;

GRANT USAGE ON SCHEMA public
TO anon, authenticated, service_role;

CREATE TABLE public.customer_users (
    id text PRIMARY KEY,
    status text NOT NULL
);

CREATE TABLE public.admin_users (
    id text PRIMARY KEY,
    role text NOT NULL,
    status text NOT NULL
);

CREATE TABLE public.staff_presence_sessions (
    id uuid PRIMARY KEY,
    staff_id text NOT NULL
        REFERENCES public.admin_users(id),
    login_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    logout_at timestamptz
);

GRANT SELECT, UPDATE ON
    public.customer_users,
    public.admin_users,
    public.staff_presence_sessions
TO service_role;

\ir ../sql/jcn_smart_support_foundation_REVIEW_ONLY.sql
\ir ../sql/jcn_smart_support_lifecycle_REVIEW_ONLY.sql
\ir ../sql/jcn_smart_support_customer_REVIEW_ONLY.sql


\ir ../sql/jcn_smart_support_dispatch_REVIEW_ONLY.sql


\ir ../sql/jcn_smart_support_worker_REVIEW_ONLY.sql


\ir ../sql/jcn_smart_support_hardening_REVIEW_ONLY.sql


\ir ../sql/jcn_smart_support_staff_REVIEW_ONLY.sql


\ir ../sql/jcn_smart_support_admin_settings_REVIEW_ONLY.sql


\ir ../sql/jcn_smart_support_design_metadata_REVIEW_ONLY.sql

-- Disposable local fixture only; never run this fixture against main Supabase.
\ir ../sql/jcn_smart_support_human_request_REVIEW_ONLY.sql
\ir ../sql/jcn_smart_support_614i_REVIEW_ONLY.sql


SET plpgsql.check_asserts = on;

INSERT INTO public.admin_users(id,role,status) VALUES
('integration-admin','admin','active'),
('integration-cashier','cashier','active'),
('integration-designer','graphic_designer','active');

INSERT INTO public.staff_presence_sessions
(id,staff_id,last_seen_at,expires_at) VALUES
('10000000-0000-4000-8000-000000000001',
 'integration-admin',clock_timestamp(),clock_timestamp()+interval '1 hour'),
('10000000-0000-4000-8000-000000000002',
 'integration-cashier',clock_timestamp(),clock_timestamp()+interval '1 hour'),
('10000000-0000-4000-8000-000000000003',
 'integration-designer',clock_timestamp(),clock_timestamp()+interval '1 hour');

INSERT INTO public.customer_users(id,status) VALUES
('90000000-0000-4000-8000-000000000001','active'),
('90000000-0000-4000-8000-000000000002','active'),
('90000000-0000-4000-8000-000000000003','active'),
('90000000-0000-4000-8000-000000000004','active');


-- Synthetic account fields needed by actual JWT middleware.
-- These additions are only for the disposable acceptance fixture.
ALTER TABLE public.admin_users
  ADD COLUMN IF NOT EXISTS username text,
  ADD COLUMN IF NOT EXISTS full_name text,
  ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE public.customer_users
  ADD COLUMN IF NOT EXISTS username text,
  ADD COLUMN IF NOT EXISTS full_name text,
  ADD COLUMN IF NOT EXISTS email text;
UPDATE public.admin_users SET username=id::text, full_name='Synthetic staff', email=id::text||'@example.invalid';
UPDATE public.customer_users SET username=id::text, full_name='Synthetic customer', email=id::text||'@example.invalid';
