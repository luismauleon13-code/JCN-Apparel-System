
'use strict';

/* =========================================================
   JCN PERSONAL FIT STUDIO V2
   COMPLETE DESIGN SNAPSHOT BUILDER

   PHASE 1H.4 — LOCAL REVIEW SNAPSHOT

   PURPOSE:
   - Read a committed Studio V2 draft
   - Preserve garment and variant selections
   - Preserve editable artwork layers
   - Preserve DTF printing configuration
   - Reference original artwork blobs
   - Preserve design history and revision identity

   SECURITY:
   - Does not upload artwork
   - Does not submit designer reviews
   - Does not approve designs
   - Does not authorize checkout
   - Does not assign final prices

   Client-created snapshots are NOT trusted
   server-side proof of ownership or artwork.
========================================================= */

(() => {

  // =======================================================
  // 01. CONSTANTS
  // =======================================================

  const VERSION = 1;
  const SOURCE = 'studio-v2';

  const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  const SIDES = ['front', 'back'];

  const MAX_UPLOAD_ASSETS = 8;

  // =======================================================
  // 02. ERROR HANDLING
  // =======================================================

  class DesignSnapshotError extends Error {
    constructor(message) {
      super(message);
      this.name = 'DesignSnapshotError';
    }
  }

  function invalid(message) {
    throw new DesignSnapshotError(message);
  }

  // =======================================================
  // 03. SAFE DATA COPYING
  // =======================================================

  function copy(value) {
    try {
      const serialized = JSON.stringify(value);

      if (serialized === undefined) {
        invalid('Design data could not be serialized.');
      }

      return JSON.parse(serialized);
    } catch (cause) {
      if (cause instanceof DesignSnapshotError) {
        throw cause;
      }

      invalid('Design data could not be copied.');
    }
  }

  function validRevision(value) {
    return Number.isSafeInteger(value) && value >= 1;
  }

  function validDraftId(value) {
    return typeof value === 'string' && UUID.test(value);
  }

  // =======================================================
  // 04. VALIDATE SAVED DRAFT
  // =======================================================

  function validateSavedDraft(saved) {
    if (!saved || typeof saved !== 'object') {
      invalid('Save the design before preparing review.');
    }

    const record = saved.record;
    const design = saved.design;

    if (
      !validDraftId(record?.id) ||
      !validRevision(record?.revision)
    ) {
      invalid(
        'A saved Studio V2 UUID draft is required.'
      );
    }

    if (
      !validRevision(saved.reviewRevision)
    ) {
      invalid(
        'A valid committed design revision is required.'
      );
    }

    if (
      !design ||
      typeof design.productId !== 'string' ||
      !design.productId.trim()
    ) {
      invalid('Select a garment before preparing review.');
    }

    if (
      !Array.isArray(design.variants) ||
      !design.variants.length
    ) {
      invalid(
        'Choose at least one garment size, color and quantity.'
      );
    }

    if (
      !design.layers ||
      !SIDES.every(
        side => Array.isArray(design.layers[side])
      )
    ) {
      invalid('The design layers are incomplete.');
    }

    if (!(saved.assets instanceof Map)) {
      invalid('Saved artwork assets are unavailable.');
    }

    return { record, design };
  }

  // =======================================================
  // 05. BUILD GARMENT SELECTION
  // =======================================================

  function buildGarment(design) {
    const variants = design.variants.map(
      variant => ({
        size: variant.size,
        color: variant.color,
        quantity: variant.quantity
      })
    );

    let totalQuantity = 0;

    for (const variant of variants) {
      if (
        typeof variant.size !== 'string' ||
        !variant.size ||
        typeof variant.color !== 'string' ||
        !variant.color ||
        !Number.isSafeInteger(variant.quantity) ||
        variant.quantity < 1
      ) {
        invalid('Invalid saved garment variant.');
      }

      totalQuantity += variant.quantity;

      if (!Number.isSafeInteger(totalQuantity)) {
        invalid('Invalid total garment quantity.');
      }
    }

    return {
      productId: design.productId,
      modelId: design.modelId || '',
      garmentName: design.garmentName || '',
      selectedSize: design.size || '',
      selectedColor: design.color || '',
      variants,
      totalQuantity
    };
  }

  // =======================================================
  // 06. COLLECT EDITABLE DESIGN LAYERS
  // =======================================================

  function buildLayers(design) {
    const layers = {};
    const usedLayerIds = new Set();

    for (const side of SIDES) {
      layers[side] = design.layers[side].map(
        layer => {
          if (
            !layer ||
            !Number.isSafeInteger(layer.id) ||
            layer.id < 1 ||
            usedLayerIds.has(layer.id) ||
            !['text', 'shape', 'image'].includes(layer.kind)
          ) {
            invalid('Invalid saved design layer.');
          }

          usedLayerIds.add(layer.id);

          // Preserve all normalized layer properties,
          // including appearance and transform fields.
          return copy(layer);
        }
      );
    }

    return layers;
  }

  // =======================================================
  // 07. COLLECT ARTWORK REFERENCES
  // =======================================================

  function buildArtwork(layers, assets) {
    const references = new Map();

    for (const side of SIDES) {
      for (const layer of layers[side]) {
        if (layer.kind !== 'image') continue;

        const assetId = layer.assetId;

        if (
          typeof assetId !== 'string' ||
          !assetId ||
          !assets.has(assetId)
        ) {
          invalid(
            'An image layer is missing its original artwork.'
          );
        }

        const blob = assets.get(assetId);

        if (
          typeof Blob === 'undefined' ||
          !(blob instanceof Blob) ||
          blob.size <= 0 ||
          !['image/png', 'image/jpeg', 'image/webp']
            .includes(blob.type)
        ) {
          invalid('An original artwork file is unavailable.');
        }

        if (!references.has(assetId)) {
          references.set(assetId, {
            assetId,
            mimeType: blob.type,
            byteLength: blob.size
          });
        }
      }
    }

    return [...references.values()];
  }

  // =======================================================
  // 08. BUILD COMPLETE SNAPSHOT
  // =======================================================

  function createSnapshot(saved) {
    const { record, design } =
      validateSavedDraft(saved);

    const garment = buildGarment(design);
    const layers = buildLayers(design);
    const artwork = buildArtwork(
      layers,
      saved.assets
    );

    const snapshot = {
      version: VERSION,
      source: SOURCE,

      // Explicitly NOT a purchasable item.
      purchasable: false,
      checkoutReady: false,

      localDraft: {
        id: record.id,
        revision: record.revision,
        reviewRevision: saved.reviewRevision
      },

      garment,

      design: {
        format: design.format,
        step: design.step,
        placement: design.placement,
        angle: design.angle,
        presentation: design.presentation,

        layers,

        // Keep the saved printing structure intact.
        printing: copy(design.printing ?? null),

        // Local edit history remains informational;
        // the server must not trust it as proof.
        history: copy(
          design.history ?? {
            undo: [],
            redo: []
          }
        )
      },

      fit: {
        method: design.fitMethod || 'manual',
        preference: design.fitPreference || 'Regular',
        result: copy(design.fitResult ?? null),
        guidance: design.fitGuidance === true
      },

      artwork,

      readiness: {
        localSnapshotReady: true,

        uploadAssetLimitMet:
          artwork.length > 0 &&
          artwork.length <= MAX_UPLOAD_ASSETS,

        // These must be determined independently
        // by authenticated server operations.
        serverArtworkVerified: false,
        designerApproved: false,
        finalPriceVerified: false,
        checkoutAuthorized: false
      }
    };

    // Return plain JSON-compatible metadata.
    // Image bytes stay in saved.assets and are not
    // embedded into the snapshot.

    return copy(snapshot);
  }

  // =======================================================
  // 09. PUBLIC API
  // =======================================================

  const api = Object.freeze({
    VERSION,
    SOURCE,
    MAX_UPLOAD_ASSETS,
    createSnapshot,
    DesignSnapshotError
  });

  if (
    typeof module === 'object' &&
    module.exports
  ) {
    module.exports = api;
  } else {
    window.JCNStudioV2DesignSnapshot = api;
  }

})();
