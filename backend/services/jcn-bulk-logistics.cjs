'use strict';

const {mainPreviewEnvironment} = require('./jcn-bulk-wiring-preview');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NUMBER = /^[A-Za-z0-9-]{4,100}$/;
const TAGS = new Set(['Pending','InfoReceived','InTransit','OutForDelivery','AttemptFail','AvailableForPickup','Exception','Delivered','Expired']);
const fail = () => Error('Bulk shipment requires reconciliation. Refresh the order; do not register another tracking number.');

function enabled(env = process.env) {
  return mainPreviewEnvironment(env, {supabaseUrl: env.SUPABASE_URL}) &&
    env.NODE_TLS_REJECT_UNAUTHORIZED !== '0' &&
    ['JCN_BULK_LIVE_ENABLED','JCN_BULK_ONE_PESO_OWNER_APPROVED','JCN_BULK_COMMERCIAL_PROMOTION_ENABLED',
      'JCN_BULK_COMMERCIAL_FULL_PAYMENT_ENABLED','JCN_BULK_LOGISTICS_ENABLED'].every(k => env[k] === 'true') &&
    !env.JCN_BULK_AUTHORIZED_TEST_ORDER_ID;
}

function localRequest(req,env=process.env) {return require('./jcn-production-origin.cjs').request(req,env);}

function createBulkLogistics({env = process.env, invoke, request, find, normalize, now = () => new Date().toISOString()}) {
  const check = actor => {
    if (!enabled(env) || !UUID.test(actor?.id || '') || actor.status !== 'active' ||
        !['customer','admin','inventory_staff'].includes(actor.role)) throw fail();
  };
  async function call(order, actor, action, number, snapshot = null) {
    check(actor);
    const result = await invoke('bulk_logistics', {p_order_id: order.id, p_actor_id: actor.id,
      p_actor_kind: actor.role === 'customer' ? 'customer' : 'staff', p_action: action,
      p_tracking_number: number, p_snapshot: snapshot});
    if (result?.order_id !== order.id || result.tracking_number !== number) throw fail();
    return result;
  }
  function evidence(raw, order, number, observedAt) {
    const data = raw?.tracking || raw;
    if (!data || data.order_id !== order.id || data.slug !== 'jtexpress-ph' ||
        data.tracking_number !== number || !/^[A-Za-z0-9_-]{1,128}$/.test(data.id || '') || !TAGS.has(data.tag)) throw fail();
    const tracking = normalize(data, number);
    return {tracking, snapshot: {id: data.id, status: data.tag, observed_at: observedAt,
      location: tracking.latest_location?.slice(0,500) || null,
      message: tracking.latest_message?.slice(0,2000) || null,
      checkpoint_at: tracking.latest_date && Number.isFinite(Date.parse(tracking.latest_date)) ? new Date(tracking.latest_date).toISOString() : null}};
  }
  async function register(order, actor, number) {
    check(actor);
    if (actor.role === 'customer' || !UUID.test(order?.id || '') || !NUMBER.test(number || '')) throw fail();
    // Durable claim is committed before the provider request. Only its first owner may POST.
    const claim = await call(order, actor, 'claim', number);
    const observedAt = now();
    let raw = claim.aftership_tracking_id
      ? await request('GET', '/trackings/' + encodeURIComponent(claim.aftership_tracking_id))
      : await find(number);
    if (!raw && claim.create_allowed === true) {
      check(actor);
      try {
        raw = await request('POST', '/trackings', {tracking_number: number, slug: 'jtexpress-ph',
          title: String(order.order_number || order.id), order_id: order.id});
      } catch {
        // Includes duplicate registration and ambiguous network outcomes. Never repeat POST.
        raw = await find(number);
      }
    }
    if (!raw) throw fail();
    const verified = evidence(raw, order, number, observedAt);
    const saved = await call(order, actor, 'bind', number, verified.snapshot);
    return {order: saved.order, tracking: {...verified.tracking, order_status: saved.order.status}};
  }
  async function refresh(order, actor, complete = false) {
    check(actor);
    if (!UUID.test(order?.id || '') || !NUMBER.test(order.tracking_number || '') || !order.aftership_tracking_id) throw fail();
    // Validate actor/ownership and stored binding before any provider lookup.
    await call(order, actor, 'read', order.tracking_number);
    const observedAt = now();
    const raw = await request('GET', '/trackings/' + encodeURIComponent(order.aftership_tracking_id));
    const verified = evidence(raw, order, order.tracking_number, observedAt);
    if (verified.snapshot.id !== order.aftership_tracking_id) throw fail();
    const saved = await call(order, actor, complete ? 'complete' : 'sync', order.tracking_number, verified.snapshot);
    return {order: saved.order, tracking: {...verified.tracking, order_status: saved.order.status}};
  }
  return Object.freeze({register, refresh});
}

module.exports = {createBulkLogistics, enabled, localRequest};
