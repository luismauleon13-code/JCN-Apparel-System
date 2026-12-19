"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(
    "customer/js/customer-orders.js",
    "utf8"
);

function extract(start, end) {

    const a = source.indexOf(start);
    const b = source.indexOf(end, a);

    assert.ok(a >= 0 && b > a);

    return source.slice(a, b);
}

const helper = extract(
    "function isStudioPayPalOrder(order)",
    "async function handlePaymentReturn()"
);

const paidCheck = extract(
    "function isVerifiedPaid(order)",
    "/* ============================================"
);

const CUSTOMER =
    "11111111-1111-4111-8111-111111111111";

const ORDER =
    "22222222-2222-4222-8222-222222222222";

function fixture() {

    const calls = [];
    const errors = [];
    const cleanup = [];

    const order = {
        id: ORDER,
        user_id: CUSTOMER,
        payment_method: "PayPal",
        payment_status: "Unpaid",
        status: "Pending Payment",
        total_amount: 385,
        paypal_order_id: "FIXTURE-PAYPAL",
        paypal_environment: "live",
        paypal_amount_minor: 38500,
        stock_reserved_at: "fixture",
        inventory_items: [{
            source: "studio-v2",
            is_customized: true
        }]
    };

    const settings = {
        settle: true,
        verified: true
    };

    const context = vm.createContext({

        URL,
        URLSearchParams,
        API_URL: "",

        window: { location: new URL("http://localhost:5500") },

        document: {
            title: "My Orders"
        },

        history: {
            replaceState() {}
        },

        localStorage: {
            getItem: () => "fixture-token"
        },

        getCurrentCustomer: () => ({
            id: CUSTOMER
        }),

        isCancelledOrder: o =>
            o.status === "Cancelled",

        isWaitingPayment: o =>
            o.payment_status === "Unpaid",

        fetchFreshPaymentOrder: async () =>
            structuredClone(order),

        clearVerifiedAttempt: async o =>
            cleanup.push(o.id),

        loadOrders: async () => {},

        selectOrder() {},

        showError: async message =>
            errors.push(message),

        Swal: {
            fire: async () => {}
        },

        async fetch(url, options) {

            calls.push({
                url,
                body: JSON.parse(options.body)
            });

            if (settings.settle) {

                order.payment_status = "Paid";
                order.status = "Processing";
                order.paypal_capture_id =
                    "FIXTURE-CAPTURE";

                if (settings.verified) {
                    order.paypal_verified_at =
                        "fixture";
                }
            }

            return {
                ok: true,
                json: async () => ({
                    success: true,
                    paypal_capture_id:
                        "FIXTURE-CAPTURE"
                })
            };
        }
    });

    context.location = context.window.location;
    vm.runInContext(extract(
        "function isBulkStudioPaymentOrder(order)",
        "function bulkOrderPaymentSummary(order)"
    ), context);
    vm.runInContext(helper, context);
    vm.runInContext(paidCheck, context);

    return {
        calls,
        errors,
        cleanup,
        order,
        settings,
        context,

        run(
            state = "returned",
            paypalId = "FIXTURE-PAYPAL"
        ) {
            return context.handleStudioPayPalReturn(
                new URL(
                    "http://localhost:5500/orders?" +
                    new URLSearchParams({
                        studio_paypal: state,
                        order_id: ORDER,
                        paypal_order_id: paypalId
                    })
                )
            );
        }
    };
}

test("verified return uses dedicated capture endpoint", async () => {

    const f = fixture();

    await f.run();

    assert.equal(
        f.calls[0].url,
        "/api/paypal/studio-v2/capture"
    );

    assert.equal(f.cleanup.length, 1);
    assert.equal(f.errors.length, 0);
});

test("cancelled payment return never captures", async () => {

    const f = fixture();

    await f.run("cancelled");

    assert.equal(f.calls.length, 0);
    assert.equal(f.cleanup.length, 0);
});

test("incorrect PayPal reference prevents capture", async () => {

    const f = fixture();

    await f.run("returned", "WRONG-REFERENCE");

    assert.equal(f.calls.length, 0);
    assert.equal(f.cleanup.length, 0);
    assert.match(f.errors[0], /does not match/);
});

test("unconfirmed database payment preserves cart", async () => {

    const f = fixture();

    f.settings.settle = false;

    await f.run();

    assert.equal(f.cleanup.length, 0);
    assert.match(f.errors[0], /not yet confirmed/);
});

test("Paid label without verification timestamp is insufficient", async () => {

    const f = fixture();

    f.settings.verified = false;

    await f.run();

    assert.equal(f.cleanup.length, 0);
    assert.match(f.errors[0], /not yet confirmed/);
});

test("already verified payment does not capture twice", async () => {

    const f = fixture();

    await f.run();
    await f.run();

    assert.equal(f.calls.length, 1);
});

test("hosted payment return is blocked", async () => {

    const f = fixture();

    f.context.window.location.hostname =
        "jcn.example.invalid";

    await f.run();

    assert.equal(f.calls.length, 0);
    assert.equal(f.cleanup.length, 0);
});

test("regular payment keeps original capture endpoint", () => {

    const f = fixture();

    assert.equal(
        f.context.studioPaymentCaptureEndpoint({
            inventory_items: [{
                source: "regular"
            }]
        }),
        "/api/paypal/capture-order"
    );
});

test("wrong customer cannot capture order", async () => {

    const f = fixture();

    f.order.user_id = "OTHER-CUSTOMER";

    await f.run();

    assert.equal(f.calls.length, 0);
    assert.equal(f.cleanup.length, 0);
});

test("incorrect saved payment amount is not verified", () => {

    const f = fixture();

    f.order.payment_status = "Paid";
    f.order.paypal_capture_id = "FIXTURE-CAPTURE";
    f.order.paypal_verified_at = "fixture";
    f.order.paypal_amount_minor = 100;

    assert.equal(
        f.context.isVerifiedPaid(f.order),
        false
    );
});
