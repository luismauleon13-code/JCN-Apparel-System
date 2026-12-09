
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(
  path.join(__dirname, '../server.js'),
  'utf8'
);

const functionMarker =
  'function jcnMainLocalSafetyGuard(';

const registrationMarker =
  'app.use(jcnMainLocalSafetyGuard);';

function countOccurrences(text, target) {
  return text.split(target).length - 1;
}

// Extract only the guard function.
// Never require server.js: doing so starts the application.

const start = source.indexOf(functionMarker);
const registration = source.indexOf(registrationMarker);

assert.ok(start >= 0, 'Safety guard function is missing.');
assert.ok(registration > start, 'Guard is not registered after its definition.');

assert.equal(
  countOccurrences(source, functionMarker),
  1,
  'Exactly one guard definition is required.'
);

assert.equal(
  countOccurrences(source, registrationMarker),
  1,
  'Exactly one middleware registration is required.'
);

const guardSource = source.slice(start, registration);

function loadGuard(mode) {
  const context = {
    process: {
      env: {
        JCN_STUDIO_V2_REVIEW_ENV: mode
      }
    }
  };

  vm.runInNewContext(
    guardSource,
    context,
    { timeout: 1000 }
  );

  assert.equal(
    typeof context.jcnMainLocalSafetyGuard,
    'function'
  );

  return context.jcnMainLocalSafetyGuard;
}

function request(guard, method, pathname) {
  const result = {
    nextCalled: false,
    status: null,
    body: null,
    headers: {}
  };

  const req = {
    method,
    path: pathname
  };

  const res = {
    set(name, value) {
      result.headers[name] = value;
      return this;
    },

    status(code) {
      result.status = code;
      return this;
    },

    json(body) {
      result.body = body;
      return this;
    }
  };

  guard(req, res, () => {
    result.nextCalled = true;
  });

  return result;
}

function assertBlocked(result) {
  assert.equal(result.nextCalled, false);
  assert.equal(result.status, 503);
  assert.equal(
    result.body?.code,
    'MAIN_LOCAL_SAFETY_BLOCK'
  );
}

const mainLocalGuard = loadGuard('main-local');

test('guard is registered before authentication routes', () => {
  const login = source.indexOf(
    'app.post("/api/auth/customer-login"'
  );

  assert.ok(login > registration);
});

test('blocks live PayPal creation', () => {
  assertBlocked(
    request(
      mainLocalGuard,
      'POST',
      '/api/paypal/create-order'
    )
  );
});

test('blocks PayPal redirect and capture', () => {
  for (const endpoint of [
    '/api/paypal/create-redirect-order',
    '/api/paypal/capture-order'
  ]) {
    assertBlocked(
      request(mainLocalGuard, 'POST', endpoint)
    );
  }
});

test('blocks PayPal success callback', () => {
  assertBlocked(
    request(
      mainLocalGuard,
      'GET',
      '/api/paypal/success'
    )
  );
});

test('blocks creating orders', () => {
  assertBlocked(
    request(mainLocalGuard, 'POST', '/api/orders')
  );
});

test('blocks order GET and synchronization', () => {
  for (const endpoint of [
    '/api/orders',
    '/api/orders/test-id/sync-tracking'
  ]) {
    assertBlocked(
      request(mainLocalGuard, 'GET', endpoint)
    );
  }
});

test('blocks customer login during isolation', () => {
  assertBlocked(
    request(
      mainLocalGuard,
      'POST',
      '/api/auth/customer-login'
    )
  );
});

test('blocks Studio V2 submission until approved', () => {
  assertBlocked(
    request(
      mainLocalGuard,
      'POST',
      '/api/customer/studio-v2/reviews'
    )
  );
});

test('blocks administrative mutations', () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    assertBlocked(
      request(
        mainLocalGuard,
        method,
        '/api/admin/settings'
      )
    );
  }
});

test('blocks cashier and inventory mutations', () => {
  for (const endpoint of [
    '/api/cashier/orders/test-id/release',
    '/api/inventory/products/test-id/adjust'
  ]) {
    assertBlocked(
      request(mainLocalGuard, 'POST', endpoint)
    );
  }
});


test('blocks ordinary GET until explicitly reviewed', () => {
  assertBlocked(
    request(
      mainLocalGuard,
      'GET',
      '/api/products'
    )
  );
});


test('allows customer Studio session GET only', () => {
  const result = request(
    mainLocalGuard,
    'GET',
    '/api/customer/studio/session'
  );

  assert.equal(result.nextCalled, true);
  assert.equal(result.status, null);
});

test('blocks mutations to the Studio session endpoint', () => {
  for (const method of [
    'POST',
    'PUT',
    'PATCH',
    'DELETE'
  ]) {
    assertBlocked(
      request(
        mainLocalGuard,
        method,
        '/api/customer/studio/session'
      )
    );
  }
});


test('allows customer Studio V2 review list GET', () => {
  const result = request(
    mainLocalGuard,
    'GET',
    '/api/customer/studio-v2/reviews'
  );

  assert.equal(result.nextCalled, true);
  assert.equal(result.status, null);
});

test('blocks customer Studio V2 review submission', () => {
  assertBlocked(
    request(
      mainLocalGuard,
      'POST',
      '/api/customer/studio-v2/reviews'
    )
  );
});

test('keeps Studio V2 cart preview blocked', () => {
  assertBlocked(
    request(
      mainLocalGuard,
      'GET',
      '/api/customer/studio-v2/reviews/test-id/cart-preview'
    )
  );
});


test('does not impose main-local restrictions in normal mode', () => {
  const normalGuard = loadGuard('production');

  const result = request(
    normalGuard,
    'POST',
    '/api/paypal/create-order'
  );

  assert.equal(result.nextCalled, true);
  assert.equal(result.status, null);
});
