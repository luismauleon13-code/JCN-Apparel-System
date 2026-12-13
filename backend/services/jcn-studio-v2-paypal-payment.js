"use strict";

const { createHash } = require("node:crypto");

const {
    cents,
    verifiedPayableTotal
} = require("./unified-order-policy");

const MAIN =
    "https://wxnhqntrydzzwzwrqghk.supabase.co";

const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REF = /^[A-Za-z0-9_-]{1,64}$/;

function requireValid(condition, message) {
    if (!condition) throw new Error(message);
}

function requestKey(value) {
    return createHash("sha256")
        .update(value)
        .digest("hex")
        .slice(0, 38);
}

function createStudioPayPalPayment({
    supabase,
    env,
    provider,
    getOrder,
    returnBase,
    localRequest = false
}) {

    // 01. LOCAL DEVELOPMENT SAFETY

    const allowedCustomer =
        env.JCN_STUDIO_V2_PAYPAL_TEST_CUSTOMER_ID;

    const merchant =
        env.JCN_STUDIO_V2_PAYPAL_MERCHANT_ID;

    requireValid(
        env.NODE_ENV === "development" &&
        !env.VERCEL &&
        !env.VERCEL_ENV &&
        !env.VERCEL_TARGET_ENV &&
        env.SUPABASE_URL === MAIN &&
        supabase.supabaseUrl === MAIN &&
        env.JCN_STAGING_LOCAL_ONLY !== "true" &&
        env.JCN_STUDIO_V2_DB_CONFIG_ENABLED === "true" &&
        env.JCN_STUDIO_V2_PAYPAL_ENABLED === "true" &&
        env.JCN_PAYPAL_CHECKOUT_MODE === "verified" &&
        env.JCN_PAYPAL_ENVIRONMENT === "live" &&
        env.JCN_PAYPAL_CAPSTONE_TEST_MODE === "false" &&
        localRequest === true &&
        UUID.test(String(allowedCustomer || "")) &&
        REF.test(String(merchant || "")),
        "Customized PayPal is not enabled in this environment."
    );

    const origin = new URL(returnBase);

    requireValid(
        origin.protocol === "http:" &&
        ["localhost", "127.0.0.1"].includes(origin.hostname) &&
        origin.origin === returnBase,
        "Invalid local payment return origin."
    );

    requireValid(
        typeof provider === "function" &&
        typeof getOrder === "function",
        "Payment dependencies unavailable."
    );

    // 02. VERIFIED CUSTOMIZED ORDER

    function checkOrder(order, customerId) {

        requireValid(
            order &&
            UUID.test(String(order.id || "")) &&
            order.user_id === allowedCustomer &&
            (!customerId || order.user_id === customerId) &&
            order.payment_method === "PayPal" &&
            order.stock_reserved_at,
            "Order ownership or reservation invalid."
        );

        const items = order.inventory_items;

        requireValid(
            Array.isArray(items) && items.length > 0,
            "Customized order items unavailable."
        );

        const reviewId = items[0].approved_design_id;
        const version = items[0].approved_design_version;

        let quantity = 0;
        let subtotal = 0;

        for (const item of items) {

            requireValid(
                item.source === "studio-v2" &&
                item.is_customized === true &&
                UUID.test(String(reviewId || "")) &&
                item.approved_design_id === reviewId &&
                item.custom_design_request_id === reviewId &&
                Number.isSafeInteger(version) &&
                version > 0 &&
                item.approved_design_version === version &&
                Number.isSafeInteger(item.quantity) &&
                item.quantity > 0,
                "Invalid approved design items."
            );

            quantity += item.quantity;

            subtotal +=
                cents(item.price, "Approved price", false) *
                item.quantity;
        }

        requireValid(
            quantity >= 1 && quantity < 10,
            "Bulk orders require the downpayment workflow."
        );

        requireValid(
            Number.isSafeInteger(subtotal) &&
            subtotal === cents(order.subtotal),
            "Approved subtotal mismatch."
        );

        return verifiedPayableTotal(order);
    }

    function checkPayable(order) {

        requireValid(
            ["Pending", "Pending Payment"].includes(order.status) &&
            ["Unpaid", "Pending"].includes(order.payment_status) &&
            !order.paypal_capture_id,
            "Order is not payable."
        );
    }

    // 03. ATOMIC DATABASE PAYMENT OPERATIONS

    async function rpc(name, args) {

        const { data, error } =
            await supabase.rpc(name, args);

        requireValid(
            !error && data,
            "Payment requires reconciliation."
        );

        return data;
    }

    function attempt(order, action, paypalId = null) {

        return rpc("jcn_paypal_attempt", {
            p_order_id: order.id,
            p_customer_id: order.user_id,
            p_environment: "live",
            p_action: action,
            p_paypal_id: paypalId
        });
    }

    function checkBinding(order, amount) {

        requireValid(
            order.paypal_environment === "live" &&
            Number(order.paypal_amount_minor) === cents(amount),
            "Saved payment amount or environment mismatch."
        );
    }

    // 04. VERIFY AUTHORITATIVE PAYPAL RESPONSE

    function verifyDetails(details, order, paypalId, amount) {

        const unit = details?.purchase_units?.[0];

        requireValid(
            REF.test(String(paypalId || "")) &&
            details?.id === paypalId &&
            details.intent === "CAPTURE" &&
            details.purchase_units?.length === 1 &&
            unit?.reference_id === order.id &&
            unit?.payee?.merchant_id === merchant &&
            unit?.amount?.currency_code === "PHP" &&
            unit.amount.value === amount,
            "PayPal merchant, reference or amount mismatch."
        );

        return unit;
    }

    function approvalUrl(details) {

        const link = details.links?.find(
            x => ["approve", "payer-action"].includes(x.rel)
        );

        requireValid(link?.href, "Approval URL unavailable.");

        const url = new URL(link.href);

        requireValid(
            ["https://www.paypal.com", "https://paypal.com"]
                .includes(url.origin) &&
            !url.username &&
            !url.password,
            "Invalid PayPal approval URL."
        );

        return url.href;
    }

    // 05. CREATE OR RESUME PAYMENT

    async function create(orderId, customerId) {

        requireValid(
            customerId === allowedCustomer,
            "Unauthorized payment customer."
        );

        let order = await getOrder(orderId);

        const amount = checkOrder(order, customerId);

        checkPayable(order);

        order = await attempt(order, "prepare");

        requireValid(
            order.id === orderId &&
            checkOrder(order, customerId) === amount,
            "Prepared order mismatch."
        );

        checkPayable(order);
        checkBinding(order, amount);

        let paypalId = order.paypal_order_id;

        if (!paypalId) {

            const created = await provider(
                "/v2/checkout/orders",
                {
                    method: "POST",

                    requestId: requestKey(
                        "studio-create-live-" + order.id
                    ),

                    body: {
                        intent: "CAPTURE",

                        purchase_units: [{
                            reference_id: order.id,
                            description: "JCN Customized Apparel",
                            amount: {
                                currency_code: "PHP",
                                value: amount
                            }
                        }],

                        payment_source: {
                            paypal: {
                                experience_context: {
                                    brand_name: "JCN Apparel",
                                    user_action: "PAY_NOW",
                                    shipping_preference: "NO_SHIPPING",

                                    return_url:
                                        returnBase +
                                        "/api/paypal/studio-v2/success?system_order_id=" +
                                        encodeURIComponent(order.id),

                                    cancel_url:
                                        returnBase +
                                        "/api/paypal/studio-v2/cancel?system_order_id=" +
                                        encodeURIComponent(order.id)
                                }
                            }
                        }
                    }
                }
            );

            paypalId = created?.id;
        }

        requireValid(
            REF.test(String(paypalId || "")),
            "Invalid PayPal order reference."
        );

        const details = await provider(
            "/v2/checkout/orders/" +
            encodeURIComponent(paypalId)
        );

        verifyDetails(details, order, paypalId, amount);

        if (!order.paypal_order_id) {

            const bound = await attempt(
                order,
                "bind",
                paypalId
            );

            requireValid(
                bound.id === order.id &&
                bound.paypal_order_id === paypalId,
                "PayPal order binding failed."
            );
        }

        if (["APPROVED", "COMPLETED"].includes(details.status)) {

            return {
                success: true,
                paypal_order_id: paypalId,
                actual_amount: amount,
                requires_capture_verification: true
            };
        }

        return {
            success: true,
            paypal_order_id: paypalId,
            actual_amount: amount,
            approve_url: approvalUrl(details)
        };
    }

    // 06. VERIFY AND CAPTURE PAYMENT

    async function capture(orderId, paypalId, customerId) {

        requireValid(
            customerId === allowedCustomer,
            "Unauthorized payment customer."
        );

        const order = await getOrder(orderId);

        const amount = checkOrder(order, customerId);

        checkBinding(order, amount);

        requireValid(
            REF.test(String(paypalId || "")) &&
            order.paypal_order_id === paypalId,
            "Payment reference mismatch."
        );

        const route =
            "/v2/checkout/orders/" +
            encodeURIComponent(paypalId);

        let details = await provider(route);

        let unit = verifyDetails(
            details, order, paypalId, amount
        );

        if (
            details.status === "APPROVED" &&
            !unit.payments?.captures?.length
        ) {

            checkPayable(order);

            const claim = await attempt(
                order,
                "claim",
                paypalId
            );

            if (claim.capture_claimed === true) {

                try {

                    await provider(route + "/capture", {
                        method: "POST",
                        body: {},
                        requestId: requestKey(
                            "studio-capture-live-" + paypalId
                        )
                    });

                } catch {

                    // Never assume payment succeeded.
                    // Read authoritative PayPal state below.
                }
            }

            details = await provider(route);

            unit = verifyDetails(
                details, order, paypalId, amount
            );
        }

        const captures =
            unit.payments?.captures || [];

        const receipt = captures[0];

        requireValid(
            details.status === "COMPLETED" &&
            captures.length === 1 &&
            receipt.status === "COMPLETED" &&
            REF.test(String(receipt.id || "")) &&
            receipt.amount?.currency_code === "PHP" &&
            receipt.amount.value === amount &&
            (!order.paypal_capture_id ||
             order.paypal_capture_id === receipt.id),
            "Payment not verified. Do not pay again."
        );

        // 07. ATOMIC PAYMENT SETTLEMENT

        const saved = await rpc(
            "jcn_paypal_settle_capture",
            {
                p_order_id: order.id,
                p_actor_id: order.user_id,
                p_as_admin: false,
                p_environment: "live",
                p_paypal_id: paypalId,
                p_capture_id: receipt.id,
                p_amount_minor: cents(amount),
                p_currency: "PHP"
            }
        );

        requireValid(
            saved.id === order.id &&
            saved.payment_status === "Paid" &&
            saved.paypal_capture_id === receipt.id &&
            !["Cancelled", "Canceled"].includes(saved.status),
            "Payment requires reconciliation."
        );

        return {
            success: true,
            payment_status: saved.payment_status,
            status: saved.status,
            order_number: saved.order_number || saved.id,
            amount,
            paypal_capture_id: receipt.id
        };
    }

    return { create, capture };
}

module.exports = {
    createStudioPayPalPayment
};
