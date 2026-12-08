
'use strict';

/* =========================================================
   JCN PERSONAL FIT STUDIO V2
   ARTWORK VERIFIER REGRESSION TESTS

   Phase 1H.3C

   Coverage:
   01. Trusted PNG and SHA-256 verification
   02. Missing manifest
   03. Cross-account manifest
   04. Invalid draft identity
   05. Path traversal and foreign prefixes
   06. Duplicate artwork paths
   07. Invalid and corrupted PNG
   08. SHA-256 mismatch
   09. Private storage failures
   10. File size restrictions
   11. Missing trusted dependencies
   12. Unexpected storage bucket

   All services are mocked.
   No real Supabase requests.
========================================================= */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createHash } = require('node:crypto');
const { PNG } = require('pngjs');

const {
  createArtworkVerifier,
  ArtworkVerificationError
} = require(
  '../backend/services/jcn-studio-v2-artwork-verifier'
);

// =========================================================
// 01. TEST CONSTANTS
// =========================================================

const customerId =
  '123e4567-e89b-42d3-a456-426614174000';

const draftId =
  '123e4567-e89b-42d3-a456-426614174001';

const revision = 1;

const BUCKET = 'jcn-design-previews';

const path =
  `${customerId}/${draftId}/${revision}/front.png`;

const selection = {
  local_draft: {
    id: draftId,
    revision
  }
};

// =========================================================
// 02. GENERATE A VALID PNG FILE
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
// 03. CHECKSUM HELPER
// =========================================================

function sha256(bytes) {
  return createHash('sha256')
    .update(bytes)
    .digest('hex');
}

const hash = sha256(png);

// =========================================================
// 04. TRUSTED MANIFEST FACTORY
// =========================================================

function createManifest(assets = [
  {
    path,
    sha256: hash
  }
]) {
  return {
    customerId,
    draftId,
    revision,
    assets
  };
}

// =========================================================
// 05. MOCK PRIVATE STORAGE
// =========================================================

function fixture({
  manifest = createManifest(),
  data = png,
  downloadError = null,
  lookupError = null
} = {}) {
  const calls = {
    lookups: [],
    downloads: []
  };

  const lookupManifest = async args => {
    calls.lookups.push(args);

    if (lookupError) {
      throw lookupError;
    }

    return manifest;
  };

  const storage = {
    from(bucket) {
      assert.equal(bucket, BUCKET);

      return {
        async download(requestedPath) {
          calls.downloads.push(requestedPath);

          if (downloadError) {
            return {
              data: null,
              error: downloadError
            };
          }

          // The manifest must resolve to a known
          // private storage path.

          assert.equal(requestedPath, path);

          return {
            data: new Blob([data], {
              type: 'image/png'
            }),
            error: null
          };
        }
      };
    }
  };

  return {
    calls,
    storage,
    lookupManifest,

    verifier: createArtworkVerifier({
      lookupManifest,
      storage
    })
  };
}

// =========================================================
// 06. VALID PNG AND TRUSTED CHECKSUM
// =========================================================

test(
  'verifies private PNG and checksum from trusted manifest',
  async () => {
    const f = fixture();

    const result = await f.verifier({
      customerId,
      selection
    });

    assert.equal(result.verified, true);
    assert.equal(result.customerId, customerId);
    assert.equal(result.draftId, draftId);
    assert.equal(result.revision, revision);

    assert.deepEqual(result.paths, [path]);

    assert.deepEqual(
      f.calls.lookups,
      [{
        customerId,
        draftId,
        revision
      }]
    );

    assert.deepEqual(
      f.calls.downloads,
      [path]
    );

    assert.equal(
      Object.isFrozen(result),
      true
    );
  }
);

// =========================================================
// 07. MISSING MANIFEST
// =========================================================

test(
  'rejects missing artwork manifest',
  async () => {
    const f = fixture({
      manifest: null
    });

    await assert.rejects(
      f.verifier({
        customerId,
        selection
      }),
      /manifest was not found/i
    );

    assert.equal(
      f.calls.downloads.length,
      0
    );
  }
);

// =========================================================
// 08. CROSS-ACCOUNT MANIFEST
// =========================================================

test(
  'rejects cross-account manifests',
  async () => {
    const manifest = {
      ...createManifest(),
      customerId: 'other-customer'
    };

    const f = fixture({
      manifest
    });

    await assert.rejects(
      f.verifier({
        customerId,
        selection
      }),
      /manifest was not found/i
    );

    assert.equal(
      f.calls.downloads.length,
      0
    );
  }
);

// =========================================================
// 09. INVALID CUSTOMER ID
// =========================================================

test(
  'rejects invalid authenticated customer ID',
  async () => {
    const f = fixture();

    await assert.rejects(
      f.verifier({
        customerId: 'invalid-customer',
        selection
      }),
      /identity/i
    );

    assert.equal(
      f.calls.lookups.length,
      0
    );
  }
);

// =========================================================
// 10. INVALID DRAFT ID
// =========================================================

test(
  'rejects invalid draft UUID',
  async () => {
    const f = fixture();

    await assert.rejects(
      f.verifier({
        customerId,
        selection: {
          local_draft: {
            id: 'invalid-draft',
            revision
          }
        }
      }),
      /identity/i
    );

    assert.equal(
      f.calls.lookups.length,
      0
    );
  }
);

// =========================================================
// 11. INVALID REVISION
// =========================================================

test(
  'rejects invalid draft revision',
  async () => {
    const f = fixture();

    await assert.rejects(
      f.verifier({
        customerId,
        selection: {
          local_draft: {
            id: draftId,
            revision: 0
          }
        }
      }),
      /identity/i
    );

    assert.equal(
      f.calls.lookups.length,
      0
    );
  }
);

// =========================================================
// 12. PATH TRAVERSAL AND FOREIGN PREFIXES
// =========================================================

test(
  'rejects path traversal and foreign prefixes',
  async () => {
    const badPaths = [
      `${customerId}/../${draftId}/1/front.png`,
      'other/front.png',
      `${customerId}/${draftId}/2/front.png`,
      `${customerId}/${draftId}/1/../front.png`
    ];

    for (const badPath of badPaths) {
      const f = fixture({
        manifest: createManifest([
          {
            path: badPath,
            sha256: hash
          }
        ])
      });

      await assert.rejects(
        f.verifier({
          customerId,
          selection
        }),
        /invalid (storage path|filename)/i
      );

      assert.equal(
        f.calls.downloads.length,
        0
      );
    }
  }
);

// =========================================================
// 13. DUPLICATE ARTWORK PATHS
// =========================================================

test(
  'rejects duplicate artwork assets',
  async () => {
    const f = fixture({
      manifest: createManifest([
        {
          path,
          sha256: hash
        },
        {
          path,
          sha256: hash
        }
      ])
    });

    await assert.rejects(
      f.verifier({
        customerId,
        selection
      }),
      /duplicate artwork/i
    );

    assert.equal(
      f.calls.downloads.length,
      0
    );
  }
);

// =========================================================
// 14. INVALID HASH FORMAT
// =========================================================

test(
  'rejects invalid manifest checksum format',
  async () => {
    const f = fixture({
      manifest: createManifest([
        {
          path,
          sha256: 'not-a-sha256-hash'
        }
      ])
    });

    await assert.rejects(
      f.verifier({
        customerId,
        selection
      }),
      /invalid checksum/i
    );

    assert.equal(
      f.calls.downloads.length,
      0
    );
  }
);

// =========================================================
// 15. NON-PNG CONTENT
// =========================================================

test(
  'rejects non-PNG artwork content',
  async () => {
    const f = fixture({
      data: Buffer.from('hello')
    });

    await assert.rejects(
      f.verifier({
        customerId,
        selection
      }),
      /invalid or corrupted/i
    );

    assert.equal(
      f.calls.downloads.length,
      1
    );
  }
);

// =========================================================
// 16. CORRUPTED PNG
// =========================================================

test(
  'rejects corrupted PNG data',
  async () => {
    const corrupted = Buffer.from(png);

    corrupted[
      corrupted.length - 8
    ] ^= 0xff;

    const f = fixture({
      data: corrupted
    });

    await assert.rejects(
      f.verifier({
        customerId,
        selection
      }),
      /invalid or corrupted/i
    );
  }
);

// =========================================================
// 17. TRUNCATED PNG
// =========================================================

test(
  'rejects truncated PNG artwork',
  async () => {
    const truncated = png.subarray(
      0,
      png.length - 15
    );

    const f = fixture({
      data: truncated
    });

    await assert.rejects(
      f.verifier({
        customerId,
        selection
      }),
      /invalid or corrupted/i
    );
  }
);

// =========================================================
// 18. SHA-256 MISMATCH
// =========================================================

test(
  'rejects artwork checksum mismatch',
  async () => {
    const f = fixture({
      manifest: createManifest([
        {
          path,
          sha256: '0'.repeat(64)
        }
      ])
    });

    await assert.rejects(
      f.verifier({
        customerId,
        selection
      }),
      /checksum mismatch/i
    );

    assert.equal(
      f.calls.downloads.length,
      1
    );
  }
);

// =========================================================
// 19. PRIVATE STORAGE DOWNLOAD FAILURE
// =========================================================

test(
  'fails closed when private storage download fails',
  async () => {
    const f = fixture({
      downloadError: new Error(
        'Storage unavailable'
      )
    });

    await assert.rejects(
      f.verifier({
        customerId,
        selection
      }),
      error =>
        error instanceof ArtworkVerificationError &&
        error.statusCode === 503
    );
  }
);

// =========================================================
// 20. MANIFEST LOOKUP FAILURE
// =========================================================

test(
  'fails closed when manifest lookup fails',
  async () => {
    const f = fixture({
      lookupError: new Error(
        'Database unavailable'
      )
    });

    await assert.rejects(
      f.verifier({
        customerId,
        selection
      }),
      error =>
        error instanceof ArtworkVerificationError &&
        error.statusCode === 503
    );

    assert.equal(
      f.calls.downloads.length,
      0
    );
  }
);

// =========================================================
// 21. OVERSIZED PRIVATE ARTWORK
// =========================================================

test(
  'rejects artwork exceeding the size limit',
  async () => {
    const oversized = Buffer.alloc(
      5 * 1024 * 1024 + 1
    );

    const f = fixture({
      data: oversized
    });

    await assert.rejects(
      f.verifier({
        customerId,
        selection
      }),
      error =>
        error instanceof ArtworkVerificationError &&
        error.statusCode === 413
    );
  }
);

// =========================================================
// 22. MISSING TRUSTED MANIFEST LOOKUP
// =========================================================

test(
  'rejects unconfigured manifest lookup',
  () => {
    assert.throws(
      () =>
        createArtworkVerifier({
          storage: {
            from: () => ({})
          }
        }),
      /Trusted manifest lookup/i
    );
  }
);

// =========================================================
// 23. UNEXPECTED STORAGE BUCKET
// =========================================================

test(
  'rejects unexpected artwork bucket',
  () => {
    const f = fixture();

    assert.throws(
      () =>
        createArtworkVerifier({
          lookupManifest:
            f.lookupManifest,

          storage: f.storage,

          bucket: 'public-images'
        }),
      /Unexpected private artwork bucket/i
    );
  }
);
