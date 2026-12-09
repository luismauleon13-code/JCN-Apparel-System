BEGIN;

DO $$
BEGIN
  IF current_database() <> 'jcn_studio_v2_restore_test' THEN
    RAISE EXCEPTION 'LOCAL DATABASE ONLY';
  END IF;
END;
$$;

INSERT INTO public.customer_users
  (id, full_name, email, username, password, status)
VALUES (
  'bf1567e1-0259-4dcc-b3d6-0df96dc2bfaa',
  'JCN Concurrency Test',
  'concurrency-bf1567e1-0259-4dcc-b3d6-0df96dc2bfaa@example.invalid',
  'concurrency_bf1567e1-0259-4dcc-b3d6-0df96dc2bfaa',
  'LOCAL_TEST_ONLY_NOT_REAL_HASH',
  'active'
);

INSERT INTO storage.objects (bucket_id, name)
VALUES ('jcn-design-previews', 'bf1567e1-0259-4dcc-b3d6-0df96dc2bfaa/bdcd49b5-5e88-4e9f-a5b7-72603db274cf/1/front.png');

SELECT public.jcn_studio_v2_manifest_commit_v1(
  'bf1567e1-0259-4dcc-b3d6-0df96dc2bfaa'::uuid,
  'bdcd49b5-5e88-4e9f-a5b7-72603db274cf'::uuid,
  1,
  jsonb_build_array(
    jsonb_build_object(
      'path', 'bf1567e1-0259-4dcc-b3d6-0df96dc2bfaa/bdcd49b5-5e88-4e9f-a5b7-72603db274cf/1/front.png',
      'sha256', repeat('a', 64)
    )
  )
);

COMMIT;