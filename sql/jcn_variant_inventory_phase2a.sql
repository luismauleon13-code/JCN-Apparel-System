CREATE TABLE public.jcn_product_variant_config (
    product_id uuid PRIMARY KEY REFERENCES public.products(id) ON DELETE RESTRICT,
    supplier_code text CHECK (supplier_code IS NULL OR supplier_code ~ '^[0-9]{4}$'),
    inventory_mode text NOT NULL DEFAULT 'legacy',
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT jcn_variant_config_legacy_only CHECK (inventory_mode = 'legacy')
);

CREATE TABLE public.jcn_product_variant_stock (
    product_id uuid NOT NULL REFERENCES public.jcn_product_variant_config(product_id) ON DELETE RESTRICT,
    size text NOT NULL CHECK (char_length(size) BETWEEN 1 AND 16 AND size = upper(btrim(size))),
    color text NOT NULL CHECK (char_length(color) BETWEEN 1 AND 100 AND color = btrim(color)),
    quantity integer NOT NULL DEFAULT 0 CHECK (quantity >= 0),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (product_id, size, color)
);

CREATE UNIQUE INDEX jcn_variant_stock_color_identity
ON public.jcn_product_variant_stock (product_id, size, lower(color));

ALTER TABLE public.jcn_product_variant_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.jcn_product_variant_stock ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.jcn_product_variant_config, public.jcn_product_variant_stock FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.jcn_product_variant_config, public.jcn_product_variant_stock TO service_role;

COMMENT ON TABLE public.jcn_product_variant_config IS 'Phase 2A: prepared configuration only; legacy inventory remains authoritative until transaction integration.';
COMMENT ON TABLE public.jcn_product_variant_stock IS 'Phase 2A: prepared size/color stock; not used by order processing until explicit activation.';
