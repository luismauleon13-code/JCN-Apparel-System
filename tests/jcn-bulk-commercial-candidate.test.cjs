'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const c=require('../backend/services/jcn-bulk-commercial-contract.cjs');
const {createCommercialExecution}=require('../backend/services/jcn-bulk-commercial-execution.cjs');
const {createCommercialTransport}=require('../backend/services/jcn-bulk-commercial-transport.cjs');
const id='00000000-0000-4000-8000-000000000001',customer={id:'00000000-0000-4000-8000-000000000002',role:'customer',status:'active'};
const main='https://wxnhqntrydzzwzwrqghk.supabase.co',merchant='MERCHANT1';
const env={NODE_ENV:'development',JCN_STUDIO_V2_REVIEW_ENV:'normal-local',JCN_STUDIO_V2_NORMAL_LOCAL_ENABLED:'true',JCN_BULK_LIVE_ENABLED:'true',JCN_BULK_COMMERCIAL_OWNER_APPROVED:'true',JCN_BULK_PAYPAL_MERCHANT_ID:merchant,SUPABASE_URL:main,JCN_STUDIO_V2_MAIN_SUPABASE_URL:main};
const q=c.quote(1000001,15000);
function fixture({wrongPolicy=false,wrongCapture=false,wrongMerchant=false,changedPlan=false,wrongOwner=false,unknownCapture=false}={}){
 const attempts={},providerOrders={},calls=[],settlements=[];let paid=0;
 const stageState=s=>({amount_paid_minor:paid,outstanding_minor:q.total_minor-paid,payment_status:paid===0?'Unpaid':paid===q.total_minor?'Paid':'Partially Paid',order_status:paid?'Pending':'Pending Payment'});
 const supabase={supabaseUrl:main,async rpc(name,a){
  const s=a.p_stage||name.split('_').at(-2);assert.equal(a.p_order_id,id);assert.equal(a.p_customer_id,customer.id);
  if(a.p_action==='prepare'&&!attempts[s]){if(s==='balance'&&paid!==q.initial_due_minor)return {error:'deposit missing'};attempts[s]={request_id:a.p_request_id,paypal_order_id:null,created:false,claimed:false};}
  const t=attempts[s];if(!t)return {error:'not found'};
  const base={...q,order_id:id,stage:s,request_id:t.request_id,expected_minor:c.expected(q,s)};
  if(wrongPolicy)base.pricing_policy='bulk-one-peso-per-stage-v1';
  if(name.includes('owned_attempt'))return {data:{...base,...(changedPlan?c.quote(q.subtotal_minor+2,q.shipping_minor):{}),customer_id:wrongOwner?id:customer.id,environment:'live',reservation_active:true,refunded:false,cancelled:false,create_claimed:t.created,capture_claimed:t.claimed,paypal_order_id:t.paypal_order_id,deposit_verified:paid>=q.initial_due_minor}};
  assert.equal(a.p_request_id,t.request_id);let created=false,claimed=false;
  if(a.p_action==='claim-create'&&!t.created){created=true;t.created=true;}
  if(a.p_action==='bind')t.paypal_order_id=a.p_paypal_id;
  if(a.p_action==='claim'&&!t.claimed){claimed=true;t.claimed=true;}
  if(a.p_action==='settle'){assert.equal(a.p_amount_minor,c.expected(q,s));assert.equal(a.p_currency,'PHP');assert.equal(a.p_paypal_id,t.paypal_order_id);if(!t.settled){paid+=a.p_amount_minor;t.settled=true;settlements.push(a.p_amount_minor);}}
  return {data:{...base,...stageState(s),paypal_order_id:t.paypal_order_id,create_claimed:created,capture_claimed:claimed}};
 }};
 async function provider(path,o){calls.push({path,o});if(path==='/v2/checkout/orders'){const u=structuredClone(o.body.purchase_units[0]);const s=u.reference_id.split(':').at(-1),pid='ORDER-'+s;assert.equal(u.amount.value,c.formatMinor(c.expected(q,s)));assert.equal(u.payee.merchant_id,merchant);assert.equal(o.requestId,c.identity(id,s,'create'));providerOrders[pid]={id:pid,intent:'CAPTURE',status:'CREATED',purchase_units:[u],links:[{rel:'approve',href:'https://www.paypal.com/checkoutnow?token='+pid}]};return {id:pid};}
 const pid=path.split('/')[4],d=providerOrders[pid];assert.ok(d);
 if(o.method==='POST'){const s=d.purchase_units[0].reference_id.split(':').at(-1);assert.equal(o.requestId,c.identity(id,s,'capture'));d.status='COMPLETED';d.purchase_units[0].payments={captures:[{id:'CAP-'+s,status:'COMPLETED',final_capture:true,amount:{currency_code:'PHP',value:wrongCapture?'1.00':d.purchase_units[0].amount.value}}]};if(unknownCapture)throw Error('timeout');}
 const out=structuredClone(d);if(wrongMerchant)out.purchase_units[0].payee.merchant_id='OTHER';return out;
 }
 const service=createCommercialExecution({env:{...env},supabase,paypalLiveRequest:provider});
 return {service,calls,settlements,approve:s=>{providerOrders['ORDER-'+s].status='APPROVED';}};
}
test('commercial quote preserves odd centavo and shipping',()=>{assert.equal(q.initial_due_minor,515001);assert.equal(q.balance_due_minor,500000);assert.equal(q.total_minor,1015001);assert.equal(c.formatMinor(q.initial_due_minor),'5150.01');assert.equal(q.discount_minor,0);});
test('reject unsafe or mismatched quote and old pricing',()=>{for(const v of [-1,1.1,NaN,Number.MAX_SAFE_INTEGER+1])assert.throws(()=>c.quote(v,0));assert.throws(()=>c.quote(Number.MAX_SAFE_INTEGER,1));assert.throws(()=>c.verifyPlan({...q,discount_minor:1}));assert.throws(()=>c.verifyPlan({...q,pricing_policy:'bulk-one-peso-per-stage-v1'}));});
test('deterministic identities isolate stage and operation',()=>{const ids=['deposit','balance'].flatMap(s=>['stage','create','capture'].map(o=>c.identity(id,s,o)));assert.equal(new Set(ids).size,6);assert.equal(c.identity(id,'deposit','stage'),ids[0]);});
test('both actual payment stages, duplicate start and capture replay',async()=>{const f=fixture();const a=await f.service.start('deposit',customer,{orderId:id});assert.equal(a.expected_minor,q.initial_due_minor);await f.service.start('deposit',customer,{orderId:id});f.approve('deposit');const d=await f.service.capture('deposit',customer,{orderId:id,paypalId:'ORDER-deposit'});assert.equal(d.payment_status,'Partially Paid');await f.service.capture('deposit',customer,{orderId:id,paypalId:'ORDER-deposit'});await f.service.start('balance',customer,{orderId:id});f.approve('balance');const b=await f.service.capture('balance',customer,{orderId:id,paypalId:'ORDER-balance'});assert.equal(b.payment_status,'Paid');assert.equal(b.outstanding_minor,0);assert.equal((await f.service.capture('deposit',customer,{orderId:id,paypalId:'ORDER-deposit'})).payment_status,'Paid');assert.deepEqual(f.settlements,[515001,500000]);assert.equal(f.calls.filter(x=>x.o.method==='POST').length,4);});
test('old one-peso plan blocked before provider',async()=>{const f=fixture({wrongPolicy:true});await assert.rejects(f.service.start('deposit',customer,{orderId:id}));assert.equal(f.calls.length,0);});
test('changed plan blocked before provider',async()=>{const f=fixture({changedPlan:true});await assert.rejects(f.service.start('deposit',customer,{orderId:id}));assert.equal(f.calls.length,0);});
test('wrong owner blocked before provider',async()=>{const f=fixture({wrongOwner:true});await assert.rejects(f.service.start('deposit',customer,{orderId:id}));assert.equal(f.calls.length,0);});
test('wrong merchant blocks binding',async()=>{const f=fixture({wrongMerchant:true});await assert.rejects(f.service.start('deposit',customer,{orderId:id}));assert.equal(f.settlements.length,0);});
test('wrong capture amount cannot settle',async()=>{const f=fixture({wrongCapture:true});await f.service.start('deposit',customer,{orderId:id});f.approve('deposit');await assert.rejects(f.service.capture('deposit',customer,{orderId:id,paypalId:'ORDER-deposit'}));assert.equal(f.settlements.length,0);});
test('unknown capture outcome reconciled by GET only',async()=>{const f=fixture({unknownCapture:true});await f.service.start('deposit',customer,{orderId:id});f.approve('deposit');await f.service.capture('deposit',customer,{orderId:id,paypalId:'ORDER-deposit'});assert.equal(f.calls.filter(x=>x.path.endsWith('/capture')).length,1);assert.deepEqual(f.settlements,[q.initial_due_minor]);});
test('balance blocked without deposit, browser amount rejected',async()=>{const f=fixture();await assert.rejects(f.service.start('balance',customer,{orderId:id}));await assert.rejects(f.service.start('deposit',customer,{orderId:id,amount:100}));assert.equal(f.calls.length,0);});
test('transport independently rejects wrong charge or absent readiness',async()=>{let calls=0;const mk=ready=>createCommercialTransport({env,orderId:id,stage:'deposit',merchantId:merchant,expectedMinor:q.initial_due_minor,paypalLiveRequest:async()=>{calls++;},assertReady:async()=>ready});const body=value=>({method:'POST',requestId:c.identity(id,'deposit','create'),body:{intent:'CAPTURE',purchase_units:[{reference_id:id+':deposit',amount:{currency_code:'PHP',value},payee:{merchant_id:merchant}}]}});await assert.rejects(mk(true)('/v2/checkout/orders',body('1.00')));await assert.rejects(mk(false)('/v2/checkout/orders',body('5150.01')));assert.equal(calls,0);});
test('refund totals use exact stage evidence; reject partial, reused, or missing refs',()=>{const caps=[{stage:'deposit',capture_id:'D',amount_minor:q.initial_due_minor,currency:'PHP'},{stage:'balance',capture_id:'B',amount_minor:q.balance_due_minor,currency:'PHP'}];const rs=caps.map((x,i)=>({...x,refund_id:'R'+i,status:'COMPLETED'}));assert.equal(c.verifyRefunds(q,caps,rs),q.total_minor);assert.equal(c.verifyRefunds(q,caps.slice(0,1),rs.slice(0,1)),q.initial_due_minor);assert.throws(()=>c.verifyRefunds(q,caps,rs.slice(0,1)));assert.throws(()=>c.verifyRefunds(q,caps,[rs[0],{...rs[1],refund_id:rs[0].refund_id}]));assert.throws(()=>c.verifyRefunds(q,caps,[rs[0],{...rs[1],amount_minor:100}]));});
test('development gate rejects production and missing commercial approval',()=>{for(const e of [{...env,NODE_ENV:'production'},{...env,JCN_BULK_COMMERCIAL_OWNER_APPROVED:'false'}])assert.throws(()=>createCommercialExecution({env:e,supabase:{supabaseUrl:main,rpc(){throw Error('not called');}},paypalLiveRequest(){throw Error('not called');}}));});
