
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  validateStudioSnapshot,
  SnapshotValidationError
} = require(
  '../backend/services/jcn-studio-v2-snapshot-validator'
);

const CUSTOMER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PRODUCT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DRAFT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function fixture() {
  const snapshot = {
    version: 1,
    source: 'studio-v2',
    purchasable: false,
    checkoutReady: false,

    localDraft: {
      id: DRAFT,
      revision: 3,
      reviewRevision: 3
    },

    garment: {
      productId: PRODUCT,
      totalQuantity: 2,
      variants: [
        { size: 'M', color: 'White', quantity: 2 }
      ]
    },

    design: {
      printing: {
        front: 'a4_8_2x11_6',
        back: null
      },
      layers: {
        front: [{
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
        }],
        back: []
      },
      history: { undo: [], redo: [] }
    },

    artwork: []
  };

  const reviewPayload = {
    source: 'studio-v2',
    product_id: PRODUCT,

    local_draft: {
      id: DRAFT,
      revision: 3
    },

    variants: [
      { size: 'M', color: 'White', quantity: 2 }
    ],

    prints: [
      { zone: 'front', format: 'a4_8_2x11_6' }
    ]
  };

  return { snapshot, reviewPayload, customerId: CUSTOMER };
}

test('validates a saved design and generates SHA-256', () => {
  const result = validateStudioSnapshot(fixture());
  assert.match(result.sha256, /^[a-f0-9]{64}$/);
  assert.equal(result.snapshot.draft.revision, 3);
  assert.equal(result.snapshot.layers.front[0].text, 'JCN Apparel');
});

test('produces stable hashes for identical content', () => {
  const a = validateStudioSnapshot(fixture());
  const b = validateStudioSnapshot(fixture());
  assert.equal(a.sha256, b.sha256);
});

test('rejects mismatched draft revisions', () => {
  const value = fixture();
  value.reviewPayload.local_draft.revision = 4;
  assert.throws(
    () => validateStudioSnapshot(value),
    SnapshotValidationError
  );
});

test('rejects mismatched garment quantities', () => {
  const value = fixture();
  value.snapshot.garment.totalQuantity = 100;
  assert.throws(
    () => validateStudioSnapshot(value),
    /quantities/
  );
});

test('rejects mismatched DTF print settings', () => {
  const value = fixture();
  value.reviewPayload.prints[0].format = 'pocket_3x3';
  assert.throws(
    () => validateStudioSnapshot(value),
    /print zones/
  );
});

test('rejects duplicate layer identifiers', () => {
  const value = fixture();
  value.snapshot.design.layers.back.push({
    ...value.snapshot.design.layers.front[0],
    side: 'back'
  });

  assert.throws(
    () => validateStudioSnapshot(value),
    /duplicate design layer/
  );
});

test('rejects missing image artwork references', () => {
  const value = fixture();

  value.snapshot.design.layers.front.push({
    id: 2,
    side: 'front',
    kind: 'image',
    assetId: 'missing-logo',
    sourcePixels: { width: 100, height: 100 },
    x: 50, y: 50, scale: 100, rotate: 0,
    opacity: 100, hidden: false, locked: false
  });

  assert.throws(
    () => validateStudioSnapshot(value),
    /missing artwork/
  );
});

test('rejects oversized snapshots', () => {
  const value = fixture();
  value.snapshot.untrustedPadding = 'x'.repeat(300000);

  assert.throws(
    () => validateStudioSnapshot(value),
    /size limit/
  );
});

test('does not copy unauthorized pricing fields', () => {
  const value = fixture();

  value.snapshot.price = 1;
  value.snapshot.approved = true;

  const result = validateStudioSnapshot(value);

  assert.equal(
    Object.hasOwn(result.snapshot, 'price'),
    false
  );

  assert.equal(
    Object.hasOwn(result.snapshot, 'approved'),
    false
  );

  assert.equal(result.snapshot.authorization.checkoutAuthorized, false);
});

test('rejects invalid authenticated customer identity', () => {
  const value = fixture();
  value.customerId = 'stranger';

  assert.throws(
    () => validateStudioSnapshot(value),
    /customer identity/
  );
});
