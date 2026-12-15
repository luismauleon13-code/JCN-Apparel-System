'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {inquiry,previousGarment,getInquiryReply}=require('../backend/services/jcn-support-inquiry-context');
const main='https://wxnhqntrydzzwzwrqghk.supabase.co';
const env={JCN_SMART_SUPPORT_MAIN_LOCAL_PRICE_ENABLED:'true',JCN_SMART_SUPPORT_MAIN_LOCAL_SCHEDULER_ENABLED:'true',JCN_SMART_SUPPORT_API_ENABLED:'true',NODE_ENV:'development',JCN_STUDIO_V2_REVIEW_ENV:'normal-local',PORT:'5000',SUPABASE_URL:main,JCN_STUDIO_V2_MAIN_SUPABASE_URL:main};
const h=[{senderType:'customer',content:'Magkano ang T-shirt?'},{senderType:'ai',content:'T-Shirt and Hoodie prices'}];
const rows=[{title:'Test Tee',category:'T-Shirt',price:249,colors:['Black','White'],sizes:[{size:'XL'},{size:'M'}]},{title:'Test Hoodie',category:'Hoodie',price:699,colors:['White'],sizes:[{size:'L'}]}];
function db(error=null){const d={supabaseUrl:main,calls:0,from(t){assert.equal(t,'products');d.calls++;return{select(){return this;},order(){return this;},limit(){return this;},async abortSignal(){return{data:rows,error};}};}};return d;}
const ask=(message,history=h,d=db())=>getInquiryReply({message,history,supabase:d,env,price:p=>p.price});
test('Only prior customer turns establish context',()=>assert.equal(previousGarment(h),'T-Shirt'));
test('Most recent customer garment wins',()=>assert.equal(previousGarment([...h,{role:'user',content:'hoodie naman'}]),'Hoodie'));
test('Unrelated payment breaks stale context',()=>assert.equal(previousGarment([...h,{role:'user',content:'PayPal payment'}]),null));
test('Color follow-up lists correct garment without claiming stock',async()=>{const r=await ask('May kulay black ba?');assert.match(r.reply,/Test Tee.*Black/);assert.match(r.reply,/not confirmed stock/);assert.doesNotMatch(r.reply,/Test Hoodie/);});
test('Size follow-up lists actual options',async()=>{const r=await ask('Available ba ang size XL?');assert.match(r.reply,/XL, M/);assert.doesNotMatch(r.reply,/Test Hoodie/);});
test('Quantity retains garment and computes subtotal',async()=>{const r=await ask('Magkano kung 10 pieces?');assert.match(r.reply,/249\.00 x 10 = PHP 2490\.00/);assert.doesNotMatch(r.reply,/Test Hoodie/);assert.match(r.reply,/not a confirmed/);});
test('New garment overrides context',async()=>{const r=await ask('Paano kung hoodie naman?');assert.match(r.reply,/Test Hoodie/);assert.doesNotMatch(r.reply,/Test Tee/);});
test('Budget follow-up retains garment',async()=>{const r=await ask('below 300 pesos');assert.match(r.reply,/Test Tee/);assert.doesNotMatch(r.reply,/Test Hoodie/);});
test('No context prompts clarification without database lookup',async()=>{const d=db();const r=await ask('May kulay black ba?',[],d);assert.match(r.reply,/Anong garment/);assert.equal(d.calls,0);});
test('Staff request does not claim accepted handover',async()=>{const d=db();const r=await ask('Pwede ba akong makipag-usap sa staff?',h,d);assert.match(r.reply,/cannot confirm/);assert.equal(d.calls,0);});
test('Design creation redirects to Customization',async()=>{const d=db();const r=await ask('Pwede mo ba ako gawan ng smile design?',h,d);assert.match(r.reply,/Customization module/);assert.equal(d.calls,0);});
test('Payment and tracking unchanged',()=>{assert.equal(inquiry('Paano magbayad gamit ang PayPal?',h),null);assert.equal(inquiry('Paano ko mate-track ang order ko?',h),null);});
test('Unavailable catalog produces no invented options',async()=>{const r=await ask('May kulay black ba?',h,db(new Error('private')));assert.match(r.reply,/cannot verify/);assert.doesNotMatch(r.reply,/private|Black/);});
test('Disabled guard performs no query',async()=>{const d=db();assert.equal(await getInquiryReply({message:'Magkano ang T-shirt?',history:h,supabase:d,env:{},price:p=>p.price}),null);assert.equal(d.calls,0);});
test('Design suggestion redirects rather than generating a design',async()=>{const r=await ask('Suggest a streetwear design for my T-shirt');assert.match(r.reply,/Customization module/);});

const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const fullServer=fs.readFileSync(path.join(__dirname,'..','server.js'),'utf8');
const begin=fullServer.indexOf('// JCN SUPPORT INQUIRY CONTEXT - BEGIN');
const end=fullServer.indexOf('// JCN SUPPORT INQUIRY CONTEXT - END',begin);
assert.ok(begin>=0&&end>begin,'Actual handler hook markers must exist');
const hookSource=fullServer.slice(begin,end);
function runHook(flag,first,second){
  const calls=[];
  const ctx={message:'price',req:{body:{history:h}},supabase:db(),engine:{price:p=>p.price},res:{json:r=>r},require(name){calls.push(name);if(name.endsWith('inquiry-context'))return {getInquiryReply:async args=>{assert.equal(args.history,h);assert.equal(args.env,ctx.process.env);return first;}};if(name.endsWith('price-help'))return {getPriceReply:async args=>{assert.equal(args.env,ctx.process.env);return second;}};throw Error('unexpected module');}};
  if(flag!==undefined)ctx.process={env:{JCN_SMART_SUPPORT_MAIN_LOCAL_PRICE_ENABLED:flag}};
  return {calls,result:vm.runInNewContext('(async()=>{'+hookSource+'\nreturn "legacy";})()',ctx)};
}
test('Actual hook without process never loads local modules',async()=>{const r=runHook(undefined);assert.equal(await r.result,'legacy');assert.equal(r.calls.length,0);});
test('Actual hook with feature disabled preserves legacy path',async()=>{const r=runHook('false');assert.equal(await r.result,'legacy');assert.equal(r.calls.length,0);});
test('Actual enabled hook forwards history and returns contextual reply',async()=>{const r=runHook('true',{reply:'context'},null);assert.equal((await r.result).reply,'context');assert.equal(r.calls.length,1);});
test('Actual enabled hook retains pricing and legacy fallbacks',async()=>{const a=runHook('true',null,{reply:'price'});assert.equal((await a.result).reply,'price');assert.equal(a.calls.length,2);const b=runHook('true',null,null);assert.equal(await b.result,'legacy');assert.equal(b.calls.length,2);});
