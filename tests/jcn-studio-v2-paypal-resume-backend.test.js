"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    mountStudioPayPalRoutes
} = require("../backend/services/jcn-studio-v2-paypal-routes");

const MAIN = "https://wxnhqntrydzzwzwrqghk.supabase.co";

const CUSTOMER = "11111111-1111-4111-8111-111111111111";
const ORDER = "22222222-2222-4222-8222-222222222222";
const REVIEW = "33333333-3333-4333-8333-333333333333";

function fixture() {

    const handlers = {};
    const calls = [];
    const auth = () => {};

    const state = {
        expired: false
    };

    const order = {
        id: ORDER,
        user_id: CUSTOMER,
        payment_method: "PayPal",
        payment_status: "Unpaid",
        status: "Pending Payment",
        stock_reserved_at: new Date().toISOString(),
        checkout_request_id: REVIEW,
        subtotal: 300,
        delivery_fee: 85,
        total_amount: 385,
        paypal_pricing_policy: "studio-v2-paypal-one-peso-v1",
        paypal_discount_minor: 38400,
        paypal_payable_minor: 100,

        inventory_items: [{
            source: "studio-v2",
            is_customized: true,
            approved_design_id: REVIEW,
            custom_design_request_id: REVIEW,
            approved_design_version: 1,
            price: 300,
            quantity: 1
        }]
    };

    const details = {
        id: "FIXTURE-PAYPAL",
        intent: "CAPTURE",
        status: "CREATED",

        purchase_units: [{
            reference_id: ORDER,

            payee: {
                merchant_id: "FIXTURE-MERCHANT"
            },

            amount: {
                currency_code: "PHP",
                value: "1.00"
            }
        }],

        links: [{
            rel: "approve",
            href: "https://www.paypal.com/checkoutnow"
        }]
    };

    const env = {
        NODE_ENV: "development",
        SUPABASE_URL: MAIN,
        JCN_STUDIO_V2_DB_CONFIG_ENABLED: "true",
        JCN_STUDIO_V2_PAYPAL_ENABLED: "true",
        JCN_STUDIO_V2_PAYPAL_ONE_PESO_ENABLED: "true",
        JCN_STUDIO_V2_PAYPAL_ONE_PESO_OWNER_APPROVED: "true",
        JCN_PAYPAL_CHECKOUT_MODE: "verified",
        JCN_PAYPAL_ENVIRONMENT: "live",
        PAYPAL_CLIENT_ID: "offline-fixture",
        PAYPAL_CLIENT_SECRET: "offline-fixture",
        JCN_PAYPAL_CAPSTONE_TEST_MODE: "false",
        JCN_STUDIO_V2_PAYPAL_TEST_CUSTOMER_ID: CUSTOMER,
        JCN_STUDIO_V2_PAYPAL_MERCHANT_ID: "FIXTURE-MERCHANT",
        PORT: "5000"
    };

    mountStudioPayPalRoutes({

        app: {
            post(url, ...args) {
                handlers[url] = args;
            },

            get(url, ...args) {
                handlers[url] = args;
            }
        },

        env,
        authenticate: auth,

        getOrder: async id => {

            assert.equal(id, ORDER);

            return structuredClone(order);
        },

        supabase: {

            supabaseUrl: MAIN,

            async rpc(name, args) {

                calls.push({
                    type: "rpc",
                    name,
                    args
                });

                assert.equal(name, "jcn_studio_v2_paypal_attempt_v1");
                assert.equal(args.p_order_id, ORDER);
                assert.equal(args.p_customer_id, CUSTOMER);

                if (state.expired) {

                    return {
                        error: {
                            code: "P0408"
                        }
                    };
                }

                if (args.p_action === "prepare") {

                    order.paypal_environment = "live";
                    order.paypal_amount_minor = 100;
                    order.paypal_started_at ||= new Date().toISOString();

                } else if (args.p_action === "bind") {

                    order.paypal_order_id =
                        args.p_paypal_id;

                } else {

                    throw Error(
                        "Unexpected payment operation."
                    );
                }

                return {
                    data: structuredClone(order)
                };
            }
        },

        async provider(route, options = {}) {

            calls.push({
                type: "provider",
                route,
                options
            });

            if (route === "/v2/checkout/orders") {

                assert.equal(options.method, "POST");

                assert.equal(
                    options.body.purchase_units[0].amount.value,
                    "1.00"
                );

                return {
                    id: details.id
                };
            }

            assert.equal(
                route,
                "/v2/checkout/orders/" + details.id
            );

            return structuredClone(details);
        }
    });

    const route =
        handlers["/api/paypal/studio-v2/resume"];

    assert.ok(route);
    assert.equal(route[0], auth);

    const req = {
        customer: { id: CUSTOMER },

        body: {
            system_order_id: ORDER
        },

        headers: {},

        socket: {
            remoteAddress: "127.0.0.1",
            localAddress: "127.0.0.1"
        }
    };

    async function run() {

        const result = {
            code: 200,
            body: null
        };

        const res = {

            set() {},

            status(code) {
                result.code = code;
                return this;
            },

            json(body) {
                result.body = body;
                return this;
            }
        };

        await route.at(-1)(req, res);

        return result;
    }

    return {
        req,
        env,
        order,
        details,
        calls,
        state,
        run,

        providerCalls() {

            return calls.filter(
                call => call.type === "provider"
            );
        },

        creates() {

            return calls.filter(
                call =>
                    call.type === "provider" &&
                    call.route === "/v2/checkout/orders"
            );
        }
    };
}

test("resume creates payment for existing reserved order", async () => {

    const f = fixture();

    const result = await f.run();

    assert.equal(result.code, 200);
    assert.equal(result.body.order_id, ORDER);
    assert.equal(result.body.actual_amount, "1.00");
    assert.equal(f.order.total_amount, 385);
    assert.equal(f.order.paypal_discount_minor + f.order.paypal_amount_minor, 38500);
    assert.equal(f.creates().length, 1);
});

test("repeated resume never creates another provider order", async () => {

    const f = fixture();

    await f.run();

    const result = await f.run();

    assert.equal(result.code, 200);
    assert.equal(f.creates().length, 1);
});

test("linked PayPal order reference is reused", async () => {

    const f = fixture();

    f.order.paypal_order_id = f.details.id;

    const result = await f.run();

    assert.equal(result.code, 200);

    assert.equal(
        result.body.paypal_order_id,
        f.details.id
    );

    assert.equal(f.creates().length, 0);
});

test("uncertain capture blocks payment resume", async () => {

    const f = fixture();

    f.order.paypal_capture_started_at = "fixture";

    assert.equal((await f.run()).code, 409);
    assert.equal(f.calls.length, 0);
});

test("paid order cannot resume payment", async () => {

    const f = fixture();

    f.order.payment_status = "Paid";

    assert.equal((await f.run()).code, 409);
    assert.equal(f.calls.length, 0);
});

test("other customer order rejected", async () => {

    const f = fixture();

    f.order.user_id = REVIEW;

    assert.equal((await f.run()).code, 404);
    assert.equal(f.calls.length, 0);
});

test("unauthorized customer rejected", async () => {

    const f = fixture();

    f.req.customer.id = REVIEW;

    assert.equal((await f.run()).code, 403);
    assert.equal(f.calls.length, 0);
});

test("expired reservation blocks provider access", async () => {

    const f = fixture();

    f.state.expired = true;

    assert.equal((await f.run()).code, 409);
    assert.equal(f.providerCalls().length, 0);
});

test("incorrect merchant blocks resumed payment", async () => {

    const f = fixture();

    f.order.paypal_order_id = f.details.id;

    f.details.purchase_units[0].payee.merchant_id =
        "WRONG-MERCHANT";

    const result = await f.run();

    assert.equal(result.code, 409);
    assert.equal(result.body.success, false);
    assert.equal(f.providerCalls().length, 1);
    assert.equal(f.creates().length, 0);
});

test("incorrect amount blocks resumed payment", async () => {

    const f = fixture();

    f.order.paypal_order_id = f.details.id;

    f.details.purchase_units[0].amount.value = "385.00";

    assert.equal((await f.run()).code, 409);
    assert.equal(f.providerCalls().length, 1);
    assert.equal(f.creates().length, 0);
});

test("hosted environment cannot resume local test payment", async () => {

    const f = fixture();

    f.env.VERCEL = "1";

    assert.equal((await f.run()).code, 409);
    assert.equal(f.calls.length, 0);
});
