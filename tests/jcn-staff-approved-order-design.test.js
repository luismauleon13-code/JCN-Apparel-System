'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash,createHmac}=require('node:crypto');
const {productionDigest}=require('../backend/services/jcn-studio-v2-approval');
const {harness,fixture,C,D,R,P}=require('./helpers/studio-route-harness.cjs');
const O='ffffffff-ffff-4fff-8fff-ffffffffffff';
const ROUTE='GET /api/staff/orders/:id/approved-design';
function canonical(v) {
  if(Array.isArray(v)) return '['+v.map(canonical).join(',')+']';
  if(v && typeof v==='object') return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
  return JSON.stringify(v);
}
function records() {
  const row=fixture();row.status='Finalized';row.revision=1;row.order_id=O;
  const d=row.design_data;d.review_decision=null;
  d.production.snapshot={customerId:C,garment:{productId:P,variants:d.variants},draft:{id:D,revision:1},printing:d.prints};
  d.production.sha256=productionDigest(d.production);
  const approval={version:1,draft_revision:1,snapshot_sha256:d.production.sha256,
    artwork_paths_sha256:createHash('sha256').update(canonical(d.artwork_paths)).digest('hex'),
    unit_price:110,subtotal:220,total_quantity:2};
  approval.signature=createHmac('sha256','synthetic-route-test-key')
    .update('jcn-studio-v2-approval-v1\n'+R+'\n'+C+'\n'+canonical(approval)).digest('hex');
  d.studio_approval=approval;
  const order={id:O,user_id:C,status:'Processing',cashier_verified_at:'2026-12-09T00:00:00Z',
    inventory_items:[{source:'studio-v2',is_customized:true,approved_design_id:R,custom_design_request_id:R,
      approved_design_version:1,approved_snapshot_sha256:d.production.sha256,product_id:P,model_id:d.production.model_id,
      size:'M',color:'White',quantity:2,price:110}]};
  return {order,row};
}
function setup(role,modify=()=>{}) {
  const {order,row}=records();modify(order,row);
  const h=harness({mode:'normal-local',rows:[order,row]});h.state.staffRole=role;return h;
}
async function call(h,role,options={}) {
  return h.call(ROUTE,{bearer:h.token(role),params:{id:O},...options});
}
test('cashier, verified inventory and admin can read only linked approved proofs',async()=>{
  for(const role of ['cashier','inventory_staff','admin']) {
    const h=setup(role);const r=await call(h,role);
    assert.equal(r.code,200);assert.equal(r.body.order_id,O);assert.equal(r.body.review_id,R);
    assert.equal(r.body.version,1);assert.equal(r.body.proofs.length,2);
    assert.equal(r.body.category,'T-Shirt');assert.equal(r.body.garment.productId,P);
    assert.equal(r.body.model_id,'jcn-classic-regular-tee-v1');
    assert.equal(r.body.prints[0].format,'a4_8_2x11_6');
    const copy={...r.body,proofs:[]};const json=JSON.stringify(copy);
    for(const key of ['studio_approval','artwork_paths','snapshot','customer_email','PRIVATE-SIGNATURE'])assert.equal(json.includes(key),false);
    assert.equal(r.headers['Cache-Control'],'no-store');assert.equal(h.state.writes.length,0);
    assert.equal(h.state.notifications.length,0);assert.ok(h.state.signed.every(p=>p.ttl===300));
  }
});
test('unauthenticated, customer, designer and unverified inventory are denied',async()=>{
  const cashier=setup('cashier');assert.equal((await call(cashier,'cashier',{bearer:null})).code,401);
  assert.equal((await call(cashier,'customer')).code,403);
  const designer=setup('graphic_designer');assert.equal((await call(designer,'graphic_designer')).code,403);
  const inventory=setup('inventory_staff',o=>{o.cashier_verified_at=null;});assert.equal((await call(inventory,'inventory_staff')).code,403);
  for(const h of [cashier,designer,inventory])assert.equal(h.state.signed.length,0);
});
test('cancelled, unbound, tampered approval or modified variants never sign proofs',async()=>{
  for(const modify of [
    o=>{o.status='Cancelled';},
    (_o,r)=>{r.order_id=D;},
    (_o,r)=>{r.design_data.studio_approval.signature='0'.repeat(64);},
    o=>{o.inventory_items[0].quantity=1;},
    o=>{o.inventory_items[0].approved_snapshot_sha256='0'.repeat(64);},
    o=>{o.inventory_items[0].approved_design_version=2;}
  ]) {
    const h=setup('cashier',modify);assert.equal((await call(h,'cashier')).code,409);assert.equal(h.state.signed.length,0);
  }
});
test('regular orders never request private artwork',async()=>{
  const h=setup('cashier',o=>{o.inventory_items=[{product_id:P,quantity:1}];});
  assert.equal((await call(h,'cashier')).code,404);assert.equal(h.state.signed.length,0);
});
