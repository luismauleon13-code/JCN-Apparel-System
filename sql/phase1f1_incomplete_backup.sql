-- JCN Studio V2 — Phase 1F.1, reviewed candidate migration.
-- NOT APPROVED FOR DIRECT PRODUCTION EXECUTION.
-- Test against an isolated restored copy, verify backup/recovery, and review permissions.
-- Uses existing public.graphic_design_requests; does not modify orders or payments.
-- Must be invoked only by a trusted backend holding service_role credentials.

BEGIN;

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
  payload_hash text NOT NULL,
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