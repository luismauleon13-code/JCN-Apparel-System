'use strict';
// Deliberately read-only. No RPC, PayPal client, or mutation is supplied to the preview.
const MAIN='https://wxnhqntrydzzwzwrqghk.supabase.co';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const local=new Set(['127.0.0.1','::1','::ffff:127.0.0.1']);
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const object=o=>o!==null&&typeof o==='object'&&!Array.isArray(o);
function mainPreviewEnvironment(env,db){
 try{return require('./jcn-production-origin.cjs').environment(env)&&new URL(env.SUPABASE_URL).origin===MAIN&&new URL(db.supabaseUrl).origin===MAIN&&new URL(env.JCN_STUDIO_V2_MAIN_SUPABASE_URL).origin===MAIN;}catch{return false;}
}
function localRequest(req,env){return require('./jcn-production-origin.cjs').request(req,env,{allowIp:true});}
function readonly(db){
 const allowed=new Set(['select','eq','neq','in','is','order','limit','range','maybeSingle','single','filter','gt','gte','lt','lte','match','not','or','contains']);
 const wrap=q=>new Proxy(Object.create(null),{get(_,k){if(k==='then')return typeof q.then==='function'?q.then.bind(q):undefined;if(!allowed.has(k)||typeof q[k]!=='function')throw Error('Read-only query operation denied');return(...args)=>{const next=q[k](...args);return next&&typeof next==='object'?wrap(next):next;};}});
 return Object.freeze({supabaseUrl:db.supabaseUrl,from(table){const q=db.from(table);return Object.freeze({select:(...args)=>wrap(q.select(...args))});}});
}
const status=()=>({success:true,phase:'B5.2B.1',read_only:true,checkout_enabled:false,payment_enabled:false,actual_payments_enabled:false,staff_mutations_enabled:false});
function project(snapshot,id){
 const p=snapshot?.rpc_args;const a=snapshot;
 if(!object(p)||p.p_customer_id!==id||p.p_payload?.user_id!==id||p.p_payload?.payment_method!=='PayPal'||!UUID.test(p.p_review_id||'')||p.p_request_id!==p.p_review_id||!Number.isSafeInteger(p.p_version)||p.p_version<1||!object(p.p_expected_design)||!object(p.p_expected_address)||!Number.isInteger(a.quantity)||a.quantity<10||a.quantity>30||String(p.p_expected_design.studio_approval?.total_quantity)!==String(a.quantity))throw Error('Invalid snapshot');
 for(const k of ['subtotal_minor','shipping_minor','total_minor','initial_due_minor','balance_due_minor'])if(!Number.isSafeInteger(a[k])||a[k]<0)throw Error('Invalid quote');
 if(a.subtotal_minor+a.shipping_minor!==a.total_minor||a.initial_due_minor+a.balance_due_minor!==a.total_minor||a.initial_due_minor!==Math.ceil(a.subtotal_minor/2)+a.shipping_minor)throw Error('Invalid amounts');
 return {quantity:a.quantity,subtotal_minor:a.subtotal_minor,shipping_minor:a.shipping_minor,total_minor:a.total_minor,initial_due_minor:a.initial_due_minor,balance_due_minor:a.balance_due_minor,pricing_policy:'bulk-full-price-v1',...status()};
}
function mountBulkWiringPreview({
    app,
    supabase,
    authenticateCustomer,
    authenticateStaff,
    env = process.env,
    prepare,
    getWorkflowExecution = () => null
}) {
 if(typeof app?.get!=='function'||typeof app?.post!=='function'||typeof authenticateCustomer!=='function'||typeof authenticateStaff!=='function'||typeof supabase?.from!=='function')throw Error('Missing bulk preview dependencies');
 const deny=(res,n)=>res.status(n).json({success:false,message:'Bulk integration preview unavailable.'});
 const gate=(req,res,next)=>{res.set('Cache-Control','no-store');return mainPreviewEnvironment(env,supabase)&&localRequest(req,env)?next():deny(res,404);};
 const customer=(req,res,next)=>UUID.test(req.customer?.id||'')&&req.customer.role==='customer'&&String(req.customer.status).toLowerCase()==='active'?next():deny(res,403);
 const staff=(req,res,next)=>UUID.test(req.staff?.id||'')&&['cashier','inventory_staff','admin'].includes(req.staff.role)&&req.staff.status==='active'?next():deny(res,403);
 const base='/api/customer/studio-v2/bulk-integration';
app.get(
    base + '/status',
    gate,
    authenticateCustomer,
    customer,
    async (_req, res) => {
        let checkoutEnabled = false, fullPaymentEnabled = false;

        try {
            const workflow = getWorkflowExecution();
            const config = await require('./jcn-bulk-workflow-db.cjs').createWorkflowDb({env,mode:'summary'})
                .invoke('bulk_commercial_readiness',{});
            const commercial = config.integration_version === 'B7.14' && config.environment === 'live' && config.currency === 'PHP' &&
                config.activation_enabled === true && config.commercial_promotion_enabled === true &&
                config.commercial_full_payment_enabled === true && config.single_order_restriction === false;

            checkoutEnabled =
                ['prepayment','full'].includes(workflow?.mode) &&
                typeof workflow.checkout === 'function' && config.prepayment_enabled === true &&
                (workflow.mode === 'full' ? commercial : config.activation_enabled === false);
            fullPaymentEnabled = checkoutEnabled && workflow.mode==='full' && env.JCN_BULK_COMMERCIAL_FULL_PAYMENT_ENABLED==='true';

        } catch {
            checkoutEnabled = false;
        }

        return res.json({
            ...status(),
            read_only: !checkoutEnabled,
            checkout_enabled: checkoutEnabled,
            full_payment_enabled: fullPaymentEnabled,
            payment_enabled: false,
            actual_payments_enabled: false
        });
    }
);
 app.get('/api/staff/studio-v2/bulk-integration/status',gate,authenticateStaff,staff,(_req,res)=>res.json(status()));
 app.post(base+'/checkout-preview',gate,authenticateCustomer,customer,async(req,res)=>{
  const b=req.body;
  if(!object(b)||Object.keys(b).sort().join('|')!=='customer_phone|items|payment_method|shipping_address|total_amount'||b.payment_method!=='PayPal'||!Array.isArray(b.items)||b.items.length<1||b.items.length>30)return deny(res,400);
  try{const fn=prepare||require('./jcn-studio-v2-cod-order').prepareStudioBulkWiringSnapshot;const a=await fn({supabase:readonly(supabase),customerId:req.customer.id,body:b,env,localRequest:true});return res.json({success:true,preview:project(a,req.customer.id)});}catch{return deny(res,409);}
 });
}
module.exports={mountBulkWiringPreview,mainPreviewEnvironment,readonly,project};
