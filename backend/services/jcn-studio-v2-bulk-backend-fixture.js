'use strict';
// Step 11G. Mock-only orchestration contract; DO NOT mount in Express.
// authenticate must be a trusted test adapter, never a request-body identity.
const {createBulkPaymentService,planSummary}=require('./jcn-studio-v2-bulk-payment');
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail=m=>{throw Error(m);};
function createBulkBackendFixture({authenticate,env,fixtureOnly,localRequest,readOwnedPlan,rpc,provider,merchantId}){
 if(fixtureOnly!==true||localRequest!==true||env?.NODE_ENV!=='test'||env?.VERCEL||env?.VERCEL_ENV||env?.JCN_BULK_PAYMENT_SANDBOX_ENABLED!=='true'||env?.JCN_PAYPAL_ENVIRONMENT!=='sandbox'||env?.JCN_PAYPAL_CAPSTONE_TEST_MODE!=='false')fail('Bulk backend fixture disabled');
 if(![authenticate,readOwnedPlan,rpc,provider].every(x=>typeof x==='function'))fail('Fixture adapters required');
 return Object.freeze({async handle({credential,action,orderId,stage,paypalId}){
   if(!uuid.test(String(orderId||''))||!['read','start','capture'].includes(action))fail('Invalid operation');
   const actor=await authenticate(credential);
   if(actor?.role!=='customer'||actor.active!==true||!uuid.test(String(actor.id||'')))fail('Authenticated fixture customer required');
   const customerId=actor.id;
   if(action==='read'){
     const p=await readOwnedPlan({customerId,orderId});
     if(!p||p.order_id!==orderId||p.customer_id!==customerId||p.reservation_active!==true||p.cancelled===true||p.refunded===true)fail('Owned active bulk order required');
     return {order_id:orderId,...planSummary(p),actual_payments_enabled:false};
   }
   if(!['deposit','balance'].includes(stage))fail('Invalid stage');
   const service=createBulkPaymentService({env,fixtureOnly,localRequest,readOwnedPlan,rpc,merchantId,provider:async(path,op)=>{
     if(path==='/v2/checkout/orders'&&op.method==='POST'){
       if(action!=='start'||op.body?.purchase_units?.length!==1||op.body.purchase_units[0].reference_id!==`${orderId}:${stage}`)fail('Invalid creation context');
       // The payment service itself enforces the atomic create claim.
     }
     return provider(path,op);
   }});
   const args={customerId,orderId,stage,paypalId};
   const r=await service[action](args);
   return {...r,actual_payments_enabled:false};
 }});
}
module.exports={createBulkBackendFixture};
