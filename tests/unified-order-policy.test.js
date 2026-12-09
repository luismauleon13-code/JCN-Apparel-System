'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const policy = require('../backend/services/unified-order-policy');

test('all custom reference forms are rejected by the regular pricing path', async () => {
  const source = fs.readFileSync(require.resolve('../server'), 'utf8').replace(/\r\n/g, '\n');
  const start = source.indexOf(
  'async function calculateVerifiedOrder('
);

const end = source.indexOf(
  '/* =========================================================\n   STUDIO V2 - VERIFIED UNIFIED CHECKOUT PREVIEW',
  start
);

assert.ok(
  start >= 0 && end > start,
  'Regular order-pricing function boundaries not found.'
);

const fn = source.slice(start, end);
  const context = {isCustomized: policy.isCustomized,
    createShippingQuote: async () => ({delivery_fee: 85}),
    supabase: {from: () => ({select: () => ({in: async () => ({data: [{id:'p',title:'Tee',price:100,colors:['White']}]})})})}};
  vm.createContext(context); vm.runInContext(fn, context);
  for (const key of policy.CUSTOM_FIELDS) {
    await assert.rejects(context.calculateVerifiedOrder({customerId:'c',items:[{product_id:'p',size:'M',color:'White',quantity:1,[key]:'forged'}]}), /design pricing verification/);
  }
  const order = await context.calculateVerifiedOrder({customerId:'c',items:[{product_id:'p',size:'M',color:'White',quantity:2,price:1,status:'Paid',approved:true}]});
  assert.equal(order.total_amount,285);
  assert.equal(order.items[0].price,100);
  assert.equal(order.items[0].status,undefined);
  assert.equal(order.items[0].approved,undefined);
});

test('PayPal charges the full verified total and refuses inconsistent legacy PHP 1 records', () => {
  assert.equal(policy.verifiedPayableTotal({subtotal:200,delivery_fee:85,total_amount:285}),'285.00');
  assert.throws(() => policy.verifiedPayableTotal({subtotal:200,delivery_fee:85,total_amount:1}), /reconciliation/);
  for (const total of [null, '', 'bad', -1, 1.001, Infinity]) {
    assert.throws(() => policy.verifiedPayableTotal({subtotal:total,delivery_fee:0,total_amount:total}));
  }
  assert.throws(() => policy.verifiedPayableTotal({subtotal:200,delivery_fee:85,total_amount:285,payment_plan:'deposit'}), /deposit/);
});

test('bulk starts at ten custom pieces and COD is rejected', () => {
  const item={price:100,quantity:9,is_customized:true};
  const single=policy.paymentPlan({items:[item],deliveryFee:85,paymentMethod:'PayPal'});
  assert.equal(single.bulk,false); assert.equal(single.amount_due_now,985);
  assert.throws(() => policy.paymentPlan({items:[{...item,quantity:10}],deliveryFee:85,paymentMethod:'COD',bulkPolicy:'whole-order-half'}), /COD/);
  assert.equal(policy.paymentPlan({items:[{...item,quantity:10}],deliveryFee:85,paymentMethod:'PayPal'}).amount_due_now,585);
  assert.throws(() => policy.paymentPlan({items:[{...item,quantity:10}],deliveryFee:85,paymentMethod:'PayPal',bulkPolicy:'unconfirmed'}), /confirmed/);
});

test('both proposed mixed-cart policies are cent-exact and never report partial payments as Paid', () => {
  const input={items:[{price:100.01,quantity:11,is_customized:true},{price:200,quantity:2}],deliveryFee:85,paymentMethod:'PayPal'};
  const custom=policy.paymentPlan({...input,bulkPolicy:'custom-items-half'});
  assert.equal(custom.total_approved_amount,1585.11);
  assert.equal(custom.required_downpayment,550.06);
  assert.equal(custom.amount_due_now,1035.06);
  assert.equal(custom.balance_after_initial_payment,550.05);
  assert.equal(custom.outstanding_balance,1585.11);
  assert.equal(custom.payment_status,'Unpaid');
  const whole=policy.paymentPlan({...input,bulkPolicy:'whole-order-half'});
  assert.equal(whole.amount_due_now,792.56);
  assert.equal(whole.balance_after_initial_payment,792.55);
});

test('cashier balance guard rejects incomplete, invalid and mislabeled payments', () => {
  assert.equal(policy.releaseBalanceSatisfied({payment_status:'Paid',total_amount:100}),true);
  for (const row of [
    {payment_status:'Partially Paid',amount_paid:50,outstanding_balance:50},
    {payment_status:'Paid',amount_paid:50,outstanding_balance:50},
    {payment_status:'Paid',amount_paid:100,outstanding_balance:'bad'},
    {payment_status:'Paid',amount_paid:99,outstanding_balance:0}
  ]) assert.equal(policy.releaseBalanceSatisfied({total_amount:100,...row}),false);
  assert.equal(policy.releaseBalanceSatisfied({payment_status:'Paid',total_amount:100,amount_paid:100,outstanding_balance:0}),true);
});
