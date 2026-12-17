'use strict';
// Integration candidate. No Express mount, credentials, direct fetch or DB writes.
// A future trusted backend composition must supply the existing paypalLiveRequest
// and an authoritative, per-operation readiness check. Never supply these from a request body.
const contract=require('./jcn-bulk-commercial-contract.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REF=/^[A-Za-z0-9_-]{1,64}$/;
const denied=()=>new Error('Bulk payment transport unavailable; do not repeat payment.');
const exact=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join('|')===keys.slice().sort().join('|');
function configured(env){return env?.NODE_ENV==='development'&&env.JCN_STUDIO_V2_REVIEW_ENV==='normal-local'&&env.JCN_STUDIO_V2_NORMAL_LOCAL_ENABLED==='true'&&env.JCN_STAGING_LOCAL_ONLY!=='true'&&!env.VERCEL&&!env.VERCEL_ENV&&!env.VERCEL_TARGET_ENV&&env.JCN_BULK_LIVE_ENABLED==='true'&&env.JCN_BULK_COMMERCIAL_OWNER_APPROVED==='true';}
function createCommercialTransport({env,orderId,stage,merchantId,expectedMinor,paypalLiveRequest,assertReady}){
 if(!configured(env)||!UUID.test(orderId||'')||!['deposit','balance'].includes(stage)||!REF.test(merchantId||'')||merchantId!==env.JCN_BULK_PAYPAL_MERCHANT_ID||typeof paypalLiveRequest!=='function'||typeof assertReady!=='function')throw denied();
 const identity=(id,op)=>contract.identity(id,stage,op);
 const amount=contract.formatMinor(expectedMinor);
 // Candidate only: no production mount. Future callback endpoints; they MUST be implemented and tested before readiness can pass.
 const callback=kind=>{const url=new URL('/api/customer/studio-v2/bulk-integration/paypal/'+kind,'http://localhost:5500');url.searchParams.set('orderId',orderId);url.searchParams.set('stage',stage);return url.href;};
 return async function provider(path,options){
  if(!configured(env)||merchantId!==env.JCN_BULK_PAYPAL_MERCHANT_ID||typeof path!=='string'||!options||typeof options!=='object')throw denied();
  let outgoing,operation,paypalId=null;
  if(path==='/v2/checkout/orders'&&options.method==='POST'){
   const b=options.body,u=b?.purchase_units?.[0];
   if(!exact(options,['method','requestId','body'])||options.requestId!==identity(orderId,'create')||!exact(b,['intent','purchase_units'])||b.intent!=='CAPTURE'||!Array.isArray(b.purchase_units)||b.purchase_units.length!==1||!exact(u,['reference_id','amount','payee'])||u.reference_id!==orderId+':'+stage||!exact(u.amount,['currency_code','value'])||u.amount.currency_code!=='PHP'||u.amount.value!==amount||!exact(u.payee,['merchant_id'])||u.payee.merchant_id!==merchantId)throw denied();
   operation='create';outgoing={method:'POST',requestId:options.requestId,body:{intent:'CAPTURE',purchase_units:[{reference_id:orderId+':'+stage,amount:{currency_code:'PHP',value:amount},payee:{merchant_id:merchantId}}],payment_source:{paypal:{experience_context:{return_url:callback('return'),cancel_url:callback('cancel'),user_action:'PAY_NOW',shipping_preference:'NO_SHIPPING'}}}}};
  }else{
   const m=/^\/v2\/checkout\/orders\/([A-Za-z0-9_-]{1,64})(\/capture)?$/.exec(path);
   if(!m)throw denied();paypalId=m[1];
   if(!m[2]&&options.method==='GET'&&exact(options,['method'])){operation='details';outgoing={method:'GET'};}
   else if(m[2]&&options.method==='POST'&&exact(options,['method','requestId','body'])&&options.requestId===identity(orderId,'capture')&&exact(options.body,[])){operation='capture';outgoing={method:'POST',requestId:options.requestId,body:{}};}
   else throw denied();
  }
  // Readiness must verify DB activation, order ownership, stage claims and callback deployment.
  // No retry here: unknown outcome is handled by verified GET in the stage service.
  if(await assertReady({orderId,stage,operation,paypalId,expectedMinor})!==true)throw denied();
  return paypalLiveRequest(path,outgoing);
 };
}
module.exports={createCommercialTransport};
