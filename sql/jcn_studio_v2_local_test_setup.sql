
-- =====================================================
-- JCN STUDIO V2 — LOCAL POSTGRESQL TEST SETUP
-- PHASE 1F.2
--
-- LOCAL TEST DATABASE ONLY
-- Never execute on Supabase Production.
-- =====================================================

DO $$
BEGIN
  IF current_database() <> 'jcn_studio_v2_test' THEN
    RAISE EXCEPTION 'Wrong database: %', current_database();
  END IF;
END;
$$;

-- Mock the Supabase application roles locally.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'anon'
  ) THEN
    CREATE ROLE anon NOLOGIN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'authenticated'
  ) THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'service_role'
  ) THEN
    CREATE ROLE service_role NOLOGIN;
  END IF;
END;
$$;

CREATE SCHEMA IF NOT EXISTS storage;

-- Minimal customer schema for migration testing.
CREATE TABLE IF NOT EXISTS public.customer_users (
  id uuid PRIMARY KEY,
  full_name text,
  email text,
  status text NOT NULL DEFAULT 'active'
);

-- Minimal existing designer request schema.
CREATE TABLE IF NOT EXISTS public.graphic_design_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid,
  customer_name text NOT NULL,
  customer_email text,
  apparel_type text NOT NULL,
  apparel_size text,
  apparel_color text,
  design_text text,
  design_notes text,
  design_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'Submitted',
  revision integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT graphic_design_status_check
    CHECK (
      status IN (
        'Submitted',
        'In Review',
        'Revision Requested',
        'Finalized'
      )
    )
);

-- Minimal storage metadata fixture.
-- This is not a full Supabase Storage implementation.
CREATE TABLE IF NOT EXISTS storage.objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id text NOT NULL,
  name text NOT NULL,
  UNIQUE (bucket_id, name)
);
