const test = require('node:test');
const assert = require('node:assert/strict');
const {makePayload, formatKey} = require('../customer/js/jcn-studio-v2-quote-review');
const mockDtf = {find: id => ({a:{widthIn:3,heightIn:3},b:{widthIn:8.2,heightIn:11.6}}[id])};
const base = {source:'studio-v2', purchasable:false, localDraft:{id:'draft-1',revision:1},productId:'sample',variants:[{size:'M',color:'Navy Blue',quantity:2}],printing:{front:'a',back:'b'}};
test('maps saved design selection into quote payload', () => {
 const p=makePayload(base,mockDtf);
 assert.deepEqual(p.prints,[{zone:'front',format:'pocket_3x3'},{zone:'back',format:'a4_8_2x11_6'}]);
 assert.equal(p.variants[0].quantity,2);
 assert.equal(p.product_id,'sample');
});
test('unknown DTF format fails closed',()=>assert.throws(()=>formatKey('unknown',mockDtf),/Unknown DTF/));
test('unsaved draft fails closed',()=>assert.throws(()=>makePayload({...base,localDraft:null},mockDtf),/Save the design/));
test('no print selections fails closed',()=>assert.throws(()=>makePayload({...base,printing:{}},mockDtf),/Choose a DTF/));
test('does not return or accept price or approval flags',()=>{
 const p=makePayload({...base,price:0,approved:true},mockDtf);
 assert.equal('price' in p,false);
 assert.equal('approved' in p,false);
});
