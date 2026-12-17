'use strict';
const path = require('node:path');

function configure(enabled = false) {
  require('dotenv').config({path: process.env.JCN_ENV_FILE || path.join(__dirname,'../.env'), quiet:true});
  const e = process.env;
  if (e.VERCEL || e.VERCEL_ENV || e.VERCEL_TARGET_ENV || e.NODE_TLS_REJECT_UNAUTHORIZED === '0' ||
      e.SUPABASE_URL !== 'https://wxnhqntrydzzwzwrqghk.supabase.co') throw Error('MAIN local configuration required.');
  if (e.JCN_BULK_AUTHORIZED_TEST_ORDER_ID) throw Error('Remove obsolete JCN_BULK_AUTHORIZED_TEST_ORDER_ID from the selected configuration.');
  Object.assign(e, {
    NODE_ENV:'development', PORT:'5000', JCN_STUDIO_V2_REVIEW_ENV:'normal-local',
    JCN_STUDIO_V2_MAIN_SUPABASE_URL:e.SUPABASE_URL, JCN_STUDIO_V2_NORMAL_LOCAL_ENABLED:'true',
    JCN_STAGING_LOCAL_ONLY:'false', JCN_BULK_PREPAYMENT_ENABLED:'true',
    JCN_CAPSTONE_DEMO_CHECKOUT_ENABLED:'false', JCN_PAYPAL_CAPSTONE_TEST_MODE:'false',
    JCN_PAYPAL_ENVIRONMENT:'live', JCN_PAYPAL_CHECKOUT_MODE:'verified',
    JCN_REGULAR_PAYPAL_RETURN_ORIGIN:'http://localhost:5500'
  });
  for (const key of ['JCN_BULK_LIVE_ENABLED','JCN_BULK_ONE_PESO_OWNER_APPROVED','JCN_BULK_COMMERCIAL_PROMOTION_ENABLED',
    'JCN_BULK_COMMERCIAL_FULL_PAYMENT_ENABLED','JCN_BULK_DEPOSIT_RELEASE_ENABLED','JCN_BULK_STAFF_RELEASE_ENABLED',
    'JCN_BULK_REFUND_ENABLED','JCN_BULK_LOGISTICS_ENABLED']) e[key] = String(enabled);
  // Same Live application and payee already used by regular PayPal. No credential generation.
  e.JCN_BULK_PAYPAL_MERCHANT_ID ||= e.JCN_REGULAR_PAYPAL_MERCHANT_ID;
  return e;
}

async function main() {
  const enabled = process.argv.includes('--enable-commercial');
  configure(enabled);
  await require('./jcn-commercial-readiness.cjs').check({active:enabled});
  if (process.argv.includes('--check')) return;
  console.log('Go Live: http://localhost:5500 | Express API: 127.0.0.1:5000');
  require('../server.js');
}
if (require.main === module) main().catch(error => {console.error(error.message); process.exitCode=1;});
module.exports = {configure};
