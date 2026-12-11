
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
    createCapstonePayment
} = require("../backend/services/jcn-paypal-capstone");

const CUSTOMER =
    "11111111-1111-4111-8111-111111111111";

const OTHER_CUSTOMER =
    "22222222-2222-4222-8222-222222222222";

const REQUEST =
    "33333333-3333-4333-8333-333333333333";

function fixture(t, overrides = {}) {

    const storeDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "jcn-capstone-test-")
    );

    t.after(() => {

        fs.rmSync(storeDir, {
            recursive: true,
            force: true
        });
    });

    const calls = [];

    const state = {
        status: "CREATED",
        amount: "1.00",
        merchant: "TEST-MERCHANT",
        reference: null
    };

    const env = {

        NODE_ENV: "development",

        JCN_PAYPAL_CAPSTONE_TEST_MODE: "true",

        JCN_PAYPAL_ENVIRONMENT: "live",

        JCN_PAYPAL_CAPSTONE_CUSTOMER_IDS:
            CUSTOMER,

        JCN_PAYPAL_CAPSTONE_MERCHANT_ID:
            "TEST-MERCHANT",

        ...overrides
    };

    const verified = {

        subtotal: 249,

        delivery_fee: 85,

        total_amount: 334,

        shipping: {

            address: "Test Delivery Address"
        },

        items: [{
            product_id:
                "44444444-4444-4444-8444-444444444444",

            source: "regular",

            size: "M",

            color: "Black",

            quantity: 1,

            price: 249
        }]
    };

    async function provider(route, options = {}) {

        calls.push({ route, options });

        if (
            route === "/v2/checkout/orders" &&
            options.method === "POST"
        ) {

            state.reference =
                options.body.purchase_units[0]
                    .reference_id;

            return {
                id: "TEST-PAYPAL-ORDER"
            };
        }

        if (
            route.endsWith("/capture") &&
            options.method === "POST"
        ) {

            state.status = "COMPLETED";

            return {
                id: "TEST-PAYPAL-ORDER"
            };
        }

        return {

            id: "TEST-PAYPAL-ORDER",

            intent: "CAPTURE",

            status: state.status,

            links: [{
                rel: "approve",

                href:
                    "https://www.paypal.com/checkoutnow" +
                    "?token=TEST-PAYPAL-ORDER"
            }],

            purchase_units: [{

                reference_id:
                    state.reference,

                payee: {
                    merchant_id: state.merchant
                },

                amount: {
                    currency_code: "PHP",
                    value: state.amount
                },

                payments: {
                    captures:
                        state.status === "COMPLETED"
                            ? [{
                                id: "TEST-CAPTURE",
                                status: "COMPLETED",

                                amount: {
                                    currency_code: "PHP",
                                    value: state.amount
                                }
                            }]
                            : []
                }
            }]
        };
    }

    const service = createCapstonePayment({

        env,

        provider,

        storeDir
    });

    const input = {

        customerId: CUSTOMER,

        requestId: REQUEST,

        verified,

        customer: {

            id: CUSTOMER,

            full_name: "Test Customer",

            email: "customer@example.com"
        },

        customerPhone: "09123456789",

        origin: "http://localhost:5000"
    };

    function capture() {

        return service.capture({

            customerId: CUSTOMER,

            requestId: REQUEST,

            paypalOrderId: "TEST-PAYPAL-ORDER"
        });
    }

    function savedRecord() {

        const file = fs.readdirSync(storeDir)
            .find(name => name.endsWith(".json"));

        return JSON.parse(
            fs.readFileSync(
                path.join(storeDir, file),
                "utf8"
            )
        );
    }

    return {
        service,
        input,
        calls,
        state,
        capture,
        savedRecord
    };
}


// ========================================================
// 01. ORIGINAL TOTAL MUST REMAIN ACCURATE
// ========================================================

test("preserves original PHP 334 order total", async t => {

    const f = fixture(t);

    await f.service.create(f.input);

    assert.equal(
        f.savedRecord().order_total_minor,
        33400
    );

    assert.equal(
        f.input.verified.total_amount,
        334
    );
});


// ========================================================
// 02. PAYPAL RECEIVES EXACTLY PHP 1
// ========================================================

test("PayPal receives exactly PHP 1.00", async t => {

    const f = fixture(t);

    const url = await f.service.create(f.input);

    const request = f.calls.find(
        call => call.options.method === "POST"
    );

    assert.equal(
        request.options.body.purchase_units[0]
            .amount.value,
        "1.00"
    );

    assert.equal(
        request.options.body.purchase_units[0]
            .amount.currency_code,
        "PHP"
    );

    assert.equal(
        new URL(url).hostname,
        "www.paypal.com"
    );
});


// ========================================================
// 03. UNAUTHORIZED CUSTOMER
// ========================================================

test("unauthorized customer cannot create test payment", async t => {

    const f = fixture(t);

    await assert.rejects(
        f.service.create({
            ...f.input,
            customerId: OTHER_CUSTOMER
        }),
        /not authorized/
    );

    assert.equal(f.calls.length, 0);
});


// ========================================================
// 04. DISABLED TEST MODE
// ========================================================

test("disabled capstone mode blocks payment", async t => {

    const f = fixture(t, {

        JCN_PAYPAL_CAPSTONE_TEST_MODE: "false"
    });

    await assert.rejects(
        f.service.create(f.input),
        /unavailable/
    );

    assert.equal(f.calls.length, 0);
});


// ========================================================
// 05. VERIFIED TEST CAPTURE
// ========================================================

test("verified capture records PHP 1 separately", async t => {

    const f = fixture(t);

    await f.service.create(f.input);

    f.state.status = "APPROVED";

    const result = await f.capture();

    assert.equal(result.success, true);

    assert.equal(result.order_total, 334);

    assert.equal(result.test_amount_paid, 1);

    assert.equal(
        result.payment_status,
        "Test Payment Verified"
    );

    assert.equal(
        f.savedRecord().captured_minor,
        100
    );
});


// ========================================================
// 06. DUPLICATE CAPTURE PROTECTION
// ========================================================

test("repeated verification does not capture twice", async t => {

    const f = fixture(t);

    await f.service.create(f.input);

    f.state.status = "APPROVED";

    await f.capture();
    await f.capture();

    const captures = f.calls.filter(
        call =>
            call.route.endsWith("/capture") &&
            call.options.method === "POST"
    );

    assert.equal(captures.length, 1);
});


// ========================================================
// 07. WRONG AMOUNT PROTECTION
// ========================================================

test("incorrect provider amount blocks capture", async t => {

    const f = fixture(t);

    await f.service.create(f.input);

    f.state.status = "APPROVED";
    f.state.amount = "334.00";

    await assert.rejects(
        f.capture(),
        /mismatch/
    );

    assert.equal(
        f.calls.filter(
            call => call.route.endsWith("/capture")
        ).length,
        0
    );
});


// ========================================================
// 08. WRONG MERCHANT PROTECTION
// ========================================================

test("incorrect merchant blocks capture", async t => {

    const f = fixture(t);

    await f.service.create(f.input);

    f.state.status = "APPROVED";
    f.state.merchant = "OTHER-MERCHANT";

    await assert.rejects(
        f.capture(),
        /mismatch/
    );

    assert.equal(
        f.calls.filter(
            call => call.route.endsWith("/capture")
        ).length,
        0
    );
});


test("complete checkout details survive verified payment", async t => {

    const f = fixture(t);

    await f.service.create(f.input);

    f.state.status = "APPROVED";

    await f.capture();

    const orders = f.service.listVerifiedOrders(
        CUSTOMER
    );

    assert.equal(orders.length, 1);

    const order = orders[0];

    assert.equal(
        order.customer_name,
        "Test Customer"
    );

    assert.equal(
        order.customer_email,
        "customer@example.com"
    );

    assert.equal(
        order.customer_phone,
        "09123456789"
    );

    assert.equal(
        order.shipping_address,
        "Test Delivery Address"
    );

    assert.equal(order.total_amount, 334);

    assert.equal(order.test_amount_paid, 1);

    assert.equal(order.test_items.length, 1);
});


test("changed phone cannot reuse existing payment", async t => {

    const f = fixture(t);

    await f.service.create(f.input);

    const before = f.calls.length;

    await assert.rejects(

        f.service.create({

            ...f.input,

            customerPhone: "09987654321"
        })
    );

    assert.equal(f.calls.length, before);
});


test("missing verified address prevents payment creation", async t => {

    const f = fixture(t);

    await assert.rejects(

        f.service.create({

            ...f.input,

            verified: {

                ...f.input.verified,

                shipping: {}
            }
        }),

        /shipping address/
    );

    assert.equal(f.calls.length, 0);
});


test("customer history rejects unauthorized account", async t => {

    const f = fixture(t);

    assert.throws(

        () => f.service.listVerifiedOrders(
            OTHER_CUSTOMER
        ),

        /not authorized/
    );
});


test("Go Live checkout returns to port 5500", async t => {

    const f = fixture(t);

    const frontend =
        "http://localhost:5500";

    await f.service.create({

        ...f.input,

        origin: frontend
    });

    const createCall = f.calls.find(call =>

        call.route === "/v2/checkout/orders" &&

        call.options.method === "POST"
    );

    const context =
        createCall.options.body
            .payment_source.paypal
            .experience_context;

    assert.equal(

        new URL(context.return_url).origin,

        "http://localhost:5000"
    );

    assert.equal(

        new URL(context.cancel_url).origin,

        frontend
    );

    const origin =
        f.service.getReturnOrigin({

            requestId: REQUEST,

            paypalOrderId: "TEST-PAYPAL-ORDER"
        });

    assert.equal(origin, frontend);
});


test("port 5000 retains its original return origin", async t => {

    const f = fixture(t);

    await f.service.create(f.input);

    assert.equal(

        f.service.getReturnOrigin({

            requestId: REQUEST,

            paypalOrderId: "TEST-PAYPAL-ORDER"
        }),

        "http://localhost:5000"
    );
});


test("unknown PayPal return reference is rejected", async t => {

    const f = fixture(t);

    await f.service.create(f.input);

    assert.throws(

        () => f.service.getReturnOrigin({

            requestId: REQUEST,

            paypalOrderId: "UNKNOWN-PAYPAL-ORDER"
        }),

        /return origin unavailable/
    );
});


test("external frontend origin cannot create a test payment", async t => {

    const f = fixture(t);

    await assert.rejects(

        f.service.create({

            ...f.input,

            origin: "https://example.invalid"
        }),

        /origin/
    );

    assert.equal(f.calls.length, 0);
});


test("127.0.0.1 Go Live retains its own origin", async t => {

    const f = fixture(t);

    await f.service.create({

        ...f.input,

        origin: "http://127.0.0.1:5500"
    });

    assert.equal(

        f.service.getReturnOrigin({

            requestId: REQUEST,

            paypalOrderId: "TEST-PAYPAL-ORDER"
        }),

        "http://127.0.0.1:5500"
    );
});
