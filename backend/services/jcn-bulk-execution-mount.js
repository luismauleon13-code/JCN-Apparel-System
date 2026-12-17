'use strict';
const {createTrustedExecution}=require('./jcn-bulk-trusted-execution.cjs');
const {createDedicatedDb}=require('./jcn-bulk-dedicated-db.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAIN='https://wxnhqntrydzzwzwrqghk.supabase.co';
function permitted(env){
 return require('./jcn-production-origin.cjs').environment(env) && env.NODE_TLS_REJECT_UNAUTHORIZED!=='0' && env.SUPABASE_URL===MAIN && env.JCN_STUDIO_V2_MAIN_SUPABASE_URL===MAIN && env.JCN_BULK_LIVE_ENABLED==='true' && env.JCN_BULK_ONE_PESO_OWNER_APPROVED==='true' && env.JCN_BULK_REFUND_ENABLED==='true' && env.JCN_BULK_DEPOSIT_RELEASE_ENABLED==='true' && env.JCN_BULK_COMMERCIAL_PROMOTION_ENABLED==='true' && env.JCN_BULK_COMMERCIAL_FULL_PAYMENT_ENABLED==='true' && !env.JCN_BULK_AUTHORIZED_TEST_ORDER_ID;
}
function createPaymentExecutionMount({env=process.env,paypalLiveRequest}={}){
 let execution;
 return ()=>{
  if(!permitted(env))return null;
  if(!execution){execution=createTrustedExecution({env,supabase:createDedicatedDb({env}),paypalLiveRequest});}
  const guard=(operation)=>(stage,actor,input)=>{
   if(!permitted(env)||!['deposit','balance'].includes(stage)||!UUID.test(input?.orderId||''))throw Error('Bulk deposit not authorized');
   return execution[operation](stage,actor,input);
  };
  return Object.freeze({start:guard('start'),capture:guard('capture')});
 };
}
module.exports={createPaymentExecutionMount};
