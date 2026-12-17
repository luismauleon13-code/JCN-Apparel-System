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

// Stored order classification only; never accept client-supplied payment authority.
function storedItems(order) {
  let items = order?.inventory_items;
  if (items == null) return []; // Historical regular orders may not have item snapshots.
  if (typeof items === 'string') {
    try { items = JSON.parse(items); } catch { return null; }
  }
  if (!Array.isArray(items) || items.some(i => !i || typeof i !== 'object' || Array.isArray(i))) return null;
  return items;
}
function requiresBulkPaymentIsolation(order) {
  if (order?.payment_plan === 'deposit' || order?.bulk_payment != null ||
      String(order?.payment_status || '').trim().toLowerCase() === 'partially paid') return true;
  if (order?.required_downpayment != null) {
    try { if (cents(order.required_downpayment) > 0) return true; } catch { return true; }
  }
  const items = storedItems(order);
  if (!items) return true;
  let quantity = 0;
  for (const item of items.filter(isCustomized)) {
    const n = Number(item.quantity);
    if (!['number','string'].includes(typeof item.quantity) || !Number.isSafeInteger(n) || n < 1) return true;
    quantity += n;
    if (!Number.isSafeInteger(quantity) || quantity >= 10) return true;
  }
  return false;
}
function assertRegularPayPalOrder(order) {
  const items = storedItems(order);
  if (!items || items.some(isCustomized) || requiresBulkPaymentIsolation(order)) {
    throw new OrderPolicyError('Customized payments require the dedicated verified payment workflow.');
  }
  if (order?.paypal_refund_id || order?.refunded_at) throw new OrderPolicyError('Refunded payment requires reconciliation.');
}

function verifiedPayableTotal(order) {
  if (String(order?.payment_method || '').trim().toLowerCase() === 'paypal' && requiresBulkPaymentIsolation(order)) {
    throw new OrderPolicyError('This order requires the verified deposit payment workflow.');
  }
  if (order?.paypal_refund_id || order?.refunded_at) throw new OrderPolicyError('Refunded payment requires reconciliation.');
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


function requiresStudioPaymentProof(order) {

    if (
        String(order?.payment_method || "")
            .trim()
            .toLowerCase() !== "paypal"
    ) {
        return false;
    }

    let items = order.inventory_items;

    if (typeof items === "string") {

        try {
            items = JSON.parse(items);
        } catch {
            return true;
        }
    }

    return Array.isArray(items) &&
        items.some(item =>
            item &&
            (
                item.source === "studio-v2" ||
                Boolean(item.approved_design_id) ||
                Boolean(item.custom_design_request_id)
            )
        );
}

function verifiedStudioFullPayment(order) {

    try {
        if (order.paypal_pricing_policy != null || order.paypal_discount_minor != null || order.paypal_payable_minor != null) return false;

        const reference =
            /^[A-Za-z0-9_-]{1,64}$/;

        if (
            String(order.payment_status || "")
                .trim()
                .toLowerCase() !== "paid" ||
            order.paypal_environment !== "live" ||
            !reference.test(order.paypal_order_id || "") ||
            !reference.test(order.paypal_capture_id || "") ||
            !order.paypal_verified_at ||
            !Number.isFinite(
                Date.parse(order.paypal_verified_at)
            ) ||
            !order.stock_reserved_at ||
            order.paypal_refund_id
        ) {
            return false;
        }

        const amount = cents(
            verifiedPayableTotal(order)
        );

        if (
            Number(order.paypal_amount_minor) !== amount
        ) {
            return false;
        }

        let items = order.inventory_items;

        if (typeof items === "string") {
            items = JSON.parse(items);
        }

        if (!Array.isArray(items) || !items.length) {
            return false;
        }

        let quantity = 0;

        for (const item of items) {

            if (
                item.source !== "studio-v2" ||
                item.is_customized !== true ||
                !Number.isSafeInteger(Number(item.quantity)) ||
                Number(item.quantity) < 1
            ) {
                return false;
            }

            quantity += Number(item.quantity);
        }

        // Full-payment workflow currently supports
        // only 1-9 customized pieces.

        if (quantity < 1 || quantity >= 10) {
            return false;
        }

        return true;

    } catch {
        return false;
    }
}

// New policy only. Historical orders do not inherit a one-peso discount.
function hasRegularPayPalPricing(order) {
  return order?.paypal_pricing_policy != null;
}

// Compatibility summary for both immutable promotional policies.
// Never use this to authorize a regular-product payment endpoint.
function studioPromoScope(order) {
  if (!order || order.paypal_pricing_policy !== 'studio-v2-paypal-one-peso-v1' ||
      order.payment_method !== 'PayPal' || requiresBulkPaymentIsolation(order) ||
      order.paypal_refund_id || order.refunded_at || !order.stock_reserved_at || !order.checkout_request_id) return false;
  const items = storedItems(order);
  if (!items?.length) return false;
  const version = Number(items[0].approved_design_version);
  if (!Number.isSafeInteger(version) || version < 1) return false;
  let quantity = 0;
  for (const item of items) {
    const qty = Number(item.quantity);
    if (item.source !== 'studio-v2' || item.is_customized !== true ||
        item.approved_design_id !== order.checkout_request_id || item.custom_design_request_id !== order.checkout_request_id ||
        Number(item.approved_design_version) !== version || !Number.isSafeInteger(qty) || qty < 1) return false;
    quantity += qty;
    if (quantity > 9) return false;
  }
  return quantity > 0;
}
function regularPayPalSummary(order) {
  if (!hasRegularPayPalPricing(order)) return null;
  const invalid = { policy: order.paypal_pricing_policy, valid: false,
    verified: false, original_amount: null, discount_amount: null,
    payable_amount: null, paid_amount: null, outstanding_balance: null };
  try {
    if (order.payment_method !== 'PayPal') return invalid;
    if (order.paypal_pricing_policy === 'studio-v2-paypal-one-peso-v1') {
      if (!studioPromoScope(order)) return invalid;
    } else if (order.paypal_pricing_policy === 'regular-paypal-one-peso-v1') {
      assertRegularPayPalOrder(order);
    } else return invalid;
    const original = cents(verifiedPayableTotal(order), 'Original total', false);
    const subtotal = cents(order.subtotal, 'Subtotal', false);
    const items = storedItems(order);
    if (!items?.length) return invalid;
    let sum = 0;
    for (const item of items) {
      const qty = Number(item.quantity);
      if (!['string', 'number'].includes(typeof item.quantity) ||
          !Number.isSafeInteger(qty) || qty < 1) return invalid;
      sum += cents(item.price, 'Item price', false) * qty;
      if (!Number.isSafeInteger(sum)) return invalid;
    }
    if (sum !== subtotal || original < 100 ||
        order.paypal_discount_minor == null || order.paypal_payable_minor == null ||
        !Number.isSafeInteger(Number(order.paypal_discount_minor)) ||
        Number(order.paypal_discount_minor) !== original - 100 ||
        Number(order.paypal_payable_minor) !== 100) return invalid;
    const status = String(order.status || '').trim().toLowerCase();
    const payment = String(order.payment_status || '').trim().toLowerCase();
    const closed = ['cancelled','canceled'].includes(status) || ['cancelled','canceled','refunded'].includes(payment);
    const reference = /^[A-Za-z0-9_-]{1,64}$/;
    const verified = (order.paypal_pricing_policy !== 'studio-v2-paypal-one-peso-v1' || Number.isFinite(Date.parse(order.paypal_started_at))) && !closed && payment === 'paid' &&
      order.paypal_environment === 'live' &&
      reference.test(order.paypal_order_id || '') && reference.test(order.paypal_capture_id || '') &&
      Number(order.paypal_amount_minor) === 100 &&
      Number.isFinite(Date.parse(order.paypal_verified_at)) &&
      Number.isFinite(Date.parse(order.paypal_capture_started_at)) &&
      Number.isFinite(Date.parse(order.stock_reserved_at)) && Boolean(order.checkout_request_id);
    const awaiting = !closed && ['pending','unpaid'].includes(payment) && !order.paypal_capture_id;
    return {policy: order.paypal_pricing_policy, valid: true, verified,
      original_amount: original / 100, discount_amount: (original - 100) / 100,
      payable_amount: 1, paid_amount: verified ? 1 : (awaiting && !order.paypal_capture_started_at ? 0 : null),
      outstanding_balance: verified || closed ? 0 : (awaiting && !order.paypal_capture_started_at ? 1 : null)};
  } catch { return invalid; }
}

function staffPaymentEligible(order) {
    if (hasRegularPayPalPricing(order)) return releaseBalanceSatisfied(order);

    const method = String(
        order?.payment_method || ""
    ).trim().toLowerCase();

    const status = String(
        order?.payment_status || ""
    ).trim().toLowerCase();

    // Dedicated bulk ledger workflow has not been activated.
    if (method === "paypal" && (requiresBulkPaymentIsolation(order) || order.paypal_refund_id || order.refunded_at)) return false;

    // Preserve existing COD behavior.

    if (method === "cod") return true;

    if (method !== "paypal" || status !== "paid") {
        return false;
    }

    // Preserve existing regular PayPal behavior.

    if (!requiresStudioPaymentProof(order)) {
        return true;
    }

    return releaseBalanceSatisfied(order);
}

function releaseBalanceSatisfied(order) {
  if (hasRegularPayPalPricing(order)) {
    try {
      const summary = regularPayPalSummary(order);
      return summary?.verified === true &&
        (order.outstanding_balance == null || cents(order.outstanding_balance) === 0) &&
        (order.amount_paid == null || cents(order.amount_paid) === 100);
    } catch { return false; }
  }
  if (String(order?.payment_method || '').trim().toLowerCase() === 'paypal' && (requiresBulkPaymentIsolation(order) || order.paypal_refund_id || order.refunded_at)) return false;
  if (String(order.payment_status || '').trim().toLowerCase() !== 'paid') return false;
  try {
    if (order.outstanding_balance != null && cents(order.outstanding_balance) !== 0) return false;
    if (order.amount_paid != null && cents(order.amount_paid) !== cents(order.total_amount)) return false;

    if (
      requiresStudioPaymentProof(order) &&
      !verifiedStudioFullPayment(order)
    ) return false;
    return true;
  } catch { return false; }
}

module.exports = {hasRegularPayPalPricing, regularPayPalSummary, requiresBulkPaymentIsolation, assertRegularPayPalOrder, OrderPolicyError, CUSTOM_FIELDS, BULK_POLICY, isCustomized, cents, verifiedPayableTotal, paymentPlan, releaseBalanceSatisfied, staffPaymentEligible, requiresStudioPaymentProof, verifiedStudioFullPayment};
