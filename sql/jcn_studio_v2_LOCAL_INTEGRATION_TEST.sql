-- JCN Studio V2 - Phase 1F.1 COMPLETE candidate migration (v2).
-- DO NOT RUN ON PRODUCTION BEFORE RESTORED-COPY SQL AND CONCURRENCY TESTS.
-- Test against an isolated restored copy, verify backup/recovery, and review permissions.
-- Uses existing public.graphic_design_requests; does not modify orders or payments.
-- Must be invoked only by a trusted backend holding service_role credentials.
-- Assumes a fresh installation; CREATE TABLE/FUNCTION intentionally fail on name collisions.
-- SHA256 of stored artwork bytes is verified by the trusted Node verifier, NOT this SQL.

BEGIN;

-- LOCAL DRY RUN ONLY
DO $$
BEGIN
  IF current_database() <> 'jcn_studio_v2_restore_test' THEN
    RAISE EXCEPTION 'Wrong database. Local dry run only.';
  END IF;
END;
$$;
-- =========================================================
-- JCN STUDIO V2 Ã¢â‚¬â€ STAGING MIGRATION PREFLIGHT
--
-- Checks database prerequisites before CREATE statements.
-- IMPORTANT: Project identity must still be confirmed
-- manually in the Supabase Staging dashboard.
-- =========================================================

DO $$
BEGIN

  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION
      'Migration requires the expected database owner.';
  END IF;

  -- Existing required tables
  IF to_regclass('public.customer_users') IS NULL
     OR to_regclass('public.graphic_design_requests') IS NULL
  THEN
    RAISE EXCEPTION
      'Required JCN tables are missing.';
  END IF;

  -- Prevent installation over existing objects
  IF to_regclass(
      'public.jcn_studio_v2_artwork_manifests'
     ) IS NOT NULL
     OR to_regclass(
      'public.jcn_studio_v2_review_keys'
     ) IS NOT NULL
  THEN
    RAISE EXCEPTION
      'Studio V2 atomic tables already exist.';
  END IF;

  -- Require private artwork bucket
  IF NOT EXISTS (
    SELECT 1
    FROM storage.buckets
    WHERE id = 'jcn-design-previews'
      AND public = false
  ) THEN
    RAISE EXCEPTION
      'Private JCN artwork bucket is missing.';
  END IF;

  -- Refuse existing conflicting RPC functions
  IF EXISTS (
    SELECT 1
    FROM pg_proc
    WHERE proname IN (
      'jcn_studio_v2_manifest_commit_v1',
      'jcn_studio_v2_manifest_read_v1',
      'jcn_studio_v2_review_submit_once_v1'
    )
    AND pronamespace = 'public'::regnamespace
  ) THEN
    RAISE EXCEPTION
      'Existing Studio V2 RPC definitions detected.';
  END IF;

 
-- Require restricted customer access to reviews

IF has_table_privilege(
     'anon',
     'public.graphic_design_requests',
     'INSERT, UPDATE, DELETE'
   )
   OR has_table_privilege(
     'authenticated',
     'public.graphic_design_requests',
     'INSERT, UPDATE, DELETE'
   )
THEN
  RAISE EXCEPTION
    'Unsafe designer review table permissions.';
END IF;


  RAISE NOTICE
    'JCN Studio V2 migration prerequisites passed.';

END;
$$;


-- Fail rather than silently use tables with an unknown structure.
CREATE TABLE public.jcn_studio_v2_artwork_manifests (
  customer_id uuid NOT NULL,
  draft_id uuid NOT NULL,
  draft_revision integer NOT NULL CHECK (draft_revision >= 1),
  assets jsonb NOT NULL CHECK (jsonb_typeof(assets) = 'array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, draft_id, draft_revision)
);

CREATE TABLE public.jcn_studio_v2_review_keys (
  customer_id uuid NOT NULL,
  draft_id uuid NOT NULL,
  draft_revision integer NOT NULL CHECK (draft_revision >= 1),
  request_id uuid NOT NULL UNIQUE,
  payload_snapshot jsonb NOT NULL CHECK (jsonb_typeof(payload_snapshot) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, draft_id, draft_revision),
  CONSTRAINT jcn_v2_review_request_fk FOREIGN KEY (request_id)
    REFERENCES public.graphic_design_requests(id)
    DEFERRABLE INITIALLY DEFERRED
);

ALTER TABLE public.jcn_studio_v2_artwork_manifests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.jcn_studio_v2_review_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.jcn_studio_v2_artwork_manifests FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.jcn_studio_v2_review_keys FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.jcn_studio_v2_artwork_manifests TO service_role;
GRANT SELECT, INSERT ON TABLE public.jcn_studio_v2_review_keys TO service_role;

CREATE FUNCTION public.jcn_studio_v2_manifest_commit_v1(
  p_customer_id uuid, p_draft_id uuid, p_draft_revision integer, p_assets jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_prefix text;
  v_invalid integer;
  v_paths integer;
  v_saved jsonb;
BEGIN
  IF p_customer_id IS NULL OR p_draft_id IS NULL OR
     p_draft_revision IS NULL OR p_draft_revision < 1 OR
     jsonb_typeof(p_assets) IS DISTINCT FROM 'array' OR
     jsonb_array_length(p_assets) NOT BETWEEN 1 AND 8 THEN
    RAISE EXCEPTION 'Invalid artwork manifest';
  END IF;

  v_prefix := p_customer_id::text || '/' || p_draft_id::text || '/' || p_draft_revision::text || '/';
  SELECT count(*) INTO v_invalid FROM jsonb_array_elements(p_assets) AS a(item)
  WHERE jsonb_typeof(a.item) IS DISTINCT FROM 'object'
     OR COALESCE(a.item->>'path','') !~
        ('^' || v_prefix || '[A-Za-z0-9][A-Za-z0-9_-]{0,63}\.png$')
     OR COALESCE(a.item->>'sha256','') !~ '^[a-fA-F0-9]{64}$';
  IF v_invalid <> 0 THEN RAISE EXCEPTION 'Unsafe artwork manifest'; END IF;

  SELECT count(DISTINCT a.item->>'path') INTO v_paths
  FROM jsonb_array_elements(p_assets) AS a(item);
  IF v_paths <> jsonb_array_length(p_assets) THEN
    RAISE EXCEPTION 'Duplicate artwork path';
  END IF;

  -- Existence is NOT a checksum proof. The trusted Node verifier must read
  -- each private object and check the SHA-256 digest before submission.
  SELECT count(*) INTO v_invalid FROM jsonb_array_elements(p_assets) AS a(item)
  WHERE NOT EXISTS (
    SELECT 1 FROM storage.objects AS obj
    WHERE obj.bucket_id = 'jcn-design-previews'
      AND obj.name = a.item->>'path'
  );
  IF v_invalid <> 0 THEN RAISE EXCEPTION 'Uploaded artwork missing'; END IF;

  INSERT INTO public.jcn_studio_v2_artwork_manifests
    (customer_id, draft_id, draft_revision, assets)
  VALUES (p_customer_id, p_draft_id, p_draft_revision, p_assets)
  ON CONFLICT DO NOTHING;

  SELECT assets INTO v_saved FROM public.jcn_studio_v2_artwork_manifests
  WHERE customer_id = p_customer_id AND draft_id = p_draft_id
    AND draft_revision = p_draft_revision;
  IF v_saved IS DISTINCT FROM p_assets THEN
    RAISE EXCEPTION 'Manifest already committed with different content';
  END IF;
  RETURN jsonb_build_object('committed', true);
END;
$$;

CREATE FUNCTION public.jcn_studio_v2_manifest_read_v1(
  p_customer_id uuid, p_draft_id uuid, p_draft_revision integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_assets jsonb;
BEGIN
  IF p_customer_id IS NULL OR p_draft_id IS NULL OR
     p_draft_revision IS NULL OR p_draft_revision < 1 THEN
    RAISE EXCEPTION 'Invalid manifest lookup';
  END IF;
  SELECT assets INTO v_assets FROM public.jcn_studio_v2_artwork_manifests
  WHERE customer_id = p_customer_id AND draft_id = p_draft_id
    AND draft_revision = p_draft_revision;
  RETURN jsonb_build_object('found', v_assets IS NOT NULL, 'assets', v_assets);
END;
$$;

CREATE FUNCTION public.jcn_studio_v2_review_submit_once_v1(
  p_customer_id uuid, p_draft_id uuid, p_draft_revision integer, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_request uuid := gen_random_uuid();
  v_reserved uuid;
  v_key public.jcn_studio_v2_review_keys%ROWTYPE;
  v_record public.graphic_design_requests%ROWTYPE;
  v_manifest jsonb;
  v_paths jsonb;
  v_customer public.customer_users%ROWTYPE;
BEGIN
  -- Caller identity MUST first be established by the trusted Node backend;
  -- service_role RPC calls are not tied to a browser customer JWT.
  IF p_customer_id IS NULL OR p_draft_id IS NULL OR
     p_draft_revision IS NULL OR p_draft_revision < 1 OR
     jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR
     p_payload->>'user_id' IS DISTINCT FROM p_customer_id::text OR
     p_payload->>'status' IS DISTINCT FROM 'Submitted' OR
     p_payload->>'revision' IS DISTINCT FROM '0' OR
     p_payload->>'apparel_type' IS DISTINCT FROM 'T-Shirt' OR
     jsonb_typeof(p_payload->'design_data') IS DISTINCT FROM 'object' OR
     jsonb_typeof(p_payload->'design_data'->'variants') IS DISTINCT FROM 'array' OR
     jsonb_typeof(p_payload->'design_data'->'prints') IS DISTINCT FROM 'array' OR
     jsonb_typeof(p_payload->'design_data'->'artwork_paths') IS DISTINCT FROM 'array' OR
     p_payload->'design_data'->>'source' IS DISTINCT FROM 'studio-v2' OR
     p_payload->'design_data'->'local_draft'->>'id' IS DISTINCT FROM p_draft_id::text OR
     p_payload->'design_data'->'local_draft'->>'revision' IS DISTINCT FROM p_draft_revision::text OR
     p_payload ?| ARRAY['approved','approval_status','payment_status','total_amount','price'] OR
     (p_payload->'design_data') ?| ARRAY['approved','approval_status','payment_status','total_amount','price'] THEN
    RAISE EXCEPTION 'Invalid Studio V2 submission payload';
  END IF;

  SELECT * INTO v_customer
  FROM public.customer_users
  WHERE id = p_customer_id AND lower(status) = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active customer account required';
  END IF;

  SELECT assets INTO v_manifest FROM public.jcn_studio_v2_artwork_manifests
  WHERE customer_id = p_customer_id AND draft_id = p_draft_id
    AND draft_revision = p_draft_revision;
  IF v_manifest IS NULL THEN RAISE EXCEPTION 'Artwork manifest missing'; END IF;

  SELECT jsonb_agg(a.item->>'path' ORDER BY a.ordinality) INTO v_paths
  FROM jsonb_array_elements(v_manifest) WITH ORDINALITY AS a(item, ordinality);
  IF p_payload->'design_data'->'artwork_paths' IS DISTINCT FROM v_paths THEN
    RAISE EXCEPTION 'Artwork manifest mismatch';
  END IF;

  -- Exact JSONB snapshot comparison prevents hash-collision ambiguity on retries.
  -- The server authenticates the caller and verifies uploaded bytes before RPC.

  INSERT INTO public.jcn_studio_v2_review_keys
    (customer_id, draft_id, draft_revision, request_id, payload_snapshot)
  VALUES (p_customer_id, p_draft_id, p_draft_revision, v_request, p_payload)
  ON CONFLICT DO NOTHING RETURNING request_id INTO v_reserved;

  IF v_reserved IS NULL THEN
    SELECT * INTO v_key FROM public.jcn_studio_v2_review_keys
    WHERE customer_id = p_customer_id AND draft_id = p_draft_id
      AND draft_revision = p_draft_revision;
    IF NOT FOUND OR v_key.payload_snapshot IS DISTINCT FROM p_payload THEN
      RAISE EXCEPTION 'Draft revision already submitted with different content';
    END IF;
    SELECT * INTO v_record FROM public.graphic_design_requests
    WHERE id = v_key.request_id AND user_id = p_customer_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Committed review record missing'; END IF;
  ELSE
    INSERT INTO public.graphic_design_requests (
      id, user_id, customer_name, customer_email, apparel_type,
      apparel_size, apparel_color, design_text, design_notes, design_data,
      status, revision
    ) VALUES (
      v_request, p_customer_id, COALESCE(NULLIF(v_customer.full_name, ''), 'Customer'),
      v_customer.email, 'T-Shirt', p_payload->>'apparel_size',
      p_payload->>'apparel_color', COALESCE(p_payload->>'design_text',''),
      COALESCE(p_payload->>'design_notes',''), p_payload->'design_data',
      'Submitted', 0
    ) RETURNING * INTO v_record;
  END IF;

  -- 'status' acknowledges the original submission for adapter compatibility;
  -- 'current_status' explicitly reports subsequent designer transitions.
  RETURN jsonb_build_object(
    'id', v_record.id, 'user_id', v_record.user_id,
    'status', 'Submitted', 'current_status', v_record.status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.jcn_studio_v2_manifest_commit_v1(uuid, uuid, integer, jsonb)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.jcn_studio_v2_manifest_read_v1(uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.jcn_studio_v2_review_submit_once_v1(uuid, uuid, integer, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jcn_studio_v2_manifest_commit_v1(uuid, uuid, integer, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.jcn_studio_v2_manifest_read_v1(uuid, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.jcn_studio_v2_review_submit_once_v1(uuid, uuid, integer, jsonb) TO service_role;

COMMIT;