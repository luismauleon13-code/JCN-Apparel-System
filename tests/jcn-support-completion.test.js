"use strict";
// Synthetic data only. Never load .env or import server.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const {once} = require('node:events');
const {createSupportInquiryHandler, humanRequest, stockLine, context, catalogReply, orderReply} = require('../backend/services/jcn-support-inquiries');
const {createCustomerSupportService} = require('../backend/services/jcn-support-customer');
const {createSupportCronHandler} = require('../backend/services/jcn-support-cron');
const {createSettingsRouter} = require('../backend/routes/jcn-smart-support-settings');
const {createChatbotProvider} = require('../backend/services/jcn-support-chatbot-provider');
const {createClient: createSettingsClient} = require('../shared/js/jcn-smart-support-settings');
const CUSTOMER = '10000000-0000-4000-8000-000000000001';
const OTHER = '10000000-0000-4000-8000-000000000002';
const CHAT = '20000000-0000-4000-8000-000000000001';
const MESSAGE = '30000000-0000-4000-8000-000000000001';
const KEY = '40000000-0000-4000-8000-000000000001';
const SESSION = '50000000-0000-4000-8000-000000000001';
const MAIN = 'https://wxnhqntrydzzwzwrqghk.supabase.co';
const product = {id: CHAT, title: 'Everyday T-Shirt', category: 'T-Shirt', price: 250, colors: ['Black', 'White'], sizes: [{size: 'M', qty: 7}, {size: 'L', qty: 3}], quantity: 10};
const exact = {...product, inventory_mode: 'variant', variant_stock: [
  {color: 'Black', size: 'M', quantity: 2}, {color: 'White', size: 'M', quantity: 5},
  {color: 'Black', size: 'L', quantity: 0}, {color: 'White', size: 'L', quantity: 3}
]};

function dbFixture(tables = {}, rpcData = [], error = null) {
  const calls = [];
  const db = {
    supabaseUrl: MAIN, calls,
    rpc(name, args) { calls.push({rpc: name, args}); return query(name, rpcData); },
    from(table) { return query(table, tables[table] || []); }
  };
  function query(table, source) {
    const call = {table, filters: []}; calls.push(call);
    let rows = source, single = false, count = false;
    const q = {
      select(fields, opts) { call.fields = fields; count = opts?.count === 'exact'; return q; },
      eq(key, val) { call.filters.push([key, val]); rows = rows.filter(r => r[key] === val); return q; },
      order(key, opts) { rows = [...rows].sort((a,b) => String(a[key]).localeCompare(String(b[key])) * (opts?.ascending === false ? -1 : 1)); return q; },
      limit(n) { call.limit = n; rows = rows.slice(0, n); return q; },
      maybeSingle() { single = true; return q; },
      abortSignal(signal) { call.signal = signal; return q; },
      then(resolve, reject) {
        const projected = rows.map(r => Object.fromEntries(Object.entries(r).filter(([key]) => !call.fields || call.fields.split(',').includes(key))));
        return Promise.resolve({data: single ? projected[0] || null : projected, count: count ? rows.length : null, error}).then(resolve, reject);
      }
    };
    return q;
  }
  return db;
}

test('stock identifies shared-size quantities without asserting exact colors', () => {
  const reply = stockLine(product, {size: 'M', color: 'black'});
  assert.match(reply, /shared-size stock: M: 7/);
  assert.match(reply, /exact color-size quantity is not recorded/);
  assert.doesNotMatch(reply, /Black \/ M: 7/);
});
test('reconciled active matrix gives the exact color-size quantity including zero', () => {
  assert.match(stockLine(exact, {size: 'M', color: 'black'}), /Black \/ M: 2/);
  assert.match(stockLine(exact, {size: 'L', color: 'black'}), /Black \/ L: 0/);
});
test('incomplete, negative or inconsistent stock never turns into an invented zero', () => {
  for (const p of [{...exact, variant_stock: []}, {...product, quantity: 12}, {...product, sizes: [{size:'M',qty:null}]}, {...product, sizes: [{size:'M',qty:-1}]}]) {
    assert.match(stockLine(p, {size: 'M'}), /(?:verification|reconciliation).*no quantity confirmed/);
  }
});
test('unlisted size or color is described as unverified rather than out of stock', () => {
  assert.match(stockLine(product, {size:'XL'}), /not listed/);
  assert.match(stockLine(product, {color:'red'}), /cannot be confirmed/);
});
test('contextual color follow-up retains garment and size but topic changes reset context', () => {
  const h = [{role:'user',content:'Do you have black T-Shirt size M?'}];
  assert.deepEqual(context('What about white?',h), {m:'what about white?',category:'T-Shirt',size:'M',color:'white'});
  assert.equal(context('What about M?', [...h,{role:'user',content:'Where is my order?'}]).category, null);
  assert.equal(context('white?', [{role:'assistant',content:'Hoodie'}]).category, null);
  assert.equal(context('Hoodie available?',h).size, null);
  assert.equal(context("What's available in hoodies?").size, null);
  assert.equal(context("I'm looking for hoodies").size, null);
});
test('catalog reloads fresh stock and uses only activated variant records', async () => {
  const db = dbFixture({products:[product]}, [{product_id:product.id, inventory_mode:'variant', snapshot:{sizes:exact.sizes,colors:exact.colors,quantity:10},variant_stock:exact.variant_stock}]);
  const result = await catalogReply({message:'black T-Shirt M stock',supabase:db});
  assert.match(result.reply,/Black \/ M: 2/);
  assert.equal(db.calls.filter(c=>c.rpc).at(0).rpc,'jcn_active_variant_catalog_v1');
  assert.ok(db.calls.filter(c=>c.fields).every(c=>c.signal instanceof AbortSignal));
  const shared = await catalogReply({message:'black T-Shirt M stock',supabase:dbFixture({products:[product]},[])});
  assert.match(shared.reply,/shared-size stock/);
});
test('catalog errors fail closed without claiming stock or price', async () => {
  const handler = createSupportInquiryHandler({supabase: dbFixture({},[],{message:'private database detail'})});
  const out = await invoke(handler,'T-Shirt M stock');
  assert.match(out.reply,/cannot verify/);
  assert.doesNotMatch(JSON.stringify(out),/private database detail/);
});
test('catalog price and quantity calculations are verified; null price is not free', async () => {
  const result = await catalogReply({message:'T-Shirt price for 3 pieces',supabase:dbFixture({products:[product]})});
  assert.match(result.reply,/PHP 750.00/);
  const unknown = await catalogReply({message:'T-Shirt price',supabase:dbFixture({products:[{...product,price:null}]})});
  assert.match(unknown.reply,/could not be verified/);
  assert.doesNotMatch(unknown.reply,/PHP 0/);
});
test('budget filters and quantity limits do not invent matching quotes', async () => {
  const db = dbFixture({products:[product]});
  assert.match((await catalogReply({message:'T-Shirt price under 100',supabase:db})).reply,/No matching price/);
  assert.match((await catalogReply({message:'T-Shirt price 1001 pieces',supabase:db})).reply,/1 to 1000/);
});

const order = {id:CHAT,user_id:CUSTOMER,order_number:'JCN-TEST-001',status:'Processing',payment_status:'pending',payment_method:'PayPal',total_amount:'250.00',created_at:'2026-12-15T00:00:00Z',tracking_number:null};
test('personalized orders are filtered by verified owner with minimal selected fields', async () => {
  const db = dbFixture({orders:[order,{...order,id:MESSAGE,user_id:OTHER,order_number:'SECRET-OTHER'}]});
  const result = await orderReply({message:'my order status',customerId:CUSTOMER,supabase:db});
  assert.match(result.reply,/JCN-TEST-001/);
  assert.doesNotMatch(result.reply,/SECRET-OTHER/);
  assert.deepEqual(db.calls[0].filters,[['user_id',CUSTOMER]]);
  assert.doesNotMatch(db.calls[0].fields,/email|phone|address|capture|refund_id/);
});
test('explicit foreign order ID and missing ID return the same non-disclosing result', async () => {
  const db = dbFixture({orders:[{...order,user_id:OTHER}]});
  const a = await orderReply({message:`order ${CHAT}`,customerId:CUSTOMER,supabase:db});
  const b = await orderReply({message:`order ${MESSAGE}`,customerId:CUSTOMER,supabase:db});
  assert.equal(a.reply,b.reply);
  assert.match(a.reply,/No matching order/);
});
test('unknown explicit order reference does not silently return a different recent order', async () => {
  const db=dbFixture({orders:[order]});
  const result=await orderReply({message:'order #OTHER-123 payment',customerId:CUSTOMER,supabase:db});
  assert.match(result.reply,/No matching order/);
  assert.deepEqual(db.calls[0].filters,[['user_id',CUSTOMER],['order_number','OTHER-123']]);
});
test('payment follow-up keeps a specific owned order reference', async () => {
  const db = dbFixture({orders:[order]});
  const result = await orderReply({message:'payment status?',history:[{role:'user',content:`order ${CHAT}`}],customerId:CUSTOMER,supabase:db});
  assert.deepEqual(db.calls[0].filters,[['user_id',CUSTOMER],['id',CHAT]]);
  assert.match(result.reply,/Payment: pending/);
  assert.match(result.reply,/No tracking number recorded/);
});
test('tracking is labeled as recorded data and never promises an ETA', async () => {
  const db = dbFixture({orders:[{...order,tracking_number:'TEST123',courier:'J&T',tracking_status:'In transit',tracking_updated_at:'2026-12-14T00:00:00Z'}]});
  const result = await orderReply({message:'track my order',customerId:CUSTOMER,supabase:db});
  assert.match(result.reply,/TEST123/); assert.match(result.reply,/not a live courier update/);
  assert.doesNotMatch(result.reply,/will arrive|tomorrow/);
});
test('invalid identity fails before any order query', async () => {
  const db = dbFixture();
  await assert.rejects(orderReply({message:'my orders',customerId:'forged',supabase:db}));
  assert.equal(db.calls.length,0);
});

async function invoke(handler, message, history=[]) {
  let value;
  const res={set(){return this;},status(){return this;},json(v){value=v;return this;}};
  await handler({body:{message,history},customer:{id:CUSTOMER}},res);
  return value;
}
test('Smart Support redirects design creation without running design generation', async () => {
  const db = dbFixture();
  const result = await invoke(createSupportInquiryHandler({supabase:db}),'Create a shirt design');
  assert.match(result.reply,/open Customization/);
  assert.equal(db.calls.length,0);
  assert.equal(result.design_concept,undefined);
});
test('trusted provider passes cancellation to the read-only handler', async () => {
  const controller = new AbortController(); let signal;
  const provider=createChatbotProvider(async(req,res)=>{signal=req.signal;res.json({success:true,reply:'Verified reply'});});
  await provider({message:'hello',customerId:CUSTOMER,history:[],signal:controller.signal});
  assert.equal(signal,controller.signal);
});

for (const phrase of ['human','Talk to staff','I need human assistance','May makakausap na tao?','Gusto ko kausapin ang cashier','No one answered, please connect me to staff']) {
  test(`explicit human intent: ${phrase}`,()=>assert.equal(humanRequest(phrase),true));
}
for (const phrase of ['I do not want staff','No human please','staff shirt stock','What are staff hours?']) {
  test(`non-request does not initiate handover: ${phrase}`,()=>assert.equal(humanRequest(phrase),false));
}
test('human request uses verified identity and atomic request RPC with retry key',async()=>{
  let captured;
  const db={async rpc(name,args){captured={name,args};return {data:{conversation_id:CHAT,client_message_id:KEY,message_id:MESSAGE,state:'waiting',version:2,duplicate:false}};}};
  const result=await createCustomerSupportService(db).append({id:CUSTOMER,role:'customer',status:'active'},CHAT,KEY,'I want to talk to staff');
  assert.equal(captured.name,'jcn_support_request_human_v1');
  assert.equal(captured.args.p_customer_id,CUSTOMER); assert.equal(captured.args.p_client_message_id,KEY);
  assert.equal(result.state,'waiting');
});
test('missing human-request migration fails closed with no false handover confirmation',async()=>{
  const db={async rpc(){return {error:{message:'function absent'}};}};
  await assert.rejects(createCustomerSupportService(db).append({id:CUSTOMER,role:'customer',status:'active'},CHAT,KEY,'Talk to staff'),e=>e.code==='SUPPORT_UNAVAILABLE');
});

const cronEnv=()=>({VERCEL:'1',VERCEL_ENV:'production',NODE_ENV:'production',SUPABASE_URL:MAIN,JCN_SMART_SUPPORT_CRON_ENABLED:'true',JCN_SMART_SUPPORT_API_ENABLED:'true',JCN_SMART_SUPPORT_RUNTIME_ENABLED:'true',CRON_SECRET:'synthetic-test-secret-32-characters-minimum'});
async function http(t, handler) {
  const app=express(); app.all('/worker',handler);
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));
  return `http://127.0.0.1:${server.address().port}/worker`;
}
test('cron rejects absent, forged and malformed credentials before touching database',async t=>{
  const db=dbFixture(); const env=cronEnv();
  const url=await http(t,createSupportCronHandler({supabase:db,env,getRuntime(){throw Error('must not run');}}));
  for(const token of ['', 'Bearer forged', 'Bearer '+'x'.repeat(400)])assert.equal((await fetch(url,{headers:{authorization:token}})).status,401);
  assert.equal(db.calls.length,0);
  assert.equal((await fetch(url,{method:'POST'})).status,405);
});
test('cron checks disabled master switch before scheduler writes',async t=>{
  const db=dbFixture({jcn_support_settings:[{id:1,enabled:false}]});let runs=0;const env=cronEnv();
  const url=await http(t,createSupportCronHandler({supabase:db,env,getRuntime:()=>({enabled:true,runOnce(){runs++;}})}));
  const response=await fetch(url,{headers:{authorization:`Bearer ${env.CRON_SECRET}`}});
  assert.equal((await response.json()).code,'SUPPORT_DISABLED');assert.equal(runs,0);
});
test('cron awaits runtime and exposes neither leases nor private error details',async t=>{
  const db=dbFixture({jcn_support_settings:[{id:1,enabled:true}]});const env=cronEnv();let complete=false;
  const runtime={enabled:true,async runOnce(){await new Promise(r=>setTimeout(r,5));complete=true;return {status:'COMPLETE',lease_token:'private-lease'};}};
  const url=await http(t,createSupportCronHandler({supabase:db,env,getRuntime:()=>runtime}));
  const response=await fetch(url,{headers:{authorization:`Bearer ${env.CRON_SECRET}`}});const data=await response.json();
  assert.equal(complete,true);assert.deepEqual(data,{success:true,code:'COMPLETE'});
  runtime.runOnce=async()=>({status:'PARTIAL'});
  assert.equal((await fetch(url,{headers:{authorization:`Bearer ${env.CRON_SECRET}`}})).status,503);
});
test('cron blocks preview, alternate database, missing flags and weak secret',async t=>{
  const db=dbFixture();const env=cronEnv();
  const url=await http(t,createSupportCronHandler({supabase:db,env,getRuntime(){throw Error('must not run');}}));
  for(const change of [{VERCEL_ENV:'preview'},{SUPABASE_URL:'https://other.supabase.co'},{JCN_SMART_SUPPORT_RUNTIME_ENABLED:'false'},{CRON_SECRET:'short'}]) {
    Object.assign(env,cronEnv(),change);
    const response=await fetch(url,{headers:{authorization:`Bearer ${env.CRON_SECRET}`}});
    assert.ok([401,503].includes(response.status));
  }
  assert.equal(db.calls.length,0);
});

test('Admin operational status validates session and only exposes aggregate worker data',async t=>{
  const db=dbFixture({jcn_support_conversations:[{id:CHAT,state:'waiting'}],jcn_support_worker_checkpoint:[{id:1,last_started_at:null,last_finished_at:null,last_outcome:null,consecutive_failures:0,lease_token:'SECRET'}]});
  const settings={outcome:'OK',enabled:false,mode:'hybrid',settings_version:0,handover_timeout_seconds:60,heartbeat_timeout_seconds:90,updated_at:'2026-12-15T00:00:00Z',updated_by:null};
  let permitted=true;
  db.rpc=async()=>({data:permitted?settings:null});
  const app=express();app.use(createSettingsRouter({express,supabase:db,enabled:true,verifyStaffToken(req,res,next){req.staff={id:'admin',role:req.headers['x-role']||'admin',status:'active',presence_session_id:SESSION};next();}}));
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));
  const url=`http://127.0.0.1:${server.address().port}/api/admin/support/operations`;
  const response=await fetch(url);const body=await response.json();
  assert.equal(body.data.conversations.waiting,1);assert.equal(body.data.enabled,false);
  assert.doesNotMatch(JSON.stringify(body),/SECRET|lease_token|customer_id/);
  const reads=db.calls.length;permitted=false;
  assert.equal((await fetch(url)).status,409);assert.equal(db.calls.length,reads);
  assert.equal((await fetch(url,{headers:{'x-role':'cashier'}})).status,403);
});

test('Admin operations client checks session again after a pending response', async () => {
  let token='synthetic-admin-token'; let resolve;
  const client=createSettingsClient({readToken:()=>token,fetchImpl:()=>new Promise(r=>{resolve=r;})});
  const pending=client.operations();
  token='different-session';
  resolve({ok:true,status:200,json:async()=>({success:true,data:{enabled:false,mode:'hybrid',conversations:{ai:0,waiting:0,human:0,resolved:0},worker:{}}})});
  await assert.rejects(pending,e=>e.code==='SESSION_REQUIRED');
  assert.equal(client.snapshot().disposed,true);
});

test('Admin operations client requests only the fixed read-only endpoint', async () => {
  const calls=[];
  const client=createSettingsClient({readToken:()=> 'synthetic-admin-token',fetchImpl:async(url,options)=>{
    calls.push({url,options});
    return {ok:true,status:200,json:async()=>({success:true,data:{enabled:false,mode:'hybrid',conversations:{ai:1,waiting:2,human:3,resolved:4},worker:{}}})};
  }});
  const result=await client.operations();
  assert.equal(calls[0].url,'/api/admin/support/operations');assert.equal(calls[0].options.method,'GET');
  assert.equal(result.conversations.waiting,2);client.dispose();
});
