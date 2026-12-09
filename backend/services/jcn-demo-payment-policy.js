
'use strict';

// =========================================================
// JCN APPAREL — CAPSTONE DEMO PAYMENT POLICY
//
// Pure calculation module.
// No Supabase, PayPal, order writes, or external calls.
// All calculations use integer centavos.
// =========================================================

const DEMO_AMOUNT_CENTAVOS = 100;
const BULK_MINIMUM_QUANTITY = 10;

class DemoPaymentError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DemoPaymentError';
    this.status = 409;
  }
}

function toCentavos(value, label = 'Amount') {
  if (
    !['number', 'string'].includes(typeof value) ||
    String(value).trim() === ''
  ) {
    throw new DemoPaymentError(
      `${label} is required.`
    );
  }

  const amount = Number(value);
  const converted = amount * 100;
  const cents = Math.round(converted);

  if (
    !Number.isFinite(amount) ||
    amount < 0 ||
    !Number.isSafeInteger(cents) ||
    Math.abs(converted - cents) > 0.000001
  ) {
    throw new DemoPaymentError(
      `${label} must be a valid PHP amount.`
    );
  }

  return cents;
}

function toPesos(centavos) {
  return centavos / 100;
}

function getDemoPaymentPreview({
  customizedSubtotal,
  regularSubtotal = 0,
  shippingFee = 0,
  customizedQuantity = 0
}) {
  if (
    !Number.isSafeInteger(customizedQuantity) ||
    customizedQuantity < 0
  ) {
    throw new DemoPaymentError(
      'Customized quantity must be a valid integer.'
    );
  }

  const customCents = toCentavos(
    customizedSubtotal,
    'Customized subtotal'
  );

  const regularCents = toCentavos(
    regularSubtotal,
    'Regular subtotal'
  );

  const shippingCents = toCentavos(
    shippingFee,
    'Shipping fee'
  );

  const totalCents =
    customCents + regularCents + shippingCents;

  if (
    !Number.isSafeInteger(totalCents) ||
    totalCents <= 0
  ) {
    throw new DemoPaymentError(
      'Order total must be greater than zero.'
    );
  }

  const isBulk =
    customizedQuantity >= BULK_MINIMUM_QUANTITY;

  // Confirmed mixed-cart business policy:
  // 50% customized merchandise deposit;
  // regular merchandise and shipping paid in full.
  const depositCents = isBulk
    ? Math.ceil(customCents / 2)
    : 0;

  const businessDueNowCents = isBulk
    ? depositCents + regularCents + shippingCents
    : totalCents;

  const businessBalanceCents =
    totalCents - businessDueNowCents;

  return Object.freeze({
    currency: 'PHP',

    is_demo: true,

    demo_provider: 'PayPal',

    demo_capture_amount:
      toPesos(DEMO_AMOUNT_CENTAVOS),

    customized_quantity: customizedQuantity,

    bulk_order: isBulk,

    bulk_minimum: BULK_MINIMUM_QUANTITY,

    customized_subtotal:
      toPesos(customCents),

    regular_subtotal:
      toPesos(regularCents),

    shipping_fee:
      toPesos(shippingCents),

    business_total:
      toPesos(totalCents),

    required_downpayment:
      toPesos(depositCents),

    business_due_now:
      toPesos(businessDueNowCents),

    business_balance_after_due:
      toPesos(businessBalanceCents),

    // Preview only. No actual money has been recorded.
    actual_amount_paid: 0,

    actual_outstanding_balance:
      toPesos(totalCents),

    payment_status: 'Unpaid',

    demo_payment_status: 'Not Started',

    financial_settlement_confirmed: false,

    can_release_order: false
  });
}

function classifyDemoCapture({
  capturedAmount,
  currency,
  providerStatus
}) {
  if (
    currency !== 'PHP' ||
    providerStatus !== 'COMPLETED'
  ) {
    throw new DemoPaymentError(
      'Demo capture is not verified.'
    );
  }

  if (
    toCentavos(capturedAmount) !==
    DEMO_AMOUNT_CENTAVOS
  ) {
    throw new DemoPaymentError(
      'Demo capture amount must be PHP 1.00.'
    );
  }

  // Caller must separately authenticate and reconcile
  // the provider receipt and associated system order.
  return Object.freeze({
    demo_payment_status: 'Demo Completed',

    demo_capture_amount: 1,

    counts_as_business_payment: false,

    financial_settlement_confirmed: false,

    can_mark_order_paid: false,

    can_release_order: false
  });
}

module.exports = {
  DEMO_AMOUNT_CENTAVOS,
  BULK_MINIMUM_QUANTITY,
  DemoPaymentError,
  getDemoPaymentPreview,
  classifyDemoCapture
};
