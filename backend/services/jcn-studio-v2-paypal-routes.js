"use strict";

const {
    createStudioPayPalOrder
} = require("./jcn-studio-v2-cod-order");

const {
    createStudioPayPalPayment
} = require("./jcn-studio-v2-paypal-payment");

const {
    requiresBulkPaymentIsolation
} = require("./unified-order-policy");

const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REF = /^[A-Za-z0-9_-]{1,64}$/;

function isLocalRequest(req,env) {
    if(env.VERCEL||env.VERCEL_ENV||env.NODE_ENV==='production')return require('./jcn-production-origin.cjs').hostedRequest(req,env);

    const loopback = [
        "127.0.0.1",
        "::1",
        "::ffff:127.0.0.1"
    ];

    return (
        loopback.includes(req.socket?.remoteAddress) &&
        loopback.includes(req.socket?.localAddress) &&
        !req.headers?.["x-forwarded-for"] &&
        !req.headers?.forwarded
    );
}

function mountStudioPayPalRoutes({
    app,
    supabase,
    env,
    authenticate,
    provider,
    getOrder
}) {

    function baseUrl() {

        if(require('./jcn-production-origin.cjs').production(env))return require('./jcn-production-origin.cjs').SITE;
        if(env.JCN_REGULAR_PAYPAL_RETURN_ORIGIN==='http://localhost:5500' && env.NODE_ENV==='development' && !env.VERCEL && env.JCN_STUDIO_V2_REVIEW_ENV==='normal-local')return 'http://localhost:5500';
        const port = Number(env.PORT || 5500);

        if (
            !Number.isInteger(port) ||
            port < 1 ||
            port > 65535
        ) {
            throw new Error("Invalid local port.");
        }

        return "http://localhost:" + port;
    }

    function isCustomerAllowed(customerId) {
        return UUID.test(customerId) && (
            env.JCN_STUDIO_V2_PAYPAL_GLOBAL_ACCOUNTS_ENABLED === "true" ||
            customerId === env.JCN_STUDIO_V2_PAYPAL_TEST_CUSTOMER_ID
        );
    }

    function promotionEnabled() {
        return env.JCN_STUDIO_V2_PAYPAL_ONE_PESO_ENABLED === "true" &&
            env.JCN_STUDIO_V2_PAYPAL_ONE_PESO_OWNER_APPROVED === "true";
    }

    function paymentService(req) {
        if (!env.PAYPAL_CLIENT_ID || !env.PAYPAL_CLIENT_SECRET ||
            env.JCN_CAPSTONE_DEMO_CHECKOUT_ENABLED === "true") {
            throw new Error("Customized payment configuration unavailable.");
        }
        return createStudioPayPalPayment({
            supabase,
            env,
            provider,
            getOrder,
            returnBase: baseUrl(),
            localRequest: isLocalRequest(req,env)
        });
    }

    function unavailable(res) {

        return res.status(503).json({
            success: false,
            message:
                "Customized payment unavailable. Check My Orders before retrying."
        });
    }

    // Configuration probe only: no order creation, stock reservation or PayPal call.
    app.get(
        "/api/paypal/studio-v2/capabilities",
        authenticate,
        (req, res) => {
            res.set("Cache-Control", "no-store");
            const customerId = String(req.customer?.id || "");
            let enabled = false;
            if (promotionEnabled() && isCustomerAllowed(customerId)) {
                try {
                    paymentService(req);
                    enabled = true;
                } catch { /* Fail closed. */ }
            }
            return res.json({ success: true, enabled, currency: "PHP",
                pricing_policy: "studio-v2-paypal-one-peso-v1", actual_amount: "1.00", min_quantity: 1,
                max_quantity: 9, bulk_enabled: false });
        }
    );

    /* =====================================================
       A. AUTHENTICATED ORDER AND PAYMENT CREATION
    ===================================================== */

    app.post(
        "/api/paypal/studio-v2/checkout",
        authenticate,

        async (req, res) => {

            res.set("Cache-Control", "no-store");

            let orderId = null;

            try {

                const payment = paymentService(req);

                const customerId =
                    String(req.customer?.id || "");

                if (
                    !isCustomerAllowed(customerId)
                ) {
                    return res.status(403).json({
                        success: false
                    });
                }

                if (!promotionEnabled()) return unavailable(res);
                const order = await createStudioPayPalOrder({
                    supabase,
                    env,
                    customerId,
                    body: req.body,
                    localRequest: isLocalRequest(req,env)
                });

                orderId = order.id;

                const result = await payment.create(
                    orderId,
                    customerId
                );

                return res.json({
                    ...result,
                    order_id: orderId,
                    order_number: order.order_number
                });

            } catch (error) {

                return res.status(409).json({
                    success: false,
                    order_id: orderId,
                    message:
                        "Checkout could not be confirmed. Check My Orders before retrying."
                });
            }
        }
    );

    /* =====================================================
       B. AUTHENTICATED CAPTURE
    ===================================================== */

    app.post(
        "/api/paypal/studio-v2/capture",
        authenticate,

        async (req, res) => {

            res.set("Cache-Control", "no-store");

            try {

                const payment = paymentService(req);

                const customerId =
                    String(req.customer?.id || "");

                const orderId =
                    req.body?.system_order_id;

                const paypalId =
                    req.body?.paypal_order_id;

                if (
                    !UUID.test(String(orderId || "")) ||
                    !REF.test(String(paypalId || ""))
                ) {
                    return res.status(400).json({
                        success: false,
                        message: "Invalid payment reference."
                    });
                }

                return res.json(
                    await payment.capture(
                        orderId,
                        paypalId,
                        customerId
                    )
                );

            } catch {

                return unavailable(res);
            }
        }
    );

    /* =====================================================
       C. AUTHENTICATED CUSTOMIZED PAYPAL CANCELLATION
    ===================================================== */

    app.post(
        "/api/paypal/studio-v2/cancel-order",
        authenticate,

        async (req, res) => {

            res.set("Cache-Control", "no-store");

            try {

                // Reuse the existing development safety guard.
                // Verify existing provider references before cancellation.

                paymentService(req);

                const customerId =
                    String(req.customer?.id || "");

                const orderId =
                    String(req.body?.system_order_id || "");

                if (
                    !isCustomerAllowed(customerId)
                ) {
                    return res.status(403).json({
                        success: false,
                        message: "Unauthorized cancellation."
                    });
                }

                if (!UUID.test(orderId)) {

                    return res.status(400).json({
                        success: false,
                        message: "Invalid order reference."
                    });
                }

                const order = await getOrder(orderId);

                if (
                    !order ||
                    order.id !== orderId ||
                    order.user_id !== customerId
                ) {
                    return res.status(404).json({
                        success: false,
                        message: "Order not found."
                    });
                }

                // Verify approved customized order identity.

                if (
                    order.payment_method !== "PayPal" ||
                    !order.stock_reserved_at ||
                    !UUID.test(
                        String(order.checkout_request_id || "")
                    ) ||
                    !Array.isArray(order.inventory_items) ||
                    !order.inventory_items.length ||
                    order.inventory_items.some(item =>
                        item.source !== "studio-v2" ||
                        item.is_customized !== true ||
                        item.approved_design_id !==
                            order.checkout_request_id
                    )
                ) {
                    throw new Error(
                        "Invalid customized payment order."
                    );
                }

                // Bulk orders must use the separate locked
                // ledger cancellation path.
                // Legacy PayPal columns can be NULL even
                // after a bulk provider claim.

                if (
                    requiresBulkPaymentIsolation(order) ||
                    order.paypal_refund_id ||
                    order.refunded_at
                ) {
                    throw new Error(
                        "Bulk or refunded payment requires reconciliation before cancellation."
                    );
                }

                                // JCN_MC_STUDIO_CANCEL_V1
                let verifiedPayPalId = null;

                if (order.paypal_order_id != null) {

                    if (order.status !== "Cancelled") {
                        verifiedPayPalId =
                            await paymentService(req)
                                .verifyUnpaidCancellation(
                                    order,
                                    customerId
                                );
                    } else {
                        return res.json({
                            success: true,
                            order_id: orderId,
                            status: "Cancelled"
                        });
                    }

                } else if ([
                    "paypal_capture_id",
                    "paypal_started_at",
                    "paypal_capture_started_at",
                    "paypal_verified_at",
                    "paypal_environment",
                    "paypal_amount_minor"
                ].some(field => order[field] != null)) {

                    throw new Error(
                        "Payment reconciliation required before cancellation."
                    );
                }

const alreadyCancelled =
                    order.status === "Cancelled";

                if (
                    ![
                        "Pending",
                        "Unpaid",
                        "Failed",
                        "Expired"
                    ].includes(order.payment_status)
                ) {
                    throw new Error(
                        "Order is not eligible for cancellation."
                    );
                }

                if (
                    !alreadyCancelled &&
                    ![
                        "Pending",
                        "Pending Payment"
                    ].includes(order.status)
                ) {
                    throw new Error(
                        "Order is no longer awaiting payment."
                    );
                }

                // The database must repeat the checks under
                // an order lock and restore stock atomically.
                // Never modify stock directly from this route.

                const cancellationArgs = {
                    p_order_id: orderId,
                    p_actor_id: customerId,
                    p_action: "cancel"
                };

                if (verifiedPayPalId) {
                    cancellationArgs.p_verified_paypal_id =
                        verifiedPayPalId;
                }

                const { data, error } = await supabase.rpc(
                    verifiedPayPalId
                        ? "jcn_studio_v2_paypal_cancel_verified_v1"
                        : "jcn_studio_v2_cancel_paypal_v1",
                    cancellationArgs
                );

                if (
                    error ||
                    !data ||
                    data.id !== orderId ||
                    data.user_id !== customerId ||
                    data.status !== "Cancelled"
                ) {
                    throw new Error(
                        "Cancellation could not be confirmed."
                    );
                }

                return res.json({
                    success: true,
                    order_id: orderId,
                    status: "Cancelled",
                    message: "Order cancellation confirmed."
                });

            } catch {

                return res.status(409).json({
                    success: false,
                    message:
                        "Cancellation unavailable. Check My Orders or contact JCN support."
                });
            }
        }
    );

    /* =====================================================
       D. RESUME EXISTING CUSTOMIZED PAYMENT
    ===================================================== */

    app.post(
        "/api/paypal/studio-v2/resume",
        authenticate,

        async (req, res) => {

            res.set("Cache-Control", "no-store");

            try {

                const payment = paymentService(req);

                const customerId =
                    String(req.customer?.id || "");

                const orderId =
                    String(req.body?.system_order_id || "");

                if (
                    !isCustomerAllowed(customerId)
                ) {
                    return res.status(403).json({
                        success: false
                    });
                }

                if (!UUID.test(orderId)) {

                    return res.status(400).json({
                        success: false
                    });
                }

                const order = await getOrder(orderId);

                if (
                    !order ||
                    order.id !== orderId ||
                    order.user_id !== customerId
                ) {
                    return res.status(404).json({
                        success: false,
                        message: "Order not found."
                    });
                }

                if (
                    order.payment_method !== "PayPal" ||
                    !order.stock_reserved_at ||
                    !["Pending", "Pending Payment"]
                        .includes(order.status) ||
                    !["Pending", "Unpaid"]
                        .includes(order.payment_status) ||
                    order.paypal_capture_id ||
                    order.paypal_capture_started_at ||
                    order.paypal_verified_at ||
                    !Array.isArray(order.inventory_items) ||
                    !order.inventory_items.length ||
                    order.inventory_items.some(item =>
                        item.source !== "studio-v2" ||
                        item.is_customized !== true
                    )
                ) {
                    throw new Error(
                        "Payment requires verification or reconciliation."
                    );
                }

                // Reuse the existing order.
                // Never create another system order.

                const result = await payment.create(
                    orderId,
                    customerId
                );

                if (
                    order.paypal_order_id &&
                    result.paypal_order_id !==
                        order.paypal_order_id
                ) {
                    throw new Error(
                        "Existing PayPal reference mismatch."
                    );
                }

                return res.json({
                    ...result,
                    order_id: orderId
                });

            } catch {

                return res.status(409).json({
                    success: false,
                    message:
                        "Unable to resume payment safely. Verify the existing payment or contact JCN support."
                });
            }
        }
    );

    /* =====================================================
       E. PAYPAL SUCCESS BROWSER RETURN

       A GET request never captures money.
       Frontend must authenticate and POST capture.
    ===================================================== */

    app.get(
        "/api/paypal/studio-v2/success",

        (req, res) => {

            res.set("Cache-Control", "no-store");

            try {

                paymentService(req);

                const orderId =
                    req.query?.system_order_id;

                const paypalId =
                    req.query?.token;

                if (
                    typeof orderId !== "string" ||
                    typeof paypalId !== "string" ||
                    !UUID.test(orderId) ||
                    !REF.test(paypalId)
                ) {
                    return res.status(400).send(
                        "Invalid payment return."
                    );
                }

                const query = new URLSearchParams({
                    studio_paypal: "returned",
                    order_id: orderId,
                    paypal_order_id: paypalId
                });

                return res.redirect(
                    303,
                    baseUrl() +
                    "/customer/html/customer-orders.html?" +
                    query
                );

            } catch {

                return res.status(503).send(
                    "Payment verification unavailable."
                );
            }
        }
    );

    /* =====================================================
       F. PAYPAL CANCELLATION RETURN

       Never mark the order paid or release stock here.
    ===================================================== */

    app.get(
        "/api/paypal/studio-v2/cancel",

        (req, res) => {

            res.set("Cache-Control", "no-store");

            try {

                paymentService(req);

                const orderId =
                    req.query?.system_order_id;

                if (
                    typeof orderId !== "string" ||
                    !UUID.test(orderId)
                ) {
                    return res.status(400).send(
                        "Invalid order reference."
                    );
                }

                const query = new URLSearchParams({
                    studio_paypal: "cancelled",
                    order_id: orderId
                });

                return res.redirect(
                    303,
                    baseUrl() +
                    "/customer/html/customer-orders.html?" +
                    query
                );

            } catch {

                return res.status(503).send(
                    "Payment return unavailable."
                );
            }
        }
    );
}

/* =====================================================
   MODULE EXPORTS
===================================================== */

module.exports = {
    mountStudioPayPalRoutes,
    isLocalRequest
};