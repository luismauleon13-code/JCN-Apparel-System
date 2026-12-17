'use strict';
// Read-only configuration/catalog checks. No provider calls, order creation or live mutation.
const fs = require('node:fs');
const path = require('node:path');
const tls = require('node:tls');
const {spawnSync} = require('node:child_process');
const root = path.resolve(__dirname,'..');
const files = ['server.js','backend/services/jcn-bulk-logistics.cjs','backend/services/jcn-bulk-workflow-db.cjs',
  'backend/services/jcn-bulk-wiring-preview.js','backend/services/jcn-bulk-trusted-execution.cjs',
  'backend/services/jcn-bulk-live-transport.cjs','backend/services/jcn-bulk-payment-entrypoints.js',
  'backend/services/jcn-bulk-execution-mount.js','backend/services/jcn-report-money.js','backend/routes/inventory.js',
  'customer/js/customer-orders.js','admin/js/reports.js','public/admin/js/reports.js',
  'scripts/jcn-commercial-local.cjs','scripts/jcn-commercial-readiness.cjs','backend/services/jcn-production-origin.cjs'];

function sources() {
  for (const file of files) {
    const result = spawnSync(process.execPath,['--check',path.join(root,file)],{encoding:'utf8'});
    if (result.status !== 0) throw Error('Syntax check failed: '+file+'\n'+result.stderr);
  }
  if (!fs.readFileSync(path.join(root,'customer/js/customer-orders.js')).equals(fs.readFileSync(path.join(root,'public/customer/js/customer-orders.js')))) throw Error('Customer source/public mismatch.');
  const settings = JSON.parse(fs.readFileSync(path.join(root,'.vscode/settings.json'),'utf8'));
  if (settings['liveServer.settings.port'] !== 5500 || settings['liveServer.settings.host'] !== '127.0.0.1' ||
      settings['liveServer.settings.proxy']?.proxyUri !== 'http://127.0.0.1:5000/api' ||
      settings['liveServer.settings.proxy']?.baseUri !== '/api' || settings['liveServer.settings.proxy']?.enable !== true) throw Error('Go Live API proxy mismatch.');
  console.log('Source syntax, customer public copy and Go Live proxy: PASS');
}

async function permissions(env) {
  const {Client} = require('pg'), host = 'aws-1-ap-northeast-1.pooler.supabase.com';
  const ca = require('../backend/services/jcn-production-origin.cjs').certificate(env,fs.readFileSync);
  if (!ca.includes('-----BEGIN CERTIFICATE-----')) throw Error('Invalid database CA certificate.');
  const scopes = [
    ['checkout','jcn_bulk_checkout_caller_v1','JCN_BULK_CHECKOUT_DB_PASSWORD',[
      'jcn_order_private.bulk_checkout_gateway_v1(uuid,uuid,integer,uuid,jsonb,jsonb,jsonb)',
      'jcn_order_private.bulk_customer_summary_gateway_v1(uuid,uuid)',
      'jcn_order_private.bulk_commercial_readiness_gateway_v1()']],
    ['staff','jcn_bulk_staff_caller_v1','JCN_BULK_STAFF_DB_PASSWORD',[
      'jcn_order_private.bulk_staff_gateway_v1(uuid,uuid,text,integer,text,jsonb)',
      'jcn_order_private.bulk_logistics_gateway_v1(uuid,uuid,text,text,text,jsonb)']],
    ['payment','jcn_bulk_payment_executor_v1','JCN_BULK_DB_PASSWORD',[
      'public.jcn_bulk_bridge_deposit_v1(uuid,uuid,text,uuid,text,text,bigint,text)',
      'public.jcn_bulk_bridge_balance_v1(uuid,uuid,text,uuid,text,text,bigint,text)',
      'public.jcn_bulk_bridge_owned_attempt_v1(uuid,uuid,text)',
      'jcn_order_private.bulk_refund_payment_gateway_v1(uuid,uuid,text,text,text,text,text,bigint,text)']]
  ];
  for (const [scope,role,password,functions] of scopes) {
    const login = 'jcn_bulk_'+scope+'_login_v1';
    const client = new Client({host,port:5432,database:'postgres',user:login+'.wxnhqntrydzzwzwrqghk',password:env[password],
      ssl:{ca,rejectUnauthorized:true,servername:host,checkServerIdentity:(_h,cert)=>tls.checkServerIdentity(host,cert)},
      connectionTimeoutMillis:12000,query_timeout:15000,application_name:'jcn-commercial-readonly'});
    client.on('error',()=>{});
    try {
      await client.connect(); await client.query('BEGIN READ ONLY');
      await client.query("SET LOCAL statement_timeout='12s'");
      await client.query('SET LOCAL ROLE '+role);
      const identity = (await client.query('SELECT session_user::text login,current_user::text role,current_database() db')).rows[0];
      if (identity?.login !== login || identity.role !== role || identity.db !== 'postgres') throw Error('identity');
      const allowed = (await client.query("SELECT bool_and(has_function_privilege(current_user,f,'EXECUTE')) ok FROM unnest($1::text[]) f",[functions])).rows[0];
      if (allowed?.ok !== true) throw Error('permissions');
      if (scope !== 'payment') {
        const raw = (await client.query("SELECT has_any_column_privilege(current_user,'public.orders','SELECT,INSERT,UPDATE') raw, pg_has_role(session_user,'jcn_bulk_staff_executor_v1','MEMBER') staff_executor,pg_has_role(session_user,'jcn_bulk_checkout_executor_v1','MEMBER') checkout_executor")).rows[0];
        if (raw.raw || raw.staff_executor || raw.checkout_executor) throw Error('raw access');
      }
      await client.query('ROLLBACK');
      console.log('Dedicated '+scope+' TLS login and scoped permissions: PASS');
    } catch { throw Error('Dedicated '+scope+' readiness failed. Verify credentials, CA and installed SQL; no payment was attempted.'); }
    finally { await client.end().catch(()=>{}); }
  }
}

async function check({sourceOnly=false,active=false,productionProbe=false}={}) {
  sources();
  if (sourceOnly) return;
  const e = process.env;
  if (productionProbe) {
    // Read-only probe executed locally using Vercel Production configuration. Never starts a server.
    if(e.VERCEL_ENV && e.VERCEL_ENV!=='production') throw Error('Production environment only.');
    Object.assign(e,{NODE_ENV:'production',VERCEL:'1',VERCEL_ENV:'production',VERCEL_TARGET_ENV:'production'});
    if(!require('../backend/services/jcn-production-origin.cjs').production(e))throw Error('Production environment or canonical origin mismatch.');
    if(!['JCN_BULK_PREPAYMENT_ENABLED','JCN_BULK_LIVE_ENABLED','JCN_BULK_ONE_PESO_OWNER_APPROVED','JCN_BULK_COMMERCIAL_PROMOTION_ENABLED','JCN_BULK_COMMERCIAL_FULL_PAYMENT_ENABLED','JCN_BULK_DEPOSIT_RELEASE_ENABLED','JCN_BULK_STAFF_RELEASE_ENABLED','JCN_BULK_REFUND_ENABLED','JCN_BULK_LOGISTICS_ENABLED','JCN_MAIN_VARIANT_EXACT_ENABLED','JCN_STUDIO_V2_PAYPAL_ENABLED','JCN_STUDIO_V2_PAYPAL_GLOBAL_ACCOUNTS_ENABLED','JCN_STUDIO_V2_PAYPAL_ONE_PESO_ENABLED','JCN_STUDIO_V2_PAYPAL_ONE_PESO_OWNER_APPROVED'].every(k=>e[k]==='true'))throw Error('Production release flags are incomplete.');
    if(!/^[A-Za-z0-9_-]{1,64}$/.test(e.JCN_STUDIO_V2_PAYPAL_MERCHANT_ID||''))throw Error('Customized PayPal merchant ID missing.');
    active=true;
  }
  const required = ['JCN_BULK_DB_PASSWORD','JCN_BULK_CHECKOUT_DB_PASSWORD','JCN_BULK_STAFF_DB_PASSWORD',productionProbe?'JCN_BULK_DB_CA_BASE64':'JCN_BULK_DB_CA_PATH',
    'JCN_BULK_PAYPAL_MERCHANT_ID','PAYPAL_CLIENT_ID','PAYPAL_CLIENT_SECRET','AFTERSHIP_API_KEY','JWT_SECRET','SUPABASE_SERVICE_ROLE_KEY'];
  const missing = required.filter(k=>!e[k]);
  if (missing.length) throw Error('Missing existing configuration: '+missing.join(', ')+'. Supply values locally; do not paste secrets into chat.');
  if (!productionProbe && e.PORT !== '5000') throw Error('Express must use port 5000 when Go Live owns 5500.');
  require('../backend/services/jcn-studio-v2-environment').checkReviewEnvironment(e);
  require('../backend/services/jcn-legacy-paypal-pause').assertRegularPayPalReady(e);
  await permissions(e);
  const config = await require('../backend/services/jcn-bulk-workflow-db.cjs').createWorkflowDb({env:e,mode:'summary'})
    .invoke('bulk_commercial_readiness',{});
  if (config.integration_version !== 'B7.14' || config.environment !== 'live' || config.currency !== 'PHP' ||
    config.prepayment_enabled !== true || config.single_order_restriction !== false ||
    ['activation_enabled','commercial_promotion_enabled','commercial_full_payment_enabled'].some(k=>config[k] !== active)) throw Error('Backend/database activation mismatch. Run the matching SQL first.');
  if (active && !require('../backend/services/jcn-bulk-logistics.cjs').enabled(e)) throw Error('Backend logistics flags mismatch.');
  console.log('MAIN activation flags: '+(active?'ON':'OFF')+'; configuration readiness PASS. Actual PayPal and J&T browser verification is still required.');
}
if (require.main === module) check({sourceOnly:process.argv.includes('--source-only'),productionProbe:process.argv.includes('--production-probe')}).catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports = {check};
