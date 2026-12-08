
'use strict';

/* =========================================================
   JCN PERSONAL FIT STUDIO V2
   REVIEW WIRING REGRESSION TESTS

   Phase 1H.3D — Secure Review Integration

   Coverage:
   - Staging environment isolation
   - Trusted Supabase dependencies
   - No automatic route mounting
   - Server-owned artwork manifest
   - Customer ownership validation
   - Product allowlist enforcement
   - Complete PNG image validation
   - SHA-256 checksum verification
   - Successful Designer Review submission
   - Rejected submission RPC

   All database and storage operations are mocked.
   No live Supabase calls.
========================================================= */

// =========================================================
// 01. IMPORTS
// =========================================================

const assert = require('node:assert/strict');
const test = require('node:test');

const { createHash } = require('node:crypto');
const { PNG } = require('pngjs');

const {
  createStudioV2ReviewWiring,
  checkStagingEnvironment
} = require(
  '../backend/services/jcn-studio-v2-review-wiring'
);

// =========================================================
// 02. TEST IDENTITIES
// =========================================================

const CUSTOMER =
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const PRODUCT =
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const DRAFT =
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const REQUEST =
  'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

// =========================================================
// 03. ISOLATED STAGING CONFIGURATION
// =========================================================

const origin =
  'https://isolated-staging-fixture.supabase.co';

const env = {
  NODE_ENV: 'test',

  SUPABASE_URL: origin,

  JCN_STUDIO_V2_STAGING_SUPABASE_URL: origin,

  JCN_STUDIO_V2_ATOMIC_STORE_ENABLED: 'true',

  JCN_STUDIO_V2_REVIEW_ENV: 'staging',

  JCN_CUSTOM_PRODUCT_IDS: PRODUCT
};

// =========================================================
// 04. PRIVATE ARTWORK PATH
// =========================================================

const path =
  `${CUSTOMER}/${DRAFT}/1/art-sample.png`;

// =========================================================
// 05. GENERATE A COMPLETE VALID PNG
// =========================================================

function createValidPng() {
  const image = new PNG({
    width: 2,
    height: 2
  });

  for (
    let index = 0;
    index < image.data.length;
    index += 4
  ) {
    image.data[index] = 255;
    image.data[index + 1] = 200;
    image.data[index + 2] = 50;
    image.data[index + 3] = 255;
  }

  return PNG.sync.write(image);
}

const validPngBytes = createValidPng();

// =========================================================
// 06. ARTWORK HASHING
// =========================================================

function hashArtwork(bytes) {
  return createHash('sha256')
    .update(bytes)
    .digest('hex');
}

const sha256 = hashArtwork(validPngBytes);

// =========================================================
// 07. CUSTOMER DESIGN SELECTION
// =========================================================

const selection = {
  source: 'studio-v2',

  product_id: PRODUCT,

  local_draft: {
    id: DRAFT,
    revision: 1
  },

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

  total_quantity: 2
};

// =========================================================
// 08. MOCK SUPABASE DATABASE AND STORAGE
// =========================================================

function fakeDb({
  manifestFound = true,
  failSubmission = false,
  invalidBytes = false,
  artworkBytes = null,
  manifestHash = null
} = {}) {
  const rpcCalls = [];
  const downloads = [];

  const data = {
    customer_users: {
      id: CUSTOMER,
      full_name: 'Customer Fixture',
      email: 'fixture@example.test',
      status: 'active'
    },

    products: {
      id: PRODUCT,
      category: 'T-Shirt',
      colors: ['White'],

      sizes: [
        {
          size: 'M',
          qty: 10
        }
      ],

      price: 249
    }
  };

  const resolvedArtworkBytes = invalidBytes
    ? Buffer.alloc(0)
    : artworkBytes ?? validPngBytes;

  const resolvedManifestHash =
    manifestHash ?? sha256;

  const supabase = {
    // -----------------------------------------------------
    // MOCK DATABASE QUERIES
    // -----------------------------------------------------

    from(table) {
      return {
        select() {
          return {
            eq(column, id) {
              return {
                async maybeSingle() {
                  return {
                    data:
                      data[table]?.id === id
                        ? data[table]
                        : null,

                    error: null
                  };
                }
              };
            }
          };
        }
      };
    },

    // -----------------------------------------------------
    // MOCK ATOMIC RPC FUNCTIONS
    // -----------------------------------------------------

    async rpc(name, args) {
      rpcCalls.push({
        name,
        args
      });

      if (
        name ===
        'jcn_studio_v2_manifest_read_v1'
      ) {
        return {
          data: {
            found: manifestFound,

            assets: manifestFound
              ? [
                  {
                    path,
                    sha256: resolvedManifestHash
                  }
                ]
              : []
          },

          error: null
        };
      }

      if (
        name ===
        'jcn_studio_v2_review_submit_once_v1'
      ) {
        if (failSubmission) {
          return {
            data: null,

            error: {
              message: 'fixture denied'
            }
          };
        }

        return {
          data: {
            id: REQUEST,
            user_id: CUSTOMER,
            status: 'Submitted'
          },

          error: null
        };
      }

      // Manifest commit RPC fixture.
      return {
        data: {
          committed: true
        },

        error: null
      };
    },

    // -----------------------------------------------------
    // MOCK PRIVATE SUPABASE STORAGE
    // -----------------------------------------------------

    storage: {
      from(bucket) {
        assert.equal(
          bucket,
          'jcn-design-previews'
        );

        return {
          async download(requestedPath) {
            downloads.push(requestedPath);

            assert.equal(
              requestedPath,
              path
            );

            return {
              data: {
                async arrayBuffer() {
                  return Buffer.from(
                    resolvedArtworkBytes
                  );
                }
              },

              error: null
            };
          },

          async upload() {
            return {
              error: {
                message:
                  'Fixture disallows artwork uploads'
              }
            };
          },

          async remove() {
            return {
              error: null
            };
          }
        };
      }
    }
  };

  return {
    rpcCalls,
    downloads,
    supabase
  };
}

// =========================================================
// 09. STAGING ENVIRONMENT SECURITY
// =========================================================

test(
  'refuses missing staging flags and incorrect pinned URL',
  () => {
    const forbiddenConfigs = [
      {
        JCN_STUDIO_V2_ATOMIC_STORE_ENABLED:
          'false'
      },

      {
        JCN_STUDIO_V2_REVIEW_ENV:
          'production'
      },

      {
        SUPABASE_URL:
          'https://other.supabase.co'
      },

      {
        JCN_STUDIO_V2_STAGING_SUPABASE_URL:
          ''
      },

      {
        NODE_ENV: 'production'
      },

      {
        VERCEL_ENV: 'preview'
      }
    ];

    for (const changes of forbiddenConfigs) {
      assert.throws(
        () =>
          checkStagingEnvironment({
            ...env,
            ...changes
          }),

        /staging Supabase origin/i
      );
    }
  }
);

// =========================================================
// 10. NO AUTOMATIC ROUTE MOUNTING
// =========================================================

test(
  'does not mount routes or make RPCs when created',
  () => {
    const db = fakeDb();

    const wiring = createStudioV2ReviewWiring({
      supabase: db.supabase,
      env
    });

    assert.equal(
      typeof wiring.repository.createSubmission,
      'function'
    );

    assert.equal(
      typeof wiring.uploadArtwork,
      'function'
    );

    assert.equal(
      Object.hasOwn(wiring, 'app'),
      false
    );

    assert.equal(
      db.rpcCalls.length,
      0
    );
  }
);

// =========================================================
// 11. TRUSTED SUPABASE CAPABILITIES
// =========================================================

test(
  'requires trusted Supabase storage and RPC capabilities',
  () => {
    assert.throws(
      () =>
        createStudioV2ReviewWiring({
          supabase: {
            from() {},
            rpc() {}
          },

          env
        }),

      TypeError
    );
  }
);

// =========================================================
// 12. MISSING ARTWORK MANIFEST
// =========================================================

test(
  'refuses submission without a server-owned manifest',
  async () => {
    const db = fakeDb({
      manifestFound: false
    });

    const { repository } =
      createStudioV2ReviewWiring({
        supabase: db.supabase,
        env
      });

    await assert.rejects(
      repository.createSubmission({
        customerId: CUSTOMER,
        selection
      }),

      /manifest/i
    );

    assert.equal(
      db.rpcCalls.some(
        call =>
          call.name ===
          'jcn_studio_v2_review_submit_once_v1'
      ),
      false
    );

    assert.equal(
      db.downloads.length,
      0
    );
  }
);

// =========================================================
// 13. INVALID ARTWORK BYTES
// =========================================================

test(
  'refuses invalid artwork bytes and never persists designer review',
  async () => {
    const db = fakeDb({
      invalidBytes: true
    });

    const { repository } =
      createStudioV2ReviewWiring({
        supabase: db.supabase,
        env
      });

    await assert.rejects(
      repository.createSubmission({
        customerId: CUSTOMER,
        selection
      }),

      /Artwork file is invalid/i
    );

    assert.equal(
      db.rpcCalls.some(
        call =>
          call.name ===
          'jcn_studio_v2_review_submit_once_v1'
      ),
      false
    );
  }
);

// =========================================================
// 14. CORRUPTED PNG ARTWORK
// =========================================================

test(
  'rejects corrupted PNG before designer review persistence',
  async () => {
    const corrupted = Buffer.from(
      validPngBytes
    );

    corrupted[
      corrupted.length - 8
    ] ^= 0xff;

    const db = fakeDb({
      artworkBytes: corrupted
    });

    const { repository } =
      createStudioV2ReviewWiring({
        supabase: db.supabase,
        env
      });

    await assert.rejects(
      repository.createSubmission({
        customerId: CUSTOMER,
        selection
      }),

      /Artwork file is invalid/i
    );

    assert.equal(
      db.rpcCalls.some(
        call =>
          call.name ===
          'jcn_studio_v2_review_submit_once_v1'
      ),
      false
    );
  }
);

// =========================================================
// 15. ARTWORK CHECKSUM MISMATCH
// =========================================================

test(
  'rejects mismatched artwork checksum before designer review',
  async () => {
    const db = fakeDb({
      manifestHash: '0'.repeat(64)
    });

    const { repository } =
      createStudioV2ReviewWiring({
        supabase: db.supabase,
        env
      });

    await assert.rejects(
      repository.createSubmission({
        customerId: CUSTOMER,
        selection
      }),

      /checksum mismatch/i
    );

    assert.equal(
      db.rpcCalls.some(
        call =>
          call.name ===
          'jcn_studio_v2_review_submit_once_v1'
      ),
      false
    );
  }
);

// =========================================================
// 16. PRODUCT ALLOWLIST
// =========================================================

test(
  'blocks non-allowlisted garments before artwork and RPC',
  async () => {
    const db = fakeDb();

    const { repository } =
      createStudioV2ReviewWiring({
        supabase: db.supabase,

        env: {
          ...env,
          JCN_CUSTOM_PRODUCT_IDS: ''
        }
      });

    await assert.rejects(
      repository.createSubmission({
        customerId: CUSTOMER,
        selection
      }),

      /not enabled/i
    );

    assert.equal(
      db.rpcCalls.length,
      0
    );
  }
);

// =========================================================
// 17. CROSS-ACCOUNT OWNERSHIP
// =========================================================

test(
  'blocks mismatched account before any RPC',
  async () => {
    const db = fakeDb();

    const { repository } =
      createStudioV2ReviewWiring({
        supabase: db.supabase,
        env
      });

    await assert.rejects(
      repository.createSubmission({
        customerId: PRODUCT,
        selection
      }),

      /Active customer/i
    );

    assert.equal(
      db.rpcCalls.length,
      0
    );
  }
);

// =========================================================
// 18. SUCCESSFUL DESIGNER REVIEW SUBMISSION
// =========================================================

test(
  'valid verified artwork proceeds to staging idempotent submission RPC',
  async () => {
    const db = fakeDb();

    const { repository } =
      createStudioV2ReviewWiring({
        supabase: db.supabase,
        env
      });

    const result =
      await repository.createSubmission({
        customerId: CUSTOMER,
        selection
      });

    assert.deepEqual(
      result,
      {
        id: REQUEST,
        status: 'Submitted'
      }
    );

    assert.deepEqual(
      db.rpcCalls.map(call => call.name),
      [
        'jcn_studio_v2_manifest_read_v1',
        'jcn_studio_v2_review_submit_once_v1'
      ]
    );

    const payload =
      db.rpcCalls[1].args.p_payload;

    assert.deepEqual(
      payload.design_data.artwork_paths,
      [path]
    );

    assert.equal(
      payload.design_data.total_quantity,
      2
    );

    assert.equal(
      payload.status,
      'Submitted'
    );

    assert.equal(
      Object.hasOwn(payload, 'price'),
      false
    );

    assert.deepEqual(
      db.downloads,
      [path]
    );
  }
);

// =========================================================
// 19. REJECTED DESIGNER REVIEW RPC
// =========================================================

test(
  'rejected submission RPC fails without success response',
  async () => {
    const db = fakeDb({
      failSubmission: true
    });

    const { repository } =
      createStudioV2ReviewWiring({
        supabase: db.supabase,
        env
      });

    await assert.rejects(
      repository.createSubmission({
        customerId: CUSTOMER,
        selection
      }),

      /persistence/i
    );

    assert.deepEqual(
      db.rpcCalls.map(call => call.name),
      [
        'jcn_studio_v2_manifest_read_v1',
        'jcn_studio_v2_review_submit_once_v1'
      ]
    );
  }
);

/* =========================================================
   END OF JCN STUDIO V2 REVIEW WIRING TESTS
========================================================= */
