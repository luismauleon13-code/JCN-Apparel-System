
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const register = require(
  '../backend/routes/jcn-studio-v2-designer-review'
);

// =========================================================
// 01. VALID STUDIO V2 SELECTION FIXTURE
// =========================================================

const selection = () => ({
  source: 'studio-v2',

  product_id: '05b19409-2c8c-421a-8446-6019ff531023',

  local_draft: {
    id: '72dfb7d9-f119-4d9d-b9b4-f43f7eb5d17d',
    revision: 1
  },

  variants: [
    {
      size: 'M',
      color: 'Navy Blue',
      quantity: 10
    }
  ],

  prints: [
    {
      zone: 'front',
      format: 'a4_8_2x11_6'
    }
  ]
});

// =========================================================
// 02. EXPRESS RESPONSE MOCK
// =========================================================

function createMockResponse() {
  return {
    code: 200,
    headers: {},
    body: undefined,

    set(name, value) {
      this.headers[String(name).toLowerCase()] =
        String(value);

      return this;
    },

    header(name, value) {
      return this.set(name, value);
    },

    get(name) {
      return this.headers[String(name).toLowerCase()];
    },

    status(code) {
      this.code = code;
      return this;
    },

    json(value) {
      this.body = value;
      return this;
    }
  };
}

// =========================================================
// 03. ROUTE TEST SETUP
// =========================================================

function setup(repository) {
  let registered;

  register({
    app: {
      post(url, ...handlers) {
        registered = {
          url,
          handlers
        };
      }
    },

    verifyCustomerToken(req, res, next) {
      return next();
    },

    repository
  });

  const call = async ({
    customer = { id: 'c-1' },
    body = selection()
  } = {}) => {

    const response = createMockResponse();

    const req = {
      customer,
      body
    };

    await registered.handlers[0](
      req,
      response,
      () => registered.handlers[1](
        req,
        response
      )
    );

    return response;
  };

  return {
    registered,
    call
  };
}

// =========================================================
// TEST 1: ROUTE REGISTRATION
// =========================================================

test(
  'registers customer-authenticated POST route',
  () => {
    const { registered } = setup();

    assert.equal(
      registered.url,
      '/api/customer/studio-v2/designer-review'
    );

    assert.equal(
      registered.handlers.length,
      2
    );
  }
);

// =========================================================
// TEST 2: MISSING CUSTOMER
// =========================================================

test(
  'missing authenticated customer is rejected',
  async () => {
    const response = await setup().call({
      customer: null
    });

    assert.equal(response.code, 401);
  }
);

// =========================================================
// TEST 3: UNCONFIGURED PERSISTENCE
// =========================================================

test(
  'unconfigured persistence refuses submission rather than claiming success',
  async () => {
    const response = await setup().call();

    assert.equal(response.code, 503);

    assert.equal(
      response.body.success,
      false
    );
  }
);

// =========================================================
// TEST 4: CLIENT-SUPPLIED APPROVAL
// =========================================================

test(
  'client-supplied pricing and approval are rejected',
  async () => {
    const response = await setup().call({
      body: {
        ...selection(),
        approved: true
      }
    });

    assert.equal(response.code, 400);
  }
);

// =========================================================
// TEST 5: INVALID PERSISTENCE STATUS
// =========================================================

test(
  'persistent approval requires confirmed Submitted result',
  async () => {
    const response = await setup({
      createSubmission: async () => ({
        id: 's1',
        status: 'Approved'
      })
    }).call();

    assert.equal(response.code, 503);
  }
);

// =========================================================
// TEST 6: CONFIRMED SUBMISSION
// =========================================================

test(
  'confirmed persistence returns only server submission ID and status',
  async () => {
    let captured;

    const response = await setup({
      createSubmission: async (args) => {
        captured = args;

        return {
          id: 'review-1',
          status: 'Submitted',
          total_amount: 1,
          approved: true
        };
      }
    }).call();

    assert.equal(response.code, 201);

    assert.deepEqual(
      response.body,
      {
        success: true,
        submission: {
          id: 'review-1',
          status: 'Submitted'
        }
      }
    );

    assert.equal(
      captured.customerId,
      'c-1'
    );

    assert.equal(
      captured.selection.total_quantity,
      10
    );

    assert.ok(
      !('price' in captured.selection)
    );
  }
);
