"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createBulkPaymentService,identity}=require("../backend/services/jcn-studio-v2-bulk-payment");
const view=require("../customer/js/jcn-studio-v2-bulk-payment-view");
const C="11111111-1111-4111-8111-111111111111", O="22222222-2222-4222-8222-222222222222", OTHER="33333333-3333-4333-8333-333333333333";
function fixture(){
 const plan={order_id:O,customer_id:C,reservation_active:true,custom_quantity:20,environment:"sandbox",subtotal_minor:700001,shipping_minor:20000,total_minor:720001,initial_due_minor:370001,balance_due_minor:350000,amount_paid_minor:0,outstanding_minor:720001,payment_status:"Unpaid",attempts:{}};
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
   const s=x.p_stage,due=s==="deposit"?370001:350000;let a=plan.attempts[s],claim=false;
   if(x.p_action==="prepare"){
     if(settings.rpcFail)return {error:{message:"Fixture reject"}};
     if(!a)a=plan.attempts[s]={request_id:x.p_request_id,paypal_order_id:null};
   }else if(!a||a.request_id!==x.p_request_id||!a.create_claimed_at)return {error:{}};
   else if(x.p_action==="bind")a.paypal_order_id=x.p_paypal_id;
   else if(x.p_action==="claim"){
     if(!a.claimed_at){a.claimed_at="fixture";claim=true;}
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
 return {plan,calls,orders,settings,opts,start,capture,approve,count};
}
function quote(){return {bulk:true,items:[{source:"studio-v2",is_customized:true,approved_design_id:"review",approved_design_version:1,quantity:20}],subtotal:7000.01,total_amount:7200.01,shipping:{delivery_fee:200},payment_options:{COD:null,PayPal:{bulk:true,policy:"custom-items-half",total_approved_amount:7200.01,required_downpayment:3500.01,amount_due_now:3700.01,amount_paid:0,outstanding_balance:7200.01}}};}
test("quote shows rounded deposit plus shipping without enabling payment",()=>{const v=view.checkout(quote());assert.equal(v.initial_due_minor,370001);assert.equal(v.balance_due_minor,350000);assert.equal(v.payment_enabled,false);});
test("regular quote untouched",()=>assert.equal(view.checkout({bulk:false}),null));
test("inconsistent quote rejected",()=>{const q=quote();q.payment_options.PayPal.amount_due_now=1;assert.throws(()=>view.checkout(q),/mismatch/);});
test("mixed quote rejected",()=>{const q=quote();q.items.push({source:"regular",quantity:1});assert.throws(()=>view.checkout(q),/approved design/);});
test("fixture service rejects hosted, development, live, disabled and capstone",()=>{for(const env of [{VERCEL:"1"},{NODE_ENV:"development"},{JCN_PAYPAL_ENVIRONMENT:"live"},{JCN_BULK_PAYMENT_SANDBOX_ENABLED:"false"},{JCN_PAYPAL_CAPSTONE_TEST_MODE:"true"}]){const f=fixture();assert.throws(()=>createBulkPaymentService({...f.opts,env:{...f.opts.env,...env}}),/disabled/);}});
test("deposit and balance use distinct deterministic identities",()=>{assert.notEqual(identity(O,"deposit"),identity(O,"balance"));assert.equal(identity(O,"deposit"),identity(O,"deposit"));});
test("complete fixture workflow preserves one order and verified amounts",async()=>{const f=fixture();let r=await f.start();assert.equal(r.expected_minor,370001);assert.equal(r.order_id,O);f.approve();r=await f.capture();assert.equal(r.payment_status,"Partially Paid");assert.equal(r.outstanding_minor,350000);assert.equal(view.orders(r).button_label,"Pay Remaining Balance");r=await f.start("balance");assert.equal(r.expected_minor,350000);assert.equal(r.order_id,O);f.approve("balance");r=await f.capture("balance");assert.equal(r.payment_status,"Paid");assert.equal(r.outstanding_minor,0);assert.equal(view.orders(r).button_label,null);assert.equal(f.count("POST","/capture"),2);});
test("bound payment start reuses reference",async()=>{const f=fixture();await f.start();await f.start();assert.equal(f.count("POST","/orders"),1);});
test("balance blocked until deposit verified",async()=>{const f=fixture();await assert.rejects(f.start("balance"),/unavailable/);assert.equal(f.calls.length,0);});
test("wrong owner rejected",async()=>{const f=fixture();await assert.rejects(f.start("deposit",OTHER),/Owned/);assert.equal(f.calls.length,0);});
test("failed RPC never contacts provider",async()=>{const f=fixture();f.settings.rpcFail=true;await assert.rejects(f.start(),/reconciliation/);assert.equal(f.count("POST","/orders"),0);});
test("uncertain create does not create another provider order",async()=>{const f=fixture();f.settings.createTimeout=true;await assert.rejects(f.start(),/Uncertain create/);await assert.rejects(f.start(),/Uncertain creation/);assert.equal(f.count("POST","/orders"),1);});
test("wrong merchant rejected before capture",async()=>{const f=fixture();await f.start();f.approve();f.orders["DEPOSIT-ORDER"].purchase_units[0].payee.merchant_id="WRONG";await assert.rejects(f.capture(),/verification failed/);assert.equal(f.count("POST","/capture"),0);});
test("wrong provider amount rejected before capture",async()=>{const f=fixture();await f.start();f.approve();f.orders["DEPOSIT-ORDER"].purchase_units[0].amount.value="1.00";await assert.rejects(f.capture(),/verification failed/);assert.equal(f.count("POST","/capture"),0);});
test("untrusted approval URL rejected",async()=>{const f=fixture();await f.start();f.orders["DEPOSIT-ORDER"].links[0].href="https://www.paypal.com/checkoutnow";await assert.rejects(f.start(),/sandbox approval/);});
test("wrong stage or provider reference rejected",async()=>{const f=fixture();await f.start();await assert.rejects(f.capture("deposit","OTHER-ID"),/bound attempt/);});
test("uncertain capture is not repeated",async()=>{const f=fixture();await f.start();f.approve();f.settings.captureTimeout=true;await assert.rejects(f.capture(),/not verified/);await assert.rejects(f.capture(),/not verified/);assert.equal(f.count("POST","/capture"),1);assert.equal(f.plan.amount_paid_minor,0);});
test("verified receipt replay does not charge again",async()=>{const f=fixture();await f.start();f.approve();await f.capture();await f.capture();assert.equal(f.count("POST","/capture"),1);assert.equal(f.plan.amount_paid_minor,370001);});
test("completed provider order without completed receipt fails",async()=>{const f=fixture();await f.start();f.orders["DEPOSIT-ORDER"].status="COMPLETED";await assert.rejects(f.capture(),/not verified/);assert.equal(f.plan.amount_paid_minor,0);});
test("invalid saved balance cannot enable UI",()=>{assert.throws(()=>view.orders({environment:"sandbox",total_minor:720001,initial_due_minor:370001,amount_paid_minor:370001,outstanding_minor:0,payment_status:"Paid"}),/balance/);});

// 11H.5.3: direct service, not only the route wrapper, must enforce the claim.
test("direct service claims before creation, and bound replay does not claim again",async()=>{
 const f=fixture();await f.start();await f.start();
 const claim=f.calls.findIndex(x=>x[0]==="rpc"&&x[1]==="create_claim");
 const post=f.calls.findIndex(x=>x[0]==="provider"&&x[1]==="POST");
 assert.ok(claim>=0&&claim<post);assert.equal(f.calls.filter(x=>x[0]==="rpc"&&x[1]==="create_claim").length,1);
});
for(const flag of ["claimDenied","claimError","claimMalformed"])test("direct service rejects "+flag+" before provider access",async()=>{
 const f=fixture();f.settings[flag]=true;await assert.rejects(f.start(),/reconciliation/);assert.equal(f.calls.filter(x=>x[0]==="provider").length,0);
});
for(const stamp of [undefined,"infinity","not-a-date"])test("bound attempt with invalid create claim "+stamp+" cannot resume or capture",async()=>{
 const f=fixture();await f.start();f.approve();f.plan.attempts.deposit.create_claimed_at=stamp;const before=f.calls.length;
 await assert.rejects(f.start(),/claim requires reconciliation/);await assert.rejects(f.capture(),/claim requires reconciliation/);assert.equal(f.calls.length,before);
});
test("parallel service instances cannot both create the same stage in mock ledger",async()=>{
 const f=fixture();const second=createBulkPaymentService(f.opts);const r=await Promise.allSettled([f.start(),second.start({customerId:C,orderId:O,stage:"deposit"})]);
 assert.equal(r.filter(x=>x.status==="fulfilled").length,1);assert.equal(f.count("POST","/orders"),1);
});
