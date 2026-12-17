"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const {
    createHash,
    randomUUID
} = require("node:crypto");

const {
    cents,
    isCustomized,
    paymentPlan
} = require("./unified-order-policy");

const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REF = /^[A-Za-z0-9_-]{1,64}$/;

const TEST_AMOUNT = "1.00";

function check(ok, message) {
    if (!ok) throw new Error(message);
}

function hash(value) {
    return createHash("sha256")
        .update(value)
        .digest("hex");
}

/* =========================================================
   01. CAPSTONE DEMONSTRATION PAYMENT PLAN

   1–9 CUSTOMIZED PIECES:
   FULL PAYMENT DEMONSTRATION

   10+ CUSTOMIZED PIECES:
   50% DOWNPAYMENT

   ACTUAL PAYPAL TEST CHARGE:
   PHP 1.00

   Server-verified prices only.
   No payment credit before verified capture.
========================================================= */

function buildCapstoneDemoPlan(verified) {

    check(
        verified &&
        Array.isArray(verified.items) &&
        verified.items.length > 0,
        "Verified order items are required."
    );

    const items = verified.items;

    check(
        items.every(item =>
            item &&
            typeof item === "object" &&
            !Array.isArray(item) &&
            Number.isSafeInteger(item.quantity) &&
            item.quantity > 0
        ),
        "Invalid verified order items."
    );

    const customized = items.filter(isCustomized);

    check(
        customized.length === 0 ||
        customized.length === items.length,
        "Mixed customized and regular checkout is unavailable."
    );

    const quantity = items.reduce(
        (sum, item) => sum + item.quantity,
        0
    );

    check(
        Number.isSafeInteger(quantity),
        "Invalid total quantity."
    );

    const subtotal = cents(
        verified.subtotal,
        "Subtotal",
        false
    );

    const shipping = cents(
        verified.delivery_fee,
        "Shipping",
        true
    );

    const total = cents(
        verified.total_amount,
        "Order total",
        false
    );

    check(
        Number.isSafeInteger(subtotal + shipping) &&
        subtotal + shipping === total,
        "Order total mismatch."
    );

    const plan = paymentPlan({
        items,
        deliveryFee: verified.delivery_fee,
        paymentMethod: "PayPal"
    });

    check(
        cents(
            plan.total_approved_amount,
            "Verified total",
            false
        ) === total,
        "Verified item prices do not match order total."
    );

    const initialDue = cents(
        plan.amount_due_now,
        "Initial amount due",
        false
    );

    const downpayment = cents(
        plan.required_downpayment,
        "Downpayment",
        true
    );

    const remaining = cents(
        plan.balance_after_initial_payment,
        "Balance",
        true
    );

    check(
        initialDue >= 100 &&
        initialDue + remaining === total,
        "Invalid capstone payment plan."
    );

    return Object.freeze({

        mode: "capstone-demo-plan-v1",

        currency: "PHP",

        quantity,

        customized_quantity:
            customized.length ? quantity : 0,

        bulk: plan.bulk,

        payment_policy: plan.policy,

        subtotal_minor: subtotal,

        shipping_minor: shipping,

        order_total_minor: total,

        required_downpayment_minor: downpayment,

        initial_due_minor: initialDue,

        actual_test_charge_minor: 100,

        demo_credit_target_minor: initialDue,

        demo_balance_after_credit_minor: remaining,

        demo_credit_applied_minor: 0,

        demo_payment_status: "Unpaid"

    });
}

/* =========================================================
   02. CAPSTONE PAYPAL PAYMENT SERVICE
========================================================= */

function createCapstonePayment({

    env,

    provider,

    storeDir = path.join(
        process.env.LOCALAPPDATA || os.homedir(),
        "JCN-Capstone-Payments"
    )

}) {

    /* =====================================================
       03. CUSTOMER AUTHORIZATION
    ===================================================== */

    function authorize(customerId) {

        check(
            env.NODE_ENV === "development" &&
            !env.VERCEL &&
            !env.VERCEL_ENV &&
            !env.VERCEL_TARGET_ENV &&
            env.JCN_PAYPAL_CAPSTONE_TEST_MODE === "true" &&
            env.JCN_PAYPAL_ENVIRONMENT === "live",
            "Capstone payment mode is unavailable."
        );

        const allowed = String(
            env.JCN_PAYPAL_CAPSTONE_CUSTOMER_IDS || ""
        ).split(",").map(value => value.trim());

        check(
            UUID.test(customerId || "") &&
            allowed.includes(customerId),
            "Customer is not authorized for capstone testing."
        );

        check(
            REF.test(
                env.JCN_PAYPAL_CAPSTONE_MERCHANT_ID || ""
            ),
            "Capstone merchant ID is required."
        );
    }

    /* =====================================================
       04. PAYMENT RECORD STORAGE
    ===================================================== */

    function recordPath(customerId, requestId) {

        check(
            UUID.test(requestId || ""),
            "Invalid checkout request."
        );

        fs.mkdirSync(storeDir, {
            recursive: true
        });

        return path.join(
            storeDir,
            hash(customerId + ":" + requestId) + ".json"
        );
    }

    function read(file) {

        if (!fs.existsSync(file)) return null;

        return JSON.parse(
            fs.readFileSync(file, "utf8")
        );
    }

    function save(file, record) {

        const temp =
            file + "." + randomUUID() + ".tmp";

        fs.writeFileSync(
            temp,
            JSON.stringify(record, null, 2),
            {
                encoding: "utf8",
                flag: "wx"
            }
        );

        fs.renameSync(temp, file);
    }

    /* =====================================================
       05. VERIFY PAYPAL DETAILS
    ===================================================== */

    function verifyDetails(record, details) {

        const unit = details?.purchase_units?.[0];

        check(
            details?.id === record.paypal_order_id &&
            details.intent === "CAPTURE" &&
            details.purchase_units.length === 1 &&
            unit?.reference_id === record.reference_id &&
            unit.payee?.merchant_id === record.merchant_id &&
            unit.amount?.currency_code === "PHP" &&
            unit.amount.value === TEST_AMOUNT,
            "Capstone payment details mismatch."
        );

        return unit;
    }

    /* =====================================================
       06. CREATE PAYPAL CHECKOUT
    ===================================================== */

    async function create({

        customerId,

        requestId,

        verified,

        origin,

        customer,

        customerPhone

    }) {

        authorize(customerId);

        const backendOrigin =
            getBackendOrigin(origin);

        check(
            LOCAL_FRONTEND_ORIGINS.has(origin),
            "Local checkout origin required."
        );

        check(
            Array.isArray(verified.items) &&
            verified.items.length > 0 &&
            !verified.items.some(isCustomized),
            "Only regular products are supported in this batch."
        );

        const subtotal = cents(
            verified.subtotal,
            "Subtotal",
            false
        );

        const shipping = cents(
            verified.delivery_fee,
            "Shipping",
            true
        );

        const total = cents(
            verified.total_amount,
            "Order total",
            false
        );

        check(
            subtotal + shipping === total,
            "Order total mismatch."
        );

        const file = recordPath(
            customerId,
            requestId
        );

        /* =================================================
           CUSTOMER CHECKOUT SNAPSHOT
        ================================================= */

        check(
            customer &&
            String(customer.id) === customerId,
            "Invalid checkout customer."
        );

        const fullName = String(
            customer.full_name ||
            customer.username ||
            ""
        ).trim();

        const email = String(
            customer.email || ""
        ).trim();

        let phone = String(
            customerPhone || ""
        ).trim().replace(/[\s()-]/g, "");

        if (phone.startsWith("+63")) {

            phone = "0" + phone.slice(3);
        }

        const shippingAddress = String(
            verified.shipping?.address || ""
        ).trim();

        check(
            fullName.length > 0 &&
            fullName.length <= 200 &&
            /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/
                .test(email),
            "Customer name or email is unavailable."
        );

        check(
            /^09[0-9]{9}$/.test(phone),
            "Enter a valid Philippine mobile number."
        );

        check(
            shippingAddress.length > 0 &&
            shippingAddress.length <= 2000,
            "Verified shipping address is required."
        );

        const customerSnapshot = {

            full_name: fullName,

            email,

            phone,

            shipping_address:
                shippingAddress

        };

        const fingerprint = hash(JSON.stringify({

            subtotal,

            shipping,

            total,

            items: verified.items

        }));

        let record = read(file);

        /* =================================================
           CREATE PAYMENT RECORD
        ================================================= */

        if (!record) {

            record = {

                mode: "capstone-live-test",

                customer_id: customerId,

                request_id: requestId,

                reference_id: randomUUID(),

                merchant_id:
                    env.JCN_PAYPAL_CAPSTONE_MERCHANT_ID,

                origin,

                fingerprint,

                customer_snapshot:
                    customerSnapshot,

                subtotal_minor: subtotal,

                shipping_minor: shipping,

                order_total_minor: total,

                test_charge_minor: 100,

                captured_minor: 0,

                items: verified.items.map(item => ({

                    product_id:
                        String(item.product_id || ""),

                    title: String(
                        item.title ||
                        item.product_name ||
                        "Product"
                    ).slice(0, 200),

                    size:
                        String(item.size || ""),

                    color:
                        String(item.color || ""),

                    quantity:
                        Number(item.quantity),

                    price:
                        Number(item.price)

                })),

                state: "creating",

                created_at: new Date().toISOString()

            };

            // Prevent duplicate payment creation.

            fs.writeFileSync(

                file,

                JSON.stringify(record, null, 2),

                {
                    encoding: "utf8",
                    flag: "wx"
                }

            );

            const callback =
                backendOrigin +
                "/api/paypal/capstone/return?request_id=" +
                encodeURIComponent(requestId);

            /* =============================================
               PAYPAL ORDER REQUEST
            ============================================= */

            const result = await provider(

                "/v2/checkout/orders",

                {

                    method: "POST",

                    requestId: hash(
                        "capstone-create:" +
                        record.reference_id
                    ).slice(0, 38),

                    body: {

                        intent: "CAPTURE",

                        purchase_units: [{

                            reference_id:
                                record.reference_id,

                            description:
                                "JCN Capstone Test Payment",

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
                                        callback,

                                    cancel_url:
                                        origin +
                                        "/customer/html/customer-checkout.html"

                                }

                            }

                        }

                    }

                }

            );

            check(
                REF.test(result?.id || ""),
                "PayPal order ID unavailable."
            );

            record.paypal_order_id = result.id;

            record.state = "awaiting_approval";

            save(file, record);
        }

        /* =================================================
           EXISTING PAYMENT VALIDATION
        ================================================= */

        check(

            record.fingerprint === fingerprint &&

            (
                !record.customer_snapshot ||

                JSON.stringify(record.customer_snapshot) ===
                    JSON.stringify(customerSnapshot)
            ) &&

            record.origin === origin &&

            record.merchant_id ===
                env.JCN_PAYPAL_CAPSTONE_MERCHANT_ID &&

            REF.test(record.paypal_order_id || ""),

            "Existing test payment requires review."

        );

        const details = await provider(

            "/v2/checkout/orders/" +

            encodeURIComponent(
                record.paypal_order_id
            )

        );

        verifyDetails(record, details);

        if (

            ["APPROVED", "COMPLETED"]
                .includes(details.status)

        ) {

            return backendOrigin +
                "/api/paypal/capstone/return?" +

                new URLSearchParams({

                    request_id: requestId,

                    token: details.id

                });
        }

        check(

            ["CREATED", "PAYER_ACTION_REQUIRED"]
                .includes(details.status),

            "Payment requires review."

        );

        const link = details.links?.find(

            row => ["approve", "payer-action"]
                .includes(row.rel)

        );

        check(
            link?.href,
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
       07. VERIFY REAL PHP 1 CAPTURE
    ===================================================== */

    async function capture({

        customerId,

        requestId,

        paypalOrderId

    }) {

        authorize(customerId);

        const file = recordPath(

            customerId,

            requestId

        );

        const record = read(file);

        check(

            record &&

            record.customer_id === customerId &&

            record.request_id === requestId &&

            (
                !env.JCN_PAYPAL_CAPSTONE_ORIGIN ||

                record.origin ===
                    env.JCN_PAYPAL_CAPSTONE_ORIGIN
            ) &&

            REF.test(paypalOrderId || "") &&

            record.paypal_order_id === paypalOrderId &&

            record.merchant_id ===
                env.JCN_PAYPAL_CAPSTONE_MERCHANT_ID,

            "Payment reference mismatch."

        );

        const route =

            "/v2/checkout/orders/" +

            encodeURIComponent(paypalOrderId);

        let details = await provider(route);

        let unit = verifyDetails(record, details);

        /* =================================================
           CAPTURE APPROVED PAYPAL PAYMENT
        ================================================= */

        if (

            details.status === "APPROVED" &&

            !unit.payments?.captures?.length

        ) {

            check(

                record.state === "awaiting_approval",

                "Payment requires reconciliation."

            );

            // Persistent exclusive capture claim.
            // Prevent duplicate charges.

            fs.writeFileSync(

                file + ".capture-lock",

                record.reference_id,

                {
                    flag: "wx"
                }

            );

            record.state = "capturing";

            save(file, record);

            try {

                await provider(

                    route + "/capture",

                    {

                        method: "POST",

                        body: {},

                        requestId: hash(

                            "capstone-capture:" +

                            record.reference_id

                        ).slice(0, 38)

                    }

                );

            } catch {

                // Do not issue a second capture.
                // Verify the provider's existing payment.

            }

            details = await provider(route);

            unit = verifyDetails(record, details);
        }

        /* =================================================
           VERIFY CAPTURE RECEIPT
        ================================================= */

        const captures =

            unit.payments?.captures || [];

        const receipt = captures[0];

        check(

            details.status === "COMPLETED" &&

            captures.length === 1 &&

            receipt.status === "COMPLETED" &&

            REF.test(receipt.id || "") &&

            receipt.amount?.currency_code === "PHP" &&

            receipt.amount.value === TEST_AMOUNT &&

            (
                !record.paypal_capture_id ||

                record.paypal_capture_id === receipt.id
            ),

            "Payment is not verified. Do not pay again."

        );

        record.state = "test_payment_verified";

        record.captured_minor = 100;

        record.paypal_capture_id = receipt.id;

        record.verified_at =

            record.verified_at ||
            new Date().toISOString();

        save(file, record);

        return {

            success: true,

            test_mode: true,

            order_total:
                record.order_total_minor / 100,

            test_amount_paid: 1,

            payment_status:
                "Test Payment Verified",

            capture_id: receipt.id

        };
    }

    /* =====================================================
       08. READ CASHIER VERIFICATION
    ===================================================== */

    function readCashierVerification(

        customerId,

        requestId,

        captureReference

    ) {

        const file = recordPath(

            customerId,

            requestId

        ) + ".cashier.json";

        const record = read(file);

        if (!record) return null;

        check(

            record.customer_id === customerId &&

            record.request_id === requestId &&

            record.capture_reference === captureReference &&

            UUID.test(record.staff_id || "") &&

            Number.isFinite(
                Date.parse(record.verified_at)
            ),

            "Cashier verification record is invalid."

        );

        return record;
    }

    /* =====================================================
       09. CASHIER VERIFICATION EMAIL
    ===================================================== */

    async function deliverCashierVerificationEmail({

        orderId,

        send

    }) {

        check(

            typeof send === "function",

            "Email delivery function required."

        );

        const order = listCashierOrders().find(

            row => row.id === orderId

        );

        check(

            order &&

            order.cashier_verified_at &&

            order.status === "Processing",

            "Order must be verified first."

        );

        const requestId =

            order.id.replace(/^capstone:/, "");

        const file = recordPath(

            order.user_id,

            requestId

        ) + ".verification-email.json";

        if (fs.existsSync(file)) {

            const previous = read(file);

            return previous?.state === "sent"

                ? "sent"

                : "review_required";
        }

        const claim = {

            order_id: order.id,

            state: "sending",

            created_at:
                new Date().toISOString()

        };

        try {

            fs.writeFileSync(

                file,

                JSON.stringify(claim),

                {

                    encoding: "utf8",

                    flag: "wx"

                }

            );

        } catch (error) {

            if (error.code === "EEXIST") {

                const previous = read(file);

                return previous?.state === "sent"

                    ? "sent"

                    : "review_required";
            }

            throw error;
        }

        try {

            await send(order);

            claim.state = "sent";

            claim.sent_at =
                new Date().toISOString();

            save(file, claim);

            return "sent";

        } catch {

            claim.state = "review_required";

            save(file, claim);

            return "review_required";
        }
    }

    /* =====================================================
       10. LIST CASHIER ORDERS
    ===================================================== */

    function listCashierOrders() {

        const customers = [

            ...new Set(

                String(

                    env.JCN_PAYPAL_CAPSTONE_CUSTOMER_IDS ||
                    ""

                )

                    .split(",")

                    .map(id => id.trim())

                    .filter(id => UUID.test(id))

            )

        ];

        return customers.flatMap(

            customerId =>

                listVerifiedOrders(customerId)

        ).sort(

            (a, b) =>

                new Date(b.created_at) -

                new Date(a.created_at)

        );
    }

    /* =====================================================
       11. CASHIER PAYMENT VERIFICATION
    ===================================================== */

    function verifyCashierOrder({

        orderId,

        staffId,

        staffName

    }) {

        check(

            UUID.test(staffId || ""),

            "Invalid cashier identity."

        );

        const order = listCashierOrders().find(

            item => item.id === orderId

        );

        check(

            order &&

            order.is_capstone_test === true &&

            order.payment_status === "Paid (Test)" &&

            order.test_amount_paid === 1,

            "Verified test payment not found."

        );

        const requestId =

            orderId.replace(/^capstone:/, "");

        const file = recordPath(

            order.user_id,

            requestId

        ) + ".cashier.json";

        if (!fs.existsSync(file)) {

            const record = {

                customer_id:
                    order.user_id,

                request_id:
                    requestId,

                capture_reference:
                    order.test_capture_reference,

                staff_id:
                    staffId,

                staff_name:
                    String(
                        staffName || "Cashier"
                    ).slice(0, 120),

                verified_at:
                    new Date().toISOString()

            };

            const temporaryFile =

                file + "." + randomUUID() + ".tmp";

            try {

                fs.writeFileSync(

                    temporaryFile,

                    JSON.stringify(

                        record,

                        null,

                        2

                    ),

                    {

                        encoding: "utf8",

                        flag: "wx"

                    }

                );

                try {

                    // Atomic verification.
                    // Never overwrite an existing record.

                    fs.linkSync(

                        temporaryFile,

                        file

                    );

                } catch (error) {

                    if (error.code !== "EEXIST") {

                        throw error;
                    }
                }

            } finally {

                if (

                    fs.existsSync(temporaryFile)

                ) {

                    fs.unlinkSync(temporaryFile);
                }
            }
        }

        return listVerifiedOrders(

            order.user_id

        ).find(

            item => item.id === orderId

        );
    }

    /* =====================================================
       12. LOCAL ORIGIN CONFIGURATION

       Existing local compatibility is preserved.
       Global deployment will require durable database
       storage and server-side authorization.
    ===================================================== */

    const LOCAL_FRONTEND_ORIGINS = new Set([

        "http://localhost:5000",

        "http://127.0.0.1:5000",

        "http://localhost:5500",

        "http://127.0.0.1:5500"

    ]);

    function getBackendOrigin(frontendOrigin) {

        check(

            LOCAL_FRONTEND_ORIGINS.has(frontendOrigin),

            "Invalid local checkout origin."

        );

        const url = new URL(frontendOrigin);

        // Unified local frontend and API server.

        if (env.JCN_PAYPAL_CAPSTONE_ORIGIN) {

            check(

                frontendOrigin ===
                    env.JCN_PAYPAL_CAPSTONE_ORIGIN &&

                url.port === "5500" &&

                String(env.PORT) === "5500",

                "Invalid unified capstone origin."

            );

            return url.origin;
        }

        // Historical compatibility for existing callers.

        url.port = "5000";

        return url.origin;
    }

    /* =====================================================
       13. RESOLVE VERIFIED PAYMENT RETURN ORIGIN
    ===================================================== */

    function getReturnOrigin({

        requestId,

        paypalOrderId

    }) {

        check(

            UUID.test(requestId || "") &&

            REF.test(paypalOrderId || ""),

            "Invalid payment reference."

        );

        const customers = [

            ...new Set(

                String(

                    env.JCN_PAYPAL_CAPSTONE_CUSTOMER_IDS ||
                    ""

                )

                    .split(",")

                    .map(id => id.trim())

                    .filter(id => UUID.test(id))

            )

        ];

        const matches = [];

        for (const customerId of customers) {

            authorize(customerId);

            const file = recordPath(

                customerId,

                requestId

            );

            const record = read(file);

            if (!record) continue;

            if (

                record.mode !== "capstone-live-test" ||

                record.customer_id !== customerId ||

                record.request_id !== requestId ||

                record.paypal_order_id !== paypalOrderId ||

                record.merchant_id !==
                    env.JCN_PAYPAL_CAPSTONE_MERCHANT_ID ||

                !LOCAL_FRONTEND_ORIGINS.has(
                    record.origin
                ) ||

                (
                    env.JCN_PAYPAL_CAPSTONE_ORIGIN &&

                    record.origin !==
                        env.JCN_PAYPAL_CAPSTONE_ORIGIN
                )

            ) {

                continue;
            }

            matches.push(record.origin);
        }

        check(

            matches.length === 1,

            "Payment return origin unavailable."

        );

        return matches[0];
    }

    /* =====================================================
       14. CUSTOMER VERIFIED PAYMENT HISTORY
    ===================================================== */

    function listVerifiedOrders(customerId) {

        authorize(customerId);

        if (!fs.existsSync(storeDir)) {

            return [];
        }

        const orders = [];

        const seenCaptures = new Set();

        for (const name of fs.readdirSync(storeDir)) {

            if (!/^[a-f0-9]{64}\.json$/.test(name)) {

                continue;
            }

            let record;

            try {

                record = read(

                    path.join(storeDir, name)

                );

            } catch {

                continue;
            }

            /* =============================================
               VERIFIED PAYMENT VALIDATION
            ============================================= */

            if (

                !record ||

                record.mode !== "capstone-live-test" ||

                record.customer_id !== customerId ||

                record.state !== "test_payment_verified" ||

                record.merchant_id !==
                    env.JCN_PAYPAL_CAPSTONE_MERCHANT_ID ||

                !UUID.test(record.request_id || "") ||

                !REF.test(record.paypal_order_id || "") ||

                !REF.test(record.paypal_capture_id || "") ||

                record.captured_minor !== 100 ||

                record.test_charge_minor !== 100 ||

                !Number.isSafeInteger(
                    record.subtotal_minor
                ) ||

                !Number.isSafeInteger(
                    record.shipping_minor
                ) ||

                !Number.isSafeInteger(
                    record.order_total_minor
                ) ||

                record.subtotal_minor <= 0 ||

                record.shipping_minor < 0 ||

                record.order_total_minor !==

                    record.subtotal_minor +

                    record.shipping_minor ||

                !Number.isFinite(
                    Date.parse(record.created_at)
                )

            ) {

                continue;
            }

            const expectedName = hash(

                customerId + ":" + record.request_id

            ) + ".json";

            if (

                name !== expectedName ||

                seenCaptures.has(record.paypal_capture_id)

            ) {

                continue;
            }

            seenCaptures.add(

                record.paypal_capture_id

            );

            const cashier = readCashierVerification(

                customerId,

                record.request_id,

                record.paypal_capture_id

            );

            /* =============================================
               CUSTOMER ORDER RESPONSE
            ============================================= */

            orders.push({

                id:

                    "capstone:" + record.request_id,

                user_id:

                    customerId,

                order_number:

                    "JCN-TEST-" +

                    record.request_id

                        .slice(0, 8)

                        .toUpperCase(),

                is_capstone_test: true,

                customer_name:

                    record.customer_snapshot?.full_name ||

                    null,

                customer_email:

                    record.customer_snapshot?.email ||

                    null,

                customer_phone:

                    record.customer_snapshot?.phone ||

                    null,

                shipping_address:

                    record.customer_snapshot?.shipping_address ||

                    null,

                created_at:

                    record.created_at,

                verified_at:

                    record.verified_at,

                status: cashier

                    ? "Processing"

                    : "Pending",

                payment_method: "PayPal",

                payment_status: "Paid (Test)",

                cashier_verified_at:

                    cashier?.verified_at || null,

                cashier_verified_by:

                    cashier?.staff_id || null,

                cashier_verified_name:

                    cashier?.staff_name || null,

                subtotal:

                    record.subtotal_minor / 100,

                delivery_fee:

                    record.shipping_minor / 100,

                total_amount:

                    record.order_total_minor / 100,

                test_amount_paid: 1,

                test_capture_reference:

                    record.paypal_capture_id,

                test_items:

                    Array.isArray(record.items)

                        ? record.items

                        : []

            });
        }

        return orders.sort(

            (a, b) =>

                new Date(b.created_at) -

                new Date(a.created_at)

        );
    }

    /* =====================================================
       15. SERVICE EXPORTS
    ===================================================== */

    return {

        create,

        capture,

        listVerifiedOrders,

        listCashierOrders,

        verifyCashierOrder,

        deliverCashierVerificationEmail,

        getReturnOrigin

    };
}

/* =========================================================
   16. MODULE EXPORTS
========================================================= */

module.exports = {

    createCapstonePayment,

    buildCapstoneDemoPlan

};