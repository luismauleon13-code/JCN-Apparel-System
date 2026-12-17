"use strict";

const {
  CustomerSupportError
} = require("../services/jcn-support-customer");

const {
  LifecycleError
} = require("../services/jcn-support-lifecycle");

const CUSTOMER = "/api/customer/support";
const STAFF = "/api/staff/support";

const STAFF_ROLES = new Set([
  "admin",
  "cashier",
  "inventory_staff",
  "graphic_designer"
]);

class SupportInputError extends Error {
  constructor() {
    super("Invalid support request.");
  }
}

function fail(res, status, code, message) {
  return res.status(status).json({
    success: false,
    code,
    message
  });
}

function payload(req, fields = [], required = fields) {

  const body = req.body === undefined
    ? {}
    : req.body;

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body)
  ) {
    throw new SupportInputError();
  }

  for (const key of Object.keys(body)) {
    if (!fields.includes(key)) {
      throw new SupportInputError();
    }
  }

  for (const key of required) {
    if (!Object.hasOwn(body, key)) {
      throw new SupportInputError();
    }
  }

  return body;
}

function historyOptions(req) {

  const query = req.query || {};

  for (const key of Object.keys(query)) {
    if (!["limit", "beforeMessageId"].includes(key)) {
      throw new SupportInputError();
    }
  }

  const options = {};

  if (Object.hasOwn(query, "limit")) {

    if (
      typeof query.limit !== "string" ||
      !/^[0-9]{1,2}$/.test(query.limit)
    ) {
      throw new SupportInputError();
    }

    options.limit = Number(query.limit);

    if (options.limit < 1 || options.limit > 50) {
      throw new SupportInputError();
    }
  }

  if (Object.hasOwn(query, "beforeMessageId")) {

    if (
      typeof query.beforeMessageId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
        .test(query.beforeMessageId)
    ) {
      throw new SupportInputError();
    }

    options.beforeMessageId = query.beforeMessageId;
  }

  return options;
}

function createSmartSupportRouter(options = {}) {

  const {
    express,
    verifyCustomerToken,
    verifyStaffToken,
    customerService,
    lifecycleService,
    dispatchConversation = null,
    enabled = false
  } = options;

  if (
    !express ||
    typeof express.Router !== "function" ||
    typeof express.json !== "function" ||
    typeof verifyCustomerToken !== "function" ||
    typeof verifyStaffToken !== "function" ||
    typeof enabled !== "boolean" ||
    !customerService ||
    !lifecycleService
  ) {
    throw new TypeError(
      "Invalid Smart Support router configuration."
    );
  }

  for (const method of ["open", "append", "history"]) {
    if (typeof customerService[method] !== "function") {
      throw new TypeError("Invalid customer support service.");
    }
  }

  for (const method of [
    "accept", "reply", "transfer", "returnToAI", "resolve"
  ]) {
    if (typeof lifecycleService[method] !== "function") {
      throw new TypeError("Invalid support lifecycle service.");
    }
  }

  const router = express.Router();

  const parseJson = express.json({
    limit: "16kb",
    strict: true
  });

  // Gate only the new support API prefixes.
  // Existing chatbot and management routes are unaffected.

  router.use([CUSTOMER, STAFF], (req, res, next) => {

    res.set("Cache-Control", "no-store");

    if (!enabled) {
      return fail(
        res, 404,
        "SUPPORT_DISABLED",
        "Support service is unavailable."
      );
    }

    next();
  });

  function requireCustomer(req, res, next) {

    if (
      !req.customer ||
      req.customer.role !== "customer" ||
      req.customer.status !== "active"
    ) {
      return fail(
        res, 403,
        "FORBIDDEN",
        "Active customer authorization required."
      );
    }

    next();
  }

  function requireStaff(req, res, next) {

    if (
      !req.staff ||
      !STAFF_ROLES.has(req.staff.role) ||
      req.staff.status !== "active"
    ) {
      return fail(
        res, 403,
        "FORBIDDEN",
        "Active staff authorization required."
      );
    }

    next();
  }

  const customerAuth = [
    verifyCustomerToken,
    requireCustomer
  ];

  const staffAuth = [
    verifyStaffToken,
    requireStaff
  ];

  // Works with Express async error forwarding without
  // relying on Express 5-specific behavior.

  function wrap(handler) {
    return (req, res, next) => {
      Promise.resolve()
        .then(() => handler(req, res))
        .catch(next);
    };
  }

  function success(res, data, status = 200) {
    return res.status(status).json({
      success: true,
      data
    });
  }

  router.post(
    CUSTOMER + "/conversations/open",
    ...customerAuth,
    parseJson,
    wrap(async (req, res) => {

      payload(req);

      const result = await customerService.open(
        req.customer
      );

      return success(res, result);
    })
  );

  router.post(
    CUSTOMER + "/conversations/:id/messages",
    ...customerAuth,
    parseJson,
    wrap(async (req, res) => {

      const body = payload(req, [
        "clientMessageId",
        "content"
      ]);

      const result = await customerService.append(
        req.customer,
        req.params.id,
        body.clientMessageId,
        body.content
      );

      return success(
        res,
        result,
        result.duplicate ? 200 : 201
      );
    })
  );

  // Explicit POST for request-scoped processing; no mutation on GET history.
  if (typeof dispatchConversation === "function") {
    router.post(
      CUSTOMER + "/conversations/:id/sync",
      ...customerAuth,
      wrap(async (req, res) => {
        const opts = historyOptions(req);
        if (opts.beforeMessageId != null) throw new SupportInputError();
        // The existing customer history RPC enforces ownership before dispatch.
        const before = await customerService.history(req.customer, req.params.id, opts);
        if (before.state === "resolved") return success(res, before);
        try {
          await dispatchConversation(before.conversationId, before.version);
        } catch {
          // A failed or expired claim is recoverable on a subsequent sync.
          // No provider internals or tokens are returned to the browser.
          console.warn("Smart Support scoped dispatch unavailable");
        }
        const after = await customerService.history(req.customer, req.params.id, opts);
        return success(res, after);
      })
    );
  }

  router.get(
    CUSTOMER + "/conversations/:id/messages",
    ...customerAuth,
    wrap(async (req, res) => {

      const result = await customerService.history(
        req.customer,
        req.params.id,
        historyOptions(req)
      );

      return success(res, result);
    })
  );

  router.post(
    STAFF + "/conversations/:id/accept",
    ...staffAuth,
    parseJson,
    wrap(async (req, res) => {

      const body = payload(req, [
        "expectedVersion"
      ]);

      return success(
        res,
        await lifecycleService.accept(
          req.staff,
          req.params.id,
          body.expectedVersion
        )
      );
    })
  );

  router.post(
    STAFF + "/conversations/:id/reply",
    ...staffAuth,
    parseJson,
    wrap(async (req, res) => {

      const body = payload(req, [
        "expectedVersion",
        "content",
        "clientMessageId"
      ]);

      return success(
        res,
        await lifecycleService.reply(
          req.staff,
          req.params.id,
          body.expectedVersion,
          body.content,
          body.clientMessageId
        )
      );
    })
  );

  router.post(
    STAFF + "/conversations/:id/transfer",
    ...staffAuth,
    parseJson,
    wrap(async (req, res) => {

      const body = payload(req, [
        "expectedVersion",
        "targetAgentId"
      ]);

      return success(
        res,
        await lifecycleService.transfer(
          req.staff,
          req.params.id,
          body.expectedVersion,
          body.targetAgentId
        )
      );
    })
  );

  router.post(
    STAFF + "/conversations/:id/return-ai",
    ...staffAuth,
    parseJson,
    wrap(async (req, res) => {

      const body = payload(req, [
        "expectedVersion"
      ]);

      return success(
        res,
        await lifecycleService.returnToAI(
          req.staff,
          req.params.id,
          body.expectedVersion
        )
      );
    })
  );

  router.post(
    STAFF + "/conversations/:id/resolve",
    ...staffAuth,
    parseJson,
    wrap(async (req, res) => {

      const body = payload(req, [
        "expectedVersion"
      ]);

      return success(
        res,
        await lifecycleService.resolve(
          req.staff,
          req.params.id,
          body.expectedVersion
        )
      );
    })
  );

  // Internal dispatch, scheduler, queue and recovery
  // operations are deliberately NOT mounted.

  router.use((error, req, res, next) => {

    if (res.headersSent) {
      return next(error);
    }

    res.set("Cache-Control", "no-store");

    if (error?.type === "entity.too.large") {
      return fail(
        res, 413,
        "PAYLOAD_TOO_LARGE",
        "Support request is too large."
      );
    }

    if (
      error instanceof SupportInputError ||
      error?.type === "entity.parse.failed" ||
      error instanceof URIError
    ) {
      return fail(
        res, 400,
        "INVALID_INPUT",
        "Invalid support request."
      );
    }

    if (
      error instanceof CustomerSupportError ||
      error instanceof LifecycleError
    ) {

      const known = {

        INVALID_INPUT: [
          400, "Invalid support request."
        ],

        FORBIDDEN: [
          403, "Support action is not permitted."
        ],

        NOT_FOUND: [
          404, "Conversation is unavailable."
        ],

        STATE_CONFLICT: [
          409, "Conversation changed. Refresh and try again."
        ],

        SESSION_REQUIRED: [
          409, "A valid staff session is required."
        ],

        SUPPORT_UNAVAILABLE: [
          503, "Support service is temporarily unavailable."
        ]
      };

      if (Object.hasOwn(known, error.code)) {

        const [status, message] = known[error.code];

        return fail(
          res, status,
          error.code,
          message
        );
      }
    }

    // Unexpected errors never expose stack traces,
    // SQL details, authentication or claim credentials.

    return fail(
      res, 503,
      "SUPPORT_UNAVAILABLE",
      "Support service is temporarily unavailable."
    );
  });

  return router;
}

module.exports = {
  createSmartSupportRouter
};
