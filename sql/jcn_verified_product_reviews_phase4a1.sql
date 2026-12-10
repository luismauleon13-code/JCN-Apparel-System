CREATE TABLE public.jcn_product_reviews (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 customer_id uuid NOT NULL REFERENCES public.customer_users(id) ON DELETE RESTRICT,
 product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
 order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
 rating smallint NOT NULL CHECK(rating BETWEEN 1 AND 5),
 comment text NOT NULL DEFAULT '' CHECK(char_length(comment)<=2000),
 visibility text NOT NULL DEFAULT 'visible' CHECK(visibility IN ('visible','hidden')),
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 UNIQUE(customer_id,product_id)
);

CREATE INDEX jcn_product_reviews_public_idx
ON public.jcn_product_reviews(product_id,created_at DESC,id)
WHERE visibility='visible';

CREATE TABLE public.jcn_product_review_photos (
 review_id uuid NOT NULL
 REFERENCES public.jcn_product_reviews(id)
 ON DELETE CASCADE,
 position smallint NOT NULL CHECK(position BETWEEN 1 AND 5),
 mime_type text NOT NULL
 CHECK(mime_type IN ('image/jpeg','image/png','image/webp')),
 image_bytes bytea NOT NULL
 CHECK(octet_length(image_bytes) BETWEEN 1 AND 524288),
 PRIMARY KEY(review_id,position)
);

ALTER TABLE public.jcn_product_reviews
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.jcn_product_review_photos
ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON
public.jcn_product_reviews,
public.jcn_product_review_photos
FROM PUBLIC,anon,authenticated,service_role;

GRANT SELECT,INSERT ON
public.jcn_product_reviews,
public.jcn_product_review_photos
TO service_role;

CREATE FUNCTION public.jcn_submit_product_review_v1(
 p_customer_id uuid,
 p_order_id uuid,
 p_product_id uuid,
 p_rating integer,
 p_comment text,
 p_photos jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path=''
AS $fn$
DECLARE
 v_review public.jcn_product_reviews%ROWTYPE;
 v_order public.orders%ROWTYPE;
 v_photo jsonb;
 v_bytes bytea;
 v_mime text;
 v_pos integer:=0;
BEGIN

 PERFORM 1
 FROM public.customer_users
 WHERE id=p_customer_id
 AND lower(trim(status))='active'
 FOR SHARE;

 IF NOT FOUND THEN
   RAISE EXCEPTION 'Unauthorized review customer'
   USING ERRCODE='42501';
 END IF;

 IF p_rating IS NULL
 OR p_rating NOT BETWEEN 1 AND 5
 OR char_length(coalesce(p_comment,''))>2000
 OR jsonb_typeof(p_photos) IS DISTINCT FROM 'array'
 OR jsonb_array_length(p_photos)>5
 THEN
   RAISE EXCEPTION 'Invalid review'
   USING ERRCODE='22023';
 END IF;

 SELECT * INTO v_order
 FROM public.orders
 WHERE id=p_order_id
 AND user_id=p_customer_id
 FOR SHARE;

 IF NOT FOUND
 OR lower(trim(coalesce(v_order.status,'')))<>'completed'
 OR lower(trim(coalesce(v_order.payment_status,'')))<>'paid'
 THEN
   RAISE EXCEPTION 'A completed paid purchase is required'
   USING ERRCODE='42501';
 END IF;

 IF jsonb_typeof(v_order.inventory_items)
 IS DISTINCT FROM 'array'
 OR NOT EXISTS(
   SELECT 1
   FROM jsonb_array_elements(v_order.inventory_items) x
   WHERE x->>'product_id'=p_product_id::text
   AND CASE
     WHEN jsonb_typeof(x->'quantity')='number'
     THEN (x->>'quantity')::numeric>0
     ELSE false
   END
 )
 THEN
   RAISE EXCEPTION 'Product not purchased in this order'
   USING ERRCODE='42501';
 END IF;

 INSERT INTO public.jcn_product_reviews(
   customer_id,
   order_id,
   product_id,
   rating,
   comment
 )
 VALUES(
   p_customer_id,
   p_order_id,
   p_product_id,
   p_rating,
   trim(coalesce(p_comment,''))
 )
 RETURNING * INTO v_review;

 FOR v_photo IN
   SELECT value FROM jsonb_array_elements(p_photos)
 LOOP

   v_pos:=v_pos+1;

   v_mime:=v_photo->>'mime';

   IF v_mime IS NULL
   OR v_mime NOT IN ('image/jpeg','image/png','image/webp')
   OR jsonb_typeof(v_photo->'base64')
      IS DISTINCT FROM 'string'
   OR length(v_photo->>'base64')
      NOT BETWEEN 4 AND 699052
   THEN
     RAISE EXCEPTION 'Invalid review photo'
     USING ERRCODE='22023';
   END IF;

   v_bytes:=decode(
     v_photo->>'base64',
     'base64'
   );

   IF octet_length(v_bytes)
      NOT BETWEEN 1 AND 524288
   OR NOT (
     (
       v_mime='image/jpeg'
       AND substring(v_bytes from 1 for 3)
       =decode('ffd8ff','hex')
     )
     OR (
       v_mime='image/png'
       AND substring(v_bytes from 1 for 8)
       =decode('89504e470d0a1a0a','hex')
     )
     OR (
       v_mime='image/webp'
       AND substring(v_bytes from 1 for 4)
       =convert_to('RIFF','UTF8')
       AND substring(v_bytes from 9 for 4)
       =convert_to('WEBP','UTF8')
     )
   )
   THEN
     RAISE EXCEPTION 'Invalid image signature'
     USING ERRCODE='22023';
   END IF;

   INSERT INTO public.jcn_product_review_photos(
     review_id,
     position,
     mime_type,
     image_bytes
   )
   VALUES(
     v_review.id,
     v_pos,
     v_mime,
     v_bytes
   );

 END LOOP;

 RETURN jsonb_build_object(
   'id',v_review.id,
   'rating',v_review.rating,
   'created_at',v_review.created_at,
   'photo_count',v_pos
 );

END
$fn$;

REVOKE ALL ON FUNCTION
public.jcn_submit_product_review_v1(
 uuid,uuid,uuid,integer,text,jsonb
)
FROM PUBLIC,anon,authenticated;

GRANT EXECUTE ON FUNCTION
public.jcn_submit_product_review_v1(
 uuid,uuid,uuid,integer,text,jsonb
)
TO service_role;
