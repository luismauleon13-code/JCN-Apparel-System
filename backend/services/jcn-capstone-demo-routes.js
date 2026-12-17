"use strict";

const {
    createCapstoneDemoPayment
} = require("./jcn-capstone-demo-payment");

const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REF = /^[A-Za-z0-9_-]{1,64}$/;

const LOCAL = "http://localhost:5500";

const HOSTED =
    "https://jcn-apparel-system.vercel.app";

const MAIN =
    "https://wxnhqntrydzzwzwrqghk.supabase.co";

const BASE = "/api/paypal/capstone-demo";

const LOOPBACK = new Set([
    "127.0.0.1",
    "::1",
    "::ffff:127.0.0.1"
]);

/* =========================================================
   JCN CAPSTONE DEMONSTRATION PAYMENT ROUTES

   Supports:
   - Authorized customer accounts
   - Localhost port 5500
   - Vercel production deployment
   - Persistent Supabase payment records
   - Actual PHP 1.00 test payment
   - Simulated full payment and bulk downpayment

   Commercial payment records remain separate.
========================================================= */

function mountCapstoneDemoRoutes({

    app,

    supabase,

    env = process.env,

    authenticate,

    provider

}) {

    /* =====================================================
       01. SECURITY RESPONSE HEADERS
    ===================================================== */

    function headers(res) {

        res.set(
            "Cache-Control",
            "no-store"
        );

        res.set(
            "Referrer-Policy",
            "no-referrer"
        );

    }


    /* =====================================================
       02. TRUSTED REQUEST ORIGIN
    ===================================================== */

    function context(req, requireOrigin = false) {

        const origin =
            env.JCN_CAPSTONE_DEMO_ORIGIN;

        const local =

            origin === LOCAL &&

            env.NODE_ENV === "development" &&

            !env.VERCEL &&

            !env.VERCEL_ENV &&

            !env.VERCEL_TARGET_ENV &&

            req.headers.host === "localhost:5500" &&

            LOOPBACK.has(req.socket?.remoteAddress) &&

            LOOPBACK.has(req.socket?.localAddress) &&

            !req.headers.forwarded &&

            !req.headers["x-forwarded-for"] &&

            !req.headers["x-forwarded-host"] &&

            !req.headers["x-forwarded-proto"];


        const hosted =

            origin === HOSTED &&

            env.NODE_ENV === "production" &&

            env.VERCEL === "1" &&

            env.VERCEL_ENV === "production" &&

            req.headers.host ===
                "jcn-apparel-system.vercel.app";


        if (!(local || hosted)) {

            return null;

        }


        if (

            requireOrigin &&

            req.headers.origin !== origin

        ) {

            return null;

        }


        if (

            req.headers.origin &&

            req.headers.origin !== origin

        ) {

            return null;

        }


        return {

            demoOrigin: origin,

            localRequest: local

        };

    }


    /* =====================================================
       03. FEATURE FLAG PROTECTION
    ===================================================== */

    function enabled() {

        return (

            env.JCN_CAPSTONE_DEMO_CHECKOUT_ENABLED === "true" &&

            env.JCN_PAYPAL_CAPSTONE_TEST_MODE === "true" &&

            env.JCN_PAYPAL_ENVIRONMENT === "live" &&

            env.JCN_PAYPAL_CHECKOUT_MODE === "verified" &&

            env.JCN_STUDIO_V2_PAYPAL_ENABLED === "false" &&

            env.JCN_REGULAR_PAYPAL_ENABLED === "false" &&

            env.JCN_REGULAR_PAYPAL_OWNER_APPROVED === "false" &&

            env.JCN_STUDIO_V2_DB_CONFIG_ENABLED === "true" &&

            env.JCN_STAGING_LOCAL_ONLY !== "true" &&

            env.SUPABASE_URL === MAIN &&

            supabase?.supabaseUrl === MAIN &&

            REF.test(
                env.JCN_PAYPAL_CAPSTONE_MERCHANT_ID || ""
            ) &&

            typeof provider === "function"

        );

    }


    /* =====================================================
       04. AUTHENTICATED CUSTOMER IDENTITY
    ===================================================== */

    function customerId(req) {

        const id = String(
            req.customer?.id || ""
        );

        return (

            UUID.test(id) &&

            id === req.paypalCustomerId

        ) ? id : null;

    }


    /* =====================================================
       05. SAFE ERROR RESPONSE
    ===================================================== */

    function unavailable(res, status = 503) {

        return res.status(status).json({

            success: false,

            message:
                "Demonstration payment is unavailable. Check My Orders before retrying."

        });

    }


    function failure(res, operation, error) {

        const status = [

            400,

            401,

            403,

            404,

            409,

            503

        ].includes(error?.status)

            ? error.status

            : 409;


        console.error(

            "CAPSTONE DEMO ROUTE ERROR",

            operation,

            status

        );


        return unavailable(

            res,

            status

        );

    }


    /* =====================================================
       06. CUSTOMER PAYMENT CAPABILITIES

       GET /api/paypal/capstone-demo/capabilities

       Determines whether the authenticated customer
       can access the demonstration payment workflow.
    ===================================================== */

    app.get(

        BASE + "/capabilities",

        authenticate,

        async (req, res) => {

            headers(res);

            const ctx = context(req);

            const id = customerId(req);


            if (!id) {

                return unavailable(res, 401);

            }


            if (!ctx || !enabled()) {

                return res.json({

                    success: true,

                    enabled: false

                });

            }


            try {

                const {

                    data,

                    error

                } = await supabase.rpc(

                    "jcn_capstone_customer_allowed_v1",

                    {

                        p_customer_id: id

                    }

                );


                if (error) {

                    return unavailable(res);

                }


                return res.json({

                    success: true,

                    enabled: data === true,

                    test_mode: true,

                    actual_test_charge_minor: 100

                });


            } catch (error) {

                return failure(

                    res,

                    "capabilities",

                    error

                );

            }

        }

    );


    /* =====================================================
       07. CREATE CUSTOMIZED PAYPAL CHECKOUT

       POST /api/paypal/capstone-demo/checkout

       Supports:
       - Approved customized designs
       - Multiple sizes and colors
       - Full payment demonstration
       - Bulk downpayment demonstration
       - Actual PHP 1.00 PayPal transaction
    ===================================================== */

    app.post(

        BASE + "/checkout",

        authenticate,

        async (req, res) => {

            headers(res);

            const ctx = context(req, true);


            if (!ctx) {

                return unavailable(res, 403);

            }


            if (!enabled()) {

                return unavailable(res);

            }


            const id = customerId(req);


            if (!id) {

                return unavailable(res, 401);

            }


            if (

                !req.is("application/json") ||

                !req.body ||

                typeof req.body !== "object" ||

                Array.isArray(req.body)

            ) {

                return unavailable(res, 400);

            }


            try {

                const service =

                    createCapstoneDemoPayment({

                        supabase,

                        env,

                        provider,

                        ...ctx

                    });


                const result =

                    await service.create({

                        customerId: id,

                        body: req.body

                    });


                return res.json(result);


            } catch (error) {

                return failure(

                    res,

                    "checkout",

                    error

                );

            }

        }

    );


    /* =====================================================
       08. PAYPAL RETURN HANDLER

       GET /api/paypal/capstone-demo/return

       Redirect only.

       This endpoint does not capture money or mark
       payments as successful.

       The authenticated customer must complete
       capture verification through the POST endpoint.
    ===================================================== */

    app.get(

        BASE + "/return",

        (req, res) => {

            headers(res);

            const ctx = context(req);


            if (!ctx || !enabled()) {

                return res.sendStatus(403);

            }


            const {

                order_id,

                token

            } = req.query;


            if (

                typeof order_id !== "string" ||

                !UUID.test(order_id) ||

                typeof token !== "string" ||

                !REF.test(token)

            ) {

                return res.sendStatus(400);

            }


            const url = new URL(

                "/customer/html/customer-orders.html",

                ctx.demoOrigin

            );


            url.searchParams.set(

                "capstone_demo_order_id",

                order_id

            );


            url.searchParams.set(

                "capstone_demo_token",

                token

            );


            return res.redirect(

                303,

                url.href

            );

        }

    );


    /* =====================================================
       09. VERIFIED PAYPAL CAPTURE

       POST /api/paypal/capstone-demo/capture

       Requires authenticated customer ownership.

       Actual capture:
       PHP 1.00

       Demonstration result:
       - Paid
       - Partially Paid

       Database functions apply simulated payment credit
       only after the backend verifies the actual receipt.
    ===================================================== */

    app.post(

        BASE + "/capture",

        authenticate,

        async (req, res) => {

            headers(res);

            const ctx = context(req, true);


            if (!ctx) {

                return unavailable(res, 403);

            }


            if (!enabled()) {

                return unavailable(res);

            }


            const id = customerId(req);


            if (!id) {

                return unavailable(res, 401);

            }


            if (!req.is("application/json")) {

                return unavailable(res, 400);

            }


            const {

                order_id,

                paypal_order_id

            } = req.body || {};


            if (

                typeof order_id !== "string" ||

                !UUID.test(order_id) ||

                typeof paypal_order_id !== "string" ||

                !REF.test(paypal_order_id)

            ) {

                return unavailable(res, 400);

            }


            try {

                const service =

                    createCapstoneDemoPayment({

                        supabase,

                        env,

                        provider,

                        ...ctx

                    });


                const result =

                    await service.capture({

                        customerId: id,

                        orderId: order_id,

                        paypalOrderId: paypal_order_id

                    });


                return res.json(result);


            } catch (error) {

                return failure(

                    res,

                    "capture",

                    error

                );

            }

        }

    );

}


/* =========================================================
   10. MODULE EXPORTS
========================================================= */

module.exports = {

    mountCapstoneDemoRoutes

};