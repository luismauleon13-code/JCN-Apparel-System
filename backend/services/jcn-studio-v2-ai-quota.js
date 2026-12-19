'use strict';

function createQuota(supabase, env) {
  const customerLimit = Number(env.JCN_STUDIO_AI_CUSTOMER_DAILY_LIMIT ?? 3);
  const globalLimit = Number(env.JCN_STUDIO_AI_GLOBAL_DAILY_LIMIT ?? 25);
  if (!Number.isSafeInteger(customerLimit) || customerLimit < 1 || customerLimit > 100 ||
      !Number.isSafeInteger(globalLimit) || globalLimit < 1 || globalLimit > 1000) return null;

  async function call(name, args) {
    const { data, error } = await supabase.rpc(name, args).abortSignal(AbortSignal.timeout(5000));
    if (error) throw Error('Usage verification failed.');
    return data;
  }
  return {
    reserve(customerId, requestId) {
      return call('jcn_ai_reserve_v1', {
        p_customer: customerId, p_request: requestId,
        p_customer_limit: customerLimit, p_global_limit: globalLimit
      });
    },
    finish(customerId, requestId) {
      return call('jcn_ai_finish_v1', { p_customer: customerId, p_request: requestId });
    }
  };
}

module.exports = { createQuota };
