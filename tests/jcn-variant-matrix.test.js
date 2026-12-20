'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const matrix = require('../backend/services/jcn-variant-matrix');
const availability = require('../shared/js/jcn-variant-availability');
const rows = [
  {size:'S',color:'Gold',quantity:3}, {size:'S',color:'Black',quantity:0},
  {size:'M',color:'Gold',quantity:2}, {size:'M',color:'Black',quantity:8}
];
const snapshot = {quantity:13,colors:['Gold','Black'],sizes:[{size:'S',qty:3,length:'24'},{size:'M',qty:10}]};
const edit = {rows,snapshot,mode:'variant',revision:7};
const create = cells=>matrix.prepare({rows:cells},structuredClone(snapshot),true);
const local = {NODE_ENV:'development',SUPABASE_URL:require('../backend/services/jcn-production-origin.cjs').MAIN,
  JCN_MAIN_VARIANT_DRAFT_ENABLED:'true',JCN_MAIN_VARIANT_EXACT_ENABLED:'true',JCN_VARIANT_MATRIX_ENABLED:'true'};

test('matrix requires explicit flags and verified origin',()=>{
  const req = {headers:{host:'localhost:5500'},socket:{remoteAddress:'127.0.0.1'}};
  assert.equal(matrix.permitted(req,local),true);
  for(const key of ['JCN_MAIN_VARIANT_DRAFT_ENABLED','JCN_MAIN_VARIANT_EXACT_ENABLED','JCN_VARIANT_MATRIX_ENABLED']) {
    assert.equal(matrix.permitted(req,{...local,[key]:'false'}),false);
  }
  assert.equal(matrix.permitted(req,{...local,VERCEL_ENV:'preview'}),false);
  assert.equal(matrix.permitted({...req,socket:{remoteAddress:'192.0.2.1'}},local),false);
  assert.equal(matrix.permitted({...req,headers:{...req.headers,origin:'https://example.invalid'}},local),false);
});
test('matrix accepts confirmed zero and computes exact totals',()=>{
  const data = create(rows);
  assert.equal(data.product.quantity,13);
  assert.deepEqual(data.rows,rows);
});
test('matrix does not infer omitted, duplicate or malformed quantities',()=>{
  for(const quantity of [null,'',undefined,-1,2.5,2147483648,false,'3']) {
    assert.throws(()=>create([{...rows[0],quantity},...rows.slice(1)]));
  }
  assert.throws(()=>create(rows.slice(0,3)));
  assert.throws(()=>create([rows[0],rows[0],rows[2],rows[3]]));
  assert.throws(()=>create([{...rows[0],color:'Other'},...rows.slice(1)]));
});
test('expanded edit preserves original measurements and checks every new cell',()=>{
  const expanded=[...rows,{size:'L',color:'Gold',quantity:0},{size:'L',color:'Black',quantity:2},
    ...['S','M','L'].map(size=>({size,color:'Red',quantity:1}))];
  const product={colors:['Gold','Black','Red']};
  const result=matrix.prepare({...edit,rows:expanded},product,false,[{size:'L',width:'17'}]);
  assert.equal(product.sizes[0].length,'24');
  assert.equal(product.sizes[2].width,'17');
  assert.deepEqual(product.sizes.map(s=>s.qty),[4,11,3]);
  assert.equal(product.quantity,18);
  assert.equal(result.revision,7);
  assert.throws(()=>matrix.prepare({...edit,rows:expanded.slice(0,-1)},product,false));
  assert.throws(()=>matrix.prepare({...edit,rows:rows.slice(0,2)}, {colors:snapshot.colors},false));
});
test('stock-only changes cannot inject arbitrary size attributes or a missing revision',()=>{
  assert.throws(()=>matrix.prepare(edit,{colors:snapshot.colors},false,[{size:'S',qty:400}]));
  assert.throws(()=>matrix.prepare({...edit,revision:undefined},{colors:snapshot.colors},false));
});
test('cart reserves matching cells independently and retains shared legacy behavior',()=>{
  const text=fs.readFileSync('customer/js/customer-cart.js','utf8');
  const source=text.slice(text.indexOf('function getSizeStock('),text.indexOf('function getCartAvailability('));
  const product={...snapshot,inventory_mode:'variant',variant_stock:rows};
  const context={window:{JCNVariantAvailability:availability},cart:rows.map(r=>({...r,id:'p'})),
    selectedCartIndexes:new Set([0,1,2,3]),getCartProduct:()=>product,cartQuantity:item=>item.quantity,
    getCartSizes:p=>p.sizes};
  vm.runInNewContext(source,context);
  assert.equal(context.getSizeStock(context.cart[1]),0);
  assert.equal(context.getReservedCartQty(2,'M'),0);
  context.cart.push({...context.cart[2],quantity:1});
  context.selectedCartIndexes.add(4);
  assert.equal(context.getReservedCartQty(2,'M'),1);
  product.inventory_mode='legacy';
  assert.equal(context.getReservedCartQty(2,'M'),9);
  assert.equal(context.getSizeStock(context.cart[1]),3);
});
