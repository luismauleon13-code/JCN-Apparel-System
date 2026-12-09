
'use strict';

/* =========================================================
   JCN STUDIO V2 — REVIEW WIRING REGRESSION TESTS
   Phase 3: Staging and Main-Local

   Database and Storage are fully mocked.
   No network requests or actual database writes.
========================================================= */

const assert = require('node:assert/strict');
const test = require('node:test');
const { createHash } = require('node:crypto');
const { PNG } = require('pngjs');

const {
  createStudioV2ReviewWiring,
  checkStagingEnvironment
} = require('../backend/services/jcn-studio-v2-review-wiring');

// =========================================================
// 01. IDENTITIES AND CONFIGURATION
// =========================================================

const CUSTOMER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PRODUCT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DRAFT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const REQUEST = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const STAGING_URL =
  'https://zyjjnskkwiittzrjlode.supabase.co';

const MAIN_URL =
  'https://wxnhqntrydzzwzwrqghk.supabase.co';

const env = {
  NODE_ENV: 'test',
  SUPABASE_URL: STAGING_URL,
  JCN_STUDIO_V2_STAGING_SUPABASE_URL: STAGING_URL,
  JCN_STUDIO_V2_ATOMIC_STORE_ENABLED: 'true',
  JCN_STUDIO_V2_REVIEW_ENV: 'staging',
  JCN_CUSTOM_PRODUCT_IDS: PRODUCT
};

const mainLocalEnv = {
  ...env,
  NODE_ENV: 'development',
  SUPABASE_URL: MAIN_URL,
  JCN_STUDIO_V2_REVIEW_ENV: 'main-local',
  JCN_STUDIO_V2_MAIN_LOCAL_ENABLED: 'true',
  JCN_STUDIO_V2_MAIN_SUPABASE_URL: MAIN_URL
};

// =========================================================
// 02. VALID ARTWORK AND SELECTION FIXTURES
// =========================================================

const artworkPath =
  `${CUSTOMER}/${DRAFT}/1/art-sample.png`;

function createValidPng() {
  const image = new PNG({ width: 2, height: 2 });

  for (let i = 0; i < image.data.length; i += 4) {
    image.data[i] = 255;
    image.data[i + 1] = 200;
    image.data[i + 2] = 50;
    image.data[i + 3] = 255;
  }

  return PNG.sync.write(image);
}

const validPngBytes = createValidPng();

function hashArtwork(bytes) {
  return createHash('sha256')
    .update(bytes)
    .digest('hex');
}

const sha256 = hashArtwork(validPngBytes);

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
// 03. FAKE DATABASE AND STORAGE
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
    : (artworkBytes ?? validPngBytes);

  const resolvedManifestHash = manifestHash ?? sha256;

  const supabase = {
    from(table) {
      return {
        select() {
          return {
            eq(column, id) {
              return {
                async maybeSingle() {
                  return {
                    data: data[table]?.id === id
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

    async rpc(name, args) {
      rpcCalls.push({ name, args });

      if (name === 'jcn_studio_v2_manifest_read_v1') {
        return {
          data: {
            found: manifestFound,
            assets: manifestFound
              ? [{
                  path: artworkPath,
                  sha256: resolvedManifestHash
                }]
              : []
          },
          error: null
        };
      }

      if (name === 'jcn_studio_v2_review_submit_once_v1') {
        if (failSubmission) {
          return {
            data: null,
            error: { message: 'fixture denied' }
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

      return {
        data: { committed: true },
        error: null
      };
    },

    storage: {
      from(bucket) {
        assert.equal(bucket, 'jcn-design-previews');

        return {
          async download(requestedPath) {
            downloads.push(requestedPath);
            assert.equal(requestedPath, artworkPath);

            return {
              data: {
                async arrayBuffer() {
                  return Buffer.from(resolvedArtworkBytes);
                }
              },
              error: null
            };
          },

          async upload() {
            return {
              error: {
                message: 'Fixture disallows uploads'
              }
            };
          },

          async remove() {
            return { error: null };
          }
        };
      }
    }
  };

  return { rpcCalls, downloads, supabase };
}

// =========================================================
// 04. STAGING GUARD — NEGATIVE TESTS
// =========================================================

test('rejects invalid staging configurations', () => {
  const forbiddenConfigs = [
    { JCN_STUDIO_V2_ATOMIC_STORE_ENABLED: 'false' },
    { JCN_STUDIO_V2_REVIEW_ENV: 'production' },
    { SUPABASE_URL: MAIN_URL },
    { JCN_STUDIO_V2_STAGING_SUPABASE_URL: '' },
    { NODE_ENV: 'production' },
    { VERCEL_ENV: 'preview' },
    { VERCEL_TARGET_ENV: 'production' }
  ];

  for (const changes of forbiddenConfigs) {
    assert.throws(
      () => checkStagingEnvironment({
        ...env,
        ...changes
      }),
      /Studio V2|verification failed/i
    );
  }
});

// =========================================================
// 05. MAIN-LOCAL GUARD — POSITIVE AND NEGATIVE TESTS
// =========================================================

test('accepts verified main-local configuration', () => {
  assert.equal(
    checkStagingEnvironment(mainLocalEnv),
    'main-local'
  );
});

test('rejects unauthorized main-local configurations', () => {
  const invalidConfigs = [
    { NODE_ENV: 'production' },
    { NODE_ENV: 'test' },
    { VERCEL_ENV: 'preview' },
    { VERCEL_ENV: 'production' },
    { VERCEL_TARGET_ENV: 'preview' },
    { JCN_STUDIO_V2_MAIN_LOCAL_ENABLED: 'false' },
    { JCN_STUDIO_V2_ATOMIC_STORE_ENABLED: 'false' },
    { SUPABASE_URL: STAGING_URL },
    { JCN_STUDIO_V2_MAIN_SUPABASE_URL: STAGING_URL },
    { JCN_STUDIO_V2_REVIEW_ENV: 'staging' }
  ];

  for (const changes of invalidConfigs) {
    assert.throws(
      () => checkStagingEnvironment({
        ...mainLocalEnv,
        ...changes
      }),
      /Studio V2|verification failed/i
    );
  }
});

// =========================================================
// 06. WIRING DOES NOT MOUNT ROUTES OR CALL RPC
// =========================================================

test('does not mount routes or make RPCs when created', () => {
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

  assert.equal(Object.hasOwn(wiring, 'app'), false);
  assert.equal(db.rpcCalls.length, 0);
});

// =========================================================
// 07. SUPABASE CAPABILITY VALIDATION
// =========================================================

test('requires trusted Supabase storage and RPC capabilities', () => {
  assert.throws(
    () => createStudioV2ReviewWiring({
      supabase: {
        from() {},
        rpc() {}
      },
      env
    }),
    TypeError
  );
});

// =========================================================
// 08. MISSING MANIFEST
// =========================================================

test('refuses submission without a server-owned manifest', async () => {
  const db = fakeDb({ manifestFound: false });

  const { repository } = createStudioV2ReviewWiring({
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
    db.rpcCalls.some(call =>
      call.name === 'jcn_studio_v2_review_submit_once_v1'
    ),
    false
  );

  assert.equal(db.downloads.length, 0);
});

// =========================================================
// 09. INVALID ARTWORK
// =========================================================

test('rejects invalid artwork before persistence', async () => {
  const db = fakeDb({ invalidBytes: true });

  const { repository } = createStudioV2ReviewWiring({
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
    db.rpcCalls.some(call =>
      call.name === 'jcn_studio_v2_review_submit_once_v1'
    ),
    false
  );
});

// =========================================================
// 10. CORRUPTED PNG
// =========================================================

test('rejects corrupted PNG before persistence', async () => {
  const corrupted = Buffer.from(validPngBytes);
  corrupted[corrupted.length - 8] ^= 0xff;

  const db = fakeDb({
    artworkBytes: corrupted
  });

  const { repository } = createStudioV2ReviewWiring({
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
    db.rpcCalls.some(call =>
      call.name === 'jcn_studio_v2_review_submit_once_v1'
    ),
    false
  );
});

// =========================================================
// 11. CHECKSUM VALIDATION
// =========================================================

test('rejects mismatched artwork checksum', async () => {
  const db = fakeDb({
    manifestHash: '0'.repeat(64)
  });

  const { repository } = createStudioV2ReviewWiring({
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
    db.rpcCalls.some(call =>
      call.name === 'jcn_studio_v2_review_submit_once_v1'
    ),
    false
  );
});

// =========================================================
// 12. PRODUCT ALLOWLIST
// =========================================================

test('blocks non-allowlisted garments before RPC', async () => {
  const db = fakeDb();

  const { repository } = createStudioV2ReviewWiring({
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

  assert.equal(db.rpcCalls.length, 0);
});

// =========================================================
// 13. CUSTOMER OWNERSHIP
// =========================================================

test('blocks mismatched customer before RPC', async () => {
  const db = fakeDb();

  const { repository } = createStudioV2ReviewWiring({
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

  assert.equal(db.rpcCalls.length, 0);
});

// =========================================================
// 14. SUCCESSFUL DESIGNER REVIEW
// =========================================================

test('verified artwork submits through staging atomic RPC', async () => {
  const db = fakeDb();

  const { repository } = createStudioV2ReviewWiring({
    supabase: db.supabase,
    env
  });

  const result = await repository.createSubmission({
    customerId: CUSTOMER,
    selection
  });

  assert.deepEqual(result, {
    id: REQUEST,
    status: 'Submitted'
  });

  assert.deepEqual(
    db.rpcCalls.map(call => call.name),
    [
      'jcn_studio_v2_manifest_read_v1',
      'jcn_studio_v2_review_submit_once_v1'
    ]
  );

  const payload = db.rpcCalls[1].args.p_payload;

  assert.deepEqual(
    payload.design_data.artwork_paths,
    [artworkPath]
  );

  assert.equal(payload.design_data.total_quantity, 2);
  assert.equal(payload.status, 'Submitted');
  assert.equal(Object.hasOwn(payload, 'price'), false);
  assert.deepEqual(db.downloads, [artworkPath]);
});

// =========================================================
// 15. REJECTED SUBMISSION
// =========================================================

test('rejected submission RPC never reports success', async () => {
  const db = fakeDb({ failSubmission: true });

  const { repository } = createStudioV2ReviewWiring({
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
});

// =========================================================
// 16. MAIN-LOCAL MOCKED REVIEW SUBMISSION
// =========================================================

test('main-local verified artwork uses atomic review RPC', async () => {
  const db = fakeDb();

  const { repository } = createStudioV2ReviewWiring({
    supabase: db.supabase,
    env: mainLocalEnv
  });

  const result = await repository.createSubmission({
    customerId: CUSTOMER,
    selection
  });

  assert.deepEqual(result, {
    id: REQUEST,
    status: 'Submitted'
  });

  assert.deepEqual(
    db.rpcCalls.map(call => call.name),
    [
      'jcn_studio_v2_manifest_read_v1',
      'jcn_studio_v2_review_submit_once_v1'
    ]
  );
});

/* =========================================================
   END — REVIEW WIRING TESTS
========================================================= */
