
'use strict';

/* =========================================================
   JCN STUDIO V2
   REVIEW PAYLOAD CONTRACT REGRESSION

   Phase 1H.4B

   Pure, offline tests.
   No HTTP, database, storage or payment calls.
========================================================= */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createSnapshot
} = require(
  '../customer/js/jcn-studio-v2-design-snapshot'
);

const {
  createReviewPayload,
  ReviewPayloadError
} = require(
  '../customer/js/jcn-studio-v2-review-payload'
);

const {
  validateReviewRequest
} = require(
  '../backend/services/jcn-studio-v2-review-contract'
);

const PRODUCT =
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const DRAFT =
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

// =========================================================
// 01. SAVED CUSTOMER DESIGN FIXTURE
// =========================================================

function savedFixture() {
  return {
    record: {
      id: DRAFT,
      revision: 3
    },

    reviewRevision: 3,

    design: {
      format: 1,
      productId: PRODUCT,
      modelId: 'tshirt-model',
      garmentName: 'T-Shirt',

      size: 'M',
      color: 'White',

      variants: [
        {
          size: 'M',
          color: 'White',
          quantity: 2
        },
        {
          size: 'L',
          color: 'Black',
          quantity: 3
        }
      ],

      step: 'review',
      placement: 'front',
      angle: 'front',
      presentation: 'split',

      layers: {
        front: [
          {
            id: 1,
            side: 'front',
            kind: 'text',
            name: 'JCN',
            text: 'JCN Apparel',
            font: 'Arial',
            color: '#ffffff',
            x: 50,
            y: 50,
            scale: 100,
            rotate: 0,
            opacity: 100,
            hidden: false,
            locked: false
          }
        ],

        back: []
      },

      printing: {
        front: 'a4_8_2x11_6',
        back: null,
        left_sleeve: null,
        right_sleeve: null
      },

      history: {
        undo: [],
        redo: []
      },

      fitMethod: 'manual',
      fitPreference: 'Regular',
      fitResult: null,
      fitGuidance: false
    },

    assets: new Map()
  };
}

function payloadFixture() {
  const snapshot = createSnapshot(savedFixture());
  return createReviewPayload(snapshot);
}

// =========================================================
// 02. VALID SERVER REVIEW CONTRACT
// =========================================================

test(
  'creates a payload accepted by the server review contract',
  () => {
    const payload = payloadFixture();
    const validated = validateReviewRequest(payload);

    assert.equal(validated.source, 'studio-v2');
    assert.equal(validated.product_id, PRODUCT);
    assert.equal(validated.local_draft.id, DRAFT);
    assert.equal(validated.local_draft.revision, 3);
    assert.equal(validated.total_quantity, 5);
  }
);

// =========================================================
// 03. PRESERVE GARMENT VARIANTS
// =========================================================

test(
  'preserves multiple sizes, colors and quantities',
  () => {
    const payload = payloadFixture();

    assert.deepEqual(
      payload.variants,
      [
        {
          size: 'M',
          color: 'White',
          quantity: 2
        },
        {
          size: 'L',
          color: 'Black',
          quantity: 3
        }
      ]
    );
  }
);

// =========================================================
// 04. CONVERT DTF PRINT ZONES
// =========================================================

test(
  'maps saved DTF printing formats correctly',
  () => {
    const payload = payloadFixture();

    assert.deepEqual(
      payload.prints,
      [
        {
          zone: 'front',
          format: 'a4_8_2x11_6'
        }
      ]
    );
  }
);

// =========================================================
// 05. NORMALIZE CUSTOMER NOTES
// =========================================================

test(
  'includes a normalized customer note',
  () => {
    const snapshot = createSnapshot(savedFixture());

    const payload = createReviewPayload(
      snapshot,
      {
        customerNote:
          '  Please check logo placement.  '
      }
    );

    assert.equal(
      payload.customer_note,
      'Please check logo placement.'
    );
  }
);

// =========================================================
// 06. PREVENT CLIENT PRICING AND APPROVAL
// =========================================================

test(
  'does not include client-controlled price or approval fields',
  () => {
    const payload = payloadFixture();

    for (const forbidden of [
      'price',
      'total_amount',
      'payment_status',
      'status',
      'approved',
      'user_id',
      'checkout_ready',
      'purchasable',
      'design_data'
    ]) {
      assert.equal(
        Object.hasOwn(payload, forbidden),
        false
      );
    }
  }
);

// =========================================================
// 07. BLOCK MISMATCHED REVISIONS
// =========================================================

test(
  'rejects mismatched local and review revisions',
  () => {
    const saved = savedFixture();
    saved.reviewRevision = 7;

    const snapshot = createSnapshot(saved);

    assert.throws(
      () => createReviewPayload(snapshot),
      ReviewPayloadError
    );
  }
);

// =========================================================
// 08. BLOCK INVALID QUANTITY
// =========================================================

test(
  'rejects mismatched total quantities',
  () => {
    const snapshot = createSnapshot(savedFixture());

    snapshot.garment.totalQuantity = 999;

    assert.throws(
      () => createReviewPayload(snapshot),
      /quantity/i
    );
  }
);

// =========================================================
// 09. BLOCK MISSING DTF PRINT SELECTION
// =========================================================

test(
  'rejects a design without a print selection',
  () => {
    const saved = savedFixture();

    saved.design.printing = {
      front: null,
      back: null,
      left_sleeve: null,
      right_sleeve: null
    };

    const snapshot = createSnapshot(saved);

    assert.throws(
      () => createReviewPayload(snapshot),
      /DTF print format/i
    );
  }
);

// =========================================================
// 10. BLOCK INVALID CUSTOMER NOTES
// =========================================================

test(
  'rejects customer notes exceeding the limit',
  () => {
    const snapshot = createSnapshot(savedFixture());

    assert.throws(
      () =>
        createReviewPayload(
          snapshot,
          {
            customerNote: 'x'.repeat(1001)
          }
        ),
      /1000/
    );
  }
);

// =========================================================
// 11. IMMUTABILITY
// =========================================================

test(
  'returns an immutable review payload',
  () => {
    const payload = payloadFixture();

    assert.equal(Object.isFrozen(payload), true);
    assert.equal(Object.isFrozen(payload.variants), true);
    assert.equal(Object.isFrozen(payload.variants[0]), true);
    assert.equal(Object.isFrozen(payload.local_draft), true);
  }
);

// =========================================================
// 12. DOES NOT MUTATE ORIGINAL SNAPSHOT
// =========================================================

test(
  'does not modify the original snapshot',
  () => {
    const snapshot = createSnapshot(savedFixture());
    const before = JSON.stringify(snapshot);

    createReviewPayload(snapshot);

    assert.equal(JSON.stringify(snapshot), before);
  }
);
