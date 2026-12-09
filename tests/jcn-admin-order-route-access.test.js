'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

const routes = ['/api/admin/sales-summary', '/api/admin/reports', '/api/orders'];

for (const route of routes) {
  test('admin-only GET registration: ' + route, () => {
    const marker = 'app.get("' + route + '",';
    assert.equal(source.split(marker).length, 2, 'exactly one route registration');
    const registration = source.slice(source.indexOf(marker), source.indexOf(marker) + 300);
    assert.ok(registration.startsWith(marker + ' verifyStaffToken, allowRoles("admin"), async (req, res) => {'));
    assert.match(registration, /res\.set\("Cache-Control", "no-store"\)/);
  });
}

test('existing admin role guard denies missing or non-admin identities', () => {
  const start = source.indexOf('function allowRoles(');
  assert.ok(start >= 0);
  const following = source.slice(start);
  const boundary = following.indexOf('\n}', following.indexOf('{'));
  assert.ok(boundary > 0);
  const guard = vm.runInNewContext(following.slice(0, boundary + 2) + '\nallowRoles("admin");');
  function invoke(staff) {
    const outcome = { next: false, code: null };
    const response = {
      status(code) { outcome.code = code; return this; },
      json() { return this; }
    };
    guard({staff}, response, () => { outcome.next = true; });
    return outcome;
  }
  assert.deepEqual(invoke(undefined), {next: false, code: 401});
  for (const role of ['customer', 'cashier', 'inventory_staff', 'graphic_designer']) {
    assert.deepEqual(invoke({role}), {next: false, code: 403});
  }
  assert.deepEqual(invoke({role: 'admin'}), {next: true, code: null});
});
