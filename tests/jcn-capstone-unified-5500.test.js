'use strict';
// Isolated actual route and service tests. No credentials, live HTTP, or database writes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {webcrypto} = require('node:crypto');
const guard = require('../backend/services/jcn-legacy-paypal-pause');
const {createCapstonePayment} = require('../backend/services/jcn-paypal-capstone');
const {isCustomized} = require('../backend/services/unified-order-policy');
const customerId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const requestId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const item = {product_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', size:'M',color:'Black',quantity:1,price:299};
const customer = {id:customerId,full_name:'Fixture',email:'fixture@example.invalid',phone:'09123456789',address:'Fixture Address'};
const origin='http://localhost:5500';
const env={NODE_ENV:'development',PORT:'5500',JCN_STUDIO_V2_REVIEW_ENV:'normal-local',JCN_PAYPAL_CAPSTONE_ORIGIN:origin,JCN_PAYPAL_CAPSTONE_TEST_MODE:'true',JCN_PAYPAL_ENVIRONMENT:'live',JCN_PAYPAL_CHECKOUT_MODE:'verified',JCN_REGULAR_PAYPAL_ENABLED:'false',JCN_REGULAR_PAYPAL_OWNER_APPROVED:'false',JCN_PAYPAL_CAPSTONE_CUSTOMER_IDS:customerId,JCN_PAYPAL_CAPSTONE_MERCHANT_ID:'FIXTURE-MERCHANT',PAYPAL_CLIENT_ID:'fixture',PAYPAL_CLIENT_SECRET:'fixture'};
const verified={items:[item],subtotal:299,delivery_fee:85,total_amount:384,shipping:{address:customer.address}};
const input={items:[item],total_amount:384,request_id:requestId,customer_phone:customer.phone,shipping_address:customer.address};
function req(method='POST',pathname='/api/paypal/capstone/checkout',headers={}){return {method,path:pathname,headers:{host:'localhost:5500',origin,...headers},socket:{remoteAddress:'127.0.0.1'},body:{customer_token:'fixture',payload:JSON.stringify(input)},customer,paypalCustomerId:customerId};}
function response(){return {code:200,set(){},status(n){this.code=n;return this},send(v){this.body=v;return this},json(v){this.body=v;return this},redirect(n,v){this.code=n;this.url=v;return this}}}
function checkMount(r){let called=false;const res=response();guard.legacyPayPalPause(r,res,()=>{called=true});return {called,res};}
test('unified capstone configuration refuses unsafe or ambiguous modes',()=>{
 assert.equal(guard.capstonePayPalOrigin(env),origin);
 for(const override of [{PORT:'5000'},{VERCEL:'1'},{VERCEL_ENV:'production'},{VERCEL_TARGET_ENV:'preview'},{NODE_ENV:'production'},{JCN_STUDIO_V2_REVIEW_ENV:'main-local'},{JCN_STAGING_LOCAL_ONLY:'true'},{JCN_REGULAR_PAYPAL_ENABLED:'true'},{JCN_REGULAR_PAYPAL_OWNER_APPROVED:'true'},{JCN_PAYPAL_CAPSTONE_TEST_MODE:'false'},{JCN_PAYPAL_ENVIRONMENT:'sandbox'},{JCN_PAYPAL_CAPSTONE_ORIGIN:'https://evil.invalid'},{JCN_PAYPAL_CAPSTONE_CUSTOMER_IDS:''},{PAYPAL_CLIENT_SECRET:''}])assert.throws(()=>guard.capstonePayPalOrigin({...env,...override}));
 assert.equal(guard.capstonePayPalCustomerAllowed(customerId,env),true);
 assert.equal(guard.capstonePayPalCustomerAllowed(requestId,env),false);
});
test('exact local request checks host, origin, proxies and socket',()=>{
 assert.equal(guard.capstonePayPalLocalRequest(req(),env),true);
 for(const headers of [{host:'evil.invalid'},{origin:'http://localhost:5000'},{'x-forwarded-host':'localhost:5500'},{'x-forwarded-for':'127.0.0.1'},{forwarded:'for=127.0.0.1'}]) assert.equal(guard.capstonePayPalLocalRequest(req('POST',undefined,headers),env),false);
 const r=req();r.socket.remoteAddress='192.0.2.1';assert.equal(guard.capstonePayPalLocalRequest(r,env),false);
});
test('only five dedicated capstone routes open; commercial checkout remains paused',()=>{
 const prior={...process.env};try{for(const k of ['VERCEL','VERCEL_ENV','VERCEL_TARGET_ENV','JCN_STAGING_LOCAL_ONLY'])delete process.env[k];Object.assign(process.env,env);
 for(const [method,route] of [['GET','capabilities'],['POST','checkout'],['POST','capture'],['GET','orders'],['GET','return']])assert.equal(checkMount(req(method,`/api/paypal/capstone/${route}`)).called,true);
 for(const [method,route] of [['POST','/api/paypal/checkout'],['POST','/api/paypal/capture-order'],['POST','/api/paypal/create-order'],['GET','/api/paypal/capstone/checkout'],['POST','/api/paypal/capstone/refund']])assert.equal(checkMount(req(method,route)).res.code,503);
 process.env.JCN_PAYPAL_CAPSTONE_TEST_MODE='false';assert.equal(checkMount(req()).res.code,503);
 }finally{for(const k of Object.keys(process.env))if(!(k in prior))delete process.env[k];Object.assign(process.env,prior);}
});
function serviceFixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jcn-capstone-5500-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const calls=[];let details;const service=createCapstonePayment({env,storeDir:dir,provider:async(route,options={})=>{calls.push({route,options});if(route==='/v2/checkout/orders'){const unit=options.body.purchase_units[0];details={id:'FIXTURE-PP',intent:'CAPTURE',status:'CREATED',purchase_units:[{...unit,payee:{merchant_id:env.JCN_PAYPAL_CAPSTONE_MERCHANT_ID}}],links:[{rel:'approve',href:'https://www.paypal.com/checkoutnow?token=FIXTURE-PP'}]};return {id:details.id};}if(route.endsWith('/capture')){details.status='COMPLETED';details.purchase_units[0].payments={captures:[{id:'FIXTURE-CAP',status:'COMPLETED',amount:{currency_code:'PHP',value:'1.00'}}]};}return structuredClone(details);}});return {service,calls,approve(){details.status='APPROVED';}};}
const args={customerId,requestId,verified,origin,customer,customerPhone:customer.phone};
test('real service constructs PHP 1 order, returns to 5500 and verifies separate receipt once',async t=>{
 const f=serviceFixture(t);const link=await f.service.create(args);assert.equal(link,'https://www.paypal.com/checkoutnow?token=FIXTURE-PP');const body=f.calls[0].options.body;assert.deepEqual(body.purchase_units[0].amount,{currency_code:'PHP',value:'1.00'});assert.equal(new URL(body.payment_source.paypal.experience_context.return_url).origin,origin);assert.equal(new URL(body.payment_source.paypal.experience_context.cancel_url).origin,origin);
 await f.service.create(args);assert.equal(f.calls.filter(c=>c.route==='/v2/checkout/orders').length,1);assert.equal(f.service.getReturnOrigin({requestId,paypalOrderId:'FIXTURE-PP'}),origin);f.approve();const receipt=await f.service.capture({customerId,requestId,paypalOrderId:'FIXTURE-PP'});assert.equal(receipt.order_total,384);assert.equal(receipt.test_amount_paid,1);assert.equal(receipt.test_mode,true);assert.equal(receipt.payment_status,'Test Payment Verified');await f.service.capture({customerId,requestId,paypalOrderId:'FIXTURE-PP'});assert.equal(f.calls.filter(c=>c.route.endsWith('/capture')).length,1);assert.equal(f.service.listVerifiedOrders(customerId)[0].is_capstone_test,true);assert.equal(f.service.listVerifiedOrders(customerId)[0].payment_status,'Paid (Test)');
});
test('actual service rejects wrong local origin and foreign account before provider',async t=>{const f=serviceFixture(t);await assert.rejects(f.service.create({...args,origin:'http://localhost:5000'}));await assert.rejects(f.service.create({...args,customerId:requestId}));assert.equal(f.calls.length,0);});
function routeFixture(t){const f=serviceFixture(t),routes=new Map(),source=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8').replace(/\r\n/g,'\n');const start=source.indexOf('// Server-controlled availability for the authenticated');const end=source.indexOf('app.post(\n    "/api/paypal/capstone/capture",',start);assert.ok(start>=0&&end>start);let reads=0;const ctx=vm.createContext({app:{get:(p,...h)=>routes.set('GET '+p,h),post:(p,...h)=>routes.set('POST '+p,h)},express:{urlencoded:()=> (_q,_s,n)=>n()},requirePayPalCustomer:(_q,_s,n)=>n(),require(name){assert.equal(name,'./backend/services/jcn-legacy-paypal-pause');return {...guard,capstonePayPalOrigin:()=>guard.capstonePayPalOrigin(env),capstonePayPalCustomerAllowed:id=>guard.capstonePayPalCustomerAllowed(id,env)}},jcnCapstoneLocalRequest:q=>guard.capstonePayPalLocalRequest(q,env),isCustomized,async calculateVerifiedOrder(){reads++;return verified},getJcnCapstonePayment:()=>f.service,console:{error(){}}});vm.runInContext(source.slice(start,end),ctx);async function call(q){const res=response();const handlers=routes.get(q.method+' '+q.path);async function next(i){return handlers[i]?.(q,res,()=>next(i+1));}await next(0);return res;}return {...f,call,reads:()=>reads};}
test('mounted checkout uses repriced gross and rejects foreign, custom and changed price before provider',async t=>{const f=routeFixture(t);const foreign=req();foreign.paypalCustomerId=requestId;assert.equal((await f.call(foreign)).code,403);const custom=req();custom.body.payload=JSON.stringify({...input,items:[{...item,is_customized:true}]});assert.equal((await f.call(custom)).code,409);const modified=req();modified.body.payload=JSON.stringify({...input,total_amount:1});assert.equal((await f.call(modified)).code,409);assert.equal(f.calls.length,0);assert.equal(f.reads(),1);const res=await f.call(req());assert.equal(res.code,303);assert.equal(new URL(res.url).origin,'https://www.paypal.com');});
// Exercise the actual browser file, not a copied checkout algorithm.
function uiFixture({enabled=true,confirm=true,prior=null,historical=false}={}){const ls=new Map([['customerToken','fixture-token'],['customerUser',JSON.stringify(customer)]]);const sessionKey=`checkoutSession_${customerId}`;const ss=new Map([[sessionKey,JSON.stringify({customer_id:customerId,source:'cart',items:[item],...(prior?{regularCheckoutAttempt:prior}:{})})]]);const storage=m=>({getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)});const forms=[],alerts=[],reads=[];const doc={addEventListener(){},getElementById(id){return id==='paymentMethod'?{value:'PayPal'}:null},body:{appendChild(){}},createElement(tag){return tag==='form'?{children:[],appendChild(x){this.children.push(x)},submit(){forms.push(this)}}:{}}};const location={protocol:'http:',hostname:'localhost',port:'5500',origin};const c=vm.createContext({document:doc,window:{location,addEventListener(){}},location,localStorage:storage(ls),sessionStorage:storage(ss),crypto:webcrypto,TextEncoder,console:{error(){},log(){}},Swal:{async fire(x){alerts.push(x);return {isConfirmed:confirm}}},async fetch(url,options){
    reads.push({url,options});
    if(url!=='/api/paypal/capstone/capabilities') return {ok:false,json:async()=>({enabled:false})};
    return {ok:true,json:async()=>({success:true,enabled,test_mode:true,amount:1})}}});vm.runInContext(fs.readFileSync(path.join(__dirname,'../customer/js/customer-checkout.js'),'utf8'),c);vm.runInContext('checkoutShippingQuote={delivery_fee:85,address:"Fixture Address"}; setCheckoutLoading=()=>{}; updateTotals=()=>{};',c);
  // The separate demonstration path is dormant. Exercise it only in this VM.
  if (historical) vm.runInContext('capstoneCheckoutEnabled = () => !!capstoneAuthorizedToken && capstoneAuthorizedToken === localStorage.getItem("customerToken");',c);
  return {forms,alerts,ls,ss,reads,sessionKey,run:code=>vm.runInContext(code,c)};
}
test('capstone capability cannot activate the retired checkout UI or authorize commercial payments',async()=>{
  const f=uiFixture();
  await f.run('refreshCapstoneAvailability()');
  assert.equal(f.run('capstoneAuthorizedToken'),'fixture-token');
  assert.equal(f.run('capstoneCheckoutEnabled()'),false);
  await f.run('createPayPalOrder()');
  assert.deepEqual(f.reads.map(r=>r.url),['/api/paypal/capstone/capabilities',origin+'/api/paypal/regular/capabilities']);
  assert.ok(f.reads.every(r=>r.options.headers.Authorization==='Bearer fixture-token'&&!r.options.body));
  assert.equal(f.forms.length,0);
  assert.equal(JSON.parse(f.ss.get(f.sessionKey)).regularCheckoutAttempt,undefined);
  assert.match(f.alerts.at(-1).text,/Regular PayPal is temporarily unavailable/);
});
test('historical capstone path uses only the separate form and preserves request identity',async()=>{const f=uiFixture({historical:true});await f.run('refreshCapstoneAvailability()');await f.run('createPayPalOrder()');assert.equal(f.forms.length,1);assert.equal(f.forms[0].action,'/api/paypal/capstone/checkout');assert.match(f.alerts[0].text,/Original order value: ₱384\.00\. Live test charge: ₱1\.00\. Demonstration receipt only; no commercial settlement, stock reservation or fulfillment\./);const first=JSON.parse(f.forms[0].children.find(x=>x.name==='payload').value);assert.equal(first.total_amount,384);assert.equal(JSON.parse(f.ss.get(f.sessionKey)).regularCheckoutAttempt.capstone,true);assert.equal([...f.ls.keys()].some(k=>k.startsWith('jcnPayPalCart_')),false);await f.run('createPayPalOrder()');assert.equal(JSON.parse(f.forms[1].children.find(x=>x.name==='payload').value).request_id,first.request_id);});
test('historical capstone path with denied capability, declined payment and existing commercial attempt do not submit',async()=>{for(const options of [{enabled:false},{confirm:false},{prior:{method:'PayPal',fingerprint:'legacy',requestId}}]){const f=uiFixture({...options,historical:true});await f.run('refreshCapstoneAvailability()');await f.run('createPayPalOrder()');assert.equal(f.forms.length,0);}});
