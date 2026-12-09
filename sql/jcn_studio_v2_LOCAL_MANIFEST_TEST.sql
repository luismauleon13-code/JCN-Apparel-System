BEGIN;

DO $$
BEGIN
  IF current_database() <> 'jcn_studio_v2_restore_test' THEN
    RAISE EXCEPTION 'LOCAL TEST DATABASE ONLY';
  END IF;
END;
$$;

DO $$
DECLARE
  v_customer uuid := gen_random_uuid();
  v_draft uuid := gen_random_uuid();
  v_path text;
  v_assets jsonb;
  v_conflict jsonb;
  v_result jsonb;
  v_count integer;
BEGIN
  v_path := v_customer::text || '/' ||
            v_draft::text || '/1/front.png';

  v_assets := jsonb_build_array(
    jsonb_build_object(
      'path', v_path,
      'sha256', repeat('a', 64)
    )
  );

  v_conflict := jsonb_build_array(
    jsonb_build_object(
      'path', v_path,
      'sha256', repeat('b', 64)
    )
  );

  -- Simulated local Storage object metadata.
  INSERT INTO storage.objects (bucket_id, name)
  VALUES ('jcn-design-previews', v_path);

  -- TEST 1: First commit.
  SELECT public.jcn_studio_v2_manifest_commit_v1(
    v_customer, v_draft, 1, v_assets
  ) INTO v_result;

  IF v_result->>'committed' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'TEST 1 FAILED';
  END IF;

  RAISE NOTICE 'PASS 1: Initial manifest commit';

  -- TEST 2: Identical retry.
  SELECT public.jcn_studio_v2_manifest_commit_v1(
    v_customer, v_draft, 1, v_assets
  ) INTO v_result;

  IF v_result->>'committed' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'TEST 2 FAILED';
  END IF;

  SELECT count(*) INTO v_count
  FROM public.jcn_studio_v2_artwork_manifests
  WHERE customer_id = v_customer
    AND draft_id = v_draft
    AND draft_revision = 1;

  IF v_count <> 1 THEN
    RAISE EXCEPTION 'TEST 2 FAILED: Duplicate records';
  END IF;

  RAISE NOTICE 'PASS 2: Idempotent retry';

  -- TEST 3: Conflicting manifest must fail.
  BEGIN
    PERFORM public.jcn_studio_v2_manifest_commit_v1(
      v_customer, v_draft, 1, v_conflict
    );
    RAISE EXCEPTION 'TEST 3 FAILED: Conflict accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE
       '%Manifest already committed with different content%' THEN
      RAISE;
    END IF;
  END;

  RAISE NOTICE 'PASS 3: Conflicting manifest rejected';

  -- TEST 4: Manifest read.
  SELECT public.jcn_studio_v2_manifest_read_v1(
    v_customer, v_draft, 1
  ) INTO v_result;

  IF v_result->>'found' IS DISTINCT FROM 'true'
     OR v_result->'assets' IS DISTINCT FROM v_assets THEN
    RAISE EXCEPTION 'TEST 4 FAILED';
  END IF;

  RAISE NOTICE 'PASS 4: Manifest read';

  -- TEST 5: Missing revision returns not found.
  SELECT public.jcn_studio_v2_manifest_read_v1(
    v_customer, v_draft, 2
  ) INTO v_result;

  IF v_result->>'found' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'TEST 5 FAILED';
  END IF;

  RAISE NOTICE 'PASS 5: Missing manifest lookup';

  -- TEST 6: Missing uploaded object must fail.
  BEGIN
    PERFORM public.jcn_studio_v2_manifest_commit_v1(
      v_customer,
      v_draft,
      2,
      jsonb_build_array(
        jsonb_build_object(
          'path',
          v_customer::text || '/' ||
          v_draft::text || '/2/missing.png',
          'sha256',
          repeat('c', 64)
        )
      )
    );
    RAISE EXCEPTION 'TEST 6 FAILED: Missing object accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%Uploaded artwork missing%' THEN
      RAISE;
    END IF;
  END;

  RAISE NOTICE 'PASS 6: Missing artwork rejected';

  -- TEST 7: Unsafe artwork path must fail.
  BEGIN
    PERFORM public.jcn_studio_v2_manifest_commit_v1(
      v_customer,
      v_draft,
      3,
      jsonb_build_array(
        jsonb_build_object(
          'path', '../unsafe.png',
          'sha256', repeat('d', 64)
        )
      )
    );
    RAISE EXCEPTION 'TEST 7 FAILED: Unsafe path accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%Unsafe artwork manifest%' THEN
      RAISE;
    END IF;
  END;

  RAISE NOTICE 'PASS 7: Unsafe artwork path rejected';

  RAISE NOTICE 'ALL 7 MANIFEST TESTS PASSED';
END;
$$;

-- No test records should remain after this transaction.
ROLLBACK;