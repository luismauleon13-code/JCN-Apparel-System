
'use strict';

/* =========================================================
   JCN PERSONAL FIT STUDIO V2
   REVIEW PAYLOAD MAPPER

   PHASE 1H.4B

   Converts a saved design snapshot into the existing
   Graphic Designer Review request contract.

   Does NOT:
   - Upload assets
   - Send HTTP requests
   - Save to Supabase
   - Approve artwork
   - Authorize checkout or payment

   Full editable layers remain in the local snapshot.
========================================================= */

(() => {
  const SOURCE = 'studio-v2';

  const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  const quoteModule =
    typeof module === 'object' && module.exports
      ? require('./jcn-studio-v2-quote-review')
      : window.JCNStudioV2QuoteReview;

  class ReviewPayloadError extends Error {
    constructor(message) {
      super(message);
      this.name = 'ReviewPayloadError';
    }
  }

  function invalid(message) {
    throw new ReviewPayloadError(message);
  }

  function validRevision(value) {
    return Number.isSafeInteger(value) && value >= 1;
  }

  function validUUID(value) {
    return typeof value === 'string' && UUID.test(value);
  }

  // =======================================================
  // 01. VERIFY SNAPSHOT IDENTITY AND READINESS
  // =======================================================

  function validateSnapshot(snapshot) {
    if (
      !snapshot ||
      snapshot.source !== SOURCE ||
      snapshot.version !== 1
    ) {
      invalid('A Studio V2 design snapshot is required.');
    }

    if (
      !validUUID(snapshot.localDraft?.id) ||
      !validRevision(snapshot.localDraft?.revision) ||
      !validRevision(snapshot.localDraft?.reviewRevision)
    ) {
      invalid('A valid saved draft revision is required.');
    }

    // The current server review contract uses the
    // submitted draft revision as its identity.
    //
    // Cloud and local revision numbers can differ.
    // Do not silently substitute one for the other.

    if (
      snapshot.localDraft.revision !==
      snapshot.localDraft.reviewRevision
    ) {
      invalid(
        'Local and review revisions differ. Synchronize and verify the draft before submission.'
      );
    }

    if (!validUUID(snapshot.garment?.productId)) {
      invalid('A valid garment product ID is required.');
    }

    if (
      !Array.isArray(snapshot.garment?.variants) ||
      snapshot.garment.variants.length === 0
    ) {
      invalid('At least one garment variant is required.');
    }

    if (
      snapshot.purchasable !== false ||
      snapshot.checkoutReady !== false ||
      snapshot.readiness?.localSnapshotReady !== true
    ) {
      invalid('The saved design is not ready for review mapping.');
    }

    if (
      snapshot.readiness.designerApproved === true ||
      snapshot.readiness.checkoutAuthorized === true
    ) {
      invalid('Client-side approval and checkout states are not accepted.');
    }

    if (
      !snapshot.design?.printing ||
      typeof snapshot.design.printing !== 'object' ||
      Array.isArray(snapshot.design.printing)
    ) {
      invalid('Saved DTF printing settings are unavailable.');
    }
  }

  // =======================================================
  // 02. CUSTOMER NOTE
  // =======================================================

  function normalizeNote(value) {
    if (value === undefined || value === null) {
      return '';
    }

    if (typeof value !== 'string') {
      invalid('Customer note must be text.');
    }

    const note = value.trim();

    if (note.length > 1000) {
      invalid('Customer note exceeds 1000 characters.');
    }

    return note;
  }

  // =======================================================
  // 03. CONVERT SAVED PRINT SETTINGS
  // =======================================================

  function makePrintSelection(snapshot, dtf) {
    if (
      !quoteModule ||
      typeof quoteModule.makePayload !== 'function'
    ) {
      invalid('Studio V2 DTF quotation mapping is unavailable.');
    }

    try {
      return quoteModule.makePayload(
        {
          source: SOURCE,
          purchasable: false,

          localDraft: {
            id: snapshot.localDraft.id,
            revision: snapshot.localDraft.revision
          },

          productId: snapshot.garment.productId,
          variants: snapshot.garment.variants,
          printing: snapshot.design.printing
        },
        dtf
      );
    } catch (cause) {
      invalid(
        cause?.message ||
        'DTF printing selection could not be mapped.'
      );
    }
  }

  // =======================================================
  // 04. BUILD ALLOWLISTED REVIEW REQUEST
  // =======================================================

  function createReviewPayload(
    snapshot,
    {
      customerNote = '',
      dtf = null
    } = {}
  ) {
    validateSnapshot(snapshot);

    const selection = makePrintSelection(snapshot, dtf);
    const note = normalizeNote(customerNote);

    // Explicit allowlist.
    //
    // Never spread the client snapshot or include
    // price, ownership, approval, payment or status.

    const payload = {
      source: SOURCE,

      product_id: selection.product_id,

      local_draft: {
        id: snapshot.localDraft.id.toLowerCase(),
        revision: snapshot.localDraft.revision
      },

      variants: selection.variants.map(variant => ({
        size: variant.size,
        color: variant.color,
        quantity: variant.quantity
      })),

      prints: selection.prints.map(print => ({
        zone: print.zone,
        format: print.format
      })),

      customer_note: note
    };

    const quantity = payload.variants.reduce(
      (sum, variant) => sum + variant.quantity,
      0
    );

    if (
      !Number.isSafeInteger(quantity) ||
      quantity !== snapshot.garment.totalQuantity
    ) {
      invalid('Saved garment quantity does not match the snapshot.');
    }

    // Immutable top-level structure for callers.
    // Server validation remains authoritative.

    return Object.freeze({
      ...payload,

      local_draft: Object.freeze({
        ...payload.local_draft
      }),

      variants: Object.freeze(
        payload.variants.map(
          variant => Object.freeze(variant)
        )
      ),

      prints: Object.freeze(
        payload.prints.map(
          print => Object.freeze(print)
        )
      )
    });
  }

  // =======================================================
  // 05. PUBLIC API
  // =======================================================

  const api = Object.freeze({
    SOURCE,
    createReviewPayload,
    ReviewPayloadError
  });

  if (
    typeof module === 'object' &&
    module.exports
  ) {
    module.exports = api;
  } else {
    window.JCNStudioV2ReviewPayload = api;
  }
})();
