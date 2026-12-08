
'use strict';

/* =========================================================
   JCN PERSONAL FIT STUDIO V2
   SECURE ARTWORK VERIFICATION SERVICE

   Phase 1H.3A — Full PNG Verification

   Responsibilities:
   01. Validate authenticated draft identity
   02. Read server-owned immutable artwork manifest
   03. Verify ownership and storage paths
   04. Download private artwork
   05. Enforce size limits
   06. Validate complete PNG image
   07. Verify SHA-256 checksums
   08. Return trusted artwork paths

   IMPORTANT:
   Server-side service only.
   Never trust customer-supplied artwork paths.
========================================================= */

const {
  createHash
} = require('node:crypto');

const {
  validPngBytes,
  MAX_BYTES
} = require('./jcn-studio-v2-png-validator');

// =========================================================
// 01. CONFIGURATION
// =========================================================

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const HASH = /^[0-9a-f]{64}$/i;

const MAX_ASSETS = 8;

const BUCKET = 'jcn-design-previews';

const MAX_TOTAL_BYTES = 20 * 1024 * 1024;

const MAX_PATH_NAME_LENGTH = 64;

// =========================================================
// 02. CUSTOM ERROR
// =========================================================

class ArtworkVerificationError extends Error {
  constructor(message, statusCode = 409) {
    super(message);

    this.name = 'ArtworkVerificationError';
    this.statusCode = statusCode;
  }
}

// =========================================================
// 03. VALIDATE UUID AND REVISION
// =========================================================

function validIdentity(customerId, draftId, revision) {
  return (
    UUID.test(String(customerId || '')) &&
    UUID.test(String(draftId || '')) &&
    Number.isSafeInteger(revision) &&
    revision >= 1
  );
}

// =========================================================
// 04. FULL PNG VALIDATION
// =========================================================

function isPng(bytes) {
  return validPngBytes(bytes);
}

// =========================================================
// 05. SHA-256 CHECKSUM
// =========================================================

function hashArtwork(bytes) {
  return createHash('sha256')
    .update(bytes)
    .digest('hex');
}

// =========================================================
// 06. VALIDATE MANIFEST RECORD
// =========================================================

function validateManifest(
  manifest,
  customerId,
  draftId,
  revision
) {
  if (
    !manifest ||
    manifest.customerId !== customerId ||
    manifest.draftId !== draftId ||
    manifest.revision !== revision ||
    !Array.isArray(manifest.assets) ||
    manifest.assets.length < 1 ||
    manifest.assets.length > MAX_ASSETS
  ) {
    throw new ArtworkVerificationError(
      'Verified artwork manifest was not found.'
    );
  }

  return manifest.assets;
}

// =========================================================
// 07. VALIDATE STORAGE PATHS
// =========================================================

function validateArtworkPaths(
  assets,
  customerId,
  draftId,
  revision
) {
  const prefix =
    `${customerId}/${draftId}/${revision}/`;

  const seen = new Set();

  return assets.map(asset => {
    const path = asset?.path;
    const sha256 = asset?.sha256;

    if (
      typeof path !== 'string' ||
      !path.startsWith(prefix)
    ) {
      throw new ArtworkVerificationError(
        'Artwork manifest contains an invalid storage path.'
      );
    }

    const filename = path.slice(prefix.length);

    if (
      !filename ||
      filename.length > MAX_PATH_NAME_LENGTH + 4 ||
      !/^[a-z0-9][a-z0-9_-]{0,63}\.png$/i.test(filename)
    ) {
      throw new ArtworkVerificationError(
        'Artwork manifest contains an invalid filename.'
      );
    }

    if (
      typeof sha256 !== 'string' ||
      !HASH.test(sha256)
    ) {
      throw new ArtworkVerificationError(
        'Artwork manifest contains an invalid checksum.'
      );
    }

    if (seen.has(path)) {
      throw new ArtworkVerificationError(
        'Artwork manifest contains duplicate artwork.'
      );
    }

    seen.add(path);

    return {
      path,
      sha256: sha256.toLowerCase()
    };
  });
}

// =========================================================
// 08. DOWNLOAD AND VALIDATE PRIVATE ARTWORK
// =========================================================

async function downloadVerifiedArtwork(
  storageBucket,
  record,
  remainingBytes
) {
  let downloaded;

  try {
    downloaded = await storageBucket.download(
      record.path
    );
  } catch {
    throw new ArtworkVerificationError(
      'Private artwork could not be verified.',
      503
    );
  }

  if (
    downloaded?.error ||
    !downloaded?.data ||
    typeof downloaded.data.arrayBuffer !== 'function'
  ) {
    throw new ArtworkVerificationError(
      'Private artwork could not be verified.',
      503
    );
  }

  const blob = downloaded.data;

  // Reject oversized downloads before allocating
  // an additional ArrayBuffer when size is available.

  if (
    Number.isFinite(blob.size) &&
    (
      blob.size > MAX_BYTES ||
      blob.size > remainingBytes
    )
  ) {
    throw new ArtworkVerificationError(
      'Artwork exceeds the allowed size limit.',
      413
    );
  }

  let bytes;

  try {
    bytes = Buffer.from(
      await blob.arrayBuffer()
    );
  } catch {
    throw new ArtworkVerificationError(
      'Private artwork could not be read.',
      503
    );
  }

  if (
    bytes.length > MAX_BYTES ||
    bytes.length > remainingBytes
  ) {
    throw new ArtworkVerificationError(
      'Artwork exceeds the allowed size limit.',
      413
    );
  }

  // Validate the entire PNG rather than just
  // checking its signature and IHDR dimensions.

  if (!isPng(bytes)) {
    throw new ArtworkVerificationError(
      'Artwork file is invalid or corrupted.'
    );
  }

  const actualHash = hashArtwork(bytes);

  if (actualHash !== record.sha256) {
    throw new ArtworkVerificationError(
      'Artwork checksum mismatch.'
    );
  }

  return bytes.length;
}

// =========================================================
// 09. ARTWORK VERIFIER FACTORY
// =========================================================

function createArtworkVerifier({
  lookupManifest,
  storage,
  bucket = BUCKET
}) {
  if (
    typeof lookupManifest !== 'function' ||
    typeof storage?.from !== 'function'
  ) {
    throw new TypeError(
      'Trusted manifest lookup and private storage client are required.'
    );
  }

  if (bucket !== BUCKET) {
    throw new TypeError(
      'Unexpected private artwork bucket.'
    );
  }

  // =======================================================
  // 10. VERIFY CUSTOMER ARTWORK
  // =======================================================

  return async function verifyArtwork({
    customerId,
    selection
  }) {
    // -----------------------------------------------------
    // A. VERIFY CUSTOMER AND DRAFT IDENTITY
    // -----------------------------------------------------

    const draftId = selection?.local_draft?.id;
    const revision =
      selection?.local_draft?.revision;

    if (
      !validIdentity(
        customerId,
        draftId,
        revision
      )
    ) {
      throw new ArtworkVerificationError(
        'Invalid authenticated draft identity.',
        400
      );
    }

    // -----------------------------------------------------
    // B. LOAD SERVER-OWNED MANIFEST
    // -----------------------------------------------------

    let manifest;

    try {
      manifest = await lookupManifest({
        customerId,
        draftId,
        revision
      });
    } catch (cause) {
      if (
        cause instanceof ArtworkVerificationError
      ) {
        throw cause;
      }

      throw new ArtworkVerificationError(
        'Artwork manifest lookup is unavailable.',
        503
      );
    }

    // -----------------------------------------------------
    // C. VALIDATE MANIFEST OWNERSHIP
    // -----------------------------------------------------

    const assets = validateManifest(
      manifest,
      customerId,
      draftId,
      revision
    );

    // -----------------------------------------------------
    // D. VALIDATE PATHS BEFORE DOWNLOADING
    // -----------------------------------------------------

    const records = validateArtworkPaths(
      assets,
      customerId,
      draftId,
      revision
    );

    // -----------------------------------------------------
    // E. DOWNLOAD AND VERIFY EACH ARTWORK FILE
    // -----------------------------------------------------

    const storageBucket = storage.from(bucket);

    const paths = [];

    let totalBytes = 0;

    for (const record of records) {
      const remainingBytes =
        MAX_TOTAL_BYTES - totalBytes;

      const fileBytes =
        await downloadVerifiedArtwork(
          storageBucket,
          record,
          remainingBytes
        );

      totalBytes += fileBytes;

      paths.push(record.path);
    }

    // -----------------------------------------------------
    // F. RETURN TRUSTED ARTWORK PROOF
    // -----------------------------------------------------

    return Object.freeze({
      verified: true,
      customerId,
      draftId,
      revision,
      paths: Object.freeze([...paths])
    });
  };
}

// =========================================================
// 11. EXPORTS
// =========================================================

module.exports = {
  createArtworkVerifier,
  ArtworkVerificationError
};
