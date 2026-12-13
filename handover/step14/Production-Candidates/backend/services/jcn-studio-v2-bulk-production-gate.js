"use strict";

const MAIN_ORIGIN =
    "https://wxnhqntrydzzwzwrqghk.supabase.co";

function unavailable() {
    const error = new Error(
        "Production bulk transactions unavailable."
    );
    error.status = 503;
    return error;
}

function verifyProductionEnvironment({
    env = process.env,
    supabase
} = {}) {
    if (
        env.NODE_ENV !== "production" ||
        env.JCN_BULK_PRODUCTION_ENABLED !== "true" ||
        env.JCN_BULK_PRODUCTION_OWNER_APPROVED !== "true" ||
        env.JCN_PAYPAL_ENVIRONMENT !== "live" ||
        env.JCN_PAYPAL_CAPSTONE_TEST_MODE !== "false" ||
        env.JCN_BULK_LOCAL_MUTATIONS_ENABLED === "true" ||
        env.JCN_BULK_LOCAL_REFUNDS_ENABLED === "true" ||
        env.JCN_STAGING_LOCAL_ONLY === "true"
    ) {
        throw unavailable();
    }

    try {
        if (
            new URL(env.SUPABASE_URL).origin !== MAIN_ORIGIN ||
            new URL(supabase.supabaseUrl).origin !== MAIN_ORIGIN ||
            typeof supabase.rpc !== "function"
        ) {
            throw unavailable();
        }
    } catch {
        throw unavailable();
    }

    return Object.freeze({
        environment: "live",
        currency: "PHP",
        databaseOrigin: MAIN_ORIGIN,
        providerOrigin: "https://api-m.paypal.com",
        approvalOrigin: "https://www.paypal.com"
    });
}

module.exports = {
    verifyProductionEnvironment
};