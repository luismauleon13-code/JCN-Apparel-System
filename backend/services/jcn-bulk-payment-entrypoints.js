
'use strict';

// =========================================================
// JCN BULK ORDER, PAYMENT AND STAFF ENTRYPOINTS
// =========================================================

const {
    mainPreviewEnvironment
} = require('./jcn-bulk-wiring-preview');

const {
    validCheckout,
    validStaff,
    allowedRoles,
    actorOK
} = require('./jcn-bulk-workflow-candidate.cjs');

const BASE = '/api/customer/studio-v2/bulk-integration';
const STAFF_BASE = '/api/staff/studio-v2/bulk-integration';

const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REF = /^[A-Za-z0-9_-]{1,64}$/;

const local = new Set([
    '127.0.0.1',
    '::1',
    '::ffff:127.0.0.1'
]);

const PREPAYMENT_ACTIONS = new Set([
    'cancel',
    'expire',
    'checkout',
    'confirm-colors'
]);

const exact = (obj, keys) =>
    obj !== null &&
    typeof obj === 'object' &&
    !Array.isArray(obj) &&
    Object.keys(obj).sort().join('|') ===
        [...keys].sort().join('|');

// =========================================================
// LOCAL REQUEST VALIDATION
// =========================================================

function localRequest(req,env) {return require('./jcn-production-origin.cjs').request(req,env,{allowIp:true});}

// =========================================================
// PAYPAL RETURN AND CANCEL VALIDATION
// =========================================================

function parseNavigation(kind, query) {

    if (
        !['return', 'cancel'].includes(kind) ||
        typeof query !== 'string' ||
        query.length > 1024
    ) {
        return false;
    }

    const params = new URLSearchParams(query);

    const allowed = [
        'orderId',
        'stage',
        'token',
        'PayerID'
    ];

    for (const key of params.keys()) {

        if (
            !allowed.includes(key) ||
            params.getAll(key).length !== 1
        ) {
            return false;
        }
    }

    const id = params.get('orderId');
    const stage = params.get('stage');
    const token = params.get('token');

    return (
        UUID.test(id || '') &&
        ['deposit', 'balance'].includes(stage) &&
        (
            kind !== 'return' ||
            REF.test(token || '')
        ) &&
        (
            token === null ||
            REF.test(token)
        ) &&
        (
            !params.has('PayerID') ||
            REF.test(params.get('PayerID'))
        )
    );
}

// =========================================================
// MOUNT BULK INTEGRATION ROUTES
// =========================================================

function mountBulkPaymentEntrypoints({
    app,
    supabase,
    authenticateCustomer,
    authenticateStaff,
    env = process.env,
    getPaymentExecution = () => null,
    getWorkflowExecution = () => null,getRefundExecution=()=>null}) {

    if (
        typeof app?.get !== 'function' ||
        typeof app?.post !== 'function' ||
        typeof authenticateCustomer !== 'function' ||
        typeof getPaymentExecution !== 'function' ||
        typeof getWorkflowExecution !== 'function' ||
        !supabase
    ) {
        throw new Error(
            'Missing bulk entrypoint dependencies'
        );
    }

    // =====================================================
    // RESPONSE HELPERS
    // =====================================================

    const deny = (res, status, code, message) => {

        return res.status(status).json({
            success: false,
            code,
            payment_enabled: false,
            actual_payments_enabled: false,
            message:
                message ||
                'Bulk payment unavailable. No payment was initiated by this request.'
        });
    };

    const blocked = res => deny(
        res,
        503,
        'BULK_PAYMENT_DISABLED',
        'Bulk payment is currently unavailable.'
    );

    const workflowBlocked = res => deny(
        res,
        503,
        'BULK_WORKFLOW_DISABLED',
        'Bulk order operation is currently unavailable.'
    );

    // =====================================================
    // ENVIRONMENT GATE
    // =====================================================

    const gate = (req, res, next) => {

        res.set('Cache-Control', 'no-store');
        res.set('Referrer-Policy', 'no-referrer');

        if (
            !mainPreviewEnvironment(env, supabase) ||
            !localRequest(req,env)
        ) {
            return deny(
                res,
                404,
                'BULK_UNAVAILABLE',
                'Bulk integration is unavailable in this environment.'
            );
        }

        return next();
    };

    // =====================================================
    // CUSTOMER AUTHORIZATION
    // =====================================================

    const customer = (req, res, next) => {

        if (
            !UUID.test(req.customer?.id || '') ||
            req.customer.role !== 'customer' ||
            String(req.customer.status).toLowerCase() !== 'active'
        ) {
            return deny(
                res,
                403,
                'CUSTOMER_REQUIRED',
                'An active customer account is required.'
            );
        }

        return next();
    };

    // =====================================================
    // ACTUAL PAYPAL PAYMENT EXECUTION
    // =====================================================

    const execute = (stage, operation) => async (req, res) => {
    // Only the configured canonical origin may initiate or verify a payment.
    if (!require('./jcn-production-origin.cjs').request(req,env)) return deny(res,409,'BULK_PAYMENT_ORIGIN_REQUIRED');

        const valid = operation === 'start'
            ? (
                exact(req.body, ['orderId']) &&
                UUID.test(req.body.orderId || '')
            )
            : (
                exact(req.body, ['orderId', 'paypalId']) &&
                UUID.test(req.body.orderId || '') &&
                REF.test(req.body.paypalId || '')
            );

        if (!valid) {
            return deny(
                res,
                400,
                'INVALID_REQUEST'
            );
        }

        let service;

        try {
            service = getPaymentExecution();
        } catch {
            return blocked(res);
        }

        if (
            !service ||
            typeof service[operation] !== 'function'
        ) {
            return blocked(res);
        }

        const actor = {
            id: req.customer.id,
            role: req.customer.role,
            status: req.customer.status
        };

        const input = operation === 'start'
            ? {
                orderId: req.body.orderId
            }
            : {
                orderId: req.body.orderId,
                paypalId: req.body.paypalId
            };

        try {

            const result = await service[operation](
                stage,
                actor,
                input
            );

            if (
                !result ||
                result.order_id !== input.orderId ||
                result.stage !== stage
            ) {
                throw new Error(
                    'Invalid payment result'
                );
            }

            const fields = [
                'order_id',
                'stage',
                'paypal_order_id',
                'paypal_capture_id',
                'amount_paid_minor',
                'outstanding_minor',
                'payment_status',
                'order_status',
                'approve_url',
                'requires_capture_verification'
            ];

            const payment = Object.fromEntries(
                fields
                    .filter(key => Object.hasOwn(result, key))
                    .map(key => [key, result[key]])
            );

            return res.json({
                success: true,
                payment_enabled: true,
                payment
            });

        } catch {

            return res.status(409).json({
                success: false,
                code: 'BULK_PAYMENT_RECONCILIATION_REQUIRED',
                message:
                    'Payment could not be confirmed. Check My Orders or contact JCN. Do not pay again.'
            });
        }
    };

    // =====================================================
    // CUSTOMER AND STAFF WORKFLOW EXECUTION
    // =====================================================

    const workflow = async (
        action,
        actor,
        input,
        res
    ) => {

        let service;

        try {
            service = getWorkflowExecution();
        } catch {
            return workflowBlocked(res);
        }

        if (!service) {
            return workflowBlocked(res);
        }

        // Pre-payment mode allows only order creation
        // and physical garment color confirmation.

        if (service.mode === 'prepayment') {

            if (!PREPAYMENT_ACTIONS.has(action)) {

                return deny(
                    res,
                    503,
                    'BULK_PREPAYMENT_ONLY',
                    'This operation is unavailable during pre-payment mode.'
                );
            }

        } else {

            // Preserve the existing full-workflow
            // authorization requirements.

            if (
                env.JCN_BULK_LIVE_ENABLED !== 'true' ||
                env.JCN_BULK_ONE_PESO_OWNER_APPROVED !== 'true'
            ) {
                return workflowBlocked(res);
            }
        }

        try {

            let result;

            if (action === 'checkout') {

                if (typeof service.checkout !== 'function') {
                    return workflowBlocked(res);
                }

                result = await service.checkout(
                    actor,
                    input
                );

            } else if (['cancel','expire'].includes(action)) {

                if (typeof service.cancel !== 'function') {
                    return workflowBlocked(res);
                }

                result = await service.cancel(
                    action,
                    actor,
                    input
                );

            } else {

                if (typeof service.staff !== 'function') {
                    return workflowBlocked(res);
                }

                result = await service.staff(
                    action,
                    actor,
                    input
                );
            }

            if (
                !result ||
                typeof result !== 'object' ||
                Array.isArray(result)
            ) {
                throw new Error(
                    'Invalid workflow result'
                );
            }

            return res.json({
                success: true,
                payment_enabled: false,
                actual_payments_enabled: false,
                order: result
            });

        } catch {

            return res.status(409).json({
                success: false,
                code: 'BULK_WORKFLOW_RECONCILIATION_REQUIRED',
                payment_enabled: false,
                actual_payments_enabled: false,
                message:
                    'Order operation could not be confirmed. Refresh the order before retrying.'
            });
        }
    };

    // =====================================================
    // CUSTOMER — PLACE BULK ORDER
    // =====================================================

    app.post(
        BASE + '/checkout',
        gate,
        authenticateCustomer,
        customer,
        (req, res) => {

            if (!validCheckout(req.body)) {

                return deny(
                    res,
                    400,
                    'INVALID_REQUEST',
                    'Invalid bulk checkout information.'
                );
            }

            const actor = {
                id: req.customer.id,
                role: req.customer.role,
                status: req.customer.status
            };

            return workflow(
                'checkout',
                actor,
                req.body,
                res
            );
        }
    );

    // =====================================================
    // INVENTORY, CASHIER AND ADMIN OPERATIONS
    // =====================================================

    // INVENTORY BULK COLOR QUEUE (read only)
    if (typeof authenticateStaff === 'function') {
        app.get(STAFF_BASE + '/awaiting-colors', gate, authenticateStaff, async (req,res) => {
            if (!actorOK(req.staff, ['inventory_staff','admin'])) return deny(res,403,'STAFF_REQUIRED');
            let service;
            try { service = getWorkflowExecution(); } catch { return workflowBlocked(res); }
            if (!service || !['prepayment','full'].includes(service.mode) || typeof service.listPendingColors !== 'function') return workflowBlocked(res);
            try {
                const {id,role,status} = req.staff;
                const result = await service.listPendingColors({id,role,status});
                return res.json({success:true,orders:result.orders});
            } catch {
                return deny(res,409,'BULK_COLOR_QUEUE_UNAVAILABLE','Unable to load verified bulk orders. Refresh before trying again.');
            }
        });
    }

    // B7.8D: ownership-checked read-only summary. Works across activation and recovery.
    app.get(BASE + '/summary/:orderId', gate, authenticateCustomer, customer, async (req,res) => {
        const orderId=req.params.orderId;
        if (!UUID.test(orderId || '')) return deny(res,400,'INVALID_REQUEST');
        try {
            const live=env.JCN_BULK_LIVE_ENABLED==='true';
            const db=require('./jcn-bulk-workflow-db.cjs').createWorkflowDb({env,mode:'summary'});
            const s=await db.invoke('jcn_order_private.bulk_customer_summary_gateway_v1',{p_order_id:orderId,p_customer_id:req.customer.id});
            const full=s?.pricing_policy==='bulk-one-peso-full-v1';
            const amounts=['subtotal_minor','shipping_minor','total_minor','display_downpayment_minor','display_initial_due_minor','display_balance_due_minor','actual_initial_due_minor','actual_balance_due_minor','actual_paid_minor'];
            if(!s || s.order_id!==orderId || typeof s.order_number!=='string' || s.environment!=='live' || !['bulk-one-peso-per-stage-v1','bulk-one-peso-full-v1'].includes(s.pricing_policy) || !Number.isInteger(s.custom_quantity) || s.custom_quantity<10 || s.custom_quantity>30 || !amounts.every(k=>Number.isSafeInteger(s[k])&&s[k]>=0) || s.subtotal_minor<=0 || s.subtotal_minor+s.shipping_minor!==s.total_minor || s.display_downpayment_minor!==(full?0:Math.ceil(s.subtotal_minor/2)) || s.display_initial_due_minor!==(full?s.total_minor:s.display_downpayment_minor+s.shipping_minor) || s.display_initial_due_minor+s.display_balance_due_minor!==s.total_minor || s.actual_initial_due_minor!==100 || s.actual_balance_due_minor!==(full?0:100) || !(full?[0,100]:[0,100,200]).includes(s.actual_paid_minor) || !['Pending','Unpaid','Partially Paid','Paid'].includes(s.payment_status) || !['Pending Payment','Pending','Preparing','Processing','To Ship','To Receive','Completed'].includes(s.order_status) || !['ready','resume','expired','review','verified'].includes(s.deposit_state) || typeof s.color_confirmed!=='boolean' || typeof s.reservation_active!=='boolean' || (s.payment_expires_at!==null && !Number.isFinite(Date.parse(s.payment_expires_at))) || typeof s.payment_enabled!=='boolean' || s.actual_payments_enabled!==s.payment_enabled || (s.actual_paid_minor!==(s.payment_status==='Paid'?(full?100:200):s.payment_status==='Partially Paid'&&!full?100:0)) || (full&&s.payment_status==='Partially Paid') || ![null,'deposit','balance'].includes(s.next_stage) || typeof s.exact_reserved!=='boolean') throw Error('Invalid summary');
            let enabled=false;
            try { enabled=Boolean(s.payment_enabled && live && env.JCN_BULK_ONE_PESO_OWNER_APPROVED==='true' && env.JCN_BULK_COMMERCIAL_PROMOTION_ENABLED==='true' && env.JCN_BULK_COMMERCIAL_FULL_PAYMENT_ENABLED==='true' && !env.JCN_BULK_AUTHORIZED_TEST_ORDER_ID && require('./jcn-production-origin.cjs').request(req,env) && s.exact_reserved && s.reservation_active && ['deposit','balance'].includes(s.next_stage) && !(full&&s.next_stage==='balance') && ['ready','resume'].includes(s.deposit_state) && getPaymentExecution()); } catch { console.warn('BULK_PAYPAL_EXECUTION_UNAVAILABLE'); }
            const summary=Object.fromEntries(['order_id','order_number','environment','pricing_policy','custom_quantity',...amounts,'payment_status','order_status','color_confirmed','reservation_active','payment_expires_at','deposit_state','next_stage','exact_reserved'].map(k=>[k,s[k]]));
            summary.payment_enabled=enabled;summary.actual_payments_enabled=enabled;
            return res.json({success:true,payment_enabled:enabled,actual_payments_enabled:enabled,summary});
        } catch { console.warn('BULK_SUMMARY_UNAVAILABLE: verify read-only checkout DB access and order ledger'); return deny(res,409,'BULK_SUMMARY_UNAVAILABLE'); }
    });

    // B7.7 restricted refund routes; no duplicate cancellation endpoints.
    if (typeof authenticateStaff==='function') mountRefundRoleRoutes({app,authenticateStaff,gate,getExecution:getRefundExecution});
    // CUSTOMER BULK CANCELLATION
    app.post(
        BASE + '/cancel',
        gate,
        authenticateCustomer,
        customer,
        (req, res) => {

            if (
                !exact(req.body, ['orderId']) ||
                !UUID.test(req.body.orderId || '')
            ) {
                return deny(res, 400, 'INVALID_REQUEST');
            }

            return workflow(
                'cancel',
                {
                    id: req.customer.id,
                    role: req.customer.role,
                    status: req.customer.status
                },
                req.body,
                res
            );
        }
    );

    // ADMIN BULK EXPIRATION
    if (typeof authenticateStaff === 'function') {

        app.post(
            STAFF_BASE + '/expire',
            gate,
            authenticateStaff,
            (req, res) => {

                if (!actorOK(req.staff, ['admin'])) {
                    return deny(res, 403, 'ADMIN_REQUIRED');
                }

                if (
                    !exact(req.body, ['orderId']) ||
                    !UUID.test(req.body.orderId || '')
                ) {
                    return deny(res, 400, 'INVALID_REQUEST');
                }

                return workflow(
                    'expire',
                    {
                        id: req.staff.id,
                        role: req.staff.role,
                        status: req.staff.status
                    },
                    req.body,
                    res
                );
            }
        );
    }

    if (typeof authenticateStaff === 'function') {

        for (const action of Object.keys(allowedRoles)) {

            app.post(
                STAFF_BASE + '/' + action,
                gate,
                authenticateStaff,
                (req, res) => {

                    if (
                        !actorOK(
                            req.staff,
                            allowedRoles[action]
                        )
                    ) {
                        return deny(
                            res,
                            403,
                            'STAFF_REQUIRED',
                            'You are not authorized to perform this operation.'
                        );
                    }

                    if (!validStaff(action, req.body)) {

                        return deny(
                            res,
                            400,
                            'INVALID_REQUEST',
                            'Invalid staff operation information.'
                        );
                    }

                    const actor = {
                        id: req.staff.id,
                        role: req.staff.role,
                        status: req.staff.status
                    };

                    return workflow(
                        action,
                        actor,
                        req.body,
                        res
                    );
                }
            );
        }
    }

    // =====================================================
    // CUSTOMER — DEPOSIT AND BALANCE PAYPAL ROUTES
    // =====================================================

    for (const stage of ['deposit', 'balance']) {

        app.post(
            BASE + '/' + stage + '/start',
            gate,
            authenticateCustomer,
            customer,
            execute(stage, 'start')
        );

        app.post(
            BASE + '/' + stage + '/capture',
            gate,
            authenticateCustomer,
            customer,
            execute(stage, 'capture')
        );
    }

    // =====================================================
    // PAYPAL RETURN AND CANCEL NAVIGATION
    // =====================================================

    for (const kind of ['return', 'cancel']) {

        app.get(
            BASE + '/paypal/' + kind,
            gate,
            (req, res) => {

                const raw = String(
                    req.originalUrl || ''
                );

                const pos = raw.indexOf('?');

                const query = pos < 0
                    ? ''
                    : raw.slice(pos + 1);

                if (!parseNavigation(kind, query)) {

                    return deny(
                        res,
                        400,
                        'INVALID_CALLBACK'
                    );
                }

                // Browser navigation is not payment proof.
                // Payment must be verified through the
                // authenticated server-side payment service.

                // Navigation only. A callback is NOT a payment confirmation.
      if (!require('./jcn-production-origin.cjs').request(req,env)) return deny(res,409,'BULK_PAYMENT_ORIGIN_REQUIRED');
      const bulkReturnRaw = String(req.originalUrl || '');
      const bulkReturnPos = bulkReturnRaw.indexOf('?');
      const bulkReturnQuery = new URLSearchParams(bulkReturnPos<0?'':bulkReturnRaw.slice(bulkReturnPos+1));
      const hint = new URLSearchParams({jcn_bulk_return:kind==='return'?'returned':'cancelled',order_id:bulkReturnQuery.get('orderId'),stage:bulkReturnQuery.get('stage')});
      if(kind==='return') hint.set('paypal_order_id',bulkReturnQuery.get('token'));
      return res.redirect(303,'/customer/html/customer-orders.html#'+hint.toString());
            }
        );
    }
}

// =========================================================
// EXPORT
// =========================================================

// B6.1 cancellation/refund routes; separate hard release lock, no fallback to legacy mutations.
// B7.8E: refund recovery is separately gated, never implied by payment release.
const refundReleased=env=>env.JCN_BULK_REFUND_ENABLED==='true'&&env.JCN_BULK_COMMERCIAL_PROMOTION_ENABLED==='true'&&env.JCN_BULK_COMMERCIAL_FULL_PAYMENT_ENABLED==='true'&&!env.JCN_BULK_AUTHORIZED_TEST_ORDER_ID&&env.NODE_TLS_REJECT_UNAUTHORIZED!=='0';
function createRefundRoleMount({env,supabase,paypalLiveRequest}){
 return ()=>{
  if(!refundReleased(env)||!mainPreviewEnvironment(env,supabase)||env.JCN_BULK_LIVE_ENABLED!=='true'||env.JCN_BULK_ONE_PESO_OWNER_APPROVED!=='true'||env.JCN_BULK_REFUND_ENABLED!=='true')return null;
  const workflow=require('./jcn-bulk-workflow-db.cjs').createWorkflowDb({env,mode:'full'});
  const payment=require('./jcn-bulk-dedicated-db.cjs').createDedicatedDb({env});
  const {createRefundExecution,refundKey}=require('./jcn-bulk-refund-service.cjs');
  const store=createRefundStore(payment.rpc,refundKey);
  const refund=createRefundExecution({env,merchantId:env.JCN_BULK_PAYPAL_MERCHANT_ID,store,provider:paypalLiveRequest});
  const scoped=id=>{if(!refundReleased(env)||!mainPreviewEnvironment(env,supabase)||env.JCN_BULK_LIVE_ENABLED!=='true'||env.JCN_BULK_ONE_PESO_OWNER_APPROVED!=='true'||!UUID.test(id||''))throw Error('Bulk refund order not authorized');};
  return Object.freeze({workflow:(kind,args)=>{scoped(args?.p_order_id);if(!['bulk_refund_authorize','bulk_refund_finalize','bulk_refund_inventory'].includes(kind))throw Error('Refund operation not authorized');return workflow.invoke(kind,args);},refund:(actor,input)=>{scoped(input?.orderId);if(!['deposit','balance'].includes(input?.stage))throw Error('Invalid refund stage');return refund.run(actor,input);}});
 };
}
function createRefundStore(rpc,refundKey){
 if(typeof rpc!=='function'||typeof refundKey!=='function')throw Error('Refund store unavailable');
 async function call(action,x,extra={}){
  if(!UUID.test(x?.orderId||'')||!UUID.test(x?.actorId||'')||!['deposit','balance'].includes(x?.stage)||x.requestId!==refundKey(x.orderId,x.stage))throw Error('Refund identity mismatch');
  const r=await rpc('bulk_refund_stage',{p_order_id:x.orderId,p_actor_id:x.actorId,p_action:action,p_stage:x.stage,p_request_id:x.requestId,...extra});
  const d=r?.data;if(r?.error||!d||d.order_id!==x.orderId||d.stage!==x.stage||d.actor_id!==x.actorId||d.request_id!==x.requestId||d.amount_minor!==100||d.currency!=='PHP'||d.stock_restored!==false)throw Error('Refund journal requires reconciliation');return d;
 }
 return Object.freeze({read:x=>call('read',x),claim:x=>call('claim',x),bind:x=>call('bind',x,{p_refund_id:x.refundId}),settle:x=>call('settle',x,{p_refund_id:x.refundId,p_capture_id:x.captureId,p_amount_minor:x.amountMinor,p_currency:x.currency})});
}
function mountRefundRoleRoutes({app,authenticateCustomer,authenticateStaff,gate,customer,getExecution}){
 const staff=(roles)=>(req,res,next)=>actorOK(req.staff,roles)?next():res.status(403).json({success:false,code:'STAFF_REQUIRED'});
 const dispatch=(kind,shape)=>(req,res)=>{
  const b=req.body;const id=req.params?.orderId;
  if(!UUID.test(id||'')||!shape(b))return res.status(400).json({success:false,code:'INVALID_REQUEST'});
  let service;try{service=getExecution();}catch{}
  if(!service)return res.status(503).json({success:false,code:'BULK_REFUND_WORKFLOW_DISABLED',message:'No cancellation or refund was initiated.'});
  const actor=req.staff;
  const args={p_order_id:id,p_actor_id:actor.id};
  const run=async()=>{
   if(kind==='refund-execute')return service.refund({id:actor.id,role:actor.role,status:actor.status},{orderId:id,stage:b.stage});
   if(kind==='bulk_refund_inventory')Object.assign(args,{p_disposition:b.disposition,p_expected_items:b.expectedItems,p_checked:b.checked});
   return service.workflow(kind,args);
  };
  return Promise.resolve().then(run).then(result=>res.json({success:true,result})).catch(()=>res.status(409).json({success:false,code:'BULK_REFUND_RECONCILIATION_REQUIRED',message:'Outcome requires reconciliation. Do not repeat payment or restore stock.'}));
 };
 const empty=b=>exact(b,[]);
 const base='/api/staff/studio-v2/bulk-integration/orders/:orderId';
 for(const [path,kind] of [['refund/authorize','bulk_refund_authorize'],['refund/finalize','bulk_refund_finalize']])app.post(base+'/'+path,gate,authenticateStaff,staff(['admin']),dispatch(kind,empty));
 app.post(base+'/refund/execute',gate,authenticateStaff,staff(['admin']),dispatch('refund-execute',b=>exact(b,['stage'])&&['deposit','balance'].includes(b.stage)));
 app.post(base+'/refund/inventory',gate,authenticateStaff,staff(['inventory_staff']),dispatch('bulk_refund_inventory',b=>exact(b,['disposition','expectedItems','checked'])&&['all-reusable','none-reusable'].includes(b.disposition)&&validStaff('confirm-colors',{orderId:'00000000-0000-0000-0000-000000000001',expectedItems:b.expectedItems,checked:b.checked})));
}

module.exports = {
    mountBulkPaymentEntrypoints,
    parseNavigation
,createRefundRoleMount,createRefundStore};
