'use strict';
// Run the actual payment functions in a VM. No real provider, credentials, or database.
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const policy=require('../../backend/services/unified-order-policy');
const pricing=require('../../backend/services/jcn-regular-paypal-pricing');
const guard=require('../../backend/services/jcn-legacy-paypal-pause');
const source=fs.readFileSync(path.join(__dirname,'../../server.js'),'utf8').replace(/\r\n/g,'\n');
const uid='d5000000-0000-4000-8000-000000000021',oid='d5000000-0000-4000-8000-000000000022';
const env={NODE_ENV:'development',JCN_STUDIO_V2_REVIEW_ENV:'normal-local',JCN_REGULAR_PAYPAL_ENABLED:'true',JCN_REGULAR_PAYPAL_OWNER_APPROVED:'true',JCN_REGULAR_PAYPAL_RETURN_ORIGIN:'http://127.0.0.1:5000',JCN_PAYPAL_ENVIRONMENT:'live',JCN_PAYPAL_CHECKOUT_MODE:'verified',JCN_PAYPAL_CAPSTONE_TEST_MODE:'false',JCN_REGULAR_PAYPAL_MERCHANT_ID:'MERCHANT-FIXTURE',PAYPAL_CLIENT_ID:'fixture',PAYPAL_CLIENT_SECRET:'fixture'};
function extract(start,end){const a=source.indexOf(start),b=source.indexOf(end,a);assert.ok(a>=0&&b>a,`Missing extraction boundary: ${start}`);return source.slice(a,b);}
function fixture(){
 const now=new Date().toISOString();
 const state={order:{id:oid,user_id:uid,subtotal:200,delivery_fee:85,total_amount:285,payment_method:'PayPal',payment_status:'Unpaid',status:'Pending',paypal_pricing_policy:pricing.PRICING_POLICY,paypal_discount_minor:28400,paypal_payable_minor:100,inventory_items:[{product_id:oid,size:'M',color:'Black',quantity:2,price:100}],stock_reserved_at:now,checkout_request_id:oid,paypal_order_id:null,paypal_capture_id:null},calls:[],rpcs:[],reads:0,priceReads:0,settlements:0};
 state.details={id:'PP1',intent:'CAPTURE',status:'CREATED',purchase_units:[{reference_id:oid,payee:{merchant_id:env.JCN_REGULAR_PAYPAL_MERCHANT_ID},amount:{currency_code:'PHP',value:'1.00'}}],links:[{rel:'approve',href:'https://www.paypal.com/checkoutnow?token=PP1'}]};
 const registered=[];
 const context=vm.createContext({URL,URLSearchParams,process:{env:{...env}},console:{error(){},warn(){},log(){}},...policy,
 require(name){if(name==='node:crypto')return require('node:crypto');if(name==='./backend/services/jcn-regular-paypal-pricing')return pricing;throw Error('Unexpected VM import '+name);},
 assertRegularPayPalReady:()=>guard.assertRegularPayPalReady(context.process.env),regularPayPalOrigin:()=>guard.regularPayPalOrigin(context.process.env),
 PAYPAL_PAYABLE_STATUSES:['Pending','Pending Payment'],PAYPAL_UNPAID_STATUSES:['Unpaid','Pending'],
 async getPayPalSystemOrder(id){assert.equal(id,oid);state.reads++;return structuredClone(state.order);},
 ensurePayPalOrderOwner(order,id){if(order.user_id!==id)throw Error('You cannot pay for this order.');},
 async calculateVerifiedOrder({customerId,items}){assert.equal(customerId,uid);assert.ok(items.length);state.priceReads++;return {subtotal:200,delivery_fee:85,total_amount:285,items:structuredClone(state.order.inventory_items),shipping:{address:'Fixture',region:'Luzon',total_weight_grams:300}};},
 supabase:{async rpc(n,p){state.rpcs.push({n,p});const o=state.order;if(n==='jcn_regular_paypal_checkout_v1'){assert.equal(p.p_customer_id,uid);assert.equal(p.p_request_id,oid);return {data:structuredClone(o)};}
 if(n==='jcn_regular_paypal_attempt_v1'){assert.equal(p.p_order_id,oid);assert.equal(p.p_customer_id,uid);assert.equal(p.p_environment,'live');if(p.p_action==='prepare'){Object.assign(o,{paypal_started_at:o.paypal_started_at||now,paypal_environment:'live',paypal_amount_minor:100});}else if(p.p_action==='bind'){o.paypal_order_id=p.p_paypal_id;}else if(p.p_action==='claim'){const capture_claimed=!o.paypal_capture_started_at;o.paypal_capture_started_at ||=now;return {data:{...structuredClone(o),capture_claimed}};}else throw Error('Unexpected action');return {data:structuredClone(o)};}
 if(n==='jcn_regular_paypal_settle_capture_v1'){assert.equal(p.p_amount_minor,100);assert.equal(p.p_currency,'PHP');assert.equal(p.p_paypal_id,o.paypal_order_id);assert.ok(o.paypal_capture_started_at);if(!o.paypal_capture_id){state.settlements++;Object.assign(o,{payment_status:'Paid',status:'Processing',paypal_capture_id:p.p_capture_id,paypal_verified_at:now});}else assert.equal(o.paypal_capture_id,p.p_capture_id);return {data:structuredClone(o)};}throw Error('Unexpected RPC '+n);}},
 async paypalLiveRequest(p,options={}){state.calls.push({path:p,options});if(p==='/v2/checkout/orders')return {id:'PP1'};if(p.endsWith('/capture')){state.details.status='COMPLETED';state.details.purchase_units[0].payments={captures:[{id:'CAPTURE1',status:'COMPLETED',amount:{currency_code:'PHP',value:'1.00'}}]};}return structuredClone(state.details);},
 app:{post(...args){registered.push(args);}},express:{urlencoded:()=>()=>{}},requirePayPalCustomer:()=>{}});
 vm.runInContext(extract('function jcnPayPalPage(page)', 'function requirePayPalCustomer('),context);
 vm.runInContext(extract('function verifyPayPalDetails(', '// Browser submits a normal same-origin form.'),context);
 vm.runInContext(extract('function safePayPalApproval(', 'app.post("/api/paypal/create-order"'),context);
 vm.runInContext(extract('async function capturePayPalOrder(', '/* =========================================================\n   REGULAR PAYPAL CAPTURE API'),context);
 vm.runInContext(extract('app.post(\n  "/api/paypal/checkout",','function safePayPalApproval('),context);
 function linked(){Object.assign(state.order,{paypal_order_id:'PP1',paypal_environment:'live',paypal_amount_minor:100,paypal_started_at:now});state.details.status='APPROVED';}
 function response(){return {code:200,set(){},status(n){this.code=n;return this;},send(v){this.body=v;return this;},redirect(n,u){this.code=n;this.url=u;return this;},json(v){this.body=v;return this;}};}
 return {state,context,linked,registered,response,now};
}
module.exports={fixture,extract,uid,oid,env,source};
