"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { once } = require("node:events");

const {
  createSmartSupportRouter
} = require("../backend/routes/jcn-smart-support");

const {
  LifecycleError
} = require("../backend/services/jcn-support-lifecycle");

const {
  CustomerSupportError
} = require("../backend/services/jcn-support-customer");

const chatId =
  "10000000-0000-4000-8000-000000000001";

const messageId =
  "20000000-0000-4000-8000-000000000001";

const messageKey =
  "30000000-0000-4000-8000-000000000001";

const sessionId =
  "40000000-0000-4000-8000-000000000001";

const customer = Object.freeze({
  id: "customer-a",
  role: "customer",
  status: "active"
});

const staff = Object.freeze({
  id: "agent-a",
  role: "admin",
  status: "active",
  presence_session_id: sessionId
});

const customerPath =
  "/api/customer/support/conversations";

const staffPath =
  "/api/staff/support/conversations/" + chatId;

async function fixture(options, callback) {

  const app = express();
  const calls = [];
  const authCalls = [];

  function authenticate(kind) {

    return (req, res, next) => {

      authCalls.push(kind);

      const token = req.headers.authorization;

      if (token === "Bearer restricted-token") {

        req[kind] = {
          ...(kind === "customer" ? customer : staff),
          status: "restricted"
        };

        return next();
      }

      if (token !== "Bearer " + kind + "-token") {
        return res.status(401).json({
          success: false,
          code: "UNAUTHORIZED"
        });
      }

      req[kind] =
        kind === "customer" ? customer : staff;

      next();
    };
  }

  function method(name, result) {

    return async (...args) => {

      calls.push({ name, args });

      if (options.error) {
        throw options.error;
      }

      return result;
    };
  }

  const customerService = {

    open: method("open", {
      conversationId: chatId,
      version: 0,
      state: "ai"
    }),

    append: method("append", {
      conversationId: chatId,
      messageId,
      duplicate: options.duplicate === true
    }),

    history: method("history", {
      conversationId: chatId,
      messages: [],
      nextBeforeMessageId: null
    })
  };

  const lifecycleService = {};

  for (const name of [
    "accept", "reply", "transfer", "returnToAI", "resolve"
  ]) {

    lifecycleService[name] = method(name, {
      conversationId: chatId,
      version: 2,
      state: "human"
    });
  }

  const routerOptions = {

    express,

    verifyCustomerToken:
      authenticate("customer"),

    verifyStaffToken:
      authenticate("staff"),

    customerService,
    lifecycleService
  };

  if (Object.hasOwn(options, "enabled")) {
    routerOptions.enabled = options.enabled;
  }

  app.use(createSmartSupportRouter(routerOptions));

  // Verify unrelated application routes remain usable.
  app.get("/api/existing", (req, res) => {
    res.json({ success: true });
  });

  const server = app.listen(0, "127.0.0.1");

  try {

    await once(server, "listening");

    const base =
      "http://127.0.0.1:" + server.address().port;

    async function request(path, input = {}) {

      const {
        token = null,
        method = "GET",
        body,
        raw,
        headers = {}
      } = input;

      const requestHeaders = { ...headers };

      if (token) {
        requestHeaders.Authorization =
          "Bearer " + token;
      }

      let requestBody;

      if (raw !== undefined) {

        requestHeaders["Content-Type"] =
          "application/json";

        requestBody = raw;

      } else if (body !== undefined) {

        requestHeaders["Content-Type"] =
          "application/json";

        requestBody = JSON.stringify(body);
      }

      const response = await fetch(base + path, {

        method,

        headers: requestHeaders,

        body: requestBody,

        signal: AbortSignal.timeout(5000)
      });

      const text = await response.text();

      let json = null;

      try {
        json = JSON.parse(text);
      } catch {}

      return {
        status: response.status,
        headers: response.headers,
        json,
        text
      };
    }

    await callback({
      request,
      calls,
      authCalls
    });

  } finally {

    await new Promise(resolve => {

      server.close(resolve);
      server.closeAllConnections?.();
    });
  }
}

function check(name, callback, options = {}) {

  test(name, () => fixture(
    { enabled: true, ...options },
    callback
  ));
}

function post(f, path, body, token = "staff-token") {

  return f.request(path, {
    method: "POST",
    body,
    token
  });
}

check("01 - Disabled router blocks support only", async f => {

  const result = await post(
    f, customerPath + "/open", {},
    "customer-token"
  );

  assert.equal(result.status, 404);
  assert.equal(result.json.code, "SUPPORT_DISABLED");
  assert.equal(f.authCalls.length, 0);
  assert.equal(f.calls.length, 0);

  assert.equal(
    (await f.request("/api/existing")).status,
    200
  );

}, { enabled: false });

test("02 - Router is disabled by default", () => fixture(
  {},
  async f => {

    const result = await post(
      f, customerPath + "/open", {},
      "customer-token"
    );

    assert.equal(result.status, 404);
    assert.equal(f.calls.length, 0);
  }
));

check("03 - Missing customer token rejected", async f => {

  const result = await post(
    f, customerPath + "/open", {}, null
  );

  assert.equal(result.status, 401);
  assert.equal(f.calls.length, 0);
});

check("04 - Staff token cannot use customer route", async f => {

  const result = await post(
    f, customerPath + "/open", {},
    "staff-token"
  );

  assert.equal(result.status, 401);
  assert.equal(f.calls.length, 0);
});

check("05 - Customer token cannot use staff route", async f => {

  const result = await post(
    f, staffPath + "/accept",
    { expectedVersion: 1 },
    "customer-token"
  );

  assert.equal(result.status, 401);
  assert.equal(f.calls.length, 0);
});

check("06 - Restricted authenticated accounts blocked", async f => {

  const customerResult = await post(
    f, customerPath + "/open", {},
    "restricted-token"
  );

  const staffResult = await post(
    f, staffPath + "/accept",
    { expectedVersion: 1 },
    "restricted-token"
  );

  assert.equal(customerResult.status, 403);
  assert.equal(staffResult.status, 403);
  assert.equal(f.calls.length, 0);
});

check("07 - Open conversation uses authenticated actor", async f => {

  const result = await post(
    f, customerPath + "/open", {},
    "customer-token"
  );

  assert.equal(result.status, 200);
  assert.equal(result.json.success, true);
  assert.equal(result.json.data.conversationId, chatId);

  assert.deepEqual(
    f.calls,
    [{ name: "open", args: [customer] }]
  );
});

check("08 - New customer message returns 201", async f => {

  const result = await post(

    f,

    customerPath + "/" + chatId + "/messages",

    {
      content: "Support question",
      clientMessageId: messageKey
    },

    "customer-token"
  );

  assert.equal(result.status, 201);

  assert.deepEqual(
    f.calls[0],
    {
      name: "append",
      args: [
        customer, chatId,
        messageKey, "Support question"
      ]
    }
  );
});

check("09 - Duplicate customer retry returns 200", async f => {

  const result = await post(

    f,

    customerPath + "/" + chatId + "/messages",

    {
      content: "Support question",
      clientMessageId: messageKey
    },

    "customer-token"
  );

  assert.equal(result.status, 200);
  assert.equal(result.json.data.duplicate, true);

}, { duplicate: true });

check("10 - History uses authenticated customer", async f => {

  const result = await f.request(
    customerPath + "/" + chatId + "/messages",
    { token: "customer-token" }
  );

  assert.equal(result.status, 200);

  assert.deepEqual(
    f.calls[0],
    {
      name: "history",
      args: [customer, chatId, {}]
    }
  );
});

check("11 - History pagination correctly parsed", async f => {

  const result = await f.request(

    customerPath + "/" + chatId +
      "/messages?limit=20&beforeMessageId=" + messageId,

    { token: "customer-token" }
  );

  assert.equal(result.status, 200);

  assert.deepEqual(
    f.calls[0].args,
    [
      customer,
      chatId,
      {
        limit: 20,
        beforeMessageId: messageId
      }
    ]
  );
});

check("12 - Invalid history query blocked", async f => {

  for (const query of [
    "limit=51",
    "limit=0",
    "limit=1.5",
    "limit=2&limit=3",
    "beforeMessageId=invalid",
    "customerId=another-account"
  ]) {

    const result = await f.request(

      customerPath + "/" + chatId +
        "/messages?" + query,

      { token: "customer-token" }
    );

    assert.equal(result.status, 400);
  }

  assert.equal(f.calls.length, 0);
});

const staffActions = [

  [
    "13 - Accept uses authenticated staff session",
    "accept",
    "accept",
    { expectedVersion: 1 },
    []
  ],

  [
    "14 - Reply forwards message and unique key",
    "reply",
    "reply",
    {
      expectedVersion: 1,
      content: "Staff response",
      clientMessageId: messageKey
    },
    ["Staff response", messageKey]
  ],

  [
    "15 - Transfer forwards explicit target",
    "transfer",
    "transfer",
    {
      expectedVersion: 1,
      targetAgentId: "agent-b"
    },
    ["agent-b"]
  ],

  [
    "16 - Return to AI forwards current version",
    "return-ai",
    "returnToAI",
    { expectedVersion: 1 },
    []
  ],

  [
    "17 - Resolve uses authorized lifecycle service",
    "resolve",
    "resolve",
    { expectedVersion: 1 },
    []
  ]
];

for (const [
  name, path, method, body, extra
] of staffActions) {

  check(name, async f => {

    const result = await post(
      f,
      staffPath + "/" + path,
      body
    );

    assert.equal(result.status, 200);

    assert.deepEqual(
      f.calls[0],
      {
        name: method,
        args: [staff, chatId, 1, ...extra]
      }
    );
  });
}

check("18 - Forged customer identity rejected", async f => {

  const result = await post(

    f,

    customerPath + "/" + chatId + "/messages",

    {
      content: "Question",
      clientMessageId: messageKey,
      customerId: "another-customer"
    },

    "customer-token"
  );

  assert.equal(result.status, 400);
  assert.equal(f.calls.length, 0);
});

check("19 - Forged agent identity and session rejected", async f => {

  for (const extra of [
    { actorId: "agent-b" },
    { agentId: "agent-b" },
    { presence_session_id: sessionId },
    { role: "admin" }
  ]) {

    const result = await post(

      f,

      staffPath + "/accept",

      {
        expectedVersion: 1,
        ...extra
      }
    );

    assert.equal(result.status, 400);
  }

  assert.equal(f.calls.length, 0);
});

check("20 - Unexpected or missing request fields blocked", async f => {

  const open = await post(
    f,
    customerPath + "/open",
    { mode: "ai_only" },
    "customer-token"
  );

  const reply = await post(
    f,
    staffPath + "/reply",
    { expectedVersion: 1 }
  );

  assert.equal(open.status, 400);
  assert.equal(reply.status, 400);
  assert.equal(f.calls.length, 0);
});

check("21 - Malformed JSON rejected", async f => {

  const result = await f.request(
    staffPath + "/accept",
    {
      method: "POST",
      token: "staff-token",
      raw: '{"expectedVersion":'
    }
  );

  assert.equal(result.status, 400);
  assert.equal(f.calls.length, 0);
});

check("22 - Oversized JSON rejected", async f => {

  const result = await post(
    f,
    staffPath + "/reply",
    {
      expectedVersion: 1,
      clientMessageId: messageKey,
      content: "x".repeat(20000)
    }
  );

  assert.equal(result.status, 413);
  assert.equal(f.calls.length, 0);
});

check("23 - Lifecycle conflict produces sanitized 409", async f => {

  const result = await post(
    f,
    staffPath + "/accept",
    { expectedVersion: 1 }
  );

  assert.equal(result.status, 409);
  assert.equal(result.json.code, "STATE_CONFLICT");
  assert.ok(!result.text.includes("Sensitive"));
  assert.equal(f.calls.length, 1);

}, {
  error: new LifecycleError(
    "STATE_CONFLICT", 409,
    "Sensitive database details"
  )
});

check("24 - Customer history not-found remains generic", async f => {

  const result = await f.request(
    customerPath + "/" + chatId + "/messages",
    { token: "customer-token" }
  );

  assert.equal(result.status, 404);
  assert.equal(result.json.code, "NOT_FOUND");
  assert.ok(!result.text.includes("Sensitive"));

}, {
  error: new CustomerSupportError(
    "NOT_FOUND", 404,
    "Sensitive account information"
  )
});

check("25 - Unexpected service errors are sanitized", async f => {

  const result = await post(
    f,
    customerPath + "/open", {},
    "customer-token"
  );

  assert.equal(result.status, 503);
  assert.equal(result.json.code, "SUPPORT_UNAVAILABLE");
  assert.ok(!result.text.includes("Sensitive"));

}, {
  error: new Error("Sensitive internal credentials")
});

check("26 - Internal worker operations are not exposed", async f => {

  for (const action of [
    "dispatch", "queue", "recover-offline", "scheduler"
  ]) {

    const result = await post(
      f,
      staffPath + "/" + action,
      { expectedVersion: 1 }
    );

    assert.equal(result.status, 404);
  }

  assert.equal(f.calls.length, 0);
});

check("27 - Support responses disable caching", async f => {

  const result = await post(
    f,
    customerPath + "/open", {},
    "customer-token"
  );

  assert.equal(
    result.headers.get("cache-control"),
    "no-store"
  );

  const denied = await post(
    f,
    customerPath + "/open", {},
    null
  );

  assert.equal(
    denied.headers.get("cache-control"),
    "no-store"
  );
});

test("28 - Incomplete router dependencies rejected", () => {

  assert.throws(
    () => createSmartSupportRouter({ express }),
    TypeError
  );
});