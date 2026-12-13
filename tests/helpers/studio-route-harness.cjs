
'use strict';

// In-memory handlers only.
// No server.js import, listener, client or provider.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const jwt = require('jsonwebtoken');

const {
  FORMATS
} = require('../../backend/services/jcn-studio-v2-pricing');

// =========================================================
// 01. FIXTURE IDENTITIES
// =========================================================

const C = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const D = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const R = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const S = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const P = '05b19409-2c8c-421a-8446-6019ff531023';

// =========================================================
// 02. DESIGN FIXTURE
// =========================================================

function fixture() {
  return {
    id: R,
    user_id: C,
    customer_name: 'Fixture Customer',
    customer_email: 'private@example.invalid',

    apparel_type: 'T-Shirt',
    apparel_size: 'M',
    apparel_color: 'White',

    status: 'Submitted',
    revision: 0,

    design_notes: 'Keep the front centered',
    designer_notes: 'Review notes',
    assigned_designer: 'Fixture Designer',

    created_at: '2026-12-09T00:00:00Z',

    logo_path: 'private-legacy-logo',
    customer_preview_path: 'private-legacy-preview',
    designer_preview_path: 'private-designer-preview',

    studio_review: {
      proofs: [
        {
          side: 'front',
          url: 'https://untrusted.invalid'
        }
      ]
    },

    design_data: {
      source: 'studio-v2',
      product_id: P,

      local_draft: {
        id: D,
        revision: 1
      },

      review_decision: 'Rejected',

      variants: [
        {
          size: 'M',
          color: 'White',
          quantity: 2
        }
      ],

      prints: [
        {
          zone: 'front',
          format: 'a4_8_2x11_6'
        }
      ],

      total_quantity: 2,

      artwork_paths: [
        `${C}/${D}/1/front.png`,
        `${C}/${D}/1/back.png`
      ],

      production: {
        model_id: 'jcn-classic-regular-tee-v1',

        snapshot: {
          secret: 'PRIVATE-SNAPSHOT'
        },

        sha256: 'a'.repeat(64),

        assets: [
          {
            id: 'proof-front',
            sha256: 'b'.repeat(64)
          },
          {
            id: 'proof-back',
            sha256: 'c'.repeat(64)
          }
        ]
      },

      studio_approval: {
        signature: 'PRIVATE-SIGNATURE'
      },

      quote: {
        subtotal: 1
      },

      proofs: [
        {
          url: 'https://untrusted.invalid'
        }
      ]
    }
  };
}

// =========================================================
// 03. ISOLATED ROUTE HARNESS
// =========================================================

function harness({
  mode = 'main-local',
  rows = [fixture()],
  stubApproval = false,
  signURL,
  accountError = false,
  staffStatus = 'active'
} = {}) {

  const env = {
    NODE_ENV: 'development',

    JCN_STUDIO_V2_REVIEW_ENV: mode,

    JCN_STUDIO_V2_MAIN_LOCAL_ENABLED: 'true',
    JCN_STUDIO_V2_ATOMIC_STORE_ENABLED: 'true',
    JCN_STUDIO_V2_WORKFLOW_ENABLED: 'true',

    SUPABASE_URL:
      'https://wxnhqntrydzzwzwrqghk.supabase.co',

    JCN_STUDIO_V2_MAIN_SUPABASE_URL:
      'https://wxnhqntrydzzwzwrqghk.supabase.co',

    JCN_STUDIO_GARMENT_MODELS:
      `${P}=jcn-classic-regular-tee-v1`,

    JWT_SECRET: 'synthetic-route-test-key',

    JCN_STUDIO_V2_PRODUCT_IDS: P,

    JCN_STUDIO_V2_PRINT_RATES_JSON:
      JSON.stringify(
        Object.fromEntries(
          FORMATS.map(format => [format, 10])
        )
      )
  };

  const state = {
    rows: structuredClone(rows),
    queries: [],
    signed: [],
    writes: [],
    notifications: [],
    productPrice: 100,
    approvalCalls: 0
  };

  // =======================================================
  // 04. IN-MEMORY DATABASE ADAPTER
  // =======================================================

  const supabase = {

    from(table) {

      const query = {
        table,
        filters: []
      };

      state.queries.push(query);

      function read() {

        if (
          accountError &&
          ['admin_users', 'customer_users'].includes(table)
        ) {
          return {
            error: {
              message: 'fixture unavailable'
            }
          };
        }

        let data =
          table === 'admin_users'

            ? [
                {
                  id: S,
                  role: state.staffRole || 'graphic_designer',
                  status: staffStatus
                }
              ]

            : table === 'customer_users'

              ? [
                  {
                    id: C,
                    status: 'active',
                    full_name: 'Fixture'
                  },
                  {
                    id: D,
                    status: 'active',
                    full_name: 'Other'
                  }
                ]

              : table === 'products'

                ? [
                    {
                      id: P,
                      title: 'Fixture Tee',
                      category: 'T-Shirt',
                      price: state.productPrice,
                      colors: ['White'],
                      sizes: [
                        {
                          size: 'M',
                          qty: 50
                        }
                      ]
                    }
                  ]

                : state.rows;

        data = data.filter(row =>
          query.filters.every(([key, value, not]) =>
            not
              ? row[key] !== value
              : row[key] === value
          )
        );

        if (query.contains) {

          data = data.filter(row =>
            row.design_data?.source ===
              query.contains.source &&

            row.design_data?.local_draft?.id ===
              query.contains.local_draft?.id
          );

        }

        if (query.update) {

          for (const row of data) {
            Object.assign(row, query.update);
          }

        }

        return {
          data,
          count: data.length
        };
      }

      const chain = {

        select(_fields, options) {
          query.selectOptions = options;
          return chain;
        },

        eq(key, value) {
          query.filters.push([key, value]);
          return chain;
        },

        neq(key, value) {
          query.filters.push([key, value, true]);
          return chain;
        },

        contains(_key, value) {
          query.contains = value;
          return chain;
        },

        order(key, value) {
          query.order = [key, value];
          return chain;
        },

        async range(start, end) {
          query.range = [start, end];
          return read();
        },

        async limit(count) {
          query.limit = count;
          return read();
        },

        async maybeSingle() {

          const result = read();

          return {
            ...result,
            data: structuredClone(
              result.data?.[0] || null
            )
          };
        },

        update(value) {

          state.writes.push({
            table,
            value
          });

          query.update = value;

          return chain;
        },

        insert(value) {

          state.writes.push({
            table,
            value
          });

          const row = {
            id: R,
            revision: 0,
            ...value
          };

          state.rows.push(row);

          query.filters.push(['id', R]);

          return chain;
        },

        async single() {

          const result = read();

          return {
            ...result,
            data: structuredClone(
              result.data?.at(-1) || null
            )
          };
        }

      };

      return chain;
    },

    // =====================================================
    // 05. ISOLATED STORAGE ADAPTER
    // =====================================================

    storage: {

      from(bucket) {

        return {

          async createSignedUrl(object, ttl) {

            state.signed.push({
              bucket,
              object,
              ttl
            });

            return {
              data: {
                signedUrl: signURL

                  ? signURL(object)

                  : `${env.SUPABASE_URL}/storage/v1/object/sign/${bucket}/${object}?token=fixture-capability`
              }
            };
          },

          upload() {
            throw Error(
              'Storage upload forbidden in route harness'
            );
          },

          remove() {
            throw Error(
              'Storage deletion forbidden in route harness'
            );
          }

        };
      }

    },

    rpc() {
      throw Error('RPC forbidden in route harness');
    }

  };

  // =======================================================
  // 06. READ ACTUAL SERVER SOURCE
  // =======================================================

  const server = fs.readFileSync(
    path.resolve(__dirname, '../../server.js'),
    'utf8'
  ).replace(/\r\n/g, '\n');

  // =======================================================
  // 07. AUTHENTICATION VM CONTEXT
  // =======================================================

  const authContext = vm.createContext({

    process: {
      env
    },

    jwt,

    supabase,

    console: {
      error() {}
    },

    require(name) {

      if (
        name ===
        './backend/services/jcn-studio-v2-environment'
      ) {

        return require(
          '../../backend/services/jcn-studio-v2-environment'
        );

      }

      throw Error(
        'Unmocked auth import: ' + name
      );
    }

  });

  // =======================================================
  // 08. CORRECTED AUTHENTICATION EXTRACTION
  //
  // Extract real authentication definitions only.
  // Exclude unrelated bulk payment route registration.
  // =======================================================

  const staffStart = server.indexOf(
    'async function verifyStaffToken('
  );

  const bulkStart = server.indexOf(
    '// STEP 11H.6.3',
    staffStart
  );

  const customerStart = server.indexOf(
    'async function verifyCustomerToken(',
    staffStart
  );

  const authEnd = server.indexOf(
    '/* =========================================================\n   JCN UNIFIED MANAGEMENT LOGIN',
    customerStart
  );

  if (!(

    staffStart >= 0 &&

    bulkStart > staffStart &&

    customerStart > bulkStart &&

    authEnd > customerStart

  )) {

    throw Error(
      'Authentication extraction boundary changed'
    );

  }

  const authenticationSource =

    server.slice(
      staffStart,
      bulkStart
    ) +

    server.slice(
      customerStart,
      authEnd
    );

  // Ensure unrelated payment mounts cannot execute.

  if (
    authenticationSource.includes(
      'mountBulkApplicationRoutes'
    ) ||

    authenticationSource.includes(
      'mountStudioBulkRoutes'
    )
  ) {

    throw Error(
      'Unexpected bulk payment registration in auth harness'
    );

  }

  vm.runInContext(
    authenticationSource,
    authContext
  );

  // Ensure real authentication functions are available.

  if (
    typeof authContext.verifyStaffToken !== 'function' ||

    typeof authContext.verifyCustomerToken !== 'function' ||

    typeof authContext.allowRoles !== 'function'
  ) {

    throw Error(
      'Required authentication functions were not extracted'
    );

  }

  // =======================================================
  // 09. MAIN-LOCAL SAFETY GUARD
  // =======================================================

  const guardStart = server.indexOf(
    'function jcnMainLocalSafetyGuard('
  );

  const guardEnd = server.indexOf(
    'app.use(jcnMainLocalSafetyGuard);',
    guardStart
  );

  if (
    guardStart < 0 ||
    guardEnd <= guardStart
  ) {

    throw Error(
      'Main-local safety guard extraction boundary changed'
    );

  }

  vm.runInContext(
    server.slice(guardStart, guardEnd),
    authContext
  );

  if (
    typeof authContext.jcnMainLocalSafetyGuard !== 'function'
  ) {

    throw Error(
      'Main-local safety guard was not extracted'
    );

  }

  // =======================================================
  // 10. ISOLATED APPLICATION ROUTES
  // =======================================================

  const routes = new Map();

  const app = {

    get(route, ...handlers) {
      routes.set('GET ' + route, handlers);
    },

    post(route, ...handlers) {
      routes.set('POST ' + route, handlers);
    },

    patch(route, ...handlers) {
      routes.set('PATCH ' + route, handlers);
    }

  };

  // =======================================================
  // 11. NOTIFICATION FIXTURE
  // =======================================================

  const notificationService = {

    async safely(fn) {

      state.notifications.push('safely');

      return fn();
    },

    async notifyCustomer(...args) {

      state.notifications.push([
        'customer',
        args
      ]);

    },

    async notifyStaffByRole(...args) {

      state.notifications.push([
        'staff',
        args
      ]);

      return [];
    }

  };

  // =======================================================
  // 12. LOAD GRAPHIC DESIGNER ROUTES
  // =======================================================

  const file = path.resolve(
    __dirname,
    '../../backend/routes/graphic-designer-routes.js'
  );

  const realRequire = createRequire(file);

  const context = vm.createContext({

    module: {
      exports: {}
    },

    process: {
      env
    },

    URL,

    Buffer,

    console: {
      error() {}
    },

    require(name) {

      if (

        stubApproval &&

        name === '../services/jcn-studio-v2-approval'

      ) {

        return {

          prepareStudioReview: async ({ row }) => {

            state.approvalCalls++;

            return {
              design_data: row.design_data
            };

          }

        };

      }

      return realRequire(name);
    }

  });

  vm.runInContext(
    fs.readFileSync(file, 'utf8'),
    context
  );

  context.module.exports({

    app,

    supabase,

    ...authContext,

    env,

    notificationService

  });

  // =======================================================
  // 13. SYNTHETIC AUTHENTICATION TOKEN
  // =======================================================

  const token = (

    role = 'graphic_designer',

    id = role === 'customer' ? C : S,

    extra = {}

  ) => jwt.sign(

    {
      id,
      role,
      ...extra
    },

    env.JWT_SECRET,

    {

      algorithm: 'HS256',

      ...(
        extra.exp
          ? {}
          : { expiresIn: '1h' }
      )

    }

  );

  // =======================================================
  // 14. EXECUTE REGISTERED ROUTE
  // =======================================================

  async function call(

    key,

    {

      bearer = token(),

      params = {
        id: R
      },

      query = {},

      body = {},

      guard = false

    } = {}

  ) {

    const handlers = routes.get(key);

    if (!handlers) {

      throw Error(
        'Unregistered fixture route'
      );

    }

    const method = key.split(' ')[0];

    const route = key
      .slice(method.length + 1)
      .replace(':id', params.id);

    const req = {

      method,

      path: route,

      headers: bearer

        ? {
            authorization: `Bearer ${bearer}`
          }

        : {},

      params,

      query,

      body

    };

    const res = {

      code: 200,

      headers: {},

      set(key, value) {

        this.headers[key] = value;

        return this;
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

    const stack = guard

      ? [
          authContext.jcnMainLocalSafetyGuard,
          ...handlers
        ]

      : handlers;

    async function next(index = 0) {

      return stack[index]?.(
        req,
        res,
        () => next(index + 1)
      );

    }

    await next();

    return res;
  }

  // =======================================================
  // 15. RETURN TEST HARNESS
  // =======================================================

  return {

    app,

    routes,

    supabase,

    auth: authContext,

    env,

    state,

    call,

    token,

    notificationService

  };
}

// =========================================================
// 16. EXPORTS
// =========================================================

module.exports = {

  harness,

  fixture,

  C,

  D,

  R,

  S,

  P

};
