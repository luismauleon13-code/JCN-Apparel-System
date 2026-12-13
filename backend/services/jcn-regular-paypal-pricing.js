const {
    cents,
    isCustomized,
    assertRegularPayPalOrder
} = require("./unified-order-policy");

const PRICING_POLICY = "regular-paypal-one-peso-v1";

const PAYABLE_MINOR = 100;

function requireValid(condition, message) {
    if (!condition) throw new Error(message);
}

// Calculate the authorized price from server-verified
// products and shipping, never from a client discount.

function calculateRegularPayPalPricing(verified) {

    if (
        !verified ||
        !Array.isArray(verified.items) ||
        !verified.items.length ||
        verified.items.some(isCustomized)
    ) {
        throw new Error(
            "Only regular products are eligible."
        );
    }

    const subtotal = cents(
        verified.subtotal,
        "Verified subtotal",
        false
    );

    const shipping = cents(
        verified.delivery_fee,
        "Verified delivery fee"
    );

    const gross = cents(
        verified.total_amount,
        "Verified original total",
        false
    );

    let itemTotal = 0;

    for (const item of verified.items) {

        const quantity = item.quantity;

        requireValid(
            Number.isSafeInteger(quantity) &&
            quantity > 0,
            "Invalid item quantity."
        );

        itemTotal += cents(
            item.price,
            "Verified product price",
            false
        ) * quantity;

        requireValid(
            Number.isSafeInteger(itemTotal),
            "Invalid merchandise total."
        );
    }

    requireValid(
        itemTotal === subtotal,
        "Merchandise subtotal mismatch."
    );

    requireValid(
        Number.isSafeInteger(subtotal + shipping) &&
        subtotal + shipping === gross,
        "Verified order total mismatch."
    );

    requireValid(
        gross >= PAYABLE_MINOR,
        "Order is not eligible for the pricing rule."
    );

    return Object.freeze({
        paypal_pricing_policy: PRICING_POLICY,

        original_total_minor: gross,

        paypal_discount_minor:
            gross - PAYABLE_MINOR,

        paypal_payable_minor: PAYABLE_MINOR,

        currency: "PHP",

        actual_amount: "1.00"
    });
}

// Verify the immutable pricing snapshot stored
// on a newly created regular PayPal order.

function verifyRegularPayPalPricing(order) {

    requireValid(
        order &&
        order.payment_method === "PayPal",
        "Invalid PayPal order."
    );

    assertRegularPayPalOrder(order);

    requireValid(
        order.paypal_pricing_policy === PRICING_POLICY,
        "Historical or unsupported payment order."
    );

    let items = order.inventory_items;

    if (typeof items === "string") {
        items = JSON.parse(items);
    }

    const pricing = calculateRegularPayPalPricing({
        items,
        subtotal: order.subtotal,
        delivery_fee: order.delivery_fee,
        total_amount: order.total_amount
    });

    requireValid(
        Number(order.paypal_discount_minor) ===
            pricing.paypal_discount_minor &&

        Number(order.paypal_payable_minor) ===
            pricing.paypal_payable_minor,

        "Stored PayPal pricing mismatch."
    );

    return pricing;
}

module.exports = {
    PRICING_POLICY,
    PAYABLE_MINOR,
    calculateRegularPayPalPricing,
    verifyRegularPayPalPricing
};
