
CREATE TABLE public.jcn_review_moderation_history (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 review_id uuid NOT NULL REFERENCES public.jcn_product_reviews(id) ON DELETE RESTRICT,
 actor_id uuid NOT NULL REFERENCES public.admin_users(id) ON DELETE RESTRICT,
 previous_visibility text NOT NULL CHECK(previous_visibility IN ('visible','hidden')),
 new_visibility text NOT NULL CHECK(new_visibility IN ('visible','hidden')),
 reason text NOT NULL CHECK(char_length(trim(reason)) BETWEEN 1 AND 500),
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 CHECK(previous_visibility<>new_visibility)
);

CREATE INDEX jcn_review_moderation_review_time
ON public.jcn_review_moderation_history(review_id,created_at DESC);

ALTER TABLE public.jcn_review_moderation_history ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.jcn_review_moderation_history
FROM PUBLIC,anon,authenticated,service_role;

GRANT SELECT,INSERT ON public.jcn_review_moderation_history TO service_role;
GRANT UPDATE(visibility) ON public.jcn_product_reviews TO service_role;

CREATE FUNCTION public.jcn_moderate_product_review_v1(
 p_actor_id uuid,p_review_id uuid,p_expected text,p_visibility text,p_reason text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE r public.jcn_product_reviews%ROWTYPE;
BEGIN
 PERFORM 1 FROM public.admin_users
 WHERE id=p_actor_id
 AND lower(trim(role))='admin'
 AND lower(trim(status))='active'
 FOR SHARE;

 IF NOT FOUND THEN
   RAISE EXCEPTION 'Admin access required' USING ERRCODE='42501';
 END IF;

 IF p_expected IS NULL
 OR p_expected NOT IN ('visible','hidden')
 OR p_visibility IS NULL
 OR p_visibility NOT IN ('visible','hidden')
 OR p_expected=p_visibility
 OR coalesce(char_length(trim(p_reason)),0) NOT BETWEEN 1 AND 500
 THEN
   RAISE EXCEPTION 'Invalid moderation action' USING ERRCODE='22023';
 END IF;

 SELECT * INTO r
 FROM public.jcn_product_reviews
 WHERE id=p_review_id FOR UPDATE;

 IF NOT FOUND THEN
   RAISE EXCEPTION 'Review not found' USING ERRCODE='P0002';
 END IF;

 IF r.visibility IS DISTINCT FROM p_expected THEN
   RAISE EXCEPTION 'Review changed; reload' USING ERRCODE='40001';
 END IF;

 UPDATE public.jcn_product_reviews
 SET visibility=p_visibility WHERE id=r.id;

 INSERT INTO public.jcn_review_moderation_history(
 review_id,actor_id,previous_visibility,new_visibility,reason
 )
 VALUES(
 r.id,p_actor_id,r.visibility,p_visibility,trim(p_reason)
 );

 RETURN jsonb_build_object(
 'id',r.id,'visibility',p_visibility
 );
END
$fn$;

REVOKE ALL ON FUNCTION
public.jcn_moderate_product_review_v1(uuid,uuid,text,text,text)
FROM PUBLIC,anon,authenticated;

GRANT EXECUTE ON FUNCTION
public.jcn_moderate_product_review_v1(uuid,uuid,text,text,text)
TO service_role;
