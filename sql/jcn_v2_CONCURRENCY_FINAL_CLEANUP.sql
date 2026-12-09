BEGIN;

DO $$
DECLARE
  v_customer uuid := 'bf1567e1-0259-4dcc-b3d6-0df96dc2bfaa';
  v_draft1 uuid := 'bdcd49b5-5e88-4e9f-a5b7-72603db274cf';
  v_draft2 uuid := 'f1ed73ff-5fca-461d-baf9-b6af5d11a206';
  v_unexpected integer;
BEGIN
  IF current_database() <> 'jcn_studio_v2_restore_test' THEN
    RAISE EXCEPTION 'LOCAL DATABASE ONLY';
  END IF;

  -- Never remove records outside the two test drafts.
  SELECT count(*) INTO v_unexpected
  FROM public.jcn_studio_v2_review_keys
  WHERE customer_id = v_customer
    AND draft_id NOT IN (v_draft1, v_draft2);

  IF v_unexpected <> 0 THEN
    RAISE EXCEPTION 'Unexpected review keys exist';
  END IF;

  SELECT count(*) INTO v_unexpected
  FROM public.jcn_studio_v2_artwork_manifests
  WHERE customer_id = v_customer
    AND draft_id NOT IN (v_draft1, v_draft2);

  IF v_unexpected <> 0 THEN
    RAISE EXCEPTION 'Unexpected manifests exist';
  END IF;

  SELECT count(*) INTO v_unexpected
  FROM public.graphic_design_requests g
  WHERE g.user_id = v_customer
    AND NOT EXISTS (
      SELECT 1
      FROM public.jcn_studio_v2_review_keys k
      WHERE k.request_id = g.id
        AND k.customer_id = v_customer
        AND k.draft_id IN (v_draft1, v_draft2)
    );

  IF v_unexpected <> 0 THEN
    RAISE EXCEPTION 'Unexpected design requests exist';
  END IF;

  DELETE FROM public.jcn_studio_v2_review_keys
  WHERE customer_id = v_customer
    AND draft_id IN (v_draft1, v_draft2);

  DELETE FROM public.graphic_design_requests
  WHERE user_id = v_customer;

  DELETE FROM public.jcn_studio_v2_artwork_manifests
  WHERE customer_id = v_customer
    AND draft_id IN (v_draft1, v_draft2);

  DELETE FROM storage.objects
  WHERE bucket_id = 'jcn-design-previews'
    AND name IN (
      v_customer::text || '/' || v_draft1::text || '/1/front.png',
      v_customer::text || '/' || v_draft2::text || '/1/front.png'
    );

  DELETE FROM public.customer_users
  WHERE id = v_customer
    AND email = 'concurrency-' || v_customer::text || '@example.invalid';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Disposable customer not found';
  END IF;

  RAISE NOTICE 'Both concurrency fixtures removed';
END;
$$;

COMMIT;