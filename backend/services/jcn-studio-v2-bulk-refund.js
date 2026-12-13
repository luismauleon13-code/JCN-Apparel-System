'use strict';
const {randomUUID}=require('node:crypto');
const ID=/^[A-Za-z0-9_-]{1,64}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function money(n){if(!Number.isSafeInteger(n)||n<=0)throw Error('Invalid captured amount');return `${Math.floor(n/100)}.${String(n%100).padStart(2,'0')}`;}
function verifyRefund(r,claim){
 if(!r||!ID.test(r.id||'')||r.invoice_id!==claim.request_id||r.amount?.currency_code!=='PHP'||r.amount.value!==money(claim.amount_minor)||!['COMPLETED','PENDING'].includes(r.status)||!Array.isArray(r.links)||!r.links.some(l=>l.rel==='up'&&l.method==='GET'&&['https://api-m.sandbox.paypal.com','https://api.sandbox.paypal.com'].some(base=>l.href===base+'/v2/payments/captures/'+claim.capture_id)))throw Error('Refund evidence mismatch');
 return r;
}
function refundService({rpc,provider}){
 async function run({orderId,actorId,stage,action,refundId}){
  if(!UUID.test(orderId)||!UUID.test(actorId)||!['deposit','balance'].includes(stage)||!['issue','verify'].includes(action)||(action==='verify'&&!ID.test(refundId||'')))throw Error('Invalid refund request');
  const call=async(a,more={})=>{const {data,error}=await rpc('jcn_bulk_local_refund_v1',{p_order_id:orderId,p_actor_id:actorId,p_stage:stage,p_action:a,...more});if(error||!data||data.order_id!==orderId||data.stage!==stage)throw Error('Refund journal unavailable');return data;};
  const claim=await call(action==='issue'?'claim':'read',{...(action==='issue'?{p_request_id:randomUUID()}:{})});
  if(!UUID.test(claim.request_id||'')||!ID.test(claim.capture_id||''))throw Error('Invalid refund claim');
  money(claim.amount_minor);
  if(claim.status==='completed')return claim;
  let id=refundId;
  if(action==='issue'){
   if(claim.claimed!==true)throw Error('Refund already claimed; verify evidence, do not retry issuance');
   const r=verifyRefund(await provider('/v2/payments/captures/'+claim.capture_id+'/refund',{method:'POST',requestId:claim.request_id,body:{amount:{currency_code:'PHP',value:money(claim.amount_minor)},invoice_id:claim.request_id}}),claim);
   id=r.id;
   await call('bind',{p_request_id:claim.request_id,p_refund_id:id});
  }
  if(claim.refund_id&&claim.refund_id!==id)throw Error('Refund ID mismatch');
  const verified=verifyRefund(await provider('/v2/payments/refunds/'+id,{method:'GET'}),claim);
  if(verified.id!==id)throw Error('Refund ID mismatch');
  return call(verified.status==='COMPLETED'?'settle':'bind',{p_request_id:claim.request_id,p_refund_id:id});
 }
 return {run};
}
module.exports={refundService,verifyRefund,money};
