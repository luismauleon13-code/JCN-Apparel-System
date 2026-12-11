
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const nodemailer = require("nodemailer");

const {
    buildVerificationEmail
} = require(
    "../backend/services/jcn-capstone-verification-email"
);

function fixture() {

    return {

        sender:
            "sender@example.invalid",

        customer: {

            email:
                "customer@example.invalid"
        },

        order: {

            order_number:
                "JCN-TEST-ABC12345",

            is_capstone_test: true,

            status: "Processing",

            cashier_verified_at:
                "2026-12-11T05:00:00Z",

            cashier_verified_name:
                "Test Cashier",

            total_amount: 534,

            test_amount_paid: 1
        }
    };
}


test("cashier verification email preserves both payment amounts", async () => {

    const message =
        buildVerificationEmail(fixture());

    const transport =
        nodemailer.createTransport({
            jsonTransport: true
        });

    const result =
        await transport.sendMail(message);

    const parsed =
        JSON.parse(result.message);

    assert.deepEqual(
        result.envelope.to,
        ["customer@example.invalid"]
    );

    assert.match(
        parsed.text,
        /Order Total: PHP 534.00/
    );

    assert.match(
        parsed.text,
        /Actual PayPal Test Payment: PHP 1.00/
    );

    assert.match(
        parsed.text,
        /Order Status: Processing/
    );

    assert.match(
        parsed.text,
        /Verified by: Test Cashier/
    );

    assert.match(
        parsed.subject,
        /\[JCN Test\] Order Verified/
    );

    transport.close();
});


test("cashier email rejects unverified orders", () => {

    const data = fixture();

    data.order.status = "Pending";

    data.order.cashier_verified_at = null;

    assert.throws(
        () => buildVerificationEmail(data),
        /Invalid verified capstone order/
    );
});


test("cashier email rejects multiple recipients", () => {

    const data = fixture();

    data.customer.email =
        "first@example.invalid,second@example.invalid";

    assert.throws(
        () => buildVerificationEmail(data),
        /Invalid email/
    );
});


test("capstone email cannot misrepresent a normal order", () => {

    const data = fixture();

    data.order.is_capstone_test = false;

    assert.throws(
        () => buildVerificationEmail(data),
        /Invalid verified capstone order/
    );
});
