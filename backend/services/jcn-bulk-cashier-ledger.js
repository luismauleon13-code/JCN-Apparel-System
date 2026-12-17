'use strict';
// Cashier projection only: the existing immutable bulk plan and verified captures
// are authoritative. Never derive collected cash from orders.total_amount.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REF=/^[A-Za-z0-9_-]{1,128}$/;
const fail=()=>Error('Bulk payment ledger unavailable; do not infer collected payment.');
const minor=n=>Number.isSafeInteger(n)&&n>=0;
const amount=n=>n/100;
function parse(row){
 if(!row||!UUID.test(row.order_id||'')||!['bulk-one-peso-per-stage-v1','bulk-full-price-v1','bulk-one-peso-full-v1'].includes(row.pricing_policy)||!Array.isArray(row.captures)||!Array.isArray(row.refunds))throw fail();
 const full=row.pricing_policy==='bulk-one-peso-full-v1';
 const keys=['subtotal_minor','shipping_minor','total_minor','original_initial_minor','original_balance_minor','configured_initial_minor','configured_balance_minor','configured_discount_minor','captured_minor','refunded_minor'];
 const valid=row.ledger_valid===true&&keys.every(k=>minor(row[k]))&&row.total_minor===row.subtotal_minor+row.shipping_minor&&row.original_initial_minor===(full?row.total_minor:Math.ceil(row.subtotal_minor/2)+row.shipping_minor)&&(!full||(row.configured_initial_minor===100&&row.configured_balance_minor===0&&row.original_balance_minor===0))&&row.original_initial_minor+row.original_balance_minor===row.total_minor&&row.configured_initial_minor+row.configured_balance_minor+row.configured_discount_minor===row.total_minor&&row.refunded_minor<=row.captured_minor&&row.captures.length<=2&&row.refunds.length<=2&&row.captures.every(c=>['deposit','balance'].includes(c.stage)&&minor(c.amount_minor)&&c.amount_minor>0&&c.amount_minor===row[c.stage==='deposit'?'configured_initial_minor':'configured_balance_minor']&&c.original_stage_minor===row[c.stage==='deposit'?'original_initial_minor':'original_balance_minor']&&REF.test(c.reference||'')&&Number.isFinite(Date.parse(c.verified_at)))&&row.refunds.every(r=>['deposit','balance'].includes(r.stage)&&minor(r.amount_minor)&&r.amount_minor>0&&REF.test(r.reference||'')&&Number.isFinite(Date.parse(r.settled_at))&&row.captures.some(c=>c.stage===r.stage&&c.amount_minor===r.amount_minor))&&new Set(row.captures.map(c=>c.stage)).size===row.captures.length&&new Set(row.refunds.map(r=>r.stage)).size===row.refunds.length&&row.captures.reduce((s,c)=>s+c.amount_minor,0)===row.captured_minor&&row.refunds.reduce((s,r)=>s+r.amount_minor,0)===row.refunded_minor;
 if(!valid)return {order_id:row.order_id,order_number:row.order_number,valid:false,available:true};
 const closed=['cancelled','canceled','refunded','completed'].includes(String(row.order_status).toLowerCase())||String(row.payment_status).toLowerCase()==='refunded';
 const pendingRefund=row.refund_hold===true||row.refunded_minor>0;
 const stage= row.balance_verified||(full&&row.deposit_verified)?'settled':row.deposit_verified?'balance':'deposit';
 const settledStages=row.captures.map(c=>c.stage);
 const expectedTotal=row.configured_initial_minor+row.configured_balance_minor;
 // Order settlement is distinct from the immutable provider transaction status.
 const fullyPaid=row.payment_status==='Paid'&&!pendingRefund&&row.captured_minor===expectedTotal&&settledStages.includes('deposit')&&(row.configured_balance_minor===0||settledStages.includes('balance'));
 const orderPaymentStatus=pendingRefund?'Refund review':fullyPaid?'Paid':row.payment_status==='Partially Paid'&&settledStages.includes('deposit')&&row.captured_minor===row.configured_initial_minor&&row.captured_minor<expectedTotal?'Partially Paid':row.captures.length?'Needs review':null;
 const nextOriginal=closed||stage==='settled'?0:stage==='deposit'?row.original_initial_minor:row.original_balance_minor;
 const providerRemaining=closed?0:row.configured_initial_minor+row.configured_balance_minor-row.captured_minor;
 return {order_id:row.order_id,order_number:row.order_number,customer_name:row.customer_name,customer_email:row.customer_email,valid:true,available:true,order_payment_status:orderPaymentStatus,pricing_policy:row.pricing_policy,
  payment_option:full?'Full payment':'50% downpayment + balance',original_amount:amount(row.total_minor),merchandise_amount:amount(row.subtotal_minor),shipping_amount:amount(row.shipping_minor),original_initial_amount:amount(row.original_initial_minor),original_balance_amount:amount(row.original_balance_minor),original_next_amount:pendingRefund&&!closed?null:amount(nextOriginal),configured_initial_amount:amount(row.configured_initial_minor),configured_balance_amount:amount(row.configured_balance_minor),configured_discount_amount:amount(row.configured_discount_minor),actual_captured_amount:amount(row.captured_minor),actual_refunded_amount:amount(row.refunded_minor),actual_net_amount:amount(row.captured_minor-row.refunded_minor),provider_remaining_amount:pendingRefund&&!closed?null:amount(providerRemaining),deposit_verified:settledStages.includes('deposit'),balance_verified:settledStages.includes('balance'),refund_hold:row.refund_hold===true,
  captures:row.captures,refunds:row.refunds};
}
async function page(db,actorId,ids=null,after=null){
 if(!UUID.test(actorId||'')||(ids!==null&&(!Array.isArray(ids)||ids.length>100||ids.some(id=>!UUID.test(id))))||(after!==null&&!UUID.test(after)))throw fail();
 const {data,error}=await db.rpc('jcn_bulk_cashier_ledger_read_v1',{p_actor_id:actorId,p_order_ids:ids,p_after:after});
 if(error||!Array.isArray(data?.orders)||data.orders.length>100)throw fail();
 const rows=data.orders.map(parse);if(new Set(rows.map(r=>r.order_id)).size!==rows.length||(ids&&rows.some(r=>!ids.includes(r.order_id))))throw fail();
 return rows;
}
async function forOrders(db,actorId,orders){const ids=[...new Set(orders.map(o=>String(o.id)))];return new Map((ids.length?await page(db,actorId,ids):[]).map(r=>[r.order_id,r]));}
async function all(db,actorId){const rows=[];let after=null;for(let i=0;i<1000;i++){const batch=await page(db,actorId,null,after);if(batch.some(r=>after!==null&&r.order_id<=after))throw fail();rows.push(...batch);if(batch.length<100)return rows;after=batch[batch.length-1].order_id;}throw fail();}
function records(rows){return rows.flatMap(r=>!r.valid?[]:[...r.captures.map(c=>({id:r.order_id+':capture:'+c.stage,order_id:r.order_id,order_number:r.order_number,customer_name:r.customer_name,customer_email:r.customer_email,reference:c.reference,payment_method:'PayPal',amount:amount(c.amount_minor),original_stage_amount:amount(c.original_stage_minor),original_order_amount:r.original_amount,bulk_stage:r.pricing_policy==='bulk-one-peso-full-v1'?'full':c.stage,status:'Captured',order_payment_status:r.order_payment_status,verified_by:'PayPal',created_at:c.verified_at})),...r.refunds.map(c=>({id:r.order_id+':refund:'+c.stage,order_id:r.order_id,order_number:r.order_number,customer_name:r.customer_name,customer_email:r.customer_email,reference:c.reference,payment_method:'PayPal',amount:-amount(c.amount_minor),original_order_amount:r.original_amount,bulk_stage:r.pricing_policy==='bulk-one-peso-full-v1'?'full':c.stage,status:'Refunded',verified_by:'PayPal',created_at:c.settled_at}))]);}
function isBulkCandidate(order){let items=order?.inventory_items;try{if(typeof items==='string')items=JSON.parse(items);}catch{return false;}return Array.isArray(items)&&items.some(i=>i?.source==='studio-v2'&&i?.is_customized===true)&&items.filter(i=>i?.source==='studio-v2'&&i?.is_customized===true).reduce((n,i)=>n+(Number(i.quantity)||0),0)>=10;}
function project(order,map){const r=map.get(String(order.id));return r|| (isBulkCandidate(order)?{valid:false,available:false,order_id:order.id}:null);}
module.exports={forOrders,all,records,project,isBulkCandidate};
