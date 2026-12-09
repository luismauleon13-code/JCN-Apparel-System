
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  getDemoPaymentPreview,
  classifyDemoCapture
} = require('../backend/services/jcn-demo-payment-policy');

test('regular order has no bulk deposit', () => {
  const result = getDemoPaymentPreview({
    customizedSubtotal: 249,
    customizedQuantity: 1
  });

  assert.equal(result.bulk_order, false);
  assert.equal(result.business_total, 249);
  assert.equal(result.business_due_now, 249);
  assert.equal(result.required_downpayment, 0);
  assert.equal(result.demo_capture_amount, 1);
  assert.equal(result.can_release_order, false);
});

test('ten customized pieces trigger 50% deposit', () => {
  const result = getDemoPaymentPreview({
    customizedSubtotal: 2990,
    customizedQuantity: 10
  });

  assert.equal(result.bulk_order, true);
  assert.equal(result.required_downpayment, 1495);
  assert.equal(result.business_due_now, 1495);
  assert.equal(result.business_balance_after_due, 1495);
  assert.equal(result.actual_amount_paid, 0);
});

test('mixed order follows confirmed deposit policy', () => {
  const result = getDemoPaymentPreview({
    customizedSubtotal: 1100,
    regularSubtotal: 200,
    shippingFee: 85,
    customizedQuantity: 10
  });

  assert.equal(result.business_total, 1385);
  assert.equal(result.required_downpayment, 550);
  assert.equal(result.business_due_now, 835);
  assert.equal(result.business_balance_after_due, 550);
});

test('odd centavo deposit rounds upward', () => {
  const result = getDemoPaymentPreview({
    customizedSubtotal: 100.01,
    customizedQuantity: 10
  });

  assert.equal(result.required_downpayment, 50.01);
  assert.equal(result.business_balance_after_due, 50);
});

test('demo capture cannot settle business order', () => {
  const result = classifyDemoCapture({
    capturedAmount: '1.00',
    currency: 'PHP',
    providerStatus: 'COMPLETED'
  });

  assert.equal(result.demo_payment_status, 'Demo Completed');
  assert.equal(result.counts_as_business_payment, false);
  assert.equal(result.can_mark_order_paid, false);
  assert.equal(result.can_release_order, false);
});

test('incorrect demo capture is rejected', () => {
  assert.throws(() => classifyDemoCapture({
    capturedAmount: '2.00',
    currency: 'PHP',
    providerStatus: 'COMPLETED'
  }), /PHP 1.00/);
});

test('invalid financial amounts are rejected', () => {
  assert.throws(() => getDemoPaymentPreview({
    customizedSubtotal: -10,
    customizedQuantity: 10
  }));

  assert.throws(() => getDemoPaymentPreview({
    customizedSubtotal: 10.001,
    customizedQuantity: 10
  }));
});

