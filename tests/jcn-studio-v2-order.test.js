const test = require('node:test');
const assert = require('node:assert/strict');
const { makeQuote, QuoteError } = require('../backend/services/jcn-studio-v2-pricing');
const register = require('../backend/routes/jcn-studio-v2-order');
const ID = '05b19409-2c8c-421a-8446-6019ff531023';
const formats = [
  'pocket_3x3', 'pocket_3_5x3_5', 'across_chest_4x12',
  'smaller_than_a4_8_2x6', 'a4_8_2x11_6', 'side_print_4x15',
  'a3_11_6x16_5', 'a2_16x20'
];
// Illustrative test rates ONLY. Never copy these into live environment variables.
const env = {
  JCN_STUDIO_V2_PRODUCT_IDS: ID,
  JCN_STUDIO_V2_PRINT_RATES_JSON: JSON.stringify(
    Object.fromEntries(formats.map((f, i) => [f, (i + 1) * 10]))
  )
};
const product = {
  id: ID, title: 'Classic Tee', category: 'T-Shirt', price: 200,
  sale_percent: 0, sale_end: null,
  colors: ['Navy Blue', 'Black'],
  sizes: [{ size: 'M', qty: 8 }, { size: 'L', qty: 4 }]
};
const db = (p = product) => ({ from(table) {
  assert.equal(table, 'products');
  return { select() { return this; }, eq(field, id) {
    assert.equal(field, 'id'); assert.equal(id, ID); return this;
  }, async maybeSingle() { return { data: p, error: null }; } };
} });
const input = () => ({ product_id: ID,
  variants: [{ size: 'M', color: 'Navy Blue', quantity: 2 },
    { size: 'L', color: 'black', quantity: 1 }],
  prints: [{ zone: 'front', format: 'pocket_3x3' }] });
const quote = (changes = {}, options = {}) => makeQuote({
  supabase: db(), env, input: { ...input(), ...changes },
  now: new Date('2026-12-08T00:00:00Z'), ...options
});

test('server-priced multi-variant quotation remains non-purchasable', async () => {
  const q = await quote();
  assert.equal(q.total_quantity, 3);
  assert.equal(q.unit_price, 210);
  assert.equal(q.subtotal, 630);
  assert.equal(q.variants[1].color, 'Black');
  assert.equal(q.checkout_ready, false);
  assert.equal(q.approval_verified, false);
});
test('never trusts client-supplied prices or approval flags', async () => {
  const q = await quote({ unit_price: 1, subtotal: 1, approved: true, checkout_ready: true });
  assert.equal(q.subtotal, 630);
  assert.equal(q.checkout_ready, false);
});
test('re-checks aggregated stock by size', async () => {
  await assert.rejects(quote({ variants: [
    { size: 'M', color: 'Navy Blue', quantity: 5 },
    { size: 'M', color: 'Black', quantity: 4 }
  ] }), e => e instanceof QuoteError && e.status === 409);
});
test('rejects duplicate variants', async () => {
  await assert.rejects(quote({ variants: [
    { size: 'M', color: 'Black', quantity: 1 },
    { size: 'M', color: 'black', quantity: 2 }
  ] }), /duplicate/i);
});
test('rejects unknown DTF format and duplicate zone', async () => {
  await assert.rejects(quote({ prints: [{ zone: 'front', format: 'free' }] }), /Unsupported/i);
  await assert.rejects(quote({ prints: [
    { zone: 'front', format: 'pocket_3x3' },
    { zone: 'front', format: 'a3_11_6x16_5' }
  ] }), /one print/i);
});
test('fails closed when approved rate configuration is absent', async () => {
  await assert.rejects(quote({}, { env: { JCN_STUDIO_V2_PRODUCT_IDS: ID } }),
    e => e.status === 503);
});
test('rejects products outside allowlist', async () => {
  await assert.rejects(quote({}, { env: {
    ...env, JCN_STUDIO_V2_PRODUCT_IDS: 'b084ab59-9caf-49d5-ae3d-26f391464337'
  } }), e => e.status === 403);
});
test('never accepts non-T-shirt product', async () => {
  await assert.rejects(quote({}, { supabase: db({ ...product, category: 'Hoodie' }) }),
    e => e.status === 409);
});
test('quote endpoint rejects unauthenticated requests before pricing', async () => {
  let route;
  const app = { post(path, middleware, handler) {
    assert.equal(path, '/api/customer/studio-v2/quote');
    assert.equal(typeof middleware, 'function');
    route = handler;
  } };
  register({ app, supabase: db(), verifyCustomerToken(req,res,next) { next(); }, env });
  let status = 200;
  const res = { set() { return this; }, status(code) { status = code; return this; },
    json(body) { return body; } };
  const result = await route({ body: input(), customer: null }, res);
  assert.equal(status, 401);
  assert.equal(result.success, false);
});
