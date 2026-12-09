
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  safeDesignerResponse
} = require('../backend/services/jcn-studio-v2-designer-response');

const ID = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const PRODUCT = '33333333-3333-4333-8333-333333333333';
const DRAFT = '44444444-4444-4444-8444-444444444444';

function sample() {
  return {
    id: ID,
    user_id: USER,
    customer_name: 'Test Customer',
    customer_email: 'private@example.com',
    apparel_type: 'T-Shirt',
    apparel_size: 'M',
    apparel_color: 'Black',
    status: 'Submitted',
    revision: 0,
    designer_notes: '',
    created_at: '2026-01-01T00:00:00Z',
    design_data: {
      source: 'studio-v2',
      product_id: PRODUCT,
      local_draft: {
        id: DRAFT,
        revision: 1
      },
      variants: [
        { size: 'M', color: 'Black', quantity: 1 }
      ],
      prints: [
        { zone: 'front', format: 'a4_8_2x11_6' }
      ],
      total_quantity: 1,
      artwork_paths: [
        `${USER}/${DRAFT}/1/art-test.png`
      ],
      production: {
        sha256: 'a'.repeat(64),
        secret: 'private-production-data'
      },
      studio_approval: {
        signature: 'private-signature'
      }
    }
  };
}

test('returns required designer fields', () => {
  const result = safeDesignerResponse(sample());

  assert.equal(result.id, ID);
  assert.equal(result.customer_name, 'Test Customer');
  assert.equal(result.status, 'Submitted');
  assert.equal(result.revision, 0);
  assert.equal(result.studio_review.source, 'studio-v2');
});

test('does not expose private customer email', () => {
  const result = safeDesignerResponse(sample());

  assert.equal(result.customer_email, undefined);
});

test('does not expose private artwork paths', () => {
  const result = safeDesignerResponse(sample());
  const serialized = JSON.stringify(result);

  assert.equal(serialized.includes('art-test.png'), false);
});

test('does not expose approval signatures', () => {
  const serialized = JSON.stringify(
    safeDesignerResponse(sample())
  );

  assert.equal(
    serialized.includes('private-signature'),
    false
  );
});

test('does not expose production snapshots', () => {
  const serialized = JSON.stringify(
    safeDesignerResponse(sample())
  );

  assert.equal(
    serialized.includes('private-production-data'),
    false
  );
});

test('rejects invalid Studio V2 data', () => {
  const row = sample();
  row.design_data.source = 'legacy';

  assert.throws(() => safeDesignerResponse(row));
});

test('explicit nested allowlists preserve dashboard shape and discard untrusted enrichment properties', () => {
  const row=sample();
  row.design_data.review_decision='Rejected';row.design_data.production.model_id='jcn-classic-regular-tee-v1';
  row.design_data.quote={subtotal:1};row.design_data.proofs=[{side:'front',url:'https://untrusted.invalid'}];
  row.design_data.variants[0].private_field='must-not-escape';
  const quote={currency:'PHP',product_id:PRODUCT,product_title:'Fixture Tee',total_quantity:1,
    garment_unit_price:100,print_unit_price:10,unit_price:110,subtotal:110,signature:'must-not-escape',production:{private:true}};
  const result=safeDesignerResponse(row,{quote,proofs:[{side:'front',url:'https://fixture.supabase.co/signed?token=mock',path:'must-not-escape'}]});
  assert.deepEqual(result.design_data,{source:'studio-v2',review_decision:'Rejected'});
  assert.equal(result.studio_review.model_id,'jcn-classic-regular-tee-v1');
  assert.equal(result.studio_review.variants[0].private_field,undefined);
  assert.equal(result.studio_review.prints[0].format,'a4_8_2x11_6');assert.equal(result.studio_review.quote.subtotal,110);
  assert.deepEqual(result.studio_review.proofs,[{side:'front',url:'https://fixture.supabase.co/signed?token=mock'}]);
  assert.doesNotMatch(JSON.stringify(result),/must-not-escape|untrusted.invalid|private-signature|private-production-data/);
});

test('record-supplied quotes and URLs never become trusted enrichments', () => {
  const row=sample();row.design_data.quote={subtotal:1};row.design_data.proofs=[{side:'front',url:'https://untrusted.invalid'}];
  const result=safeDesignerResponse(row);
  assert.equal(result.studio_review.quote,null);assert.deepEqual(result.studio_review.proofs,[]);
  const unsafe=safeDesignerResponse(row,{quote:{subtotal:NaN},proofs:[{side:'front',url:'javascript:alert(1)'},{side:'back',url:'https://user:password@example.invalid'}]});
  assert.equal(unsafe.studio_review.quote,null);assert.deepEqual(unsafe.studio_review.proofs,[]);
});

