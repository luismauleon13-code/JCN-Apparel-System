'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {verifiedPayableTotal,releaseBalanceSatisfied,assertRegularPayPalOrder}=require('../backend/services/unified-order-policy');
const source=fs.readFileSync(require.resolve('../server'),'utf8').replace(/\r\n/g, '\n');
function extract(start,end) {const a=source.indexOf(start),b=source.indexOf(end,a);assert.ok(a>=0&&b>a);return source.slice(a,b);}
const {fixture,uid,oid}=require('./helpers/regular-paypal-harness.cjs');
test('PayPal create preserves original total and charges PHP 1 with stable reference and key',async()=>{
 const {context:c,state:s}=fixture();
 const result=await c.createPayPalOrder(oid,uid,true);
 assert.equal(result.actual_amount,'1.00');assert.equal(result.original_amount,285);assert.equal(result.discount_amount,284);
 const call=s.calls.find(x=>x.path==='/v2/checkout/orders');assert.equal(call.options.body.purchase_units[0].amount.value,'1.00');assert.equal(call.options.body.purchase_units[0].reference_id,oid);assert.match(call.options.requestId,/^[a-f0-9]{38}$/);
 await c.createPayPalOrder(oid,uid,true);assert.equal(s.calls.filter(x=>x.path==='/v2/checkout/orders').length,1);assert.equal(s.order.total_amount,285);
});
test('historical PHP 1 inconsistency and manipulated gross make no provider request',async()=>{
 for(const historical of [true,false]){const {context:c,state:s}=fixture();s.order.total_amount=1;if(historical)delete s.order.paypal_pricing_policy;
 await assert.rejects(c.createPayPalOrder(oid,uid,true),/Historical|total mismatch/);assert.equal(s.calls.length,0);assert.equal(s.rpcs.length,0);}
});
test('capture and repeated callback recognize the same receipt without a second capture',async()=>{
 const {context:c,state:s,linked}=fixture();linked();const result=await c.capturePayPalOrder(oid,'PP1',uid);assert.equal(result.success,true);assert.equal(result.paid_amount,1);assert.equal(result.original_amount,285);assert.equal(result.outstanding_balance,0);assert.equal(s.order.payment_status,'Paid');
 assert.equal((await c.capturePayPalOrder(oid,'PP1',uid)).success,true);assert.equal(s.calls.filter(x=>x.path.endsWith('/capture')).length,1);assert.equal(s.settlements,1);
});
test('wrong amount, merchant and cancelled order cannot be captured',async()=>{
 for(const reason of ['amount','merchant','cancelled']){const {context:c,state:s,linked}=fixture();linked();if(reason==='amount')s.details.purchase_units[0].amount.value='0.01';if(reason==='merchant')s.details.purchase_units[0].payee.merchant_id='WRONG';if(reason==='cancelled')s.order.status='Cancelled';
 await assert.rejects(c.capturePayPalOrder(oid,'PP1',uid),/mismatch|no new capture/i);assert.equal(s.calls.filter(x=>x.path.endsWith('/capture')).length,0);assert.equal(s.rpcs.length,0);}
});
test('server release boundary blocks mislabeled partially paid order before cashier RPC',async()=>{
  let calls=0;
  const c={releaseBalanceSatisfied,cashierValidId:()=>true,console,
  cashierBulkLedger:require('../backend/services/jcn-bulk-cashier-ledger'),readCashierBulkOrders:async()=>new Map(),
    supabase:{from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{payment_status:'Paid',total_amount:100,amount_paid:50,outstanding_balance:50}})})})}),
      rpc:async()=>{calls++;return {};}}};
  vm.createContext(c);vm.runInContext(extract('function cashierActionHandler(action)', 'app.post(\n  "/api/cashier/orders/:id/verify-order"'),c);
  const res={status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
  await c.cashierActionHandler('release')({params:{id:'fixture'},body:{revision:1},get:()=> 'valid-idempotency-key',staff:{id:'staff'}},res);
  assert.equal(res.code,409);assert.match(res.body.message,/zero outstanding balance/);assert.equal(calls,0);
});


test('actual regular server create/capture reject bulk and string encoded custom orders before provider calls',async()=>{
 for(const inventory_items of [[{source:'studio-v2',quantity:10}],JSON.stringify([{approved_design_id:'design',quantity:1}]),'{broken']){const {context:c,state:s,linked}=fixture();linked();s.order.inventory_items=inventory_items;
 await assert.rejects(c.createPayPalOrder(oid,uid,true),/dedicated verified/);await assert.rejects(c.capturePayPalOrder(oid,'PP1',uid),/dedicated verified/);assert.equal(s.calls.length,0);assert.equal(s.rpcs.length,0);}
});
test('disabled regular checkout or missing owner approval blocks creation before reads and writes',async()=>{
 for(const key of ['JCN_REGULAR_PAYPAL_ENABLED','JCN_REGULAR_PAYPAL_OWNER_APPROVED']){const {context:c,state:s}=fixture();c.process.env[key]='false';await assert.rejects(c.createPayPalOrder(oid,uid,true),/temporarily unavailable/);assert.equal(s.reads,0);assert.equal(s.calls.length,0);assert.equal(s.rpcs.length,0);}
});
test('disabled regular checkout or wrong mode blocks capture before reads and writes',async()=>{
 for(const [key,value] of [['JCN_REGULAR_PAYPAL_ENABLED','false'],['JCN_PAYPAL_CHECKOUT_MODE','legacy']]){const {context:c,state:s,linked}=fixture();linked();c.process.env[key]=value;await assert.rejects(c.capturePayPalOrder(oid,'PP1',uid),/temporarily unavailable/);assert.equal(s.reads,0);assert.equal(s.calls.length,0);assert.equal(s.rpcs.length,0);}
});
test('uncertain capture claim never sends a second capture',async()=>{
 const {context:c,state:s,linked,now}=fixture();linked();s.order.paypal_capture_started_at=now;await assert.rejects(c.capturePayPalOrder(oid,'PP1',uid),/not verified as completed/);assert.equal(s.calls.filter(x=>x.path.endsWith('/capture')).length,0);assert.equal(s.settlements,0);
});
test('wrong customer is rejected before provider or RPC calls',async()=>{
 const {context:c,state:s,linked}=fixture();linked();await assert.rejects(c.createPayPalOrder(oid,'other',true),/cannot pay/);await assert.rejects(c.capturePayPalOrder(oid,'PP1','other'),/cannot pay/);assert.equal(s.calls.length,0);assert.equal(s.rpcs.length,0);
});
