'use strict';

const inventory = require('./jcn-variant-inventory');
const origin = require('./jcn-production-origin.cjs');
const garment = require('./jcn-garment-specifications');
const allocation = require('../../shared/js/jcn-variant-allocation');

function enabled(env = process.env) {
  return env.JCN_VARIANT_MATRIX_ENABLED === 'true' && inventory.exactInventoryEnabled(env) &&
    (inventory.stagingEnabled(env) || (inventory.mainLocalExactEnabled(env)
      ? env.JCN_MAIN_VARIANT_DRAFT_ENABLED === 'true'
      : inventory.productionCatalogToolsEnabled(env)));
}

function permitted(req, env = process.env) {
  if (!enabled(env)) return false;
  if (origin.production(env)) return origin.hostedRequest(req, env);
  const host = req.headers.host;
  return ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress) &&
    /^(localhost|127\.0\.0\.1|\[::1\]):(5000|5500)$/.test(host) &&
    (!req.headers.origin || /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):(5000|5500)$/.test(req.headers.origin));
}

function fail(code = '22023') {
  throw Object.assign(new Error('Invalid stock matrix.'), { code });
}

function parse(raw) {
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { fail(); }
}

// Key cells by both dimensions. Missing counts must never become zero.
function prepare(raw, product, creating, measurements) {
  const matrix = parse(raw);
  const rows = matrix?.rows;
  if (!Array.isArray(rows) || !rows.length || rows.length > 500) fail();
  if (!creating && (!Number.isSafeInteger(matrix.revision) || matrix.revision < 0 ||
      !['legacy','variant'].includes(matrix.mode) || !Array.isArray(matrix.snapshot?.sizes))) fail();
  const keys = new Set();
  const totals = new Map();
  let quantity = 0;
  for (const row of rows) {
    if (typeof row?.size !== 'string' || !/^[A-Z0-9_-]{1,16}$/.test(row.size) ||
        typeof row.color !== 'string' || !row.color || row.color.length > 100 || row.color.trim() !== row.color ||
        !Number.isSafeInteger(row.quantity) || row.quantity < 0) fail();
    const key = JSON.stringify([row.size, row.color.toLowerCase()]);
    if (keys.has(key)) fail();
    keys.add(key);
    totals.set(row.size, (totals.get(row.size) || 0) + row.quantity);
    quantity += row.quantity;
  }
  if (quantity > 2147483647 || !Array.isArray(product.colors) || !product.colors.length ||
      rows.length !== totals.size * product.colors.length || new Set(product.colors).size !== product.colors.length ||
      rows.some(r => !product.colors.includes(r.color))) fail();
  if (creating) {
    if (product.sizes.length !== totals.size || new Set(product.sizes.map(s=>s.size)).size !== totals.size ||
        product.sizes.some(s => !totals.has(s.size) || s.qty !== totals.get(s.size))) fail();
  } else {
    const prior = matrix.snapshot.sizes;
    if (prior.some(s => !totals.has(s.size)) || !Array.isArray(matrix.snapshot.colors) ||
        matrix.snapshot.colors.some(c => !product.colors.includes(c))) fail();
    product.sizes = Array.from(totals, ([size, qty]) => ({
      ...prior.find(row => row.size === size), size, qty
    }));
    if (measurements !== undefined) product.sizes = garment.mergeMeasurements(product.sizes, measurements);
  }
  product.quantity = quantity;
  try { allocation.prepare(product); } catch { fail(); }
  const reason = creating
    ? 'Initial stock allocation'
    : matrix.recount === true
      ? 'Physical stock reconciliation'
      : 'Product stock update';
  return { product, rows, reason, ...(!creating && {
    snapshot:matrix.snapshot, revision:matrix.revision, mode:matrix.mode,
    ...(matrix.recount === true && {recount:true,previousRows:matrix.previousRows})
  }) };
}

async function call(db, req, action, payload = {}) {
  if (!permitted(req)) fail('disabled');
  const {data,error} = await db.rpc('jcn_variant_matrix_v2', {
    p_action:action, p_actor_id:req.staff.id, p_product_id:req.params.id || null, p_payload:payload
  });
  if (error) throw error;
  if (!data || (action === 'ready' ? !data.ready : !['legacy','variant'].includes(data.mode))) fail('disabled');
  return data;
}

function error(res, err) {
  if (!process.env.VERCEL) {
    console.error('[JCN MATRIX ERROR]', {
      code: err?.code,
      message: err?.message,
      details: err?.details,
      hint: err?.hint,
      stack: err?.stack
    });
  }
  if (garment.catalogError(res, err)) return;
  const [status,message] = ({
    '40001':[409,'Stock changed. Reopen the product and verify the quantities.'],
    '42501':[403,'Inventory permission required.'],
    'P0002':[404,'Product not found.'],
    '23514':[409,'The product needs stock reconciliation.'],
    '55000':[409,'The inventory activation checks did not pass.'],
    '22023':[400,'Check each size, color and stock quantity.'],
    '22003':[400,'Stock exceeds the supported range.']
  })[err?.code] || [503,'Exact stock is unavailable. Refresh inventory before making another change.'];
  return res.status(status).json({success:false,message});
}

function register({app,supabase,verifyStaffToken,allowRoles}) {
  app.get(['/api/inventory/variant-matrix','/api/inventory/variant-matrix/:id'],
    verifyStaffToken, allowRoles('inventory_staff','admin'), async (req,res) => {
      res.set('Cache-Control','no-store');
      try {
        if (!enabled()) return res.json({success:true,ready:false});
        const result = await call(supabase, req, req.params.id ? 'read' : 'ready');
        return res.json({success:true,ready:true,...result});
      } catch (err) { return error(res,err); }
    });
}
module.exports = { enabled, permitted, prepare, call, error, register };
