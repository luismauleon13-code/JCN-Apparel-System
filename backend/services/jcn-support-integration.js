"use strict";

const {
  createCustomerSupportService
} = require("./jcn-support-customer");

const {
  createLifecycleService
} = require("./jcn-support-lifecycle");

const {
  createStaffSupportService
} = require("./jcn-support-staff");

const {
  createSmartSupportRouter
} = require("../routes/jcn-smart-support");

const {
  createStaffInboxRouter
} = require("../routes/jcn-smart-support-inbox");

const mountedApps = new WeakSet();

function mountSmartSupport(options = {}) {

  const {

    app,
    express,
    supabase,
    verifyCustomerToken,
    verifyStaffToken,
    enabled = false

  } = options;

  if (typeof enabled !== "boolean") {
    throw new TypeError(
      "Invalid Smart Support feature flag."
    );
  }

  // Disabled mode never loads routes,
  // queries the database or starts a worker.

  if (!enabled) {
    return Object.freeze({
      mounted: false
    });
  }

  if (
    !app ||
    typeof app.use !== "function" ||
    !express ||
    typeof express.Router !== "function" ||
    !supabase ||
    typeof supabase.rpc !== "function" ||
    typeof verifyCustomerToken !== "function" ||
    typeof verifyStaffToken !== "function"
  ) {
    throw new TypeError(
      "Invalid Smart Support server dependencies."
    );
  }

  if (mountedApps.has(app)) {
    throw new Error(
      "Smart Support is already mounted."
    );
  }

  const customerService =
    createCustomerSupportService(supabase);

  const lifecycleService =
    createLifecycleService(supabase);

  const staffService =
    createStaffSupportService(supabase);

  const inboxRouter = createStaffInboxRouter({

    express,

    verifyStaffToken,

    staffService,

    enabled: true
  });

  const supportRouter = createSmartSupportRouter({

    express,

    verifyCustomerToken,

    verifyStaffToken,

    customerService,

    lifecycleService,

    // Enabled only with the same server runtime feature switch.
    dispatchConversation: process.env.JCN_SMART_SUPPORT_RUNTIME_ENABLED === "true"
      ? require("./jcn-support-chatbot-provider").createSupportChatbotDispatch(
          supabase,
          require("./jcn-support-inquiries").createSupportInquiryHandler({supabase}),
          {providerTimeoutMs: 8000}
        ).run
      : null,

    enabled: true
  });

  const combined = express.Router();

  // JCN STEP 4.12B: opt-in typing routes, independent of message dispatch.
  if (process.env.JCN_SMART_SUPPORT_TYPING_ENABLED === "true") {
    combined.use(require("../routes/jcn-support-typing").createTypingRouter({
      express, supabase, verifyCustomerToken, verifyStaffToken
    }));
  }

  // JCN STEP 4.13B: optional persistent unread endpoints.
  if (process.env.JCN_SMART_SUPPORT_UNREAD_ENABLED === "true") {
    combined.use(require("../routes/jcn-support-unread").createUnreadRouter({
      express, supabase, verifyCustomerToken, verifyStaffToken
    }));
  }

  combined.use(inboxRouter);
  combined.use(supportRouter);

  // Unknown internal support paths are not
  // forwarded to other application handlers.

  combined.use((req, res) => {

    res.set("Cache-Control", "no-store");

    return res.status(404).json({

      success: false,

      code: "NOT_FOUND",

      message: "Support endpoint is unavailable."
    });
  });

  // Isolate the support routers from unrelated
  // chatbot, checkout and management endpoints.
  //
  // Preserve the complete URL path because the
  // existing routers use absolute API paths.

  app.use(function jcnSmartSupportScope(
    req,
    res,
    next
  ) {

    const path = req.path;

    if (
      typeof path !== "string" ||
      !/^\/api\/(?:customer|staff)\/support(?:\/|$)/i
        .test(path)
    ) {
      return next();
    }

    return combined(req, res, next);
  });

  mountedApps.add(app);

  // No database reads, AI requests or scheduler
  // startup occur during route registration.

  return Object.freeze({
    mounted: true
  });
}

module.exports = {
  mountSmartSupport
};
