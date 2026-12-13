
"use strict";

const {
    createStudioPayPalOrder
} = require("./jcn-studio-v2-cod-order");

const {
    createStudioPayPalPayment
} = require("./jcn-studio-v2-paypal-payment");

const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REF = /^[A-Za-z0-9_-]{1,64}$/;
const { requiresBulkPaymentIsolation } = require("./unified-order-policy");

function isLocalRequest(req) {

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

        const port = Number(env.PORT || 5000);

        if (
            !Number.isInteger(port) ||
            port < 1 ||
            port > 65535
        ) {
            throw new Error("Invalid local port.");
        }

        return "http://127.0.0.1:" + port;
    }

    function paymentService(req) {

        return createStudioPayPalPayment({
            supabase,
            env,
            provider,
            getOrder,
            returnBase: baseUrl(),
            localRequest: isLocalRequest(req)
        });
    }

    function unavailable(res) {

        return res.status(503).json({
            success: false,
            message:
                "Customized payment unavailable. Check My Orders before retrying."
        });
    }

    // A. AUTHENTICATED ORDER AND PAYMENT CREATION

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
                    !UUID.test(customerId) ||
                    customerId !==
                        env.JCN_STUDIO_V2_PAYPAL_TEST_CUSTOMER_ID
                ) {
                    return res.status(403).json({
                        success: false
                    });
                }

                const order = await createStudioPayPalOrder({
                    supabase,
                    env,
                    customerId,
                    body: req.body,
                    localRequest: isLocalRequest(req)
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

    // B. AUTHENTICATED CAPTURE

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


    // AUTHENTICATED CUSTOMIZED PAYPAL CANCELLATION

    app.post(
        "/api/paypal/studio-v2/cancel-order",
        authenticate,

        async (req, res) => {

            res.set("Cache-Control", "no-store");

            try {

                // Reuse the existing development safety guard.
                // No PayPal provider request is performed.

                paymentService(req);

                const customerId =
                    String(req.customer?.id || "");

                const orderId =
                    String(req.body?.system_order_id || "");

                if (
                    !UUID.test(customerId) ||
                    customerId !==
                        env.JCN_STUDIO_V2_PAYPAL_TEST_CUSTOMER_ID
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

                // Bulk orders must use the separate locked ledger cancellation path.
                // Legacy PayPal columns can be NULL even after a bulk provider claim.
                if (requiresBulkPaymentIsolation(order) || order.paypal_refund_id || order.refunded_at) {
                    throw new Error("Bulk or refunded payment requires reconciliation before cancellation.");
                }

                // Never cancel a started or uncertain payment.

                const paymentFields = [
                    "paypal_order_id",
                    "paypal_capture_id",
                    "paypal_started_at",
                    "paypal_capture_started_at",
                    "paypal_verified_at",
                    "paypal_environment",
                    "paypal_amount_minor"
                ];

                if (
                    paymentFields.some(field =>
                        order[field] != null
                    )
                ) {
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

                const { data, error } = await supabase.rpc(
                    "jcn_studio_v2_cancel_paypal_v1",
                    {
                        p_order_id: orderId,
                        p_actor_id: customerId,
                        p_action: "cancel"
                    }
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


    // RESUME THE EXISTING CUSTOMIZED PAYMENT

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
                    !UUID.test(customerId) ||
                    customerId !==
                        env.JCN_STUDIO_V2_PAYPAL_TEST_CUSTOMER_ID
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
                        success: false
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

    // C. BROWSER RETURN
    // A GET request never captures money.
    // Frontend must authenticate and POST capture.

    app.get(
        "/api/paypal/studio-v2/success",

        (req, res) => {

            res.set("Cache-Control", "no-store");

            try {

                paymentService(req);

                const orderId = req.query?.system_order_id;
                const paypalId = req.query?.token;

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

    // D. CANCELLATION RETURN
    // Never mark the order paid or release stock here.

    app.get(
        "/api/paypal/studio-v2/cancel",

        (req, res) => {

            res.set("Cache-Control", "no-store");

            try {

                paymentService(req);

                const orderId = req.query?.system_order_id;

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

module.exports = {
    mountStudioPayPalRoutes,
    isLocalRequest
};
