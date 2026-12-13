const test = require('node:test');
const assert = require('node:assert/strict');
const {reportMoney, summarizeReport, readReportOrders} = require('../backend/services/jcn-report-money');
const paid = {id:'1', status:'Processing', payment_status:'Paid', payment_method:'PayPal', total_amount:384, subtotal:249, delivery_fee:135,
  inventory_items:[{price:249, quantity:1}], paypal_pricing_policy:'regular-paypal-one-peso-v1',paypal_discount_minor:38300,paypal_payable_minor:100,
  paypal_amount_minor:100,paypal_environment:'live',paypal_order_id:'ORDER1',paypal_capture_id:'CAP1',paypal_verified_at:'2026-12-13T01:00:00Z',paypal_started_at:'2026-12-13T00:50:00Z',paypal_capture_started_at:'2026-12-13T00:59:00Z',stock_reserved_at:'2026-12-13T00:40:00Z',checkout_request_id:'request1'};
test('regular verified PHP 1, gross 384 and discount 383',()=>{const m=reportMoney(paid);assert.equal(m.collected_minor,100);assert.equal(m.gross_minor,38400);assert.equal(m.discount_minor,38300)});
for (const [name,change] of Object.entries({wrongAmount:{paypal_amount_minor:38400},missingCapture:{paypal_capture_id:null},missingStart:{paypal_started_at:null},wrongEnv:{paypal_environment:'sandbox'},refund:{paypal_refund_id:'REF'},badDiscount:{paypal_discount_minor:0},partialPolicy:{paypal_pricing_policy:null},cancelled:{status:'Cancelled'},test:{is_capstone_test:true}})) test(name,()=>assert.equal(reportMoney({...paid,...change}).collected_minor,null));
test('historical paid PayPal not presumed gross',()=>assert.equal(reportMoney({payment_method:'PayPal',payment_status:'Paid',total_amount:384,status:'Completed'}).collected_minor,null));
test('recorded COD',()=>assert.equal(reportMoney({payment_method:'COD',payment_status:'Paid',total_amount:384,status:'Completed',cashier_verified_at:'2026-12-13T00:00:00Z'}).collected_minor,38400));
test('unpaid COD',()=>assert.equal(reportMoney({payment_method:'COD',payment_status:'Unpaid',total_amount:384,status:'Pending'}).collected_minor,0));
test('aggregate excludes cancelled, counts unresolved',()=>{const m=summarizeReport([paid,{...paid,status:'Cancelled'}, {...paid,paypal_capture_id:null}]);assert.equal(m.collected_minor,100);assert.equal(m.gross_minor,76800);assert.equal(m.review_count,1)});
test('pagination stable, all 201 rows',async()=>{const rows=Array.from({length:201},(_,i)=>({id:String(i)})); const db={from:()=>({select(){return this},order(){return this},range(a,b){return Promise.resolve({data:rows.slice(a,b+1),count:rows.length})}})};assert.equal((await readReportOrders(db)).length,201)});
