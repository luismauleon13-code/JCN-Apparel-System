"use strict";
// Step 11F: sandbox fixture only. Never mount as an actual staff endpoint.
const {planSummary} = require('./jcn-studio-v2-bulk-payment');
const ref = /^[A-Za-z0-9_-]{1,64}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const date = x => typeof x === 'string' && Number.isFinite(Date.parse(x));
const fail = message => { throw Error(message); };
const minor = x => { if (!/^\d+$/.test(String(x)) || !Number.isSafeInteger(Number(x))) fail('Invalid minor amount'); return Number(x); };
const peso = x => { if (!/^\d+(?:\.\d{1,2})?$/.test(String(x))) fail('Invalid peso amount'); const [a,b='']=String(x).split('.'); return minor(BigInt(a)*100n+BigInt(b.padEnd(2,'0'))); };
const validId = x => typeof x === 'string' && uuid.test(x);
const ready = x => ['ready','ready to ship','prepared'].includes(String(x||'').toLowerCase());
function inspect({order:o,plan:p,reservation:r,captures,attempts}) {
  if (!o || !p || !r || !Array.isArray(captures) || !Array.isArray(attempts)) fail('Missing server fixture ledger');
  if (![o.id,o.user_id,o.checkout_request_id].every(validId) || p.order_id!==o.id || r.order_id!==o.id || r.customer_id!==o.user_id || r.request_id!==o.checkout_request_id || r.ended_at!==null || !date(o.stock_reserved_at)) fail('Reservation or ownership mismatch');
  if (o.payment_method!=='PayPal' || !['Pending Payment','Pending','Processing','Preparing','To Ship'].includes(o.status) || o.paypal_refund_id || o.paypal_order_id || o.paypal_capture_id || ![null,'sandbox'].includes(o.paypal_environment) || o.cashier_released_at) fail('Order not eligible for mock preparation');
  const s=planSummary(p);
  if (peso(o.subtotal)!==s.subtotal_minor || peso(o.delivery_fee)!==s.shipping_minor || peso(o.total_amount)!==s.total_minor || o.payment_status!==s.payment_status) fail('Order amounts or status mismatch');
  let items=o.inventory_items;
  if (typeof items==='string') items=JSON.parse(items);
  if (!Array.isArray(items)||!items.length) fail('Missing approved items');
  let qty=0,subtotal=0;const first=items[0];
  if (!validId(first?.approved_design_id)||first.approved_design_id!==o.checkout_request_id||!Number.isSafeInteger(first.approved_design_version)||first.approved_design_version<1) fail('Invalid approval');
  for(const i of items){
    if (i.source!=='studio-v2'||i.is_customized!==true||i.approved_design_id!==first.approved_design_id||i.approved_design_version!==first.approved_design_version||!validId(i.product_id)||i.product_id!==first.product_id||minor(i.quantity)<1) fail('Mixed or unapproved items');
    qty+=minor(i.quantity);subtotal+=peso(i.price)*minor(i.quantity);
  }
  if(qty!==s.quantity||subtotal!==s.subtotal_minor)fail('Approved quantity or price mismatch');
  if(captures.length>2||attempts.length>2)fail('Duplicate stage');
  const stageMap=new Map(),ids=new Set(),providerIds=new Set(),requestIds=new Set();
  for(const a of attempts){
    const due=a.stage==='deposit'?s.initial_due_minor:s.balance_due_minor;
    if(a.order_id!==o.id||!['deposit','balance'].includes(a.stage)||stageMap.has(a.stage)||!validId(a.request_id)||requestIds.has(a.request_id)||minor(a.expected_minor)!==due||!date(a.created_at)||a.paypal_order_id!=null&&(!ref.test(a.paypal_order_id)||providerIds.has(a.paypal_order_id))||a.claimed_at!=null&&(!date(a.claimed_at)||!a.paypal_order_id))fail('Invalid payment attempt');
    stageMap.set(a.stage,a);requestIds.add(a.request_id);if(a.paypal_order_id)providerIds.add(a.paypal_order_id);
  }
  const receipts=new Map();
  for(const c of captures){
    const a=stageMap.get(c.stage),due=c.stage==='deposit'?s.initial_due_minor:s.balance_due_minor;
    if(!a||c.order_id!==o.id||receipts.has(c.stage)||c.environment!=='sandbox'||c.currency!=='PHP'||c.request_id!==a.request_id||c.paypal_order_id!==a.paypal_order_id||!date(a.claimed_at)||!date(c.verified_at)||Date.parse(c.verified_at)<Date.parse(a.claimed_at)||!ref.test(String(c.paypal_capture_id||''))||ids.has(c.paypal_capture_id)||minor(c.amount_minor)!==due||minor(c.subtotal_minor)!==s.subtotal_minor||minor(c.shipping_minor)!==s.shipping_minor)fail('Invalid verified capture');
    receipts.set(c.stage,c);ids.add(c.paypal_capture_id);
  }
  if((receipts.has('balance')||stageMap.has('balance'))&&!receipts.has('deposit'))fail('Deposit proof required');
  const paid=[...receipts.values()].reduce((n,c)=>n+minor(c.amount_minor),0);
  if(paid!==s.amount_paid_minor||s.total_minor-paid!==s.outstanding_minor)fail('Capture totals mismatch');
  if(paid>0&&o.paypal_environment!=='sandbox')fail('Environment mismatch');
  const deposit=receipts.has('deposit'),fullyPaid=deposit&&receipts.has('balance')&&paid===s.total_minor;
  const processing=['Processing','Preparing','To Ship'].includes(o.status);
  const verified=date(o.cashier_verified_at);
  const records=['deposit','balance'].filter(k=>receipts.has(k)).map(k=>{const c=receipts.get(k);return {stage:k,amount_minor:minor(c.amount_minor),capture_id:c.paypal_capture_id,verified_at:c.verified_at};});
  return {...s,order_id:o.id,deposit_verified:deposit,fully_paid:fullyPaid,can_verify:deposit&&processing&&!verified,can_prepare:deposit&&processing&&verified&&['queued','preparing'].includes(String(o.inventory_preparation||'').toLowerCase()),can_release:fullyPaid&&processing&&verified&&ready(o.inventory_preparation)&&date(o.inventory_prepared_at),records,fixture_only:true,actual_actions_enabled:false};
}
function createBulkStaffFixture({env,fixtureOnly,localRequest}={}){
  if(fixtureOnly!==true||localRequest!==true||env?.NODE_ENV!=='test'||env?.VERCEL||env?.VERCEL_ENV)fail('Bulk staff fixture disabled');
  return Object.freeze({
    inspect(snapshot,role){if(!['cashier','inventory_staff','admin'].includes(role))fail('Staff role required');return inspect(snapshot);},
    simulate(snapshot,{role,action,revision}={}){
      const v=this.inspect(snapshot,role),o=snapshot.order;
      if(!Number.isSafeInteger(revision)||revision!==o.staff_fixture_revision)fail('Stale fixture revision');
      const allowed=action==='verify'&&role==='cashier'&&v.can_verify||action==='prepare'&&role==='inventory_staff'&&v.can_prepare||action==='release'&&role==='cashier'&&v.can_release;
      if(!allowed)fail('Mock action blocked');
      // No updates or network calls. The returned decision is not authorization for real actions.
      return {fixture_only:true,action,order_id:o.id,allowed:true,actual_actions_enabled:false};
    }
  });
}
module.exports={createBulkStaffFixture};
