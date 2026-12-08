
'use strict';

/* =========================================================
   JCN STUDIO V2 — DESIGN SNAPSHOT TESTS
   Phase 1H.4
========================================================= */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createSnapshot,
  DesignSnapshotError
} = require(
  '../customer/js/jcn-studio-v2-design-snapshot'
);

const DRAFT =
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const PRODUCT =
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function fixture() {
  return {
    record: {
      id: DRAFT,
      revision: 3
    },

    reviewRevision: 3,

    design: {
      format: 1,
      productId: PRODUCT,
      modelId: 'shirt-model',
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
            name: 'Hello',
            text: 'Hello JCN',
            font: 'Arial',
            color: '#ffffff',
            x: 50,
            y: 40,
            scale: 100,
            rotate: 15,
            opacity: 100,
            hidden: false,
            locked: false
          },
          {
            id: 2,
            side: 'front',
            kind: 'image',
            name: 'Logo',
            assetId: 'logo-1',
            sourcePixels: {
              width: 100,
              height: 100
            },
            x: 50,
            y: 50,
            scale: 80,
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
        back: null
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

    assets: new Map([
      [
        'logo-1',
        new Blob(
          [Buffer.from('fixture')],
          { type: 'image/png' }
        )
      ]
    ])
  };
}

test(
  'preserves garment variants and total quantity',
  () => {
    const snapshot = createSnapshot(fixture());

    assert.equal(
      snapshot.garment.totalQuantity,
      5
    );

    assert.equal(
      snapshot.garment.variants.length,
      2
    );

    assert.equal(
      snapshot.localDraft.revision,
      3
    );
  }
);

test(
  'preserves text and image layer transforms',
  () => {
    const snapshot = createSnapshot(fixture());

    const text =
      snapshot.design.layers.front[0];

    const image =
      snapshot.design.layers.front[1];

    assert.equal(text.text, 'Hello JCN');
    assert.equal(text.rotate, 15);
    assert.equal(text.x, 50);

    assert.equal(image.assetId, 'logo-1');
    assert.equal(image.scale, 80);
  }
);

test(
  'preserves DTF printing selection',
  () => {
    const snapshot = createSnapshot(fixture());

    assert.equal(
      snapshot.design.printing.front,
      'a4_8_2x11_6'
    );
  }
);

test(
  'references original artwork without embedding blob bytes',
  () => {
    const snapshot = createSnapshot(fixture());

    assert.equal(snapshot.artwork.length, 1);
    assert.equal(
      snapshot.artwork[0].assetId,
      'logo-1'
    );

    assert.equal(
      Object.hasOwn(snapshot.artwork[0], 'blob'),
      false
    );
  }
);

test(
  'rejects missing original artwork',
  () => {
    const saved = fixture();
    saved.assets.clear();

    assert.throws(
      () => createSnapshot(saved),
      DesignSnapshotError
    );
  }
);

test(
  'rejects invalid draft identifiers',
  () => {
    const saved = fixture();

    saved.record.id = 'legacy-id';

    assert.throws(
      () => createSnapshot(saved),
      /UUID draft/
    );
  }
);

test(
  'does not authorize checkout or approval',
  () => {
    const snapshot = createSnapshot(fixture());

    assert.equal(snapshot.purchasable, false);
    assert.equal(snapshot.checkoutReady, false);

    assert.equal(
      snapshot.readiness.designerApproved,
      false
    );

    assert.equal(
      snapshot.readiness.checkoutAuthorized,
      false
    );
  }
);

test(
  'does not mutate the original saved design',
  () => {
    const saved = fixture();
    const snapshot = createSnapshot(saved);

    snapshot.design.layers.front[0].text =
      'Modified preview';

    assert.equal(
      saved.design.layers.front[0].text,
      'Hello JCN'
    );
  }
);
