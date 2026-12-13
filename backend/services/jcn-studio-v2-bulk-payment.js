"use strict";
// Step 11E.1: isolated mock-only adapter. Do not mount in server.js.
// No network client, credentials or production DB initialization is included.
const { createHash } = require("node:crypto");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REF = /^[A-Za-z0-9_-]{1,64}$/;
const fail = message => { throw new Error(message); };
const hasCreateClaim = attempt => typeof attempt?.create_claimed_at === "string" && Number.isFinite(Date.parse(attempt.create_claimed_at));
function minor(value) {
    if (!/^[0-9]+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) fail("Invalid minor amount");
    return Number(value);
}
function amount(value) {
    if (!/^\d+(?:\.\d{1,2})?$/.test(String(value))) fail("Invalid currency amount");
    const [whole, fraction = ""] = String(value).split(".");
    return minor(BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0")));
}
function decimal(n) { n = minor(n); return `${Math.floor(n / 100)}.${String(n % 100).padStart(2,"0")}`; }
function identity(orderId, stage, operation = "stage") {
    const h = createHash("sha256").update(`jcn-bulk-sandbox:${orderId}:${stage}:${operation}`).digest("hex");
    return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;
}
function planSummary(plan) {
    const quantity = Number(plan.custom_quantity);
    const subtotal = minor(plan.subtotal_minor), shipping = minor(plan.shipping_minor);
    const total = minor(subtotal + shipping), deposit = Math.floor(subtotal/2) + subtotal % 2;
    const initial = minor(deposit + shipping), balance = subtotal - deposit;
    if (!Number.isInteger(quantity) || quantity < 10 || quantity > 30 || subtotal < 2 || plan.environment !== "sandbox" || minor(plan.total_minor) !== total || minor(plan.initial_due_minor) !== initial || minor(plan.balance_due_minor) !== balance) fail("Invalid saved bulk plan");
    const paid = minor(plan.amount_paid_minor);
    if (![0, initial, total].includes(paid)) fail("Ledger requires reconciliation");
    const status = paid === 0 ? "Unpaid" : paid === total ? "Paid" : "Partially Paid";
    if (plan.payment_status !== status || minor(plan.outstanding_minor) !== total-paid) fail("Ledger status mismatch");
    return { quantity, subtotal_minor: subtotal, shipping_minor: shipping, total_minor: total, downpayment_minor: deposit, initial_due_minor: initial, balance_due_minor: balance, amount_paid_minor: paid, outstanding_minor: total-paid, payment_status: status, next_stage: paid===0?"deposit":paid===total?null:"balance", environment:"sandbox" };
}
function createBulkPaymentService({env, fixtureOnly, localRequest, readOwnedPlan, rpc, provider, merchantId}) {
    // Deliberately not deployable. The future authenticated route adapter needs
    // database integration, cross-workflow exclusion, and review.
    if (fixtureOnly !== true || localRequest !== true || env?.NODE_ENV !== "test" || env?.VERCEL || env?.VERCEL_ENV || env?.JCN_BULK_PAYMENT_SANDBOX_ENABLED !== "true" || env?.JCN_PAYPAL_ENVIRONMENT !== "sandbox" || env?.JCN_PAYPAL_CAPSTONE_TEST_MODE !== "false" || !REF.test(String(merchantId||""))) fail("Bulk fixture service disabled");
    return createVerifiedBulkCore({readOwnedPlan,rpc,provider,merchantId});
}
// Shared provider verification core. The fixture factory and isolated local
// candidate factory both use the same checks; neither is a live server mount.
function createVerifiedBulkCore({readOwnedPlan,rpc,provider,merchantId}) {
    if (![readOwnedPlan,rpc,provider].every(fn=>typeof fn==="function") || !REF.test(String(merchantId||""))) fail("Payment adapters required");
    const inFlight = new Set();
    async function locked(key, action) {
        if (inFlight.has(key)) fail("Payment operation in progress");
        inFlight.add(key); try { return await action(); } finally { inFlight.delete(key); }
    }
    async function load(customerId, orderId, stage) {
        if (!UUID.test(String(customerId||"")) || !UUID.test(String(orderId||"")) || !["deposit","balance"].includes(stage)) fail("Invalid reference");
        const p = await readOwnedPlan({customerId,orderId});
        if (!p || p.order_id!==orderId || p.customer_id!==customerId || p.reservation_active!==true || p.cancelled===true || p.refunded===true) fail("Owned active bulk order required");
        const summary=planSummary(p), due=stage==="deposit"?summary.initial_due_minor:summary.balance_due_minor;
        return {p,summary,due,orderId,customerId,stage,requestId:identity(orderId,stage),reference:`${orderId}:${stage}`};
    }
    async function call(ctx, action, extra={}) {
        const result=await rpc("jcn_studio_v2_bulk_payment_v1",{p_order_id:ctx.orderId,p_customer_id:ctx.customerId,p_stage:ctx.stage,p_action:action,p_request_id:ctx.requestId,...extra});
        const x=result?.data;
        if (result?.error || !x || x.order_id!==ctx.orderId || x.stage!==ctx.stage || x.request_id!==ctx.requestId || minor(x.expected_minor)!==ctx.due) fail("Bulk RPC requires reconciliation");
        const s=planSummary({...ctx.p,amount_paid_minor:x.amount_paid_minor,outstanding_minor:x.outstanding_minor,payment_status:x.payment_status});
        return {x,s};
    }
    async function details(ctx,id) {
        if (!REF.test(String(id||""))) fail("Invalid provider reference");
        const d=await provider("/v2/checkout/orders/"+id,{method:"GET"});
        const u=d?.purchase_units?.[0];
        if (d?.id!==id || d.intent!=="CAPTURE" || d.purchase_units?.length!==1 || u?.reference_id!==ctx.reference || u.payee?.merchant_id!==merchantId || u.amount?.currency_code!=="PHP" || amount(u.amount?.value)!==ctx.due) fail("Provider order verification failed");
        return {d,u};
    }
    function result(ctx,s,id,extra={}) { return {success:true,order_id:ctx.orderId,stage:ctx.stage,request_id:ctx.requestId,paypal_order_id:id,expected_minor:ctx.due,...s,...extra}; }
    return {
        async start({customerId,orderId,stage}) {
            return locked(`${orderId}:${stage}`,async()=>{
                const ctx=await load(customerId,orderId,stage);
                if (ctx.p.reconciliation_required===true || ctx.summary.next_stage!==stage) fail("Payment stage unavailable");
                const previous=ctx.p.attempts?.[stage];
                if (previous && previous.request_id!==ctx.requestId) fail("Existing attempt mismatch");
                if (previous && !previous.paypal_order_id) fail("Uncertain creation; reconcile before retry");
                if (previous && !hasCreateClaim(previous)) fail("Provider creation claim requires reconciliation");
                const {x,s}=await call(ctx,"prepare");
                let id=x.paypal_order_id;
                if (!id) {
                    // Mandatory atomic database claim; no mock provider creation on denial or uncertainty.
                    const creationClaim = await rpc("jcn_studio_v2_bulk_claim_create_v1", {p_customer_id:ctx.customerId,p_order_id:ctx.orderId,p_stage:ctx.stage,p_request_id:ctx.requestId});
                    if (creationClaim?.error || creationClaim?.data !== true) fail("Provider creation requires reconciliation");
                    const created=await provider("/v2/checkout/orders",{method:"POST",requestId:identity(orderId,stage,"create"),body:{intent:"CAPTURE",purchase_units:[{reference_id:ctx.reference,amount:{currency_code:"PHP",value:decimal(ctx.due)}}]}});
                    id=created?.id;
                    if (!REF.test(String(id||""))) fail("Uncertain provider creation");
                    await details(ctx,id);
                    const bound=await call(ctx,"bind",{p_paypal_id:id});
                    if (bound.x.paypal_order_id!==id) fail("Provider binding mismatch");
                }
                else if (!previous || !hasCreateClaim(previous)) fail("Provider creation claim requires reconciliation");
                if (previous?.paypal_order_id && previous.paypal_order_id!==id) fail("Provider binding mismatch");
                const {d,u}=await details(ctx,id);
                if (d.status==="APPROVED" || d.status==="COMPLETED" || previous?.claimed_at) return result(ctx,s,id,{requires_capture_verification:true});
                if (!["CREATED","SAVED","PAYER_ACTION_REQUIRED"].includes(d.status) || (u.payments?.captures?.length||0)>0) fail("Provider order requires reconciliation");
                const link=d.links?.find(x=>["approve","payer-action"].includes(x.rel))?.href;
                const url=new URL(link);
                if (url.origin!=="https://www.sandbox.paypal.com" || url.username || url.password) fail("Invalid sandbox approval URL");
                return result(ctx,s,id,{approve_url:url.href});
            });
        },
        async capture({customerId,orderId,stage,paypalId}) {
            return locked(`${orderId}:${stage}`,async()=>{
                const ctx=await load(customerId,orderId,stage), attempt=ctx.p.attempts?.[stage];
                if (!attempt || attempt.request_id!==ctx.requestId || attempt.paypal_order_id!==paypalId) fail("Existing bound attempt required");
                if (!hasCreateClaim(attempt)) fail("Provider creation claim requires reconciliation");
                let {d,u}=await details(ctx,paypalId);
                if (d.status==="APPROVED" && !(u.payments?.captures?.length)) {
                    if (ctx.p.reconciliation_required===true || ctx.summary.next_stage!==stage) fail("Payment stage unavailable");
                    const {x}=await call(ctx,"claim",{p_paypal_id:paypalId});
                    if (x.paypal_order_id!==paypalId) fail("Claim reference mismatch");
                    if (x.capture_claimed===true) {
                        try { await provider(`/v2/checkout/orders/${paypalId}/capture`,{method:"POST",requestId:identity(orderId,stage,"capture")}); } catch { /* Re-read authoritative receipt, never blindly retry. */ }
                    }
                    ({d,u}=await details(ctx,paypalId));
                }
                const captures=u.payments?.captures;
                const c=captures?.[0];
                if (d.status!=="COMPLETED" || captures?.length!==1 || c?.status!=="COMPLETED" || c.final_capture!==true || !REF.test(String(c.id||"")) || c.amount?.currency_code!=="PHP" || amount(c.amount?.value)!==ctx.due) fail("Capture not verified; reconcile without paying again");
                const {x,s}=await call(ctx,"settle",{p_paypal_id:paypalId,p_capture_id:c.id,p_amount_minor:ctx.due,p_currency:"PHP"});
                if (x.paypal_order_id!==paypalId || s.amount_paid_minor<(stage==="deposit"?s.initial_due_minor:s.total_minor)) fail("Settlement mismatch");
                return result(ctx,s,paypalId,{paypal_capture_id:c.id});
            });
        }
    };
}
// Explicitly local isolated client only. The actual application routes remain locked.
function createLocalBulkPaymentService(options) {
    require('./jcn-studio-v2-bulk-local-gate').assertLocalBulkMutation(options);
    const {supabase,provider,merchantId}=options;
    const rpc=(name,args)=>supabase.rpc(name,args);
    const readOwnedPlan=async({customerId,orderId})=>{
        const {data,error}=await rpc('jcn_studio_v2_bulk_read_v1',{p_customer_id:customerId,p_order_id:orderId});
        if(error || (data && typeof data.reconciliation_required !== 'boolean')) fail('Verified ledger unavailable');
        return data;
    };
    return createVerifiedBulkCore({readOwnedPlan,rpc,provider,merchantId});
}
module.exports={createBulkPaymentService,createLocalBulkPaymentService,planSummary,identity};
