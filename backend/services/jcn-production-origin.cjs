'use strict';
// Explicit production opt-in; never trust a URL supplied by a browser or PayPal query.
const MAIN='https://wxnhqntrydzzwzwrqghk.supabase.co';
const SITE='https://jcn-apparel-system.vercel.app';
const LOCAL='http://localhost:5500';
const loop=new Set(['127.0.0.1','::1','::ffff:127.0.0.1']);
function production(env=process.env) {
 return env.JCN_BULK_PRODUCTION_ENABLED==='true' && env.NODE_ENV==='production' && env.VERCEL==='1' && env.VERCEL_ENV==='production' && (!env.VERCEL_TARGET_ENV || env.VERCEL_TARGET_ENV==='production') && env.JCN_BULK_PRODUCTION_ORIGIN===SITE && env.SUPABASE_URL===MAIN && env.JCN_STUDIO_V2_MAIN_SUPABASE_URL===MAIN && env.JCN_STUDIO_V2_REVIEW_ENV==='production-review' && env.JCN_STAGING_LOCAL_ONLY!=='true' && env.NODE_TLS_REJECT_UNAUTHORIZED!=='0' && env.JCN_PAYPAL_ENVIRONMENT==='live' && env.JCN_PAYPAL_CHECKOUT_MODE==='verified' && env.JCN_PAYPAL_CAPSTONE_TEST_MODE==='false' && env.JCN_CAPSTONE_DEMO_CHECKOUT_ENABLED!=='true' && !env.JCN_BULK_AUTHORIZED_TEST_ORDER_ID;
}
function local(env=process.env) {return env.NODE_ENV==='development'&&!env.VERCEL&&!env.VERCEL_ENV&&!env.VERCEL_TARGET_ENV&&env.JCN_STUDIO_V2_REVIEW_ENV==='normal-local'&&env.JCN_STUDIO_V2_NORMAL_LOCAL_ENABLED==='true'&&env.JCN_STAGING_LOCAL_ONLY!=='true';}
function environment(env=process.env){return local(env)||production(env);}
function origin(env=process.env){if(production(env))return SITE;if(local(env))return LOCAL;throw Error('Commercial origin unavailable');}
function hostedRequest(req,env=process.env){
 if(!production(env))return false;
 const h=req.headers||{};
 // Vercel terminates TLS; do not use forwarded host to derive a return URL.
 if(h.host!==new URL(SITE).host || h['x-forwarded-proto']!=='https')return false;
 if(h['x-forwarded-host'] && h['x-forwarded-host']!==new URL(SITE).host)return false;
 if(h.origin && h.origin!==SITE)return false;
 const method=String(req.method||'GET').toUpperCase();
 return ['GET','HEAD'].includes(method)||h.origin===SITE;
}
function request(req,env=process.env,{allowIp=false}={}){
 if(env.VERCEL||env.VERCEL_ENV||env.VERCEL_TARGET_ENV||env.NODE_ENV==='production')return hostedRequest(req,env);
 const h=req.headers||{};
 return loop.has(req.socket?.remoteAddress)&&loop.has(req.socket?.localAddress)&& (h.host==='localhost:5500'||(allowIp&&h.host==='127.0.0.1:5500')) && (!h.origin||h.origin==='http://'+h.host)&&!Object.keys(h).some(k=>/^(forwarded|x-forwarded|x-real-ip|x-vercel)/i.test(k));
}
function certificate(env,readFile){
 let ca;
 if(production(env)){
  const b=env.JCN_BULK_DB_CA_BASE64;
  if(typeof b!=='string'||b.length>65536||! /^[A-Za-z0-9+/]+={0,2}$/.test(b)||b.length%4!==0)throw Error('Missing production database CA');
  ca=Buffer.from(b,'base64').toString('utf8');
 }else if(local(env)&&env.JCN_BULK_DB_CA_PATH) ca=readFile(env.JCN_BULK_DB_CA_PATH,'utf8');
 if(typeof ca!=='string'||!ca.includes('-----BEGIN CERTIFICATE-----'))throw Error('Missing database CA');
 return ca;
}
module.exports={MAIN,SITE,LOCAL,production,local,environment,origin,hostedRequest,request,certificate};
