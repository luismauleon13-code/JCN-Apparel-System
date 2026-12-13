"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createBulkPaymentService,identity}=require("../backend/services/jcn-studio-v2-bulk-payment");
const {createBulkStaffFixture}=require("../backend/services/jcn-studio-v2-bulk-staff");
const view=require("../customer/js/jcn-studio-v2-bulk-payment-view");
const C="11111111-1111-4111-8111-111111111111", O="22222222-2222-4222-8222-222222222222", OTHER="33333333-3333-4333-8333-333333333333";
function fixture(){
 const plan={order_id:O,customer_id:C,reservation_active:true,custom_quantity:20,environment:"sandbox",subtotal_minor:700000,shipping_minor:20000,total_minor:720000,initial_due_minor:370000,balance_due_minor:350000,amount_paid_minor:0,outstanding_minor:720000,payment_status:"Unpaid",attempts:{}};
 const calls=[], orders={}, receipts={}, settings={};
 const opts={env:{NODE_ENV:"test",JCN_BULK_PAYMENT_SANDBOX_ENABLED:"true",JCN_PAYPAL_ENVIRONMENT:"sandbox",JCN_PAYPAL_CAPSTONE_TEST_MODE:"false"},fixtureOnly:true,localRequest:true,merchantId:"FIXTURE-MERCHANT",
 readOwnedPlan:async ({customerId,orderId})=>customerId===C&&orderId===O?structuredClone(plan):null,
 rpc:async(name,x)=>{
   calls.push(["rpc",x.p_action||"create_claim",x.p_stage]);assert.equal(x.p_order_id,O);assert.equal(x.p_customer_id,C);
   if(name==="jcn_studio_v2_bulk_claim_create_v1"){
     const a=plan.attempts[x.p_stage];
     if(!a||a.request_id!==x.p_request_id||a.create_claimed_at||a.paypal_order_id)return {data:false};
     if(settings.claimError)return {error:{message:"Fixture denial"}};
     if(settings.claimDenied)return {data:false};
     if(settings.claimMalformed)return {data:"true"};
     a.create_claimed_at="2026-12-12T09:59:00Z";return {data:true};
   }
   assert.equal(name,"jcn_studio_v2_bulk_payment_v1");
   const s=x.p_stage,due=s==="deposit"?370000:350000;let a=plan.attempts[s],claim=false;
   if(x.p_action==="prepare"){
     if(settings.rpcFail)return {error:{message:"Fixture reject"}};
     if(!a)a=plan.attempts[s]={request_id:x.p_request_id,paypal_order_id:null};
   }else if(!a||a.request_id!==x.p_request_id||!a.create_claimed_at)return {error:{}};
   else if(x.p_action==="bind")a.paypal_order_id=x.p_paypal_id;
   else if(x.p_action==="claim"){
     if(!a.claimed_at){a.claimed_at="2026-12-12T10:00:00Z";claim=true;}
   }else if(x.p_action==="settle"){
     assert.equal(x.p_amount_minor,due);assert.equal(x.p_currency,"PHP");
     if(!a.claimed_at||a.paypal_order_id!==x.p_paypal_id)return {error:{}};
     if(receipts[s]&&receipts[s]!==x.p_capture_id)return {error:{}};
     if(!receipts[s]){receipts[s]=x.p_capture_id;plan.amount_paid_minor+=due;plan.outstanding_minor=plan.total_minor-plan.amount_paid_minor;plan.payment_status=plan.outstanding_minor===0?"Paid":"Partially Paid";}
   }
   return {data:{order_id:O,stage:s,request_id:a.request_id,paypal_order_id:a.paypal_order_id,expected_minor:due,capture_claimed:claim,amount_paid_minor:plan.amount_paid_minor,outstanding_minor:plan.outstanding_minor,payment_status:plan.payment_status}};
 },provider:async(path,op)=>{
   calls.push(["provider",op.method,path]);
   if(path==="/v2/checkout/orders"){
     if(settings.createTimeout)throw Error("Uncertain create");
     const u=op.body.purchase_units[0];const s=u.reference_id.split(":").at(-1),id=s.toUpperCase()+"-ORDER";
     orders[id]={id,intent:"CAPTURE",status:"CREATED",purchase_units:[{...u,payee:{merchant_id:"FIXTURE-MERCHANT"}}],links:[{rel:"approve",href:"https://www.sandbox.paypal.com/checkoutnow?token="+id}]};
     return {id};
   }
   const id=path.split("/")[4],d=orders[id];assert.ok(d);
   if(path.endsWith("/capture")){
     if(settings.captureTimeout)throw Error("Uncertain capture");
     d.status="COMPLETED";d.purchase_units[0].payments={captures:[{id:id+"-CAP",status:"COMPLETED",final_capture:true,amount:structuredClone(d.purchase_units[0].amount)}]};
   }
   return structuredClone(d);
 }};
 const service=createBulkPaymentService(opts);
 const start=(stage="deposit",customerId=C)=>service.start({customerId,orderId:O,stage});
 const capture=(stage="deposit",paypalId=stage.toUpperCase()+"-ORDER")=>service.capture({customerId:C,orderId:O,stage,paypalId});
 const approve=(stage="deposit")=>{orders[stage.toUpperCase()+"-ORDER"].status="APPROVED";};
 const count=(method,suffix)=>calls.filter(x=>x[0]==="provider"&&x[1]===method&&x[2].endsWith(suffix)).length;
 return {plan,calls,orders,settings,opts,start,capture,approve,count,receipts};
}

const time="2026-12-12T10:00:00Z", product="44444444-4444-4444-8444-444444444444";
const staff=createBulkStaffFixture({env:{NODE_ENV:"test"},fixtureOnly:true,localRequest:true});
function snapshot(f,{verified=false,ready=false}={}){
 const p=structuredClone(f.plan);
 const items=[{source:"studio-v2",is_customized:true,approved_design_id:O,approved_design_version:1,product_id:product,price:350,quantity:20}];
 const o={id:O,user_id:C,checkout_request_id:O,payment_method:"PayPal",payment_status:p.payment_status,status:p.amount_paid_minor?"Processing":"Pending Payment",stock_reserved_at:time,subtotal:7000,delivery_fee:200,total_amount:7200,paypal_environment:p.amount_paid_minor?"sandbox":null,cashier_verified_at:verified?time:null,inventory_preparation:ready?"Ready":"Queued",inventory_prepared_at:ready?time:null,staff_fixture_revision:1,inventory_items:items};
 const attempts=Object.entries(p.attempts).map(([stage,a])=>({...a,order_id:O,stage,expected_minor:stage==="deposit"?p.initial_due_minor:p.balance_due_minor,created_at:time}));
 const captures=attempts.filter(a=>f.receipts[a.stage]).map(a=>({...a,environment:"sandbox",currency:"PHP",paypal_capture_id:f.receipts[a.stage],amount_minor:a.expected_minor,verified_at:time,subtotal_minor:p.subtotal_minor,shipping_minor:p.shipping_minor}));
 return {order:o,plan:p,reservation:{order_id:O,customer_id:C,request_id:O,ended_at:null},attempts,captures};
}
async function deposit(f){await f.start();f.approve();return f.capture();}
async function balance(f){await f.start("balance");f.approve("balance");return f.capture("balance");}
test("shared fixture: unpaid blocks staff and balance",async()=>{const f=fixture();assert.equal(staff.inspect(snapshot(f),"cashier").can_verify,false);await assert.rejects(f.start("balance"));});
test("shared fixture: captured deposit agrees with customer and cashier",async()=>{const f=fixture(),r=await deposit(f);const v=staff.inspect(snapshot(f),"cashier");assert.equal(v.can_verify,true);assert.equal(v.outstanding_minor,r.outstanding_minor);assert.equal(view.orders(r).button_label,"Pay Remaining Balance");});
test("shared fixture: verified deposit allows preparation but blocks release",async()=>{const f=fixture();await deposit(f);assert.equal(staff.inspect(snapshot(f,{verified:true}),"inventory_staff").can_prepare,true);assert.throws(()=>staff.simulate(snapshot(f,{verified:true,ready:true}),{role:"cashier",action:"release",revision:1}),/blocked/);});
test("shared fixture: two captures settle one order; release is simulated only",async()=>{const f=fixture();await deposit(f);const r=await balance(f),s=snapshot(f,{verified:true,ready:true}),v=staff.inspect(s,"cashier");assert.equal(v.outstanding_minor,0);assert.equal(v.records.length,2);assert.equal(r.order_id,O);assert.equal(f.count("POST","/capture"),2);assert.equal(staff.simulate(s,{role:"cashier",action:"release",revision:1}).actual_actions_enabled,false);});
test("shared fixture: replay does not add payment or extra record",async()=>{const f=fixture();await deposit(f);await f.capture();assert.equal(f.count("POST","/capture"),1);assert.equal(staff.inspect(snapshot(f),"cashier").records.length,1);});
test("shared fixture: interrupted capture does not authorize staff",async()=>{const f=fixture();await f.start();f.approve();f.settings.captureTimeout=true;await assert.rejects(f.capture());assert.equal(staff.inspect(snapshot(f),"cashier").can_verify,false);});
test("shared fixture: altered receipt is rejected by staff",async()=>{const f=fixture();await deposit(f);const s=snapshot(f);s.captures[0].paypal_order_id="FAKE";assert.throws(()=>staff.inspect(s,"cashier"));});
test("shared fixture: wrong owner never receives plan",async()=>{const f=fixture();await assert.rejects(f.start("deposit",OTHER));assert.equal(f.calls.length,0);});
const {createBulkBackendFixture}=require('../backend/services/jcn-studio-v2-bulk-backend-fixture');
function backend(f,{claimAllowed=true}={}){
 const claims=new Set();let claimCalls=0;
 const opts={...f.opts,authenticate:async token=>token==='customer'?{id:C,role:'customer',active:true}:token==='other'?{id:OTHER,role:'customer',active:true}:null,
 rpc:async(name,x)=>{
   if(name!=='jcn_studio_v2_bulk_claim_create_v1')return f.opts.rpc(name,x);
   claimCalls++;
   assert.equal(x.p_customer_id,C);assert.equal(x.p_order_id,O);assert.equal(x.p_request_id,identity(O,x.p_stage));
   if(!claimAllowed||claims.has(x.p_stage))return {data:false};
   const r=await f.opts.rpc(name,x);if(r.data===true)claims.add(x.p_stage);return r;
 }};
 const service=createBulkBackendFixture(opts);
 return {opts,service,claims,claimCalls:()=>claimCalls,call:(action,stage='deposit',credential='customer')=>service.handle({credential,action,orderId:O,stage,paypalId:stage.toUpperCase()+'-ORDER'})};
}
test('backend fixture authenticates owner and hides attempt internals in read response',async()=>{const f=fixture(),b=backend(f);const r=await b.call('read');assert.equal(r.order_id,O);assert.equal(r.attempts,undefined);assert.equal(r.actual_payments_enabled,false);await assert.rejects(b.call('read','deposit','other'));await assert.rejects(b.call('read','deposit','bad'));});
test('backend fixture rejects request body identity as authentication',async()=>{const b=backend(fixture());await assert.rejects(b.service.handle({credential:'bad',customerId:C,orderId:O,action:'read'}),/Authenticated/);});
test('backend fixture requires atomic creation claim before provider POST',async()=>{const f=fixture(),b=backend(f,{claimAllowed:false});await assert.rejects(b.call('start'),/reconciliation/);assert.equal(b.claimCalls(),1);assert.equal(f.count('POST','/orders'),0);});
test('backend fixture stages use separate claims and one order',async()=>{const f=fixture(),b=backend(f);await b.call('start');f.approve();const r=await b.call('capture');assert.equal(r.payment_status,'Partially Paid');await b.call('start','balance');f.approve('balance');const p=await b.call('capture','balance');assert.equal(p.outstanding_minor,0);assert.equal(p.order_id,O);assert.deepEqual([...b.claims],['deposit','balance']);});
test('backend fixture replay of bound order does not request new creation claim',async()=>{const f=fixture(),b=backend(f);await b.call('start');await b.call('start');assert.equal(b.claimCalls(),1);assert.equal(f.count('POST','/orders'),1);});
test('backend fixture disabled in development and production',()=>{const b=backend(fixture());for(const env of [{NODE_ENV:'development'},{NODE_ENV:'production'},{VERCEL:'1'},{JCN_PAYPAL_ENVIRONMENT:'live'}])assert.throws(()=>createBulkBackendFixture({...b.opts,env:{...b.opts.env,...env}}),/disabled/);});
