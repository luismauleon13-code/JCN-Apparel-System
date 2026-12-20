'use strict';

const { uuid } = require('./jcn-studio-v2-ai-design');

function createQuota(supabase, env) {
  const customerLimit = Number(env.JCN_STUDIO_AI_CUSTOMER_DAILY_LIMIT ?? 3);
  const globalLimit = Number(env.JCN_STUDIO_AI_GLOBAL_DAILY_LIMIT ?? 25);
  if (!Number.isInteger(customerLimit) || customerLimit < 1 || customerLimit > 100 ||
      !Number.isInteger(globalLimit) || globalLimit < 1 || globalLimit > 1000) return null;

  const mode = env.JCN_STUDIO_AI_ACCESS_MODE || 'owner';
  const owner = env.JCN_STUDIO_AI_OWNER_ID || '';
  const cap = Number(env.JCN_STUDIO_AI_OWNER_CAP ?? 1);
  const ready = mode === 'public' || (mode === 'owner' && uuid.test(owner) &&
    Number.isInteger(cap) && cap >= 1 && cap <= 10);

  async function call(action, customer, request = null, options = {}) {
    const { data, error } = await supabase.rpc('jcn_ai_meter_v2', {
      p_action: action, p_customer: customer, p_request: request,
      p_customer_limit: customerLimit, p_global_limit: globalLimit,
      p_owner: mode === 'owner' && ready ? owner : null,
      p_trial_cap: mode === 'owner' && ready ? cap : 0, p_options: options
    }).abortSignal(AbortSignal.timeout(5000));
    if (error || data == null || (action !== 'reserve' && typeof data !== 'object')) {
      throw Error('Usage verification failed.');
    }
    return data;
  }
  return {
    ready, mode, customerLimit,
    status: customer => call('status', customer),
    admin: (staff, options) => call(options ? 'configure' : 'admin', staff, null, options),
    reserve(customer, request) {
      if (!ready) return Promise.resolve('owner_restricted');
      return call('reserve', customer, request);
    },
    finish: (customer, request, outcome, micros) => call('settle', customer, request, { outcome, micros })
  };
}

module.exports = { createQuota };
