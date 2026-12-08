
'use strict';

/* =========================================================
   JCN STUDIO V2 — SECURE ARTWORK UPLOAD
   Phase 1H.3D: Manifest Retry & Reconciliation

   Staging-only integration. No HTTP routes here.

   Guarantees:
   - Complete PNG validation
   - Server-generated private object paths
   - SHA-256 integrity manifest
   - Preflight committed-manifest lookup
   - Identical retry recognition
   - Conflicting revision rejection
   - Uncertain commit reconciliation
   - No deletion after uncertain commit

   The database RPC remains the atomic authority.
========================================================= */

const {
  createHash,
  randomUUID
} = require('node:crypto');

const {
  validPngBytes
} = require('./jcn-studio-v2-png-validator');

// =========================================================
// 01. CONSTANTS
// =========================================================

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const HASH = /^[a-f0-9]{64}$/i;

const BUCKET = 'jcn-design-previews';

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const MAX_ASSETS = 8;

// =========================================================
// 02. ERRORS
// =========================================================

class ArtworkUploadError extends Error {
  constructor(message, statusCode = 400) {
    super(message);

    this.name = 'ArtworkUploadError';
    this.statusCode = statusCode;
  }
}

// =========================================================
// 03. VALIDATION HELPERS
// =========================================================

function validIdentity(customerId, draftId, revision) {
  return (
    UUID.test(String(customerId || '')) &&
    UUID.test(String(draftId || '')) &&
    Number.isSafeInteger(revision) &&
    revision >= 1
  );
}

function validPng(bytes) {
  return validPngBytes(bytes);
}

function sha256(bytes) {
  return createHash('sha256')
    .update(bytes)
    .digest('hex');
}

function validateAssets(assets) {
  if (
    !Array.isArray(assets) ||
    assets.length < 1 ||
    assets.length > MAX_ASSETS
  ) {
    throw new ArtworkUploadError(
      'Upload between 1 and 8 PNG artwork files.'
    );
  }

  let totalBytes = 0;

  return assets.map((asset, index) => {
    const bytes = asset?.bytes;

    if (!Buffer.isBuffer(bytes)) {
      throw new ArtworkUploadError(
        `Artwork ${index + 1} must contain PNG bytes.`
      );
    }

    if (
      bytes.length < 33 ||
      bytes.length > MAX_BYTES
    ) {
      throw new ArtworkUploadError(
        `Artwork ${index + 1} exceeds the allowed PNG file size.`,
        413
      );
    }

    totalBytes += bytes.length;

    if (totalBytes > MAX_TOTAL_BYTES) {
      throw new ArtworkUploadError(
        'Total artwork size exceeds 20 MB.',
        413
      );
    }

    if (!validPng(bytes)) {
      throw new ArtworkUploadError(
        `Artwork ${index + 1} is not a valid supported PNG.`
      );
    }

    return {
      bytes,
      sha256: sha256(bytes)
    };
  });
}

// =========================================================
// 04. MANIFEST COMPARISON
// =========================================================

// The logical identity of an artwork set is its ordered
// list of SHA-256 hashes.
//
// Paths are intentionally excluded from retry comparison:
// newly generated random paths must not make an otherwise
// identical retry look different.
//
// This is content matching for the same authenticated
// customer/draft/revision, not a replacement for the
// private-artwork verifier used during review submission.

function manifestMatches(
  manifest,
  customerId,
  draftId,
  revision,
  accepted
) {
  if (
    !manifest ||
    manifest.customerId !== customerId ||
    manifest.draftId !== draftId ||
    manifest.revision !== revision ||
    !Array.isArray(manifest.assets) ||
    manifest.assets.length !== accepted.length
  ) {
    return false;
  }

  const prefix =
    `${customerId}/${draftId}/${revision}/`;

  const seen = new Set();

  return manifest.assets.every((asset, index) => {
    const path = asset?.path;
    const hash = asset?.sha256;

    if (
      typeof path !== 'string' ||
      !path.startsWith(prefix) ||
      !/^[a-z0-9][a-z0-9_-]{0,63}\.png$/i.test(
        path.slice(prefix.length)
      ) ||
      typeof hash !== 'string' ||
      !HASH.test(hash) ||
      seen.has(path)
    ) {
      return false;
    }

    seen.add(path);

    return (
      hash.toLowerCase() === accepted[index].sha256
    );
  });
}

// =========================================================
// 05. MANIFEST LOOKUP
// =========================================================

async function readManifest(
  lookupManifest,
  identity
) {
  try {
    const result = await lookupManifest(identity);

    // null means no committed manifest exists.
    // Undefined or an invalid response is not proof
    // that no manifest exists.

    if (result === null) {
      return null;
    }

    if (
      !result ||
      typeof result !== 'object' ||
      result.customerId !== identity.customerId ||
      result.draftId !== identity.draftId ||
      result.revision !== identity.revision ||
      !Array.isArray(result.assets)
    ) {
      throw new Error('Invalid manifest read response.');
    }

    return result;
  } catch {
    throw new ArtworkUploadError(
      'Artwork manifest lookup is unavailable.',
      503
    );
  }
}

// =========================================================
// 06. CLEANUP BEFORE COMMIT
// =========================================================

async function cleanupBeforeCommit(
  storageBucket,
  paths
) {
  if (!paths.length) {
    return;
  }

  try {
    const result = await storageBucket.remove(paths);

    if (result?.error) {
      console.error(
        'JCN Studio V2 artwork cleanup failed:',
        result.error
      );
    }
  } catch (cause) {
    console.error(
      'JCN Studio V2 artwork cleanup failed:',
      cause
    );
  }
}

// =========================================================
// 07. SUCCESS RESPONSE
// =========================================================

function success(draftId, revision, count) {
  return Object.freeze({
    uploaded: true,
    draftId,
    revision,
    count
  });
}

// =========================================================
// 08. ARTWORK UPLOAD FACTORY
// =========================================================

function createArtworkUploadService({
  storage,
  manifestStore,
  lookupManifest,
  bucket = BUCKET
}) {
  if (
    typeof storage?.from !== 'function' ||
    typeof manifestStore?.saveIfAbsent !== 'function' ||
    typeof lookupManifest !== 'function'
  ) {
    throw new TypeError(
      'Private storage, atomic server-owned manifest persistence and trusted manifest lookup are required.'
    );
  }

  if (bucket !== BUCKET) {
    throw new TypeError(
      'Unexpected private artwork bucket.'
    );
  }

  // =======================================================
  // 09. UPLOAD ARTWORK
  // =======================================================

  return async function uploadArtwork({
    customerId,
    draftId,
    revision,
    assets
  }) {
    // -----------------------------------------------------
    // A. VALIDATE AUTHENTICATED IDENTITY
    // -----------------------------------------------------

    if (
      !validIdentity(
        customerId,
        draftId,
        revision
      )
    ) {
      throw new ArtworkUploadError(
        'Invalid authenticated draft identity.'
      );
    }

    // -----------------------------------------------------
    // B. VALIDATE ALL PNG FILES
    // -----------------------------------------------------

    const accepted = validateAssets(assets);

    const identity = {
      customerId,
      draftId,
      revision
    };

    // -----------------------------------------------------
    // C. READ EXISTING MANIFEST BEFORE UPLOADING
    // -----------------------------------------------------

    const existing = await readManifest(
      lookupManifest,
      identity
    );

    if (existing) {
      if (
        !manifestMatches(
          existing,
          customerId,
          draftId,
          revision,
          accepted
        )
      ) {
        throw new ArtworkUploadError(
          'This draft revision already has different committed artwork.',
          409
        );
      }

      // Existing manifest matches the same ordered
      // content, so no new upload is needed.

      return success(
        draftId,
        revision,
        accepted.length
      );
    }

    // -----------------------------------------------------
    // D. PREPARE PRIVATE STORAGE
    // -----------------------------------------------------

    const storageBucket = storage.from(bucket);

    const prefix =
      `${customerId}/${draftId}/${revision}/`;

    const attemptedPaths = [];
    const records = [];

    let manifestAttempted = false;

    try {
      // ---------------------------------------------------
      // E. UPLOAD PRIVATE PNG OBJECTS
      // ---------------------------------------------------

      for (const asset of accepted) {
        const path =
          `${prefix}art-${randomUUID()}.png`;

        // Track our own generated paths before upload:
        // the storage response itself may be ambiguous.

        attemptedPaths.push(path);

        const result = await storageBucket.upload(
          path,
          asset.bytes,
          {
            contentType: 'image/png',
            upsert: false
          }
        );

        if (
          !result ||
          result.error
        ) {
          throw new ArtworkUploadError(
            'Private artwork storage upload failed.',
            503
          );
        }

        records.push({
          path,
          sha256: asset.sha256
        });
      }

      // ---------------------------------------------------
      // F. PREPARE IMMUTABLE MANIFEST
      // ---------------------------------------------------

      const manifest = {
        customerId,
        draftId,
        revision,
        assets: records
      };

      // ---------------------------------------------------
      // G. ATOMIC MANIFEST COMMIT
      // ---------------------------------------------------

      // The RPC is authoritative. The preflight lookup
      // does not prevent concurrent requests by itself.

      manifestAttempted = true;

      const saved =
        await manifestStore.saveIfAbsent(manifest);

      if (saved?.committed !== true) {
        throw new ArtworkUploadError(
          'Artwork manifest persistence was not confirmed.',
          503
        );
      }

      return success(
        draftId,
        revision,
        records.length
      );

    } catch (cause) {
      // ---------------------------------------------------
      // H. SAFE FAILURE HANDLING
      // ---------------------------------------------------

      if (!manifestAttempted) {
        await cleanupBeforeCommit(
          storageBucket,
          attemptedPaths
        );

        if (cause instanceof ArtworkUploadError) {
          throw cause;
        }

        throw new ArtworkUploadError(
          'Private artwork upload failed.',
          503
        );
      }

      // ---------------------------------------------------
      // I. RECONCILE UNCERTAIN DATABASE COMMIT
      // ---------------------------------------------------

      // Never remove private objects here.
      // An earlier RPC may have committed even when its
      // response was lost.

      let confirmed = null;

      try {
        confirmed = await readManifest(
          lookupManifest,
          identity
        );
      } catch {
        // A failed reconciliation read is not proof
        // of rollback or absence.
      }

      if (
        confirmed &&
        manifestMatches(
          confirmed,
          customerId,
          draftId,
          revision,
          accepted
        )
      ) {
        // The committed manifest refers to identical
        // content. It may belong to this request or
        // to a concurrent request.
        //
        // Files not referenced by the committed manifest
        // require separate controlled orphan cleanup.

        return success(
          draftId,
          revision,
          accepted.length
        );
      }

      if (confirmed) {
        throw new ArtworkUploadError(
          'This draft revision already has different committed artwork.',
          409
        );
      }

      // No confirmed manifest, or lookup unavailable.
      // Keep all attempted paths for later reconciliation.
      // Do not automatically retry or delete them.

      console.error(
        'JCN Studio V2 artwork manifest reconciliation required:',
        {
          customerId,
          draftId,
          revision,
          assetCount: records.length
        }
      );

      throw new ArtworkUploadError(
        'Artwork manifest persistence was not confirmed.',
        503
      );
    }
  };
}

// =========================================================
// 10. EXPORTS
// =========================================================

module.exports = {
  createArtworkUploadService,
  ArtworkUploadError,
  validPng
};
