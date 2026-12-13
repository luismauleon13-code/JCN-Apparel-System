'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {mountStudioBulkRoutes,mountStudioBulkFixtureRoutes}=require('../backend/services/jcn-studio-v2-bulk-routes');
const C='11111111-1111-4111-8111-111111111111',O='22222222-2222-4222-8222-222222222222',OTHER='33333333-3333-4333-8333-333333333333';
const env={NODE_ENV:'development',JCN_BULK_LEDGER_READ_ENABLED:'true',JCN_PAYPAL_ENVIRONMENT:'sandbox',JCN_PAYPAL_CAPSTONE_TEST_MODE:'false'};
const plan={order_id:O,customer_id:C,reservation_active:true,custom_quantity:20,environment:'sandbox',subtotal_minor:700000,shipping_minor:20000,total_minor:720000,initial_due_minor:370000,balance_due_minor:350000,amount_paid_minor:0,outstanding_minor:720000,payment_status:'Unpaid',attempts:{deposit:{request_id:'secret-internal'}}};
function harness(options={}){
 const routes={},calls=[];
 const app={get:(p,...h)=>routes['GET '+p]=h,post:(p,...h)=>routes['POST '+p]=h};
 const auth=(req,res,next)=>{if(req.headers.authorization!=='Bearer valid')return res.status(401).json({success:false});req.customer={id:options.actor||C,role:options.role||'customer',status:options.status||'active'};return next();};
 const rpc=async(name,params)=>{calls.push({name,params});return options.rpcError?{error:{message:'private database error'}}:{data:options.plan===undefined?structuredClone(plan):options.plan};};
 const e={...env,...options.env};
 mountStudioBulkRoutes({app,authenticate:auth,env:e,supabase:{rpc}});
 async function request(action='read',over={}){
  const method=action==='read'?'GET':'POST';const p='/api/customer/studio-v2/bulk-orders/:orderId/payment'+(action==='read'?'':'/'+action);
  const req={headers:{host:'127.0.0.1:5000',authorization:'Bearer valid',...over.headers},socket:{remoteAddress:'127.0.0.1',...over.socket},params:{orderId:O,...over.params},body:over.body||{}};
  const out={status:200,headers:{}};const res={set:(k,v)=>out.headers[k]=v,status:n=>{out.status=n;return res;},json:v=>{out.body=v;return res;}};
  let i=0;const next=()=>routes[method+' '+p][i++]?.(req,res,next);await next();return out;
 }
 return {request,calls};
}
test('authenticated read uses actual RPC contract and hides internal attempt data',async()=>{const h=harness(),r=await h.request();assert.equal(r.status,200);assert.deepEqual(h.calls,[{name:'jcn_studio_v2_bulk_read_v1',params:{p_customer_id:C,p_order_id:O}}]);assert.equal(r.body.bulk_payment.outstanding_minor,720000);assert.equal(r.body.bulk_payment.attempts,undefined);assert.equal(r.body.bulk_payment.customer_id,undefined);assert.equal(r.body.bulk_payment.payment_enabled,false);assert.equal(r.headers['Cache-Control'],'no-store');});
test('no flag, production, Vercel, live or capstone mode blocks all RPCs',async()=>{for(const env of [{JCN_BULK_LEDGER_READ_ENABLED:undefined},{NODE_ENV:'production'},{VERCEL:'1'},{JCN_PAYPAL_ENVIRONMENT:'live'},{JCN_PAYPAL_CAPSTONE_TEST_MODE:'true'}]){const h=harness({env});assert.equal((await h.request()).status,404);assert.equal(h.calls.length,0);}});
test('nonlocal socket, untrusted host, proxy headers and foreign origin blocked',async()=>{for(const over of [{socket:{remoteAddress:'192.168.1.1'}},{headers:{host:'example.test:5000'}},{headers:{'x-forwarded-for':'127.0.0.1'}},{headers:{origin:'https://evil.test'}}]){const h=harness();assert.equal((await h.request('read',over)).status,404);assert.equal(h.calls.length,0);}});
test('invalid token fails before RPC',async()=>{const h=harness();assert.equal((await h.request('read',{headers:{authorization:'Bearer invalid'}})).status,401);assert.equal(h.calls.length,0);});
test('staff or inactive customer rejected',async()=>{for(const opts of [{role:'cashier'},{status:'restricted'}]){const h=harness(opts);assert.equal((await h.request()).status,403);assert.equal(h.calls.length,0);}});
test('invalid UUID rejected',async()=>{const h=harness();assert.equal((await h.request('read',{params:{orderId:'bad'}})).status,400);assert.equal(h.calls.length,0);});
test('foreign ledger refused even if RPC misbehaves',async()=>{const h=harness({actor:OTHER});assert.equal((await h.request()).status,404);assert.equal(h.calls[0].params.p_customer_id,OTHER);});
test('null ledger not found',async()=>{assert.equal((await harness({plan:null}).request()).status,404);});
test('RPC failure sanitized',async()=>{const r=await harness({rpcError:true}).request();assert.equal(r.status,503);assert.doesNotMatch(JSON.stringify(r.body),/private database/);});
test('inconsistent ledger fails closed',async()=>{const r=await harness({plan:{...plan,payment_status:'Paid'}}).request();assert.equal(r.status,503);});
test('verified partial ledger shows correct balance',async()=>{const r=await harness({plan:{...plan,payment_status:'Partially Paid',amount_paid_minor:370000,outstanding_minor:350000}}).request();assert.equal(r.body.bulk_payment.outstanding_minor,350000);assert.equal(r.body.bulk_payment.next_stage,'balance');});
test('both actual mutation routes unconditionally disabled even with flags',async()=>{const h=harness({env:{JCN_BULK_PAYMENT_SANDBOX_ENABLED:'true'}});for(const action of ['start','capture'])assert.equal((await h.request(action,{body:{stage:'deposit'}})).status,503);assert.equal(h.calls.length,0);});
test('fixture mount cannot be used outside explicit test environment',()=>{assert.throws(()=>mountStudioBulkFixtureRoutes({env,fixtureOnly:true}),/disabled/);});
function mockHarness(){
 const p=structuredClone(plan);p.attempts={};const routes={},calls=[],created=new Set(),orders={};
 const app={get:(path,...h)=>routes['GET '+path]=h,post:(path,...h)=>routes['POST '+path]=h};
 const authenticate=(req,res,next)=>{if(req.headers.authorization!=='Bearer valid')return res.status(401).json({success:false});req.customer={id:C,role:'customer',status:'active'};return next();};
 const readOwnedPlan=async({customerId,orderId})=>customerId===C&&orderId===O?structuredClone(p):null;
 const rpc=async(name,x)=>{
  calls.push(name+':'+(x.p_action||x.p_stage));const stage=x.p_stage,due=stage==='deposit'?370000:350000;let a=p.attempts[stage],claimed=false;
  if(name==='jcn_studio_v2_bulk_claim_create_v1'){if(!a||a.request_id!==x.p_request_id||a.create_claimed_at||created.has(stage))return {data:false};created.add(stage);a.create_claimed_at='2026-12-12T09:59:00Z';return {data:true};}
  if(x.p_action!=='prepare'&&(!a||!a.create_claimed_at))return {error:{}};
  if(x.p_action==='prepare'){if(!a)a=p.attempts[stage]={request_id:x.p_request_id,paypal_order_id:null};}
  else if(x.p_action==='bind')a.paypal_order_id=x.p_paypal_id;
  else if(x.p_action==='claim'){if(!a.claimed_at){a.claimed_at='fixture';claimed=true;}}
  else if(x.p_action==='settle'&&!a.settled){a.settled=true;p.amount_paid_minor+=due;p.outstanding_minor=p.total_minor-p.amount_paid_minor;p.payment_status=p.outstanding_minor?'Partially Paid':'Paid';}
  return {data:{order_id:O,stage,request_id:a.request_id,paypal_order_id:a.paypal_order_id,expected_minor:due,capture_claimed:claimed,amount_paid_minor:p.amount_paid_minor,outstanding_minor:p.outstanding_minor,payment_status:p.payment_status}};
 };
 const provider=async(path,op)=>{
  calls.push(op.method+':'+path);
  if(path==='/v2/checkout/orders'){
   const u=op.body.purchase_units[0],id=u.reference_id.split(':').at(-1).toUpperCase()+'-ORDER';
   orders[id]={id,intent:'CAPTURE',status:'CREATED',purchase_units:[{...u,payee:{merchant_id:'FIXTURE-MERCHANT'}}],links:[{rel:'approve',href:'https://www.sandbox.paypal.com/checkoutnow?token='+id}]};return {id};
  }
  const d=orders[path.split('/')[4]];
  if(path.endsWith('/capture')){d.status='COMPLETED';d.purchase_units[0].payments={captures:[{id:d.id+'-CAP',status:'COMPLETED',final_capture:true,amount:d.purchase_units[0].amount}]};}
  return structuredClone(d);
 };
 mountStudioBulkFixtureRoutes({app,authenticate,env:{...env,NODE_ENV:'test',JCN_BULK_PAYMENT_SANDBOX_ENABLED:'true'},readOwnedPlan,rpc,provider,merchantId:'FIXTURE-MERCHANT',fixtureOnly:true});
 async function request(action,body={},authorization='Bearer valid'){
  const req={headers:{host:'127.0.0.1:5000',authorization},socket:{remoteAddress:'127.0.0.1'},params:{orderId:O},body};const out={status:200};const res={set(){},status(n){out.status=n;return res;},json(v){out.body=v;return res;}};
  let i=0;const hs=routes[(action==='read'?'GET ':'POST ')+'/api/customer/studio-v2/bulk-orders/:orderId/payment'+(action==='read'?'':'/'+action)];const next=()=>hs[i++]?.(req,res,next);await next();return out;
 }
 return {p,calls,orders,request};
}
test('fixture route rejects injected identity or amount before any RPC/provider',async()=>{const h=mockHarness();for(const body of [{stage:'deposit',customerId:C},{stage:'deposit',amount:1},{stage:'balance',orderId:O}])assert.equal((await h.request('start',body)).status,400);assert.equal(h.calls.length,0);});
test('fixture route rejects invalid bearer before any mutation',async()=>{const h=mockHarness();assert.equal((await h.request('start',{stage:'deposit'},'invalid')).status,401);assert.equal(h.calls.length,0);});
test('fixture HTTP handlers complete both stages with claim before each create',async()=>{const h=mockHarness();for(const stage of ['deposit','balance']){const start=await h.request('start',{stage});assert.equal(start.status,200);assert.equal(start.body.simulation.actual_payments_enabled,false);const id=start.body.simulation.paypal_order_id;h.orders[id].status='APPROVED';const cap=await h.request('capture',{stage,paypal_id:id});assert.equal(cap.status,200);assert.equal(cap.body.simulation.payment_status,stage==='deposit'?'Partially Paid':'Paid');}assert.equal((await h.request('read')).body.bulk_payment.outstanding_minor,0);assert.equal(h.calls.filter(x=>x==='POST:/v2/checkout/orders').length,2);assert.ok(h.calls.indexOf('jcn_studio_v2_bulk_claim_create_v1:deposit')<h.calls.indexOf('POST:/v2/checkout/orders'));});
test('fixture route rejects balance before deposit without provider creation',async()=>{const h=mockHarness();assert.equal((await h.request('start',{stage:'balance'})).status,409);assert.equal(h.calls.length,0);});
