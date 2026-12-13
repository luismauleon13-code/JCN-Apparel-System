'use strict';
// Do not add these flags to a deployed environment. This gate is for a
// separate isolated local Supabase-compatible test adapter, not main Supabase.
function assertLocalBulkMutation({env, supabase, isolatedOnly, localRequest}={}) {
  const local='http://127.0.0.1:54321';
  if (isolatedOnly!==true || localRequest!==true || env?.NODE_ENV!=='development' ||
      env.VERCEL || env.VERCEL_ENV || env.VERCEL_TARGET_ENV ||
      env.JCN_BULK_LOCAL_MUTATIONS_ENABLED!=='true' ||
      env.JCN_BULK_APPLICATION_REVIEW_ENABLED!=='true' || env.JCN_BULK_LEDGER_READ_ENABLED!=='true' ||
      env.JCN_PAYPAL_ENVIRONMENT!=='sandbox' || env.JCN_PAYPAL_CAPSTONE_TEST_MODE!=='false' ||
      env.SUPABASE_URL!==local || supabase?.supabaseUrl!==local || typeof supabase.rpc!=='function') {
    const e=Error('Isolated local bulk mutation unavailable.'); e.status=503; throw e;
  }
}
module.exports={assertLocalBulkMutation};
