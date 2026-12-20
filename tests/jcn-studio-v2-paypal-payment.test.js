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

function fixture({ historical = false } = {}) {

    const calls = [];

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
                value: "1.00"
            }
        }]
    };

    if (historical) {
        delete order.paypal_pricing_policy;
        delete order.paypal_discount_minor;
        delete order.paypal_payable_minor;
        order.paypal_environment = "live";
        order.paypal_order_id = details.id;
        order.paypal_amount_minor = 38500;
        details.purchase_units[0].amount.value = "385.00";
    }

    let claimed = false;

    const options = {

        localRequest: true,

        returnBase: "http://127.0.0.1:5000",

        env: {
            NODE_ENV: "development",
            SUPABASE_URL: MAIN,
            JCN_STUDIO_V2_DB_CONFIG_ENABLED: "true",
            JCN_STUDIO_V2_PAYPAL_ENABLED: "true",
            JCN_STUDIO_V2_PAYPAL_ONE_PESO_ENABLED: "true",
            JCN_STUDIO_V2_PAYPAL_ONE_PESO_OWNER_APPROVED: "true",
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
                        order.paypal_amount_minor = 100;
                        order.paypal_started_at ||= new Date().toISOString();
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

                    assert.equal(args.p_amount_minor, historical ? 38500 : 100);
                    assert.equal(args.p_amount_minor + (order.paypal_discount_minor ?? 0), 38500);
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
                    "1.00"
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
                            value: "1.00"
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

test("create preserves the verified gross and binds the authorized promotional amount", async () => {

    const f = fixture();

    const result = await f.api.create(ORDER, CUSTOMER);

    assert.equal(result.actual_amount, "1.00");
    assert.equal(f.order.total_amount, 385);
    assert.equal(f.order.paypal_discount_minor + f.order.paypal_amount_minor, 38500);

    assert.equal(f.calls[0][1].p_action, "prepare");

    assert.ok(
        f.calls.some(
            x => x[1].p_action === "bind"
        )
    );
});

test("full-price and unauthorized promotions never start a payment", async () => {
    for (const key of ['JCN_STUDIO_V2_PAYPAL_ONE_PESO_ENABLED', 'JCN_STUDIO_V2_PAYPAL_ONE_PESO_OWNER_APPROVED', null]) {
        const f = fixture();
        if (key) f.options.env[key] = "false";
        else {
            delete f.order.paypal_pricing_policy;
            delete f.order.paypal_discount_minor;
            delete f.order.paypal_payable_minor;
        }
        await assert.rejects(f.api.create(ORDER, CUSTOMER), /Only authorized promotional orders/);
        assert.equal(f.calls.length, 0);
    }
});

test("tampered promotional discount is rejected before the first database or provider call", async () => {
    const f = fixture();
    f.order.paypal_discount_minor = 38399;
    await assert.rejects(f.api.create(ORDER, CUSTOMER), /Stored promotional price invalid/);
    assert.equal(f.calls.length, 0);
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

test("historical full-price approval cannot initiate a new capture", async () => {
    const f = fixture({ historical: true });
    await assert.rejects(f.api.capture(ORDER, f.details.id, CUSTOMER), /New capture not authorized/);
    assert.deepEqual(f.calls.map(([name]) => name), ["/v2/checkout/orders/" + f.details.id]);
});

test("historical completed full-price receipt reconciles once without a new charge", async () => {
    const f = fixture({ historical: true });
    f.details.status = "COMPLETED";
    f.details.purchase_units[0].payments = { captures: [{
        id: "HISTORICAL-CAPTURE", status: "COMPLETED",
        amount: { currency_code: "PHP", value: "385.00" }
    }] };
    const result = await f.api.capture(ORDER, f.details.id, CUSTOMER);
    assert.equal(result.payment_status, "Paid");
    assert.deepEqual(f.calls.map(([name]) => name), [
        "/v2/checkout/orders/" + f.details.id, "jcn_studio_v2_paypal_settle_capture_v1"
    ]);
    assert.equal(f.calls[1][1].p_actor_id, CUSTOMER);
    assert.equal(f.calls[1][1].p_capture_id, "HISTORICAL-CAPTURE");
    assert.equal(f.calls[1][1].p_amount_minor, 38500);
});

test("incorrect provider amount prevents capture", async () => {

    const f = fixture();

    await f.api.create(ORDER, CUSTOMER);

    f.details.purchase_units[0].amount.value = "385.00";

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

// JCN_MC12_CANCEL_TESTS

function cancellationFixture() {
    const f = fixture();

    Object.assign(f.order, {
        paypal_order_id: f.details.id,
        paypal_environment: "live",
        paypal_amount_minor: 100,
        paypal_started_at: new Date().toISOString()
    });

    return f;
}

for (const status of [
    "CREATED",
    "SAVED",
    "APPROVED",
    "PAYER_ACTION_REQUIRED"
]) {
    test(`verified unpaid cancellation accepts ${status}`, async () => {
        const f = cancellationFixture();

        f.details.status = status;

        const result = await f.api.verifyUnpaidCancellation(
            f.order, CUSTOMER
        );

        assert.equal(result, f.details.id);
        assert.equal(f.calls.length, 1);

        assert.equal(
            f.calls[0][0],
            `/v2/checkout/orders/${f.details.id}`
        );

        assert.equal(
            f.calls[0][1].method || "GET",
            "GET"
        );
    });
}

for (const [field, value] of [
    ["payment_status", "Paid"],
    ["payment_status", "Partially Paid"],
    ["status", "Processing"],
    ["paypal_capture_id", "CAPTURE"],
    ["paypal_capture_started_at", "fixture"],
    ["paypal_verified_at", "fixture"],
    ["paypal_refund_id", "REFUND"],
    ["refunded_at", "fixture"],
    ["paypal_environment", "sandbox"],
    ["paypal_amount_minor", 200],
    ["paypal_started_at", null]
]) {
    test(`cancellation rejects unsafe ${field}: ${value}`, async () => {
        const f = cancellationFixture();

        f.order[field] = value;

        await assert.rejects(
            () => f.api.verifyUnpaidCancellation(
                f.order, CUSTOMER
            )
        );

        assert.equal(f.calls.length, 0);
    });
}

for (const field of [
    "captures",
    "authorizations",
    "refunds"
]) {
    test(`cancellation rejects provider ${field}`, async () => {
        const f = cancellationFixture();

        f.details.purchase_units[0].payments = {
            [field]: [{ id: "FIXTURE" }]
        };

        await assert.rejects(
            () => f.api.verifyUnpaidCancellation(
                f.order, CUSTOMER
            )
        );

        assert.equal(f.calls.length, 1);
    });
}

test("cancellation rejects completed PayPal payment", async () => {
    const f = cancellationFixture();
    f.details.status = "COMPLETED";

    await assert.rejects(
        () => f.api.verifyUnpaidCancellation(
            f.order, CUSTOMER
        )
    );
});

test("cancellation rejects wrong merchant", async () => {
    const f = cancellationFixture();

    f.details.purchase_units[0].payee.merchant_id =
        "WRONG-MERCHANT";

    await assert.rejects(
        () => f.api.verifyUnpaidCancellation(
            f.order, CUSTOMER
        )
    );
});

test("cancellation rejects wrong amount", async () => {
    const f = cancellationFixture();

    f.details.purchase_units[0].amount.value = "2.00";

    await assert.rejects(
        () => f.api.verifyUnpaidCancellation(
            f.order, CUSTOMER
        )
    );
});

test("cancellation rejects wrong provider reference", async () => {
    const f = cancellationFixture();

    f.details.purchase_units[0].reference_id = REVIEW;

    await assert.rejects(
        () => f.api.verifyUnpaidCancellation(
            f.order, CUSTOMER
        )
    );
});

test("cancellation fails closed when PayPal is unavailable", async () => {
    const f = cancellationFixture();

    const api = createStudioPayPalPayment({
        ...f.options,
        provider: async () => {
            throw new Error("Provider unavailable");
        }
    });

    await assert.rejects(
        () => api.verifyUnpaidCancellation(
            f.order, CUSTOMER
        )
    );
});
