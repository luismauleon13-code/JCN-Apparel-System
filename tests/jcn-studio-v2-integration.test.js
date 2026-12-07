const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// Record real server registrations while replacing all provider modules and the listener.
function recordServer(overrides = {}, activeStatus = 'active') {
  const routes = [];
  const noop = () => {};
  const app = { listen: () => ({on: noop}) };
  for (const method of ['get', 'post', 'put', 'patch', 'delete', 'use']) {
    app[method] = (url, ...handlers) => routes.push({method, url, handlers});
  }
  const express = Object.assign(() => app, {static: noop, json: noop, urlencoded: noop});
  const multer = Object.assign(() => ({single: noop}), {memoryStorage: noop});
  let accountReads = 0;
  const imports = {
    "./backend/services/email-policy": require("../backend/services/email-policy"),
    express, path, multer, cors: () => noop, bcryptjs: {}, axios: {},
    dotenv: {config: noop}, nodemailer: {createTransport: () => ({})},
    jsonwebtoken: {verify(value, _fixture, options) {
      assert.equal(options.algorithms.join(), 'HS256');
      if (value !== 'fixture-token') throw new Error('Rejected fixture');
      return {id: 'fixture-customer', role: 'customer'};
    }},
    './backend/services/shipping-service': {},
    './backend/config/supabaseClient': {from(table) {
      assert.equal(table, 'customer_users');
      accountReads++;
      return {select: () => ({eq(column, id) {
        assert.equal(column, 'id');
        assert.equal(id, 'fixture-customer');
        return {maybeSingle: async () => ({data: {id, status: activeStatus}})};
      }})};
    }},
    './backend/services/notification-service': () => ({}),
    './backend/routes/inventory': () => noop,
    './backend/routes/graphic-designer-routes.js': noop,
    './backend/routes/jcn-custom-order.js': noop,
    './backend/routes/jcn-studio-catalog.js': require('../backend/routes/jcn-studio-catalog'),
    './backend/routes/jcn-studio-selection-preview.js': require('../backend/routes/jcn-studio-selection-preview')
  };
  vm.runInNewContext(read('server.js'), {
    __dirname: root, URL, process: {env: {JWT_SECRET: 'fixture-only', ...overrides}},
    require(name) {
      assert.ok(Object.hasOwn(imports, name), `Unmocked server import: ${name}`);
      return imports[name];
    }
  }, {filename: 'server.js'});
  return {routes, accountReads: () => accountReads};
}

async function runRoute({routes}, url, authorization) {
  const route = routes.find(entry => entry.method === 'get' && entry.url === url);
  assert.ok(route, `Missing GET ${url}`);
  const headers = {};
  const res = {
    code: 200,
    status(code) { this.code = code; return this; },
    set(name, value) { headers[name] = value; return this; },
    json(payload) { this.payload = payload; return this; }
  };
  const req = {headers: {authorization}};
  let i = 0;
  const next = () => route.handlers[i++](req, res, next);
  await next();
  return {code: res.code, headers, payload: res.payload};
}

test('Studio routes are mounted before the API fallback and existing commerce routes remain', () => {
  const {routes} = recordServer();
  const fallback = routes.findIndex(route => route.method === 'use' && route.url === '/api');
  assert.ok(fallback > 0);
  for (const [method, url] of [
    ['get', '/api/customer/studio/catalog'],
    ['post', '/api/customer/studio/selection-preview'],
    ['get', '/api/customer/studio/session'],
    ['get', '/api/customer/profile/:id'],
    ['post', '/api/orders'],
    ['post', '/api/paypal/create-order'],
    ['post', '/api/paypal/capture-order']
  ]) {
    assert.ok(routes.slice(0, fallback).some(route => route.method === method && route.url === url), url);
  }
  assert.ok(!routes.some(route => typeof route.url === 'string' && /\/studio\/(drafts|proof|export)/.test(route.url)));
});

test('Studio local-draft session returns only the active customer ID', async () => {
  const server = recordServer();
  const url = '/api/customer/studio/session';
  assert.equal((await runRoute(server, url)).code, 401);
  assert.equal((await runRoute(server, url, 'Bearer invalid')).code, 401);
  assert.equal(server.accountReads(), 0);
  const valid = await runRoute(server, url, 'Bearer fixture-token');
  assert.equal(valid.code, 200);
  assert.equal(valid.headers['Cache-Control'], 'no-store');
  assert.equal(JSON.stringify(valid.payload), '{"success":true,"user":{"id":"fixture-customer"}}');
  assert.equal(server.accountReads(), 1);
  const blocked = recordServer({}, 'disabled');
  assert.equal((await runRoute(blocked, url, 'Bearer fixture-token')).code, 403);
  assert.equal(blocked.accountReads(), 1);
});

test('Studio local-draft session is blocked before account reads in Vercel Preview', async () => {
  const url = '/api/customer/studio/session';
  for (const setting of ['VERCEL_ENV', 'VERCEL_TARGET_ENV']) {
    const server = recordServer({[setting]: 'preview'});
    assert.equal((await runRoute(server, url, 'Bearer fixture-token')).code, 403);
    assert.equal(server.accountReads(), 0);
  }
});

test('Studio V2 file keeps viewer, checkout, cloud, and export boundaries', () => {
  const html = read('customer/html/jcn-customize-v2-phase1.html');
  assert.match(html, /src="\.\.\/js\/jcn-studio-v2-3d-viewer\.js"/);
  assert.match(html, /<button\b[^>]*id="reviewButton"[^>]*\bdisabled\b/);
  assert.match(html, /<button\b[^>]*id="exportButton"[^>]*\bhidden\b[^>]*\bdisabled\b/);
  assert.doesNotMatch(html, /data-jcn-cloud-drafts|jcn-studio-v2-cloud|review-ui\.js|artwork-export/);
  assert.match(read('customer/html/jcn-customize-phase2-step2.html'), /src="\.\.\/js\/jcn-studio-3d-viewer\.js"/);
});

test('both active garments carry embedded textures and editable front and back print UVs', () => {
  const models = path.join(root, 'customer/assets/models/studio');
  for (const cut of ['classic-regular', 'oversized']) {
    const file = fs.readFileSync(path.join(models, `jcn-${cut}-tshirt-look-drape.glb`));
    assert.equal(file.toString('ascii', 0, 4), 'glTF');
    const jsonLength = file.readUInt32LE(12);
    const gltf = JSON.parse(file.toString('utf8', 20, 20 + jsonLength));
    assert.ok(gltf.images.length > 0 && gltf.images.every(image => Number.isInteger(image.bufferView)));
    for (const side of ['Front', 'Back']) {
      const material = gltf.materials.findIndex(value => value.name === `Fabric_${side}_Print`);
      assert.ok(material >= 0);
      const printSurfaces = gltf.meshes.flatMap(mesh => mesh.primitives).filter(value => value.material === material);
      assert.ok(printSurfaces.length > 0 && printSurfaces.every(value => Number.isInteger(value.attributes.TEXCOORD_1)));
    }
  }
});
