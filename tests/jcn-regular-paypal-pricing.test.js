const test = require("node:test");
const assert = require("node:assert/strict");

const {
    PRICING_POLICY,
    calculateRegularPayPalPricing,
    verifyRegularPayPalPricing
} = require("../backend/services/jcn-regular-paypal-pricing");

function verified() {
    return {
        subtotal: 299,
        delivery_fee: 85,
        total_amount: 384,

        items: [{
            product_id: "fixture-product",
            price: 299,
            quantity: 1,
            size: "XS",
            color: "Black"
        }]
    };
}

function order() {

    const data = verified();

    return {
        payment_method: "PayPal",
        subtotal: data.subtotal,
        delivery_fee: data.delivery_fee,
        total_amount: data.total_amount,
        inventory_items: data.items,

        paypal_pricing_policy: PRICING_POLICY,
        paypal_discount_minor: 38300,
        paypal_payable_minor: 100
    };
}

test("PHP 384 remains the original order value", () => {
    const data = verified();
    const result = calculateRegularPayPalPricing(data);

    assert.equal(data.total_amount, 384);
    assert.equal(result.original_total_minor, 38400);
    assert.equal(result.paypal_discount_minor, 38300);
    assert.equal(result.paypal_payable_minor, 100);
    assert.equal(result.actual_amount, "1.00");
});

test("Multiple regular items retain PHP 1 payable", () => {
    const result = calculateRegularPayPalPricing({
        subtotal: 598,
        delivery_fee: 85,
        total_amount: 683,

        items: [{
            price: 299,
            quantity: 2
        }]
    });

    assert.equal(result.original_total_minor, 68300);
    assert.equal(result.paypal_discount_minor, 68200);
    assert.equal(result.paypal_payable_minor, 100);
});

test("Reject manipulated order total", () => {
    const data = verified();
    data.total_amount = 1;

    assert.throws(
        () => calculateRegularPayPalPricing(data),
        /total mismatch/
    );
});

test("Reject manipulated merchandise price", () => {
    const data = verified();
    data.items[0].price = 1;

    assert.throws(
        () => calculateRegularPayPalPricing(data),
        /subtotal mismatch/
    );
});

test("Customized items cannot enter regular pricing", () => {
    const data = verified();
    data.items[0].source = "studio-v2";

    assert.throws(
        () => calculateRegularPayPalPricing(data),
        /regular products/
    );
});

test("Mixed checkout is rejected", () => {
    const data = verified();

    data.items.push({
        price: 299,
        quantity: 1,
        is_customized: true
    });

    assert.throws(
        () => calculateRegularPayPalPricing(data),
        /regular products/
    );
});

test("Reject invalid quantities", () => {
    const data = verified();
    data.items[0].quantity = -1;

    assert.throws(
        () => calculateRegularPayPalPricing(data),
        /quantity/
    );
});

test("Reject negative shipping fee", () => {
    const data = verified();
    data.delivery_fee = -85;

    assert.throws(
        () => calculateRegularPayPalPricing(data)
    );
});

test("Stored regular pricing is verified", () => {
    const result = verifyRegularPayPalPricing(order());

    assert.equal(result.actual_amount, "1.00");
});

test("Historical orders never inherit the new rule", () => {
    const data = order();

    delete data.paypal_pricing_policy;

    assert.throws(
        () => verifyRegularPayPalPricing(data),
        /Historical/
    );
});

test("Reject manipulated payable amount", () => {
    const data = order();
    data.paypal_payable_minor = 200;

    assert.throws(
        () => verifyRegularPayPalPricing(data),
        /pricing mismatch/
    );
});

test("Reject manipulated discount", () => {
    const data = order();
    data.paypal_discount_minor = 0;

    assert.throws(
        () => verifyRegularPayPalPricing(data),
        /pricing mismatch/
    );
});

test("Refunded orders require reconciliation", () => {
    const data = order();
    data.paypal_refund_id = "FIXTURE-REFUND";

    assert.throws(
        () => verifyRegularPayPalPricing(data),
        /reconciliation/
    );
});

test("COD cannot use regular PayPal pricing verification", () => {
    const data = order();
    data.payment_method = "COD";

    assert.throws(
        () => verifyRegularPayPalPricing(data),
        /Invalid PayPal order/
    );
});
