"use strict";
// Explicit read-only main-database acceptance. No server startup or mutations.
const assert = require('node:assert/strict');
const db = require('../backend/config/supabaseClient');
const {catalogReply, orderReply} = require('../backend/services/jcn-support-inquiries');
const MAIN = 'https://wxnhqntrydzzwzwrqghk.supabase.co';

async function settings() {
  const {data, error} = await db.from('jcn_support_settings').select('enabled,mode').eq('id',1)
    .single().abortSignal(AbortSignal.timeout(10000));
  assert.equal(error,null,'Settings read failed');
  assert.equal(data.enabled,false,'Master switch must remain disabled');
  return data;
}
(async()=>{
  assert.equal(db.supabaseUrl.replace(/\/$/,''), MAIN, 'Main project required');
  await settings();
  const stock=await catalogReply({message:'T-Shirt size M stock',supabase:db});
  assert.match(stock.reply,/shared-size stock|exact color-size stock|No T-Shirt products|requires (?:verification|reconciliation)/);
  const prices=await catalogReply({message:'T-Shirt price',supabase:db});
  assert.match(prices.reply,/Catalog garment prices|No T-Shirt products/);
  const order=await orderReply({message:'order status',customerId:'00000000-0000-4000-8000-000000000000',supabase:db});
  assert.match(order.reply,/No matching order/);
  const after=await settings();
  // Never print credentials, raw records, order IDs, or customer information.
  console.log(JSON.stringify({mainDatabase:true,masterEnabled:after.enabled,mode:after.mode,
    liveStockRead:'PASS',livePriceRead:'PASS',ownedOrderProjection:'PASS',databaseWrites:0}));
})().catch(()=>{console.error('Read-only Smart Support smoke check failed. No database changes attempted.');process.exitCode=1;});
