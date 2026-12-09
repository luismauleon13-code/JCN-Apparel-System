SELECT public.jcn_studio_v2_review_submit_once_v1(
  'bf1567e1-0259-4dcc-b3d6-0df96dc2bfaa'::uuid,
  'bdcd49b5-5e88-4e9f-a5b7-72603db274cf'::uuid,
  1,
  jsonb_build_object(
    'user_id', 'bf1567e1-0259-4dcc-b3d6-0df96dc2bfaa',
    'status', 'Submitted',
    'revision', 0,
    'apparel_type', 'T-Shirt',
    'apparel_size', 'M',
    'apparel_color', 'Black',
    'design_text', 'Concurrent Test',
    'design_notes', 'Local-only concurrency fixture',
    'design_data', jsonb_build_object(
      'source', 'studio-v2',
      'variants', jsonb_build_array(),
      'prints', jsonb_build_array(),
      'artwork_paths', jsonb_build_array('bf1567e1-0259-4dcc-b3d6-0df96dc2bfaa/bdcd49b5-5e88-4e9f-a5b7-72603db274cf/1/front.png'),
      'local_draft', jsonb_build_object(
        'id', 'bdcd49b5-5e88-4e9f-a5b7-72603db274cf',
        'revision', 1
      )
    )
  )
);