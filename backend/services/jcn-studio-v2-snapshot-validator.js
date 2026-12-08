
'use strict';

/* =========================================================
   JCN PERSONAL FIT STUDIO V2
   SERVER SNAPSHOT VALIDATOR

   Phase 1H.4C.2

   Pure validation only:
   - No database operations
   - No Supabase Storage operations
   - No route registration
   - No order/payment authorization

   A validated snapshot is not yet trusted proof
   of persisted artwork or design ownership.
========================================================= */

const { createHash } = require('node:crypto');

const {
  validateReviewRequest
} = require('./jcn-studio-v2-review-contract');

const {
  makePayload
} = require(
  '../../customer/js/jcn-studio-v2-quote-review'
);

const MAX_SNAPSHOT_BYTES = 256 * 1024;
const MAX_LAYERS = 100;
const MAX_ARTWORK = 8;
const MAX_HISTORY_FRAMES = 35;

const LAYER_KINDS = new Set([
  'text',
  'shape',
  'image'
]);

const SIDES = ['front', 'back'];

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class SnapshotValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SnapshotValidationError';
    this.statusCode = 400;
  }
}

function reject(message) {
  throw new SnapshotValidationError(message);
}

function isObject(value) {
  return value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

// Stable serialization: independent of object key order.
function canonical(value) {
  if (Array.isArray(value)) {
    return '[' + value.map(canonical).join(',') + ']';
  }

  if (isObject(value)) {
    return '{' + Object.keys(value)
      .sort()
      .map(key =>
        JSON.stringify(key) + ':' + canonical(value[key])
      )
      .join(',') + '}';
  }

  return JSON.stringify(value);
}

function validateLayers(layers, artwork) {
  if (
    !isObject(layers) ||
    !SIDES.every(side => Array.isArray(layers[side]))
  ) {
    reject('Design layers are missing or invalid.');
  }

  const used = new Set();
  const assetIds = new Set(artwork.map(a => a.assetId));
  const referencedAssets = new Set();

  const result = {};

  for (const side of SIDES) {
    result[side] = layers[side].map(layer => {
      if (
        !isObject(layer) ||
        !Number.isSafeInteger(layer.id) ||
        layer.id < 1 ||
        used.has(layer.id) ||
        !LAYER_KINDS.has(layer.kind) ||
        layer.side !== side
      ) {
        reject('Invalid or duplicate design layer.');
      }

      used.add(layer.id);

      for (const key of [
        'x',
        'y',
        'scale',
        'rotate',
        'opacity'
      ]) {
        if (
          typeof layer[key] !== 'number' ||
          !Number.isFinite(layer[key])
        ) {
          reject('Invalid design layer transform.');
        }
      }

      if (
        typeof layer.hidden !== 'boolean' ||
        typeof layer.locked !== 'boolean'
      ) {
        reject('Invalid layer visibility or lock state.');
      }

      if (layer.kind === 'image') {
        if (
          typeof layer.assetId !== 'string' ||
          !assetIds.has(layer.assetId)
        ) {
          reject('Image layer references missing artwork.');
        }

        referencedAssets.add(layer.assetId);

        const pixels = layer.sourcePixels;

        if (
          !Number.isSafeInteger(pixels?.width) ||
          !Number.isSafeInteger(pixels?.height) ||
          pixels.width < 1 ||
          pixels.height < 1 ||
          pixels.width * pixels.height > 16000000
        ) {
          reject('Invalid image source dimensions.');
        }
      }

      if (
        layer.kind === 'text' &&
        (
          typeof layer.text !== 'string' ||
          layer.text.length > 5000 ||
          typeof layer.font !== 'string'
        )
      ) {
        reject('Invalid text layer.');
      }

      if (
        layer.kind === 'shape' &&
        typeof layer.symbol !== 'string'
      ) {
        reject('Invalid shape layer.');
      }

      // Preserve normalized display properties.
      // Further production render-policy validation
      // is required before these are trusted by staff.
      return clone(layer);
    });
  }

  if (used.size > MAX_LAYERS) {
    reject('Too many design layers.');
  }

  if (referencedAssets.size !== assetIds.size) {
    reject('Snapshot contains unreferenced artwork.');
  }

  return result;
}

function validateArtwork(artwork) {
  if (
    !Array.isArray(artwork) ||
    artwork.length > MAX_ARTWORK
  ) {
    reject('Invalid artwork reference count.');
  }

  const seen = new Set();

  return artwork.map(asset => {
    if (
      !isObject(asset) ||
      typeof asset.assetId !== 'string' ||
      !asset.assetId ||
      asset.assetId.length > 128 ||
      seen.has(asset.assetId) ||
      !['image/png', 'image/jpeg', 'image/webp']
        .includes(asset.mimeType) ||
      !Number.isSafeInteger(asset.byteLength) ||
      asset.byteLength < 1 ||
      asset.byteLength > 5 * 1024 * 1024
    ) {
      reject('Invalid or duplicate artwork reference.');
    }

    seen.add(asset.assetId);

    return {
      assetId: asset.assetId,
      mimeType: asset.mimeType,
      byteLength: asset.byteLength
    };
  });
}

function validateHistory(history) {
  if (
    !isObject(history) ||
    !Array.isArray(history.undo) ||
    !Array.isArray(history.redo) ||
    history.undo.length > MAX_HISTORY_FRAMES ||
    history.redo.length > MAX_HISTORY_FRAMES
  ) {
    reject('Invalid saved design history.');
  }

  // History is informational, not production approval.
  // Do not persist it as trusted editable history yet.
  return {
    undoCount: history.undo.length,
    redoCount: history.redo.length
  };
}

function validateStudioSnapshot({
  snapshot,
  reviewPayload,
  customerId
}) {
  if (!UUID.test(String(customerId || ''))) {
    reject('Invalid authenticated customer identity.');
  }

  if (!isObject(snapshot)) {
    reject('Design snapshot is required.');
  }

  let serialized;

  try {
    serialized = JSON.stringify(snapshot);
  } catch {
    reject('Design snapshot is not serializable.');
  }

  if (
    !serialized ||
    Buffer.byteLength(serialized, 'utf8') >
      MAX_SNAPSHOT_BYTES
  ) {
    reject('Design snapshot exceeds its size limit.');
  }

  if (
    snapshot.version !== 1 ||
    snapshot.source !== 'studio-v2' ||
    snapshot.purchasable !== false ||
    snapshot.checkoutReady !== false
  ) {
    reject('Invalid Studio V2 snapshot.');
  }

  const draft = snapshot.localDraft;

  if (
    !UUID.test(String(draft?.id || '')) ||
    !Number.isSafeInteger(draft?.revision) ||
    draft.revision < 1 ||
    draft.reviewRevision !== draft.revision
  ) {
    reject('Invalid or mismatched snapshot revision.');
  }

  let review;

  try {
    review = validateReviewRequest(reviewPayload);
  } catch {
    reject('Invalid Designer Review contract.');
  }

  if (
    review.local_draft.id !== draft.id.toLowerCase() ||
    review.local_draft.revision !== draft.revision ||
    review.product_id !==
      String(snapshot.garment?.productId || '').toLowerCase()
  ) {
    reject('Snapshot and review identity mismatch.');
  }

  const variants = snapshot.garment?.variants;

  if (
    !Array.isArray(variants) ||
    canonical(variants) !== canonical(review.variants) ||
    snapshot.garment.totalQuantity !== review.total_quantity
  ) {
    reject('Snapshot and review quantities do not match.');
  }

  let mapped;

  try {
    mapped = makePayload({
      source: 'studio-v2',
      purchasable: false,
      localDraft: {
        id: draft.id,
        revision: draft.revision
      },
      productId: snapshot.garment.productId,
      variants,
      printing: snapshot.design?.printing
    });
  } catch {
    reject('Invalid DTF printing configuration.');
  }

  if (
    canonical(mapped.prints) !== canonical(review.prints)
  ) {
    reject('Snapshot and review print zones do not match.');
  }

  const artwork = validateArtwork(snapshot.artwork);
  const layers = validateLayers(
    snapshot.design?.layers,
    artwork
  );

  const history = validateHistory(
    snapshot.design?.history
  );

  // Explicit allowlist: no price, status, approval
  // or payment fields are copied to the result.
  const normalized = {
    schemaVersion: 1,
    source: 'studio-v2',

    customerId,

    draft: {
      id: review.local_draft.id,
      revision: review.local_draft.revision
    },

    garment: {
      productId: review.product_id,
      variants: clone(review.variants),
      totalQuantity: review.total_quantity
    },

    printing: clone(review.prints),

    layers,

    artwork,

    history,

    authorization: {
      designerApproved: false,
      checkoutAuthorized: false
    }
  };

  const digest = createHash('sha256')
    .update(canonical(normalized), 'utf8')
    .digest('hex');

  return Object.freeze({
    snapshot: normalized,
    sha256: digest
  });
}

module.exports = {
  validateStudioSnapshot,
  SnapshotValidationError
};
