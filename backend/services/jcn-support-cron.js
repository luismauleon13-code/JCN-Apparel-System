"use strict";
const {timingSafeEqual} = require('node:crypto');
const MAIN = 'https://wxnhqntrydzzwzwrqghk.supabase.co';

function createSupportCronHandler({getRuntime, supabase, env = process.env}) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const send = (status, code) => res.status(status).json({success: status < 400, code});
    if (req.method !== 'GET') { res.set('Allow', 'GET'); return send(405, 'METHOD_NOT_ALLOWED'); }
    const secret = env.CRON_SECRET;
    const supplied = req.headers?.authorization;
    if (typeof secret !== 'string' || !/^[\x21-\x7e]{32,256}$/.test(secret) || typeof supplied !== 'string' ||
        Buffer.byteLength(supplied) !== Buffer.byteLength(`Bearer ${secret}`) ||
        !timingSafeEqual(Buffer.from(supplied), Buffer.from(`Bearer ${secret}`))) return send(401, 'UNAUTHORIZED');
    const production = env.VERCEL === '1' && env.VERCEL_ENV === 'production' && env.NODE_ENV === 'production';
    if (!production || env.JCN_SMART_SUPPORT_CRON_ENABLED !== 'true' || env.JCN_SMART_SUPPORT_API_ENABLED !== 'true' ||
        env.JCN_SMART_SUPPORT_RUNTIME_ENABLED !== 'true' || String(env.SUPABASE_URL).replace(/\/$/, '') !== MAIN ||
        String(supabase?.supabaseUrl).replace(/\/$/, '') !== MAIN) return send(503, 'WORKER_DISABLED');
    try {
      // Read the master switch before invoking any scheduler RPC.
      const {data, error} = await supabase.from('jcn_support_settings').select('enabled').eq('id', 1)
        .maybeSingle().abortSignal(AbortSignal.timeout(5000));
      if (error || !data || typeof data.enabled !== 'boolean') return send(503, 'SETTINGS_UNAVAILABLE');
      if (!data.enabled) return send(200, 'SUPPORT_DISABLED');
      const runtime = getRuntime();
      if (!runtime?.enabled) return send(503, 'WORKER_DISABLED');
      // The scheduler uses the existing database lease across all instances.
      // Await completion: serverless execution may stop after the response.
      const result = await runtime.runOnce();
      if (['FAILED', 'PARTIAL', 'LEASE_LOST'].includes(result?.status)) return send(503, 'WORKER_UNAVAILABLE');
      if (!['COMPLETE', 'ALREADY_RUNNING', 'DISABLED', 'SKIPPED'].includes(result?.status)) return send(503, 'WORKER_UNAVAILABLE');
      const status = result.status;
      return send(200, status);
    } catch { return send(503, 'WORKER_UNAVAILABLE'); }
  };
}
module.exports = {createSupportCronHandler};
