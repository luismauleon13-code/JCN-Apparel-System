"use strict";

const {
    verifyDatabaseContract
} = require("./jcn-studio-v2-bulk-production-contract");

const BASE = "https://api-m.paypal.com";

const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REF = /^[A-Za-z0-9_-]{1,64}$/;

function fail() {
    const error = new Error(
        "PayPal operation unconfirmed. Reconciliation may be required."
    );
    error.status = 503;
    throw error;
}

async function createProductionProvider({
    env = process.env,
    supabase
}) {
    await verifyDatabaseContract({ env, supabase });

    const clientId = env.JCN_BULK_LIVE_CLIENT_ID;
    const secret = env.JCN_BULK_LIVE_CLIENT_SECRET;
    const merchantId = env.JCN_BULK_LIVE_MERCHANT_ID;

    if (!clientId || !secret || !REF.test(merchantId || "")) {
        fail();
    }

    let origin;

    try {
        origin = new URL(env.JCN_BULK_PRODUCTION_ORIGIN);

        if (
            origin.protocol !== "https:" ||
            origin.username ||
            origin.password ||
            origin.port ||
            origin.pathname !== "/" ||
            origin.search ||
            origin.hash ||
            /^(localhost|127\.|10\.|192\.168\.)/.test(
                origin.hostname
            )
        ) {
            fail();
        }
    } catch {
        fail();
    }

    let accessToken = null;
    let expiresAt = 0;

    async function request(path, options) {
        try {
            const response = await fetch(BASE + path, {
                ...options,
                redirect: "error",
                cache: "no-store",
                signal: AbortSignal.timeout(15000)
            });

            if (!response.ok) {
                fail();
            }

            return await response.json();
        } catch {
            fail();
        }
    }

    async function authenticate() {
        if (accessToken && Date.now() < expiresAt) {
            return accessToken;
        }

        const data = await request("/v1/oauth2/token", {
            method: "POST",
            headers: {
                Authorization: "Basic " + Buffer.from(
                    clientId + ":" + secret
                ).toString("base64"),
                "Content-Type":
                    "application/x-www-form-urlencoded"
            },
            body: "grant_type=client_credentials"
        });

        if (
            typeof data.access_token !== "string" ||
            !data.access_token ||
            !Number.isFinite(data.expires_in) ||
            data.expires_in <= 60
        ) {
            fail();
        }

        accessToken = data.access_token;

        expiresAt =
            Date.now() + (data.expires_in - 60) * 1000;

        return accessToken;
    }

    async function provider(path, {
        method,
        requestId,
        body
    } = {}) {
        const create =
            method === "POST" &&
            path === "/v2/checkout/orders";

        const readOrder =
            method === "GET" &&
            /^\/v2\/checkout\/orders\/[A-Za-z0-9_-]{1,64}$/
                .test(path);

        const capture =
            method === "POST" &&
            /^\/v2\/checkout\/orders\/[A-Za-z0-9_-]{1,64}\/capture$/
                .test(path);

        const refund =
            method === "POST" &&
            /^\/v2\/payments\/captures\/[A-Za-z0-9_-]{1,64}\/refund$/
                .test(path);

        const readRefund =
            method === "GET" &&
            /^\/v2\/payments\/refunds\/[A-Za-z0-9_-]{1,64}$/
                .test(path);

        if (
            !create &&
            !readOrder &&
            !capture &&
            !refund &&
            !readRefund
        ) {
            fail();
        }

        if (
            method === "POST" &&
            !UUID.test(requestId || "")
        ) {
            fail();
        }

        if (
            refund &&
            env.JCN_BULK_PRODUCTION_REFUNDS_ENABLED !== "true"
        ) {
            fail();
        }

        if (create) {
            const unit = body?.purchase_units?.[0];

            if (
                body?.intent !== "CAPTURE" ||
                body.purchase_units?.length !== 1 ||
                unit?.amount?.currency_code !== "PHP" ||
                !/^[0-9]+\.[0-9]{2}$/.test(
                    unit?.amount?.value || ""
                ) ||
                Number(unit.amount.value) <= 0 ||
                !/^[0-9a-f-]{36}:(deposit|balance)$/
                    .test(unit.reference_id || "")
            ) {
                fail();
            }

            body = {
                intent: "CAPTURE",
                purchase_units: [{
                    reference_id: unit.reference_id,
                    amount: unit.amount,
                    payee: {
                        merchant_id: merchantId
                    }
                }],
                payment_source: {
                    paypal: {
                        experience_context: {
                            return_url:
                                origin.origin +
                                "/customer/html/customer-orders.html" +
                                "?jcn_bulk_production_return=approved",
                            cancel_url:
                                origin.origin +
                                "/customer/html/customer-orders.html" +
                                "?jcn_bulk_production_return=cancel",
                            shipping_preference: "NO_SHIPPING",
                            user_action: "PAY_NOW"
                        }
                    }
                }
            };
        }

        if (refund) {
            if (
                body?.invoice_id !== requestId ||
                body?.amount?.currency_code !== "PHP" ||
                !/^[0-9]+\.[0-9]{2}$/.test(
                    body?.amount?.value || ""
                ) ||
                Number(body.amount.value) <= 0
            ) {
                fail();
            }

            body = {
                invoice_id: requestId,
                amount: body.amount
            };
        }

        if (capture) {
            body = {};
        }

        const headers = {
            Authorization: "Bearer " + await authenticate(),
            "Content-Type": "application/json"
        };

        if (method === "POST") {
            headers["PayPal-Request-Id"] = requestId;
            headers.Prefer = "return=representation";
        }

        return request(path, {
            method,
            headers,
            ...(method === "POST"
                ? { body: JSON.stringify(body || {}) }
                : {})
        });
    }

    return Object.freeze({
        provider,
        merchantId,
        environment: "live",
        currency: "PHP"
    });
}

module.exports = {
    createProductionProvider
};