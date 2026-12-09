
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createDesignerReadModel
} = require(
  '../backend/services/jcn-studio-v2-designer-read-model'
);

const CUSTOMER =
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const PRODUCT =
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const DRAFT =
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const REQUEST =
  'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const PATH =
  `${CUSTOMER}/${DRAFT}/1/art-sample.png`;

function fixture() {
  return {
    id: REQUEST,
    user_id: CUSTOMER,
    status: 'Submitted',

    design_data: {
      source: 'studio-v2',
      product_id: PRODUCT,
      local_draft: {
        id: DRAFT,
        revision: 1
      },

      variants: [
        {
          size: 'M',
          color: 'White',
          quantity: 2
        }
      ],

      prints: [
        {
          zone: 'front',
          format: 'a4_8_2x11_6'
        }
      ],

      total_quantity: 2,
      artwork_paths: [PATH]
    }
  };
}

test('maps existing designer review metadata', () => {
  const result = createDesignerReadModel(fixture());

  assert.equal(result.requestId, REQUEST);
  assert.equal(result.status, 'Submitted');
  assert.equal(result.garment.totalQuantity, 2);
  assert.equal(result.printing[0].zone, 'front');
  assert.equal(result.artwork.count, 1);
});

test('does not expose private artwork paths', () => {
  const result = createDesignerReadModel(fixture());

  assert.equal(
    JSON.stringify(result).includes(PATH),
    false
  );
});

test('does not claim approval or editable snapshots', () => {
  const result = createDesignerReadModel(fixture());

  assert.equal(
    result.editableSnapshotAvailable,
    false
  );

  assert.equal(result.productionApproved, false);
  assert.equal(result.checkoutAuthorized, false);
});

test('rejects foreign artwork paths', () => {
  const record = fixture();

  record.design_data.artwork_paths = [
    `other/${DRAFT}/1/art-sample.png`
  ];

  assert.throws(
    () => createDesignerReadModel(record),
    /references are invalid/
  );
});

test('rejects inconsistent quantities', () => {
  const record = fixture();

  record.design_data.total_quantity = 99;

  assert.throws(
    () => createDesignerReadModel(record),
    /quantity/
  );
});

test('rejects records without Studio V2 identity', () => {
  const record = fixture();

  record.design_data.source =
    'personal_fit_studio';

  assert.throws(
    () => createDesignerReadModel(record),
    /not a valid Studio V2/
  );
});

test('model and review decision are display-only allowlisted metadata',()=>{
  const row=fixture();row.design_data.production={model_id:'jcn-classic-regular-tee-v1',snapshot:{private:'hidden'}};
  row.design_data.review_decision='Rejected';
  const result=createDesignerReadModel(row);
  assert.equal(result.modelId,'jcn-classic-regular-tee-v1');assert.equal(result.reviewDecision,'Rejected');
  assert.equal(result.productionApproved,false);assert.equal(result.checkoutAuthorized,false);
  assert.doesNotMatch(JSON.stringify(result),/hidden/);
  row.design_data.production.model_id='../../private';row.design_data.review_decision='Approved';
  const invalid=createDesignerReadModel(row);assert.equal(invalid.modelId,null);assert.equal(invalid.reviewDecision,null);
});
