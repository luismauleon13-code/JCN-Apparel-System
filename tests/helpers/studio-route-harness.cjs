'use strict';
// In-memory handlers only. No server.js import, listener, client or provider.
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {createRequire}=require('node:module');
const jwt=require('jsonwebtoken');
const {FORMATS}=require('../../backend/services/jcn-studio-v2-pricing');
const C='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',D='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const R='dddddddd-dddd-4ddd-8ddd-dddddddddddd',S='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',P='05b19409-2c8c-421a-8446-6019ff531023';
function fixture() {
  return {id:R,user_id:C,customer_name:'Fixture Customer',customer_email:'private@example.invalid',
    apparel_type:'T-Shirt',apparel_size:'M',apparel_color:'White',status:'Submitted',revision:0,
    design_notes:'Keep the front centered',designer_notes:'Review notes',assigned_designer:'Fixture Designer',created_at:'2026-12-09T00:00:00Z',
    logo_path:'private-legacy-logo',customer_preview_path:'private-legacy-preview',designer_preview_path:'private-designer-preview',
    studio_review:{proofs:[{side:'front',url:'https://untrusted.invalid'}]},
    design_data:{source:'studio-v2',product_id:P,local_draft:{id:D,revision:1},review_decision:'Rejected',
      variants:[{size:'M',color:'White',quantity:2}],prints:[{zone:'front',format:'a4_8_2x11_6'}],total_quantity:2,
      artwork_paths:[`${C}/${D}/1/front.png`,`${C}/${D}/1/back.png`],
      production:{model_id:'jcn-classic-regular-tee-v1',snapshot:{secret:'PRIVATE-SNAPSHOT'},sha256:'a'.repeat(64),
        assets:[{id:'proof-front',sha256:'b'.repeat(64)},{id:'proof-back',sha256:'c'.repeat(64)}]},
      studio_approval:{signature:'PRIVATE-SIGNATURE'},quote:{subtotal:1},proofs:[{url:'https://untrusted.invalid'}]}};
}
function harness({mode='main-local',rows=[fixture()],stubApproval=false,signURL,accountError=false,staffStatus='active'}={}) {
  const env={NODE_ENV:'development',JCN_STUDIO_V2_REVIEW_ENV:mode,JCN_STUDIO_V2_MAIN_LOCAL_ENABLED:'true',
    JCN_STUDIO_V2_ATOMIC_STORE_ENABLED:'true',JCN_STUDIO_V2_WORKFLOW_ENABLED:'true',
    SUPABASE_URL:'https://wxnhqntrydzzwzwrqghk.supabase.co',JCN_STUDIO_V2_MAIN_SUPABASE_URL:'https://wxnhqntrydzzwzwrqghk.supabase.co',
    JCN_STUDIO_GARMENT_MODELS:`${P}=jcn-classic-regular-tee-v1`,JWT_SECRET:'synthetic-route-test-key',
    JCN_STUDIO_V2_PRODUCT_IDS:P,JCN_STUDIO_V2_PRINT_RATES_JSON:JSON.stringify(Object.fromEntries(FORMATS.map(f=>[f,10])))};
  const state={rows:structuredClone(rows),queries:[],signed:[],writes:[],notifications:[],productPrice:100,approvalCalls:0};
  const supabase={from(table){
    const query={table,filters:[]};state.queries.push(query);
    function read() {
      if(accountError&&['admin_users','customer_users'].includes(table))return {error:{message:'fixture unavailable'}};
      const id=query.filters.find(([key])=>key==='id')?.[1];
      let data=table==='admin_users'?[{id:S,role:state.staffRole||'graphic_designer',status:staffStatus}]:
        table==='customer_users'?[{id:C,status:'active',full_name:'Fixture'},{id:D,status:'active',full_name:'Other'}]:
        table==='products'?[{id:P,title:'Fixture Tee',category:'T-Shirt',price:state.productPrice,colors:['White'],sizes:[{size:'M',qty:50}]}]:state.rows;
      data=data.filter(row=>query.filters.every(([key,value,not])=>not?row[key]!==value:row[key]===value));
      if(query.contains)data=data.filter(row=>row.design_data?.source===query.contains.source&&row.design_data?.local_draft?.id===query.contains.local_draft?.id);
      if(query.update)for(const row of data)Object.assign(row,query.update);
      return {data,count:data.length};
    }
    const chain={select(_fields,options){query.selectOptions=options;return chain;},eq(k,v){query.filters.push([k,v]);return chain;},
      neq(k,v){query.filters.push([k,v,true]);return chain;},contains(_k,v){query.contains=v;return chain;},order(k,v){query.order=[k,v];return chain;},
      async range(a,b){query.range=[a,b];return read();},async limit(n){query.limit=n;return read();},
      async maybeSingle(){const result=read();return {...result,data:structuredClone(result.data?.[0]||null)};},
      update(value){state.writes.push({table,value});query.update=value;return chain;},
      insert(value){state.writes.push({table,value});const row={id:R,revision:0,...value};state.rows.push(row);query.filters.push(['id',R]);return chain;},
      async single(){const result=read();return {...result,data:structuredClone(result.data?.at(-1)||null)};}};return chain;
  },storage:{from(bucket){return {async createSignedUrl(object,ttl){state.signed.push({bucket,object,ttl});return {data:{signedUrl:signURL?signURL(object):`${env.SUPABASE_URL}/storage/v1/object/sign/${bucket}/${object}?token=fixture-capability`}};},
    upload(){throw Error('Storage upload forbidden in route harness');},remove(){throw Error('Storage deletion forbidden in route harness');}};}},rpc(){throw Error('RPC forbidden in route harness');}};
  const server=fs.readFileSync(path.resolve(__dirname,'../../server.js'),'utf8').replace(/\r\n/g,'\n');
  const authContext=vm.createContext({process:{env},jwt,supabase,console:{error(){}}});
  vm.runInContext(server.slice(server.indexOf('async function verifyStaffToken('),server.indexOf('/* =========================================================\n   JCN UNIFIED MANAGEMENT LOGIN')),authContext);
  const guardStart=server.indexOf('function jcnMainLocalSafetyGuard('),guardEnd=server.indexOf('app.use(jcnMainLocalSafetyGuard);');
  vm.runInContext(server.slice(guardStart,guardEnd),authContext);
  const routes=new Map();const app={get:(p,...h)=>routes.set('GET '+p,h),post:(p,...h)=>routes.set('POST '+p,h),patch:(p,...h)=>routes.set('PATCH '+p,h)};
  const notificationService={async safely(fn){state.notifications.push('safely');return fn();},
    async notifyCustomer(...args){state.notifications.push(['customer',args]);},async notifyStaffByRole(...args){state.notifications.push(['staff',args]);return [];}};
  const file=path.resolve(__dirname,'../../backend/routes/graphic-designer-routes.js'),realRequire=createRequire(file);
  const context=vm.createContext({module:{exports:{}},process:{env},URL,Buffer,console:{error(){}},
    require(name){if(stubApproval&&name==='../services/jcn-studio-v2-approval')return {prepareStudioReview:async({row})=>{state.approvalCalls++;return {design_data:row.design_data};}};return realRequire(name);}});
  vm.runInContext(fs.readFileSync(file,'utf8'),context);
  context.module.exports({app,supabase,...authContext,env,notificationService});
  const token=(role='graphic_designer',id=role==='customer'?C:S,extra={})=>jwt.sign({id,role,...extra},env.JWT_SECRET,{algorithm:'HS256',...(extra.exp?{}:{expiresIn:'1h'})});
  async function call(key,{bearer=token(),params={id:R},query={},body={},guard=false}={}) {
    const handlers=routes.get(key);if(!handlers)throw Error('Unregistered fixture route');
    const method=key.split(' ')[0],route=key.slice(method.length+1).replace(':id',params.id);
    const req={method,path:route,headers:bearer?{authorization:`Bearer ${bearer}`}:{},params,query,body};
    const res={code:200,headers:{},set(k,v){this.headers[k]=v;return this;},status(n){this.code=n;return this;},json(value){this.body=value;return this;}};
    const stack=guard?[authContext.jcnMainLocalSafetyGuard,...handlers]:handlers;
    async function next(i=0){return stack[i]?.(req,res,()=>next(i+1));}await next();return res;
  }
  return {app,routes,supabase,auth:authContext,env,state,call,token,notificationService};
}
module.exports={harness,fixture,C,D,R,S,P};
