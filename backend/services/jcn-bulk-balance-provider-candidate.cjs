'use strict';
// B4.3 review candidate. Test-only; no HTTP client, credentials, routes or DB access.
// Injected RPC maps to private bulk_b43_balance_v1 in B4.2A. No production grant implied.
const {createHash}=require('node:crypto');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REF=/^[A-Za-z0-9_-]{1,64}$/;
const fail=()=>{throw Error('Balance requires reconciliation; do not pay again.');};
function identity(order,operation){const h=createHash('sha256').update(`jcn-bulk-live-one-peso-v1:${order}:balance:${operation}`).digest('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;}
function createBalanceCandidate({fixtureOnly,env,merchantId,rpc,provider,readOwnedAttempt}){
 if(fixtureOnly!==true||env?.NODE_ENV!=='test'||env?.VERCEL||!REF.test(merchantId||'')||![rpc,provider,readOwnedAttempt].every(x=>typeof x==='function'))fail();
 const active=new Set();
 async function locked(orderId,customerId,fn){if(!UUID.test(orderId||'')||!UUID.test(customerId||'')||active.has(orderId))fail();active.add(orderId);try{return await fn({orderId,customerId,requestId:identity(orderId,'stage'),reference:orderId+':balance'});}finally{active.delete(orderId);}}
 function check(c,x){if(!x||x.order_id!==c.orderId||x.stage!=='balance'||x.request_id!==c.requestId||x.expected_minor!==100||![[100,100,'Partially Paid'],[200,0,'Paid']].some(([a,b,s])=>x.amount_paid_minor===a&&x.outstanding_minor===b&&x.payment_status===s))fail();return x;}
 async function call(c,action,extra={}){const {data,error}=await rpc('bulk_b43_balance_v1',{p_order_id:c.orderId,p_customer_id:c.customerId,p_action:action,p_request_id:c.requestId,...extra});if(error)fail();return check(c,data);}
 async function read(c){const a=await readOwnedAttempt({orderId:c.orderId,customerId:c.customerId});if(!a||a.order_id!==c.orderId||a.customer_id!==c.customerId||a.environment!=='live'||a.pricing_policy!=='bulk-one-peso-per-stage-v1'||a.deposit_verified!==true||a.reservation_active!==true||a.refunded!==false||a.cancelled!==false||a.request_id!==c.requestId||a.expected_minor!==100||!REF.test(a.paypal_order_id||'')||a.create_claimed!==true)fail();return a;}
 async function details(c,id){if(!REF.test(id||''))fail();const d=await provider('/v2/checkout/orders/'+id,{method:'GET'});const u=d?.purchase_units?.[0];if(d?.id!==id||d.intent!=='CAPTURE'||d.purchase_units?.length!==1||u?.reference_id!==c.reference||u.payee?.merchant_id!==merchantId||u.amount?.currency_code!=='PHP'||u.amount?.value!=='1.00')fail();return {d,u};}
 function approval(d){let url;try{url=new URL(d.links?.find(x=>['approve','payer-action'].includes(x.rel))?.href);}catch{fail();}if(url.origin!=='https://www.paypal.com'||url.username||url.password||url.pathname!=='/checkoutnow'||url.searchParams.get('token')!==d.id)fail();return url.href;}
 return Object.freeze({
 start:({orderId,customerId})=>locked(orderId,customerId,async c=>{
  const p=await call(c,'prepare');if(p.payment_status!=='Partially Paid')fail();let id=p.paypal_order_id;
  if(!id){const claim=await call(c,'claim-create');if(claim.create_claimed!==true||claim.paypal_order_id)fail();
   const created=await provider('/v2/checkout/orders',{method:'POST',requestId:identity(orderId,'create'),body:{intent:'CAPTURE',purchase_units:[{reference_id:c.reference,amount:{currency_code:'PHP',value:'1.00'},payee:{merchant_id:merchantId}}]}});id=created?.id;await details(c,id);const bound=await call(c,'bind',{p_paypal_id:id});if(bound.paypal_order_id!==id)fail();
  }
  const a=await read(c);if(a.paypal_order_id!==id)fail();const {d,u}=await details(c,id);if(['APPROVED','COMPLETED'].includes(d.status)||a.capture_claimed===true)return {...p,paypal_order_id:id,requires_capture_verification:true};
  if(!['CREATED','SAVED','PAYER_ACTION_REQUIRED'].includes(d.status)||(u.payments?.captures?.length||0)>0)fail();return {...p,paypal_order_id:id,approve_url:approval(d)};
 }),
 capture:({orderId,customerId,paypalId})=>locked(orderId,customerId,async c=>{
  const a=await read(c);if(a.paypal_order_id!==paypalId)fail();let {d,u}=await details(c,paypalId);
  if(d.status==='APPROVED'&&!(u.payments?.captures?.length)){const claim=await call(c,'claim',{p_paypal_id:paypalId});if(claim.paypal_order_id!==paypalId)fail();if(claim.capture_claimed===true){try{await provider(`/v2/checkout/orders/${paypalId}/capture`,{method:'POST',requestId:identity(orderId,'capture'),body:{}});}catch{/* Unknown outcome: read, never blindly resubmit. */}}({d,u}=await details(c,paypalId));}
  const caps=u.payments?.captures,k=caps?.[0];if(d.status!=='COMPLETED'||caps?.length!==1||k?.status!=='COMPLETED'||k.final_capture!==true||!REF.test(k.id||'')||k.amount?.currency_code!=='PHP'||k.amount?.value!=='1.00')fail();
  const settled=await call(c,'settle',{p_paypal_id:paypalId,p_capture_id:k.id,p_amount_minor:100,p_currency:'PHP'});if(settled.paypal_order_id!==paypalId||settled.amount_paid_minor!==200||settled.outstanding_minor!==0||settled.payment_status!=='Paid')fail();return {...settled,paypal_capture_id:k.id};
 })});
}
module.exports={createBalanceCandidate,identity};
