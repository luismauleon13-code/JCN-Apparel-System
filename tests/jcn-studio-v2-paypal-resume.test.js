
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(
    "customer/js/customer-orders.js",
    "utf8"
);

const start = source.indexOf(
    "function isLocalStudioPaymentPage()"
);

const end = source.indexOf(
    "function canCancelOrder(order)",
    start
);

assert.ok(start >= 0 && end > start);

function fixture() {

    const calls = [];
    const destinations = [];
    const errors = [];

    const order = {
        id: "fixture-order",
        user_id: "fixture-customer",
        payment_method: "PayPal",
        payment_status: "Unpaid",
        status: "Pending Payment",
        stock_reserved_at: "fixture",
        total_amount: 385,
        paypal_pricing_policy: "studio-v2-paypal-one-peso-v1",
        paypal_discount_minor: 38400,
        paypal_payable_minor: 100,
        inventory_items: [{
            source: "studio-v2",
            is_customized: true
        }]
    };

    const response = {
        success: true,
        order_id: order.id,
        paypal_order_id: "FIXTURE-PAYPAL",
        actual_amount: "1.00",
        approve_url:
            "https://www.paypal.com/checkoutnow"
    };

    const context = vm.createContext({

        URL,
        URLSearchParams,
        API_URL: "",
        paymentBusy: false,

        window: {
            location: Object.assign(new URL("http://localhost:5500"), {
                assign(value) { destinations.push(value); }
            })
        },

        isWaitingPayment: o =>
            o.payment_status === "Unpaid",

        getCurrentCustomer: () => ({
            id: "fixture-customer"
        }),

        localStorage: {
            getItem: () => "fixture-token"
        },

        formatCurrency: value => String(value),

        fetchFreshPaymentOrder: async () =>
            structuredClone(order),

        Swal: {
            fire: async () => ({
                isConfirmed: true
            })
        },

        loadOrders: async () => {},
        showSuccess() {},

        showError: async value =>
            errors.push(value),

        async fetch(url, options) {

            calls.push({
                url,
                body: JSON.parse(options.body)
            });

            if (url.endsWith("/cancel-order")) {

                order.status = "Cancelled";

                return {
                    ok: true,
                    json: async () => ({
                        success: true,
                        order_id: order.id,
                        status: "Cancelled"
                    })
                };
            }

            return {
                ok: true,
                json: async () => ({ ...response })
            };
        }
    });

    context.location = context.window.location;
    for (const [from, to] of [
        ["function isBulkStudioPaymentOrder(order)", "function bulkOrderPaymentSummary(order)"],
        ["function isStudioPayPalOrder(order)", "function displayedPromoPricing(order)"]
    ]) {
        const a = source.indexOf(from);
        const b = source.indexOf(to, a);
        assert.ok(a >= 0 && b > a);
        vm.runInContext(source.slice(a, b), context);
    }

    vm.runInContext(
        source.slice(start, end),
        context
    );

    return {
        context,
        order,
        calls,
        destinations,
        errors,
        response
    };
}

test("eligible customized order allows cancellation", async () => {

    const f = fixture();

    assert.equal(
        f.context.canCancelStudioPayment(f.order),
        true
    );

    await f.context.cancelStudioPayment(f.order.id);

    assert.equal(
        f.calls[0].url,
        "/api/paypal/studio-v2/cancel-order"
    );

    assert.equal(f.order.status, "Cancelled");
    assert.equal(f.errors.length, 0);
});

test("started payment cannot be cancelled", async () => {

    const f = fixture();

    f.order.paypal_started_at = "fixture";

    assert.equal(
        f.context.canCancelStudioPayment(f.order),
        false
    );

    await f.context.cancelStudioPayment(f.order.id);

    assert.equal(f.calls.length, 0);
});

test("paid orders cannot be cancelled", () => {

    const f = fixture();

    f.order.payment_status = "Paid";

    assert.equal(
        f.context.canCancelStudioPayment(f.order),
        false
    );
});

test("resume submits the existing system order", async () => {

    const f = fixture();

    await f.context.resumeStudioPayment(f.order);

    assert.equal(
        f.calls[0].url,
        "/api/paypal/studio-v2/resume"
    );

    assert.equal(
        f.calls[0].body.system_order_id,
        f.order.id
    );

    assert.equal(f.destinations.length, 1);
});

test("full-price or inconsistent stored promotion requires reconciliation without a new charge", async () => {
    for (const change of [{ paypal_pricing_policy: null }, { paypal_discount_minor: 1 }]) {
        const f = fixture();
        Object.assign(f.order, change);
        await assert.rejects(f.context.resumeStudioPayment(f.order), /reconciliation/);
        assert.equal(f.calls.length, 0);
        assert.equal(f.destinations.length, 0);
    }
});

test("uncertain capture blocks resume", async () => {

    const f = fixture();

    f.order.paypal_capture_started_at = "fixture";

    await assert.rejects(
        f.context.resumeStudioPayment(f.order),
        /Verify Existing Payment/
    );

    assert.equal(f.calls.length, 0);
});

test("changed provider reference blocks resume redirect", async () => {

    const f = fixture();

    f.order.paypal_order_id = "ORIGINAL-PAYPAL";

    await assert.rejects(
        f.context.resumeStudioPayment(f.order),
        /safely resumed/
    );

    assert.equal(f.destinations.length, 0);
});

test("incorrect amount blocks resume redirect", async () => {

    const f = fixture();

    f.response.actual_amount = "385.00";

    await assert.rejects(
        f.context.resumeStudioPayment(f.order),
        /safely resumed/
    );

    assert.equal(f.destinations.length, 0);
});

test("hosted origin blocks customized payment actions", async () => {

    const f = fixture();

    f.context.window.location.hostname =
        "jcn.example.invalid";

    assert.equal(
        f.context.canCancelStudioPayment(f.order),
        false
    );

    await assert.rejects(
        f.context.resumeStudioPayment(f.order),
        /verification is not available in this environment/
    );

    assert.equal(f.calls.length, 0);
});
