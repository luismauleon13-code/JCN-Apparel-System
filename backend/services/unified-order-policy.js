'use strict';

// Shared order invariants. All monetary calculations use integer centavos.
// This module neither captures payments nor replaces the inventory/order RPCs.
class OrderPolicyError extends Error {
  constructor(message, status = 409) { super(message); this.status = status; }
}

const CUSTOM_FIELDS = Object.freeze([
  'is_customized', 'customized', 'design_id', 'custom_design', 'design_data',
  'customization', 'customization_id', 'custom_design_request_id',
  'approved_design_id', 'approved_design_version', 'design_version',
  'production_snapshot', 'studio_design_id', 'studio_approval', 'model_id'
]);
function isCustomized(item) {
  return Boolean(item && (item.source === 'studio-v2' ||
    CUSTOM_FIELDS.some(key => item[key] !== undefined && item[key] !== null && item[key] !== false)));
}
function cents(value, label = 'Amount', allowZero = true) {
  if (!['number', 'string'].includes(typeof value) || String(value).trim() === '') {
    throw new OrderPolicyError(`${label} is missing or invalid.`);
  }
  const n = Number(value), result = Math.round(n * 100);
  if (!Number.isFinite(n) || n < 0 || (!allowZero && n === 0) ||
      !Number.isSafeInteger(result) || Math.abs(n * 100 - result) > 0.000001) {
    throw new OrderPolicyError(`${label} must be a valid PHP amount.`);
  }
  return result;
}

function verifiedPayableTotal(order) {
  const total = cents(order.total_amount, 'Stored total', false);
  const subtotal = cents(order.subtotal, 'Stored subtotal');
  const shipping = cents(order.delivery_fee, 'Stored shipping fee');
  if (!Number.isSafeInteger(subtotal + shipping) || total !== subtotal + shipping) {
    throw new OrderPolicyError('Stored order amounts do not match. This order requires reconciliation before payment.');
  }
  // Deposits require the atomic ledger adapter; the full-payment capture path
  // must never settle a partial payment as Paid.
  if (order.payment_plan === 'deposit' ||
      (order.required_downpayment != null && cents(order.required_downpayment) > 0)) {
    throw new OrderPolicyError('This order requires the verified deposit payment workflow.');
  }
  return (total / 100).toFixed(2);
}

const BULK_POLICY = 'custom-items-half'; // Customer-confirmed 2026-12-09.
function paymentPlan({items, deliveryFee, paymentMethod, bulkPolicy = BULK_POLICY}) {
  if (!Array.isArray(items) || !items.length) throw new OrderPolicyError('Order items are required.', 400);
  let regular = 0, customized = 0, customQuantity = 0;
  for (const item of items) {
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1) throw new OrderPolicyError('Invalid order quantity.', 400);
    const amount = cents(item.price, 'Verified item price', false) * item.quantity;
    if (!Number.isSafeInteger(amount)) throw new OrderPolicyError('Order amount exceeds the supported limit.', 400);
    if (isCustomized(item)) { customized += amount; customQuantity += item.quantity; }
    else regular += amount;
  }
  const shipping = cents(deliveryFee, 'Shipping fee');
  const total = regular + customized + shipping;
  if (!Number.isSafeInteger(total)) throw new OrderPolicyError('Invalid order total.', 400);
  const bulk = customQuantity >= 10;
  if (!['COD', 'PayPal'].includes(paymentMethod)) throw new OrderPolicyError('Unsupported payment method.', 400);
  if (bulk && paymentMethod === 'COD') throw new OrderPolicyError('Bulk customized orders require an online downpayment. COD is unavailable.');
  if (bulk && !['custom-items-half', 'whole-order-half'].includes(bulkPolicy)) {
    throw new OrderPolicyError('Bulk checkout policy must be confirmed before payment.', 503);
  }
  const deposit = bulk ? Math.ceil((bulkPolicy === 'whole-order-half' ? total : customized) / 2) : 0;
  const dueNow = paymentMethod === 'COD' ? 0 : bulk
    ? deposit + (bulkPolicy === 'custom-items-half' ? regular + shipping : 0) : total;
  return Object.freeze({
    bulk, policy: bulk ? bulkPolicy : 'full', total_approved_amount: total / 100,
    required_downpayment: deposit / 100, amount_due_now: dueNow / 100,
    amount_paid: 0, outstanding_balance: total / 100,
    balance_after_initial_payment: (total - dueNow) / 100,
    payment_status: 'Unpaid'
  });
}

function releaseBalanceSatisfied(order) {
  if (String(order.payment_status || '').trim().toLowerCase() !== 'paid') return false;
  try {
    if (order.outstanding_balance != null && cents(order.outstanding_balance) !== 0) return false;
    if (order.amount_paid != null && cents(order.amount_paid) !== cents(order.total_amount)) return false;
    return true;
  } catch { return false; }
}

module.exports = {OrderPolicyError, CUSTOM_FIELDS, BULK_POLICY, isCustomized, cents, verifiedPayableTotal, paymentPlan, releaseBalanceSatisfied};
