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

const start = source.indexOf(
    "function studioPayPalTestEnabled()"
);

const end = source.indexOf(
    "async function createPayPalOrder()",
    start
);

assert.ok(start >= 0 && end > start);

const helper = source.slice(start, end);

const CUSTOMER =
    "11111111-1111-4111-8111-111111111111";

const REVIEW =
    "22222222-2222-4222-8222-222222222222";

const PRODUCT =
    "33333333-3333-4333-8333-333333333333";

const ORDER =
    "44444444-4444-4444-8444-444444444444";

function fixture({confirm = true, onConfirm = () => {}} = {}) {

    const calls = [];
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
        quantity: 1
    }];

    const session = {
        source: "cart",
        items: cart
    };

    const response = {
        success: true,
        order_id: ORDER,
        paypal_order_id: "FIXTURE-PAYPAL",
        actual_amount: "385.00",
        approve_url:
            "https://www.paypal.com/checkoutnow?token=FIXTURE-PAYPAL"
    };

    const context = vm.createContext({

        Swal: {fire: async () => { onConfirm(); return {isConfirmed: confirm}; }},
        cart,
        URL,
        URLSearchParams,
        TextEncoder,
        crypto: webcrypto,

        API_URL: "",
        checkoutNavigating: false,

        checkoutShippingQuote: {
            address: user.address,
            delivery_fee: 85
        },

        location: {
            protocol: "http:",
            hostname: "127.0.0.1",
            port: "5000",
            search: "?studio_paypal_test=1",

            assign(value) {
                destinations.push(value);
            }
        },

        document: {
            getElementById() {
                return null;
            }
        },

        localStorage: {
            getItem: key => storage.get(key) ?? null,
            setItem: (key, value) =>
                storage.set(key, value)
        },

        getCheckoutSession: () => session,
        getCheckoutCustomer: () => user,
        calculateSubtotal: () => 300,
        setCheckoutLoading() {},

        async fetch(url, options) {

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

    vm.runInContext(helper, context);

    return {
        calls,
        destinations,
        storage,
        user,
        cart,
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
        "/api/paypal/studio-v2/checkout"
    );

    assert.equal(f.calls[0].payload.total_amount, 385);
    assert.equal(f.calls[0].payload.request_id, REVIEW);
    assert.equal(f.destinations.length, 1);

    assert.ok(
        f.storage.has(
            "jcnPayPalCart_" + CUSTOMER + "_" + REVIEW
        )
    );
});

test("hosted environment blocks customized payment", async () => {

    const f = fixture();

    f.context.location.hostname =
        "jcn.example.invalid";

    await assert.rejects(f.run(), /not yet available/);

    assert.equal(f.calls.length, 0);
});

test("local checkout requires explicit confirmation, without a URL test parameter", async () => {
    const f = fixture({confirm:false});
    f.context.location.search = "";
    await f.run();
    assert.equal(f.calls.length, 0);
    assert.equal(f.destinations.length, 0);
    assert.equal(f.storage.size, 1);
});

test("local checkout without URL opt-in can proceed after consent", async () => {
    const f = fixture();
    f.context.location.search = "";
    await f.run();
    assert.equal(f.calls.length, 1);
    assert.equal(f.destinations.length, 1);
});

test("changed quote during confirmation blocks checkout", async () => {
    const f = fixture({onConfirm:()=>{f.context.checkoutShippingQuote.delivery_fee=99;}});
    await assert.rejects(f.run(), /session changed/);
    assert.equal(f.calls.length, 0);
});

test("bulk order cannot enter full-payment checkout", async () => {

    const f = fixture();

    f.cart[0].quantity = 10;

    await assert.rejects(f.run(), /downpayment/);

    assert.equal(f.calls.length, 0);
});

test("mixed checkout rejected", async () => {

    const f = fixture();

    f.cart.push({
        source: "regular",
        quantity: 1
    });

    await assert.rejects(f.run(), /Mixed customized/);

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

    f.response.actual_amount = "1.00";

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
