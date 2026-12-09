BEGIN;

DO $$
BEGIN
  IF current_database() <> 'jcn_studio_v2_restore_test' THEN
    RAISE EXCEPTION 'LOCAL DATABASE ONLY';
  END IF;
END;
$$;

INSERT INTO storage.objects (bucket_id, name)
VALUES ('jcn-design-previews', 'bf1567e1-0259-4dcc-b3d6-0df96dc2bfaa/f1ed73ff-5fca-461d-baf9-b6af5d11a206/1/front.png');

SELECT public.jcn_studio_v2_manifest_commit_v1(
  'bf1567e1-0259-4dcc-b3d6-0df96dc2bfaa'::uuid,
  'f1ed73ff-5fca-461d-baf9-b6af5d11a206'::uuid,
  1,
  jsonb_build_array(
    jsonb_build_object(
      'path', 'bf1567e1-0259-4dcc-b3d6-0df96dc2bfaa/f1ed73ff-5fca-461d-baf9-b6af5d11a206/1/front.png',
      'sha256', repeat('a', 64)
    )
  )
);

COMMIT;