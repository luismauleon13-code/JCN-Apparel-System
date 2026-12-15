'use strict';

const MAIN = 'https://wxnhqntrydzzwzwrqghk.supabase.co';
const origin = value => String(value || '').trim().replace(/\/+$/, '');
const loopback = value => value === '127.0.0.1' || value === '::1';
const hostedKeys = ['VERCEL','VERCEL_ENV','VERCEL_TARGET_ENV','VERCEL_URL','AWS_LAMBDA_FUNCTION_NAME'];
function mainLocalAllowed(env, supabase, runtime, address) {
  return !!(env && runtime && runtime.enabled === true && typeof runtime.runOnce === 'function' &&
    env.NODE_ENV === 'development' && env.JCN_STUDIO_V2_REVIEW_ENV === 'normal-local' &&
    env.JCN_SMART_SUPPORT_API_ENABLED === 'true' && env.JCN_SMART_SUPPORT_RUNTIME_ENABLED === 'true' &&
    env.JCN_SMART_SUPPORT_MAIN_LOCAL_SCHEDULER_ENABLED === 'true' &&
    env.JCN_SMART_SUPPORT_LOCAL_SCHEDULER_ENABLED !== 'true' &&
    hostedKeys.every(k => !env[k]) && address && loopback(address.address) && [5000, 5500].includes(address.port) &&
    origin(env.SUPABASE_URL) === MAIN && origin(env.JCN_STUDIO_V2_MAIN_SUPABASE_URL) === MAIN &&
    supabase && origin(supabase.supabaseUrl) === MAIN);
}
function attachMainLocalSupport({server, supabase, runtime, env = process.env,
  signals = process, createRunner, log = console.log}) {
  if (env.JCN_SMART_SUPPORT_MAIN_LOCAL_SCHEDULER_ENABLED !== 'true') return;
  let runner, stopping = false;
  const allowed = () => mainLocalAllowed(env,supabase,runtime,server.address());
  function start() {
    if (runner || stopping) return;
    if (!allowed()) { log('BLOCKED: Main-local Smart Support scheduler guard.'); return; }
    const factory = createRunner || require('./jcn-support-local-runner').createLocalSupportRunner;
    runner = factory({env:{...env,JCN_SMART_SUPPORT_LOCAL_SCHEDULER_ENABLED:'true'},
      host:server.address().address, intervalMs:5000, maxRetryMs:60000,
      runOnce:async()=>{
        if (!allowed()) throw new Error('Main-local scheduler guard changed');
        return runtime.runOnce();
      }});
    if (runner.start() !== true) { runner = null; log('BLOCKED: Main-local worker did not start.'); return; }
    log(`PASS: MAIN-LOCAL SMART SUPPORT WORKER READY (port ${server.address().port}).`);
    log('Master switch is separate; enable only for controlled testing.');
    server.once('close',()=>{void shutdown(false);});
    signals.once('SIGINT', onSignal);
    signals.once('SIGTERM', onSignal);
  }
  function onSignal(){void shutdown(true);}
  async function shutdown(closeServer){
    if(stopping) return;
    stopping=true;
    signals.removeListener('SIGINT',onSignal);
    signals.removeListener('SIGTERM',onSignal);
    try { if(runner) await runner.stop(); }
    catch { log('Main-local worker shutdown error.'); }
    finally { if(closeServer && server.listening) server.close(); }
  }
  if(server.listening) start(); else server.once('listening',start);
}
module.exports = {mainLocalAllowed,attachMainLocalSupport};
