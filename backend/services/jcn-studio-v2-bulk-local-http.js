'use strict';
// Disabled unless an explicitly opted-in local sandbox AND a disposable DB contract
// are present. No use of the commercial PayPal credentials or live API.
const {assertLocalBulkMutation}=require('./jcn-studio-v2-bulk-local-gate');
const {createLocalBulkPaymentService}=require('./jcn-studio-v2-bulk-payment');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REF=/^[A-Za-z0-9_-]{1,64}$/;
const CONTRACT='jcn-bulk-local-127-disposable';
const BASE='/api/customer/studio-v2/bulk-local';
const STAFF='/api/staff/studio-v2/bulk-local';
const LOOP=['127.0.0.1','::1','::ffff:127.0.0.1'];
const RPC=Object.freeze({jcn_studio_v2_commit_bulk_v1:'jcn_bulk_local_commit_v1',jcn_studio_v2_bulk_payment_v1:'jcn_bulk_local_payment_v1',jcn_studio_v2_bulk_claim_create_v1:'jcn_bulk_local_claim_v1',jcn_studio_v2_bulk_read_v1:'jcn_studio_v2_bulk_read_v1'});
function gate(env,supabase,req){
 const h=req.headers||{}, host=h.host||'', origin='http://'+host;
 if(env?.JCN_BULK_SANDBOX_PROVIDER_ENABLED!=='true'||env.JCN_REGULAR_PAYPAL_ENABLED!=='false'||env.JCN_REGULAR_PAYPAL_OWNER_APPROVED!=='false'||env.JCN_STUDIO_V2_REVIEW_ENV!=='normal-local'||env.JCN_STAGING_LOCAL_ONLY==='true'||!REF.test(env.JCN_BULK_SANDBOX_MERCHANT_ID||'')||!env.JCN_BULK_SANDBOX_CLIENT_ID||!env.JCN_BULK_SANDBOX_CLIENT_SECRET||!LOOP.includes(req.socket?.remoteAddress)||!LOOP.includes(req.socket?.localAddress)||!/^(localhost|127\.0\.0\.1):(?:5000|5500)$/.test(host)||String(req.socket?.localPort)!==host.split(':').at(-1)||Object.keys(h).some(k=>/^(forwarded|x-forwarded|x-real-ip|x-vercel)/i.test(k))||(h.origin&&h.origin!==origin)||(req.method==='POST'&&h.origin!==origin))return false;
 try{assertLocalBulkMutation({env,supabase,isolatedOnly:true,localRequest:true});return true;}catch{return false;}
}
async function available(env,supabase,req){
 if(!gate(env,supabase,req))return false;
 try{const {data,error}=await supabase.rpc('jcn_bulk_local_contract_v1');return !error&&data===CONTRACT;}catch{return false;}
}
function providerAdapter(env,origin,transport=globalThis.fetch,refundMode=false){
 if(!/^http:\/\/(localhost|127\.0\.0\.1):(?:5000|5500)$/.test(origin)||env.JCN_PAYPAL_ENVIRONMENT!=='sandbox'||env.JCN_BULK_SANDBOX_PROVIDER_ENABLED!=='true'||env.JCN_PAYPAL_CAPSTONE_TEST_MODE!=='false'||!env.JCN_BULK_SANDBOX_CLIENT_ID||!env.JCN_BULK_SANDBOX_CLIENT_SECRET||typeof transport!=='function')throw Error('Sandbox provider unavailable');
 const base='https://api-m.sandbox.paypal.com';let access;
 async function request(path,init){const r=await transport(base+path,{...init,redirect:'error',signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('Sandbox provider response requires reconciliation');return r.json();}
 return async(path,{method,requestId,body}={})=>{
  const create=path==='/v2/checkout/orders'&&method==='POST';
  const get=/^\/v2\/checkout\/orders\/[A-Za-z0-9_-]{1,64}$/.test(path)&&method==='GET';
  const capture=/^\/v2\/checkout\/orders\/[A-Za-z0-9_-]{1,64}\/capture$/.test(path)&&method==='POST';
  const refund=refundMode===true&&env.JCN_BULK_LOCAL_REFUNDS_ENABLED==='true'&&method==='POST'&&/^\/v2\/payments\/captures\/[A-Za-z0-9_-]{1,64}\/refund$/.test(path);
  const refundRead=refundMode===true&&env.JCN_BULK_LOCAL_REFUNDS_ENABLED==='true'&&method==='GET'&&/^\/v2\/payments\/refunds\/[A-Za-z0-9_-]{1,64}$/.test(path);
  if((refundMode?(!refund&&!refundRead):(!create&&!get&&!capture))||method==='POST'&&!UUID.test(requestId||''))throw Error('Unsupported provider operation');
  if(refund&&(body?.invoice_id!==requestId||body?.amount?.currency_code!=='PHP'||!/^\d+\.\d{2}$/.test(body?.amount?.value||'')))throw Error('Invalid refund payload');
  if(!access){const t=await request('/v1/oauth2/token',{method:'POST',headers:{Authorization:'Basic '+Buffer.from(env.JCN_BULK_SANDBOX_CLIENT_ID+':'+env.JCN_BULK_SANDBOX_CLIENT_SECRET).toString('base64'),'Content-Type':'application/x-www-form-urlencoded'},body:'grant_type=client_credentials'});if(typeof t.access_token!=='string'||!t.access_token)throw Error('Sandbox token unavailable');access=t.access_token;}
  const headers={Authorization:'Bearer '+access,'Content-Type':'application/json'};
  if(method==='POST')headers['PayPal-Request-Id']=requestId;
  if(refund)headers.Prefer='return=representation';
  if(create){if(body?.intent!=='CAPTURE'||body.purchase_units?.length!==1)throw Error('Invalid order');body={...body,payment_source:{paypal:{experience_context:{return_url:origin+'/customer/html/customer-orders.html'+(env.JCN_BULK_LOCAL_RETURN_ENABLED==='true'?'?jcn_bulk_return=approved':''),cancel_url:origin+'/customer/html/customer-orders.html'+(env.JCN_BULK_LOCAL_RETURN_ENABLED==='true'?'?jcn_bulk_return=cancel':''),shipping_preference:'NO_SHIPPING',user_action:'PAY_NOW'}}}};}
  return request(path,{method,headers,...(method==='POST'?{body:JSON.stringify(body||{})}:{})});
 };
}
function exact(body,keys){return body&&typeof body==='object'&&!Array.isArray(body)&&Object.keys(body).sort().join('|')===keys.slice().sort().join('|');}
function mountLocalBulkRoutes({app,supabase,authenticate,authenticateStaff,env=process.env,providerFactory=providerAdapter,commitOrder}){
 const deny=(res,status,message)=>res.status(status).json({success:false,message});
 const pre=(req,res,next)=>{res.set('Cache-Control','no-store');return gate(env,supabase,req)?next():deny(res,404,'Local bulk transaction unavailable.');};
 const proof=async(req,res,next)=>await available(env,supabase,req)?next():deny(res,503,'Isolated database contract unavailable.');
 const customer=(req,res,next)=>UUID.test(req.customer?.id||'')&&req.customer.role==='customer'&&String(req.customer.status).toLowerCase()==='active'?next():deny(res,403,'Active customer required.');
 const staff=(req,res,next)=>UUID.test(req.staff?.id||'')&&['cashier','inventory_staff','admin'].includes(req.staff.role)&&String(req.staff.status).toLowerCase()==='active'?next():deny(res,403,'Active staff required.');
 // Only the reviewed RPCs can be mapped to local privileged wrappers. No fallback
 // to the original disabled mutation RPCs; table reads remain the regular client.
 const client={supabaseUrl:supabase.supabaseUrl,from:(...a)=>supabase.from(...a),rpc:(n,args)=>{if(!Object.hasOwn(RPC,n))throw Error('Unapproved local RPC');return supabase.rpc(RPC[n],args);}};
 const opts=()=>({env,supabase:client,isolatedOnly:true,localRequest:true});
 const err=(res)=>deny(res,409,'Operation not confirmed. Refresh My Orders or request reconciliation before retrying.');
 app.post(BASE+'/checkout',pre,authenticate,customer,proof,async(req,res)=>{
  if(!exact(req.body,['payment_method','items','customer_phone','shipping_address','total_amount'])||req.body.payment_method!=='PayPal')return deny(res,400,'Invalid bulk checkout request.');
  try{const commit=commitOrder||require('./jcn-studio-v2-cod-order').commitStudioBulkOrder;const order=await commit({...opts(),customerId:req.customer.id,body:req.body});return res.json({success:true,order,local_sandbox:true,actual_payments_enabled:false});}catch{return err(res);}
 });
 for(const action of ['start','capture'])app.post(BASE+'/orders/:orderId/'+action,pre,authenticate,customer,proof,async(req,res)=>{
  if(!UUID.test(req.params?.orderId||'')||!exact(req.body,action==='start'?['stage']:['stage','paypal_id'])||!['deposit','balance'].includes(req.body.stage)||action==='capture'&&!REF.test(req.body.paypal_id||''))return deny(res,400,'Invalid payment request.');
  try{const provider=providerFactory(env,'http://'+req.headers.host);const service=createLocalBulkPaymentService({...opts(),provider,merchantId:env.JCN_BULK_SANDBOX_MERCHANT_ID});const args={customerId:req.customer.id,orderId:req.params.orderId,stage:req.body.stage,paypalId:req.body.paypal_id};const result=await service[action](args);return res.json({success:true,local_sandbox:true,actual_payments_enabled:false,result});}catch{return err(res);}
 });
 app.post(BASE+'/orders/:orderId/reconciliation',pre,authenticate,customer,proof,async(req,res)=>{
  if(!UUID.test(req.params?.orderId||'')||!exact(req.body,['reason'])||!['refund-request','uncertain-payment'].includes(req.body.reason))return deny(res,400,'Invalid reconciliation request.');
  try{const {data,error}=await supabase.rpc('jcn_bulk_local_reconciliation_v1',{p_customer_id:req.customer.id,p_order_id:req.params.orderId,p_reason:req.body.reason});if(error||!data||data.order_id!==req.params.orderId||data.status!=='review-required'||data.refund_enabled!==false)throw Error('Hold unconfirmed');return res.json({success:true,local_sandbox:true,actual_payments_enabled:false,case:data});}catch{return err(res);}
 });
 app.post(STAFF+'/orders/:orderId/action',pre,authenticateStaff,staff,proof,async(req,res)=>{
  const b=req.body;if(!UUID.test(req.params?.orderId||'')||!exact(b,['action','revision','key','checked'])||!Number.isInteger(b.revision)||b.revision<0||b.revision>=2147483647||!/^[A-Za-z0-9_-]{16,128}$/.test(b.key||'')||!Array.isArray(b.checked)||b.checked.length>100||b.checked.some(n=>!Number.isInteger(n)||n<0||n>100))return deny(res,400,'Invalid staff action.');
  const allowed=['verify-order','release'].includes(b.action)?['cashier','admin']:['start','ready'].includes(b.action)?['inventory_staff','admin']:[];
  if(!allowed.includes(req.staff.role))return deny(res,403,'Staff role not authorized.');
  try{const {data,error}=await supabase.rpc('jcn_bulk_local_staff_v1',{p_order_id:req.params.orderId,p_actor_id:req.staff.id,p_action:b.action,p_revision:b.revision,p_key:b.key,p_checked:b.checked});if(error||!data||data.order_id!==req.params.orderId)throw Error('Action unconfirmed');return res.json({success:true,local_sandbox:true,actual_payments_enabled:false,result:data});}catch{return err(res);}
 });
 if(env.JCN_BULK_LOCAL_STAFF_UI_ENABLED==='true'){
  app.get(STAFF+'/orders/:orderId/view',pre,authenticateStaff,staff,proof,async(req,res)=>{
   if(!UUID.test(req.params?.orderId||''))return deny(res,400,'Invalid order.');
   try{const {data,error}=await supabase.rpc('jcn_bulk_local_staff_view_v1',{p_actor_id:req.staff.id,p_order_id:req.params.orderId});if(error||data?.order_id!==req.params.orderId)return deny(res,404,'Bulk view unavailable.');return res.json({success:true,local_sandbox:true,actual_payments_enabled:false,result:{...data,can_refund:data.can_refund===true&&env.JCN_BULK_LOCAL_REFUNDS_ENABLED==='true'}});}catch{return err(res);}
  });
 }
 if(env.JCN_BULK_LOCAL_REFUNDS_ENABLED==='true'){
  const {refundService}=require('./jcn-studio-v2-bulk-refund');
  const admin=(req,res,next)=>req.staff.role==='admin'?next():deny(res,403,'Admin required.');
  app.post(STAFF+'/orders/:orderId/refund',pre,authenticateStaff,staff,admin,proof,async(req,res)=>{
   const b=req.body;
   if(!UUID.test(req.params?.orderId||'')||!['issue','verify'].includes(b?.action)||!['deposit','balance'].includes(b?.stage)||!exact(b,b.action==='issue'?['action','stage']:['action','stage','refund_id'])||(b.action==='verify'&&!REF.test(b.refund_id||'')))return deny(res,400,'Invalid refund request.');
   try{
    const service=refundService({rpc:(...a)=>supabase.rpc(...a),provider:providerFactory(env,'http://'+req.headers.host,undefined,true)});
    const result=await service.run({orderId:req.params.orderId,actorId:req.staff.id,stage:b.stage,action:b.action,refundId:b.refund_id});
    return res.json({success:true,local_sandbox:true,actual_payments_enabled:false,result});
   }catch{return err(res);}
  });
  app.get(BASE+'/orders/:orderId/refund-status',pre,authenticate,customer,proof,async(req,res)=>{
   if(!UUID.test(req.params?.orderId||''))return deny(res,400,'Invalid order.');
   try{const {data,error}=await supabase.rpc('jcn_bulk_local_refund_status_v1',{p_customer_id:req.customer.id,p_order_id:req.params.orderId});if(error||data?.order_id!==req.params.orderId)throw Error('Receipt unavailable');return res.json({success:true,local_sandbox:true,actual_payments_enabled:false,result:data});}catch{return err(res);}
  });
 }
 // Separate opt-in for sandbox financial administration. Never mount on hosted startup.
 if(env.JCN_BULK_LOCAL_FINANCE_ENABLED==='true'&&env.JCN_BULK_LOCAL_REFUNDS_ENABLED==='true'){
  const financeAdmin=(req,res,next)=>req.staff.role==='admin'?next():deny(res,403,'Admin required.');
  app.get(STAFF+'/financial-report',pre,authenticateStaff,staff,financeAdmin,proof,async(req,res)=>{
   try{const {data,error}=await supabase.rpc('jcn_bulk_local_financial_report_v1',{p_actor_id:req.staff.id});if(error||data?.environment!=='sandbox'||data.currency!=='PHP'||!Array.isArray(data.rows))throw Error('Report unavailable');return res.json({success:true,local_sandbox:true,actual_payments_enabled:false,result:data});}catch{return err(res);}
  });
  app.post(STAFF+'/orders/:orderId/close-refund',pre,authenticateStaff,staff,financeAdmin,proof,async(req,res)=>{
   if(!UUID.test(req.params?.orderId||'')||!exact(req.body,['request_id'])||!UUID.test(req.body.request_id||''))return deny(res,400,'Invalid closure request.');
   try{const {data,error}=await supabase.rpc('jcn_bulk_local_close_refund_v1',{p_order_id:req.params.orderId,p_actor_id:req.staff.id,p_request_id:req.body.request_id});if(error||data?.order_id!==req.params.orderId||data.status!=='Cancelled'||data.disposition!=='quarantine')throw Error('Closure unconfirmed');return res.json({success:true,local_sandbox:true,actual_payments_enabled:false,result:data});}catch{return err(res);}
  });
 }
}
module.exports={mountLocalBulkRoutes,available,gate,providerAdapter};
