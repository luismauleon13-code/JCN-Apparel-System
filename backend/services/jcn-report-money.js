// Reporting only: amounts in integer centavos, no payment or inventory mutations.
const { cents, regularPayPalSummary, verifiedStudioFullPayment,
  requiresStudioPaymentProof, requiresBulkPaymentIsolation } = require('./unified-order-policy');
const norm = v => String(v ?? '').trim().toLowerCase();
function reportMoney(order, bulk = null) {
  const result = { gross_minor: null, discount_minor: null, collected_minor: null,
    collection_status: 'Needs review', source: 'unverified' };
  try {
    result.gross_minor = cents(order.total_amount, 'Original order value');
    const status = norm(order.status), payment = norm(order.payment_status), method = norm(order.payment_method);
    if (order.is_capstone_test === true || payment === 'paid (test)') {
      return {...result, collection_status: 'Test excluded', source: 'test'};
    }
    if (bulk) {
      if (!bulk.valid || bulk.order_id !== order.id || cents(bulk.original_amount) !== result.gross_minor) return result;
      return {...result, discount_minor: cents(bulk.configured_discount_amount),
        captured_minor: cents(bulk.actual_captured_amount), refunded_minor: cents(bulk.actual_refunded_amount),
        collected_minor: cents(bulk.actual_net_amount),
        collection_status: bulk.refund_hold ? 'Verified bulk collections - refund review' : bulk.actual_refunded_amount > 0 ? 'Verified bulk refund' : 'Verified bulk PayPal ledger',
        source: 'bulk-paypal'};
    }
    if (order.paypal_refund_id || order.refunded_at || ['refunded','partially refunded'].includes(payment)) {
      return {...result, collection_status: 'Refund review', source: 'refund'};
    }
    if (['cancelled','canceled'].includes(status)) {
      return {...result, collection_status: 'Cancelled - excluded', source: 'cancelled'};
    }
    if (order.paypal_pricing_policy != null || order.paypal_discount_minor != null || order.paypal_payable_minor != null) {
      const s = regularPayPalSummary(order);
      if (!s?.valid) return result;
      result.discount_minor = cents(s.discount_amount);
      if (s.verified && order.paypal_started_at && Number.isFinite(Date.parse(order.paypal_started_at))) {
        return {...result, collected_minor: cents(s.paid_amount), collection_status: 'Verified PayPal', source: s.policy === 'studio-v2-paypal-one-peso-v1' ? 'studio-paypal' : 'regular-paypal'};
      }
      if (s.paid_amount === 0) return {...result, collected_minor: 0, collection_status: 'Not collected', source: 'unpaid'};
      return result;
    }
    if (requiresBulkPaymentIsolation(order)) return result;
    if (method === 'paypal') {
      if (payment === 'paid' && requiresStudioPaymentProof(order) && verifiedStudioFullPayment(order)) {
        return {...result, discount_minor: 0, collected_minor: result.gross_minor, collection_status: 'Verified Studio PayPal', source: 'studio-paypal'};
      }
      // Historical PayPal gross is not proof of actual provider collections.
      if (['unpaid','pending','failed'].includes(payment) && !order.paypal_order_id && !order.paypal_capture_id && !order.paypal_started_at) {
        return {...result, collected_minor: 0, collection_status: 'Not collected', source: 'unpaid'};
      }
      return result;
    }
    if (method === 'cod') {
      if (payment === 'paid' && order.cashier_verified_at && Number.isFinite(Date.parse(order.cashier_verified_at))) {
        return {...result, collected_minor: result.gross_minor, discount_minor: 0, collection_status: 'Recorded COD paid', source: 'cod-recorded'};
      }
      if (['pending','unpaid'].includes(payment)) return {...result, collected_minor: 0, collection_status: 'Not collected', source: 'unpaid'};
    }
    return result;
  } catch { return result; }
}
function summarizeReport(orders) {
  const totals = {gross_minor:0, discount_minor:0, collected_minor:0, review_count:0, recorded_cod_minor:0, verified_paypal_minor:0};
  for (const order of orders) {
    const m = order.report_money || reportMoney(order);
    if (['cancelled','test'].includes(m.source)) continue;
    if (m.gross_minor != null) totals.gross_minor += m.gross_minor;
    if (m.discount_minor != null) totals.discount_minor += m.discount_minor;
    if (m.collected_minor == null) totals.review_count++;
    else {
      totals.collected_minor += m.collected_minor;
      if (m.source === 'cod-recorded') totals.recorded_cod_minor += m.collected_minor;
      if (['regular-paypal','studio-paypal','bulk-paypal'].includes(m.source)) totals.verified_paypal_minor += m.collected_minor;
    }
  }
  if (!Object.values(totals).every(Number.isSafeInteger)) throw new Error('Report amount exceeds supported limit.');
  return totals;
}
// Stable ID pagination avoids silent PostgREST max-rows truncation. No snapshot guarantee.
async function readReportOrders(supabase, configure = q => q, actorId = null) {
  const rows = [], seen = new Set();
  const limit = 200;
  let expected = null;
  for (let offset = 0; ; offset += limit) {
    const {data, error, count} = await configure(supabase.from('orders').select('*', {count:'exact'}))
      .order('id', {ascending:true}).range(offset, offset+limit-1);
    if (error) throw error;
    if (!Array.isArray(data) || !Number.isInteger(count) || (expected !== null && expected !== count)) throw new Error('Report changed while loading. Refresh and retry.');
    expected = count;
    for (const row of data) {
      if (!row.id || seen.has(row.id)) throw new Error('Report changed while loading. Refresh and retry.');
      seen.add(row.id); rows.push(row);
    }
    if (rows.length === expected) {
      if (actorId) {
        const ledger = require('./jcn-bulk-cashier-ledger');
        for (let i = 0; i < rows.length; i += 100) {
          const batch = rows.slice(i,i+100), bulk = await ledger.forOrders(supabase,actorId,batch);
          for (const row of batch) row.report_money = reportMoney(row,ledger.project(row,bulk));
        }
      }
      return rows;
    }
    if (rows.length > expected || data.length !== limit) throw new Error('Incomplete report data. Refresh and retry.');
  }
}
module.exports = {reportMoney, summarizeReport, readReportOrders};
