
'use strict';

/* =========================================================
   JCN STUDIO V2 — DESIGNER READ MODEL
   Phase 1H.4C.1

   Converts an already-authorized database record into
   safe Studio V2 review metadata.

   Does not fetch records or authorize access.
   Does not expose private storage object paths.
   Does not claim that editable layers are persisted.
========================================================= */

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ZONES = new Set([
  'front',
  'back',
  'left_sleeve',
  'right_sleeve'
]);

class DesignerReadModelError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DesignerReadModelError';
  }
}

function invalid(message) {
  throw new DesignerReadModelError(message);
}

function plainObject(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value)
  );
}

function createDesignerReadModel(record) {
  if (
    !plainObject(record) ||
    !UUID.test(String(record.id || '')) ||
    !UUID.test(String(record.user_id || ''))
  ) {
    invalid('A valid authorized designer request is required.');
  }

  const data = record.design_data;

  if (
    !plainObject(data) ||
    data.source !== 'studio-v2' ||
    !UUID.test(String(data.product_id || '')) ||
    !UUID.test(String(data.local_draft?.id || '')) ||
    !Number.isSafeInteger(data.local_draft.revision) ||
    data.local_draft.revision < 1
  ) {
    invalid('This is not a valid Studio V2 review record.');
  }

  if (
    !Array.isArray(data.variants) ||
    !data.variants.length ||
    !Array.isArray(data.prints) ||
    !data.prints.length ||
    !Array.isArray(data.artwork_paths) ||
    !data.artwork_paths.length
  ) {
    invalid('Studio V2 review metadata is incomplete.');
  }

  const variants = data.variants.map(item => {
    if (
      typeof item?.size !== 'string' ||
      typeof item?.color !== 'string' ||
      !Number.isSafeInteger(item.quantity) ||
      item.quantity < 1
    ) {
      invalid('Invalid garment variant in review record.');
    }

    return Object.freeze({
      size: item.size,
      color: item.color,
      quantity: item.quantity
    });
  });

  const prints = data.prints.map(item => {
    if (
      !ZONES.has(item?.zone) ||
      typeof item.format !== 'string' ||
      !item.format
    ) {
      invalid('Invalid print selection in review record.');
    }

    return Object.freeze({
      zone: item.zone,
      format: item.format
    });
  });

  const total = variants.reduce(
    (sum, item) => sum + item.quantity,
    0
  );

  if (
    !Number.isSafeInteger(total) ||
    total !== data.total_quantity
  ) {
    invalid('Garment quantity does not match review record.');
  }

  const prefix =
    `${record.user_id}/${data.local_draft.id}/` +
    `${data.local_draft.revision}/`;

  const paths = data.artwork_paths;

  if (
    paths.length > 8 ||
    new Set(paths).size !== paths.length ||
    paths.some(path =>
      typeof path !== 'string' ||
      !path.startsWith(prefix) ||
      !/^[a-z0-9][a-z0-9_-]{0,63}\.png$/i.test(
        path.slice(prefix.length)
      )
    )
  ) {
    invalid('Review artwork references are invalid.');
  }

  // This object is informational only.
  // It must be created after staff authentication
  // and authorization by the existing route.

  return Object.freeze({
    source: 'studio-v2',
    requestId: record.id,
    status: record.status,
    // Display metadata only, never the raw production envelope.
    modelId: typeof data.production?.model_id === 'string' &&
      /^[a-z0-9][a-z0-9_-]{0,95}$/i.test(data.production.model_id)
        ? data.production.model_id : null,
    reviewDecision: data.review_decision === 'Rejected' ? 'Rejected' : null,

    garment: Object.freeze({
      productId: data.product_id,
      variants: Object.freeze(variants),
      totalQuantity: total
    }),

    draft: Object.freeze({
      id: data.local_draft.id,
      revision: data.local_draft.revision
    }),

    printing: Object.freeze(prints),

    artwork: Object.freeze({
      count: paths.length,
      private: true,
      previewReady: false
    }),

    editableSnapshotAvailable: false,
    productionApproved: false,
    checkoutAuthorized: false
  });
}

module.exports = {
  createDesignerReadModel,
  DesignerReadModelError
};
