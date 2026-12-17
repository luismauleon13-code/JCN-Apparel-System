"use strict";

const { createHash } = require("node:crypto");

const {
    prepareStudioCapstoneOrder
} = require("./jcn-studio-v2-cod-order");

const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REF = /^[A-Za-z0-9_-]{1,64}$/;

const MAIN_ORIGIN =
    "https://wxnhqntrydzzwzwrqghk.supabase.co";

const LOCAL_ORIGIN =
    "http://localhost:5500";

const HOSTED_ORIGIN =
    "https://jcn-apparel-system.vercel.app";

const TEST_AMOUNT = "1.00";

const TEST_MINOR = 100;

const TABLE = "jcn_capstone_demo_orders";


/* =========================================================
   01. SHARED VALIDATION
========================================================= */

function check(condition, message, status = 409) {

    if (!condition) {

        const error = new Error(message);

        error.status = status;

        throw error;
    }
}


function requestKey(value) {

    return createHash("sha256")

        .update(value)

        .digest("hex")

        .slice(0, 38);
}


/* =========================================================
   02. PERSISTENT CAPSTONE PAYMENT SERVICE
========================================================= */

function createCapstoneDemoPayment({

    supabase,

    env = process.env,

    provider,

    demoOrigin,

    localRequest = false

}) {

    /* =====================================================
       03. ENVIRONMENT AND FEATURE PROTECTION
    ===================================================== */

    function verifyEnvironment() {

        const local =

            env.NODE_ENV === "development" &&

            !env.VERCEL &&

            !env.VERCEL_ENV &&

            !env.VERCEL_TARGET_ENV &&

            localRequest === true &&

            demoOrigin === LOCAL_ORIGIN;


        const hosted =

            env.NODE_ENV === "production" &&

            env.VERCEL === "1" &&

            env.VERCEL_ENV === "production" &&

            demoOrigin === HOSTED_ORIGIN;


        check(

            (local || hosted) &&

            demoOrigin === env.JCN_CAPSTONE_DEMO_ORIGIN &&

            env.JCN_CAPSTONE_DEMO_CHECKOUT_ENABLED === "true" &&

            env.JCN_PAYPAL_CAPSTONE_TEST_MODE === "true" &&

            env.JCN_PAYPAL_ENVIRONMENT === "live" &&

            env.JCN_PAYPAL_CHECKOUT_MODE === "verified" &&

            env.JCN_REGULAR_PAYPAL_ENABLED === "false" &&

            env.JCN_REGULAR_PAYPAL_OWNER_APPROVED === "false" &&

            env.JCN_STUDIO_V2_PAYPAL_ENABLED === "false" &&

            env.JCN_STUDIO_V2_DB_CONFIG_ENABLED === "true" &&

            env.JCN_STAGING_LOCAL_ONLY !== "true" &&

            env.SUPABASE_URL === MAIN_ORIGIN &&

            supabase?.supabaseUrl === MAIN_ORIGIN &&

            REF.test(env.JCN_PAYPAL_CAPSTONE_MERCHANT_ID || "") &&

            typeof provider === "function",

            "Capstone payment service is unavailable.",

            503

        );

    }


    /* =====================================================
       04. DATABASE RPC WRAPPER
    ===================================================== */

    async function rpc(name, args) {

        const { data, error } =

            await supabase.rpc(name, args);

        if (error) {

            console.error(

                "CAPSTONE RPC ERROR:",

                name,

                error.code

            );

            check(

                false,

                "Demonstration payment could not be confirmed."

            );

        }

        return data;
    }


    /* =====================================================
       05. DATABASE CUSTOMER AUTHORIZATION

       Customer identity must come from authenticated
       server middleware, never a browser-supplied ID.
    ===================================================== */

    async function authorize(customerId) {

        verifyEnvironment();

        check(

            UUID.test(customerId || ""),

            "Customer authentication required.",

            401

        );

        const allowed = await rpc(

            "jcn_capstone_customer_allowed_v1",

            {
                p_customer_id: customerId
            }

        );

        check(

            allowed === true,

            "Customer is not authorized for demonstration payment.",

            403

        );

    }


    /* =====================================================
       06. LOAD CUSTOMER-OWNED DEMONSTRATION ORDER
    ===================================================== */

    async function readOrder(customerId, orderId) {

        check(

            UUID.test(orderId || ""),

            "Invalid demonstration order.",

            400

        );

        const { data, error } = await supabase

            .from(TABLE)

            .select("*")

            .eq("id", orderId)

            .eq("customer_id", customerId)

            .maybeSingle();


        check(

            !error,

            "Demonstration order unavailable.",

            503

        );


        check(

            data &&

            data.customer_id === customerId &&

            data.is_capstone_test === true &&

            data.currency === "PHP" &&

            Number(data.actual_test_charge_minor) === TEST_MINOR &&

            data.paypal_merchant_id ===
                env.JCN_PAYPAL_CAPSTONE_MERCHANT_ID &&

            UUID.test(data.reference_id || ""),

            "Demonstration order verification failed."

        );

        return data;

    }


    /* =====================================================
       07. PAYPAL ORDER DETAILS VERIFICATION
    ===================================================== */

    function verifyProviderOrder(order, details, paypalId) {

        const units = details?.purchase_units;

        const unit = units?.[0];

        check(

            REF.test(paypalId || "") &&

            details?.id === paypalId &&

            details.intent === "CAPTURE" &&

            Array.isArray(units) &&

            units.length === 1 &&

            unit?.reference_id === order.reference_id &&

            unit.payee?.merchant_id ===
                order.paypal_merchant_id &&

            unit.amount?.currency_code === "PHP" &&

            unit.amount?.value === TEST_AMOUNT,

            "PayPal order details do not match."

        );

        return unit;

    }


    function verifyProviderCapture(order, details) {

        const unit = verifyProviderOrder(

            order,

            details,

            order.paypal_order_id

        );

        const captures =

            unit.payments?.captures || [];

        const receipt = captures[0];


        check(

            details.status === "COMPLETED" &&

            captures.length === 1 &&

            receipt?.status === "COMPLETED" &&

            REF.test(receipt.id || "") &&

            receipt.amount?.currency_code === "PHP" &&

            receipt.amount?.value === TEST_AMOUNT,

            "PayPal capture is not verified. Do not pay again."

        );

        return receipt;

    }


    /* =====================================================
       08. SAFE PAYMENT RESPONSE
    ===================================================== */

    function paymentSummary(order) {

        return {

            success: true,

            order_id: order.id,

            is_capstone_test: true,

            payment_method: "PayPal",

            currency: "PHP",

            total_quantity: order.total_quantity,

            is_bulk: order.is_bulk,

            subtotal_minor:
                Number(order.subtotal_minor),

            shipping_minor:
                Number(order.shipping_minor),

            order_total_minor:
                Number(order.order_total_minor),

            required_downpayment_minor:
                Number(order.required_downpayment_minor),

            initial_due_minor:
                Number(order.initial_due_minor),

            actual_test_charge_minor:
                TEST_MINOR,

            actual_captured_minor:
                Number(order.actual_captured_minor),

            demo_credited_minor:
                Number(order.demo_credited_minor),

            demo_remaining_balance_minor:
                Number(order.demo_remaining_balance_minor),

            demo_payment_status:
                order.demo_payment_status,

            payment_state:
                order.payment_state,

            payment_verified:

                order.payment_state ===
                    "test_payment_verified"

        };

    }


    /* =====================================================
       09. PERSISTENT PROVIDER CREATION CLAIM

       Atomic database update.

       Only one request may initiate PayPal creation.
       Uncertain creation must be reconciled.
    ===================================================== */

    async function claimCreation(order) {

        const { data, error } = await supabase

            .from(TABLE)

            .update({

                provider_create_claimed_at:
                    new Date().toISOString(),

                checkout_origin:
                    demoOrigin

            })

            .eq("id", order.id)

            .eq("customer_id", order.customer_id)

            .eq("payment_state", "creating")

            .is("provider_create_claimed_at", null)

            .is("paypal_order_id", null)

            .select("id")

            .maybeSingle();


        check(

            !error,

            "Payment creation claim unavailable."

        );

        return Boolean(data?.id);

    }


    /* =====================================================
       10. SAFE RETURN URL
    ===================================================== */

    function returnUrl(order, paypalId = null) {

        const url = new URL(

            "/api/paypal/capstone-demo/return",

            demoOrigin

        );

        url.searchParams.set(

            "order_id",

            order.id

        );

        if (paypalId) {

            url.searchParams.set(

                "token",

                paypalId

            );

        }

        return url.href;

    }


    /* =====================================================
       11. SAFE PAYPAL APPROVAL LINK
    ===================================================== */

    function approvalUrl(order, details) {

        if (

            ["APPROVED", "COMPLETED"]
                .includes(details.status)

        ) {

            return returnUrl(

                order,

                details.id

            );

        }

        check(

            ["CREATED", "PAYER_ACTION_REQUIRED"]
                .includes(details.status),

            "PayPal order requires reconciliation."

        );

        const link = details.links?.find(

            item =>

                ["approve", "payer-action"]
                    .includes(item.rel)

        );

        check(

            typeof link?.href === "string",

            "PayPal approval URL unavailable."

        );

        const url = new URL(link.href);

        check(

            url.origin === "https://www.paypal.com" &&

            !url.username &&

            !url.password &&

            url.searchParams.get("token") === details.id,

            "Invalid PayPal approval URL."

        );

        return url.href;

    }


    /* =====================================================
       12. CREATE CUSTOMIZED DEMONSTRATION CHECKOUT
    ===================================================== */

    async function create({ customerId, body }) {

        await authorize(customerId);


        // Trusted product, design, price and shipping checks.

        const prepared =

            await prepareStudioCapstoneOrder({

                supabase,

                env,

                customerId,

                body,

                localRequest,

                demoOrigin

            });


        check(

            prepared?.is_capstone_test === true &&

            prepared.rpc_args,

            "Trusted checkout preparation failed."

        );


        // Save demonstration order only.

        const result = await rpc(

            "jcn_capstone_create_order_v1",

            prepared.rpc_args

        );


        check(

            result?.success === true &&

            UUID.test(result.id || ""),

            "Demonstration order creation failed."

        );


        let order = await readOrder(

            customerId,

            result.id

        );


        // Reuse the existing verified order.

        if (

            order.payment_state ===
                "test_payment_verified"

        ) {

            return paymentSummary(order);

        }


        if (!order.paypal_order_id) {

            check(

                order.payment_state === "creating",

                "Payment requires reconciliation."

            );


            const claimed = await claimCreation(order);


            if (claimed) {

                order = await readOrder(

                    customerId,

                    order.id

                );


                check(

                    order.checkout_origin === demoOrigin &&

                    order.provider_create_claimed_at,

                    "Payment creation claim mismatch."

                );


                let created;

                try {

                    created = await provider(

                        "/v2/checkout/orders",

                        {

                            method: "POST",

                            requestId: requestKey(

                                "capstone-demo-create:" +

                                order.reference_id

                            ),

                            body: {

                                intent: "CAPTURE",

                                purchase_units: [{

                                    reference_id:
                                        order.reference_id,

                                    description:
                                        "JCN Capstone Demonstration Payment",

                                    amount: {

                                        currency_code: "PHP",

                                        value: TEST_AMOUNT

                                    }

                                }],

                                payment_source: {

                                    paypal: {

                                        experience_context: {

                                            brand_name:
                                                "JCN Apparel",

                                            user_action:
                                                "PAY_NOW",

                                            shipping_preference:
                                                "NO_SHIPPING",

                                            return_url:
                                                returnUrl(order),

                                            cancel_url:

                                                demoOrigin +

                                                "/customer/html/customer-orders.html"

                                        }

                                    }

                                }

                            }

                        }

                    );

                } catch {

                    // Never create another order blindly.

                    check(

                        false,

                        "PayPal creation requires reconciliation. Do not retry payment."

                    );

                }


                check(

                    REF.test(created?.id || ""),

                    "PayPal order reference unavailable."

                );


                const details = await provider(

                    "/v2/checkout/orders/" +

                    encodeURIComponent(created.id)

                );


                verifyProviderOrder(

                    order,

                    details,

                    created.id

                );


                const bound = await rpc(

                    "jcn_capstone_bind_paypal_v1",

                    {

                        p_customer_id:
                            customerId,

                        p_order_id:
                            order.id,

                        p_reference_id:
                            order.reference_id,

                        p_paypal_order_id:
                            created.id,

                        p_merchant_id:
                            order.paypal_merchant_id

                    }

                );


                check(

                    bound?.success === true,

                    "PayPal order binding failed."

                );

            }


            order = await readOrder(

                customerId,

                order.id

            );

        }


        check(

            REF.test(order.paypal_order_id || "") &&

            order.checkout_origin === demoOrigin,

            "Payment creation is pending or requires reconciliation."

        );


        const details = await provider(

            "/v2/checkout/orders/" +

            encodeURIComponent(order.paypal_order_id)

        );


        verifyProviderOrder(

            order,

            details,

            order.paypal_order_id

        );


        return {

            ...paymentSummary(order),

            approval_url:

                approvalUrl(order, details)

        };

    }


    /* =====================================================
       13. VERIFY AND CAPTURE ACTUAL PHP 1.00
    ===================================================== */

    async function capture({

        customerId,

        orderId,

        paypalOrderId

    }) {

        await authorize(customerId);


        let order = await readOrder(

            customerId,

            orderId

        );


        check(

            REF.test(paypalOrderId || "") &&

            order.paypal_order_id === paypalOrderId &&

            order.checkout_origin === demoOrigin,

            "Payment reference mismatch."

        );


        const route =

            "/v2/checkout/orders/" +

            encodeURIComponent(paypalOrderId);


        let details = await provider(route);


        verifyProviderOrder(

            order,

            details,

            paypalOrderId

        );


        if (

            order.payment_state ===
                "test_payment_verified"

        ) {

            const receipt = verifyProviderCapture(

                order,

                details

            );

            check(

                receipt.id === order.paypal_capture_id,

                "Existing verified receipt mismatch."

            );

            return paymentSummary(order);

        }


        check(

            ["APPROVED", "COMPLETED"]

                .includes(details.status),

            "Customer has not approved the payment."

        );


        // Database claim prevents duplicate captures.

        const claim = await rpc(

            "jcn_capstone_claim_capture_v1",

            {

                p_customer_id:
                    customerId,

                p_order_id:
                    order.id,

                p_reference_id:
                    order.reference_id,

                p_paypal_order_id:
                    paypalOrderId,

                p_merchant_id:
                    order.paypal_merchant_id

            }

        );


        check(

            claim?.success === true,

            "Payment capture claim failed."

        );


        if (

            claim.capture_claimed === true &&

            details.status === "APPROVED"

        ) {

            try {

                await provider(

                    route + "/capture",

                    {

                        method: "POST",

                        body: {},

                        requestId: requestKey(

                            "capstone-demo-capture:" +

                            order.reference_id

                        )

                    }

                );

            } catch {

                // Never issue a second capture blindly.
                // Reconcile through PayPal order details.

            }

        }


        details = await provider(route);


        const receipt = verifyProviderCapture(

            order,

            details

        );


        /* =================================================
           SETTLE VERIFIED ACTUAL PAYMENT

           Actual captured amount = 100 centavos.
           Demo credit is calculated by Supabase.
        ================================================= */

        const settled = await rpc(

            "jcn_capstone_settle_capture_v1",

            {

                p_customer_id:
                    customerId,

                p_order_id:
                    order.id,

                p_reference_id:
                    order.reference_id,

                p_paypal_order_id:
                    paypalOrderId,

                p_paypal_capture_id:
                    receipt.id,

                p_merchant_id:
                    order.paypal_merchant_id,

                p_currency:
                    receipt.amount.currency_code,

                p_captured_minor:
                    TEST_MINOR,

                p_capture_status:
                    receipt.status

            }

        );


        check(

            settled?.success === true &&

            settled.payment_verified === true,

            "Payment settlement could not be confirmed."

        );


        order = await readOrder(

            customerId,

            order.id

        );


        check(

            order.payment_state ===
                "test_payment_verified" &&

            order.paypal_capture_id === receipt.id &&

            Number(order.actual_captured_minor) ===
                TEST_MINOR,

            "Saved payment verification failed."

        );


        return paymentSummary(order);

    }


    /* =====================================================
       14. SERVICE EXPORTS
    ===================================================== */

    return Object.freeze({

        create,

        capture

    });

}


module.exports = {

    createCapstoneDemoPayment

};