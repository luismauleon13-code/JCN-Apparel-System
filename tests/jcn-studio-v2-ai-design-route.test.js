'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const { PNG } = require('pngjs');
const register = require('../backend/routes/jcn-studio-v2-ai-design');
const { encodeResults } = require('../backend/services/jcn-studio-v2-ai-design');
const { createImageProvider } = require('../backend/services/jcn-studio-v2-ai-openai');
const { createQuota } = require('../backend/services/jcn-studio-v2-ai-quota');

const png = PNG.sync.write({ width: 1, height: 1, data: Buffer.from([40, 80, 100, 255]) });
const customerId = '10000000-0000-4000-8000-000000000001';
const selection = {
  productId: 'a1c40a12-0387-427e-850d-fa9d4c968a72', modelId: 'jcn-fleece-hoodie-v1',
  size: 'M', variants: [{ size: 'M', color: 'Black', quantity: 1 }]
};
const readCatalog = async () => ({ products: [{
  id: selection.productId, studio_model_id: selection.modelId, category: 'Hoodie',
  sizes: [{ size: 'M', qty: 3 }], colors: ['Black']
}] });
const paid = { JCN_STUDIO_AI_DESIGN_ENABLED: 'true', JCN_STUDIO_AI_PAID_ENABLED: 'true' };
const body = {
  prompt: '  Guhit ng araw at alon para sa surf club  ',
  style: 'illustration',
  placement: 'back',
  garment: { category: 'Hoodie', color: 'Black' },
  palette: ['#FCF1D6', '#F3CC65', '#BFE4DA']
};

async function setup(t, options = {}) {
  const app = express();
  app.use(express.json());
  function verifyCustomerToken(req, res, next) {
    req.customer = { id: customerId };
    return req.headers.authorization === 'Bearer test-customer' ? next() : res.sendStatus(401);
  }
  const quota = { reserve: async () => 'reserved', finish: async () => {} };
  register({ app, verifyCustomerToken, env: {}, readCatalog, quota, ...options });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/customer/studio-v2/ai-design`;
  return {
    status: token => fetch(base + '/status', { headers: token ? { Authorization: 'Bearer ' + token } : {} }),
    generate: (payload, token = 'test-customer', requestId = crypto.randomUUID(), confirmed = true) => fetch(base + '/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'Idempotency-Key': requestId, 'X-JCN-Confirm': confirmed ? 'one-credit' : '' },
      body: JSON.stringify({ selection, ...payload })
    })
  };
}

test('AI design is disabled by default even when a provider is supplied', async t => {
  let calls = 0;
  const api = await setup(t, { provider: { generate() { calls++; return [png]; } } });
  assert.equal((await api.status()).status, 401);
  const status = await api.status('test-customer');
  assert.equal(status.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await status.json(), { enabled: false, available: false, paid: false });
  assert.equal((await api.generate(body)).status, 404);
  assert.equal(calls, 0);
});

test('Enabled AI routes require a customer session and report a missing provider', async t => {
  const api = await setup(t, { env: { JCN_STUDIO_AI_DESIGN_ENABLED: 'true' } });
  assert.equal((await api.status()).status, 401);
  assert.equal((await api.generate(body, 'staff-token')).status, 401);
  const status = await api.status('test-customer');
  assert.deepEqual(await status.json(), { enabled: true, available: false, paid: false });
  const generation = await api.generate(body);
  assert.equal(generation.status, 503);
  assert.deepEqual(await generation.json(), { code: 'provider_unavailable' });
});

test('Provider receives validated Filipino or English design inputs and returns original PNG bytes', async t => {
  const requests = [];
  const api = await setup(t, {
    env: paid,
    provider: { generate(request, { signal }) {
      assert.ok(signal instanceof AbortSignal);
      requests.push(request);
      return [png, png];
    } }
  });
  for (const invalid of [
    { prompt: '  ' }, { prompt: 'x'.repeat(601) }, { prompt: 'invalid\u0000prompt' },
    { style: 'custom' }, { placement: 'sleeve' }, { palette: ['bad'] }, { garment: null }
  ]) {
    assert.equal((await api.generate({ ...body, ...invalid })).status, 400);
  }
  assert.equal(requests.length, 0);
  for (const prompt of [body.prompt, 'A cream-colored sun and wave']) {
    const response = await api.generate({ ...body, prompt, secret: 'ignore', garment: { ...body.garment, customerId: 'ignore' } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const { results } = await response.json();
    assert.equal(results.length, 2);
    assert.equal(results[0].mimeType, 'image/png');
    assert.deepEqual(Buffer.from(results[0].base64, 'base64'), png);
  }
  assert.deepEqual(requests, [body.prompt.trim(), 'A cream-colored sun and wave'].map(prompt => ({
    ...body, prompt, palette: body.palette.map(color => color.toLowerCase())
  })));
});

test('Provider output rejects invalid or oversized PNGs and preserves valid empty results', async t => {
  const corrupt = Buffer.from(png);
  corrupt[corrupt.length - 1] ^= 1;
  const tooWide = Buffer.from(png);
  tooWide.writeUInt32BE(5000, 16);
  tooWide.writeUInt32BE(4000, 20);
  for (const invalid of [
    [corrupt], [tooWide], [Buffer.alloc(3_000_001)], [png, png, png, png], Array(1), [{ url: 'https://example.test' }]
  ]) {
    assert.throws(() => encodeResults(invalid), /Invalid AI artwork response/);
  }
  const api = await setup(t, {
    env: paid,
    provider: { generate({ prompt }) {
      if (prompt === 'empty') return [];
      if (prompt === 'exception') throw Error('private provider diagnostic');
      return [corrupt];
    } }
  });
  assert.deepEqual(await (await api.generate({ ...body, prompt: 'empty' })).json(), { results: [] });
  for (const prompt of ['malformed', 'exception']) {
    const response = await api.generate({ ...body, prompt });
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { code: 'generation_failed' });
  }
});

test('A timed-out provider receives an abort signal and cannot report success', async t => {
  let signal;
  const settlements = [];
  const api = await setup(t, {
    env: paid,
    quota: { reserve: async () => 'reserved', finish: async (_id, _key, outcome) => { settlements.push(outcome); } },
    timeoutMs: 15,
    provider: { generate(_request, options) {
      signal = options.signal;
      return new Promise(() => {});
    } }
  });
  const response = await api.generate(body);
  assert.equal(response.status, 504);
  assert.deepEqual(await response.json(), { code: 'timeout' });
  assert.equal(signal.aborted, true);
  assert.deepEqual(settlements, ['uncertain'], 'timeout retains the conservative credit and spending holds');
});

test('Paid generation requires separate activation, valid credentials, catalog and quota', async t => {
  assert.equal(createImageProvider({}), null);
  for (const key of ['MODEL', 'QUALITY', 'SIZE']) {
    assert.equal(createImageProvider({ JCN_STUDIO_AI_OPENAI_API_KEY: 'fixture', ['JCN_STUDIO_AI_' + key]: 'bad' }), null);
  }
  const provider = { generate: () => assert.fail('Unexpected provider request') };
  for (const overrides of [
    { env: { JCN_STUDIO_AI_DESIGN_ENABLED: 'true' } }, { env: { ...paid, VERCEL_ENV: 'preview' } },
    { quota: null }, { readCatalog: null }
  ]) {
    const api = await setup(t, { env: paid, provider, ...overrides });
    assert.deepEqual(await (await api.status('test-customer')).json(), { enabled: true, available: true, paid: false });
    const response = await api.generate(body);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { code: 'generation_disabled' });
  }
});

test('The OpenAI adapter sends one transparent PNG request and keeps garment data separate from the brief', async t => {
  const transparent = PNG.sync.write({ width: 2, height: 1, data: Buffer.from([0,0,0,0, 50,70,90,255]) });
  const calls = [];
  const transport = {
    async post(url, payload, options) {
      calls.push({ url, payload, options });
      return { data: { data: [{ b64_json: transparent.toString('base64') }] } };
    }
  };
  const env = { JCN_STUDIO_AI_OPENAI_API_KEY: 'fixture' };
  const api = await setup(t, { env: paid, provider: createImageProvider(env, transport) });
  const response = await api.generate({ ...body, prompt: 'Guhit ng alon with a red sun', model: 'override', n: 100 });
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(data.results[0].base64, 'base64'), transparent);
  assert.equal(calls.length, 1);
  const { url, payload, options } = calls[0];
  assert.equal(url, 'https://api.openai.com/v1/images/generations');
  assert.equal(payload.model, 'gpt-image-2.6-flare');
  assert.equal(payload.quality, 'low');
  assert.equal(payload.size, '1024x1024');
  assert.equal(payload.n, 1);
  assert.equal(payload.output_format, 'png');
  assert.equal(payload.background, 'transparent');
  assert.match(payload.prompt, /back of a Black Hoodie/);
  assert.match(payload.prompt, /Guhit ng alon with a red sun/);
  assert.match(payload.prompt, /illustration/);
  assert.ok(!payload.prompt.includes(customerId));
  assert.equal(options.headers.Authorization, 'Bearer fixture');
  assert.equal(options.maxRedirects, 0);
  const configured = createImageProvider({
    ...env, JCN_STUDIO_AI_MODEL: 'gpt-image-2.6-sunburst', JCN_STUDIO_AI_SIZE: '1024x1536', JCN_STUDIO_AI_QUALITY: 'medium'
  }, transport);
  await configured.generate(body, { signal: new AbortController().signal });
  assert.equal(calls[1].payload.quality, 'medium');
  assert.equal(calls[1].payload.size, '1024x1536');
  assert.equal(calls[1].payload.model, 'gpt-image-2.6-sunburst');
});

test('OpenAI failures are sanitized with no paid retries, including timeouts and malformed output', async t => {
  for (const [status, errorCode, code] of [
    [401, 'invalid_api_key', 'provider_auth'], [429, 'insufficient_quota', 'billing'],
    [429, 'rate_limit_exceeded', 'rate_limit'], [504, '', 'timeout'], [400, '', 'prompt_rejected'],
    [500, '', 'generation_failed'], [200, '', 'invalid_image']
  ]) {
    let calls = 0;
    const provider = createImageProvider({ JCN_STUDIO_AI_OPENAI_API_KEY: 'fixture' }, {
      async post() {
        calls++;
        if (status === 200) return { data: { data: [{ b64_json: 'invalid!!' }] } };
        throw Object.assign(Error('secret diagnostic'), { response: { status, data: { error: { code: errorCode } } } });
      }
    });
    const api = await setup(t, { env: paid, provider });
    const response = await api.generate(body);
    assert.ok(!response.ok);
    assert.deepEqual(await response.json(), { code });
    assert.equal(calls, 1);
  }
});

test('Reject invalid or stale garment choices before reserving a generation', async t => {
  let reservations = 0;
  const api = await setup(t, {
    env: paid, quota: { reserve() { reservations++; } },
    provider: { generate() { assert.fail('Unexpected provider request'); } }
  });
  for (const change of [
    { productId: crypto.randomUUID() }, { variants: [...selection.variants, null] }, { modelId: 'crewneck' }, { size: 'XL' }, { variants: [] },
    { variants: [{ ...selection.variants[0], quantity: 4 }] }, { variants: [...selection.variants, ...selection.variants] }
  ]) {
    const response = await api.generate({ ...body, selection: { ...selection, ...change } });
    assert.equal(response.status, 409);
  }
  assert.equal((await api.generate(body, 'test-customer', 'broken')).status, 400);
  assert.equal(reservations, 0);
});

test('Generation checks each size and color against exact inventory before spending a slot', async t => {
  const { products: [item] } = await readCatalog();
  const stock = [
    { size: 'M', color: 'Black', quantity: 1 },
    { size: 'M', color: 'White', quantity: 2 }
  ];
  const product = { ...item, colors: ['Black', 'White'], inventory_mode: 'variant', variant_stock: stock };
  let reserved = 0;
  const api = await setup(t, {
    env: paid,
    readCatalog: async () => ({ products: [product] }),
    quota: { reserve() { reserved++; return 'reserved'; }, async finish() {} },
    provider: { generate() { return [png]; } }
  });
  const send = variants => api.generate({ ...body, selection: { ...selection, variants } });
  assert.equal((await send([{ ...stock[0], quantity: 2 }])).status, 409);
  assert.equal((await send([stock[1]])).status, 409);
  assert.equal(reserved, 0);
  assert.equal((await send(stock)).status, 200);
  assert.equal(reserved, 1);
  product.variant_stock = [stock[0]];
  assert.equal((await send([stock[0]])).status, 409);
  assert.equal(reserved, 1);
});

test('Only a confirmed reservation starts generation, even across duplicate and concurrent requests', async t => {
  let decision = 'reserved';
  let calls = 0;
  const keys = new Set();
  const quota = {
    reserve(customer, key) {
      assert.equal(customer, customerId);
      if (keys.has(key)) return 'duplicate';
      keys.add(key);
      if (decision === 'error') throw Error('database unavailable');
      return decision;
    },
    async finish() {}
  };
  const api = await setup(t, { env: paid, quota, provider: { generate() { calls++; return [png]; } } });
  const key = crypto.randomUUID();
  const send = () => api.generate({ ...body, customerId: 'untrusted' }, 'test-customer', key);
  const attempts = await Promise.all([send(), send()]);
  assert.deepEqual(attempts.map(response => response.status).sort(), [200, 409]);
  for (const [result, status] of [['busy', 409], ['quota_exceeded', 429], [null, 503], ['error', 503]]) {
    decision = result;
    assert.equal((await api.generate(body)).status, status);
  }
  assert.equal(calls, 1);
});

test('The quota client uses bounded limits and rejects RPC errors', async () => {
  assert.equal(createQuota({}, { JCN_STUDIO_AI_GLOBAL_DAILY_LIMIT: '0' }), null);
  assert.equal(createQuota({}, { JCN_STUDIO_AI_CUSTOMER_DAILY_LIMIT: 'NaN' }), null);
  const calls = [];
  const client = { rpc(name, args) {
    calls.push({ name, args });
    return { abortSignal: async () => ({ data: 'reserved', error: Error('unavailable') }) };
  } };
  const key = crypto.randomUUID();
  assert.equal(await createQuota(client, {}).reserve(customerId, key), 'owner_restricted');
  await assert.rejects(createQuota(client, { JCN_STUDIO_AI_ACCESS_MODE: 'public' }).reserve(customerId, key), /Usage verification/);
  assert.deepEqual(calls, [{ name: 'jcn_ai_meter_v2', args: {
    p_action: 'reserve', p_owner: null, p_trial_cap: 0, p_options: {},
    p_customer: customerId, p_request: key, p_customer_limit: 3, p_global_limit: 25
  } }]);
});

test('Unconfirmed requests cannot spend a credit and each accepted image is settled once', async t => {
  const events = [];
  const api = await setup(t, {
    env: paid,
    quota: {
      reserve() { events.push('reserve'); return 'reserved'; },
      finish(_id, _key, state, micros) {
        events.push([state, micros]);
        return { remaining: 2, limit: 3 };
      }
    },
    provider: { generate() { events.push('provider'); return Object.assign([png], { estimatedMicros: 10250 }); } }
  });
  const missing = await api.generate(body, 'test-customer', crypto.randomUUID(), false);
  assert.equal(missing.status, 400);
  assert.deepEqual(events, []);
  const response = await api.generate(body);
  assert.equal((await response.json()).credits.remaining, 2);
  assert.deepEqual(events, ['reserve','provider',['delivered',10250]]);
});

test('Explicit rejections release credit and ambiguous outcomes stay protected', async t => {
  const { ImageGenerationError } = require('../backend/services/jcn-studio-v2-ai-design');
  const outcomes = [];
  for (const code of ['prompt_rejected','billing','provider_auth','rate_limit','timeout','invalid_image','generation_failed']) {
    const api = await setup(t, {
      env: paid,
      quota: { reserve: () => 'reserved', finish: (_id, _key, outcome) => { outcomes.push(outcome); } },
      provider: { generate() { throw new ImageGenerationError(code); } }
    });
    assert(!(await api.generate(body)).ok);
  }
  assert.deepEqual(outcomes,['rejected','rejected','rejected','rejected','uncertain','invalid','uncertain']);
});

test('Shared server key fallback stays server-only and Flare usage converts to micro-USD', async () => {
  const provider = createImageProvider({ OPENAI_API_KEY: 'local-fixture' }, {
    post(_url, _params, options) {
      assert.equal(options.headers.Authorization, 'Bearer local-fixture');
      return { data: { data: [{ b64_json: png.toString('base64') }], usage: { input_tokens:100, output_tokens:300 } } };
    }
  });
  const result = await provider.generate(body, { signal: new AbortController().signal });
  assert.equal(result.estimatedMicros, 9500);
  assert(!JSON.stringify(result).includes('local-fixture'));
  assert.equal(createImageProvider({ JCN_STUDIO_AI_OPENAI_API_KEY: '${OPENAI_API_KEY}' }), null);
});

test('Customer status fails closed if the meter is missing, without hiding manual preparation', async t => {
  const api = await setup(t, { env:paid, provider:{generate(){}}, quota:{
    customerLimit:4, reserve:()=> 'reserved', status:async()=>{throw Error('private');}
  }});
  const status = await (await api.status('test-customer')).json();
  assert.deepEqual(status, {enabled:true,available:true,paid:false,credits:{limit:4,reason:'unavailable'}});
});

test('Administrative settings require admin role and reject client-selected spend or usage counters', async t => {
  const app = express();
  app.use(express.json());
  const writes = [];
  require('../backend/routes/jcn-studio-v2-ai-admin')({
    app, verifyStaffToken(req,res,next) {
      if (!req.get('Authorization')) return res.sendStatus(401);
      req.staff = { id:customerId, role:req.get('Authorization') };
      next();
    },
    allowRoles: role => (req,res,next) => req.staff.role === role ? next() : res.sendStatus(403),
    quota: { async admin(id, options) { assert.equal(id,customerId); if (options) writes.push(options); return { enabled:true }; } },
    paidEnabled: () => false
  });
  const server = app.listen(0,'127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/api/admin/studio-v2/ai-design';
  const put = (role, payload) => fetch(url, {method:'PUT', headers:{ Authorization:role,'Content-Type':'application/json' }, body:JSON.stringify(payload)});
  const settings={enabled:true,customerLimit:4,globalLimit:50,budgetCents:2500};
  assert.equal((await fetch(url)).status,401);
  for (const role of ['customer','inventory_staff','graphic_designer','cashier']) {
    assert.equal((await put(role, settings)).status,403);
    assert.equal((await fetch(url,{headers:{Authorization:role}})).status,403);
  }
  for (const patch of [{enabled:'true'},{globalLimit:1001},{customerLimit:0},{budgetCents:-1},{success:0}]) {
    assert.equal((await put('admin',{...settings,...patch})).status,400);
  }
  assert.equal((await put('admin',settings)).status,200);
  assert.deepEqual(writes,[settings]);
});
