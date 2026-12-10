'use strict';
const {createHash}=require('node:crypto');
const {cents,isCustomized,verifiedPayableTotal,OrderPolicyError}=require('./unified-order-policy');
const STAGE='https://zyjjnskkwiittzrjlode.supabase.co';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function requireThat(ok,message,status=409){if(!ok)throw new OrderPolicyError(message,status);}
function createAtomicOrders({env,supabase,req}){
  const stage=env.JCN_STAGING_LOCAL_ONLY==='true'||env.JCN_STUDIO_V2_REVIEW_ENV==='staging'||env.SUPABASE_URL===STAGE||supabase.supabaseUrl===STAGE;
  const mode=env.JCN_ATOMIC_ORDER_MODE||'legacy';
  if(mode==='legacy'&&!stage)return null;
  requireThat(mode==='atomic'&&env.NODE_ENV==='development'&&!env.VERCEL&&!env.VERCEL_ENV&&!env.VERCEL_TARGET_ENV&&env.JCN_STAGING_LOCAL_ONLY==='true'&&env.JCN_STUDIO_V2_REVIEW_ENV==='staging'&&env.SUPABASE_URL===STAGE&&supabase.supabaseUrl===STAGE,'Atomic orders require local staging configuration.',503);
  requireThat(['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket?.remoteAddress)&&req.socket?.localAddress==='127.0.0.1'&&!req.headers?.['x-forwarded-for']&&!req.headers?.forwarded,'Local staging requests only.',403);
  async function rpc(name,args){const {data,error}=await supabase.rpc(name,args);if(error)throw new OrderPolicyError('Order requires reconciliation. Retry with the same request or contact support.',409);return data;}
  async function checkout(customer,input,calculate){
    requireThat(UUID.test(customer?.id||'')&&UUID.test(input?.request_id||''),'A valid checkout request ID is required.',400);
    requireThat(input.payment_method==='COD','Invalid payment method.',400);
    const phone=String(input.customer_phone||'').trim();
    requireThat(/^09[0-9]{9}$/.test(phone),'Invalid contact number.',400);
    requireThat(Array.isArray(input.items)&&input.items.length>0&&input.items.length<=100,'Invalid order items.',400);
    const items=input.items.map(i=>{
      requireThat(i&&!isCustomized(i),'Customized orders require approved checkout.');
      const product_id=String(i.product_id||i.id||'').toLowerCase(),size=String(i.size||''),color=String(i.color||''),quantity=Number(i.quantity);
      requireThat(UUID.test(product_id)&&size&&color&&Number.isSafeInteger(quantity)&&quantity>0,'Invalid order item.',400);
      return {product_id,size,color,quantity};
    });
    const total=cents(input.total_amount,'Checkout total',false);
    const fingerprint=createHash('sha256').update(JSON.stringify({items,phone,address:String(input.shipping_address||'').trim(),total,method:'COD'})).digest('hex');
    const identity={p_customer_id:customer.id,p_request_id:input.request_id,p_fingerprint:fingerprint};
    let order=await rpc('jcn_order_checkout',{...identity,p_payload:null});
    let shipping;
    if(!order){
      const verified=await calculate({customerId:customer.id,items:input.items});
      requireThat(total===cents(verified.total_amount,'Verified total',false),'Prices or shipping changed. Refresh checkout.');
      shipping=verified.shipping;
      order=await rpc('jcn_order_checkout',{...identity,p_payload:{user_id:customer.id,customer_name:customer.full_name||customer.username,customer_email:customer.email,customer_phone:phone,shipping_address:shipping.address,subtotal:verified.subtotal,delivery_fee:verified.delivery_fee,total_amount:verified.total_amount,total_weight_grams:shipping.total_weight_grams,shipping_region:shipping.region,payment_method:'COD',items:verified.items}});
    }
    requireThat(order&&UUID.test(order.id||'')&&order.user_id===customer.id&&order.payment_method==='COD'&&order.stock_reserved_at&&order.checkout_request_id===input.request_id&&cents(verifiedPayableTotal(order),'Saved total',false)===total,'Invalid saved checkout.');
    requireThat(!['cancelled','canceled'].includes(String(order.status).toLowerCase()),'This checkout was cancelled. Start a new order.');
    return {success:true,message:'Order placed successfully.',order,shipping:shipping||{address:order.shipping_address,region:order.shipping_region,total_weight_grams:order.total_weight_grams,delivery_fee:order.delivery_fee},subtotal:order.subtotal,delivery_fee:order.delivery_fee,total_amount:order.total_amount};
  }
  async function cancel(customer,id){
    requireThat(UUID.test(customer?.id||'')&&UUID.test(id||''),'Invalid order identity.',400);
    const order=await rpc('jcn_end_unfulfilled_order',{p_order_id:id,p_actor_id:customer.id,p_action:'cancel'});
    requireThat(order?.id===id&&order.user_id===customer.id&&['cancelled','canceled'].includes(String(order.status).toLowerCase()),'Order cancellation requires reconciliation.');
    return {success:true,message:'Order cancelled successfully.'};
  }
  return {checkout,cancel};
}
module.exports={createAtomicOrders};
