'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8').replace(/\r\n/g, '\n');

test('admin middleware no longer exempts dashboard overview or sales summary', () => {
  const start = source.indexOf('app.use("/api/admin",');
  const end = source.indexOf('\n});', start);
  assert.ok(start >= 0 && end > start);
  const block = source.slice(start, end + 4);
  let middleware;
  const context = {
    app: {use(prefix, fn) {assert.equal(prefix, '/api/admin'); middleware = fn;}},
    verifyStaffToken(req, res, next) {if (!req.staff) return res.status(401).json({}); return next();},
    allowRoles(role) {return (req, res, next) => req.staff.role === role ? next() : res.status(403).json({});}
  };
  vm.runInNewContext(block, context);
  function run(path, staff) {
    let status = 200, proceeded = false;
    const res = {status(code) {status = code; return this;}, json() {return this;}};
    middleware({path, method: 'GET', staff}, res, () => {proceeded = true;});
    return {status, proceeded};
  }
  for (const p of ['/overview', '/sales-summary', '/users', '/settings', '/login-activity', '/reports']) {
    assert.deepEqual(run(p), {status:401, proceeded:false});
    assert.deepEqual(run(p, {role:'cashier'}), {status:403, proceeded:false});
    assert.deepEqual(run(p, {role:'admin'}), {status:200, proceeded:true});
  }
  assert.deepEqual(run('/products'), {status:200, proceeded:true});
});

test('customer profile and change-password routes require authenticated ownership', () => {
  assert.ok(source.includes('app.get("/api/customer/profile/:id", verifyCustomerToken, requireCustomerAccountOwner,'));
  assert.ok(source.includes('app.put("/api/customer/change-password/:id", verifyCustomerToken, requireCustomerAccountOwner,'));
  const start = source.indexOf('function requireCustomerAccountOwner(');
  const end = source.indexOf('\n}', start);
  assert.ok(start >= 0 && end > start);
  const middleware = vm.runInNewContext(source.slice(start, end + 2) + '\nrequireCustomerAccountOwner;');
  function run(customer, id) {
    let status = 200, proceeded = false;
    const res = {status(code) {status = code; return this;}, json() {return this;}, set() {}};
    middleware({customer, params:{id}}, res, () => {proceeded = true;});
    return {status, proceeded};
  }
  assert.deepEqual(run(null, 'a'), {status:401, proceeded:false});
  assert.deepEqual(run({id:'b'}, 'a'), {status:403, proceeded:false});
  assert.deepEqual(run({id:'a'}, 'a'), {status:200, proceeded:true});
});

test('both admin dashboard copies send bearer authorization', () => {
  for (const filename of ['admin/html/admin-dashboard.html','public/admin/html/admin-dashboard.html']) {
    const html = fs.readFileSync(path.join(root, filename), 'utf8').replace(/\r\n/g, '\n');
    for (const endpoint of ['overview', 'sales-summary']) {
      const marker = 'fetch(\x60' + '$' + '{API_URL}/' + endpoint + '\x60, {';
      const i = html.indexOf(marker);
      assert.ok(i >= 0, filename + ' missing authenticated ' + endpoint);
      assert.ok(html.slice(i, i+250).includes('localStorage.getItem("adminToken")'));
    }
  }
});
