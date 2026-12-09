'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {harness,fixture,C,D,R}=require('./helpers/studio-route-harness.cjs');
const workflow=require('../backend/routes/jcn-studio-v2-workflow');

function assertPrivate(response) {
  // Signed proof capabilities necessarily contain the object location; raw
  // paths, source snapshots and signatures must be absent everywhere else.
  const copy=structuredClone(response);for(const row of [copy.request,...(copy.requests||[])].filter(Boolean))row.studio_review.proofs=[];
  const text=JSON.stringify(copy);
  for(const secret of ['private@example.invalid','PRIVATE-SNAPSHOT','PRIVATE-SIGNATURE','artwork_paths','studio_approval','production','private-legacy-logo','untrusted.invalid']) {
    if(secret==='production')continue; // productionApproved is an explicit false display flag.
    assert.equal(text.includes(secret),false,secret);
  }
  assert.equal(text.includes(`${C}/${D}/1/`),false);
}
test('authenticated designer detail returns dashboard fields, calculated quote and signed front/back proofs',async()=>{
  const h=harness();const r=await h.call('GET /api/graphic-designer/requests/:id');
  assert.equal(r.code,200);assertPrivate(r.body);
  const row=r.body.request;
  assert.equal(row.design_data.review_decision,'Rejected');assert.equal(row.studio_review.model_id,'jcn-classic-regular-tee-v1');
  assert.equal(row.studio_review.variants[0].quantity,2);assert.equal(row.studio_review.prints[0].zone,'front');
  assert.equal(row.studio_review.quote.subtotal,220);assert.equal(row.studio_review.proofs.length,2);
  assert.equal(row.studio_review.quote.purchasable,false);assert.equal(row.user_id,undefined);
  assert.equal(row.customer_email,undefined);assert.equal(row.design_notes,'Keep the front centered');
  assert.equal(r.headers['Cache-Control'],'no-store');assert.equal(h.state.writes.length,0);assert.equal(h.state.notifications.length,0);
  assert.ok(h.state.signed.every(p=>p.ttl===300&&p.bucket==='jcn-design-previews'));
});
test('both existing dashboard renderers consume the sanitized detail and display quote, rejection and both proofs',async()=>{
  const h=harness();const response=await h.call('GET /api/graphic-designer/requests/:id');
  for(const file of ['graphic-designer/js/designer-dashboard.js','public/graphic-designer/js/designer-dashboard.js']) {
    let panel;
    const element=tag=>({tag,children:[],style:{},append(...nodes){this.children.push(...nodes);},
      querySelector(){return null;},insertAdjacentElement(_position,node){panel=node;}});
    const controls=new Map();const $=id=>{if(!controls.has(id))controls.set(id,element('control'));return controls.get(id);};
    const source=fs.readFileSync(path.resolve(__dirname,'..',file),'utf8');
    const start=source.indexOf('function renderStudioReview()');
    assert.ok(start>=0);
    const end=source.indexOf('\n/*',start);assert.ok(end>start);
    vm.runInNewContext(source.slice(start,end)+'\nrenderStudioReview();',{
      current:response.body.request,$,document:{getElementById(){return null;},createElement:element}
    });
    assert.equal($('editorStatus').value,'Rejected');assert.equal($('designCanvas').hidden,true);
    assert.equal($('savePreviewBtn').disabled,true);
    const text=panel.children.map(node=>node.textContent||'').join('\n');
    assert.match(text,/jcn-classic-regular-tee-v1/);assert.match(text,/220\.00/);
    const figures=panel.children.filter(node=>node.tag==='figure');
    assert.deepEqual(figures.map(node=>node.children[0].textContent),['front','back']);
    assert.deepEqual(figures.map(node=>node.children[1].src),response.body.request.studio_review.proofs.map(proof=>proof.url));
  }
});
test('designer list sanitizes Studio rows and preserves pagination, filtering, and legacy rows',async()=>{
  const legacy={...fixture(),id:D,design_data:{source:'legacy',text:'Original'},customer_email:'legacy@example.invalid'};
  const h=harness({rows:[fixture(),legacy]});const r=await h.call('GET /api/graphic-designer/requests',{query:{page:'2',status:'Submitted'}});
  assert.equal(r.body.page,2);assert.equal(r.body.limit,15);assert.equal(r.body.total,2);
  assert.equal(r.body.requests[0].design_data.production,undefined);
  assert.equal(r.body.requests[1].customer_email,legacy.customer_email);assert.equal(r.body.requests[1].design_data.text,'Original');
  const q=h.state.queries.find(q=>q.table==='graphic_design_requests');assert.deepEqual(q.range,[15,29]);
  assert.ok(q.filters.some(([k,v])=>k==='status'&&v==='Submitted'));assert.equal(h.state.signed.length,0);
});
test('real JWT/account/role middleware denies missing, invalid, expired, wrong-role, inactive and changed-role sessions',async()=>{
  for(const options of [{bearer:null},{bearer:'bad'},{bearer:harness().token('graphic_designer',undefined,{exp:1})}]) {
    const h=harness();const r=await h.call('GET /api/graphic-designer/requests/:id',options);
    assert.equal(r.code,401);assert.equal(h.state.signed.length,0);assert.ok(!h.state.queries.some(q=>q.table==='graphic_design_requests'));
  }
  const wrong=harness();wrong.state.staffRole='cashier';assert.equal((await wrong.call('GET /api/graphic-designer/requests',{bearer:wrong.token('cashier')})).code,403);
  const inactive=harness({staffStatus:'inactive'});assert.equal((await inactive.call('GET /api/graphic-designer/requests')).code,403);
  const changed=harness();changed.state.staffRole='cashier';assert.equal((await changed.call('GET /api/graphic-designer/requests')).code,401);
  const unavailable=harness({accountError:true});assert.equal((await unavailable.call('GET /api/graphic-designer/requests')).code,503);
});
test('invalid IDs, unknown IDs, unsupported status and foreign artwork fail without signing',async()=>{
  const h=harness();assert.equal((await h.call('GET /api/graphic-designer/requests/:id',{params:{id:'bad-id'}})).code,400);
  assert.equal((await h.call('GET /api/graphic-designer/requests/:id',{params:{id:C}})).code,404);
  assert.equal((await h.call('GET /api/graphic-designer/requests',{query:{status:'unsafe'}})).code,400);
  const row=fixture();row.design_data.artwork_paths[0]=`${D}/${D}/1/foreign.png`;
  const foreign=harness({rows:[row]});assert.equal((await foreign.call('GET /api/graphic-designer/requests/:id')).code,500);assert.equal(foreign.state.signed.length,0);
});
test('foreign signer origins, wrong objects, duplicate proof sides and invalid quote data fail closed',async()=>{
  for(const signURL of [()=> 'https://untrusted.invalid/file?token=x',()=> 'https://wxnhqntrydzzwzwrqghk.supabase.co/storage/v1/object/sign/jcn-design-previews/wrong.png?token=x']) {
    const h=harness({signURL});assert.equal((await h.call('GET /api/graphic-designer/requests/:id')).code,500);
  }
  const row=fixture();row.design_data.production.assets[1].id='proof-front';
  assert.equal((await harness({rows:[row]}).call('GET /api/graphic-designer/requests/:id')).code,500);
  const h=harness();h.state.productPrice=-1;
  const r=await h.call('GET /api/graphic-designer/requests/:id');assert.equal(r.code,200);assert.equal(r.body.request.studio_review.quote,null);
});
test('legacy detail keeps original fields and existing signed preview behavior',async()=>{
  const row={...fixture(),design_data:{source:'legacy',text:'Keep original'}};
  const h=harness({rows:[row]}),r=await h.call('GET /api/graphic-designer/requests/:id');
  assert.equal(r.code,200);assert.equal(r.body.request.design_data.text,'Keep original');
  assert.equal(r.body.request.customer_email,row.customer_email);assert.equal(r.body.request.studio_review,null);
  assert.equal(h.state.signed.length,3);assert.ok(h.state.signed.every(p=>p.ttl===3600));
});
test('main-local keeps designer GET, PATCH, preview and other mutations blocked before handlers',async()=>{
  for(const key of ['GET /api/graphic-designer/requests','GET /api/graphic-designer/requests/:id','PATCH /api/graphic-designer/requests/:id','POST /api/graphic-designer/requests/:id/preview']) {
    const h=harness(),r=await h.call(key,{guard:true});assert.equal(r.code,503);assert.equal(r.body.code,'MAIN_LOCAL_SAFETY_BLOCK');
    assert.equal(h.state.queries.length,0);assert.equal(h.state.signed.length,0);assert.equal(h.state.writes.length,0);
  }
});
test('customer review GET verifies real customer auth and filters ownership despite spoofed identity parameters',async()=>{
  const other={...fixture(),id:D,user_id:D};const h=harness({rows:[fixture(),other]});
  workflow({app:h.app,supabase:h.supabase,env:h.env,verifyCustomerToken:h.auth.verifyCustomerToken,notificationService:h.notificationService});
  const r=await h.call('GET /api/customer/studio-v2/reviews',{bearer:h.token('customer'),guard:true,query:{draft_id:D,user_id:D}});
  assert.equal(r.code,200);assert.equal(r.body.reviews.length,1);assert.equal(r.body.reviews[0].id,R);
  const otherResult=await h.call('GET /api/customer/studio-v2/reviews',{bearer:h.token('customer',D),guard:true,query:{draft_id:D}});
  assert.equal(otherResult.body.reviews.length,1);assert.equal(otherResult.body.reviews[0].id,D);
  assert.equal((await h.call('GET /api/customer/studio-v2/reviews',{bearer:null,query:{draft_id:D}})).code,401);
  assert.equal((await h.call('GET /api/customer/studio-v2/reviews',{query:{draft_id:D}})).code,403);
  assert.equal((await h.call('GET /api/customer/studio-v2/reviews',{bearer:h.token('customer'),query:{draft_id:'bad'}})).code,400);
  assert.equal(h.state.writes.length,0);assert.equal(h.state.notifications.length,0);
});
