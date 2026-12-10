-- Applied to jcn-system (main) through Supabase migration 20261210142000.
-- Historical migration record; do not re-run blindly.
-- Adds nullable fields only; no existing data is updated or deleted.
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS credential_version uuid;
ALTER TABLE public.customer_users ADD COLUMN IF NOT EXISTS credential_version uuid;
ALTER TABLE public.orders
 ADD COLUMN IF NOT EXISTS tracking_status text,
 ADD COLUMN IF NOT EXISTS stock_reserved_at timestamptz,
 ADD COLUMN IF NOT EXISTS cod_confirmed_at timestamptz,
 ADD COLUMN IF NOT EXISTS cod_confirmed_by uuid,
 ADD COLUMN IF NOT EXISTS cod_confirmation_key text,
 ADD COLUMN IF NOT EXISTS cod_collection_reference text,
 ADD COLUMN IF NOT EXISTS cod_collection_notes text,
 ADD COLUMN IF NOT EXISTS paypal_environment text,
 ADD COLUMN IF NOT EXISTS paypal_amount_minor bigint,
 ADD COLUMN IF NOT EXISTS paypal_started_at timestamptz,
 ADD COLUMN IF NOT EXISTS paypal_capture_started_at timestamptz,
 ADD COLUMN IF NOT EXISTS paypal_verified_at timestamptz,
 ADD COLUMN IF NOT EXISTS paypal_verified_by uuid,
 ADD COLUMN IF NOT EXISTS paypal_verified_via text;
ALTER TABLE public.orders
 ADD CONSTRAINT orders_paypal_amount_minor_check CHECK (paypal_amount_minor > 0),
 ADD CONSTRAINT orders_paypal_environment_check CHECK (paypal_environment IN ('sandbox','live')),
 ADD CONSTRAINT orders_paypal_verified_via_check CHECK (paypal_verified_via IN ('customer','admin'));
CREATE UNIQUE INDEX IF NOT EXISTS orders_paypal_provider_order_key ON public.orders (paypal_environment,paypal_order_id) WHERE paypal_environment IS NOT NULL AND paypal_order_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS orders_paypal_provider_capture_key ON public.orders (paypal_environment,paypal_capture_id) WHERE paypal_environment IS NOT NULL AND paypal_capture_id IS NOT NULL;
