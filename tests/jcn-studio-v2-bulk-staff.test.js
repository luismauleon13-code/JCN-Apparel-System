'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createBulkStaffFixture}=require('../backend/services/jcn-studio-v2-bulk-staff');
const view=require('../shared/js/jcn-studio-v2-bulk-staff-view');
const cfg={env:{NODE_ENV:'test'},fixtureOnly:true,localRequest:true};
const svc=createBulkStaffFixture(cfg),id=n=>`${String(n).padStart(8,'0')}-1111-4111-8111-111111111111`,time='2026-12-12T10:00:00Z';
function fixture(status='Partially Paid',verified=true,prep='Ready'){
 const paid=status==='Paid'?720000:status==='Partially Paid'?370000:0;
 const o={id:id(1),user_id:id(2),checkout_request_id:id(3),payment_method:'PayPal',payment_status:status,status:paid?'Processing':'Pending Payment',stock_reserved_at:time,subtotal:7000,delivery_fee:200,total_amount:7200,paypal_environment:paid?'sandbox':null,cashier_verified_at:verified?time:null,inventory_preparation:prep,inventory_prepared_at:prep==='Ready'?time:null,staff_fixture_revision:1,inventory_items:[{source:'studio-v2',is_customized:true,approved_design_id:id(3),approved_design_version:1,product_id:id(4),price:350,quantity:20}]};
 const p={order_id:o.id,custom_quantity:20,environment:'sandbox',subtotal_minor:700000,shipping_minor:20000,total_minor:720000,initial_due_minor:370000,balance_due_minor:350000,amount_paid_minor:paid,outstanding_minor:720000-paid,payment_status:status};
 const attempts=[],captures=[];
 for(const [i,stage,amt] of [[5,'deposit',370000],[6,'balance',350000]].slice(0,paid===720000?2:paid?1:0)){
 const a={order_id:o.id,stage,request_id:id(i),paypal_order_id:'ORDER-'+i,expected_minor:amt,created_at:time,claimed_at:time};attempts.push(a);captures.push({...a,environment:'sandbox',currency:'PHP',paypal_capture_id:'CAP-'+i,amount_minor:amt,verified_at:time,subtotal_minor:700000,shipping_minor:20000});}
 return {order:o,plan:p,reservation:{order_id:o.id,customer_id:o.user_id,request_id:o.checkout_request_id,ended_at:null},attempts,captures};
}
const inspect=x=>svc.inspect(x,'cashier');
test('unpaid cannot verify, prepare, release',()=>{const r=inspect(fixture('Unpaid',false,'Queued'));assert.equal(r.can_verify,false);assert.equal(r.can_prepare,false);assert.equal(r.can_release,false);});
test('verified deposit allows cashier verification only before verification',()=>{const r=inspect(fixture('Partially Paid',false,'Queued'));assert.equal(r.can_verify,true);assert.equal(r.can_prepare,false);assert.equal(r.can_release,false);});
test('verified cashier and deposit allow preparation',()=>{const f=fixture('Partially Paid',true,'Queued');assert.equal(inspect(f).can_prepare,true);assert.equal(svc.simulate(f,{role:'inventory_staff',action:'prepare',revision:1}).actual_actions_enabled,false);});
test('ready partial order cannot release',()=>{const f=fixture();assert.equal(inspect(f).can_release,false);assert.throws(()=>svc.simulate(f,{role:'cashier',action:'release',revision:1}),/blocked/);});
test('full payment ready verified allows simulated release only',()=>{const f=fixture('Paid');const r=inspect(f);assert.equal(r.can_release,true);assert.equal(r.records.length,2);assert.equal(r.outstanding_minor,0);const before=JSON.stringify(f);assert.equal(svc.simulate(f,{role:'cashier',action:'release',revision:1}).actual_actions_enabled,false);assert.equal(JSON.stringify(f),before);});
test('full paid without cashier verification blocks release',()=>assert.equal(inspect(fixture('Paid',false)).can_release,false));
test('full paid not ready blocks release',()=>assert.equal(inspect(fixture('Paid',true,'Preparing')).can_release,false));
test('ready without prepared timestamp blocks release',()=>{const f=fixture('Paid');f.order.inventory_prepared_at=null;assert.equal(inspect(f).can_release,false);});
test('wrong staff role blocked',()=>{assert.throws(()=>svc.inspect(fixture(),'customer'),/role/);assert.throws(()=>svc.simulate(fixture('Paid'),{role:'inventory_staff',action:'release',revision:1}),/blocked/);});
test('stale revision rejected',()=>assert.throws(()=>svc.simulate(fixture('Paid'),{role:'cashier',action:'release',revision:0}),/Stale/));
for(const [name,mutate] of [
 ['missing ledger',f=>delete f.plan],['fake partial payment status',f=>f.captures=[]],['incorrect amount',f=>f.captures[0].amount_minor=100],['wrong currency',f=>f.captures[0].currency='USD'],['unclaimed capture',f=>f.attempts[0].claimed_at=null],['mismatched provider order',f=>f.captures[0].paypal_order_id='WRONG'],['foreign order capture',f=>f.captures[0].order_id=id(99)],['duplicate capture ID',f=>f.captures[1].paypal_capture_id=f.captures[0].paypal_capture_id],['ended reservation',f=>f.reservation.ended_at=time],['refund flag',f=>f.order.paypal_refund_id='REFUND'],['live environment',f=>f.plan.environment='live'],['mixed regular item',f=>f.order.inventory_items[0].source='regular'],['order total mismatch',f=>f.order.total_amount=7201],['legacy payment reference',f=>f.order.paypal_order_id='LEGACY'],['foreign reservation owner',f=>f.reservation.customer_id=id(99)],['cancelled order',f=>f.order.status='Cancelled'],['already released',f=>f.order.cashier_released_at=time],['missing deposit with balance',f=>{f.captures.shift();f.attempts.shift();}],['wrong approval reference',f=>f.order.inventory_items[0].approved_design_id=id(99)]
])test(name+' fails closed',()=>{const f=fixture('Paid');mutate(f);assert.throws(()=>inspect(f));});
test('production and nonfixture blocked',()=>{for(const c of [{...cfg,env:{NODE_ENV:'production'}},{...cfg,env:{NODE_ENV:'test',VERCEL:'1'}},{...cfg,fixtureOnly:false},{...cfg,localRequest:false}])assert.throws(()=>createBulkStaffFixture(c),/disabled/);});
test('cashier UI partial balance and separate payment record',()=>{const r=view.display(inspect(fixture()),'cashier');assert.equal(r.paid,'PHP 3700.00');assert.equal(r.remaining,'PHP 3500.00');assert.equal(r.records.length,1);assert.equal(r.release_eligible,false);assert.equal(r.actual_actions_enabled,false);});
test('cashier UI fully paid shows two records',()=>{const r=view.display(inspect(fixture('Paid')),'cashier');assert.equal(r.records.length,2);assert.equal(r.remaining,'PHP 0.00');assert.equal(r.release_eligible,true);assert.equal(r.actual_actions_enabled,false);});
test('inventory UI preparation eligibility and no release action',()=>{const r=view.display(inspect(fixture('Partially Paid',true,'Queued')),'inventory_staff');assert.equal(r.preparation_eligible,true);assert.equal(r.release_eligible,false);});
test('UI rejects inconsistent ledger',()=>{const x=inspect(fixture());x.outstanding_minor=0;assert.equal(view.display(x,'cashier'),null);});
test('UI refuses production or nonfixture payload',()=>{const x=inspect(fixture('Paid'));assert.equal(view.display({...x,environment:'live'},'cashier'),null);assert.equal(view.display({...x,fixture_only:false},'cashier'),null);});
test('mirrored UI files are identical',()=>{const f='shared/js/jcn-studio-v2-bulk-staff-view.js';assert.equal(fs.readFileSync(path.join(__dirname,'..',f),'utf8'),fs.readFileSync(path.join(__dirname,'../public',f),'utf8'));});
