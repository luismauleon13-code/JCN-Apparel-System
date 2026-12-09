
-- =========================================================
-- JCN PERSONAL FIT STUDIO V2
-- PHASE 1H.4C.3
-- IMMUTABLE DESIGN SNAPSHOT — LOCAL CANDIDATE
--
-- DO NOT RUN ON PRODUCTION SUPABASE.
-- This candidate is restricted to:
-- jcn_studio_v2_test
--
-- Requires existing:
--   public.customer_users
--   public.jcn_studio_v2_artwork_manifests
--
-- No existing tables are dropped or modified.
-- =========================================================

BEGIN;

-- =========================================================
-- 01. LOCAL DATABASE GUARD
-- =========================================================

DO $$
BEGIN
  IF current_database() <> 'jcn_studio_v2_test' THEN
    RAISE EXCEPTION
      'Snapshot migration is restricted to the approved local test database.';
  END IF;

  IF to_regclass('public.customer_users') IS NULL THEN
    RAISE EXCEPTION
      'Missing customer_users dependency.';
  END IF;

  IF to_regclass(
    'public.jcn_studio_v2_artwork_manifests'
  ) IS NULL THEN
    RAISE EXCEPTION
      'Missing artwork manifest dependency.';
  END IF;
END;
$$;

-- =========================================================
-- 02. IMMUTABLE SNAPSHOT TABLE
-- =========================================================

CREATE TABLE public.jcn_studio_v2_design_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  customer_id uuid NOT NULL
    REFERENCES public.customer_users(id),

  draft_id uuid NOT NULL,

  draft_revision integer NOT NULL
    CHECK (draft_revision >= 1),

  snapshot jsonb NOT NULL,

  snapshot_sha256 text NOT NULL
    CHECK (
      snapshot_sha256 ~ '^[a-f0-9]{64}$'
    ),

  created_at timestamptz NOT NULL
    DEFAULT now(),

  CONSTRAINT jcn_v2_snapshot_unique_revision
    UNIQUE (
      customer_id,
      draft_id,
      draft_revision
    ),

  CONSTRAINT jcn_v2_snapshot_object
    CHECK (
      jsonb_typeof(snapshot) = 'object'
    ),

  CONSTRAINT jcn_v2_snapshot_size
    CHECK (
      octet_length(snapshot::text) <= 262144
    ),

  CONSTRAINT jcn_v2_snapshot_source
    CHECK (
      snapshot->>'source' = 'studio-v2'
    ),

  CONSTRAINT jcn_v2_snapshot_version
    CHECK (
      snapshot->>'schemaVersion' = '1'
    ),

  CONSTRAINT jcn_v2_snapshot_approval
    CHECK (
      snapshot->'authorization'->>
        'designerApproved' = 'false'
      AND
      snapshot->'authorization'->>
        'checkoutAuthorized' = 'false'
    )
);

-- =========================================================
-- 03. RLS AND MINIMUM PRIVILEGES
-- =========================================================

ALTER TABLE public.jcn_studio_v2_design_snapshots
  ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.jcn_studio_v2_design_snapshots
  FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.jcn_studio_v2_design_snapshots
FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT ON TABLE
  public.jcn_studio_v2_design_snapshots
TO service_role;

-- No UPDATE or DELETE grant is provided.

-- =========================================================
-- 04. IMMUTABILITY TRIGGER
-- =========================================================

CREATE FUNCTION public.jcn_studio_v2_snapshot_no_mutation_v1()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION
    'Committed Studio V2 snapshots are immutable.';
END;
$$;

CREATE TRIGGER jcn_studio_v2_snapshot_immutable
BEFORE UPDATE OR DELETE
ON public.jcn_studio_v2_design_snapshots
FOR EACH ROW
EXECUTE FUNCTION
  public.jcn_studio_v2_snapshot_no_mutation_v1();

-- =========================================================
-- 05. ATOMIC SNAPSHOT COMMIT RPC
-- =========================================================

CREATE FUNCTION public.jcn_studio_v2_snapshot_commit_v1(
  p_customer_id uuid,
  p_draft_id uuid,
  p_draft_revision integer,
  p_snapshot jsonb,
  p_sha256 text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
  v_record public.jcn_studio_v2_design_snapshots%ROWTYPE;
BEGIN

  -- Validate the submitted identity.

  IF
    p_customer_id IS NULL OR
    p_draft_id IS NULL OR
    p_draft_revision IS NULL OR
    p_draft_revision < 1
  THEN
    RAISE EXCEPTION
      'Invalid snapshot identity.';
  END IF;

  -- Require an active customer.

  IF NOT EXISTS (
    SELECT 1
    FROM public.customer_users AS c
    WHERE
      c.id = p_customer_id
      AND lower(c.status) = 'active'
  ) THEN
    RAISE EXCEPTION
      'Active customer account required.';
  END IF;

  -- Require a matching, existing artwork manifest.
  -- This does not replace byte-level verification.

  IF NOT EXISTS (
    SELECT 1
    FROM public.jcn_studio_v2_artwork_manifests AS m
    WHERE
      m.customer_id = p_customer_id
      AND m.draft_id = p_draft_id
      AND m.draft_revision = p_draft_revision
  ) THEN
    RAISE EXCEPTION
      'Committed artwork manifest required.';
  END IF;

  -- Validate the normalized snapshot envelope.

  IF
    p_snapshot IS NULL OR
    jsonb_typeof(p_snapshot) IS DISTINCT FROM 'object' OR
    octet_length(p_snapshot::text) > 262144 OR
    p_snapshot->>'source' IS DISTINCT FROM 'studio-v2' OR
    p_snapshot->>'schemaVersion' IS DISTINCT FROM '1' OR
    p_snapshot->>'customerId'
      IS DISTINCT FROM p_customer_id::text OR
    p_snapshot->'draft'->>'id'
      IS DISTINCT FROM p_draft_id::text OR
    p_snapshot->'draft'->>'revision'
      IS DISTINCT FROM p_draft_revision::text OR
    p_snapshot->'authorization'->>'designerApproved'
      IS DISTINCT FROM 'false' OR
    p_snapshot->'authorization'->>'checkoutAuthorized'
      IS DISTINCT FROM 'false'
  THEN
    RAISE EXCEPTION
      'Invalid normalized design snapshot.';
  END IF;

  IF
    p_sha256 IS NULL OR
    p_sha256 !~ '^[a-f0-9]{64}$'
  THEN
    RAISE EXCEPTION
      'Invalid snapshot checksum.';
  END IF;

  -- Atomic insert.
  -- Unique constraint protects concurrent requests.

  INSERT INTO public.jcn_studio_v2_design_snapshots (
    customer_id,
    draft_id,
    draft_revision,
    snapshot,
    snapshot_sha256
  )
  VALUES (
    p_customer_id,
    p_draft_id,
    p_draft_revision,
    p_snapshot,
    p_sha256
  )
  ON CONFLICT (
    customer_id,
    draft_id,
    draft_revision
  )
  DO NOTHING
  RETURNING id INTO v_id;

  -- Load committed database contents.

  SELECT *
  INTO v_record
  FROM public.jcn_studio_v2_design_snapshots
  WHERE
    customer_id = p_customer_id
    AND draft_id = p_draft_id
    AND draft_revision = p_draft_revision;

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'Snapshot persistence was not confirmed.';
  END IF;

  -- Identical retries are accepted.
  -- Different content is rejected.

  IF
    v_record.snapshot IS DISTINCT FROM p_snapshot
    OR
    v_record.snapshot_sha256 IS DISTINCT FROM p_sha256
  THEN
    RAISE EXCEPTION
      'Draft revision already has different snapshot content.';
  END IF;

  RETURN jsonb_build_object(
    'committed', true,
    'id', v_record.id,
    'customer_id', v_record.customer_id,
    'draft_id', v_record.draft_id,
    'draft_revision', v_record.draft_revision,
    'sha256', v_record.snapshot_sha256
  );
END;
$$;

-- =========================================================
-- 06. CUSTOMER-SCOPED SNAPSHOT READ RPC
-- =========================================================

CREATE FUNCTION public.jcn_studio_v2_snapshot_read_v1(
  p_customer_id uuid,
  p_draft_id uuid,
  p_draft_revision integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_record public.jcn_studio_v2_design_snapshots%ROWTYPE;
BEGIN

  IF
    p_customer_id IS NULL OR
    p_draft_id IS NULL OR
    p_draft_revision IS NULL OR
    p_draft_revision < 1
  THEN
    RAISE EXCEPTION
      'Invalid snapshot lookup identity.';
  END IF;

  SELECT *
  INTO v_record
  FROM public.jcn_studio_v2_design_snapshots
  WHERE
    customer_id = p_customer_id
    AND draft_id = p_draft_id
    AND draft_revision = p_draft_revision;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'found', false
    );
  END IF;

  RETURN jsonb_build_object(
    'found', true,
    'id', v_record.id,
    'customer_id', v_record.customer_id,
    'draft_id', v_record.draft_id,
    'draft_revision', v_record.draft_revision,
    'sha256', v_record.snapshot_sha256,
    'snapshot', v_record.snapshot
  );
END;
$$;

-- =========================================================
-- 07. LOCK DOWN RPC ACCESS
-- =========================================================

REVOKE ALL ON FUNCTION
  public.jcn_studio_v2_snapshot_commit_v1(
    uuid, uuid, integer, jsonb, text
  )
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
  public.jcn_studio_v2_snapshot_read_v1(
    uuid, uuid, integer
  )
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.jcn_studio_v2_snapshot_commit_v1(
    uuid, uuid, integer, jsonb, text
  )
TO service_role;

GRANT EXECUTE ON FUNCTION
  public.jcn_studio_v2_snapshot_read_v1(
    uuid, uuid, integer
  )
TO service_role;

COMMIT;

-- =========================================================
-- END — PHASE 1H.4C.3 LOCAL CANDIDATE
-- =========================================================
