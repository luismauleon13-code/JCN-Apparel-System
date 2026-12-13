'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createAtomicPayPal,identity}=require('../backend/services/jcn-paypal-atomic');
const url='https://zyjjnskkwiittzrjlode.supabase.co';
const user='d5000000-0000-4000-8000-000000000021', orderId='d5000000-0000-4000-8000-000000000022';
const env={NODE_ENV:'development',JCN_STAGING_LOCAL_ONLY:'true',JCN_STUDIO_V2_REVIEW_ENV:'staging',JCN_PAYPAL_ENVIRONMENT:'sandbox',JCN_PAYPAL_CHECKOUT_MODE:'atomic',SUPABASE_URL:url};
function fixture(){
 const order={id:orderId,user_id:user,payment_method:'PayPal',payment_status:'Pending',status:'Pending Payment',stock_reserved_at:'now',subtotal:200,delivery_fee:85,total_amount:285};
 const calls=[];let claimed=false;
 const details={id:'PP1',intent:'CAPTURE',status:'APPROVED',purchase_units:[{reference_id:orderId,amount:{currency_code:'PHP',value:'285.00'}}]};
 const supabase={supabaseUrl:url,async rpc(n,p){calls.push([n,p]);if(n==='jcn_order_checkout')return {data:{...order}};if(n==='jcn_paypal_attempt'){
 if(p.p_action==='prepare')order.paypal_environment='sandbox';if(p.p_action==='bind')order.paypal_order_id=p.p_paypal_id;if(p.p_action==='claim'){const result=!claimed;claimed=true;return {data:{capture_claimed:result}};}return {data:{...order}};}
 if(n==='jcn_paypal_settle_capture'){order.payment_status='Paid';order.status='Processing';order.paypal_capture_id=p.p_capture_id;return {data:{...order}};}throw Error('unexpected RPC');}};
 const provider=async(p,o={})=>{calls.push([p,o]);if(p==='/v2/checkout/orders')return {id:'PP1'};if(p.endsWith('/capture')){details.status='COMPLETED';details.purchase_units[0].payments={captures:[{id:'CAP1',status:'COMPLETED',amount:{currency_code:'PHP',value:'285.00'}}]};}return structuredClone(details);};
 const options={supabase,env,provider,getOrder:async()=>({...order}),returnBase:'http://127.0.0.1:5000'};
 return {order,calls,details,options,api:createAtomicPayPal(options)};
}
test('staging only: rejects main, hosted and live configuration',()=>{const {options}=fixture();for(const change of [{NODE_ENV:'production'},{VERCEL:'1'},{JCN_PAYPAL_ENVIRONMENT:'live'},{SUPABASE_URL:'https://wxnhqntrydzzwzwrqghk.supabase.co'},{JCN_PAYPAL_CHECKOUT_MODE:'verified'}])assert.throws(()=>createAtomicPayPal({...options,env:{...env,...change}}),/restricted/);assert.throws(()=>createAtomicPayPal({...options,returnBase:'https://jcn-apparel-system.vercel.app'}),/return origin/);});
test('stable checkout identity, changed input produces different fingerprint',async()=>{const {api,calls}=fixture();const input={request_id:orderId,items:[{product_id:orderId,size:'M',color:'Black',quantity:2}],total_amount:285,customer_phone:'09000000000',shipping_address:'Fixture'};assert.equal(identity(user,input).p_fingerprint,identity(user,{...input}).p_fingerprint);assert.notEqual(identity(user,input).p_fingerprint,identity(user,{...input,total_amount:286}).p_fingerprint);await api.checkout(user,input);assert.equal(calls[0][0],'jcn_order_checkout');assert.equal(calls[0][1].p_payload,null);});
test('prepare and bind precede capture, duplicate settles without new capture',async()=>{const {api,calls}=fixture();await api.create(orderId,user,true);assert.equal(calls[0][1].p_action,'prepare');assert.equal(calls[1][0],'/v2/checkout/orders');assert.equal(calls[2][1].p_action,'bind');assert.equal((await api.capture(orderId,'PP1',user)).success,true);assert.equal((await api.capture(orderId,'PP1')).success,true);assert.equal(calls.filter(c=>c[0].endsWith('/capture')).length,1);assert.equal(calls.filter(c=>c[0]==='jcn_paypal_settle_capture').length,2);});
test('rejects wrong amount before capture',async()=>{const {api,calls,details}=fixture();await api.create(orderId,user);details.purchase_units[0].amount.value='1.00';await assert.rejects(api.capture(orderId,'PP1',user),/mismatch/);assert.equal(calls.filter(c=>c[0].endsWith('/capture')).length,0);});
test('rejects historical unreserved orders and wrong owner without provider calls',async()=>{const {api,calls,order}=fixture();await assert.rejects(api.create(orderId,orderId),/ownership/);delete order.stock_reserved_at;await assert.rejects(api.create(orderId,user),/reservation/);assert.equal(calls.length,0);});
test('uncertain capture claim does not perform another capture',async()=>{const {api,calls,options}=fixture();await api.create(orderId,user);const orig=options.supabase.rpc;options.supabase.rpc=async(n,p)=>p.p_action==='claim'?{data:{capture_claimed:false}}:orig(n,p);await assert.rejects(api.capture(orderId,'PP1',user),/not verified/);assert.equal(calls.filter(c=>c[0].endsWith('/capture')).length,0);});

test('atomic legacy path blocks custom orders and refunded orders before RPC/provider',async()=>{
 for(const change of [{inventory_items:[{source:'studio-v2',quantity:10}]},{inventory_items:JSON.stringify([{is_customized:true,quantity:2}])},{paypal_refund_id:'REFUND-1'}]){
  const {api,order,calls}=fixture();Object.assign(order,change);
  await assert.rejects(api.create(orderId,user),/dedicated verified|Refunded/);
  await assert.rejects(api.capture(orderId,'PP1',user),/dedicated verified|Refunded/);assert.equal(calls.length,0);
 }
});
