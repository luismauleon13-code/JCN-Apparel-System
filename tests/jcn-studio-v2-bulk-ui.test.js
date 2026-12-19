
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const model = require(
    "../customer/js/jcn-studio-v2-bulk-payment-view"
);

function extract(file, start, end) {

    const source = fs.readFileSync(file, "utf8");

    const a = source.indexOf(start);
    const b = source.indexOf(end, a);

    assert.ok(a >= 0 && b > a);

    return source.slice(a, b);
}

const checkout = vm.createContext({

    cart: [{
        source: "studio-v2",
        quantity: 20
    }],

    isCustomizedCheckoutItem:
        item => item.source === "studio-v2"
});

vm.runInContext(
    extract(
        "customer/js/customer-checkout.js",
        "function isBulkCheckoutCandidate()",
        "async function refreshCheckoutShipping()"
    ),
    checkout
);

const orders = vm.createContext({

    window: {
        JCNStudioBulkPaymentView: model
    },

    detailRow: (label, value) =>
        label + ": " + value,

    formatCurrency: n =>
        "PHP " + Number(n).toFixed(2),

    escapeHtml: value => String(value)
});

vm.runInContext(
    extract(
        "customer/js/customer-orders.js",
        "function isBulkStudioPaymentOrder(order)",
        "function isWaitingPayment(order)"
    ),
    orders
);

function fixture() {

    return {

        id: "fixture-order",

        payment_method: "PayPal",
        payment_status: "Partially Paid",
        total_amount: 7200,

        inventory_items: [{
            source: "studio-v2",
            quantity: 20
        }],

        bulk_payment: {

            order_id: "fixture-order",
            environment: "sandbox",
            total_minor: 720000,
            initial_due_minor: 370000,
            amount_paid_minor: 370000,
            outstanding_minor: 350000,
            payment_status: "Partially Paid"
        }
    };
}

test("bulk checkout recognized at 10 pieces", () => {

    checkout.cart[0].quantity = 10;

    assert.equal(
        checkout.isBulkCheckoutCandidate(),
        true
    );
});

test("non-bulk checkout remains unaffected", () => {

    checkout.cart[0].quantity = 9;

    assert.equal(
        checkout.isBulkCheckoutCandidate(),
        false
    );
});

test("regular bulk quantity does not trigger customization rules", () => {

    checkout.cart = [{
        source: "regular",
        quantity: 20
    }];

    assert.equal(
        checkout.isBulkCheckoutCandidate(),
        false
    );
});

test("checkout displays verified downpayment and remaining balance", () => {

    const result = checkout.bulkCheckoutNotice({

        quantity: 20,
        downpayment_minor: 350000,
        shipping_minor: 20000,
        initial_due_minor: 370000,
        balance_due_minor: 350000
    });

    assert.match(result, /Initial payment: ₱3,700\.00/);
    assert.match(result, /Remaining balance: ₱3,500\.00/);
    assert.match(result, /unavailable/);
});

test("missing verified preview never fabricates a payment amount", () => {

    const result = checkout.bulkCheckoutNotice(null);

    assert.match(result, /unavailable/);
    assert.doesNotMatch(result, /[0-9]+\.[0-9]+/);
});

test("My Orders shows verified partial payment and disabled balance button", () => {

    const result =
        orders.bulkOrderPaymentSummary(fixture());

    assert.match(result, /Partially Paid/);
    assert.match(result, /3500\.00/);
    assert.match(result, /Pay Remaining Balance/);
    assert.match(result, /disabled/);
});

test("missing ledger response displays unavailable status", () => {

    const order = fixture();

    delete order.bulk_payment;

    const result =
        orders.bulkOrderPaymentSummary(order);

    assert.match(result, /not yet available/);
    assert.doesNotMatch(result, /3,?500\.00/);
});

test("wrong order ledger cannot display a balance", () => {

    const order = fixture();

    order.bulk_payment.order_id =
        "other-order";

    assert.match(
        orders.bulkOrderPaymentSummary(order),
        /not yet available/
    );
});

test("mismatched payment status cannot display a verified balance", () => {

    const order = fixture();

    order.payment_status = "Paid";

    assert.match(
        orders.bulkOrderPaymentSummary(order),
        /not yet available/
    );
});

test("regular orders retain existing interface", () => {

    const order = fixture();

    order.inventory_items[0].source =
        "regular";

    assert.equal(
        orders.bulkOrderPaymentSummary(order),
        ""
    );
});

test("fully settled ledger does not show remaining balance button", () => {

    const order = fixture();

    order.payment_status = "Paid";

    Object.assign(order.bulk_payment, {

        amount_paid_minor: 720000,
        outstanding_minor: 0,
        payment_status: "Paid"
    });

    assert.doesNotMatch(
        orders.bulkOrderPaymentSummary(order),
        /Pay Remaining Balance/
    );
});

test("root and public JavaScript remain synchronized", () => {

    for (const page of ["checkout", "orders"]) {

        const name =
            "customer/js/customer-" +
            page + ".js";

        assert.equal(
            fs.readFileSync(name, "utf8"),
            fs.readFileSync("public/" + name, "utf8")
        );
    }
});
