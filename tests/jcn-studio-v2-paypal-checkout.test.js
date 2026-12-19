"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const source = fs.readFileSync(
    "customer/js/customer-checkout.js",
    "utf8"
);

const CUSTOMER =
    "11111111-1111-4111-8111-111111111111";

const REVIEW =
    "22222222-2222-4222-8222-222222222222";

const PRODUCT =
    "33333333-3333-4333-8333-333333333333";

const ORDER =
    "44444444-4444-4444-8444-444444444444";

function fixture({enabled = true, onDigest = () => {}} = {}) {

    const calls = [];
    const checks = [];
    const destinations = [];
    const storage = new Map();

    storage.set("customerToken", "fixture-token");

    const user = {
        id: CUSTOMER,
        address: "Fixture Address",
        phone: "09123456789"
    };

    const cart = [{
        source: "studio-v2",
        is_customized: true,
        approved_design_id: REVIEW,
        custom_design_request_id: REVIEW,
        approved_design_version: 1,
        product_id: PRODUCT,
        cartKey: "fixture-design",
        size: "M",
        color: "Black",
        quantity: 1,
        price: 300
    }];

    const session = {
        customer_id: CUSTOMER,
        source: "cart",
        items: cart
    };

    const response = {
        success: true,
        order_id: ORDER,
        paypal_order_id: "FIXTURE-PAYPAL",
        actual_amount: "1.00",
        approve_url:
            "https://www.paypal.com/checkoutnow?token=FIXTURE-PAYPAL"
    };

    const location = {
        origin: "http://localhost:5500", hostname: "localhost", port: "5500",
        search: "", assign(value) { destinations.push(value); }
    };
    const context = vm.createContext({
        window: { location, addEventListener() {} },
        location, URL, URLSearchParams, TextEncoder,
        crypto: { subtle: { async digest(...args) {
            const hash = await webcrypto.subtle.digest(...args);
            onDigest();
            return hash;
        } } },
        document: { addEventListener() {}, getElementById() { return null; } },
        localStorage: {
            getItem: key => key === "customerUser" ? JSON.stringify(user) : storage.get(key) ?? null,
            setItem: (key, value) => storage.set(key, value)
        },
        sessionStorage: {
            getItem: key => key === "checkoutSession_" + CUSTOMER ? JSON.stringify(session) : null
        },
        async fetch(url, options) {
            if (url === "/api/paypal/studio-v2/capabilities") {
                checks.push(options);
                return { ok: true, json: async () => ({
                    success: true, enabled, currency: "PHP", actual_amount: "1.00",
                    pricing_policy: "studio-v2-paypal-one-peso-v1",
                    min_quantity: 1, max_quantity: 9, bulk_enabled: false
                }) };
            }
            calls.push({
                url,
                payload: JSON.parse(options.body)
            });

            return {
                ok: true,
                json: async () => ({ ...response })
            };
        }

    });

    vm.runInContext(source, context);
    vm.runInContext('checkoutShippingQuote = { address: getCheckoutCustomer().address, delivery_fee: 85 }; updateTotals = () => {}; setCheckoutLoading = () => {};', context);

    return {
        calls, checks,
        destinations,
        storage,
        user,
        cart: vm.runInContext("cart", context),
        response,
        context,

        run() {
            return context.createCustomizedPayPalCheckout(
                "fixture-token",
                user
            );
        }
    };
}

test("approved design uses dedicated checkout endpoint", async () => {

    const f = fixture();

    await f.run();

    assert.equal(
        f.calls[0].url,
        "http://localhost:5500/api/paypal/studio-v2/checkout"
    );

    assert.equal(f.checks.length, 1);
    assert.equal(f.checks[0].headers.Authorization, "Bearer fixture-token");
    assert.equal(f.checks[0].cache, "no-store");
    assert.equal(f.calls[0].payload.total_amount, 385);
    assert.equal(f.destinations[0], f.response.approve_url);
    assert.equal(f.calls[0].payload.request_id, REVIEW);
    assert.equal(f.destinations.length, 1);

    assert.ok(
        f.storage.has(
            "jcnPayPalCart_" + CUSTOMER + "_" + REVIEW
        )
    );
});

test("unapproved origin blocks customized payment before capability lookup", async () => {

    const f = fixture();

    f.context.location.origin = "https://jcn.example.invalid";
    await assert.rejects(f.run(), /Customized PayPal is unavailable/);
    assert.equal(f.checks.length, 0);
    assert.equal(f.calls.length, 0);
});

test("server denial blocks local checkout even with a legacy URL opt-in", async () => {
    const f = fixture({enabled:false});
    f.context.location.search = "?studio_paypal_test=1";
    await assert.rejects(f.run(), /Customized PayPal is unavailable/);
    assert.equal(f.checks.length, 1);
    assert.equal(f.calls.length, 0);
    assert.equal(f.destinations.length, 0);
    assert.equal(f.storage.size, 1);
});

test("authorized checkout without URL opt-in proceeds to PayPal for approval", async () => {
    const f = fixture();
    f.context.location.search = "";
    await f.run();
    assert.equal(f.calls.length, 1);
    assert.equal(f.destinations.length, 1);
});

test("changed quote during fingerprint calculation blocks checkout", async () => {
    const f = fixture({onDigest: () => vm.runInContext("checkoutShippingQuote.delivery_fee = 99", f.context)});
    await assert.rejects(f.run(), /session changed/);
    assert.equal(f.calls.length, 0);
});

test("bulk order cannot enter full-payment checkout", async () => {

    const f = fixture();

    f.cart[0].quantity = 10;

    await assert.rejects(f.run(), /Review your approved design and shipping quote/);

    assert.equal(f.calls.length, 0);
});

test("mixed checkout rejected", async () => {

    const f = fixture();

    f.cart.push({
        source: "regular",
        quantity: 1,
        price: 300
    });

    await assert.rejects(f.run(), /Review your approved design and shipping quote/);

    assert.equal(f.calls.length, 0);
});

test("retry retains identical request identity", async () => {

    const f = fixture();

    await f.run();
    await f.run();

    assert.equal(
        f.calls[0].payload.request_id,
        f.calls[1].payload.request_id
    );
});

test("changed phone cannot reuse uncertain payment", async () => {

    const f = fixture();

    await f.run();

    f.user.phone = "09987654321";

    await assert.rejects(
        f.run(),
        /Previous payment attempt/
    );

    assert.equal(f.calls.length, 1);
});

test("incorrect payment amount blocks redirect", async () => {

    const f = fixture();

    f.response.actual_amount = "385.00";

    await assert.rejects(
        f.run(),
        /could not be confirmed/
    );

    assert.equal(f.destinations.length, 0);
});

test("external approval URL rejected", async () => {

    const f = fixture();

    f.response.approve_url =
        "https://example.invalid/payment";

    await assert.rejects(
        f.run(),
        /Invalid PayPal approval URL/
    );

    assert.equal(f.destinations.length, 0);
});

test("approved payment returns to authenticated verification", async () => {

    const f = fixture();

    f.response.requires_capture_verification = true;

    await f.run();

    assert.match(
        f.destinations[0],
        /studio_paypal=returned/
    );

    assert.match(
        f.destinations[0],
        /customer-orders.html/
    );
});
