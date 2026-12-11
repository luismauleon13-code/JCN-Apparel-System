
"use strict";

function buildVerificationEmail({
    customer,
    order,
    sender
}) {

    const emailPattern =
        /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

    if (
        !emailPattern.test(customer?.email || "") ||
        !emailPattern.test(sender || "")
    ) {

        throw new Error(
            "Invalid email recipient or sender."
        );
    }

    if (
        !order ||
        order.is_capstone_test !== true ||
        order.status !== "Processing" ||
        !order.cashier_verified_at ||
        order.test_amount_paid !== 1 ||
        !Number.isFinite(Number(order.total_amount)) ||
        Number(order.total_amount) <= 0 ||
        !/^JCN-TEST-[A-F0-9]{8}$/
            .test(order.order_number || "")
    ) {

        throw new Error(
            "Invalid verified capstone order."
        );
    }

    return {

        from: sender,

        to: customer.email,

        subject:
            "[JCN Test] Order Verified - " +
            order.order_number,

        text: [

            "JCN Apparel Printing Services",

            "",

            "Your capstone test order has been verified by our cashier.",

            "",

            "Order Number: " +
                order.order_number,

            "Order Total: PHP " +
                Number(order.total_amount).toFixed(2),

            "Actual PayPal Test Payment: PHP 1.00",

            "Order Status: Processing",

            "Verified by: " +
                String(
                    order.cashier_verified_name ||
                    "Cashier"
                ).replace(/[\r\n]/g, " "),

            "",

            "This is a capstone test transaction.",

            "No actual merchandise fulfillment is scheduled.",

            "",

            "Thank you for choosing JCN Apparel."

        ].join("\n")
    };
}

module.exports = {
    buildVerificationEmail
};
