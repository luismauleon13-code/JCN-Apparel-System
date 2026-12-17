'use strict';
const fs=require('node:fs');
const tls=require('node:tls');
const MAIN='https://wxnhqntrydzzwzwrqghk.supabase.co';
const HOST='aws-1-ap-northeast-1.pooler.supabase.com';
const LOGIN='jcn_bulk_payment_login_v1', EXECUTOR='jcn_bulk_payment_executor_v1';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REF=/^[A-Za-z0-9_-]{1,64}$/;
const ERROR='Dedicated bulk database operation unavailable; reconcile before retrying.';
const fail=()=>new Error(ERROR);
const keys=(o,a)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join('|')===a.slice().sort().join('|');
const SQL=Object.freeze({deposit:'SELECT public.jcn_bulk_bridge_deposit_v1($1::uuid,$2::uuid,$3::text,$4::uuid,$5::text,$6::text,$7::bigint,$8::text) AS data',balance:'SELECT public.jcn_bulk_bridge_balance_v1($1::uuid,$2::uuid,$3::text,$4::uuid,$5::text,$6::text,$7::bigint,$8::text) AS data',owned:'SELECT public.jcn_bulk_bridge_owned_attempt_v1($1::uuid,$2::uuid,$3::text) AS data'});
function params(name,a){
 if(name==='bulk_refund_stage'){
  if(!a||!UUID.test(a.p_order_id||'')||!UUID.test(a.p_actor_id||'')||!['deposit','balance'].includes(a.p_stage)||!/^[0-9a-f]{32}$/.test(a.p_request_id||''))throw fail();
  const fields={read:[],claim:[],bind:['p_refund_id'],settle:['p_refund_id','p_capture_id','p_amount_minor','p_currency']};
  if(!Object.hasOwn(fields,a.p_action)||!keys(a,['p_order_id','p_actor_id','p_action','p_stage','p_request_id',...fields[a.p_action]]))throw fail();
  if(fields[a.p_action].includes('p_refund_id')&&!REF.test(a.p_refund_id||''))throw fail();
  if(a.p_action==='settle'&&(!REF.test(a.p_capture_id||'')||a.p_amount_minor!==100||a.p_currency!=='PHP'))throw fail();
  return ['SELECT jcn_order_private.bulk_refund_payment_gateway_v1($1::uuid,$2::uuid,$3::text,$4::text,$5::text,$6::text,$7::text,$8::bigint,$9::text) AS data',[a.p_order_id,a.p_actor_id,a.p_action,a.p_stage,a.p_request_id,a.p_refund_id??null,a.p_capture_id??null,a.p_amount_minor??null,a.p_currency??null]];
 }

 if(!a||!UUID.test(a.p_order_id||'')||!UUID.test(a.p_customer_id||''))throw fail();
 if(name==='jcn_bulk_bridge_owned_attempt_v1'){
  if(!keys(a,['p_order_id','p_customer_id','p_stage'])||!['deposit','balance'].includes(a.p_stage))throw fail();
  return [SQL.owned,[a.p_order_id,a.p_customer_id,a.p_stage]];
 }
 const stage=name==='jcn_bulk_bridge_deposit_v1'?'deposit':name==='jcn_bulk_bridge_balance_v1'?'balance':null;
 if(!stage||!UUID.test(a.p_request_id||''))throw fail();
 const extra={'prepare':[],'claim-create':[],'bind':['p_paypal_id'],'claim':['p_paypal_id'],'settle':['p_paypal_id','p_capture_id','p_amount_minor','p_currency']};
 if(!Object.hasOwn(extra,a.p_action)||!keys(a,['p_order_id','p_customer_id','p_action','p_request_id',...extra[a.p_action]]))throw fail();
 if(extra[a.p_action].includes('p_paypal_id')&&!REF.test(a.p_paypal_id||''))throw fail();
 if(a.p_action==='settle'&&(!REF.test(a.p_capture_id||'')||a.p_amount_minor!==100||a.p_currency!=='PHP'))throw fail();
 return [SQL[stage],[a.p_order_id,a.p_customer_id,a.p_action,a.p_request_id,a.p_paypal_id??null,a.p_capture_id??null,a.p_amount_minor??null,a.p_currency??null]];
}
function createDedicatedDb({env=process.env,Client,readFile=fs.readFileSync}={}){
 const safe=()=>{if(!require('./jcn-production-origin.cjs').environment(env)||env.NODE_TLS_REJECT_UNAUTHORIZED==='0')throw fail();};
 const gate=()=>{safe();if(env.SUPABASE_URL!==MAIN||env.JCN_STUDIO_V2_MAIN_SUPABASE_URL!==MAIN||env.JCN_BULK_LIVE_ENABLED!=='true'||env.JCN_BULK_ONE_PESO_OWNER_APPROVED!=='true')throw fail();};
 async function tx(readonly,work){
  safe();if(!readonly)gate();if(!env.JCN_BULK_DB_PASSWORD)throw fail();
  let client,connected=false,begun=false;
  try{
   const ca=require('./jcn-production-origin.cjs').certificate(env,readFile);if(typeof ca!=='string'||!ca.includes('-----BEGIN CERTIFICATE-----'))throw fail();
   const C=Client||require('pg').Client;
   client=new C({host:HOST,port:5432,database:'postgres',user:LOGIN+'.wxnhqntrydzzwzwrqghk',password:env.JCN_BULK_DB_PASSWORD,ssl:{ca,rejectUnauthorized:true,servername:HOST,checkServerIdentity:(_h,cert)=>tls.checkServerIdentity(HOST,cert)},sslnegotiation:'postgres',connectionTimeoutMillis:12000,query_timeout:20000,application_name:'jcn-bulk-dedicated',options:''});
   client.on('error',()=>{});await client.connect();connected=true;
   await client.query(readonly?'BEGIN READ ONLY':'BEGIN');begun=true;
   await client.query("SET LOCAL statement_timeout='15s'");await client.query("SET LOCAL lock_timeout='3s'");
   const identity=async(role)=>{const r=await client.query('SELECT session_user::text AS login, current_user::text AS role, current_database() AS db');const x=r.rows[0];if(x?.login!==LOGIN||x.role!==role||x.db!=='postgres')throw fail();};
   await identity(LOGIN);await client.query('SET LOCAL ROLE jcn_bulk_payment_executor_v1');await identity(EXECUTOR);
   if(!readonly)gate();const value=await work(client);
   const end=await client.query(readonly?'ROLLBACK':'COMMIT');begun=false;if(end.command!==(readonly?'ROLLBACK':'COMMIT'))throw fail();
   if(readonly)await identity(LOGIN);return value;
  }catch{if(connected&&begun){try{await client.query('ROLLBACK');}catch{}}throw fail();}finally{if(client){try{await client.end();}catch{}}}
 }
 return Object.freeze({supabaseUrl:MAIN,async rpc(name,args){try{gate();const [sql,values]=params(name,args);const data=await tx(false,async c=>{const r=await c.query(sql,values);if(r.rows.length!==1)throw fail();return r.rows[0].data;});return {data,error:null};}catch{return {data:null,error:{message:ERROR}};}},async probe(){return tx(true,async c=>{const r=await c.query(`SELECT (SELECT count(*)=1 FROM jcn_order_private.bulk_production_configuration WHERE singleton AND NOT activation_enabled AND environment='live' AND currency='PHP') AS disabled, NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_attempts) AND NOT EXISTS(SELECT 1 FROM jcn_order_private.bulk_payment_captures) AS empty, public.jcn_bulk_bridge_owned_attempt_v1('00000000-0000-0000-0000-000000000001'::uuid,'00000000-0000-0000-0000-000000000002'::uuid,'deposit') IS NULL AS owned_missing`);const x=r.rows[0];if(x?.disabled!==true||x.empty!==true||x.owned_missing!==true)throw fail();return true;});}});
}
module.exports={createDedicatedDb};
