BEGIN;

DO $$
BEGIN
  IF current_database() <> 'jcn_studio_v2_restore_test' THEN
    RAISE EXCEPTION 'LOCAL DATABASE ONLY';
  END IF;
END;
$$;

DELETE FROM public.jcn_studio_v2_review_keys
WHERE customer_id = 'bf1567e1-0259-4dcc-b3d6-0df96dc2bfaa';

DELETE FROM public.graphic_design_requests
WHERE user_id = 'bf1567e1-0259-4dcc-b3d6-0df96dc2bfaa';

DELETE FROM public.jcn_studio_v2_artwork_manifests
WHERE customer_id = 'bf1567e1-0259-4dcc-b3d6-0df96dc2bfaa';

DELETE FROM storage.objects
WHERE bucket_id = 'jcn-design-previews'
  AND name = 'bf1567e1-0259-4dcc-b3d6-0df96dc2bfaa/bdcd49b5-5e88-4e9f-a5b7-72603db274cf/1/front.png';

DELETE FROM public.customer_users
WHERE id = 'bf1567e1-0259-4dcc-b3d6-0df96dc2bfaa';

COMMIT;