'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {requiresBulkPaymentIsolation,verifiedPayableTotal,assertRegularPayPalOrder}=require('../backend/services/unified-order-policy');
const base={payment_method:'PayPal',subtotal:3000,delivery_fee:180,total_amount:3180,payment_status:'Pending'};
test('bulk classification aggregates stored customized quantities and rejects malformed values',()=>{
 for(const order of [{inventory_items:[{source:'studio-v2',quantity:6},{approved_design_id:'x',quantity:4}]},{inventory_items:JSON.stringify([{is_customized:true,quantity:'10'}])},{inventory_items:[{source:'studio-v2',quantity:'bad'}]},{inventory_items:'invalid'},{payment_status:'Partially Paid'},{required_downpayment:1},{bulk_payment:{}}]){
  assert.equal(requiresBulkPaymentIsolation({...base,...order}),true);assert.throws(()=>verifiedPayableTotal({...base,...order}),/deposit/);
 }
});
test('regular large orders and approved 1–9 full payment remain eligible for their correct workflow',()=>{
 const regular={...base,inventory_items:[{product_id:'p',quantity:30}]};assert.doesNotThrow(()=>assertRegularPayPalOrder(regular));assert.equal(verifiedPayableTotal(regular),'3180.00');
 const custom={...base,inventory_items:[{source:'studio-v2',quantity:9}]};assert.equal(requiresBulkPaymentIsolation(custom),false);assert.equal(verifiedPayableTotal(custom),'3180.00');assert.throws(()=>assertRegularPayPalOrder(custom),/dedicated/);
});
test('refund markers prevent full payment reuse',()=>{for(const marker of [{paypal_refund_id:'r'},{refunded_at:'2026-12-12'}])assert.throws(()=>verifiedPayableTotal({...base,...marker}),/Refunded/);});
function ui(opts={}){
 const source=fs.readFileSync('customer/js/customer-orders.js','utf8');const a=source.indexOf('async function refreshSelectedBulkLedger('),b=source.indexOf('/* ============================================',a);assert.ok(a>=0&&b>a);
 const order={id:'o'},target={innerHTML:'unavailable'},calls=[];
 const c={window:{location:{protocol:'http:',hostname:'127.0.0.1',port:'5000',...opts.location}},localStorage:{getItem:()=> 'token'},allOrders:[order],selectedOrderId:'o',bulkLedgerRequestId:1,document:{getElementById:()=>target},bulkOrderPaymentSummary:o=>o.bulk_payment?'verified':'unavailable',fetch:async(url,init)=>{calls.push({url,init});if(opts.stale)c.bulkLedgerRequestId++;return {ok:!opts.error,json:async()=>({success:true,bulk_payment:{order_id:'o',payment_enabled:false,actual_payments_enabled:false,...opts.ledger}})};}};
 vm.createContext(c);vm.runInContext(source.slice(a,b),c);return {run:()=>c.refreshSelectedBulkLedger(order,1),order,target,calls};
}
test('selected order ledger uses authenticated GET only, no payment submission',async()=>{for(const port of ['5000','5500']){const h=ui({location:{port}});await h.run();assert.equal(h.calls.length,1);assert.equal(h.calls[0].url,'/api/customer/studio-v2/bulk-orders/o/payment');assert.equal(h.calls[0].init.method,undefined);assert.equal(h.calls[0].init.headers.Authorization,'Bearer token');assert.equal(h.target.innerHTML,'verified');}});
test('ledger request ignores hosted, stale, foreign, active-payment and failed responses',async()=>{for(const opts of [{location:{hostname:'example.com'}},{stale:true},{ledger:{order_id:'foreign'}},{ledger:{payment_enabled:true}},{error:true}]){const h=ui(opts);await h.run();assert.equal(h.target.innerHTML,'unavailable');assert.equal(h.order.bulk_payment,undefined);assert.equal(h.calls.length,opts.location?0:1);}for(const location of [{protocol:'https:'},{protocol:undefined},{port:'5001'},{hostname:'example.com',port:'5500'}]){const h=ui({location});await h.run();assert.equal(h.calls.length,0);assert.equal(h.target.innerHTML,'unavailable');assert.equal(h.order.bulk_payment,undefined);}});

test('mounted dedicated cancellation handler blocks bulk and refund markers before mutation (isolated dependency adapter)',async()=>{
 const path='backend/services/jcn-studio-v2-paypal-routes.js';const source=fs.readFileSync(path,'utf8');
 const exports={};const scope={module:{exports},URL,URLSearchParams,Number,require:name=>{
  if(name==='./jcn-studio-v2-cod-order')return {createStudioPayPalOrder:async()=>{throw Error('Unexpected checkout');}};
  if(name==='./jcn-studio-v2-paypal-payment')return {createStudioPayPalPayment:()=>({})}; // unrelated configuration factory only
  if(name==='./unified-order-policy')return require('../backend/services/unified-order-policy');throw Error('Unexpected dependency');
 }};vm.createContext(scope);vm.runInContext(source,scope);
 const id='22222222-2222-4222-8222-222222222222',customer='11111111-1111-4111-8111-111111111111',review='33333333-3333-4333-8333-333333333333';
 for(const change of [{quantity:10},{quantity:2,refund:true}]){
  const routes={},calls=[];const order={id,user_id:customer,payment_method:'PayPal',payment_status:'Unpaid',status:'Pending Payment',stock_reserved_at:'fixture',checkout_request_id:review,inventory_items:[{source:'studio-v2',is_customized:true,approved_design_id:review,quantity:change.quantity}],...(change.refund?{paypal_refund_id:'refund'}:{})};
  scope.module.exports.mountStudioPayPalRoutes({app:{get(){},post:(p,...handlers)=>routes[p]=handlers},supabase:{rpc:async()=>{calls.push('rpc');return {}; }},env:{JCN_STUDIO_V2_PAYPAL_TEST_CUSTOMER_ID:customer},authenticate(){},provider:async()=>{calls.push('provider');},getOrder:async()=>order});
  let code=200;const res={set(){},status(n){code=n;return this;},json(){return this;}};await routes['/api/paypal/studio-v2/cancel-order'].at(-1)({customer:{id:customer},body:{system_order_id:id},headers:{},socket:{remoteAddress:'127.0.0.1',localAddress:'127.0.0.1'}},res);assert.equal(code,409);assert.deepEqual(calls,[]);
 }
});
