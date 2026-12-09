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
  v_other_draft uuid := gen_random_uuid();
  v_path text;
  v_assets jsonb;
  v_payload jsonb;
  v_changed jsonb;
  v_result jsonb;
  v_first_request uuid;
  v_count integer;
BEGIN

  -- Disposable customer: local test database only.
  INSERT INTO public.customer_users
    (id, full_name, email, username, password, status)
  VALUES
    (
      v_customer,
      'JCN Local Test Customer',
      'test-' || v_customer::text || '@example.invalid',
      'test_' || replace(v_customer::text, '-', ''),
      'LOCAL_TEST_NOT_A_REAL_PASSWORD_HASH',
      'active'
    );

  v_path := v_customer::text || '/' ||
            v_draft::text || '/1/front.png';

  v_assets := jsonb_build_array(
    jsonb_build_object(
      'path', v_path,
      'sha256', repeat('a', 64)
    )
  );

  -- Simulated private Storage metadata.
  INSERT INTO storage.objects (bucket_id, name)
  VALUES ('jcn-design-previews', v_path);

  PERFORM public.jcn_studio_v2_manifest_commit_v1(
    v_customer, v_draft, 1, v_assets
  );

  v_payload := jsonb_build_object(
    'user_id', v_customer::text,
    'status', 'Submitted',
    'revision', 0,
    'apparel_type', 'T-Shirt',
    'apparel_size', 'M',
    'apparel_color', 'Black',
    'design_text', 'Local Test',
    'design_notes', 'Disposable integration test',
    'design_data', jsonb_build_object(
      'source', 'studio-v2',
      'variants', jsonb_build_array(),
      'prints', jsonb_build_array(),
      'artwork_paths', jsonb_build_array(v_path),
      'local_draft', jsonb_build_object(
        'id', v_draft::text,
        'revision', 1
      )
    )
  );

  -- TEST 1: First valid review submission.
  SELECT public.jcn_studio_v2_review_submit_once_v1(
    v_customer, v_draft, 1, v_payload
  ) INTO v_result;

  v_first_request := (v_result->>'id')::uuid;

  IF v_first_request IS NULL
     OR v_result->>'status' IS DISTINCT FROM 'Submitted'
     OR v_result->>'current_status' IS DISTINCT FROM 'Submitted'
     OR v_result->>'user_id' IS DISTINCT FROM v_customer::text
  THEN
    RAISE EXCEPTION 'TEST 1 FAILED: Invalid response';
  END IF;

  RAISE NOTICE 'PASS 1: Initial review submission';

  -- TEST 2: Identical retry returns the original request.
  SELECT public.jcn_studio_v2_review_submit_once_v1(
    v_customer, v_draft, 1, v_payload
  ) INTO v_result;

  IF (v_result->>'id')::uuid IS DISTINCT FROM v_first_request THEN
    RAISE EXCEPTION 'TEST 2 FAILED: Duplicate request generated';
  END IF;

  RAISE NOTICE 'PASS 2: Identical retry is idempotent';

  -- TEST 3: Conflicting payload must be rejected.
  v_changed := jsonb_set(
    v_payload, '{design_text}', '"Changed Artwork"'
  );

  BEGIN
    PERFORM public.jcn_studio_v2_review_submit_once_v1(
      v_customer, v_draft, 1, v_changed
    );
    RAISE EXCEPTION 'TEST 3 FAILED: Conflict accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE
      '%Draft revision already submitted with different content%'
    THEN
      RAISE;
    END IF;
  END;

  RAISE NOTICE 'PASS 3: Conflicting payload rejected';

  -- TEST 4: Artwork paths must match committed manifest.
  v_changed := jsonb_set(
    v_payload,
    '{design_data,artwork_paths}',
    '["wrong/path.png"]'::jsonb
  );

  BEGIN
    PERFORM public.jcn_studio_v2_review_submit_once_v1(
      v_customer, v_draft, 1, v_changed
    );
    RAISE EXCEPTION 'TEST 4 FAILED: Mismatch accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%Artwork manifest mismatch%' THEN
      RAISE;
    END IF;
  END;

  RAISE NOTICE 'PASS 4: Artwork mismatch rejected';

  -- TEST 5: Client cannot submit an approved status.
  v_changed := jsonb_set(
    v_payload, '{status}', '"Approved"'
  );

  BEGIN
    PERFORM public.jcn_studio_v2_review_submit_once_v1(
      v_customer, v_draft, 1, v_changed
    );
    RAISE EXCEPTION 'TEST 5 FAILED: Approved status accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%Invalid Studio V2 submission payload%' THEN
      RAISE;
    END IF;
  END;

  RAISE NOTICE 'PASS 5: Invalid approval status rejected';

  -- TEST 6: Customer ID must match the payload.
  v_changed := jsonb_set(
    v_payload,
    '{user_id}',
    to_jsonb(gen_random_uuid()::text)
  );

  BEGIN
    PERFORM public.jcn_studio_v2_review_submit_once_v1(
      v_customer, v_draft, 1, v_changed
    );
    RAISE EXCEPTION 'TEST 6 FAILED: Identity mismatch accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%Invalid Studio V2 submission payload%' THEN
      RAISE;
    END IF;
  END;

  RAISE NOTICE 'PASS 6: Payload identity mismatch rejected';

  -- TEST 7: Inactive customers cannot submit.
  UPDATE public.customer_users
  SET status = 'inactive'
  WHERE id = v_customer;

  BEGIN
    PERFORM public.jcn_studio_v2_review_submit_once_v1(
      v_customer, v_draft, 1, v_payload
    );
    RAISE EXCEPTION 'TEST 7 FAILED: Inactive customer accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%Active customer account required%' THEN
      RAISE;
    END IF;
  END;

  UPDATE public.customer_users
  SET status = 'active'
  WHERE id = v_customer;

  RAISE NOTICE 'PASS 7: Inactive customer rejected';

  -- TEST 8: Missing manifest must be rejected.
  v_changed := jsonb_set(
    v_payload,
    '{design_data,local_draft,id}',
    to_jsonb(v_other_draft::text)
  );

  BEGIN
    PERFORM public.jcn_studio_v2_review_submit_once_v1(
      v_customer, v_other_draft, 1, v_changed
    );
    RAISE EXCEPTION 'TEST 8 FAILED: Missing manifest accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%Artwork manifest missing%' THEN
      RAISE;
    END IF;
  END;

  RAISE NOTICE 'PASS 8: Missing manifest rejected';

  -- TEST 9: Exactly one review and one idempotency key.
  SELECT count(*) INTO v_count
  FROM public.graphic_design_requests
  WHERE id = v_first_request AND user_id = v_customer;

  IF v_count <> 1 THEN
    RAISE EXCEPTION 'TEST 9 FAILED: Review count is %', v_count;
  END IF;

  SELECT count(*) INTO v_count
  FROM public.jcn_studio_v2_review_keys
  WHERE customer_id = v_customer;

  IF v_count <> 1 THEN
    RAISE EXCEPTION 'TEST 9 FAILED: Review key count is %', v_count;
  END IF;

  RAISE NOTICE 'PASS 9: Exactly one review and one key';
  RAISE NOTICE 'ALL 9 REVIEW TESTS PASSED';

END;
$$;

ROLLBACK;