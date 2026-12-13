'use strict';
// Candidate for local staging sandbox only. No direct order writes.
const {createHash} = require('node:crypto');
const {verifiedPayableTotal,cents,isCustomized,assertRegularPayPalOrder} = require('./unified-order-policy');
const STAGE='https://zyjjnskkwiittzrjlode.supabase.co';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REF=/^[A-Za-z0-9_-]{1,64}$/;
const hash=s=>createHash('sha256').update(s).digest('hex');
function assert(ok,msg){if(!ok)throw new Error(msg);}
function stagingConfig(env,client){
  assert(env.NODE_ENV==='development' && !env.VERCEL && !env.VERCEL_ENV && !env.VERCEL_TARGET_ENV && env.JCN_STAGING_LOCAL_ONLY==='true' && env.JCN_STUDIO_V2_REVIEW_ENV==='staging' && env.JCN_PAYPAL_ENVIRONMENT==='sandbox' && env.JCN_PAYPAL_CHECKOUT_MODE==='atomic' && env.SUPABASE_URL===STAGE && client.supabaseUrl===STAGE,'Atomic PayPal is restricted to local staging sandbox.');
  return 'sandbox';
}
function identity(customerId,input){
  assert(UUID.test(customerId) && UUID.test(input.request_id),'Invalid checkout request key.');
  assert(Array.isArray(input.items) && input.items.length>0 && input.items.length<=100,'Invalid checkout items.');
  const items=input.items.map(i=>{
    assert(i && !isCustomized(i),'Customized payment requires its own approved checkout.');
    const product_id=String(i.product_id||i.id||'').toLowerCase(),size=String(i.size||''),color=String(i.color||''),quantity=Number(i.quantity);
    assert(UUID.test(product_id)&&size&&color&&Number.isSafeInteger(quantity)&&quantity>0,'Invalid checkout item.');
    return {product_id,size,color,quantity};
  });
  return {p_customer_id:customerId,p_request_id:input.request_id,p_fingerprint:hash(JSON.stringify({items,phone:String(input.customer_phone||'').trim(),address:String(input.shipping_address||'').trim(),total:cents(input.total_amount,'Checkout total',false),method:'PayPal'}))};
}
function createAtomicPayPal({supabase,env,provider,getOrder,returnBase}){
  const environment=stagingConfig(env,supabase);
  const local=new URL(returnBase);
  assert(local.protocol==='http:' && ['localhost','127.0.0.1'].includes(local.hostname) && local.origin===returnBase,'Invalid staging return origin.');
  async function rpc(name,args){const {data,error}=await supabase.rpc(name,args);if(error)throw new Error('Payment requires reconciliation.');return data;}
  function attempt(order,action,id=null){return rpc('jcn_paypal_attempt',{p_order_id:order.id,p_customer_id:order.user_id,p_environment:environment,p_action:action,p_paypal_id:id});}
  function checkOrder(order,customer){assert(order && UUID.test(order.id) && UUID.test(order.user_id) && (!customer || order.user_id===customer) && order.payment_method==='PayPal' && order.stock_reserved_at,'Order requires verified stock reservation and ownership.');assertRegularPayPalOrder(order);return verifiedPayableTotal(order);} 
  function detailsFor(details,order,id,amount){const unit=details?.purchase_units?.[0];assert(REF.test(id)&&details?.id===id&&details.intent==='CAPTURE'&&details.purchase_units.length===1&&unit?.reference_id===order.id&&unit?.amount?.currency_code==='PHP'&&unit.amount.value===amount,'PayPal reference or amount mismatch.');return unit;}
  async function checkout(customer,input,payload=null){return rpc('jcn_order_checkout',{...identity(customer,input),p_payload:payload});}
  async function create(orderId,customer,redirect=false){
    const order=await getOrder(orderId),amount=checkOrder(order,customer);
    assert(customer && ['Pending','Pending Payment'].includes(order.status)&&['Unpaid','Pending'].includes(order.payment_status)&&!order.paypal_capture_id,'Order not payable.');
    await attempt(order,'prepare');
    if(order.paypal_order_id){assert(REF.test(order.paypal_order_id),'Invalid provider reference.');const existing=await provider('/v2/checkout/orders/'+encodeURIComponent(order.paypal_order_id));detailsFor(existing,order,order.paypal_order_id,amount);return {...existing,success:true,actual_amount:amount};}
    const body={intent:'CAPTURE',purchase_units:[{reference_id:order.id,description:'JCN Apparel Order',amount:{currency_code:'PHP',value:amount}}]};
    if(redirect)body.payment_source={paypal:{experience_context:{brand_name:'JCN Apparel',user_action:'PAY_NOW',shipping_preference:'NO_SHIPPING',return_url:`${returnBase}/api/paypal/success?system_order_id=${encodeURIComponent(order.id)}`,cancel_url:`${returnBase}/api/paypal/cancel?system_order_id=${encodeURIComponent(order.id)}`}}};
    const result=await provider('/v2/checkout/orders',{method:'POST',body,requestId:hash('jcn-create-'+environment+'-'+order.id).slice(0,38)});
    assert(REF.test(result?.id||''),'Invalid provider reference.');
    await attempt(order,'bind',result.id);
    return {...result,success:true,actual_amount:amount};
  }
  async function capture(orderId,id,customer=null){
    const order=await getOrder(orderId),amount=checkOrder(order,customer);
    assert(REF.test(id||'')&&order.paypal_order_id===id&&order.paypal_environment===environment,'Payment reference requires reconciliation.');
    const route='/v2/checkout/orders/'+encodeURIComponent(id);
    let details=await provider(route),unit=detailsFor(details,order,id,amount);
    if(details.status==='APPROVED'&&!unit.payments?.captures?.length){
      assert(['Pending','Pending Payment'].includes(order.status)&&['Unpaid','Pending'].includes(order.payment_status)&&!order.paypal_capture_id,'Order not payable.');
      const claimed=await attempt(order,'claim',id);
      if(claimed?.capture_claimed===true){try{await provider(route+'/capture',{method:'POST',body:{},requestId:hash('jcn-capture-'+environment+'-'+id).slice(0,38)});}catch{ /* authoritative GET below */ }}
      details=await provider(route);unit=detailsFor(details,order,id,amount);
    }
    const captures=unit.payments?.captures||[],receipt=captures[0];
    assert(details.status==='COMPLETED'&&captures.length===1&&receipt.status==='COMPLETED'&&REF.test(receipt.id||'')&&receipt.amount?.currency_code==='PHP'&&receipt.amount.value===amount,'Payment not verified. Do not pay again until checked.');
    const saved=await rpc('jcn_paypal_settle_capture',{p_order_id:order.id,p_actor_id:order.user_id,p_as_admin:false,p_environment:environment,p_paypal_id:id,p_capture_id:receipt.id,p_amount_minor:cents(amount,'Verified amount',false),p_currency:'PHP'});
    assert(saved?.id===order.id&&saved.payment_status==='Paid'&&saved.paypal_capture_id===receipt.id&&!['Cancelled','Canceled'].includes(saved.status),'Payment requires reconciliation.');
    return {success:true,payment_status:saved.payment_status,status:saved.status,order_number:saved.order_number||saved.id,amount,paypal_capture_id:receipt.id,reconciliation_required:false,message:'Payment verified.'};
  }
  return {checkout,create,capture};
}
module.exports={createAtomicPayPal,stagingConfig,identity};
