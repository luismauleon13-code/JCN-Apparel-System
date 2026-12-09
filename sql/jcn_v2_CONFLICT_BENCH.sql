SELECT public.jcn_studio_v2_review_submit_once_v1(
  'bf1567e1-0259-4dcc-b3d6-0df96dc2bfaa'::uuid,
  'f1ed73ff-5fca-461d-baf9-b6af5d11a206'::uuid,
  1,
  jsonb_build_object(
    'user_id', 'bf1567e1-0259-4dcc-b3d6-0df96dc2bfaa',
    'status', 'Submitted',
    'revision', 0,
    'apparel_type', 'T-Shirt',
    'apparel_size', 'M',
    'apparel_color', 'Black',
    'design_text', (CASE WHEN random() < 0.5 THEN 'Conflict A' ELSE 'Conflict B' END),
    'design_notes', 'Local-only concurrency fixture',
    'design_data', jsonb_build_object(
      'source', 'studio-v2',
      'variants', jsonb_build_array(),
      'prints', jsonb_build_array(),
      'artwork_paths', jsonb_build_array('bf1567e1-0259-4dcc-b3d6-0df96dc2bfaa/f1ed73ff-5fca-461d-baf9-b6af5d11a206/1/front.png'),
      'local_draft', jsonb_build_object(
        'id', 'f1ed73ff-5fca-461d-baf9-b6af5d11a206',
        'revision', 1
      )
    )
  )
);