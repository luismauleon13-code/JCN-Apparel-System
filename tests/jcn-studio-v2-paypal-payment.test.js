"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    createStudioPayPalPayment
} = require("../backend/services/jcn-studio-v2-paypal-payment");

const MAIN =
    "https://wxnhqntrydzzwzwrqghk.supabase.co";

const CUSTOMER =
    "11111111-1111-4111-8111-111111111111";

const ORDER =
    "22222222-2222-4222-8222-222222222222";

const REVIEW =
    "33333333-3333-4333-8333-333333333333";

function fixture() {

    const calls = [];

    const order = {
        id: ORDER,
        user_id: CUSTOMER,
        payment_method: "PayPal",
        payment_status: "Unpaid",
        status: "Pending Payment",
        stock_reserved_at: "fixture",
        subtotal: 300,
        delivery_fee: 85,
        total_amount: 385,
        inventory_items: [{
            source: "studio-v2",
            is_customized: true,
            approved_design_id: REVIEW,
            custom_design_request_id: REVIEW,
            approved_design_version: 1,
            quantity: 1,
            price: 300
        }]
    };

    const details = {
        id: "FIXTURE-PAYPAL",
        intent: "CAPTURE",
        status: "APPROVED",

        links: [{
            rel: "approve",
            href: "https://www.paypal.com/checkoutnow"
        }],

        purchase_units: [{
            reference_id: ORDER,

            payee: {
                merchant_id: "FIXTURE-MERCHANT"
            },

            amount: {
                currency_code: "PHP",
                value: "385.00"
            }
        }]
    };

    let claimed = false;

    const options = {

        localRequest: true,

        returnBase: "http://127.0.0.1:5000",

        env: {
            NODE_ENV: "development",
            SUPABASE_URL: MAIN,
            JCN_STUDIO_V2_DB_CONFIG_ENABLED: "true",
            JCN_STUDIO_V2_PAYPAL_ENABLED: "true",
            JCN_PAYPAL_CHECKOUT_MODE: "verified",
            JCN_PAYPAL_ENVIRONMENT: "live",
            JCN_PAYPAL_CAPSTONE_TEST_MODE: "false",
            JCN_STUDIO_V2_PAYPAL_TEST_CUSTOMER_ID: CUSTOMER,
            JCN_STUDIO_V2_PAYPAL_MERCHANT_ID: "FIXTURE-MERCHANT"
        },

        getOrder: async () => structuredClone(order),

        supabase: {
            supabaseUrl: MAIN,

            async rpc(name, args) {

                calls.push([name, args]);

                if (name === "jcn_studio_v2_paypal_attempt_v1") {

                    if (args.p_action === "prepare") {
                        order.paypal_environment = "live";
                        order.paypal_amount_minor = 38500;
                    }

                    if (args.p_action === "bind") {
                        order.paypal_order_id =
                            args.p_paypal_id;
                    }

                    if (args.p_action === "claim") {

                        const first = !claimed;
                        claimed = true;

                        return {
                            data: {
                                ...order,
                                capture_claimed: first
                            }
                        };
                    }

                    return {
                        data: structuredClone(order)
                    };
                }

                if (name === "jcn_studio_v2_paypal_settle_capture_v1") {

                    assert.equal(args.p_amount_minor, 38500);
                    assert.equal(args.p_currency, "PHP");

                    order.payment_status = "Paid";
                    order.status = "Processing";
                    order.paypal_capture_id =
                        args.p_capture_id;

                    return {
                        data: structuredClone(order)
                    };
                }

                throw Error("Unexpected database call.");
            }
        },

        async provider(route, input = {}) {

            calls.push([route, input]);

            if (route === "/v2/checkout/orders") {

                assert.equal(
                    input.body.purchase_units[0].amount.value,
                    "385.00"
                );

                return { id: details.id };
            }

            if (route.endsWith("/capture")) {

                details.status = "COMPLETED";

                details.purchase_units[0].payments = {
                    captures: [{
                        id: "FIXTURE-CAPTURE",
                        status: "COMPLETED",
                        amount: {
                            currency_code: "PHP",
                            value: "385.00"
                        }
                    }]
                };
            }

            return structuredClone(details);
        }
    };

    return {
        order,
        details,
        options,
        calls,
        api: createStudioPayPalPayment(options)
    };
}

test("hosted and capstone environments remain blocked", () => {

    const f = fixture();

    for (const changes of [
        { VERCEL: "1" },
        { NODE_ENV: "production" },
        { JCN_PAYPAL_CAPSTONE_TEST_MODE: "true" },
        { JCN_STUDIO_V2_PAYPAL_ENABLED: "false" }
    ]) {

        assert.throws(
            () => createStudioPayPalPayment({
                ...f.options,
                env: { ...f.options.env, ...changes }
            }),
            /not enabled/
        );
    }

    assert.equal(f.calls.length, 0);
});

test("create prepares and binds full verified amount", async () => {

    const f = fixture();

    const result = await f.api.create(ORDER, CUSTOMER);

    assert.equal(result.actual_amount, "385.00");

    assert.equal(f.calls[0][1].p_action, "prepare");

    assert.ok(
        f.calls.some(
            x => x[1].p_action === "bind"
        )
    );
});

test("repeated create does not create another provider order", async () => {

    const f = fixture();

    await f.api.create(ORDER, CUSTOMER);
    await f.api.create(ORDER, CUSTOMER);

    assert.equal(
        f.calls.filter(
            x => x[0] === "/v2/checkout/orders"
        ).length,
        1
    );
});

test("capture settles payment and retry does not capture twice", async () => {

    const f = fixture();

    await f.api.create(ORDER, CUSTOMER);

    const first = await f.api.capture(
        ORDER, f.details.id, CUSTOMER
    );

    const second = await f.api.capture(
        ORDER, f.details.id, CUSTOMER
    );

    assert.equal(first.payment_status, "Paid");
    assert.equal(second.payment_status, "Paid");

    assert.equal(
        f.calls.filter(
            x => x[0].endsWith("/capture")
        ).length,
        1
    );
});

test("incorrect provider amount prevents capture", async () => {

    const f = fixture();

    await f.api.create(ORDER, CUSTOMER);

    f.details.purchase_units[0].amount.value = "1.00";

    await assert.rejects(
        f.api.capture(ORDER, f.details.id, CUSTOMER),
        /mismatch/
    );

    assert.equal(
        f.calls.filter(
            x => x[0].endsWith("/capture")
        ).length,
        0
    );
});

test("incorrect merchant prevents capture", async () => {

    const f = fixture();

    await f.api.create(ORDER, CUSTOMER);

    f.details.purchase_units[0].payee.merchant_id =
        "WRONG-MERCHANT";

    await assert.rejects(
        f.api.capture(ORDER, f.details.id, CUSTOMER),
        /mismatch/
    );

    assert.equal(
        f.calls.filter(
            x => x[0].endsWith("/capture")
        ).length,
        0
    );
});

test("unauthorized customer rejected before payment calls", async () => {

    const f = fixture();

    await assert.rejects(
        f.api.create(ORDER, REVIEW),
        /Unauthorized/
    );

    assert.equal(f.calls.length, 0);
});

test("bulk order rejected before payment calls", async () => {

    const f = fixture();

    f.order.inventory_items[0].quantity = 10;

    await assert.rejects(
        f.api.create(ORDER, CUSTOMER),
        /downpayment/
    );

    assert.equal(f.calls.length, 0);
});

test("regular products cannot use customized payment service", async () => {

    const f = fixture();

    f.order.inventory_items[0].source = "regular";

    await assert.rejects(
        f.api.create(ORDER, CUSTOMER),
        /Invalid approved/
    );

    assert.equal(f.calls.length, 0);
});

test("expired reservation prevents provider creation", async () => {

    const f = fixture();

    f.options.supabase.rpc = async () => ({
        error: { code: "P0408" }
    });

    await assert.rejects(
        f.api.create(ORDER, CUSTOMER),
        /reconciliation/
    );

    assert.equal(f.calls.length, 0);
});

test("uncertain capture claim never sends another capture", async () => {

    const f = fixture();

    await f.api.create(ORDER, CUSTOMER);

    const original = f.options.supabase.rpc;

    f.options.supabase.rpc = async (name, args) => {

        if (args.p_action === "claim") {
            return {
                data: { capture_claimed: false }
            };
        }

        return original(name, args);
    };

    await assert.rejects(
        f.api.capture(ORDER, f.details.id, CUSTOMER),
        /not verified/
    );

    assert.equal(
        f.calls.filter(
            x => x[0].endsWith("/capture")
        ).length,
        0
    );
});
