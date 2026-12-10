'use strict';
const {createAtomicPayPal,stagingConfig}=require('./jcn-paypal-atomic');
const {verifiedPayableTotal,cents}=require('./unified-order-policy');
const STAGE='https://zyjjnskkwiittzrjlode.supabase.co';
const SANDBOX='https://api-m.sandbox.paypal.com';
function assert(ok,message){if(!ok)throw new Error(message);}
function approval(href){
  const url=new URL(href);
  assert(url.origin==='https://www.sandbox.paypal.com' && !url.username && !url.password,'Invalid sandbox approval URL.');
  return url.href;
}
function createBridge({env,supabase,getOrder,fetchImpl=fetch}){
  const mode=String(env.JCN_PAYPAL_CHECKOUT_MODE||'legacy').trim().toLowerCase();
  const stage=env.JCN_STAGING_LOCAL_ONLY==='true'||env.JCN_STUDIO_V2_REVIEW_ENV==='staging'||env.SUPABASE_URL===STAGE||supabase.supabaseUrl===STAGE;
  if(mode!=='atomic'){
    assert(!stage && env.JCN_PAYPAL_ENVIRONMENT!=='sandbox','PayPal is disabled until the local staging sandbox is configured.');
    return null;
  }
  stagingConfig(env,supabase);
  const port=Number(env.PORT||5000);
  assert(Number.isInteger(port)&&port>=1&&port<=65535,'Invalid local port.');
  const base=`http://127.0.0.1:${port}`;
  const clientId=env.JCN_PAYPAL_SANDBOX_CLIENT_ID,secret=env.JCN_PAYPAL_SANDBOX_CLIENT_SECRET;
  assert(typeof clientId==='string'&&clientId.trim()&&typeof secret==='string'&&secret.trim(),'Sandbox credentials required.');
  async function provider(route,options={}){
    assert(/^\/v2\/checkout\/orders(?:\/[A-Za-z0-9_-]{1,64}(?:\/capture)?)?$/.test(route),'Invalid sandbox API route.');
    const auth=Buffer.from(`${clientId}:${secret}`).toString('base64');
    const tokenResponse=await fetchImpl(SANDBOX+'/v1/oauth2/token',{method:'POST',headers:{Authorization:`Basic ${auth}`,'Content-Type':'application/x-www-form-urlencoded'},body:'grant_type=client_credentials',redirect:'error',signal:AbortSignal.timeout(15000)});
    const token=await tokenResponse.json();
    assert(tokenResponse.ok&&typeof token.access_token==='string'&&token.access_token,'Sandbox authentication failed.');
    const response=await fetchImpl(SANDBOX+route,{method:options.method||'GET',headers:{Authorization:`Bearer ${token.access_token}`,'Content-Type':'application/json',Prefer:'return=representation',...(options.requestId?{'PayPal-Request-Id':options.requestId}:{})},...(options.body!==undefined?{body:JSON.stringify(options.body)}:{}),redirect:'error',signal:AbortSignal.timeout(15000)});
    const result=await response.json();
    assert(response.ok,'Sandbox payment request requires review.');
    return result;
  }
  const api=createAtomicPayPal({supabase,env,provider,getOrder,returnBase:base});
  async function checkoutForm(customer,input,calculate){
    const phone=String(input.customer_phone||'').trim();
    assert(/^09[0-9]{9}$/.test(phone),'Invalid customer phone.');
    let order=await api.checkout(String(customer.id),input,null);
    if(!order){
      const verified=await calculate({customerId:customer.id,items:input.items});
      assert(cents(input.total_amount,'Checkout total',false)===cents(verified.total_amount,'Verified total',false),'Prices or shipping changed.');
      const payload={user_id:customer.id,customer_name:customer.full_name||customer.username,customer_email:customer.email,customer_phone:phone,shipping_address:verified.shipping.address,subtotal:verified.subtotal,delivery_fee:verified.delivery_fee,total_weight_grams:verified.shipping.total_weight_grams,shipping_region:verified.shipping.region,payment_method:'PayPal',total_amount:verified.total_amount,items:verified.items};
      order=await api.checkout(String(customer.id),input,payload);
    }
    assert(order?.id&&String(order.user_id)===String(customer.id)&&order.payment_method==='PayPal'&&order.stock_reserved_at&&cents(verifiedPayableTotal(order),'Saved total',false)===cents(input.total_amount,'Checkout total',false),'Invalid saved order.');
    if(order.payment_status==='Paid')return {orderId:order.id,url:`${base}/customer/html/customer-orders.html?payment=review&order_id=${encodeURIComponent(order.id)}`};
    const result=await api.create(order.id,String(customer.id),true);
    if(['APPROVED','COMPLETED'].includes(result.status))return {orderId:order.id,url:`${base}/api/paypal/success?${new URLSearchParams({system_order_id:order.id,token:result.id})}`};
    const link=result.links?.find(x=>['approve','payer-action'].includes(x.rel));
    assert(link?.href,'Sandbox approval URL missing.');
    return {orderId:order.id,url:approval(link.href)};
  }
  return {...api,checkoutForm,approval,base};
}
module.exports={createBridge,approval};
