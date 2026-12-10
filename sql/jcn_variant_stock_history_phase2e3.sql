CREATE TABLE public.jcn_variant_stock_history (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 product_id uuid NOT NULL,
 product_title text NOT NULL,
 size text NOT NULL,
 color text NOT NULL,
 quantity_before integer NOT NULL CHECK(quantity_before>=0),
 quantity_after integer NOT NULL CHECK(quantity_after>=0),
 quantity_change bigint GENERATED ALWAYS AS (quantity_after::bigint-quantity_before::bigint) STORED,
 reason text NOT NULL,
 actor text NOT NULL,
 transaction_ref text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 CHECK(quantity_before<>quantity_after)
);

CREATE INDEX jcn_variant_history_product_time
ON public.jcn_variant_stock_history(product_id,created_at DESC);

ALTER TABLE public.jcn_variant_stock_history
ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.jcn_variant_stock_history
FROM PUBLIC,anon,authenticated,service_role;

GRANT SELECT,INSERT ON public.jcn_variant_stock_history
TO service_role;

CREATE FUNCTION public.jcn_log_variant_stock_change_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path=''
AS $fn$
DECLARE
 v_title text;
BEGIN

 IF NEW.quantity IS NOT DISTINCT FROM OLD.quantity THEN
   RETURN NEW;
 END IF;

 IF NOT EXISTS(
   SELECT 1
   FROM public.jcn_product_variant_config c
   WHERE c.product_id=NEW.product_id
   AND c.inventory_mode='variant'
 ) THEN
   RETURN NEW;
 END IF;

 SELECT title INTO STRICT v_title
 FROM public.products
 WHERE id=NEW.product_id;

 INSERT INTO public.jcn_variant_stock_history
 (
   product_id,
   product_title,
   size,
   color,
   quantity_before,
   quantity_after,
   reason,
   actor,
   transaction_ref
 )
 VALUES(
   NEW.product_id,
   v_title,
   NEW.size,
   NEW.color,
   OLD.quantity,
   NEW.quantity,
   coalesce(
     nullif(current_setting('jcn.stock_reason',true),''),
     'Variant stock change'
   ),
   coalesce(
     nullif(current_setting('jcn.stock_actor',true),''),
     'System / unspecified'
   ),
   pg_current_xact_id()::text
 );

 RETURN NEW;

END
$fn$;

REVOKE ALL ON FUNCTION public.jcn_log_variant_stock_change_v1()
FROM PUBLIC,anon,authenticated;

GRANT EXECUTE ON FUNCTION public.jcn_log_variant_stock_change_v1()
TO service_role;

CREATE TRIGGER jcn_variant_stock_audit_v1
AFTER UPDATE OF quantity
ON public.jcn_product_variant_stock
FOR EACH ROW
EXECUTE FUNCTION public.jcn_log_variant_stock_change_v1();
