
'use strict';

/* =========================================================
   JCN PERSONAL FIT STUDIO V2
   ARTWORK UPLOAD REGRESSION TESTS

   PHASE 1H.3D — MANIFEST RETRY RECONCILIATION

   COVERAGE:
   01. Successful private artwork upload
   02. SHA-256 checksum
   03. Invalid customer identity
   04. Invalid draft identity
   05. Invalid revision
   06. Artwork count limits
   07. Invalid and oversized artwork
   08. Corrupted PNG
   09. Truncated PNG
   10. Missing atomic manifest store
   11. Storage upload failure
   12. Multiple artwork upload failure
   13. Unconfirmed manifest preservation
   14. Manifest persistence exception
   15. Cleanup failure
   16. Invalid storage bucket
   17. Identical retry
   18. Conflicting retry
   19. Lost RPC response reconciliation
   20. Conflicting committed manifest
   21. Manifest lookup failure
   22. Unknown commit outcome

   TEST ENVIRONMENT:
   - Node.js built-in test runner
   - Mock Supabase Storage
   - Mock atomic manifest store
   - No actual database writes
   - No live Supabase requests
========================================================= */

// =========================================================
// 01. IMPORTS
// =========================================================

const test = require('node:test');
const assert = require('node:assert/strict');

const { createHash } = require('node:crypto');
const { PNG } = require('pngjs');

const {
  createArtworkUploadService,
  ArtworkUploadError,
  validPng
} = require(
  '../backend/services/jcn-studio-v2-artwork-upload'
);

// =========================================================
// 02. TEST CONSTANTS
// =========================================================

const customerId =
  'aeb35d5b-e64a-4c98-9e07-d602d6a399e5';

const draftId =
  'f3d26fcf-ed84-4885-96dd-9e516f917288';

const BUCKET = 'jcn-design-previews';

const REVISION = 1;

// =========================================================
// 03. VALID PNG TEST FIXTURE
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

const png = createValidPng();

// =========================================================
// 04. SHA-256 HELPER
// =========================================================

function artworkHash(bytes) {
  return createHash('sha256')
    .update(bytes)
    .digest('hex');
}

// =========================================================
// 05. CREATE ARTWORK UPLOAD INPUT
// =========================================================

function input(
  assets = [
    {
      bytes: Buffer.from(png)
    }
  ]
) {
  return {
    customerId,
    draftId,
    revision: REVISION,
    assets
  };
}

// =========================================================
// 06. CREATE EXISTING COMMITTED MANIFEST
// =========================================================

function committedManifest(hashes) {
  return {
    customerId,
    draftId,
    revision: REVISION,

    assets: hashes.map(
      (sha256, index) => ({
        path:
          `${customerId}/${draftId}/${REVISION}/` +
          `art-existing-${index}.png`,

        sha256
      })
    )
  };
}

// =========================================================
// 07. MOCK STORAGE AND ATOMIC MANIFEST STORE
// =========================================================

function fixture({
  uploadError = null,
  failUploadAt = null,

  committed = true,
  manifestError = null,
  removeError = null,

  existingManifest = null,
  reconciledManifest = null,
  lookupError = null
} = {}) {
  const calls = {
    uploads: [],
    removals: [],
    manifests: [],
    lookups: []
  };

  let manifestCommitAttempted = false;

  // -------------------------------------------------------
  // MOCK SUPABASE STORAGE
  // -------------------------------------------------------

  const storage = {
    from(bucket) {
      assert.equal(bucket, BUCKET);

      return {
        async upload(path, bytes, options) {
          calls.uploads.push({
            path,
            bytes,
            options
          });

          const shouldFail =
            uploadError &&
            (
              failUploadAt === null ||
              calls.uploads.length === failUploadAt
            );

          if (shouldFail) {
            return {
              error: uploadError
            };
          }

          return {
            data: { path },
            error: null
          };
        },

        async remove(paths) {
          calls.removals.push([...paths]);

          if (removeError) {
            throw removeError;
          }

          return {
            error: null
          };
        }
      };
    }
  };

  // -------------------------------------------------------
  // MOCK ATOMIC MANIFEST PERSISTENCE
  // -------------------------------------------------------

  const manifestStore = {
    async saveIfAbsent(manifest) {
      manifestCommitAttempted = true;

      calls.manifests.push(manifest);

      if (manifestError) {
        throw manifestError;
      }

      return {
        committed
      };
    }
  };

  // -------------------------------------------------------
  // MOCK TRUSTED MANIFEST LOOKUP
  // -------------------------------------------------------

  const lookupManifest = async identity => {
    calls.lookups.push(identity);

    if (lookupError) {
      throw lookupError;
    }

    const candidate = manifestCommitAttempted
      ? reconciledManifest
      : existingManifest;

    // IMPORTANT:
    // Reconciliation test fixtures may be functions.
    // Evaluate them rather than returning the function.

    return typeof candidate === 'function'
      ? candidate(calls)
      : candidate;
  };

  // -------------------------------------------------------
  // CREATE UPLOAD SERVICE
  // -------------------------------------------------------

  const upload = createArtworkUploadService({
    storage,
    manifestStore,
    lookupManifest
  });

  return {
    calls,
    storage,
    manifestStore,
    lookupManifest,
    upload
  };
}

// =========================================================
// 08. SUCCESSFUL PRIVATE ARTWORK UPLOAD
// =========================================================

test(
  'uploads valid private artwork and stores a server-owned manifest',
  async () => {
    const f = fixture();

    const result = await f.upload(input());

    assert.deepEqual(result, {
      uploaded: true,
      draftId,
      revision: REVISION,
      count: 1
    });

    assert.equal(f.calls.uploads.length, 1);
    assert.equal(f.calls.manifests.length, 1);

    const uploaded = f.calls.uploads[0];

    assert.match(
      uploaded.path,
      new RegExp(
        `^${customerId}/${draftId}/1/art-[a-f0-9-]+\\.png$`
      )
    );

    assert.deepEqual(uploaded.options, {
      contentType: 'image/png',
      upsert: false
    });

    assert.deepEqual(
      uploaded.bytes,
      png
    );

    const manifest = f.calls.manifests[0];

    assert.equal(
      manifest.customerId,
      customerId
    );

    assert.equal(
      manifest.draftId,
      draftId
    );

    assert.equal(
      manifest.revision,
      REVISION
    );

    assert.equal(
      manifest.assets[0].path,
      uploaded.path
    );

    assert.equal(f.calls.removals.length, 0);
  }
);

// =========================================================
// 09. SHA-256 MANIFEST INTEGRITY
// =========================================================

test(
  'stores the correct SHA-256 checksum',
  async () => {
    const f = fixture();

    await f.upload(input());

    const expectedHash = artworkHash(png);

    const actualHash =
      f.calls.manifests[0].assets[0].sha256;

    assert.equal(actualHash, expectedHash);

    assert.match(
      actualHash,
      /^[a-f0-9]{64}$/
    );
  }
);

// =========================================================
// 10. INVALID CUSTOMER IDENTITY
// =========================================================

test(
  'rejects invalid customer identity without uploading',
  async () => {
    const f = fixture();

    await assert.rejects(
      f.upload({
        ...input(),
        customerId: 'stranger'
      }),
      /identity/i
    );

    assert.equal(f.calls.uploads.length, 0);
    assert.equal(f.calls.manifests.length, 0);
    assert.equal(f.calls.lookups.length, 0);
  }
);

// =========================================================
// 11. INVALID DRAFT IDENTITY
// =========================================================

test(
  'rejects invalid draft identity without uploading',
  async () => {
    const f = fixture();

    await assert.rejects(
      f.upload({
        ...input(),
        draftId: 'not-a-valid-uuid'
      }),
      /identity/i
    );

    assert.equal(f.calls.uploads.length, 0);
    assert.equal(f.calls.lookups.length, 0);
  }
);

// =========================================================
// 12. INVALID DRAFT REVISION
// =========================================================

test(
  'rejects invalid revision before uploading',
  async () => {
    const f = fixture();

    await assert.rejects(
      f.upload({
        ...input(),
        revision: 0
      }),
      /identity/i
    );

    assert.equal(f.calls.uploads.length, 0);
  }
);

// =========================================================
// 13. ARTWORK COUNT VALIDATION
// =========================================================

test(
  'rejects empty and excessive artwork lists',
  async () => {
    const f = fixture();

    await assert.rejects(
      f.upload(input([])),
      /between 1 and 8/i
    );

    const excessive = Array.from(
      { length: 9 },
      () => ({
        bytes: Buffer.from(png)
      })
    );

    await assert.rejects(
      f.upload(input(excessive)),
      /between 1 and 8/i
    );

    assert.equal(f.calls.uploads.length, 0);
  }
);

// =========================================================
// 14. INVALID AND OVERSIZED PNG
// =========================================================

test(
  'rejects non-PNG and oversized files before storage upload',
  async () => {
    const f = fixture();

    await assert.rejects(
      f.upload(
        input([
          {
            bytes: Buffer.from('fake')
          }
        ])
      ),
      ArtworkUploadError
    );

    await assert.rejects(
      f.upload(
        input([
          {
            bytes: Buffer.alloc(
              5 * 1024 * 1024 + 1
            )
          }
        ])
      ),
      ArtworkUploadError
    );

    assert.equal(f.calls.uploads.length, 0);
    assert.equal(f.calls.manifests.length, 0);
  }
);

// =========================================================
// 15. CORRUPTED PNG VALIDATION
// =========================================================

test(
  'rejects a PNG with corrupted checksum',
  async () => {
    const f = fixture();

    const corrupted = Buffer.from(png);

    corrupted[corrupted.length - 8] ^= 0xff;

    assert.equal(validPng(corrupted), false);

    await assert.rejects(
      f.upload(
        input([
          {
            bytes: corrupted
          }
        ])
      ),
      /PNG/i
    );

    assert.equal(f.calls.uploads.length, 0);
  }
);

// =========================================================
// 16. TRUNCATED PNG VALIDATION
// =========================================================

test(
  'rejects a truncated PNG',
  async () => {
    const f = fixture();

    const truncated = png.subarray(
      0,
      png.length - 15
    );

    assert.equal(validPng(truncated), false);

    await assert.rejects(
      f.upload(
        input([
          {
            bytes: truncated
          }
        ])
      ),
      /PNG/i
    );

    assert.equal(f.calls.uploads.length, 0);
  }
);

// =========================================================
// 17. MISSING ATOMIC MANIFEST STORE
// =========================================================

test(
  'rejects missing atomic manifest persistence',
  () => {
    assert.throws(
      () =>
        createArtworkUploadService({
          storage: {
            from() {
              return {};
            }
          },

          lookupManifest: async () => null
        }),
      /atomic server-owned/i
    );
  }
);

// =========================================================
// 18. STORAGE UPLOAD FAILURE
// =========================================================

test(
  'fails closed when storage upload fails',
  async () => {
    const f = fixture({
      uploadError: new Error(
        'storage unavailable'
      )
    });

    await assert.rejects(
      f.upload(input()),
      /upload failed/i
    );

    assert.equal(f.calls.manifests.length, 0);

    // Storage response may be uncertain.
    // Cleanup is attempted before manifest persistence.

    assert.equal(f.calls.removals.length, 1);

    assert.equal(
      f.calls.removals[0][0],
      f.calls.uploads[0].path
    );
  }
);

// =========================================================
// 19. SECOND ARTWORK UPLOAD FAILURE
// =========================================================

test(
  'attempts cleanup when a second artwork upload fails',
  async () => {
    const f = fixture({
      uploadError: new Error(
        'second upload failed'
      ),

      failUploadAt: 2
    });

    await assert.rejects(
      f.upload(
        input([
          {
            bytes: Buffer.from(png)
          },
          {
            bytes: Buffer.from(png)
          }
        ])
      ),
      /upload failed/i
    );

    assert.equal(f.calls.uploads.length, 2);
    assert.equal(f.calls.manifests.length, 0);

    assert.equal(f.calls.removals.length, 1);

    assert.deepEqual(
      f.calls.removals[0],
      f.calls.uploads.map(
        upload => upload.path
      )
    );
  }
);

// =========================================================
// 20. UNCONFIRMED MANIFEST COMMIT
// =========================================================

test(
  'preserves uploaded artwork when manifest commit is unconfirmed',
  async t => {
    t.mock.method(console, 'error', () => {});

    const f = fixture({
      committed: false
    });

    await assert.rejects(
      f.upload(input()),
      /not confirmed/i
    );

    assert.equal(f.calls.uploads.length, 1);
    assert.equal(f.calls.manifests.length, 1);

    // A lost response may happen after a commit.
    // Never automatically delete these files.

    assert.equal(f.calls.removals.length, 0);
    assert.equal(f.calls.lookups.length, 2);
  }
);

// =========================================================
// 21. MANIFEST PERSISTENCE EXCEPTION
// =========================================================

test(
  'preserves artwork if manifest persistence throws',
  async t => {
    t.mock.method(console, 'error', () => {});

    const f = fixture({
      manifestError: new Error(
        'database connection lost'
      )
    });

    await assert.rejects(
      f.upload(input()),
      /not confirmed/i
    );

    assert.equal(f.calls.uploads.length, 1);
    assert.equal(f.calls.manifests.length, 1);
    assert.equal(f.calls.removals.length, 0);
  }
);

// =========================================================
// 22. CLEANUP FAILURE PROTECTION
// =========================================================

test(
  'still rejects upload when cleanup also fails',
  async t => {
    t.mock.method(console, 'error', () => {});

    const f = fixture({
      uploadError: new Error(
        'storage unavailable'
      ),

      removeError: new Error(
        'cleanup unavailable'
      )
    });

    await assert.rejects(
      f.upload(input()),
      /upload failed/i
    );

    assert.equal(f.calls.manifests.length, 0);
    assert.equal(f.calls.removals.length, 1);
  }
);

// =========================================================
// 23. INVALID PRIVATE STORAGE BUCKET
// =========================================================

test(
  'rejects unexpected artwork storage bucket',
  () => {
    const f = fixture();

    assert.throws(
      () =>
        createArtworkUploadService({
          storage: f.storage,
          manifestStore: f.manifestStore,

          // Required in Phase 1H.3D
          lookupManifest: f.lookupManifest,

          bucket: 'public-images'
        }),
      /Unexpected private artwork bucket/i
    );
  }
);

// =========================================================
// 24. IDENTICAL RETRY REUSES MANIFEST
// =========================================================

test(
  'reuses an identical committed manifest without uploading',
  async () => {
    const f = fixture({
      existingManifest: committedManifest([
        artworkHash(png)
      ])
    });

    const result = await f.upload(input());

    assert.equal(result.uploaded, true);
    assert.equal(result.count, 1);

    assert.equal(f.calls.uploads.length, 0);
    assert.equal(f.calls.manifests.length, 0);
    assert.equal(f.calls.lookups.length, 1);
  }
);

// =========================================================
// 25. CONFLICTING RETRY REJECTION
// =========================================================

test(
  'rejects conflicting artwork for the same revision',
  async () => {
    const f = fixture({
      existingManifest: committedManifest([
        '0'.repeat(64)
      ])
    });

    await assert.rejects(
      f.upload(input()),
      error =>
        error instanceof ArtworkUploadError &&
        error.statusCode === 409
    );

    assert.equal(f.calls.uploads.length, 0);
    assert.equal(f.calls.manifests.length, 0);
  }
);

// =========================================================
// 26. LOST RPC RESPONSE RECONCILIATION
// =========================================================

test(
  'reconciles a committed manifest after lost response',
  async () => {
    const f = fixture({
      manifestError: new Error(
        'RPC response lost'
      ),

      // A function-valued mock must be evaluated.
      reconciledManifest: () =>
        committedManifest([
          artworkHash(png)
        ])
    });

    const result = await f.upload(input());

    assert.equal(result.uploaded, true);
    assert.equal(result.count, 1);

    assert.equal(f.calls.uploads.length, 1);
    assert.equal(f.calls.manifests.length, 1);
    assert.equal(f.calls.lookups.length, 2);

    assert.equal(f.calls.removals.length, 0);
  }
);

// =========================================================
// 27. CONFLICT AFTER FAILED RPC
// =========================================================

test(
  'rejects different committed content after a failed RPC',
  async () => {
    const f = fixture({
      manifestError: new Error(
        'RPC conflict'
      ),

      reconciledManifest: committedManifest([
        'f'.repeat(64)
      ])
    });

    await assert.rejects(
      f.upload(input()),
      error =>
        error instanceof ArtworkUploadError &&
        error.statusCode === 409
    );

    assert.equal(f.calls.uploads.length, 1);
    assert.equal(f.calls.manifests.length, 1);

    // Never delete artwork after an uncertain commit.

    assert.equal(f.calls.removals.length, 0);
  }
);

// =========================================================
// 28. PREFLIGHT MANIFEST LOOKUP FAILURE
// =========================================================

test(
  'does not upload if preflight manifest lookup fails',
  async () => {
    const f = fixture({
      lookupError: new Error(
        'Database unavailable'
      )
    });

    await assert.rejects(
      f.upload(input()),
      error =>
        error instanceof ArtworkUploadError &&
        error.statusCode === 503
    );

    assert.equal(f.calls.uploads.length, 0);
    assert.equal(f.calls.manifests.length, 0);

    assert.equal(f.calls.lookups.length, 1);
  }
);

// =========================================================
// 29. UNKNOWN COMMIT OUTCOME
// =========================================================

test(
  'preserves artwork when commit outcome remains unknown',
  async t => {
    t.mock.method(console, 'error', () => {});

    const f = fixture({
      committed: false,
      reconciledManifest: null
    });

    await assert.rejects(
      f.upload(input()),
      /not confirmed/i
    );

    assert.equal(f.calls.uploads.length, 1);
    assert.equal(f.calls.manifests.length, 1);

    // No automatic deletion after uncertain commit.

    assert.equal(f.calls.removals.length, 0);
    assert.equal(f.calls.lookups.length, 2);
  }
);

/* =========================================================
   END — JCN STUDIO V2 ARTWORK UPLOAD TESTS
========================================================= */
