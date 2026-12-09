'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {PNG}=require('pngjs');
const {FORMATS}=require('../backend/services/jcn-studio-v2-pricing');
const register=require('../backend/routes/jcn-studio-v2-workflow');
const {prepareStudioReview,verifyApproval,productionDigest}=require('../backend/services/jcn-studio-v2-approval');
const {buildApprovedItems}=require('../backend/services/jcn-studio-v2-approved-items');
const {paymentPlan}=require('../backend/services/unified-order-policy');
const C='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', P='05b19409-2c8c-421a-8446-6019ff531023',D='cccccccc-cccc-4ccc-8ccc-cccccccccccc',R='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const env={NODE_ENV:'test',JCN_STUDIO_V2_ATOMIC_STORE_ENABLED:'true',JCN_STUDIO_V2_REVIEW_ENV:'staging',
  JCN_STUDIO_V2_WORKFLOW_ENABLED:'true',
  // Match the pinned configuration; all database/storage operations below are mocks.
  SUPABASE_URL:'https://zyjjnskkwiittzrjlode.supabase.co',JCN_STUDIO_V2_STAGING_SUPABASE_URL:'https://zyjjnskkwiittzrjlode.supabase.co',
  JCN_STUDIO_GARMENT_MODELS:`${P}=jcn-classic-regular-tee-v1`,JCN_STUDIO_V2_PRODUCT_IDS:P,
  JCN_STUDIO_V2_PRINT_RATES_JSON:JSON.stringify(Object.fromEntries(FORMATS.map(f=>[f,10]))),JWT_SECRET:'synthetic-test-signing-key'};
function fixture() {
  const variants=[{size:'M',color:'White',quantity:10}];
  const review={source:'studio-v2',product_id:P,local_draft:{id:D,revision:1},variants,prints:[{zone:'front',format:'a4_8_2x11_6'}]};
  const snapshot={version:1,source:'studio-v2',purchasable:false,checkoutReady:false,localDraft:{id:D,revision:1,reviewRevision:1},
    garment:{productId:P,modelId:'jcn-classic-regular-tee-v1',totalQuantity:10,variants},
    artwork:[],design:{printing:{front:'a4_8_2x11_6',back:null},history:{undo:[],redo:[]},
      layers:{front:[{id:1,side:'front',kind:'text',text:'JCN',font:'Arial',color:'#000000',x:50,y:50,scale:100,rotate:0,opacity:100,hidden:false,locked:false}],back:[]}}};
  const bytes=PNG.sync.write(new PNG({width:2,height:2}));
  return {review,snapshot,assets:['proof-front','proof-back'].map(id=>({id,data:'data:image/png;base64,'+bytes.toString('base64')}))};
}
function harness(overrides={}) {
  const state={row:null,committed:null,price:100,uploads:0,submissions:0,notifications:[],queries:[],...overrides};
  const supabase={from(table){
    const filters=[];state.queries.push({table,filters});
    const chain={select(){return chain;},eq(k,v){filters.push([k,v]);return chain;},contains(k,v){filters.push([k,v]);return chain;},order(){return chain;},
      async limit(){return {data:state.row?[state.row]:[]};},
      async maybeSingle(){return {data:table==='products'?{id:P,title:'Tee',category:'T-Shirt',price:state.price,colors:['White'],sizes:[{size:'M',qty:50}]}:
        table==='jcn_studio_v2_review_keys'?{payload_snapshot:{design_data:state.committed}}:state.row};}};return chain;
  }};
  const routes={};const app={get(path,...handlers){routes['GET '+path]=handlers;},post(path,...handlers){routes['POST '+path]=handlers;}};
  const auth=()=>{};
  register({app,supabase,env:{...env,...overrides.env},verifyCustomerToken:auth,
    notificationService:{safely:async f=>f(),notifyCustomer:async(id,event)=>state.notifications.push({id,event}),notifyStaffByRole:async(role,event)=>state.notifications.push({role,event})},
    wiringFactory:()=>({uploadArtwork:async()=>{state.uploads++;},repository:{async createSubmission({customerId,selection,production}) {
      state.submissions++;
      const data={...selection,production,artwork_paths:production.assets.map((a,i)=>`${C}/${D}/1/${i}.png`)};
      if(state.row && JSON.stringify(state.committed)!==JSON.stringify(data))throw Object.assign(new Error('Conflicting immutable revision'),{statusCode:409});
      state.committed=structuredClone(data);
      state.row ||= {id:R,user_id:customerId,status:'Submitted',revision:0,design_data:data};
      return {id:R,status:'Submitted'};
    }}})});
  async function call(method,body=fixture(),customer=C) {
    const path='/api/customer/studio-v2/reviews', handlers=routes[method+' '+path];
    assert.equal(handlers[0],auth);
    const res={code:200,set(){return this;},status(code){this.code=code;return this;},json(value){this.body=value;return this;}};
    await handlers.at(-1)({customer:{id:customer},query:{draft_id:D},body},res);return res;
  }
  return {state,supabase,call};
}

test('production and unpinned review submissions fail before storage or persistence',async()=>{
  for(const settings of [{JCN_STUDIO_V2_WORKFLOW_ENABLED:undefined},{NODE_ENV:'production'},{JCN_STUDIO_V2_STAGING_SUPABASE_URL:'https://other.supabase.co'},{JCN_STUDIO_V2_ATOMIC_STORE_ENABLED:'false'}]) {
    const h=harness({env:settings}),r=await h.call('POST');assert.equal(r.code,503);assert.equal(h.state.uploads,0);assert.equal(h.state.submissions,0);
  }
});
test('review saves immutable model, layer transforms, proofs and confirms Pending Review',async()=>{
  const h=harness(),r=await h.call('POST');assert.equal(r.code,201);assert.equal(r.body.review.status,'Pending Review');
  assert.equal(r.body.review.checkout_ready,false);assert.equal(h.state.row.design_data.production.model_id,'jcn-classic-regular-tee-v1');
  assert.equal(h.state.row.design_data.production.snapshot.layers.front[0].x,50);
  assert.equal(h.state.notifications.length,2);
  const read=await h.call('GET');assert.equal(read.body.reviews[0].id,R);
  assert.ok(h.state.queries.some(q=>q.table==='graphic_design_requests'&&q.filters.some(([k,v])=>k==='user_id'&&v===C)));
  assert.equal((await h.call('POST')).body.review.id,R);
});
test('changed saved artwork, model or quantity cannot reuse a submitted revision',async()=>{
  const h=harness();await h.call('POST');
  const changed=fixture();changed.snapshot.design.layers.front[0].text='Changed';
  assert.equal((await h.call('POST',changed)).code,409);
  const model=fixture();model.snapshot.garment.modelId='wrong';assert.equal((await h.call('POST',model)).code,409);
  const quantity=fixture();quantity.snapshot.garment.totalQuantity=1;assert.equal((await h.call('POST',quantity)).code,400);
});
test('designer approval binds committed snapshot, version, current price and authenticated designer',async()=>{
  const h=harness();await h.call('POST');
  const args={supabase:h.supabase,env,row:h.state.row,staff:{id:C},status:'Finalized',expectedSubtotal:1100};
  await assert.rejects(prepareStudioReview({...args,expectedSubtotal:1}),/price changed/);
  const updates=await prepareStudioReview(args);
  const approved={...h.state.row,...updates,status:'Finalized',revision:1};
  assert.equal(verifyApproval(approved,env),true);
  assert.equal(register.publicReview(approved,env).status,'Approved');
  const items=await buildApprovedItems({row:approved,customerId:C,version:1,snapshotHash:updates.design_data.production.sha256,supabase:h.supabase,env});
  assert.equal(items[0].price,110);assert.equal(items[0].approved_design_version,1);
  assert.equal(items[0].production_snapshot.snapshot.layers.front[0].text,'JCN');
  const plan=paymentPlan({items:[...items,{price:200,quantity:1}],deliveryFee:85,paymentMethod:'PayPal'});
  assert.equal(plan.amount_due_now,835);assert.equal(plan.balance_after_initial_payment,550);
  const altered=structuredClone(approved);altered.design_data.variants[0].color='Black';assert.equal(verifyApproval(altered,env),false);
  await assert.rejects(buildApprovedItems({row:approved,customerId:D,version:1,snapshotHash:updates.design_data.production.sha256,supabase:h.supabase,env}),/customer/);
  await assert.rejects(buildApprovedItems({row:approved,customerId:C,version:2,snapshotHash:updates.design_data.production.sha256,supabase:h.supabase,env}),/exact design/);
  h.state.price=101;
  await assert.rejects(buildApprovedItems({row:approved,customerId:C,version:1,snapshotHash:updates.design_data.production.sha256,supabase:h.supabase,env}),/pricing changed/);
});
test('revision and rejection preserve production, remove approval and need instructions',async()=>{
  const h=harness();await h.call('POST');
  const args={supabase:h.supabase,env,row:h.state.row,staff:{id:C},status:'Revision Requested',notes:'Move text',rejected:true};
  await assert.rejects(prepareStudioReview({...args,notes:''}),/reason/);
  const updates=await prepareStudioReview(args);
  assert.equal(updates.design_data.production.sha256,h.state.committed.production.sha256);
  assert.equal(register.publicReview({...h.state.row,...updates,status:'Revision Requested'},env).status,'Rejected');
  const revision=await prepareStudioReview({...args,rejected:false});
  assert.equal(register.publicReview({...h.state.row,...revision,status:'Revision Requested'},env).status,'Revision Required');
});
test('canonical production digest survives JSONB key ordering and forged Finalized does not imply approval',()=>{
  assert.equal(productionDigest({a:1,b:{x:2,y:3}}),productionDigest({b:{y:3,x:2},a:1}));
  assert.equal(register.publicReview({id:R,user_id:C,status:'Finalized',revision:1,design_data:{studio_approval:{version:1}}},env).approved,false);
});
