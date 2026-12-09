
-- =========================================================
-- JCN PERSONAL FIT STUDIO V2
-- PHASE 1H.4C.3E
-- CORRECTED IMMUTABLE DESIGN SNAPSHOT MIGRATION
--
-- LOCAL PostgreSQL CANDIDATE ONLY
--
-- APPROVED DATABASE:
--   jcn_studio_v2_concurrency_test
--
-- DO NOT EXECUTE ON:
--   Production Supabase
--   Staging Supabase
--   Any other PostgreSQL database
--
-- PURPOSE:
--   01. Immutable design snapshot records
--   02. Exact artwork manifest relationship
--   03. Customer/draft/revision uniqueness
--   04. Atomic, idempotent snapshot commit
--   05. Controlled snapshot read
--   06. Row Level Security
--   07. Restricted RPC-only access
--   08. UPDATE / DELETE prevention
--
-- PREREQUISITES:
--   public.customer_users
--   public.jcn_studio_v2_artwork_manifests
--   postgres function owner for local test
--   service_role, authenticated, anon roles
--
-- IMPORTANT:
-- The backend must validate and authenticate
-- callers before invoking these privileged RPCs.
-- This SQL does not verify original PNG bytes
-- or independently compute the JavaScript hash.
--
-- This migration must be run once only after
-- guarded local integration approval.
-- =========================================================

BEGIN;

-- =========================================================
-- 01. STRICT LOCAL DATABASE SAFETY GUARD
-- =========================================================

DO $$
DECLARE
  v_database text;
  v_manifest_pk text;
BEGIN

  v_database := current_database();

  IF v_database <> 'jcn_studio_v2_concurrency_test' THEN
    RAISE EXCEPTION
      'JCN Studio snapshot migration is LOCAL TEST ONLY. Database: %',
      v_database;
  END IF;

  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION
      'Local snapshot migration requires the postgres owner.';
  END IF;

  IF to_regclass('public.customer_users') IS NULL THEN
    RAISE EXCEPTION
      'Missing dependency: public.customer_users.';
  END IF;

  IF to_regclass(
    'public.jcn_studio_v2_artwork_manifests'
  ) IS NULL THEN
    RAISE EXCEPTION
      'Missing dependency: artwork manifests.';
  END IF;

  IF to_regclass(
    'public.jcn_studio_v2_design_snapshots'
  ) IS NOT NULL THEN
    RAISE EXCEPTION
      'Snapshot table already exists. Migration refused.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_roles
    WHERE rolname = 'service_role'
  ) THEN
    RAISE EXCEPTION
      'Missing local service_role.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_roles
    WHERE rolname = 'authenticated'
  ) THEN
    RAISE EXCEPTION
      'Missing local authenticated role.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_roles
    WHERE rolname = 'anon'
  ) THEN
    RAISE EXCEPTION
      'Missing local anon role.';
  END IF;

  -- Require the actual composite manifest PK.

  SELECT pg_get_constraintdef(c.oid)
  INTO v_manifest_pk
  FROM pg_constraint AS c
  WHERE c.conrelid =
    'public.jcn_studio_v2_artwork_manifests'::regclass
    AND c.contype = 'p';

  IF v_manifest_pk IS DISTINCT FROM
    'PRIMARY KEY (customer_id, draft_id, draft_revision)'
  THEN
    RAISE EXCEPTION
      'Artwork manifest composite primary key mismatch.';
  END IF;

  RAISE NOTICE
    'JCN Studio V2 local migration prerequisites verified.';

END;
$$;

-- =========================================================
-- 02. IMMUTABLE DESIGN SNAPSHOT TABLE
-- =========================================================

CREATE TABLE public.jcn_studio_v2_design_snapshots (

  id uuid PRIMARY KEY
    DEFAULT pg_catalog.gen_random_uuid(),

  -- Trusted customer identity.
  customer_id uuid NOT NULL,

  -- Existing Studio V2 draft identity.
  draft_id uuid NOT NULL,

  draft_revision integer NOT NULL
    CHECK (draft_revision >= 1),

  -- Normalized output from the server validator.
  snapshot jsonb NOT NULL,

  -- Canonical SHA-256 supplied by trusted backend.
  snapshot_sha256 text NOT NULL
    CHECK (
      snapshot_sha256 ~ '^[a-f0-9]{64}$'
    ),

  created_at timestamptz NOT NULL
    DEFAULT now(),

  -- One snapshot per customer/draft/revision.
  CONSTRAINT jcn_v2_snapshot_unique_revision
    UNIQUE (
      customer_id,
      draft_id,
      draft_revision
    ),

  -- Customer must exist.
  CONSTRAINT jcn_v2_snapshot_customer_fk
    FOREIGN KEY (customer_id)
    REFERENCES public.customer_users(id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  -- Exact committed artwork manifest must exist.
  CONSTRAINT jcn_v2_snapshot_manifest_fk
    FOREIGN KEY (
      customer_id,
      draft_id,
      draft_revision
    )
    REFERENCES public.jcn_studio_v2_artwork_manifests (
      customer_id,
      draft_id,
      draft_revision
    )
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  -- Only structured JSON objects.
  CONSTRAINT jcn_v2_snapshot_object
    CHECK (
      jsonb_typeof(snapshot) = 'object'
    ),

  -- Keep snapshot metadata bounded.
  CONSTRAINT jcn_v2_snapshot_size
    CHECK (
      octet_length(snapshot::text) <= 262144
    ),

  -- Only Studio V2 source records.
  CONSTRAINT jcn_v2_snapshot_source
    CHECK (
      snapshot->>'source' = 'studio-v2'
    ),

  -- Current normalized snapshot schema.
  CONSTRAINT jcn_v2_snapshot_version
    CHECK (
      snapshot->>'schemaVersion' = '1'
    ),

  -- Exact database identity must match JSON.
 
  CONSTRAINT jcn_v2_snapshot_identity
    CHECK (
      (
        snapshot->>'customerId' =
          customer_id::text
        AND
        snapshot->'draft'->>'id' =
          draft_id::text
        AND
        snapshot->'draft'->>'revision' =
          draft_revision::text
      ) IS TRUE
    ),

  CONSTRAINT jcn_v2_snapshot_authorization
    CHECK (
      (
        snapshot->'authorization'->>
          'designerApproved' = 'false'
        AND
        snapshot->'authorization'->>
          'checkoutAuthorized' = 'false'
      ) IS TRUE
    ),



  -- Expected normalized garment and design fields.
  CONSTRAINT jcn_v2_snapshot_structure
    CHECK (
      jsonb_typeof(snapshot->'garment') = 'object'

      AND

      jsonb_typeof(snapshot->'printing') = 'array'

      AND

      jsonb_typeof(snapshot->'layers') = 'object'

      AND

      jsonb_typeof(snapshot->'artwork') = 'array'

      AND

      jsonb_typeof(snapshot->'history') = 'object'
    )
);

COMMENT ON TABLE
  public.jcn_studio_v2_design_snapshots
IS
  'JCN Studio V2 immutable customer design snapshots. Local migration candidate; RPC-only application access.';

-- =========================================================
-- 03. ROW LEVEL SECURITY
-- =========================================================

ALTER TABLE public.jcn_studio_v2_design_snapshots
  ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.jcn_studio_v2_design_snapshots
  FORCE ROW LEVEL SECURITY;

-- No client-facing RLS policies are created.
-- Ordinary roles must not access snapshot rows.
--
-- Local SECURITY DEFINER RPCs are owned by postgres,
-- which is a superuser and bypasses RLS.
-- This is specific to the isolated local test database.

-- =========================================================
-- 04. TABLE PERMISSIONS
-- =========================================================

REVOKE ALL
ON TABLE public.jcn_studio_v2_design_snapshots
FROM PUBLIC, anon, authenticated, service_role;

-- Application roles receive NO direct table access.
--
-- service_role may only use the approved RPCs.
-- No direct SELECT, INSERT, UPDATE or DELETE grants.
--
-- This differs intentionally from the original
-- candidate that granted SELECT and INSERT.

-- =========================================================
-- 05. IMMUTABILITY TRIGGER FUNCTION
-- =========================================================

CREATE FUNCTION
  public.jcn_studio_v2_snapshot_no_mutation_v1()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN

  RAISE EXCEPTION
    'Committed JCN Studio V2 snapshots are immutable.';

END;
$$;

-- Restrict direct execution of trigger function.

REVOKE ALL
ON FUNCTION
  public.jcn_studio_v2_snapshot_no_mutation_v1()
FROM PUBLIC, anon, authenticated, service_role;

-- =========================================================
-- 06. IMMUTABILITY TRIGGER
-- =========================================================

CREATE TRIGGER
  jcn_studio_v2_snapshot_immutable

BEFORE UPDATE OR DELETE
ON public.jcn_studio_v2_design_snapshots

FOR EACH ROW

EXECUTE FUNCTION
  public.jcn_studio_v2_snapshot_no_mutation_v1();

-- =========================================================
-- 07. ATOMIC SNAPSHOT COMMIT RPC
-- =========================================================

CREATE FUNCTION
  public.jcn_studio_v2_snapshot_commit_v1(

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

  v_record
    public.jcn_studio_v2_design_snapshots%ROWTYPE;

BEGIN

  -- -------------------------------------------------------
  -- A. LOCAL DATABASE GUARD
  -- -------------------------------------------------------

  IF current_database() <> 'jcn_studio_v2_concurrency_test' THEN
    RAISE EXCEPTION
      'Snapshot RPC disabled outside approved local database.';
  END IF;

  -- -------------------------------------------------------
  -- B. VALIDATE IDENTITY
  -- -------------------------------------------------------

  IF
    p_customer_id IS NULL
    OR p_draft_id IS NULL
    OR p_draft_revision IS NULL
    OR p_draft_revision < 1
  THEN
    RAISE EXCEPTION
      'Invalid snapshot identity.';
  END IF;

  -- -------------------------------------------------------
  -- C. REQUIRE ACTIVE CUSTOMER
  -- -------------------------------------------------------

  IF NOT EXISTS (

    SELECT 1
    FROM public.customer_users AS customer

    WHERE customer.id = p_customer_id

      AND lower(customer.status) = 'active'

  ) THEN

    RAISE EXCEPTION
      'Active customer account required.';

  END IF;

  -- -------------------------------------------------------
  -- D. REQUIRE COMMITTED ARTWORK MANIFEST
  -- -------------------------------------------------------

  -- The FK also enforces this relationship.
  -- Explicit check provides clearer errors.

  IF NOT EXISTS (

    SELECT 1

    FROM public.jcn_studio_v2_artwork_manifests
      AS manifest

    WHERE manifest.customer_id = p_customer_id

      AND manifest.draft_id = p_draft_id

      AND manifest.draft_revision =
        p_draft_revision

  ) THEN

    RAISE EXCEPTION
      'Committed artwork manifest required.';

  END IF;

  -- -------------------------------------------------------
  -- E. VALIDATE NORMALIZED SNAPSHOT ENVELOPE
  -- -------------------------------------------------------

  IF
    p_snapshot IS NULL

    OR jsonb_typeof(p_snapshot)
      IS DISTINCT FROM 'object'

    OR octet_length(p_snapshot::text) > 262144

    OR p_snapshot->>'source'
      IS DISTINCT FROM 'studio-v2'

    OR p_snapshot->>'schemaVersion'
      IS DISTINCT FROM '1'

    OR p_snapshot->>'customerId'
      IS DISTINCT FROM p_customer_id::text

    OR p_snapshot->'draft'->>'id'
      IS DISTINCT FROM p_draft_id::text

    OR p_snapshot->'draft'->>'revision'
      IS DISTINCT FROM p_draft_revision::text

    OR jsonb_typeof(p_snapshot->'garment')
      IS DISTINCT FROM 'object'

    OR jsonb_typeof(p_snapshot->'printing')
      IS DISTINCT FROM 'array'

    OR jsonb_typeof(p_snapshot->'layers')
      IS DISTINCT FROM 'object'

    OR jsonb_typeof(p_snapshot->'artwork')
      IS DISTINCT FROM 'array'

    OR jsonb_typeof(p_snapshot->'history')
      IS DISTINCT FROM 'object'

    OR p_snapshot->'authorization'->>
      'designerApproved'
      IS DISTINCT FROM 'false'

    OR p_snapshot->'authorization'->>
      'checkoutAuthorized'
      IS DISTINCT FROM 'false'

  THEN

    RAISE EXCEPTION
      'Invalid normalized Studio V2 snapshot.';

  END IF;

  -- -------------------------------------------------------
  -- F. VALIDATE CHECKSUM FORMAT
  -- -------------------------------------------------------

  IF
    p_sha256 IS NULL
    OR p_sha256 !~ '^[a-f0-9]{64}$'
  THEN

    RAISE EXCEPTION
      'Invalid snapshot checksum.';

  END IF;

  -- -------------------------------------------------------
  -- G. ATOMIC INSERT
  -- -------------------------------------------------------

  -- Unique constraint protects the draft revision.
  -- No check-then-insert implementation.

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

  DO NOTHING;

  -- -------------------------------------------------------
  -- H. LOAD COMMITTED DATABASE RECORD
  -- -------------------------------------------------------

  SELECT *

  INTO v_record

  FROM public.jcn_studio_v2_design_snapshots

  WHERE customer_id = p_customer_id

    AND draft_id = p_draft_id

    AND draft_revision = p_draft_revision;

  IF NOT FOUND THEN

    RAISE EXCEPTION
      'Snapshot persistence was not confirmed.';

  END IF;

  -- -------------------------------------------------------
  -- I. IDEMPOTENT RETRY VALIDATION
  -- -------------------------------------------------------

  -- Same revision and same content:
  --   Return original record.
  --
  -- Same revision and different content:
  --   Reject.
  --
  -- Snapshot hash and JSON must both match.

  IF
    v_record.snapshot IS DISTINCT FROM p_snapshot

    OR

    v_record.snapshot_sha256
      IS DISTINCT FROM p_sha256

  THEN

    RAISE EXCEPTION
      'Draft revision already contains different snapshot content.';

  END IF;

  -- -------------------------------------------------------
  -- J. RETURN COMMITTED IDENTITY
  -- -------------------------------------------------------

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
-- 08. SNAPSHOT READ RPC
-- =========================================================

CREATE FUNCTION
  public.jcn_studio_v2_snapshot_read_v1(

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

  v_record
    public.jcn_studio_v2_design_snapshots%ROWTYPE;

BEGIN

  -- -------------------------------------------------------
  -- A. LOCAL DATABASE GUARD
  -- -------------------------------------------------------

  IF current_database() <> 'jcn_studio_v2_concurrency_test' THEN

    RAISE EXCEPTION
      'Snapshot read disabled outside approved local database.';

  END IF;

  -- -------------------------------------------------------
  -- B. VALIDATE LOOKUP IDENTITY
  -- -------------------------------------------------------

  IF
    p_customer_id IS NULL
    OR p_draft_id IS NULL
    OR p_draft_revision IS NULL
    OR p_draft_revision < 1
  THEN

    RAISE EXCEPTION
      'Invalid snapshot lookup identity.';

  END IF;

  -- -------------------------------------------------------
  -- C. LOAD RECORD
  -- -------------------------------------------------------

  SELECT *

  INTO v_record

  FROM public.jcn_studio_v2_design_snapshots

  WHERE customer_id = p_customer_id

    AND draft_id = p_draft_id

    AND draft_revision = p_draft_revision;

  -- -------------------------------------------------------
  -- D. RETURN NOT FOUND
  -- -------------------------------------------------------

  IF NOT FOUND THEN

    RETURN jsonb_build_object(
      'found', false
    );

  END IF;

  -- -------------------------------------------------------
  -- E. RETURN SNAPSHOT
  -- -------------------------------------------------------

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
-- 09. LOCK DOWN COMMIT RPC PERMISSIONS
-- =========================================================

REVOKE ALL
ON FUNCTION
  public.jcn_studio_v2_snapshot_commit_v1(
    uuid,
    uuid,
    integer,
    jsonb,
    text
  )
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE
ON FUNCTION
  public.jcn_studio_v2_snapshot_commit_v1(
    uuid,
    uuid,
    integer,
    jsonb,
    text
  )
TO service_role;

-- =========================================================
-- 10. LOCK DOWN READ RPC PERMISSIONS
-- =========================================================

REVOKE ALL
ON FUNCTION
  public.jcn_studio_v2_snapshot_read_v1(
    uuid,
    uuid,
    integer
  )
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE
ON FUNCTION
  public.jcn_studio_v2_snapshot_read_v1(
    uuid,
    uuid,
    integer
  )
TO service_role;

-- =========================================================
-- 11. COMMIT MIGRATION
-- =========================================================

COMMIT;

-- =========================================================
-- END OF PHASE 1H.4C.3E
-- CORRECTED LOCAL SNAPSHOT MIGRATION
-- =========================================================
