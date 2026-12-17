'use strict';
// Offline unit/security tests only. Never connects to a database or a payment provider.
const test = require('node:test');
const assert = require('node:assert/strict');
const {createBulkLogistics,localRequest} = require('../backend/services/jcn-bulk-logistics.cjs');
const {createTrustedExecution} = require('../backend/services/jcn-bulk-trusted-execution.cjs');
const {reportMoney,summarizeReport} = require('../backend/services/jcn-report-money');
const id = '11111111-1111-4111-8111-111111111111';
const actor = {id:'22222222-2222-4222-8222-222222222222',role:'inventory_staff',status:'active'};
const customer = {...actor,role:'customer'};
const main = 'https://wxnhqntrydzzwzwrqghk.supabase.co';
const env = {NODE_ENV:'development',SUPABASE_URL:main,JCN_STUDIO_V2_MAIN_SUPABASE_URL:main,
  JCN_STUDIO_V2_REVIEW_ENV:'normal-local',JCN_STUDIO_V2_NORMAL_LOCAL_ENABLED:'true',
  JCN_BULK_LIVE_ENABLED:'true',JCN_BULK_ONE_PESO_OWNER_APPROVED:'true',JCN_BULK_COMMERCIAL_PROMOTION_ENABLED:'true',
  JCN_BULK_COMMERCIAL_FULL_PAYMENT_ENABLED:'true',JCN_BULK_LOGISTICS_ENABLED:'true',JCN_BULK_PAYPAL_MERCHANT_ID:'MERCHANT'};

function logistics({change={},unknown=false,blocked=false}={}) {
  let claim=false,bound=false,remote=null;
  const calls=[],dbCalls=[],order={id,order_number:'UNIT',status:'To Ship'};
  const service=createBulkLogistics({env:{...env},
    async invoke(name,a){
      dbCalls.push(a.p_action); assert.equal(name,'bulk_logistics');
      if(blocked)throw Error('permission denied');
      if(a.p_action==='claim'){const first=!claim;claim=true;return {order_id:id,tracking_number:a.p_tracking_number,aftership_tracking_id:bound?'REMOTE':null,create_allowed:first};}
      if(a.p_action==='bind'){bound=true;Object.assign(order,{tracking_number:a.p_tracking_number,aftership_tracking_id:a.p_snapshot.id});}
      return {order_id:id,tracking_number:a.p_tracking_number,order};
    },
    async find(){return remote;},
    async request(method,path,body){calls.push({method,path,body});if(method==='POST'){
      remote={id:'REMOTE',tracking_number:body.tracking_number,order_id:id,slug:'jtexpress-ph',tag:'Pending',...change};
      if(unknown)throw Error('timeout after provider accepted');
    }return remote;},
    normalize(raw){return {tracking_number:raw.tracking_number,status:raw.tag,aftership_tracking_id:raw.id};}
  });
  return {service,calls,dbCalls,order};
}
test('logistics claims before registration and repeated requests never create a duplicate',async()=>{
  const f=logistics();await f.service.register(f.order,actor,'JNT12345');await f.service.register(f.order,actor,'JNT12345');
  assert.equal(f.calls.filter(c=>c.method==='POST').length,1);assert.equal(f.dbCalls[0],'claim');
});
test('unknown AfterShip outcome recovers by GET lookup without another POST',async()=>{
  const f=logistics({unknown:true});await f.service.register(f.order,actor,'JNT12345');
  assert.equal(f.calls.filter(c=>c.method==='POST').length,1);assert.equal(f.dbCalls.at(-1),'bind');
});
for(const change of [{order_id:'foreign'},{slug:'foreign'},{tracking_number:'OTHER'},{id:null},{tag:'fake'}]) {
  test('provider identity mismatch is never bound: '+JSON.stringify(change),async()=>{
    const f=logistics({change});await assert.rejects(f.service.register(f.order,actor,'JNT12345'));
    assert.ok(!f.dbCalls.includes('bind'));
  });
}
test('authorization failure, customer registration and inactive actor cause no provider requests',async()=>{
  const f=logistics({blocked:true});await assert.rejects(f.service.register(f.order,actor,'JNT12345'));
  await assert.rejects(f.service.register(f.order,customer,'JNT12345'));
  await assert.rejects(f.service.register(f.order,{...actor,status:'inactive'},'JNT12345'));
  assert.equal(f.calls.length,0);
});
test('customer refresh verifies stored ownership before provider access and uses dedicated sync',async()=>{
  const f=logistics();await f.service.register(f.order,actor,'JNT12345');await f.service.refresh(f.order,customer);
  assert.deepEqual(f.dbCalls.slice(-2),['read','sync']);assert.equal(f.calls.at(-1).method,'GET');
});
test('strict local request accepts Go Live host and rejects forwarding, foreign host and remote sockets',()=>{
  const req={headers:{host:'localhost:5500',origin:'http://localhost:5500',via:'1.1 local'},socket:{remoteAddress:'127.0.0.1',localAddress:'127.0.0.1'}};
  assert.equal(localRequest(req),true);
  for(const h of [{'x-forwarded-for':'127.0.0.1'},{host:'localhost:5000'},{origin:'https://foreign.example'}])assert.equal(localRequest({...req,headers:{...req.headers,...h}}),false);
  assert.equal(localRequest({...req,socket:{...req.socket,remoteAddress:'10.0.0.2'}}),false);
});

function payment(full=false,{badMerchant=false,badAmount=false,timeout=false,runtimeEnv=env,expectedOrigin='http://localhost:5500'}={}) {
  const attempts={},orders={},calls=[],settlements=[];let paid=0;
  const policy=full?'bulk-one-peso-full-v1':'bulk-one-peso-per-stage-v1',total=full?100:200;
  const db={supabaseUrl:main,async rpc(name,a){
    const stage=a.p_stage || (name.includes('deposit')?'deposit':'balance');
    if(stage==='balance'&&(full||paid<100))return {error:true};
    if(a.p_action==='prepare')attempts[stage] ||= {request_id:a.p_request_id,paypal_order_id:null,create_claimed:false,capture_claimed:false};
    const t=attempts[stage];if(!t)return {error:true};
    if(name.includes('owned_attempt'))return {data:{...t,order_id:id,customer_id:customer.id,stage,environment:'live',pricing_policy:policy,
      expected_minor:100,reservation_active:true,refunded:false,cancelled:false,deposit_verified:paid>=100}};
    let createClaim=false,captureClaim=false;
    if(a.p_action==='claim-create'&&!t.create_claimed){t.create_claimed=true;createClaim=true;}
    if(a.p_action==='bind')t.paypal_order_id=a.p_paypal_id;
    if(a.p_action==='claim'&&!t.capture_claimed){t.capture_claimed=true;captureClaim=true;}
    if(a.p_action==='settle'&&!t.settled){assert.equal(a.p_amount_minor,100);assert.equal(a.p_currency,'PHP');paid+=100;t.settled=true;settlements.push(a);}
    return {data:{...t,order_id:id,stage,expected_minor:100,amount_paid_minor:paid,outstanding_minor:total-paid,
      payment_status:paid===total?'Paid':paid?'Partially Paid':'Unpaid',create_claimed:createClaim,capture_claimed:captureClaim}};
  }};
  async function provider(path,options){
    calls.push({path,options});
    if(path==='/v2/checkout/orders'){
      const unit=structuredClone(options.body.purchase_units[0]),stage=unit.reference_id.split(':')[1],pid='PP-'+stage;
      assert.equal(unit.amount.value,'1.00');assert.equal(unit.amount.currency_code,'PHP');
      assert.equal(new URL(options.body.payment_source.paypal.experience_context.return_url).origin,expectedOrigin);
      assert.equal(new URL(options.body.payment_source.paypal.experience_context.cancel_url).origin,expectedOrigin);
      if(badMerchant)unit.payee.merchant_id='WRONG';
      orders[pid]={id:pid,status:'CREATED',intent:'CAPTURE',purchase_units:[unit],links:[{rel:'approve',href:'https://www.paypal.com/checkoutnow?token='+pid}]};return {id:pid};
    }
    const pid=path.split('/')[4],o=orders[pid];
    if(path.endsWith('/capture')){
      o.status='COMPLETED';o.purchase_units[0].payments={captures:[{id:'CAP-'+pid,status:'COMPLETED',final_capture:true,amount:{currency_code:'PHP',value:badAmount?'2.00':'1.00'}}]};
      if(timeout)throw Error('unknown outcome');
    }
    return structuredClone(o);
  }
  return {service:createTrustedExecution({env:{...runtimeEnv},supabase:db,paypalLiveRequest:provider}),calls,settlements,
    approve(stage){orders['PP-'+stage].status='APPROVED';}};
}
for(const full of [false,true])test('mounted payment execution verifies '+(full?'one full capture':'two stage captures')+' at PHP 1.00 each',async()=>{
  const f=payment(full);
  for(const stage of full?['deposit']:['deposit','balance']){
    await f.service.start(stage,customer,{orderId:id});await f.service.start(stage,customer,{orderId:id});f.approve(stage);
    await f.service.capture(stage,customer,{orderId:id,paypalId:'PP-'+stage});
  }
  const result=await f.service.capture('deposit',customer,{orderId:id,paypalId:'PP-deposit'});
  assert.equal(result.payment_status,'Paid');assert.equal(result.amount_paid_minor,full?100:200);
  assert.equal(f.settlements.length,full?1:2);assert.equal(f.calls.filter(c=>c.options.method==='POST').length,full?2:4);
  if(full)await assert.rejects(f.service.start('balance',customer,{orderId:id}));
});
test('server rejects client payment amounts and foreign merchant before settlement',async()=>{
  const f=payment(false,{badMerchant:true});
  await assert.rejects(f.service.start('deposit',customer,{orderId:id,amount:1}));assert.equal(f.calls.length,0);
  await assert.rejects(f.service.start('deposit',customer,{orderId:id}));assert.equal(f.settlements.length,0);
});
test('wrong provider capture amount is never settled',async()=>{
  const f=payment(false,{badAmount:true});await f.service.start('deposit',customer,{orderId:id});f.approve('deposit');
  await assert.rejects(f.service.capture('deposit',customer,{orderId:id,paypalId:'PP-deposit'}));assert.equal(f.settlements.length,0);
});
test('capture timeout is reconciled by provider GET and replay never captures again',async()=>{
  const f=payment(true,{timeout:true});await f.service.start('deposit',customer,{orderId:id});f.approve('deposit');
  await f.service.capture('deposit',customer,{orderId:id,paypalId:'PP-deposit'});
  await f.service.capture('deposit',customer,{orderId:id,paypalId:'PP-deposit'});
  assert.equal(f.calls.filter(c=>c.path.endsWith('/capture')).length,1);
});
test('admin reports preserve commercial value and separate net collection, capture and refund',()=>{
  const order={id,total_amount:5150,payment_method:'PayPal',payment_status:'Paid',status:'To Ship'};
  const money=reportMoney(order,{valid:true,order_id:id,original_amount:5150,configured_discount_amount:5148,actual_captured_amount:2,actual_refunded_amount:1,actual_net_amount:1,refund_hold:true});
  assert.equal(money.gross_minor,515000);assert.equal(money.discount_minor,514800);
  assert.equal(money.captured_minor,200);assert.equal(money.refunded_minor,100);assert.equal(money.collected_minor,100);
  assert.equal(summarizeReport([{...order,report_money:money}]).verified_paypal_minor,100);
  assert.equal(reportMoney(order,{valid:false}).collected_minor,null);
});

// B7.15: production-origin and existing trusted provider contract checks.
const productionScope = require('../backend/services/jcn-production-origin.cjs');
const liveEnv={...env,NODE_ENV:'production',VERCEL:'1',VERCEL_ENV:'production',VERCEL_TARGET_ENV:'production',
 JCN_STUDIO_V2_REVIEW_ENV:'production-review',JCN_BULK_PRODUCTION_ENABLED:'true',
 JCN_BULK_PRODUCTION_ORIGIN:'https://jcn-apparel-system.vercel.app',JCN_PAYPAL_ENVIRONMENT:'live',
 JCN_PAYPAL_CHECKOUT_MODE:'verified',JCN_PAYPAL_CAPSTONE_TEST_MODE:'false',JCN_CAPSTONE_DEMO_CHECKOUT_ENABLED:'false'};
const hosted={method:'POST',headers:{host:'jcn-apparel-system.vercel.app',origin:liveEnv.JCN_BULK_PRODUCTION_ORIGIN,'x-forwarded-proto':'https','x-forwarded-host':'jcn-apparel-system.vercel.app','x-forwarded-for':'203.0.113.4'}};
test('production only allows configured canonical HTTPS host and POST origin',()=>{
 assert.equal(productionScope.request(hosted,liveEnv),true);
 assert.equal(localRequest(hosted,liveEnv),true);
 for(const changes of [{host:'foreign.example'},{origin:'https://foreign.example'},{origin:undefined},{'x-forwarded-proto':'http'},{'x-forwarded-host':'foreign.example'}]) assert.equal(productionScope.request({...hosted,headers:{...hosted.headers,...changes}},liveEnv),false);
 assert.equal(productionScope.request({...hosted,method:'GET',headers:{...hosted.headers,origin:undefined}},liveEnv),true);
});
test('preview and misconfigured production fail closed',()=>{
 for(const changes of [{JCN_BULK_PRODUCTION_ENABLED:'false'},{VERCEL_ENV:'preview'},{VERCEL_TARGET_ENV:'preview'},{NODE_ENV:'development'},{JCN_BULK_PRODUCTION_ORIGIN:'https://foreign.example'},{SUPABASE_URL:'https://foreign.example'},{NODE_TLS_REJECT_UNAUTHORIZED:'0'},{JCN_CAPSTONE_DEMO_CHECKOUT_ENABLED:'true'},{JCN_BULK_AUTHORIZED_TEST_ORDER_ID:id}]){
  assert.equal(productionScope.production({...liveEnv,...changes}),false);
  assert.equal(productionScope.request(hosted,{...liveEnv,...changes}),false);
 }
});
test('production reads only explicit certificate config; local path stays local',()=>{
 const cert='-----BEGIN CERTIFICATE-----\nUNIT TEST ONLY\n-----END CERTIFICATE-----';
 assert.equal(productionScope.certificate({...liveEnv,JCN_BULK_DB_CA_BASE64:Buffer.from(cert).toString('base64')},()=>{throw Error('must not access local path');}),cert);
 assert.throws(()=>productionScope.certificate({...liveEnv,JCN_BULK_DB_CA_PATH:'C:/local/cert.crt'},()=>cert));
 assert.equal(productionScope.certificate({...env,JCN_BULK_DB_CA_PATH:'local.crt'},()=>cert),cert);
});
for(const full of [false,true])test('production payment callback and verified '+(full?'full':'staged')+' settlement',async()=>{
 const f=payment(full,{runtimeEnv:liveEnv,expectedOrigin:liveEnv.JCN_BULK_PRODUCTION_ORIGIN});
 for(const stage of full?['deposit']:['deposit','balance']){
  await f.service.start(stage,customer,{orderId:id}); f.approve(stage);
  await f.service.capture(stage,customer,{orderId:id,paypalId:'PP-'+stage});
 }
 assert.equal(f.settlements.length,full?1:2);
});
