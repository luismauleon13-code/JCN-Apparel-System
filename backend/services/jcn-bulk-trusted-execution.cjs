'use strict';
// Server-only promotional execution mounted through jcn-bulk-execution-mount.
const {identity:deposit}=require('./jcn-bulk-deposit-provider-candidate.cjs');
const {identity:balance}=require('./jcn-bulk-balance-provider-candidate.cjs');
const {createBulkLiveTransport}=require('./jcn-bulk-live-transport.cjs');
const MAIN='https://wxnhqntrydzzwzwrqghk.supabase.co';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REF=/^[A-Za-z0-9_-]{1,64}$/;
const fail=()=>new Error('Bulk payment unavailable or requires reconciliation. Do not pay again.');
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join('|')===keys.slice().sort().join('|');
function createTrustedExecution({env,supabase,paypalLiveRequest}){
 const gate=()=>{try{if(require('./jcn-production-origin.cjs').environment(env)&&env.JCN_BULK_LIVE_ENABLED==='true'&&env.JCN_BULK_ONE_PESO_OWNER_APPROVED==='true'&&env.JCN_BULK_COMMERCIAL_PROMOTION_ENABLED==='true'&&env.JCN_BULK_COMMERCIAL_FULL_PAYMENT_ENABLED==='true'&&!env.JCN_BULK_AUTHORIZED_TEST_ORDER_ID&&env.NODE_TLS_REJECT_UNAUTHORIZED!=='0'&&REF.test(env.JCN_BULK_PAYPAL_MERCHANT_ID||'')&&[env.SUPABASE_URL,env.JCN_STUDIO_V2_MAIN_SUPABASE_URL,supabase.supabaseUrl].every(u=>new URL(u).origin===MAIN)&&typeof supabase.rpc==='function'&&typeof paypalLiveRequest==='function')return;}catch{}throw fail();};
 gate();const merchant=env.JCN_BULK_PAYPAL_MERCHANT_ID,active=new Set();
 async function run(stage,operation,customer,input){
  gate();if(merchant!==env.JCN_BULK_PAYPAL_MERCHANT_ID||!['deposit','balance'].includes(stage)||!['start','capture'].includes(operation)||customer?.role!=='customer'||String(customer.status).toLowerCase()!=='active'||!UUID.test(customer.id||'')||!exact(input,operation==='start'?['orderId']:['orderId','paypalId'])||!UUID.test(input.orderId||'')||(operation==='capture'&&!REF.test(input.paypalId||'')))throw fail();
  // Commercial authorization is checked on the owned immutable order and exact reservation by the database.
  const orderId=input.orderId,customerId=customer.id,identity=stage==='deposit'?deposit:balance,requestId=identity(orderId,'stage');
  if(active.has(orderId))throw fail();active.add(orderId);
  let createGrant=false,captureGrant=false,newId=null,planTotal=null;
  async function invoke(name,args){gate();if(merchant!==env.JCN_BULK_PAYPAL_MERCHANT_ID)throw fail();try{const r=await supabase.rpc(name,args);if(r?.error||!r?.data||typeof r.data!=='object')throw fail();return r.data;}catch{throw fail();}}
  async function action(a,extra={}){const x=await invoke('jcn_bulk_bridge_'+stage+'_v1',{p_order_id:orderId,p_customer_id:customerId,p_action:a,p_request_id:requestId,...extra});if(x.order_id!==orderId||x.stage!==stage||x.request_id!==requestId||x.expected_minor!==100||![[0,200,'Unpaid'],[100,100,'Partially Paid'],[200,0,'Paid'],[0,100,'Unpaid'],[100,0,'Paid']].some(([p,b,s])=>x.amount_paid_minor===p&&x.outstanding_minor===b&&x.payment_status===s)||(stage==='balance'&&(x.amount_paid_minor<100||x.amount_paid_minor+x.outstanding_minor!==200)))throw fail();const total=x.amount_paid_minor+x.outstanding_minor;if(planTotal!==null&&planTotal!==total)throw fail();planTotal=total;return x;}
  async function owned(){const x=await invoke('jcn_bulk_bridge_owned_attempt_v1',{p_order_id:orderId,p_customer_id:customerId,p_stage:stage});if(x.order_id!==orderId||x.customer_id!==customerId||x.stage!==stage||x.request_id!==requestId||x.environment!=='live'||!['bulk-one-peso-per-stage-v1','bulk-one-peso-full-v1'].includes(x.pricing_policy)||(stage==='balance'&&x.pricing_policy!=='bulk-one-peso-per-stage-v1')||x.expected_minor!==100||x.reservation_active!==true||x.refunded!==false||x.cancelled!==false||x.create_claimed!==true||(stage==='balance'&&x.deposit_verified!==true)||(x.paypal_order_id!==null&&!REF.test(x.paypal_order_id||'')))throw fail();const total=x.pricing_policy==='bulk-one-peso-full-v1'?100:200;if(planTotal!==null&&planTotal!==total)throw fail();planTotal=total;return x;}
  const transport=createBulkLiveTransport({env,orderId,stage,merchantId:merchant,paypalLiveRequest,assertReady:async({operation:op,paypalId})=>{const a=await owned();gate();if(merchant!==env.JCN_BULK_PAYPAL_MERCHANT_ID)throw fail();if(op==='create'){if(!createGrant||a.paypal_order_id!==null||a.capture_claimed!==false)return false;createGrant=false;return true;}if(op==='details')return a.paypal_order_id===paypalId||(a.paypal_order_id===null&&newId===paypalId&&a.capture_claimed===false);if(op==='capture'){if(!captureGrant||a.paypal_order_id!==paypalId||a.capture_claimed!==true)return false;captureGrant=false;return true;}return false;}});
  async function details(id){if(!REF.test(id||''))throw fail();const d=await transport('/v2/checkout/orders/'+id,{method:'GET'}),u=d?.purchase_units?.[0];if(d?.id!==id||d.intent!=='CAPTURE'||d.purchase_units?.length!==1||u?.reference_id!==orderId+':'+stage||u.payee?.merchant_id!==merchant||u.amount?.currency_code!=='PHP'||u.amount?.value!=='1.00')throw fail();return {d,u};}
  try{
   if(operation==='start'){
    const p=await action('prepare');if(p.payment_status!==(stage==='deposit'?'Unpaid':'Partially Paid'))throw fail();let id=p.paypal_order_id;
    if(!id){const c=await action('claim-create');if(c.create_claimed!==true||c.paypal_order_id!==null)throw fail();createGrant=true;const created=await transport('/v2/checkout/orders',{method:'POST',requestId:identity(orderId,'create'),body:{intent:'CAPTURE',purchase_units:[{reference_id:orderId+':'+stage,amount:{currency_code:'PHP',value:'1.00'},payee:{merchant_id:merchant}}]}});newId=created?.id;if(!REF.test(newId||''))throw fail();id=newId;await details(id);if((await action('bind',{p_paypal_id:id})).paypal_order_id!==id)throw fail();newId=null;}
    const a=await owned();if(a.paypal_order_id!==id)throw fail();const {d,u}=await details(id);if(['APPROVED','COMPLETED'].includes(d.status)||a.capture_claimed===true)return {...p,paypal_order_id:id,requires_capture_verification:true};if(!['CREATED','SAVED','PAYER_ACTION_REQUIRED'].includes(d.status)||(u.payments?.captures?.length||0)>0)throw fail();let url;try{url=new URL(d.links?.find(x=>['approve','payer-action'].includes(x.rel))?.href);}catch{throw fail();}if(url.origin!=='https://www.paypal.com'||url.username||url.password||url.pathname!=='/checkoutnow'||url.searchParams.getAll('token').length!==1||url.searchParams.get('token')!==id)throw fail();return {...p,paypal_order_id:id,approve_url:url.href};
   }
   const id=input.paypalId,a=await owned();if(a.paypal_order_id!==id)throw fail();let {d,u}=await details(id);
   if(d.status==='APPROVED'&&!(u.payments?.captures?.length)){const c=await action('claim',{p_paypal_id:id});if(c.paypal_order_id!==id)throw fail();if(c.capture_claimed===true){captureGrant=true;try{await transport('/v2/checkout/orders/'+id+'/capture',{method:'POST',requestId:identity(orderId,'capture'),body:{}});}catch{/* unknown outcome: GET only */}}({d,u}=await details(id));}
   const caps=u.payments?.captures,k=caps?.[0];
   if(d.status!=='COMPLETED'||caps?.length!==1||k?.status!=='COMPLETED'||k.final_capture!==true||!REF.test(k.id||'')||k.amount?.currency_code!=='PHP'||k.amount?.value!=='1.00')throw fail();
   const verified=await owned();
   if(verified.paypal_order_id!==id||verified.capture_claimed!==true)throw fail();
   const settled=await action('settle',{p_paypal_id:id,p_capture_id:k.id,p_amount_minor:100,p_currency:'PHP'});
   // A deposit callback replay may follow the already verified balance capture.
   const paid = stage==='balance' || settled.payment_status==='Paid' ? planTotal : 100;
   if(settled.paypal_order_id!==id||settled.amount_paid_minor!==paid||settled.outstanding_minor!==planTotal-paid||settled.payment_status!==(paid===planTotal?'Paid':'Partially Paid'))throw fail();
   return {...settled,paypal_capture_id:k.id};
  }catch{throw fail();}finally{active.delete(orderId);}
 }
 return Object.freeze({start:(stage,customer,input)=>run(stage,'start',customer,input),capture:(stage,customer,input)=>run(stage,'capture',customer,input)});
}
module.exports={createTrustedExecution};
