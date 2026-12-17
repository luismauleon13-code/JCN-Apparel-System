/* JCN PayPal isolation: only the new verified regular workflow may be enabled. */
const LIVE_ORIGIN = "https://jcn-apparel-system.vercel.app";
const LOCAL_ORIGIN = "http://localhost:5500";

function regularPayPalOrigin(env = process.env) {
    const origin = env.JCN_REGULAR_PAYPAL_RETURN_ORIGIN;
    if (env.JCN_STAGING_LOCAL_ONLY === "true" ||
        env.JCN_STUDIO_V2_REVIEW_ENV === "main-local") {
        throw new Error("Regular PayPal is unavailable in this mode.");
    }
    if (env.VERCEL || env.VERCEL_ENV || env.NODE_ENV === "production") {
        if (origin === LIVE_ORIGIN) return origin;
    } else if (env.NODE_ENV === "development" &&
        env.JCN_STUDIO_V2_REVIEW_ENV === "normal-local" && origin === LOCAL_ORIGIN) {
        return origin;
    }
    throw new Error("Invalid regular PayPal return origin.");
}

function assertRegularPayPalReady(env = process.env) {
    if (env.JCN_REGULAR_PAYPAL_ENABLED !== "true" ||
        env.JCN_REGULAR_PAYPAL_OWNER_APPROVED !== "true" ||
        env.JCN_PAYPAL_ENVIRONMENT !== "live" ||
        env.JCN_PAYPAL_CAPSTONE_TEST_MODE !== "false" ||
        env.JCN_CAPSTONE_DEMO_CHECKOUT_ENABLED === "true" ||
        env.JCN_PAYPAL_CHECKOUT_MODE !== "verified" ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(String(env.JCN_REGULAR_PAYPAL_MERCHANT_ID || "").trim()) ||
        !env.PAYPAL_CLIENT_ID || !env.PAYPAL_CLIENT_SECRET) {
        throw new Error("Regular PayPal is temporarily unavailable.");
    }
    return regularPayPalOrigin(env);
}

// Capstone payment is a separate local-only receipt, never a commercial order.
function capstonePayPalOrigin(env = process.env) {
    const origin = env.JCN_PAYPAL_CAPSTONE_ORIGIN;
    if (env.NODE_ENV !== "development" || env.VERCEL || env.VERCEL_ENV || env.VERCEL_TARGET_ENV ||
        env.JCN_STAGING_LOCAL_ONLY === "true" || env.JCN_STUDIO_V2_REVIEW_ENV !== "normal-local" ||
        String(env.PORT) !== "5500" || !["http://localhost:5500", "http://127.0.0.1:5500"].includes(origin) ||
        env.JCN_PAYPAL_CAPSTONE_TEST_MODE !== "true" || env.JCN_PAYPAL_ENVIRONMENT !== "live" ||
        env.JCN_PAYPAL_CHECKOUT_MODE !== "verified" || env.JCN_REGULAR_PAYPAL_ENABLED !== "false" ||
        env.JCN_REGULAR_PAYPAL_OWNER_APPROVED !== "false" || !env.PAYPAL_CLIENT_ID || !env.PAYPAL_CLIENT_SECRET ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(env.JCN_PAYPAL_CAPSTONE_MERCHANT_ID || "") ||
        !String(env.JCN_PAYPAL_CAPSTONE_CUSTOMER_IDS || "").split(",").some(id => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id.trim()))) {
        throw new Error("Capstone payment mode is unavailable.");
    }
    return origin;
}

function capstonePayPalLocalRequest(req, env = process.env) {
    try {
        const origin = capstonePayPalOrigin(env);
        const headers = req.headers || {};
        return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket?.remoteAddress) &&
            String(headers.host || "").toLowerCase() === new URL(origin).host &&
            !Object.keys(headers).some(key => key.toLowerCase() === "forwarded" || key.toLowerCase().startsWith("x-forwarded-")) &&
            (String(req.method).toUpperCase() !== "POST" || headers.origin === origin);
    } catch { return false; }
}

function capstonePayPalCustomerAllowed(customerId, env = process.env) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(customerId || "")) &&
        String(env.JCN_PAYPAL_CAPSTONE_CUSTOMER_IDS || "").split(",").map(id => id.trim()).includes(customerId);
}

const capstoneRoutes = new Set([
    "GET /api/paypal/capstone/capabilities",
    "POST /api/paypal/capstone/checkout",
    "GET /api/paypal/capstone/return",
    "POST /api/paypal/capstone/capture",
    "GET /api/paypal/capstone/orders"
]);

const regularRoutes = new Set([
    "POST /api/paypal/checkout",
    "POST /api/paypal/capture-order",
    "GET /api/paypal/success",
    "GET /api/paypal/cancel"
]);

function legacyPayPalPause(req, res, next) {
    const pathname = String(req.path || "").toLowerCase().replace(/\/+$/, "");
    if (pathname !== "/api/paypal" && !pathname.startsWith("/api/paypal/")) return next();
    if (String(req.method || "").toUpperCase() === "GET" && pathname === "/api/paypal/regular/capabilities") return next();
    if (pathname === "/api/paypal/studio-v2" || pathname.startsWith("/api/paypal/studio-v2/")) return next();
    if (capstoneRoutes.has(`${String(req.method || "").toUpperCase()} ${pathname}`) &&
        capstonePayPalLocalRequest(req)) return next();
    if (regularRoutes.has(`${String(req.method || "").toUpperCase()} ${pathname}`)) {
        try {
            const origin = assertRegularPayPalReady();
            if (origin === LOCAL_ORIGIN && (![
                "127.0.0.1", "::1", "::ffff:127.0.0.1"
            ].includes(req.socket?.remoteAddress) || req.headers?.["x-forwarded-for"] || req.headers?.forwarded)) {
                throw new Error("Local access required.");
            }
            return next();
        } catch { /* fail closed */ }
    }
    res.set("Cache-Control", "no-store");
    return res.status(503).json({success:false,code:"LEGACY_PAYPAL_PAUSED",message:"Regular PayPal payment is temporarily unavailable. If you have already submitted a payment, do not pay again. Please contact JCN support."});
}

module.exports = { legacyPayPalPause, assertRegularPayPalReady, regularPayPalOrigin, capstonePayPalOrigin, capstonePayPalLocalRequest, capstonePayPalCustomerAllowed };
