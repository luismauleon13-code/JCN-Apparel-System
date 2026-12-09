
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const registerWorkflow = require(
  '../backend/routes/jcn-studio-v2-workflow'
);

const CUSTOMER_ID =
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const OTHER_CUSTOMER_ID =
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const REVIEW_ID =
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const PRODUCT_ID =
  '05b19409-2c8c-421a-8446-6019ff531023';

function makeRow(overrides = {}) {
  return {
    id: REVIEW_ID,
    user_id: CUSTOMER_ID,
    status: 'Finalized',
    revision: 2,

    design_data: {
      source: 'studio-v2',
      production: {
        sha256: 'a'.repeat(64)
      }
    },

    ...overrides
  };
}

function setup({
  row = makeRow(),
  customerId = CUSTOMER_ID,
  builderError = null
} = {}) {
  const routes = new Map();
  const queries = [];

  let builderCalls = 0;

  const app = {
    get(path, ...handlers) {
      routes.set(`GET ${path}`, handlers);
    },

    post(path, ...handlers) {
      routes.set(`POST ${path}`, handlers);
    }
  };

  const supabase = {
    from(table) {
      queries.push(table);

      const query = {
        select() {
          return query;
        },

        eq() {
          return query;
        },

        async maybeSingle() {
          if (
            row &&
            row.user_id === customerId
          ) {
            return {
              data: row,
              error: null
            };
          }

          return {
            data: null,
            error: null
          };
        }
      };

      return query;
    }
  };

  const approvedItemsBuilder = async () => {
    builderCalls++;

    if (builderError) {
      throw builderError;
    }

    return [{
      cartKey: `studio-v2-${REVIEW_ID}-2-0`,
      source: 'studio-v2',
      is_customized: true,

      custom_design_request_id: REVIEW_ID,
      approved_design_id: REVIEW_ID,
      approved_design_version: 2,

      product_id: PRODUCT_ID,
      model_id: 'jcn-classic-regular-tee-v1',

      title: 'Classic Regular T-Shirt',
      size: 'M',
      color: 'Black',
      quantity: 10,
      price: 299,

      production_snapshot: {
        secret: 'PRIVATE_SNAPSHOT'
      },

      production_artwork_paths: [
        'PRIVATE_ARTWORK'
      ],

      designer_approval: {
        signature: 'PRIVATE_SIGNATURE'
      }
    }];
  };

  registerWorkflow({
    app,
    supabase,
    verifyCustomerToken: (_req, _res, next) =>
      next(),

    approvedItemsBuilder,

    env: {
      JCN_STUDIO_V2_WORKFLOW_ENABLED: 'false'
    }
  });

  const handlers = routes.get(
    'GET /api/customer/studio-v2/reviews/:reviewId/cart-preview'
  );

  assert.ok(handlers, 'Cart preview route missing');

  async function request({
    reviewId = REVIEW_ID,
    version = '2'
  } = {}) {
    const req = {
      customer: {
        id: customerId
      },

      params: {
        reviewId
      },

      query: {
        version
      }
    };

    const res = {
      code: 200,
      headers: {},

      set(name, value) {
        this.headers[name] = value;
        return this;
      },

      status(code) {
        this.code = code;
        return this;
      },

      json(body) {
        this.body = body;
        return this;
      }
    };

    await handlers.at(-1)(req, res);

    return res;
  }

  return {
    request,
    queries,
    getBuilderCalls: () => builderCalls
  };
}

test('approved cart preview returns safe display fields', async () => {
  const api = setup();

  const result = await api.request();

  assert.equal(result.code, 200);
  assert.equal(result.body.success, true);
  assert.equal(result.body.checkout_ready, false);

  assert.equal(result.body.items.length, 1);

  const serialized = JSON.stringify(result.body);

  assert.doesNotMatch(
    serialized,
    /PRIVATE_SNAPSHOT|PRIVATE_ARTWORK|PRIVATE_SIGNATURE/
  );

  assert.equal(
    result.body.items[0].approved_design_id,
    REVIEW_ID
  );

  assert.equal(api.getBuilderCalls(), 1);
});

test('invalid review ID is rejected before database access', async () => {
  const api = setup();

  const result = await api.request({
    reviewId: 'invalid'
  });

  assert.equal(result.code, 400);
  assert.equal(api.queries.length, 0);
  assert.equal(api.getBuilderCalls(), 0);
});

test('invalid or stale revision is rejected', async () => {
  const api = setup();

  const invalid = await api.request({
    version: 'abc'
  });

  assert.equal(invalid.code, 400);
  assert.equal(api.getBuilderCalls(), 0);

  // Stale revision rejection must be enforced
  // by the production approval builder.
  const stale = setup({
    builderError: Object.assign(
      new Error('Approved revision mismatch.'),
      { status: 409 }
    )
  });

  const result = await stale.request({
    version: '1'
  });

  assert.equal(result.code, 409);
});

test('another customer cannot retrieve the design', async () => {
  const api = setup({
    customerId: OTHER_CUSTOMER_ID
  });

  const result = await api.request();

  assert.equal(result.code, 404);
  assert.equal(api.getBuilderCalls(), 0);
});

test('invalid designer approval is rejected', async () => {
  const api = setup({
    builderError: Object.assign(
      new Error('Approval verification failed.'),
      { status: 409 }
    )
  });

  const result = await api.request();

  assert.equal(result.code, 409);
  assert.equal(result.body.success, false);
});

test('changed approved pricing is rejected', async () => {
  const api = setup({
    builderError: Object.assign(
      new Error('Approved pricing changed.'),
      { status: 409 }
    )
  });

  const result = await api.request();

  assert.equal(result.code, 409);
  assert.equal(api.getBuilderCalls(), 1);
});

