-- JCN STUDIO V2 BULK PAYMENT LEDGER
-- Validated with mandatory rollback.
-- Development draft only.

BEGIN;

SET LOCAL lock_timeout = '3s';

-- =====================================================
-- 01. BULK PAYMENT PLANS
-- =====================================================

CREATE TABLE jcn_order_private.bulk_payment_plans (

    order_id uuid PRIMARY KEY
        REFERENCES public.orders(id)
        ON DELETE RESTRICT,

    custom_quantity integer NOT NULL
        CHECK (custom_quantity >= 10),

    environment text NOT NULL
        CHECK (environment IN ('sandbox', 'live')),

    subtotal_minor bigint NOT NULL
        CHECK (
            subtotal_minor BETWEEN 2 AND 9007199254740991
        ),

    shipping_minor bigint NOT NULL
        CHECK (
            shipping_minor BETWEEN 0 AND 9007199254740991
        ),

    total_minor bigint GENERATED ALWAYS AS (
        subtotal_minor + shipping_minor
    ) STORED,

    downpayment_minor bigint GENERATED ALWAYS AS (
        (subtotal_minor + 1) / 2
    ) STORED,

    initial_due_minor bigint GENERATED ALWAYS AS (
        (subtotal_minor + 1) / 2 + shipping_minor
    ) STORED,

    balance_due_minor bigint GENERATED ALWAYS AS (
        subtotal_minor / 2
    ) STORED,

    created_at timestamptz NOT NULL
        DEFAULT statement_timestamp(),

    CHECK (
        subtotal_minor + shipping_minor
            <= 9007199254740991
    ),

    UNIQUE (
        order_id,
        environment,
        subtotal_minor,
        shipping_minor
    )
);

-- =====================================================
-- 02. VERIFIED PAYMENT CAPTURES
-- =====================================================

CREATE TABLE jcn_order_private.bulk_payment_captures (

    order_id uuid NOT NULL,

    environment text NOT NULL
        CHECK (environment IN ('sandbox', 'live')),

    subtotal_minor bigint NOT NULL,

    shipping_minor bigint NOT NULL,

    stage text NOT NULL
        CHECK (stage IN ('deposit', 'balance')),

    predecessor_stage text GENERATED ALWAYS AS (
        CASE
            WHEN stage = 'balance'
                THEN 'deposit'::text
            ELSE NULL::text
        END
    ) STORED,

    request_id uuid NOT NULL UNIQUE,

    paypal_order_id text NOT NULL
        CHECK (
            paypal_order_id ~ '^[A-Za-z0-9_-]{1,64}$'
        ),

    paypal_capture_id text NOT NULL
        CHECK (
            paypal_capture_id ~ '^[A-Za-z0-9_-]{1,64}$'
        ),

    currency text NOT NULL
        CHECK (currency = 'PHP'),

    amount_minor bigint NOT NULL
        CHECK (amount_minor > 0),

    verified_at timestamptz NOT NULL
        CHECK (isfinite(verified_at)),

    PRIMARY KEY (
        order_id,
        stage
    ),

    UNIQUE (
        environment,
        paypal_order_id
    ),

    UNIQUE (
        environment,
        paypal_capture_id
    ),

    FOREIGN KEY (
        order_id,
        environment,
        subtotal_minor,
        shipping_minor
    )
    REFERENCES jcn_order_private.bulk_payment_plans (
        order_id,
        environment,
        subtotal_minor,
        shipping_minor
    )
    ON DELETE RESTRICT,

    FOREIGN KEY (
        order_id,
        predecessor_stage
    )
    REFERENCES jcn_order_private.bulk_payment_captures (
        order_id,
        stage
    )
    ON DELETE RESTRICT,

    CHECK (

        amount_minor = CASE

            WHEN stage = 'deposit'
            THEN (subtotal_minor + 1) / 2
                + shipping_minor

            ELSE subtotal_minor / 2

        END
    )
);

-- =====================================================
-- 03. COMPUTED PAYMENT BALANCES
-- =====================================================

CREATE VIEW jcn_order_private.bulk_payment_balances

WITH (security_invoker = true)

AS

SELECT

    p.order_id,

    p.custom_quantity,

    p.environment,

    p.subtotal_minor,

    p.shipping_minor,

    p.total_minor,

    p.downpayment_minor,

    p.initial_due_minor,

    p.balance_due_minor,

    COALESCE(
        SUM(c.amount_minor),
        0
    )::bigint AS amount_paid_minor,

    (
        p.total_minor -
        COALESCE(SUM(c.amount_minor), 0)
    )::bigint AS outstanding_minor,

    CASE

        WHEN COUNT(c.stage) = 0
            THEN 'Unpaid'

        WHEN COUNT(c.stage) = 2
            THEN 'Paid'

        ELSE 'Partially Paid'

    END AS payment_status

FROM jcn_order_private.bulk_payment_plans p

LEFT JOIN jcn_order_private.bulk_payment_captures c

    ON c.order_id = p.order_id

GROUP BY p.order_id;

-- =====================================================
-- 04. SECURITY
-- =====================================================

ALTER TABLE jcn_order_private.bulk_payment_plans
ENABLE ROW LEVEL SECURITY;

ALTER TABLE jcn_order_private.bulk_payment_captures
ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON

    jcn_order_private.bulk_payment_plans,

    jcn_order_private.bulk_payment_captures,

    jcn_order_private.bulk_payment_balances

FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT, INSERT ON

    jcn_order_private.bulk_payment_plans,

    jcn_order_private.bulk_payment_captures

TO service_role;

GRANT SELECT ON

    jcn_order_private.bulk_payment_balances

TO service_role;

-- =====================================================
-- 05. MANDATORY DEVELOPMENT ROLLBACK
-- =====================================================

ROLLBACK;
