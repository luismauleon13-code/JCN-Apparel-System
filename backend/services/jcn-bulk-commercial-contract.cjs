'use strict';
// Commercial candidate: all amounts are integer PHP centavos from a persisted server plan.
const {createHash}=require('node:crypto');
const POLICY='bulk-full-price-v1';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail=()=>new Error('Commercial bulk payment requires reconciliation. Do not pay again.');
function requireMinor(n,min=0){if(!Number.isSafeInteger(n)||n<min)throw fail();return n;}
function quote(subtotal,shipping){
 requireMinor(subtotal,2);requireMinor(shipping);const total=requireMinor(subtotal+shipping,2);
 const balance=Math.floor(subtotal/2),initial=total-balance;
 return Object.freeze({pricing_policy:POLICY,subtotal_minor:subtotal,shipping_minor:shipping,total_minor:total,initial_due_minor:initial,balance_due_minor:balance,discount_minor:0});
}
function verifyPlan(record){
 if(!record||record.pricing_policy!==POLICY)throw fail();
 const q=quote(record.subtotal_minor,record.shipping_minor);
 if(!Object.keys(q).every(k=>q[k]===record[k]))throw fail();return q;
}
function samePlan(a,b){return Object.keys(a).every(k=>a[k]===b[k]);}
function expected(q,stage){if(stage==='deposit')return q.initial_due_minor;if(stage==='balance')return q.balance_due_minor;throw fail();}
function verifyState(record,q,stage){
 if(record.expected_minor!==expected(q,stage))throw fail();
 const states=[[0,q.total_minor,'Unpaid'],[q.initial_due_minor,q.balance_due_minor,'Partially Paid'],[q.total_minor,0,'Paid']];
 if(!states.some(([a,b,s])=>record.amount_paid_minor===a&&record.outstanding_minor===b&&record.payment_status===s))throw fail();
 if(stage==='balance'&&record.amount_paid_minor<q.initial_due_minor)throw fail();return record;
}
function formatMinor(n){requireMinor(n,1);const x=BigInt(n);return `${x/100n}.${String(x%100n).padStart(2,'0')}`;}
function identity(order,stage,operation){
 if(!UUID.test(order||'')||!['deposit','balance'].includes(stage)||!['stage','create','capture'].includes(operation))throw fail();
 const h=createHash('sha256').update(`jcn-bulk-commercial-v1:${order.toLowerCase()}:${stage}:${operation}`).digest('hex');
 return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;
}
function verifyRefunds(q,captures,refunds){
 if(!Array.isArray(captures)||!Array.isArray(refunds)||!captures.length||captures.length>2||refunds.length!==captures.length)throw fail();
 const seenStages=new Set(),seenCaptures=new Set(),seenRefunds=new Set();let total=0;
 for(const c of captures){if(!c||!['deposit','balance'].includes(c.stage)||seenStages.has(c.stage)||typeof c.capture_id!=='string'||!c.capture_id||seenCaptures.has(c.capture_id)||c.amount_minor!==expected(q,c.stage)||c.currency!=='PHP')throw fail();seenStages.add(c.stage);seenCaptures.add(c.capture_id);
  const r=refunds.find(x=>x?.stage===c.stage);if(!r||r.capture_id!==c.capture_id||typeof r.refund_id!=='string'||!r.refund_id||seenRefunds.has(r.refund_id)||r.amount_minor!==c.amount_minor||r.currency!=='PHP'||r.status!=='COMPLETED')throw fail();seenRefunds.add(r.refund_id);total+=r.amount_minor;
 }
 if(!seenStages.has('deposit'))throw fail();return requireMinor(total,1);
}
module.exports={POLICY,quote,verifyPlan,samePlan,expected,verifyState,formatMinor,identity,verifyRefunds};
