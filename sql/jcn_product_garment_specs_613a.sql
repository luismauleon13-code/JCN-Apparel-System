-- Step 6.13A. Review and apply separately to a permitted environment.
-- Existing products keep their description, sizes, inventory and prices.
-- NULL means that no additional specifications have been confirmed.
BEGIN;

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS garment_specs jsonb
    CONSTRAINT products_garment_specs_object
    CHECK (jsonb_typeof(garment_specs) = 'object');

COMMENT ON COLUMN public.products.garment_specs IS
  'Optional verified public garment details: brand, sku, fabric, composition, gsm, fit, care. Measurements remain in sizes (inches).';

COMMIT;
