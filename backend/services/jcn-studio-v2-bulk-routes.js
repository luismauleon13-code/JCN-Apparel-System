'use strict';
// Step 11H.1: authenticated route layer. No production payment mutations.
const {reviewPayment}=require('./jcn-studio-v2-bulk-application');
const {createBulkBackendFixture}=require('./jcn-studio-v2-bulk-backend-fixture');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REF=/^[A-Za-z0-9_-]{1,64}$/;
const BASE='/api/customer/studio-v2/bulk-orders/:orderId';
const READ_RPC='jcn_studio_v2_bulk_read_v1';
const validId=x=>typeof x==='string'&&UUID.test(x)&&x===x.toLowerCase();
function localRequest(req){
 const h=req.headers||{};
 return ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket?.remoteAddress)&&
 /^(?:localhost|127\.0\.0\.1|\[::1\]):(?:5000|5500)$/.test(h.host||'')&&
 !Object.keys(h).some(k=>/^(?:forwarded|x-forwarded(?:-|$)|x-real-ip$|x-vercel(?:-|$))/.test(k.toLowerCase()))&&
 (req.socket?.localPort==null||String(req.socket.localPort)===String(h.host).split(':').at(-1))&&
 (req.socket?.localAddress==null||['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.localAddress))&&
 (!h.origin||h.origin==='http://'+h.host);
}
function enabled(env,req,fixture){
 return !env.VERCEL&&!env.VERCEL_ENV&&!env.VERCEL_TARGET_ENV&&localRequest(req)&&
 env.NODE_ENV===(fixture?'test':'development')&&
 env.JCN_BULK_LEDGER_READ_ENABLED==='true'&&
 env.JCN_PAYPAL_ENVIRONMENT==='sandbox'&&env.JCN_PAYPAL_CAPSTONE_TEST_MODE==='false';
}
function fail(res,status,message){return res.status(status).json({success:false,message});}
function project(plan,customerId,orderId){
 if(!plan||plan.order_id!==orderId||plan.customer_id!==customerId||plan.reservation_active!==true||plan.cancelled===true||plan.refunded===true)throw Error('Ledger unavailable');
 return reviewPayment(plan,customerId,orderId);
}
function register({app,authenticate,env,readOwnedPlan,fixtureService=null,supabase=null}){
 if(!app||typeof authenticate!=='function'||typeof readOwnedPlan!=='function')throw Error('Bulk route dependencies required');
 const fixture=fixtureService!==null;
 const noCache=(req,res,next)=>{res.set('Cache-Control','no-store');res.set('Pragma','no-cache');return next();};
 const gate=(req,res,next)=>enabled(env,req,fixture)?next():fail(res,404,'Bulk payment route unavailable.');
 const owned=(req,res,next)=>{
  if(!validId(req.customer?.id)||req.customer.role!=='customer'||String(req.customer.status||'').trim().toLowerCase()!=='active')return fail(res,403,'Customer access required.');
  if(!validId(req.params?.orderId))return fail(res,400,'Invalid order reference.');
  return next();
 };
 app.get(BASE+'/payment',noCache,gate,authenticate,owned,async(req,res)=>{
  try{
   const plan=await readOwnedPlan({customerId:req.customer.id,orderId:req.params.orderId});
   if(!plan||plan.order_id!==req.params.orderId||plan.customer_id!==req.customer.id)return fail(res,404,'Bulk order unavailable.');
   const view=project(plan,req.customer.id,req.params.orderId);
   if(supabase&&typeof plan.reconciliation_required==='boolean'&&env.JCN_BULK_LOCAL_MUTATIONS_ENABLED==='true'&&await require('./jcn-studio-v2-bulk-local-http').available(env,supabase,req)){
     view.local_actions_enabled=true;view.reconciliation_required=plan.reconciliation_required;
     if(env.JCN_BULK_LOCAL_REFUNDS_ENABLED==='true')view.local_refund_status_enabled=true;
   }
   return res.json({success:true,bulk_payment:view});
  }catch{return fail(res,503,'Verified bulk payment information unavailable.');}
 });
 for(const action of ['start','capture'])app.post(BASE+'/payment/'+action,noCache,gate,authenticate,owned,async(req,res)=>{
  // Actual server mount never supplies a fixture or provider. No environment
  // flag can activate money movement through this mount.
  if(!fixtureService)return fail(res,503,'Bulk payment submission is not activated.');
  const body=req.body;
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!(['stage',...(action==='capture'?['paypal_id']:[])].includes(k)))||!['deposit','balance'].includes(body.stage)||(action==='capture'&&(typeof body.paypal_id!=='string'||!REF.test(body.paypal_id))))return fail(res,400,'Invalid payment request.');
  try{
   // The credential is produced from trusted middleware, never body data.
   const result=await fixtureService.handle({credential:{id:req.customer.id,role:'customer',active:true},action,orderId:req.params.orderId,stage:body.stage,paypalId:body.paypal_id});
   return res.json({success:true,simulation:{...result,actual_payments_enabled:false}});
  }catch{return fail(res,409,'Mock payment requires reconciliation.');}
 });
}
function mountStudioBulkRoutes({app,authenticate,supabase,env=process.env}){
 if(!supabase||typeof supabase.rpc!=='function')throw Error('Bulk ledger RPC dependency required');
 register({app,authenticate,env,supabase,readOwnedPlan:async({customerId,orderId})=>{
  const {data,error}=await supabase.rpc(READ_RPC,{p_customer_id:customerId,p_order_id:orderId});
  if(error)throw Error('Ledger RPC unavailable');
  return data;
 }});
}
function mountStudioBulkFixtureRoutes({app,authenticate,env,readOwnedPlan,rpc,provider,merchantId,fixtureOnly}){
 if(env?.NODE_ENV!=='test'||fixtureOnly!==true)throw Error('Fixture routes disabled');
 const service=createBulkBackendFixture({env,fixtureOnly,localRequest:true,readOwnedPlan,rpc,provider,merchantId,authenticate:async actor=>actor});
 register({app,authenticate,env,readOwnedPlan,fixtureService:service});
}
module.exports={mountStudioBulkRoutes,mountStudioBulkFixtureRoutes};
