'use strict';
// Test-only orchestration contract. No network client, route, DB adapter or credentials.
const {createHash}=require('node:crypto');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REF=/^[A-Za-z0-9_-]{1,64}$/;
const fail=()=>{throw new Error('Refund requires reconciliation; do not repeat or restore stock.');};
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join('|')===keys.slice().sort().join('|');
function refundKey(order,stage){return createHash('sha256').update('jcn-bulk-refund-v1:'+order+':'+stage).digest('hex').slice(0,32);}
function createRefundCore({gate,merchantId,store,provider}){
 if(typeof gate!=='function'||!REF.test(merchantId||''))fail();
 if(!gate()||typeof provider!=='function'||!['read','claim','bind','settle'].every(k=>typeof store?.[k]==='function'))fail();
 const active=new Set();
 const money=x=>x?.currency_code==='PHP'&&x.value==='1.00';
 const hold=()=>({status:'RECONCILIATION_REQUIRED',stock_restored:false});
 async function run(actor,input){
  if(!gate()||!exact(actor,['id','role','status'])||!UUID.test(actor.id)||actor.role!=='admin'||actor.status!=='active'||!exact(input,['orderId','stage'])||!UUID.test(input.orderId)||!['deposit','balance'].includes(input.stage)||active.has(input.orderId))fail();
  const ctx={orderId:input.orderId,stage:input.stage,actorId:actor.id,requestId:refundKey(input.orderId,input.stage)};active.add(input.orderId);
  try {
   const check=s=>{if(!s||s.order_id!==ctx.orderId||s.stage!==ctx.stage||s.actor_id!==ctx.actorId||s.request_id!==ctx.requestId||s.environment!=='live'||!['bulk-one-peso-per-stage-v1','bulk-one-peso-full-v1'].includes(s.pricing_policy)||(s.pricing_policy==='bulk-one-peso-full-v1'&&ctx.stage!=='deposit')||s.currency!=='PHP'||s.amount_minor!==100||s.refund_authorized!==true||s.refund_hold!==true||s.reservation_active!==true||s.released!==false||s.unresolved_payment!==false||s.verified_capture!==true||!REF.test(s.paypal_order_id||'')||!REF.test(s.capture_id||'')||!['READY','CLAIMED','BOUND','SETTLED'].includes(s.state)||(['BOUND','SETTLED'].includes(s.state)?!REF.test(s.refund_id||''):s.refund_id!==null))fail();return s;};
   const stable=(a,b)=>{if(a.capture_id!==b.capture_id||a.paypal_order_id!==b.paypal_order_id||a.amount_minor!==b.amount_minor)fail();return b;};
   let s=check(await store.read(ctx));const original=s;
   if(s.state==='SETTLED')return {status:'REFUNDED',amount_minor:100,replayed:true,stock_restored:false};
   if(s.state==='CLAIMED')return hold(); // no known ID: investigate provider independently, never resubmit
   const call=async(path,opts)=>{if(!gate())fail();return provider(path,opts);};
   const order=await call('/v2/checkout/orders/'+s.paypal_order_id,{method:'GET'});const u=order?.purchase_units?.[0],c=u?.payments?.captures?.[0];
   if(order?.id!==s.paypal_order_id||order.intent!=='CAPTURE'||order.status!=='COMPLETED'||order.purchase_units?.length!==1||u?.reference_id!==ctx.orderId+':'+ctx.stage||u.payee?.merchant_id!==merchantId||!money(u.amount)||u.payments?.captures?.length!==1||c?.id!==s.capture_id||c.final_capture!==true||!money(c.amount))fail();
   function evidence(r,id){if(!r||!REF.test(r.id||'')||(id&&r.id!==id)||!money(r.amount)||r.custom_id!==ctx.requestId||!['PENDING','COMPLETED','FAILED','CANCELLED'].includes(r.status)||!Array.isArray(r.links))fail();const up=r.links.filter(x=>x.rel==='up');if(up.length!==1||up[0].method!=='GET'||!['https://api.paypal.com','https://api-m.paypal.com'].some(base=>up[0].href===base+'/v2/payments/captures/'+s.capture_id))fail();return r;}
   if(s.state==='READY'){
    if(c.status!=='COMPLETED'||(u.payments.refunds?.length||0)!==0)fail();
    const claim=await store.claim(ctx);if(claim?.granted!==true)return hold();
    s=stable(original,check(await store.read(ctx)));if(s.state!=='CLAIMED')fail();
    let r;try{r=evidence(await call('/v2/payments/captures/'+s.capture_id+'/refund',{method:'POST',requestId:ctx.requestId,body:{amount:{currency_code:'PHP',value:'1.00'},custom_id:ctx.requestId}}));}catch{return hold();}
    await store.bind({...ctx,refundId:r.id});s=stable(original,check(await store.read(ctx)));if(s.state!=='BOUND'||s.refund_id!==r.id)fail();
   }
   const r=evidence(await call('/v2/payments/refunds/'+s.refund_id,{method:'GET'}),s.refund_id);
   if(r.status!=='COMPLETED')return hold();
   const fresh=stable(original,check(await store.read(ctx)));if(fresh.state!=='BOUND'||fresh.refund_id!==r.id||!gate())fail();
   const result=await store.settle({...ctx,refundId:r.id,captureId:s.capture_id,amountMinor:100,currency:'PHP'});
   if(result?.settled!==true)fail();
   return {status:'REFUNDED',amount_minor:100,replayed:false,stock_restored:false};
  }finally{active.delete(input.orderId);}
 }
 return Object.freeze({run});
}
function createRefundCandidate({fixtureOnly,env,merchantId,store,provider}){
 return createRefundCore({gate:()=>fixtureOnly===true&&env?.NODE_ENV==='test'&&!env.VERCEL&&!env.VERCEL_ENV,merchantId,store,provider});
}
// Server-only composition. No browser may supply these dependencies. The mount retains its hard lock.
function createRefundExecution({env,merchantId,store,provider}){
 const gate=()=>require('./jcn-production-origin.cjs').environment(env)&&env.JCN_BULK_LIVE_ENABLED==='true'&&env.JCN_BULK_ONE_PESO_OWNER_APPROVED==='true'&&env.JCN_BULK_REFUND_ENABLED==='true'&&env.JCN_BULK_COMMERCIAL_PROMOTION_ENABLED==='true'&&env.JCN_BULK_COMMERCIAL_FULL_PAYMENT_ENABLED==='true'&&!env.JCN_BULK_AUTHORIZED_TEST_ORDER_ID&&env.NODE_TLS_REJECT_UNAUTHORIZED!=='0'&&env.JCN_BULK_PAYPAL_MERCHANT_ID===merchantId;
 return createRefundCore({gate,merchantId,store,provider});
}
module.exports={createRefundCandidate,createRefundExecution,refundKey};
