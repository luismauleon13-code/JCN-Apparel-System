"use strict";

const {
  StaffSupportError
} = require("../services/jcn-support-staff");

const BASE = "/api/staff/support";

function invalid() {
  return new StaffSupportError("INVALID_INPUT", 400);
}

function createStaffInboxRouter(options = {}) {

  const {

    express,

    verifyStaffToken,

    staffService,

    enabled = false

  } = options;

  if (
    !express ||
    typeof express.Router !== "function" ||
    typeof verifyStaffToken !== "function" ||
    !staffService ||
    typeof enabled !== "boolean"
  ) {
    throw new TypeError(
      "Invalid staff inbox router configuration."
    );
  }

  for (const method of [
    "availability",
    "inbox",
    "history"
  ]) {

    if (typeof staffService[method] !== "function") {
      throw new TypeError(
        "Invalid staff support service."
      );
    }
  }

  const router = express.Router();

  const parseJson = express.json({
    limit: "8kb",
    strict: true
  });

  function fail(res, status, code, message) {

    return res.status(status).json({

      success: false,
      code,
      message
    });
  }

  function gate(req, res, next) {

    res.set("Cache-Control", "no-store");

    if (!enabled) {

      return fail(
        res, 404,
        "SUPPORT_DISABLED",
        "Support service is unavailable."
      );
    }

    next();
  }

  function queryOptions(req, cursorName) {

    const query = req.query || {};
    const result = {};

    for (const key of Object.keys(query)) {

      if (!["limit", cursorName].includes(key)) {
        throw invalid();
      }
    }

    if (Object.hasOwn(query, "limit")) {

      if (
        typeof query.limit !== "string" ||
        !/^[0-9]{1,2}$/.test(query.limit)
      ) {
        throw invalid();
      }

      result.limit = Number(query.limit);
    }

    if (Object.hasOwn(query, cursorName)) {

      if (typeof query[cursorName] !== "string") {
        throw invalid();
      }

      result[cursorName] = query[cursorName];
    }

    return result;
  }

  function noQuery(req) {

    if (Object.keys(req.query || {}).length) {
      throw invalid();
    }
  }

  function wrap(handler) {

    return (req, res, next) => {

      Promise.resolve()

        .then(() => handler(req))

        .then(data => {

          res.json({
            success: true,
            data
          });
        })

        .catch(next);
    };
  }

  // Route-local error handler.
  // Unrelated application routes are unaffected.

  function handleError(error, req, res, next) {

    if (res.headersSent) return next(error);

    res.set("Cache-Control", "no-store");

    if (error?.type === "entity.too.large") {

      return fail(
        res, 413,
        "PAYLOAD_TOO_LARGE",
        "Support request is too large."
      );
    }

    if (error?.type === "entity.parse.failed") {

      return fail(
        res, 400,
        "INVALID_INPUT",
        "Invalid support request."
      );
    }

    if (error instanceof StaffSupportError) {

      const statuses = {

        INVALID_INPUT: 400,
        FORBIDDEN: 403,
        SESSION_REQUIRED: 409,
        NOT_FOUND: 404,
        SUPPORT_UNAVAILABLE: 503
      };

      if (Object.hasOwn(statuses, error.code)) {

        return fail(

          res,

          statuses[error.code],

          error.code,

          error.message
        );
      }
    }

    return fail(
      res, 503,
      "SUPPORT_UNAVAILABLE",
      "Support service is temporarily unavailable."
    );
  }

  // Read-only staff directory; protected by the existing staff JWT and session checks.
  router.get(
    BASE + "/transfer-targets",
    gate,
    verifyStaffToken,
    wrap(req => {
      noQuery(req);
      if (typeof staffService.transferTargets !== "function") {
        throw new StaffSupportError("SUPPORT_UNAVAILABLE", 503);
      }
      return staffService.transferTargets(req.staff);
    }),
    handleError
  );

  router.get(

    BASE + "/inbox",

    gate,
    verifyStaffToken,

    wrap(req => staffService.inbox(

      req.staff,

      queryOptions(req, "afterId")
    )),

    handleError
  );

  router.get(

    BASE + "/availability",

    gate,
    verifyStaffToken,

    wrap(req => {

      noQuery(req);

      return staffService.availability(
        req.staff
      );
    }),

    handleError
  );

  router.patch(

    BASE + "/availability",

    gate,
    verifyStaffToken,
    parseJson,

    wrap(req => {

      noQuery(req);

      const body = req.body;

      if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body) ||
        Object.keys(body).length !== 2 ||
        !Object.hasOwn(body, "accepting") ||
        !Object.hasOwn(body, "availability")
      ) {
        throw invalid();
      }

      return staffService.availability(

        req.staff,

        {

          accepting: body.accepting,

          availability: body.availability
        }
      );
    }),

    handleError
  );

  router.get(

    BASE + "/conversations/:id/messages",

    gate,
    verifyStaffToken,

    wrap(req => staffService.history(

      req.staff,

      req.params.id,

      queryOptions(req, "beforeMessageId")
    )),

    handleError
  );

  return router;
}

module.exports = {
  createStaffInboxRouter
};
