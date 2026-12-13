
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    staffPaymentEligible,
    releaseBalanceSatisfied
} = require("../backend/services/unified-order-policy");

function fixture() {

    return {

        payment_method: "PayPal",
        payment_status: "Paid",
        status: "Processing",

        subtotal: 300,
        delivery_fee: 85,
        total_amount: 385,

        paypal_environment: "live",
        paypal_amount_minor: 38500,
        paypal_order_id: "FIXTURE-PAYPAL",
        paypal_capture_id: "FIXTURE-CAPTURE",
        paypal_verified_at: "2026-12-12T10:00:00Z",

        stock_reserved_at: "2026-12-12T09:55:00Z",

        inventory_items: [{
            source: "studio-v2",
            is_customized: true,
            approved_design_id: "fixture-design",
            quantity: 1
        }]
    };
}

function blocked(order) {

    assert.equal(
        staffPaymentEligible(order),
        false
    );

    assert.equal(
        releaseBalanceSatisfied(order),
        false
    );
}

test("verified customized full payment allows staff workflow", () => {

    const order = fixture();

    assert.equal(staffPaymentEligible(order), true);
    assert.equal(releaseBalanceSatisfied(order), true);
});

test("regular COD verification remains unchanged", () => {

    assert.equal(
        staffPaymentEligible({
            payment_method: "COD",
            payment_status: "Pending"
        }),
        true
    );
});

test("regular paid PayPal remains compatible", () => {

    const order = {
        payment_method: "PayPal",
        payment_status: "Paid",
        total_amount: 385,
        inventory_items: [{
            source: "regular"
        }]
    };

    assert.equal(staffPaymentEligible(order), true);
    assert.equal(releaseBalanceSatisfied(order), true);
});

test("customized COD retains existing eligibility", () => {

    const order = fixture();

    order.payment_method = "COD";
    order.payment_status = "Pending";

    assert.equal(staffPaymentEligible(order), true);
    assert.equal(releaseBalanceSatisfied(order), false);
});

test("unpaid customized PayPal cannot enter staff workflow", () => {

    const order = fixture();

    order.payment_status = "Unpaid";

    blocked(order);
});

test("missing capture evidence blocks staff workflow", () => {

    for (const field of [
        "paypal_order_id",
        "paypal_capture_id",
        "paypal_verified_at"
    ]) {

        const order = fixture();

        delete order[field];

        blocked(order);
    }
});

test("incorrect captured amount blocks staff workflow", () => {

    const order = fixture();

    order.paypal_amount_minor = 100;

    blocked(order);
});

test("inconsistent stored totals block staff workflow", () => {

    const order = fixture();

    order.total_amount = 1;

    blocked(order);
});

test("missing stock reservation blocks staff workflow", () => {

    const order = fixture();

    delete order.stock_reserved_at;

    blocked(order);
});

test("bulk order cannot enter initial full payment workflow", () => {

    const order = fixture();

    order.inventory_items[0].quantity = 10;

    blocked(order);
});

test("deposit payment cannot be treated as full payment", () => {

    const order = fixture();

    order.payment_plan = "deposit";
    order.required_downpayment = 150;

    blocked(order);
});

test("outstanding balance blocks verification and release", () => {

    const order = fixture();

    order.amount_paid = 185;
    order.outstanding_balance = 200;

    blocked(order);
});

test("refunded customized order cannot be released", () => {

    const order = fixture();

    order.paypal_refund_id = "FIXTURE-REFUND";

    blocked(order);
});

test("sandbox payment cannot pass live customized verification", () => {

    const order = fixture();

    order.paypal_environment = "sandbox";

    blocked(order);
});
