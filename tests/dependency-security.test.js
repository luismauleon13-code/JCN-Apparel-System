const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { gzipSync } = require('node:zlib');
const vm = require('node:vm');
const express = require('express');
const multer = require('multer');
const axios = require('axios');
const FormData = require('form-data');
const redirects = require('follow-redirects');
const qs = require('qs');

// Real installed dependencies and loopback HTTP only. Never import server.js:
// its startup opens a listener and constructs live provider clients.
async function serve(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

function request(base, route, body = Buffer.alloc(0), headers = {}, method = 'POST') {
  const url = new URL(route, base);
  assert.equal(url.hostname, '127.0.0.1', 'Test requests must stay on loopback');
  return new Promise((resolve, reject) => {
    const req = http.request(url, {
      method, headers: { 'content-length': Buffer.byteLength(body), ...headers }
    }, res => {
      const chunks = [];
      res.on('error', reject);
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        let data;
        try { data = JSON.parse(text); } catch { data = text; }
        resolve({ status: res.statusCode, data, headers: res.headers });
      });
    });
    req.setTimeout(3000, () => req.destroy(new Error('Local fixture timed out')));
    req.on('error', reject);
    req.end(body);
  });
}

function errors(app) {
  app.use((error, req, res, next) => {
    res.status(error.status || 400).json({ code: error.code || error.type || 'INVALID_REQUEST' });
  });
  return app;
}

function parsingApp() {
  const app = express();
  // Match the existing JCN JSON and PayPal form parser configurations.
  app.use(express.json({ limit: '8mb' }));
  app.post('/json', (req, res) => res.json(req.body));
  app.post('/checkout', express.urlencoded({ extended: false, limit: '2mb' }),
    (req, res) => res.json(req.body));
  app.get('/health', (req, res) => res.json({ ok: true }));
  return errors(app);
}

test('real JSON parser preserves payloads and rejects malformed or oversized bodies', { timeout: 10000 }, async t => {
  const base = await serve(t, parsingApp());
  const headers = { 'content-type': 'application/json; charset=utf-8' };
  const input = { name: 'JCN \u00f1', variants: [{ size: 'M', quantity: 2 }], design: { front: 'A4' } };
  assert.deepEqual((await request(base, '/json', JSON.stringify(input), headers)).data, input);
  assert.equal((await request(base, '/json', '{broken', headers)).status, 400);
  const oversized = JSON.stringify({ data: 'x'.repeat(8 * 1024 * 1024) });
  assert.equal((await request(base, '/json', oversized, headers)).status, 413);
  assert.equal((await request(base, '/health', '', {}, 'GET')).status, 200);
});

test('real form parser preserves checkout JSON strings and enforces limits', { timeout: 10000 }, async t => {
  const base = await serve(t, parsingApp());
  const payload = JSON.stringify({ items: [{ size: 'L', color: 'Black', quantity: 2 }] });
  const body = new URLSearchParams({ customer_token: 'fixture-only', payload }).toString();
  const headers = { 'content-type': 'application/x-www-form-urlencoded' };
  const reply = await request(base, '/checkout', body, headers);
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.data, { customer_token: 'fixture-only', payload });
  assert.equal((await request(base, '/checkout', 'a=' + 'x'.repeat(2 * 1024 * 1024), headers)).status, 413);
  const parameters = Array.from({ length: 1001 }, (_, i) => `x${i}=1`).join('&');
  assert.equal((await request(base, '/checkout', parameters, headers)).status, 413);
});

test('compressed request errors do not terminate the server', { timeout: 10000 }, async t => {
  const base = await serve(t, parsingApp());
  const headers = { 'content-type': 'application/json', 'content-encoding': 'gzip' };
  const compressed = gzipSync(Buffer.from('{"ok":true}'));
  assert.deepEqual((await request(base, '/json', compressed, headers)).data, { ok: true });
  const corrupt = Buffer.concat([compressed, Buffer.from('invalid trailing bytes')]);
  const response = await request(base, '/json', corrupt, headers);
  assert.equal(response.status, 400);
  assert.deepEqual((await request(base, '/health', '', {}, 'GET')).data, { ok: true });

  // Also deliver trailing bytes after the valid frame has already been read.
  await new Promise((resolve, reject) => {
    const req = http.request(base + '/json', { method: 'POST', headers: {
      ...headers, 'content-length': corrupt.length
    } }, res => {
      res.resume();
      res.on('end', () => {
        assert.ok([200, 400].includes(res.statusCode));
        resolve();
      });
    });
    req.setTimeout(3000, () => req.destroy(new Error('Compressed fixture timed out')));
    req.on('error', reject);
    req.write(compressed);
    setTimeout(() => req.end(Buffer.from('invalid trailing bytes')), 20);
  });
  assert.deepEqual((await request(base, '/health', '', {}, 'GET')).data, { ok: true });
});

test('qs safely handles comma arrays and prototype-shaped input', () => {
  assert.doesNotThrow(() => qs.stringify({ a: [null, undefined, 'shirt'] }, {
    arrayFormat: 'comma', encodeValuesOnly: true
  }));
  assert.doesNotThrow(() => qs.stringify({ a: [{ toString: 7 }, 'shirt'] }, { arrayFormat: 'comma' }));
  const parsed = qs.parse('__proto__[polluted]=yes&constructor[prototype][polluted]=yes&size=M');
  assert.equal(parsed.size, 'M');
  assert.equal(Object.prototype.polluted, undefined);
});

test('Express IP handling rejects spoofed forwarding and handles valid proxy trust', { timeout: 10000 }, async t => {
  const app = express();
  app.get('/ip', (req, res) => res.json({ ip: req.ip, ips: req.ips }));
  const base = await serve(t, app);
  const headers = { 'x-forwarded-for': '203.0.113.9' };
  assert.deepEqual((await request(base, '/ip', '', headers, 'GET')).data,
    { ip: '127.0.0.1', ips: [] });
  app.set('trust proxy', '::ffff:10.0.0.0/8');
  assert.deepEqual((await request(base, '/ip', '', headers, 'GET')).data,
    { ip: '127.0.0.1', ips: [] });
  app.set('trust proxy', 'loopback');
  assert.deepEqual((await request(base, '/ip', '', headers, 'GET')).data,
    { ip: '203.0.113.9', ips: ['203.0.113.9'] });
});

function multipart(field, data, options = {}) {
  const form = new FormData();
  form.append(field, data, options);
  return { body: form.getBuffer(), headers: form.getHeaders() };
}

test('real multipart uploads preserve files and enforce profile image constraints', { timeout: 10000 }, async t => {
  const app = express();
  const product = multer({ storage: multer.memoryStorage() });
  const profile = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 },
    fileFilter(req, file, callback) {
      callback(['image/png', 'image/jpeg', 'image/webp'].includes(file.mimetype) ? null : new Error('Invalid type'), true);
    }
  });
  const reply = (req, res) => res.json({ size: req.file.size, name: req.file.originalname, data: req.file.buffer.toString('hex') });
  app.post('/product', product.single('product_image'), reply);
  app.post('/profile', profile.single('profile_picture'), reply);
  const base = await serve(t, errors(app));
  const png = Buffer.from('89504e470d0a1a0a00000000', 'hex');
  for (const [route, field] of [['/product', 'product_image'], ['/profile', 'profile_picture']]) {
    const form = multipart(field, png, { filename: 'shirt.png', contentType: 'image/png' });
    const response = await request(base, route, form.body, form.headers);
    assert.equal(response.status, 200);
    assert.deepEqual(response.data, { size: png.length, name: 'shirt.png', data: png.toString('hex') });
  }
  const oversized = multipart('profile_picture', Buffer.alloc(2 * 1024 * 1024 + 1), { filename: 'big.png', contentType: 'image/png' });
  assert.equal((await request(base, '/profile', oversized.body, oversized.headers)).data.code, 'LIMIT_FILE_SIZE');
  const wrong = multipart('unexpected', png, { filename: 'shirt.png', contentType: 'image/png' });
  assert.equal((await request(base, '/profile', wrong.body, wrong.headers)).data.code, 'LIMIT_UNEXPECTED_FILE');
  const badType = multipart('profile_picture', png, { filename: 'script.txt', contentType: 'text/plain' });
  assert.equal((await request(base, '/profile', badType.body, badType.headers)).status, 400);
});

test('multipart header escaping and malformed field handling cannot inject headers or crash', { timeout: 10000 }, async t => {
  const app = express();
  app.post('/fields', multer().none(), (req, res) => res.json(req.body));
  app.get('/health', (req, res) => res.json({ ok: true }));
  const base = await serve(t, errors(app));
  const key = 'name"\r\nX-Injected: yes';
  const form = multipart(key, 'value');
  assert.ok(!form.body.toString().includes('\r\nX-Injected:'));
  const response = await request(base, '/fields', form.body, form.headers);
  assert.deepEqual(response.data, { [key]: 'value' });
  const filename = multipart('product_image', Buffer.from('image'), { filename: 'shirt"\r\nX-Injected: yes.png' });
  assert.ok(!filename.body.toString().includes('\r\nX-Injected:'));
  // Extreme nesting used to let append-field's RangeError escape middleware.
  // Ordinary nested fields remain valid; no new application limit is assumed.
  const invalid = multipart('variants' + '[a]'.repeat(10000), 'x');
  assert.equal((await request(base, '/fields', invalid.body, invalid.headers)).status, 400);
  assert.equal((await request(base, '/fields', 'unfinished', { 'content-type': 'multipart/form-data; boundary=missing' })).status, 400);
  assert.deepEqual((await request(base, '/health', '', {}, 'GET')).data, { ok: true });
});

test('aborted upload with a pending async filter safely releases its callback', { timeout: 10000 }, async t => {
  let release;
  let seenResolve;
  let abortedResolve;
  const seen = new Promise(resolve => { seenResolve = resolve; });
  const aborted = new Promise(resolve => { abortedResolve = resolve; });
  const app = express();
  const upload = multer({ storage: multer.memoryStorage(), fileFilter(req, file, callback) {
    release = () => callback(null, true);
    req.once('aborted', abortedResolve);
    seenResolve();
  } });
  app.post('/upload', upload.single('image'), (req, res) => res.json({ ok: true }));
  app.get('/health', (req, res) => res.json({ ok: true }));
  const base = await serve(t, errors(app));
  const req = http.request(base + '/upload', { method: 'POST', headers: {
    'content-type': 'multipart/form-data; boundary=fixture', 'content-length': 100000
  } });
  req.on('error', () => {}); // The client intentionally disconnects.
  t.after(() => req.destroy());
  req.write('--fixture\r\nContent-Disposition: form-data; name="image"; filename="shirt.png"\r\nContent-Type: image/png\r\n\r\npartial');
  await seen;
  req.destroy();
  await aborted;
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual((await request(base, '/health', '', {}, 'GET')).data, { ok: true });
});

test('Axios sends JSON and preserves HTTP errors, timeouts and redirect controls', { timeout: 10000 }, async t => {
  const app = express();
  let destinationCalls = 0;
  app.use(express.json());
  app.post('/tracking', (req, res) => res.json({ data: req.body, key: req.get('as-api-key') }));
  app.get('/failure', (req, res) => res.status(422).json({ meta: { message: 'fixture rejection' } }));
  app.get('/slow', () => {});
  app.get('/redirect', (req, res) => res.redirect('/destination'));
  app.get('/destination', (req, res) => { destinationCalls++; res.json({ ok: true }); });
  const base = await serve(t, app);
  const client = axios.create({ baseURL: base, proxy: false, timeout: 1000 });
  const payload = { tracking_number: 'FIXTURE', slug: 'jtexpress-ph' };
  const sent = await client.post('/tracking', payload, { headers: { 'as-api-key': 'fixture-only' } });
  assert.deepEqual(sent.data, { data: payload, key: 'fixture-only' });
  await assert.rejects(client.get('/failure'), e => e.response.status === 422 && e.response.data.meta.message === 'fixture rejection');
  await assert.rejects(client.get('/slow', { timeout: 30 }), e => e.code === 'ECONNABORTED');
  await assert.rejects(client.get('/redirect', { maxRedirects: 0 }), e => e.response.status === 302);
  assert.equal(destinationCalls, 0);
  assert.deepEqual((await client.get('/redirect')).data, { ok: true });
  assert.equal(destinationCalls, 1);
  await assert.rejects(client.post('/tracking', payload, { maxBodyLength: 4 }), /maxBodyLength/);
});

test('follow-redirects strips cross-origin credentials including cross-realm custom header lists', { timeout: 10000 }, async t => {
  const destination = await serve(t, (req, res) => res.end(JSON.stringify(req.headers)));
  const origin = await serve(t, (req, res) => { res.writeHead(302, { location: destination }); res.end(); });
  const sensitiveHeaders = vm.runInNewContext('["X.Api-Key"]');
  const headers = await new Promise((resolve, reject) => {
    const req = redirects.http.get(origin, {
      sensitiveHeaders,
      headers: { Authorization: 'fixture', Cookie: 'fixture=1', 'X.Api-Key': 'fixture', 'X-Public': 'keep' }
    }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.setTimeout(3000, () => req.destroy(new Error('Redirect fixture timed out')));
  });
  for (const name of ['authorization', 'cookie', 'x.api-key']) assert.equal(headers[name], undefined);
  assert.equal(headers['x-public'], 'keep');
});

test('real Studio catalog and selection routes work through updated Express parsers', { timeout: 10000 }, async t => {
  const id = '11111111-1111-4111-8111-111111111111';
  const product = { id, title: 'Fixture shirt', category: 'T-Shirt', price: 299,
    colors: ['Black'], sizes: [{ size: 'M', qty: 3 }] };
  // The only service mock in this suite: an in-memory Supabase product response.
  const supabase = { from(table) {
    assert.equal(table, 'products');
    return { select() { return {
      limit: async () => ({ data: [product], error: null }),
      eq(column, value) {
        assert.equal(column, 'id'); assert.equal(value, id);
        return { maybeSingle: async () => ({ data: product, error: null }) };
      }
    }; } };
  } };
  const app = express();
  app.use(express.json({ limit: '8mb' }));
  const env = { JCN_CUSTOM_PRODUCT_IDS: id, JCN_STUDIO_GARMENT_MODELS: `${id}=jcn-reference-tee-v1` };
  require('../backend/routes/jcn-studio-catalog')({ app, supabase, env });
  require('../backend/routes/jcn-studio-selection-preview')({ app, supabase, env });
  const base = await serve(t, errors(app));
  const catalog = await request(base, '/api/customer/studio/catalog', '', {}, 'GET');
  assert.equal(catalog.status, 200);
  assert.equal(catalog.data.products[0].id, id);
  const selection = { product_id: id, variants: [{ size: 'M', color: 'Black', quantity: 2 }] };
  const headers = { 'content-type': 'application/json' };
  const preview = await request(base, '/api/customer/studio/selection-preview', JSON.stringify(selection), headers);
  assert.equal(preview.status, 200);
  assert.equal(preview.data.garment_subtotal, 598);
  assert.equal(preview.data.stock_reserved, false);
  selection.variants[0].quantity = 4;
  assert.equal((await request(base, '/api/customer/studio/selection-preview', JSON.stringify(selection), headers)).status, 409);
});
