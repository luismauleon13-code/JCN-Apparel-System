
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    mountStudioPayPalRoutes
} = require("../backend/services/jcn-studio-v2-paypal-routes");

const MAIN =
    "https://wxnhqntrydzzwzwrqghk.supabase.co";

const CUSTOMER =
    "11111111-1111-4111-8111-111111111111";

const ORDER =
    "22222222-2222-4222-8222-222222222222";

const REVIEW =
    "33333333-3333-4333-8333-333333333333";

function fixture({ verified = false } = {}) {

    const handlers = {};

    const calls = [];

    const state = {
        restored: 0,
        providerCalls: 0,
        reads: 0,
        rejectRPC: false,
        invalidResponse: false
    };

    const order = {
        id: ORDER,
        user_id: CUSTOMER,
        payment_method: "PayPal",
        payment_status: "Unpaid",
        status: "Pending Payment",
        stock_reserved_at: "fixture",
        checkout_request_id: REVIEW,
        inventory_items: [{
            source: "studio-v2",
            is_customized: true,
            approved_design_id: REVIEW,
            quantity: 2
        }]
    };

    const env = {
        NODE_ENV: "development",
        SUPABASE_URL: MAIN,
        JCN_STUDIO_V2_DB_CONFIG_ENABLED: "true",
        JCN_STUDIO_V2_PAYPAL_ENABLED: "true",
        JCN_PAYPAL_CHECKOUT_MODE: "verified",
        JCN_PAYPAL_ENVIRONMENT: "live",
        PAYPAL_CLIENT_ID: "offline-fixture",
        PAYPAL_CLIENT_SECRET: "offline-fixture",
        JCN_PAYPAL_CAPSTONE_TEST_MODE: "false",
        JCN_STUDIO_V2_PAYPAL_TEST_CUSTOMER_ID: CUSTOMER,
        JCN_STUDIO_V2_PAYPAL_MERCHANT_ID: "FIXTURE-MERCHANT",
        PORT: "5000"
    };

        const details = {
        id: "FIXTURE-PAYPAL",
        intent: "CAPTURE",
        status: "APPROVED",
        purchase_units: [{
            reference_id: ORDER,
            payee: {
                merchant_id: "FIXTURE-MERCHANT"
            },
            amount: {
                currency_code: "PHP",
                value: "1.00"
            }
        }]
    };

    if (verified) {
        Object.assign(order, {
            subtotal: 300,
            delivery_fee: 85,
            total_amount: 385,
            paypal_pricing_policy: "studio-v2-paypal-one-peso-v1",
            paypal_discount_minor: 38400,
            paypal_payable_minor: 100,
            paypal_order_id: details.id,
            paypal_environment: "live",
            paypal_amount_minor: 100,
            paypal_started_at: new Date().toISOString()
        });

        Object.assign(order.inventory_items[0], {
            custom_design_request_id: REVIEW,
            approved_design_version: 1,
            quantity: 1,
            price: 300
        });

        env.JCN_STUDIO_V2_PAYPAL_ONE_PESO_ENABLED = "true";
        env.JCN_STUDIO_V2_PAYPAL_ONE_PESO_OWNER_APPROVED = "true";
    }

    const authenticate = () => {};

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
        authenticate,

        provider: async (route, input = {}) => {
            state.providerCalls++;
                        if (!verified || state.providerUnavailable) {
                throw Error("Unexpected provider request.");
            }

            assert.equal(
                route,
                `/v2/checkout/orders/${details.id}`
            );

            assert.equal(input.method || "GET", "GET");

            return structuredClone(details);
        },

        getOrder: async () => {
            state.reads++;
            return structuredClone(order);
        },

        supabase: {

            supabaseUrl: MAIN,

            async rpc(name, args) {

                calls.push({ name, args });

                assert.equal(
                    name,
                                        verified
                        ? "jcn_studio_v2_paypal_cancel_verified_v1"
                        : "jcn_studio_v2_cancel_paypal_v1"
                );

                assert.equal(args.p_order_id, ORDER);
                assert.equal(args.p_actor_id, CUSTOMER);
                                assert.equal(args.p_action, "cancel");

                if (verified) {
                    assert.equal(
                        args.p_verified_paypal_id,
                        details.id
                    );
                }

                if (state.rejectRPC) {

                    return {
                        error: {
                            code: "P0001"
                        }
                    };
                }

                if (state.invalidResponse) {

                    return {
                        data: {
                            id: ORDER,
                            user_id: CUSTOMER,
                            status: "Pending Payment"
                        }
                    };
                }

                // Simulated atomic stock restoration.
                // No actual inventory or database connection.

                if (order.status !== "Cancelled") {

                    state.restored += order.inventory_items[0].quantity;
                    order.status = "Cancelled";
                }

                return {
                    data: structuredClone(order)
                };
            }
        }
    });

    const route =
        handlers["/api/paypal/studio-v2/cancel-order"];

    assert.ok(route);
    assert.equal(route[0], authenticate);

    const req = {
        customer: { id: CUSTOMER },
        body: { system_order_id: ORDER },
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

        if (!verified) assert.equal(state.providerCalls, 0);

        return result;
    }

    return {
        req,
        env,
        order,
        calls,
        state,
        details,
        run
    };
}

test("eligible cancellation invokes the atomic RPC", async () => {

    const f = fixture();

    const result = await f.run();

    assert.equal(result.code, 200);
    assert.equal(result.body.success, true);
    assert.equal(f.calls.length, 1);
    assert.equal(f.state.restored, 2);
});

test("repeated cancellation does not simulate duplicate restock", async () => {

    const f = fixture();

    await f.run();
    await f.run();

    assert.equal(f.state.restored, 2);
    assert.equal(f.order.status, "Cancelled");
});

test("unauthorized customer cannot access order", async () => {

    const f = fixture();

    f.req.customer.id = REVIEW;

    const result = await f.run();

    assert.equal(result.code, 403);
    assert.equal(f.calls.length, 0);
    assert.equal(f.state.reads, 0);
});

test("another customer's order cannot be cancelled", async () => {

    const f = fixture();

    f.order.user_id = REVIEW;

    const result = await f.run();

    assert.equal(result.code, 404);
    assert.equal(f.calls.length, 0);
});

test("invalid order ID rejected before database access", async () => {

    const f = fixture();

    f.req.body.system_order_id = "invalid";

    const result = await f.run();

    assert.equal(result.code, 400);
    assert.equal(f.state.reads, 0);
    assert.equal(f.calls.length, 0);
});

test("hosted and forwarded requests remain blocked", async () => {

    const hosted = fixture();

    hosted.env.VERCEL = "1";

    assert.equal((await hosted.run()).code, 409);
    assert.equal(hosted.state.reads, 0);

    const forwarded = fixture();

    forwarded.req.headers["x-forwarded-for"] =
        "192.0.2.1";

    assert.equal((await forwarded.run()).code, 409);
    assert.equal(forwarded.calls.length, 0);
});

test("disabled feature rejects cancellation", async () => {

    const f = fixture();

    f.env.JCN_STUDIO_V2_PAYPAL_ENABLED = "false";

    assert.equal((await f.run()).code, 409);
    assert.equal(f.calls.length, 0);
});

test("paid order cannot be cancelled", async () => {

    const f = fixture();

    f.order.payment_status = "Paid";

    assert.equal((await f.run()).code, 409);
    assert.equal(f.calls.length, 0);
});

test("existing PayPal reference blocks cancellation", async () => {

    const f = fixture();

    f.order.paypal_order_id = "FIXTURE-PAYPAL";

    assert.equal((await f.run()).code, 409);
    assert.equal(f.calls.length, 0);
});

test("uncertain payment attempt blocks cancellation", async () => {

    for (const field of [
        "paypal_started_at",
        "paypal_capture_started_at",
        "paypal_capture_id",
        "paypal_verified_at",
        "paypal_environment",
        "paypal_amount_minor"
    ]) {

        const f = fixture();

        f.order[field] = "fixture";

        assert.equal((await f.run()).code, 409);
        assert.equal(f.calls.length, 0);
        assert.equal(f.state.restored, 0);
    }
});

test("regular orders and invalid approved references rejected", async () => {

    const f = fixture();

    f.order.inventory_items[0].source = "regular";

    assert.equal((await f.run()).code, 409);
    assert.equal(f.calls.length, 0);

    const mismatch = fixture();

    mismatch.order.inventory_items[0].approved_design_id =
        ORDER;

    assert.equal((await mismatch.run()).code, 409);
    assert.equal(mismatch.calls.length, 0);
});

test("COD orders cannot use customized PayPal cancellation", async () => {

    const f = fixture();

    f.order.payment_method = "COD";

    assert.equal((await f.run()).code, 409);
    assert.equal(f.calls.length, 0);
});

test("database rejection never confirms cancellation", async () => {

    const f = fixture();

    f.state.rejectRPC = true;

    const result = await f.run();

    assert.equal(result.code, 409);
    assert.equal(result.body.success, false);
    assert.equal(f.state.restored, 0);
});

test("unexpected database response fails closed", async () => {

    const f = fixture();

    f.state.invalidResponse = true;

    const result = await f.run();

    assert.equal(result.code, 409);
    assert.equal(result.body.success, false);
    assert.equal(f.state.restored, 0);
});

test("order already undergoing preparation cannot be cancelled", async () => {

    const f = fixture();

    f.order.status = "Processing";

    assert.equal((await f.run()).code, 409);
    assert.equal(f.calls.length, 0);
});

test('bulk order with empty legacy provider fields never reaches full-payment cancellation RPC', async () => {
    const f = fixture();
    f.order.inventory_items[0].quantity = 10;
    assert.equal((await f.run()).code, 409);
    assert.equal(f.calls.length, 0);
    assert.equal(f.state.restored, 0);
});
test('refunded customized order never reaches cancellation RPC', async () => {
    const f = fixture();
    f.order.paypal_refund_id = 'REFUND-FIXTURE';
    assert.equal((await f.run()).code, 409);
    assert.equal(f.calls.length, 0);
});

// JCN_MC13_ROUTE_TESTS

test("verified customized cancellation reaches correct RPC", async () => {
    const f = fixture({ verified: true });

    const result = await f.run();

    assert.equal(result.code, 200);
    assert.equal(result.body.success, true);
    assert.equal(f.state.providerCalls, 1);
    assert.equal(f.calls.length, 1);
    assert.equal(f.state.restored, 1);
    assert.equal(f.order.status, "Cancelled");
});

test("verified cancellation retry never restores stock twice", async () => {
    const f = fixture({ verified: true });

    assert.equal((await f.run()).code, 200);
    assert.equal((await f.run()).code, 200);

    assert.equal(f.state.restored, 1);
    assert.equal(f.calls.length, 1);
});

test("completed provider payment blocks cancellation RPC", async () => {
    const f = fixture({ verified: true });

    f.details.status = "COMPLETED";

    assert.equal((await f.run()).code, 409);
    assert.equal(f.calls.length, 0);
    assert.equal(f.state.restored, 0);
});

test("provider outage blocks cancellation RPC", async () => {
    const f = fixture({ verified: true });

    f.state.providerUnavailable = true;

    assert.equal((await f.run()).code, 409);
    assert.equal(f.calls.length, 0);
    assert.equal(f.state.restored, 0);
});

test("database rejection blocks verified cancellation", async () => {
    const f = fixture({ verified: true });

    f.state.rejectRPC = true;

    assert.equal((await f.run()).code, 409);
    assert.equal(f.calls.length, 1);
    assert.equal(f.state.restored, 0);
});
