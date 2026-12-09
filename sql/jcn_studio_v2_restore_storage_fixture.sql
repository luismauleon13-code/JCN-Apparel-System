
-- JCN Studio V2
-- LOCAL RESTORE TEST STORAGE FIXTURE
-- Never run on Supabase.

BEGIN;

DO $$
BEGIN
  IF current_database() <> 'jcn_studio_v2_restore_test' THEN
    RAISE EXCEPTION 'Wrong database. Local restore test only.';
  END IF;

  IF to_regclass('storage.objects') IS NOT NULL
     OR to_regclass('storage.buckets') IS NOT NULL THEN
    RAISE EXCEPTION 'Storage tables already exist.';
  END IF;
END;
$$;

CREATE SCHEMA IF NOT EXISTS storage;

CREATE TABLE storage.buckets (
  id text PRIMARY KEY,
  name text NOT NULL,
  public boolean NOT NULL DEFAULT false
);

CREATE TABLE storage.objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id text NOT NULL REFERENCES storage.buckets(id),
  name text NOT NULL,
  UNIQUE (bucket_id, name)
);

INSERT INTO storage.buckets (id, name, public)
VALUES ('jcn-design-previews', 'jcn-design-previews', false);

COMMIT;
