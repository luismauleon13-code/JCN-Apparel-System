'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {verifiedPayableTotal,releaseBalanceSatisfied,assertRegularPayPalOrder}=require('../backend/services/unified-order-policy');
const source=fs.readFileSync(require.resolve('../server'),'utf8').replace(/\r\n/g, '\n');
function extract(start,end) {const a=source.indexOf(start),b=source.indexOf(end,a);assert.ok(a>=0&&b>a);return source.slice(a,b);}
function paymentContext() {
  const state={order:{id:'order-fixture',user_id:'customer-fixture',subtotal:200,delivery_fee:85,total_amount:285,
    payment_method:'PayPal',payment_status:'Unpaid',status:'Pending',paypal_order_id:null,paypal_capture_id:null},calls:[],updates:[]};
  const context={require,jcnAtomicPayPal:()=>null,console:{error(){},warn(){}},verifiedPayableTotal,assertRegularPayPalOrder,
    PAYPAL_PAYABLE_STATUSES:['Pending','Pending Payment'],PAYPAL_UNPAID_STATUSES:['Unpaid','Pending'],PAYPAL_BACKEND_URL:'https://fixture.invalid',
    getPayPalSystemOrder:async()=>({...state.order}),
    ensurePayPalOrderOwner:(order,customer)=>{if(order.user_id!==customer)throw Error('owner');},
    supabase:{from(){return {update(update){state.updates.push(update);const chain={eq(){return chain;},in(){return chain;},is(){return chain;},select(){return chain;},
      async maybeSingle(){Object.assign(state.order,update);return {data:{...state.order}};},then(resolve){Object.assign(state.order,update);resolve({data:{...state.order}});}};return chain;}};}},
    async paypalLiveRequest(path,options={}) {
      state.calls.push({path,options});
      if(path==='/v2/checkout/orders')return {id:'PAYPAL-FIXTURE'};
      if(path.endsWith('/capture')) {state.details.status='COMPLETED';state.details.purchase_units[0].payments={captures:[{id:'CAPTURE-FIXTURE',status:'COMPLETED',amount:{currency_code:'PHP',value:state.details.purchase_units[0].amount.value}}]};return state.details;}
      return structuredClone(state.details);
    }};
  vm.createContext(context);
  vm.runInContext(extract('function paypalAmount(order)', '// Browser submits a normal same-origin form.'),context);
  vm.runInContext(extract('function paypalResult(order', 'app.post("/api/paypal/capture-order"'),context);
  return {state,context};
}
test('PayPal create uses verified full amount, reference, and stable provider request key',async()=>{
  const {context:c,state:s}=paymentContext();
  const result=await c.createPayPalOrder(s.order.id,s.order.user_id);
  assert.equal(result.actual_amount,'285.00');
  assert.equal(s.calls[0].options.body.purchase_units[0].amount.value,'285.00');
  assert.equal(s.calls[0].options.body.purchase_units[0].reference_id,s.order.id);
  assert.match(s.calls[0].options.requestId,/^[a-f0-9]{38}$/);
  await assert.rejects(c.createPayPalOrder(s.order.id,s.order.user_id),/Existing payment/);
  assert.equal(s.calls.length,1);
});
test('legacy PHP 1 inconsistency makes no provider request',async()=>{
  const {context:c,state:s}=paymentContext();s.order.total_amount=1;
  await assert.rejects(c.createPayPalOrder(s.order.id,s.order.user_id),/reconciliation/);
  assert.equal(s.calls.length,0);
});
test('capture and repeated callback recognize the same receipt without a second capture',async()=>{
  const {context:c,state:s}=paymentContext();s.order.paypal_order_id='PAYPAL-FIXTURE';
  s.details={id:'PAYPAL-FIXTURE',intent:'CAPTURE',status:'APPROVED',purchase_units:[{reference_id:s.order.id,amount:{currency_code:'PHP',value:'285.00'}}]};
  assert.equal((await c.capturePayPalOrder(s.order.id,'PAYPAL-FIXTURE',s.order.user_id)).success,true);
  assert.equal(s.order.payment_status,'Paid');
  assert.equal((await c.capturePayPalOrder(s.order.id,'PAYPAL-FIXTURE',s.order.user_id)).success,true);
  assert.equal(s.calls.filter(call=>call.path.endsWith('/capture')).length,1);
  assert.equal(s.updates.length,1);
});
test('underpriced provider approval and cancelled order cannot be captured',async()=>{
  for(const cancelled of [false,true]) {
    const {context:c,state:s}=paymentContext();s.order.paypal_order_id='PAYPAL-FIXTURE';
    if(cancelled)s.order.status='Cancelled';
    s.details={id:'PAYPAL-FIXTURE',intent:'CAPTURE',status:'APPROVED',purchase_units:[{reference_id:s.order.id,amount:{currency_code:'PHP',value:cancelled?'285.00':'1.00'}}]};
    await assert.rejects(c.capturePayPalOrder(s.order.id,'PAYPAL-FIXTURE',s.order.user_id),/no new capture/);
    assert.equal(s.calls.filter(call=>call.path.endsWith('/capture')).length,0);
    assert.equal(s.updates.length,0);
  }
});
test('server release boundary blocks mislabeled partially paid order before cashier RPC',async()=>{
  let calls=0;
  const c={releaseBalanceSatisfied,cashierValidId:()=>true,console,
    supabase:{from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{payment_status:'Paid',total_amount:100,amount_paid:50,outstanding_balance:50}})})})}),
      rpc:async()=>{calls++;return {};}}};
  vm.createContext(c);vm.runInContext(extract('function cashierActionHandler(action)', 'app.post(\n  "/api/cashier/orders/:id/verify-order"'),c);
  const res={status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
  await c.cashierActionHandler('release')({params:{id:'fixture'},body:{revision:1},get:()=> 'valid-idempotency-key',staff:{id:'staff'}},res);
  assert.equal(res.code,409);assert.equal(calls,0);
});

test('actual legacy server create/capture reject bulk and string encoded custom orders before provider calls',async()=>{
  for(const inventory_items of [[{source:'studio-v2',quantity:10}],JSON.stringify([{approved_design_id:'design',quantity:1}]),'{broken']) {
    const {context:c,state:s}=paymentContext();s.order.inventory_items=inventory_items;s.order.paypal_order_id='PAYPAL-FIXTURE';
    await assert.rejects(c.createPayPalOrder(s.order.id,s.order.user_id),/dedicated verified/);
    await assert.rejects(c.capturePayPalOrder(s.order.id,'PAYPAL-FIXTURE',s.order.user_id),/dedicated verified/);
    assert.equal(s.calls.length,0);assert.equal(s.updates.length,0);
  }
});
