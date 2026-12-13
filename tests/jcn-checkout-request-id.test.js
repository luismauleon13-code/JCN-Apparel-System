'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {webcrypto} = require('node:crypto');
const path = require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../customer/js/customer-checkout.js'),'utf8');
const customer='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const product='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const sessionKey=`checkoutSession_${customer}`;
const item={product_id:product,size:'M',color:'Black',quantity:1,price:249};
const user={id:customer,full_name:'Test Customer',email:'test@example.invalid',phone:'09123456789',address:'Test Address'};
const store=()=>{const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)};};
function setup({items=[item],localStorage=store(),sessionStorage=store(),failFirst=false,enableRegular=false,confirm=true}={}){
 if(!localStorage.getItem('customerUser'))localStorage.setItem('customerUser',JSON.stringify(user));
 localStorage.setItem('customerToken','dummy-token');
 if(!sessionStorage.getItem(sessionKey))sessionStorage.setItem(sessionKey,JSON.stringify({customer_id:customer,source:'cart',items,created_at:'fixture'}));
 const calls=[],alerts=[],forms=[];
 const document={addEventListener(){},getElementById(id){return id === "paymentMethod" ? {value:"PayPal"} : null;},body:{appendChild(){}},createElement(tag){return tag==='form'?{children:[],appendChild(x){this.children.push(x);},submit(){forms.push(this);}}:{}}};
 const c=vm.createContext({document,window:{addEventListener(){}},location:{protocol:'http:',hostname:'127.0.0.1',port:'5000'},localStorage,sessionStorage,crypto:webcrypto,TextEncoder,console:{error(){},log(){}},Swal:{fire:async x=>{alerts.push(x);return {isConfirmed:confirm}; }},fetch:async(url,options)=>{calls.push({url,body:JSON.parse(options.body)});if(failFirst&&calls.length===1)throw new Error('network');return {ok:true,json:async()=>({success:true,order:{id:'order',order_number:'JCN-TEST'}})};}});
 // In-memory opt-in only; never edit the production flag or environment.
 const fixtureSource=enableRegular?source.replace('const JCN_REGULAR_PAYPAL_PAUSED = true;','const JCN_REGULAR_PAYPAL_PAUSED = false;'):source;
 if(enableRegular)assert.notEqual(fixtureSource,source,'Expected paused production source');
 vm.runInContext(fixtureSource,c);vm.runInContext('checkoutShippingQuote={delivery_fee:85,address:"Test Address"}; setCheckoutLoading=()=>{};',c);
 return {c,calls,alerts,forms,localStorage,sessionStorage,run:code=>vm.runInContext(code,c),session:()=>JSON.parse(sessionStorage.getItem(sessionKey))};
}
test('actual COD POST persists request ID on network error and reuses after reload',async()=>{
 const a=setup({failFirst:true});assert.equal(await a.run('createSystemOrder("COD")'),null);
 const first=a.calls[0].body;assert.match(first.request_id,/^[a-f0-9-]{36}$/);
 const b=setup(a);await b.run('createSystemOrder("COD")');assert.equal(b.calls[0].body.request_id,first.request_id);assert.equal(b.calls[0].body.order_number,first.order_number);
});
test('changed quantity in same uncertain COD session blocks new submission',async()=>{
 const a=setup({failFirst:true});await a.run('createSystemOrder("COD")');const s=a.session();s.items[0].quantity=2;a.sessionStorage.setItem(sessionKey,JSON.stringify(s));await a.run('createSystemOrder("COD")');assert.equal(a.calls.length,1);assert.match(a.alerts.at(-1).text,/previous checkout attempt/i);
});
test('different checkout session gets a distinct request ID',async()=>{
 const a=setup();await a.run('createSystemOrder("COD")');const first=a.calls[0].body.request_id;a.sessionStorage.removeItem(sessionKey);const b=setup(a);await b.run('createSystemOrder("COD")');assert.notEqual(b.calls[0].body.request_id,first);
});
test('approved customized COD retains its dedicated endpoint and no regular request ID',async()=>{
 const a=setup({items:[{...item,source:'studio-v2',is_customized:true,approved_design_id:'review'}]});await a.run('createSystemOrder("COD")');assert.match(a.calls[0].url,/studio-v2\/orders\/cod$/);assert.equal(a.calls[0].body.request_id,undefined);assert.equal(a.session().regularCheckoutAttempt,undefined);
});
test('bulk customized COD still fails before submitting',async()=>{
 const a=setup({items:[{...item,quantity:10,source:'studio-v2',is_customized:true,approved_design_id:'review'}]});await a.run('createSystemOrder("COD")');assert.equal(a.calls.length,0);assert.match(a.alerts.at(-1).text,/downpayment/);
});
test('PayPal form preserves request ID, existing snapshot and callback reference across retries',async()=>{
 const a=setup({enableRegular:true});await a.run('createPayPalOrder()');const getPayload=f=>JSON.parse(f.children.find(x=>x.name==='payload').value);const first=getPayload(a.forms[0]);assert.match(first.request_id,/^[a-f0-9-]{36}$/);assert.ok(a.localStorage.getItem(`jcnPayPalCart_${customer}_${first.request_id}`));assert.equal(JSON.parse(a.sessionStorage.getItem(`jcnDirectPayPal_${customer}`)).requestId,first.request_id);
 const b=setup({...a,enableRegular:true});await b.run('createPayPalOrder()');assert.equal(getPayload(b.forms[0]).request_id,first.request_id);
});
test('COD to PayPal method switch after uncertain attempt does not submit new form',async()=>{
 const a=setup({failFirst:true});await a.run('createSystemOrder("COD")');await a.run('createPayPalOrder()');assert.equal(a.forms.length,0);assert.match(a.alerts.at(-1).text,/previous checkout attempt/i);
});
test('invalid customized approval rejected before form creation',async()=>{
 const a=setup({items:[{...item,source:'studio-v2',is_customized:true,approved_design_id:'review'}]});await a.run('createPayPalOrder()');assert.equal(a.forms.length,0);assert.match(a.alerts.at(-1).text,/Select all variants/);assert.equal(a.calls.length,0);
});
test('storage write failure fails closed before POST',async()=>{
 const a=setup();a.sessionStorage.setItem=()=>{throw new Error('storage unavailable');};assert.equal(await a.run('createSystemOrder("COD")'),null);assert.equal(a.calls.length,0);
});

test('regular production pause prevents forms and storage attempts',async()=>{
 const a=setup();await a.run('createPayPalOrder()');assert.equal(a.forms.length,0);assert.equal(a.calls.length,0);assert.equal(a.session().regularCheckoutAttempt,undefined);
});
test('declining regular PayPal confirmation never submits or reserves',async()=>{
 const a=setup({enableRegular:true,confirm:false});await a.run('createPayPalOrder()');assert.equal(a.forms.length,0);assert.equal(a.calls.length,0);assert.equal(a.session().regularCheckoutAttempt,undefined);
});
