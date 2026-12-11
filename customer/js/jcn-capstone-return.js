
"use strict";

const button = document.getElementById("verify");

const output = document.getElementById("result");

button.addEventListener("click", async () => {

    button.disabled = true;

    output.textContent = "Verifying test payment...";

    try {

        const params = new URLSearchParams(
            location.search
        );

        const token = localStorage.getItem(
            "customerToken"
        );

        if (!token) {
            throw new Error(
                "Please sign in to your customer account first."
            );
        }

        const response = await fetch(
            "/api/paypal/capstone/capture",
            {

                method: "POST",

                headers: {
                    "Content-Type": "application/json",
                    Authorization: "Bearer " + token
                },

                body: JSON.stringify({

                    request_id:
                        params.get("request_id"),

                    paypal_order_id:
                        params.get("token")
                })
            }
        );

        const result = await response.json();

        if (!response.ok || !result.success) {

            throw new Error(
                result.message || "Payment requires review."
            );
        }

        output.textContent = [
            "TEST PAYMENT VERIFIED",
            "",
            "Original order total: PHP " +
                Number(result.order_total).toFixed(2),
            "Actual PayPal charge: PHP 1.00",
            "Status: " + result.payment_status,
            "",
            "No real merchandise fulfillment was created."
        ].join("\n");

    } catch (error) {

        output.textContent =
            error.message +
            "\nCheck the payment before trying again.";
    }
});
