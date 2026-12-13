"use strict";
// Real authenticated application mount. Review only until atomic legacy gates,
// provider return/capture integration and refund reconciliation are approved.
const {planSummary}=require('./jcn-studio-v2-bulk-payment');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BASE='/api/customer/studio-v2/bulk-orders/:orderId';
function reviewAvailable(env,req){
 const h=req.headers||{}, local=['127.0.0.1','::1','::ffff:127.0.0.1'];
 return env.NODE_ENV==='development'&&!env.VERCEL&&!env.VERCEL_ENV&&!env.VERCEL_TARGET_ENV&&env.JCN_BULK_APPLICATION_REVIEW_ENABLED==='true'&&env.JCN_BULK_LEDGER_READ_ENABLED==='true'&&env.JCN_PAYPAL_ENVIRONMENT==='sandbox'&&env.JCN_PAYPAL_CAPSTONE_TEST_MODE==='false'&&local.includes(req.socket?.remoteAddress)&&local.includes(req.socket?.localAddress)&&/^(localhost|127\.0\.0\.1):(?:5000|5500)$/.test(h.host||'')&&(req.socket?.localPort==null||String(req.socket.localPort)===String(h.host).split(':').at(-1))&&(!h.origin||h.origin==='http://'+h.host)&&!Object.keys(h).some(k=>/^(forwarded|x-forwarded|x-real-ip|x-vercel)/i.test(k));
}
function reviewPayment(plan,customerId,orderId){
 if(!plan||plan.customer_id!==customerId||plan.order_id!==orderId||plan.reservation_active!==true||plan.cancelled===true||plan.refunded===true)throw Error('Unavailable');
 const s=planSummary(plan);
 // A claim is not a receipt. Never infer refundable amount or authorization to refund.
 const attempts=plan.attempts||{};
 const uncertain=Object.entries(attempts).some(([stage,a])=>{
   const settled=stage==='deposit'?s.amount_paid_minor>=s.initial_due_minor:stage==='balance'&&s.amount_paid_minor===s.total_minor;
   return !settled&&Boolean(a?.create_claimed_at||a?.claimed_at||a?.paypal_order_id||a?.request_id);
 });
 return {order_id:orderId,...s,requires_reconciliation:uncertain||s.amount_paid_minor>0,refund_enabled:false,payment_enabled:false,actual_payments_enabled:false};
}
function mountBulkApplicationRoutes({app,supabase,authenticate,env=process.env}){
 if(!app||typeof authenticate!=='function'||typeof supabase?.rpc!=='function')throw Error('Bulk application dependencies required');
 const deny=(res,status,message)=>res.status(status).json({success:false,message});
 const gate=(req,res,next)=>{res.set('Cache-Control','no-store');return reviewAvailable(env,req)?next():deny(res,404,'Bulk review unavailable.');};
 const owned=(req,res,next)=>UUID.test(req.customer?.id||'')&&req.customer.role==='customer'&&String(req.customer.status||'').toLowerCase()==='active'?next():deny(res,403,'Active customer required.');
 app.get('/api/customer/studio-v2/bulk-capabilities',gate,authenticate,owned,async(req,res)=>{
   const local=env.JCN_BULK_LOCAL_MUTATIONS_ENABLED==='true'&&await require('./jcn-studio-v2-bulk-local-http').available(env,supabase,req);
   return res.json({success:true,checkout_review:true,payment_review:true,checkout_enabled:false,payment_enabled:false,refund_enabled:false,actual_payments_enabled:false,...(local?{local_checkout_enabled:true}:{})});
 });
 app.post('/api/customer/studio-v2/bulk-checkout/prepare',gate,authenticate,owned,async(req,res)=>{
   const body=req.body;
   if(!body||Array.isArray(body)||typeof body!=='object'||Object.keys(body).sort().join('|')!=='customer_phone|items|payment_method|shipping_address|total_amount'||body.payment_method!=='PayPal')return deny(res,400,'Invalid checkout review request.');
   try {const {prepareStudioBulkOrder}=require('./jcn-studio-v2-cod-order');const review=await prepareStudioBulkOrder({supabase,env,customerId:req.customer.id,body,localRequest:true});return res.json({success:true,review});}
   catch(e){return deny(res,[400,401,403,404,409,503].includes(e?.status)?e.status:503,'Unable to verify bulk checkout. Refresh the approved design and shipping information.');}
 });
 app.post('/api/customer/studio-v2/bulk-checkout',gate,authenticate,owned,(req,res)=>deny(res,503,'Bulk checkout activation is pending. No order or payment was submitted.'));
 app.get(BASE+'/payment-review',gate,authenticate,owned,async(req,res)=>{
   if(!UUID.test(req.params?.orderId||''))return deny(res,400,'Invalid order reference.');
   try{const {data,error}=await supabase.rpc('jcn_studio_v2_bulk_read_v1',{p_customer_id:req.customer.id,p_order_id:req.params.orderId});if(error)throw Error('Unavailable');if(!data||data.customer_id!==req.customer.id||data.order_id!==req.params.orderId)return deny(res,404,'Bulk order unavailable.');return res.json({success:true,review:reviewPayment(data,req.customer.id,req.params.orderId)});}catch{return deny(res,503,'Verified payment review unavailable.');}
 });
 app.post(BASE+'/refund',gate,authenticate,owned,(req,res)=>deny(res,503,'Refund execution is disabled. Contact JCN support for reconciliation.'));
}
module.exports={mountBulkApplicationRoutes,reviewAvailable,reviewPayment};
