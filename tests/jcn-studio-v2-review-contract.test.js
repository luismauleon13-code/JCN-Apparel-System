'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {validateReviewRequest} = require('../backend/services/jcn-studio-v2-review-contract');
const sample = () => ({
  source: 'studio-v2',
  product_id: '05b19409-2c8c-421a-8446-6019ff531023',
  local_draft: {id: '72dfb7d9-f119-4d9d-b9b4-f43f7eb5d17d', revision: 1},
  variants: [{size: 'M', color: 'Navy Blue', quantity: 10}],
  prints: [{zone:'front',format:'a4_8_2x11_6'}],
  customer_note: 'Text should be centered'
});
test('valid submission contains selection but no authorization or pricing', () => {
  const value = validateReviewRequest(sample());
  assert.equal(value.total_quantity, 10);
  assert.equal(value.local_draft.revision, 1);
  assert.equal(value.customer_note, 'Text should be centered');
  assert.ok(!('status' in value));
  assert.ok(!('price' in value));
  assert.ok(!('customer_id' in value));
});
test('client cannot forge approval or price', () => {
  for(const field of ['approved','status','total_amount','user_id','checkout_ready']) {
    assert.throws(() => validateReviewRequest({...sample(),[field]: field === 'status' ? 'Approved' : true}), /Client cannot set/);
  }
});
test('rejects duplicate size/color combinations', () => {
  const request = sample(); request.variants.push({...request.variants[0],color:'navy blue'});
  assert.throws(() => validateReviewRequest(request), /Duplicate garment variant/);
});
test('rejects invalid quantities', () => {
  for(const quantity of [0,-1,1.5,1001,'10']) {
    const request = sample(); request.variants[0].quantity = quantity;
    assert.throws(() => validateReviewRequest(request), /Invalid size, color, or quantity/);
  }
});
test('rejects duplicate print zones and unknown formats', () => {
  const a = sample(); a.prints.push({...a.prints[0]});
  assert.throws(() => validateReviewRequest(a), /Duplicate print zone/);
  const b = sample(); b.prints[0].format='arbitrary';
  assert.throws(() => validateReviewRequest(b), /Invalid print zone or format/);
});
test('requires saved revision', () => {
  const request=sample(); request.local_draft.revision=0;
  assert.throws(() => validateReviewRequest(request), /Save the design/);
});
test('does not accept unsupported source', () => {
  assert.throws(() => validateReviewRequest({...sample(),source:'legacy'}), /Studio V2 design required/);
});
