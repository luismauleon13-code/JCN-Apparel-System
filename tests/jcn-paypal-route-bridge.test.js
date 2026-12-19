'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {createBridge,approval}=require('../backend/services/jcn-paypal-route-bridge');
const url='https://zyjjnskkwiittzrjlode.supabase.co';
const env={NODE_ENV:'development',JCN_STAGING_LOCAL_ONLY:'true',JCN_STUDIO_V2_REVIEW_ENV:'staging',JCN_PAYPAL_ENVIRONMENT:'sandbox',JCN_PAYPAL_CHECKOUT_MODE:'atomic',SUPABASE_URL:url,JCN_PAYPAL_SANDBOX_CLIENT_ID:'fixture',JCN_PAYPAL_SANDBOX_CLIENT_SECRET:'fixture',PORT:'5001'};
const uid='d5000000-0000-4000-8000-000000000021',oid='d5000000-0000-4000-8000-000000000022';
function fixture(){
 let saved=null,pricing=0;
 const calls=[],requests=[],customer={id:uid,full_name:'Fixture',email:'fixture@example.invalid'};
 const input={request_id:oid,items:[{product_id:oid,size:'M',color:'Black',quantity:2}],total_amount:285,customer_phone:'09000000000',shipping_address:'Fixture'};
 const order={id:oid,user_id:uid,payment_method:'PayPal',payment_status:'Pending',status:'Pending Payment',stock_reserved_at:'now',subtotal:200,delivery_fee:85,total_amount:285};
 const supabase={supabaseUrl:url,async rpc(n,p){calls.push([n,p]);if(n==='jcn_order_checkout'){if(p.p_payload)saved=order;return {data:saved};}if(n==='jcn_paypal_attempt'){if(p.p_action==='bind')order.paypal_order_id=p.p_paypal_id;return {data:order};}throw Error('Unexpected RPC');}};
 const providerOrder={id:'PP1',intent:'CAPTURE',status:'CREATED',purchase_units:[{reference_id:oid,amount:{currency_code:'PHP',value:'285.00'}}],links:[{rel:'approve',href:'https://www.sandbox.paypal.com/checkoutnow?token=PP1'}]};
 const options={env,supabase,getOrder:async()=>({...order}),fetchImpl:async(u,o)=>{requests.push([u,o]);return {ok:true,json:async()=>u.endsWith('/token')?{access_token:'fixture'}:structuredClone(providerOrder)};}};
 const calculate=async()=>{pricing++;return {subtotal:200,delivery_fee:85,total_amount:285,items:input.items,shipping:{address:'Server address',region:'Luzon',total_weight_grams:300}};};
 return {options,calls,requests,customer,input,order,calculate,providerOrder,priceCalls:()=>pricing};
}
test('legacy unchanged outside staging and rejects stage or wrong atomic environment',()=>{const f=fixture();const main='https://wxnhqntrydzzwzwrqghk.supabase.co';assert.equal(createBridge({...f.options,env:{NODE_ENV:'production',SUPABASE_URL:main},supabase:{supabaseUrl:main}}),null);for(const change of [{JCN_PAYPAL_CHECKOUT_MODE:'verified'},{NODE_ENV:'production'},{VERCEL:'1'},{JCN_PAYPAL_ENVIRONMENT:'live'},{JCN_PAYPAL_SANDBOX_CLIENT_SECRET:''}])assert.throws(()=>createBridge({...f.options,env:{...env,...change}}));assert.equal(f.requests.length,0);});
test('form creates only reserved verified order, then sandbox provider binding',async()=>{const f=fixture(),b=createBridge(f.options);const result=await b.checkoutForm(f.customer,f.input,f.calculate);assert.equal(result.orderId,oid);assert.equal(f.priceCalls(),1);assert.equal(f.calls[0][1].p_payload,null);assert.equal(f.calls[1][1].p_payload.shipping_address,'Server address');assert.equal(f.calls[1][1].p_payload.total_amount,285);assert.deepEqual(f.calls.slice(2).map(c=>c[1].p_action),['prepare','bind']);assert.ok(f.requests.every(([u,o])=>u.startsWith('https://api-m.sandbox.paypal.com/')&&o.redirect==='error'));const body=JSON.parse(f.requests.find(([u])=>u.endsWith('/v2/checkout/orders'))[1].body);assert.equal(body.payment_source.paypal.experience_context.return_url,`http://127.0.0.1:5001/api/paypal/success?system_order_id=${oid}`);assert.equal(result.url,f.providerOrder.links[0].href);});
test('form retry looks up reservation before repricing and does not create again',async()=>{const f=fixture(),b=createBridge(f.options);await b.checkoutForm(f.customer,f.input,f.calculate);await b.checkoutForm(f.customer,f.input,()=>{throw Error('should not reprice')});assert.equal(f.calls.filter(c=>c[0]==='jcn_order_checkout'&&c[1].p_payload).length,1);assert.equal(f.requests.filter(([u,o])=>u.endsWith('/v2/checkout/orders')&&o.method==='POST').length,1);});
test('price mismatch never reserves or contacts PayPal',async()=>{const f=fixture(),b=createBridge(f.options);await assert.rejects(b.checkoutForm(f.customer,{...f.input,total_amount:1},f.calculate),/Prices/);assert.equal(f.calls.length,1);assert.equal(f.requests.length,0);});
test('sandbox approval restricts host and protocol',()=>{assert.equal(approval('https://www.sandbox.paypal.com/checkoutnow'),'https://www.sandbox.paypal.com/checkoutnow');for(const u of ['https://www.paypal.com/checkoutnow','https://www.sandbox.paypal.com.evil.invalid/','http://www.sandbox.paypal.com/','https://a@www.sandbox.paypal.com/'])assert.throws(()=>approval(u));});
// Legacy bridge unit tests above remain unchanged. The active server no longer dispatches
// regular payments to that bridge; test the new production boundary instead.
const {fixture:regular,env:regularEnv}=require('./helpers/regular-paypal-harness.cjs');
const guard=require('../backend/services/jcn-legacy-paypal-pause');
test('actual regular create and capture reject the retired atomic mode before reads',async()=>{
 const {context:c,state:s,linked}=regular();linked();c.process.env.JCN_PAYPAL_CHECKOUT_MODE='atomic';await assert.rejects(c.createPayPalOrder(oid,uid,true),/temporarily unavailable/);await assert.rejects(c.capturePayPalOrder(oid,'PP1',uid),/temporarily unavailable/);assert.equal(s.reads,0);assert.equal(s.calls.length,0);assert.equal(s.rpcs.length,0);
});
test('actual form handler reserves server-repriced gross and redirects only verified PHP 1 approval',async()=>{
 const f=regular();const handler=f.registered[0].at(-1);const res=f.response();await handler({customer:{id:uid,full_name:'Fixture',email:'fixture@example.invalid'},paypalCustomerId:uid,body:{payload:JSON.stringify({request_id:oid,items:[{product_id:oid,quantity:2}],total_amount:285,shipping_address:'Fixture',customer_phone:'09000000000'})}},res);assert.equal(res.code,303);assert.equal(res.url,'https://www.paypal.com/checkoutnow?token=PP1');assert.equal(f.state.priceReads,1);assert.equal(f.state.rpcs[0].n,'jcn_regular_paypal_checkout_v1');assert.equal(f.state.rpcs[0].p.p_payload.total_amount,285);assert.equal(f.state.calls[0].options.body.purchase_units[0].amount.value,'1.00');
});
test('actual form middleware accepts only exact configured local origin and blocks disabled mode',()=>{
 const f=regular();const middleware=f.registered[0][2];for(const [origin,allowed] of [['http://127.0.0.1:5000',false],['http://127.0.0.1:5001',false],['http://localhost:5500',true],['https://jcn-apparel-system.vercel.app',false],['https://evil.invalid',false]]){let next=false;const res=f.response();middleware({get:()=>origin,headers:{},body:{customer_token:'fixture'}},res,()=>{next=true;});assert.equal(next,allowed);if(!allowed)assert.equal(res.code,403);}
 f.context.process.env.JCN_REGULAR_PAYPAL_ENABLED='false';const res=f.response();middleware({get:()=>regularEnv.JCN_REGULAR_PAYPAL_RETURN_ORIGIN,headers:{},body:{customer_token:'fixture'}},res,()=>{throw Error('Unexpected next');});assert.equal(res.code,503);
});
test('actual redirect page helper uses exact approved origin and rejects invalid configuration',()=>{
 const f=regular();assert.equal(f.context.jcnPayPalPage('orders'),'http://localhost:5500/customer/html/customer-orders.html');f.context.process.env.JCN_REGULAR_PAYPAL_RETURN_ORIGIN='https://evil.invalid';assert.throws(()=>f.context.jcnPayPalPage('orders'),/origin/);assert.throws(()=>guard.regularPayPalOrigin({...regularEnv,JCN_STUDIO_V2_REVIEW_ENV:'main-local'}));
});
