
'use strict';

/* =========================================================
   JCN STUDIO V2 — ATOMIC STORE TESTS
   Phase 3: Staging and Main-Local

   All RPC operations are mocked.
   No live Supabase access.
========================================================= */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const {
  makeAtomicStore,
  AtomicStoreError
} = require(
  '../backend/repositories/jcn-studio-v2-atomic-store'
);

// =========================================================
// 01. IDENTITIES
// =========================================================

const CUSTOMER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DRAFT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const REQUEST = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

// =========================================================
// 02. ENVIRONMENT FIXTURES
// =========================================================

const STAGING_URL =
  'https://zyjjnskkwiittzrjlode.supabase.co';

const MAIN_URL =
  'https://wxnhqntrydzzwzwrqghk.supabase.co';

const env = {
  NODE_ENV: 'test',
  SUPABASE_URL: STAGING_URL,
  JCN_STUDIO_V2_STAGING_SUPABASE_URL: STAGING_URL,
  JCN_STUDIO_V2_ATOMIC_STORE_ENABLED: 'true',
  JCN_STUDIO_V2_REVIEW_ENV: 'staging'
};

const mainLocalEnv = {
  NODE_ENV: 'development',
  SUPABASE_URL: MAIN_URL,
  JCN_STUDIO_V2_MAIN_SUPABASE_URL: MAIN_URL,
  JCN_STUDIO_V2_ATOMIC_STORE_ENABLED: 'true',
  JCN_STUDIO_V2_REVIEW_ENV: 'main-local',
  JCN_STUDIO_V2_MAIN_LOCAL_ENABLED: 'true'
};

// =========================================================
// 03. ARTWORK AND REVIEW FIXTURES
// =========================================================

const asset = {
  path: `${CUSTOMER}/${DRAFT}/1/art-good.png`,
  sha256: 'a'.repeat(64)
};

const payload = {
  user_id: CUSTOMER,
  status: 'Submitted',
  revision: 0,
  design_data: {
    source: 'studio-v2',
    local_draft: {
      id: DRAFT,
      revision: 1
    }
  }
};

// =========================================================
// 04. MOCK RPC CLIENT
// =========================================================

function fixture(returned, testEnv = env) {
  const calls = [];

  const supabase = {
    async rpc(name, args) {
      calls.push({ name, args });

      return {
        data: returned,
        error: null
      };
    }
  };

  return {
    store: makeAtomicStore({
      supabase,
      env: testEnv
    }),
    calls
  };
}

// =========================================================
// 05. STAGING SECURITY
// =========================================================

test('fails closed for invalid staging configurations', async () => {
  const invalidConfigs = [
    {},
    {
      ...env,
      JCN_STUDIO_V2_ATOMIC_STORE_ENABLED: 'false'
    },
    {
      ...env,
      NODE_ENV: 'production'
    },
    {
      ...env,
      VERCEL_ENV: 'preview'
    },
    {
      ...env,
      VERCEL_TARGET_ENV: 'production'
    },
    {
      ...env,
      SUPABASE_URL: MAIN_URL
    },
    {
      ...env,
      JCN_STUDIO_V2_STAGING_SUPABASE_URL: MAIN_URL
    },
    {
      ...env,
      JCN_STUDIO_V2_REVIEW_ENV: 'main-local'
    }
  ];

  for (const invalid of invalidConfigs) {
    let calls = 0;

    const store = makeAtomicStore({
      supabase: {
        rpc() {
          calls++;
          return { data: { committed: true } };
        }
      },
      env: invalid
    });

    await assert.rejects(
      store.manifestStore.saveIfAbsent({
        customerId: CUSTOMER,
        draftId: DRAFT,
        revision: 1,
        assets: [asset]
      }),
      AtomicStoreError
    );

    assert.equal(calls, 0);
  }
});

// =========================================================
// 06. MANIFEST COMMIT
// =========================================================

test('commits validated manifest using staging RPC', async () => {
  const { store, calls } = fixture({
    committed: true
  });

  const result = await store.manifestStore.saveIfAbsent({
    customerId: CUSTOMER,
    draftId: DRAFT,
    revision: 1,
    assets: [asset]
  });

  assert.deepEqual(result, { committed: true });

  assert.equal(
    calls[0].name,
    'jcn_studio_v2_manifest_commit_v1'
  );

  assert.deepEqual(calls[0].args.p_assets, [asset]);
});

// =========================================================
// 07. UNSAFE MANIFESTS
// =========================================================

test('rejects unsafe paths and duplicate artwork', async () => {
  const { store, calls } = fixture({
    committed: true
  });

  const invalidAssets = [
    [{ ...asset, path: '../bad.png' }],
    [asset, asset],
    [{ ...asset, sha256: 'bad' }]
  ];

  for (const assets of invalidAssets) {
    await assert.rejects(
      store.manifestStore.saveIfAbsent({
        customerId: CUSTOMER,
        draftId: DRAFT,
        revision: 1,
        assets
      }),
      AtomicStoreError
    );
  }

  assert.equal(calls.length, 0);
});

// =========================================================
// 08. MANIFEST READ
// =========================================================

test('reads manifest through trusted staging RPC', async () => {
  const { store, calls } = fixture({
    found: true,
    assets: [asset]
  });

  const result = await store.manifestStore.lookupManifest({
    customerId: CUSTOMER,
    draftId: DRAFT,
    revision: 1
  });

  assert.deepEqual(result, {
    customerId: CUSTOMER,
    draftId: DRAFT,
    revision: 1,
    assets: [asset]
  });

  assert.equal(
    calls[0].name,
    'jcn_studio_v2_manifest_read_v1'
  );
});

// =========================================================
// 09. RPC FAILURE
// =========================================================

test('rejects failed RPC responses', async () => {
  const store = makeAtomicStore({
    supabase: {
      rpc: async () => ({
        error: { message: 'denied' },
        data: null
      })
    },
    env
  });

  await assert.rejects(
    store.manifestStore.lookupManifest({
      customerId: CUSTOMER,
      draftId: DRAFT,
      revision: 1
    }),
    AtomicStoreError
  );

  await assert.rejects(
    store.persistOnce({
      customerId: CUSTOMER,
      draftId: DRAFT,
      draftRevision: 1,
      payload
    }),
    AtomicStoreError
  );
});

// =========================================================
// 10. IDEMPOTENT REVIEW SUBMISSION
// =========================================================

test('submits designer review through atomic RPC', async () => {
  const { store, calls } = fixture({
    id: REQUEST,
    user_id: CUSTOMER,
    status: 'Submitted'
  });

  const result = await store.persistOnce({
    customerId: CUSTOMER,
    draftId: DRAFT,
    draftRevision: 1,
    payload
  });

  assert.deepEqual(result, {
    id: REQUEST,
    user_id: CUSTOMER,
    status: 'Submitted'
  });

  assert.equal(
    calls[0].name,
    'jcn_studio_v2_review_submit_once_v1'
  );

  assert.equal(calls[0].args.p_draft_revision, 1);
});

// =========================================================
// 11. FORGED APPROVAL AND CROSS-ACCOUNT PROTECTION
// =========================================================

test('rejects forged approval and incorrect customer', async () => {
  const { store, calls } = fixture({
    id: REQUEST,
    user_id: CUSTOMER,
    status: 'Submitted'
  });

  await assert.rejects(
    store.persistOnce({
      customerId: CUSTOMER,
      draftId: DRAFT,
      draftRevision: 1,
      payload: {
        ...payload,
        status: 'Finalized'
      }
    }),
    AtomicStoreError
  );

  await assert.rejects(
    store.persistOnce({
      customerId: DRAFT,
      draftId: DRAFT,
      draftRevision: 1,
      payload
    }),
    AtomicStoreError
  );

  assert.equal(calls.length, 0);
});

// =========================================================
// 12. SQL SECURITY REGRESSION
// =========================================================

test('SQL migration preserves database safeguards', () => {
  const sql = fs.readFileSync(
    path.join(
      __dirname,
      '../sql/phase1f_staging_only.sql'
    ),
    'utf8'
  );

  assert.match(
    sql,
    /PRIMARY KEY \(customer_id, draft_id, draft_revision\)/
  );

  assert.match(sql, /ON CONFLICT DO NOTHING/);

  assert.match(
    sql,
    /REFERENCES public\.graphic_design_requests\(id\)/
  );

  assert.match(
    sql,
    /REVOKE ALL ON FUNCTION .* FROM PUBLIC, anon, authenticated/
  );

  assert.match(sql, /TO service_role/);

  assert.doesNotMatch(
    sql,
    /\b(?:INSERT INTO|UPDATE|DELETE FROM)\s+public\.(?:orders|payments|customer_users)\b/i
  );
});

// =========================================================
// 13. MAIN-LOCAL MANIFEST COMMIT
// =========================================================

test('main-local allows verified atomic manifest commit', async () => {
  const { store, calls } = fixture(
    { committed: true },
    mainLocalEnv
  );

  const result = await store.manifestStore.saveIfAbsent({
    customerId: CUSTOMER,
    draftId: DRAFT,
    revision: 1,
    assets: [asset]
  });

  assert.deepEqual(result, { committed: true });

  assert.equal(calls.length, 1);

  assert.equal(
    calls[0].name,
    'jcn_studio_v2_manifest_commit_v1'
  );
});

// =========================================================
// 14. MAIN-LOCAL REVIEW SUBMISSION
// =========================================================

test('main-local uses idempotent designer review RPC', async () => {
  const { store, calls } = fixture(
    {
      id: REQUEST,
      user_id: CUSTOMER,
      status: 'Submitted'
    },
    mainLocalEnv
  );

  const result = await store.persistOnce({
    customerId: CUSTOMER,
    draftId: DRAFT,
    draftRevision: 1,
    payload
  });

  assert.deepEqual(result, {
    id: REQUEST,
    user_id: CUSTOMER,
    status: 'Submitted'
  });

  assert.equal(
    calls[0].name,
    'jcn_studio_v2_review_submit_once_v1'
  );
});

// =========================================================
// 15. MAIN-LOCAL SECURITY
// =========================================================

test('main-local rejects unsafe environments before RPC', async () => {
  const invalidConfigs = [
    { NODE_ENV: 'production' },
    { NODE_ENV: 'test' },
    { VERCEL_ENV: 'preview' },
    { VERCEL_ENV: 'production' },
    { VERCEL_TARGET_ENV: 'production' },
    { JCN_STUDIO_V2_MAIN_LOCAL_ENABLED: 'false' },
    { JCN_STUDIO_V2_ATOMIC_STORE_ENABLED: 'false' },
    { SUPABASE_URL: STAGING_URL },
    { JCN_STUDIO_V2_MAIN_SUPABASE_URL: STAGING_URL }
  ];

  for (const changes of invalidConfigs) {
    let calls = 0;

    const store = makeAtomicStore({
      supabase: {
        rpc() {
          calls++;
          return { data: { committed: true } };
        }
      },
      env: {
        ...mainLocalEnv,
        ...changes
      }
    });

    await assert.rejects(
      store.manifestStore.saveIfAbsent({
        customerId: CUSTOMER,
        draftId: DRAFT,
        revision: 1,
        assets: [asset]
      }),
      AtomicStoreError
    );

    assert.equal(calls, 0);
  }
});

/* =========================================================
   END — ATOMIC STORE TESTS
========================================================= */
