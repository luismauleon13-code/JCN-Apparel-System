const test=require('node:test');
const assert=require('node:assert/strict');
const {prepare}=require('../customer/js/jcn-studio-v2-cart-contract');
test('Studio cart preparation retains one saved revision and variants but never creates a purchasable price or asset',()=>{
  const saved={record:{id:'draft1',revision:3},design:{productId:'tee',printing:{front:'a4'},
    variants:[{size:'M',color:'Black',quantity:2,price:1}],total:1,image:'blob:local'}};
  const result=prepare(saved);
  assert.deepEqual(result.localDraft,{id:'draft1',revision:3});
  assert.equal(result.checkoutReady,false);assert.equal(result.purchasable,false);
  assert.equal(result.blockers.length,4);
  assert.deepEqual(result.variants,[{size:'M',color:'Black',quantity:2}]);
  assert.equal(result.total,undefined);assert.equal(result.image,undefined);
  saved.design.variants[0].quantity=20;assert.equal(result.variants[0].quantity,2);
});
test('cart preparation refuses an unsaved or variant-free design',()=>{
  assert.throws(()=>prepare({}));
  assert.throws(()=>prepare({record:{id:'draft',revision:1},design:{productId:'tee',variants:[]}}));
});
