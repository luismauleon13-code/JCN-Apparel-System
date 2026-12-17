
'use strict';

// =========================================================
// JCN BULK WORKFLOW EXECUTION
// =========================================================

const {
    readonly,
    project,
    mainPreviewEnvironment
} = require('./jcn-bulk-wiring-preview');

const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const KEY = /^[A-Za-z0-9_-]{16,128}$/;

// =========================================================
// RELEASE CONFIGURATION
// =========================================================

// Separate release controls.
// Keep disabled until the database integration is ready.

const PREPAYMENT_RELEASED = true;
const WORKFLOW_RELEASED = true; // environment and database commercial gates still required

const PREPAYMENT_ACTIONS = new Set([
    'customer-summary',
    'list-colors',
    'cancel',
    'expire',
    'checkout',
    'confirm-colors'
]);

// =========================================================
// VALIDATION HELPERS
// =========================================================

const exact = (o, k) =>
    o !== null &&
    typeof o === 'object' &&
    !Array.isArray(o) &&
    Object.keys(o).sort().join('|') ===
        k.slice().sort().join('|');

const obj = o =>
    o !== null &&
    typeof o === 'object' &&
    !Array.isArray(o);

const invalid = () =>
    new Error(
        'Bulk workflow unavailable; verify current order before retrying.'
    );

const validId = v =>
    typeof v === 'string' &&
    UUID.test(v);

const actorOK = (actor, roles) =>
    actor &&
    validId(actor.id) &&
    actor.status === 'active' &&
    roles.includes(actor.role);

// =========================================================
// STAFF ROLE PERMISSIONS
// =========================================================

const allowedRoles = Object.freeze({

    'confirm-colors': Object.freeze([
        'inventory_staff',
        'admin'
    ]),

    'verify-order': Object.freeze([
        'cashier',
        'admin'
    ]),

    start: Object.freeze([
        'inventory_staff',
        'admin'
    ]),

    ready: Object.freeze([
        'inventory_staff',
        'admin'
    ]),

    release: Object.freeze([
        'cashier',
        'admin'
    ])
});

// =========================================================
// CUSTOMER CHECKOUT VALIDATION
// =========================================================

const validCheckout = body =>

    (exact(body, [
        'customer_phone',
        'items',
        'payment_method',
        'shipping_address',
        'total_amount'
    ]) || exact(body, ['customer_phone','items','payment_method','shipping_address','total_amount','bulk_payment_mode'])) &&
    (!Object.hasOwn(body,'bulk_payment_mode') || ['deposit','full'].includes(body.bulk_payment_mode)) &&

    body.payment_method === 'PayPal' &&

    Array.isArray(body.items) &&
    body.items.length >= 1 &&
    body.items.length <= 30 &&
    body.items.every(obj) &&

    typeof body.customer_phone === 'string' &&
    body.customer_phone.length <= 64 &&

    typeof body.shipping_address === 'string' &&
    body.shipping_address.length <= 4096 &&

    typeof body.total_amount === 'number' &&
    Number.isFinite(body.total_amount) &&
    body.total_amount > 0;

// =========================================================
// INVENTORY CHECKLIST VALIDATION
// =========================================================

const checklist = items =>

    Array.isArray(items) &&
    items.length >= 1 &&
    items.length <= 30 &&

    items.every(index =>
        Number.isInteger(index) &&
        index >= 0 &&
        index < items.length
    ) &&

    new Set(items).size === items.length;

// =========================================================
// STAFF OPERATION VALIDATION
// =========================================================

function validStaff(action, body) {

    if (
        !Object.hasOwn(allowedRoles, action) ||
        !validId(body?.orderId)
    ) {
        return false;
    }

    // Physical garment color confirmation.

    if (action === 'confirm-colors') {

        return (

            exact(body, [
                'orderId',
                'expectedItems',
                'checked'
            ]) &&

            Array.isArray(body.expectedItems) &&
            body.expectedItems.length >= 1 &&
            body.expectedItems.length <= 30 &&
            body.expectedItems.every(obj) &&

            checklist(body.checked) &&

            body.checked.length ===
                body.expectedItems.length
        );
    }

    const extras = action === 'ready'
        ? ['checked']
        : ['verify-order', 'release'].includes(action)
            ? ['key']
            : [];

    return (

        exact(body, [
            'orderId',
            'revision',
            ...extras
        ]) &&

        Number.isInteger(body.revision) &&
        body.revision >= 0 &&
        body.revision <= 2147483647 &&

        (
            !extras.includes('key') ||
            (
                typeof body.key === 'string' &&
                KEY.test(body.key)
            )
        ) &&

        (
            !extras.includes('checked') ||
            checklist(body.checked)
        )
    );
}

// =========================================================
// SEPARATE WORKFLOW ENVIRONMENT GATES
// =========================================================

function prepaymentEnabled(env, supabase) {

    return (

        mainPreviewEnvironment(env, supabase) &&

        env.JCN_BULK_PREPAYMENT_ENABLED === 'true' &&

        // Do not combine pre-payment mode
        // with live payment activation.

        env.JCN_BULK_LIVE_ENABLED !== 'true'
    );
}

function fullWorkflowEnabled(env, supabase) {

    return (

        mainPreviewEnvironment(env, supabase) &&

        env.JCN_BULK_LIVE_ENABLED === 'true' &&

        env.JCN_BULK_ONE_PESO_OWNER_APPROVED === 'true' &&
        env.JCN_BULK_COMMERCIAL_PROMOTION_ENABLED === 'true' &&
        env.JCN_BULK_COMMERCIAL_FULL_PAYMENT_ENABLED === 'true' &&
        !env.JCN_BULK_AUTHORIZED_TEST_ORDER_ID && env.NODE_TLS_REJECT_UNAUTHORIZED !== '0'
    );
}

// =========================================================
// CREATE TRUSTED WORKFLOW EXECUTION
// =========================================================

function createWorkflowExecution({
    env = process.env,
    supabase,
    prepare,
    invoke,
    mode = 'full'
}) {

    if (
        typeof prepare !== 'function' ||
        typeof invoke !== 'function' ||
        !['prepayment', 'full'].includes(mode)
    ) {
        throw invalid();
    }

    // =====================================================
    // WORKFLOW OPERATION GATE
    // =====================================================

    const gate = action => {

        if (mode === 'prepayment') {

            if (
                !prepaymentEnabled(env, supabase) ||
                !PREPAYMENT_ACTIONS.has(action)
            ) {
                throw invalid();
            }

            return;
        }

        if (!fullWorkflowEnabled(env, supabase) || (['verify-order','start','ready','release'].includes(action) && env.JCN_BULK_STAFF_RELEASE_ENABLED !== 'true')) {
            throw invalid();
        }
    };

    // =====================================================
    // RESTRICTED DATABASE INVOCATION
    // =====================================================

    async function call(action, name, args) {

        gate(action);

        const result = await invoke(name, args);

        if (!obj(result)) {
            throw invalid();
        }

        return result;
    }

    return Object.freeze({

        mode,

        // =================================================
        // CUSTOMER — ACTUAL BULK ORDER CREATION
        // =================================================

        async customerSummary(actor, orderId) {
            gate('customer-summary');
            if (!actorOK(actor,['customer']) || !validId(orderId)) throw invalid();
            const r = await call('customer-summary','jcn_order_private.bulk_customer_summary_gateway_v1', {p_order_id:orderId,p_customer_id:actor.id});
            const amounts=['subtotal_minor','shipping_minor','total_minor','display_downpayment_minor','display_initial_due_minor','display_balance_due_minor','actual_initial_due_minor','actual_balance_due_minor','actual_paid_minor'];
            if (r.order_id!==orderId || typeof r.order_number!=='string' || !r.order_number ||
                r.environment!=='live' || r.pricing_policy!=='bulk-one-peso-per-stage-v1' ||
                !Number.isInteger(r.custom_quantity) || r.custom_quantity<10 || r.custom_quantity>30 ||
                !amounts.every(k=>Number.isSafeInteger(r[k]) && r[k]>=0) || r.subtotal_minor<=0 ||
                r.subtotal_minor+r.shipping_minor!==r.total_minor ||
                r.display_downpayment_minor!==Math.ceil(r.subtotal_minor/2) ||
                r.display_initial_due_minor!==r.display_downpayment_minor+r.shipping_minor ||
                r.display_balance_due_minor!==r.subtotal_minor-r.display_downpayment_minor ||
                r.display_initial_due_minor+r.display_balance_due_minor!==r.total_minor ||
                r.actual_initial_due_minor!==100 || r.actual_balance_due_minor!==100 || r.actual_paid_minor!==0 ||
                !['Pending','Unpaid'].includes(r.payment_status) || r.order_status!=='Pending Payment' ||
                typeof r.color_confirmed!=='boolean' || typeof r.reservation_active!=='boolean' ||
                typeof r.payment_expires_at!=='string' || !Number.isFinite(Date.parse(r.payment_expires_at)) ||
                r.payment_enabled!==false || r.actual_payments_enabled!==false) throw invalid();
            return Object.fromEntries(['order_id','order_number','environment','pricing_policy','custom_quantity',...amounts,'payment_status','order_status','color_confirmed','reservation_active','payment_expires_at','payment_enabled','actual_payments_enabled'].map(k=>[k,r[k]]));
        },

        async listPendingColors(actor) {
            gate('list-colors');
            if (!actorOK(actor, ['inventory_staff','admin'])) throw invalid();
            const result = await call('list-colors', 'jcn_order_private.bulk_pending_colors_gateway_v1', {p_actor_id: actor.id});
            if (!Array.isArray(result.orders) || result.orders.length > 50) throw invalid();
            const seen = new Set();
            const orders = result.orders.map(order => {
                if (!obj(order) || !validId(order.id) || seen.has(order.id) ||
                    typeof order.order_number !== 'string' || !order.order_number ||
                    !Number.isInteger(order.custom_quantity) || order.custom_quantity < 10 || order.custom_quantity > 30 ||
                    typeof order.payment_expires_at !== 'string' || !Number.isFinite(Date.parse(order.payment_expires_at)) ||
                    !Array.isArray(order.inventory_items) || order.inventory_items.length < 1 || order.inventory_items.length > 30 ||
                    !order.inventory_items.every(item => obj(item) && typeof item.color === 'string' && item.color.trim() && typeof item.size === 'string' && item.size.trim() && /^[1-9][0-9]?$/.test(String(item.quantity))) ||
                    order.inventory_items.reduce((sum,item) => sum + Number(item.quantity),0) !== order.custom_quantity) throw invalid();
                seen.add(order.id);
                return {id:order.id, order_number:order.order_number, custom_quantity:order.custom_quantity, payment_expires_at:order.payment_expires_at, inventory_items:order.inventory_items};
            });
            return {orders};
        },

        async cancel(action, actor, body) {

            if (
                !['cancel','expire'].includes(action) ||
                !exact(body, ['orderId']) ||
                !validId(body.orderId)
            ) throw invalid();

            gate(action);

            const customerAction = action === 'cancel';

            if (
                !actorOK(
                    actor,
                    customerAction ? ['customer'] : ['admin']
                )
            ) throw invalid();

            const result = await call(
                action,

                customerAction
                    ? 'jcn_order_private.bulk_customer_cancel_gateway_v1'
                    : 'jcn_order_private.bulk_admin_expire_gateway_v1',

                customerAction
                    ? {
                        p_order_id: body.orderId,
                        p_customer_id: actor.id
                    }
                    : {
                        p_order_id: body.orderId,
                        p_actor_id: actor.id
                    }
            );

            if (
                result.order_id !== body.orderId ||
                result.status !== 'Cancelled' ||
                result.stock_restored !== true ||
                typeof result.replayed !== 'boolean' ||
                !['Pending','Unpaid','Expired'].includes(result.payment_status)
            ) throw invalid();

            return {
                order_id: result.order_id,
                status: result.status,
                payment_status: result.payment_status,
                stock_restored: true,
                replayed: result.replayed
            };
        },

        async checkout(actor, body) {

            gate('checkout');

            if (
                !actorOK(actor, ['customer']) ||
                !validCheckout(body)
            ) {
                throw invalid();
            }

            // Verify the approved design, shipping,
            // inventory requirements and authoritative quote.

            const {bulk_payment_mode: paymentMode = 'deposit', ...quoteBody} = body;
            // Full choice is server-gated. Do not create an unavailable payment plan.
            if (paymentMode === 'full' && (mode !== 'full' || env.JCN_BULK_COMMERCIAL_FULL_PAYMENT_ENABLED !== 'true')) throw invalid();
            const snapshot = await prepare({

                supabase: readonly(supabase),

                customerId: actor.id,

                body: quoteBody,

                env,

                localRequest: true
            });

            const quote = project(
                snapshot,
                actor.id
            );

            const payload = snapshot.rpc_args;

            if (

                !exact(payload, [
                    'p_customer_id',
                    'p_review_id',
                    'p_version',
                    'p_request_id',
                    'p_expected_design',
                    'p_expected_address',
                    'p_payload'
                ]) ||

                payload.p_customer_id !== actor.id ||

                !Number.isInteger(payload.p_version) ||

                payload.p_version < 1 ||

                payload.p_version > 2147483647 ||

                !obj(payload.p_payload) ||

                Math.round(
                    Number(payload.p_payload.total_amount) * 100
                ) !== quote.total_minor

            ) {
                throw invalid();
            }

            payload.p_payload = {...payload.p_payload, bulk_payment_mode: paymentMode};

            // The database is responsible for atomic
            // order creation and duplicate protection.

            const result = await call(

                'checkout',

                'public.jcn_bulk_production_commit_v1',

                payload
            );

            if (

                !validId(result.id) ||

                typeof result.order_number !== 'string' ||

                !result.order_number ||

                Math.round(
                    Number(result.total_amount) * 100
                ) !== quote.total_minor ||

                ![
                    'Pending Payment',
                    'Pending',
                    'Preparing',
                    'Processing',
                    'To Ship',
                    'To Receive',
                    'Completed'
                ].includes(result.status)

            ) {
                throw invalid();
            }

            // A pre-payment response must never imply
            // that payment or preparation has completed.

            if (
                mode === 'prepayment' &&
                result.status !== 'Pending Payment'
            ) {
                throw invalid();
            }

            return {

                id: result.id,

                order_number: result.order_number,

                total_amount: result.total_amount,

                status: result.status
            };
        },

        // =================================================
        // INVENTORY, CASHIER AND ADMIN WORKFLOW
        // =================================================

        async staff(action, actor, body) {

            gate(action);

            if (
                !validStaff(action, body) ||
                !actorOK(actor, allowedRoles[action])
            ) {
                throw invalid();
            }

            // =============================================
            // INVENTORY — PHYSICAL COLOR CONFIRMATION
            // =============================================

            if (action === 'confirm-colors') {

                const result = await call(

                    action,

                    'jcn_order_private.bulk_confirm_colors_v1',

                    {

                        p_order_id: body.orderId,

                        p_actor_id: actor.id,

                        p_expected_items:
                            body.expectedItems,

                        p_checked: body.checked
                    }
                );

                if (

                    result.order_id !== body.orderId ||

                    result.confirmed !== true ||

                    result.actor_id !== actor.id ||

                    typeof result.confirmed_at !== 'string'

                ) {
                    throw invalid();
                }

                return {

                    order_id: result.order_id,

                    confirmed: true,

                    actor_id: result.actor_id,

                    confirmed_at: result.confirmed_at
                };
            }

            // =============================================
            // FULL WORKFLOW OPERATIONS
            // =============================================

            // Cashier verification, preparation and release
            // cannot execute through pre-payment mode.

            if (mode !== 'full') {
                throw invalid();
            }

            const result = await call(

                action,

                'jcn_order_private.bulk_b51_staff_action_v1',

                {

                    p_order_id: body.orderId,

                    p_actor_id: actor.id,

                    p_action: action,

                    p_revision: body.revision,

                    p_key: body.key ?? null,

                    p_checked: body.checked ?? null
                }
            );

            if (

                result.id !== body.orderId ||

                ![
                    'Pending',
                    'Preparing',
                    'Processing',
                    'To Ship'
                ].includes(result.status) ||

                !Number.isInteger(
                    result.cashier_revision
                ) ||

                !Number.isInteger(
                    result.inventory_revision
                )

            ) {
                throw invalid();
            }

            const fields = [

                'id',

                'order_number',

                'status',

                'payment_status',

                'inventory_preparation',

                'cashier_revision',

                'inventory_revision',

                'cashier_verified_at',

                'inventory_prepared_at',

                'cashier_released_at'
            ];

            return Object.fromEntries(

                fields

                    .filter(key =>
                        Object.hasOwn(result, key)
                    )

                    .map(key => [
                        key,
                        result[key]
                    ])
            );
        }
    });
}

// =========================================================
// SERVER WORKFLOW COMPOSITION
// =========================================================

function createWorkflowMount({
    env = process.env,
    supabase,
    prepare
} = {}) {

    return () => {

        let mode = null;

        // Full workflow remains independently locked.

        if (
            WORKFLOW_RELEASED &&
            fullWorkflowEnabled(env, supabase)
        ) {

            mode = 'full';

        } else if (

            PREPAYMENT_RELEASED &&
            prepaymentEnabled(env, supabase)

        ) {

            mode = 'prepayment';
        }

        if (!mode) {
            return null;
        }

        if (typeof prepare !== 'function') {
            throw invalid();
        }

        const db = require(
            './jcn-bulk-workflow-db.cjs'
        ).createWorkflowDb({

            env,

            mode
        });

        return createWorkflowExecution({

            env,

            supabase,

            prepare,

            invoke: db.invoke,

            mode
        });
    };
}

// =========================================================
// EXPORTS
// =========================================================

module.exports = {

    createWorkflowExecution,

    createWorkflowMount,

    validCheckout,

    validStaff,

    allowedRoles,

    actorOK
};
