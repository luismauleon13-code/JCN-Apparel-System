-- Permit expired sale metadata without allowing active-sale COD orders.
-- Main products.sale_end is timestamp without time zone.
-- UTC cutoff is conservative for the Manila local-time interpretation.
-- The existing locked full-price and approved subtotal checks remain intact.
BEGIN;
DO $patch$
DECLARE
  v_old text := 'OR coalesce(v_product.sale_percent, 0) <> 0 THEN';
  v_new text := $replacement$OR (
       coalesce(v_product.sale_percent, 0) <> 0
       AND (
         v_product.sale_end IS NULL
         OR v_product.sale_end >= (statement_timestamp() AT TIME ZONE 'UTC')
       )
     ) THEN$replacement$;
  v_def text;
BEGIN
  SELECT pg_get_functiondef(
    'public.jcn_studio_v2_commit_cod_v2(uuid,uuid,integer,uuid,jsonb,jsonb,jsonb)'::regprocedure
  ) INTO v_def;

  IF strpos(v_def, v_new) > 0 THEN
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) THEN
    RAISE EXCEPTION 'Expected COD sale guard not found exactly once';
  END IF;

  EXECUTE replace(v_def, v_old, v_new);
END;
$patch$;
COMMIT;
