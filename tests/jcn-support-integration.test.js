"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { once } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");

const {
  mountSmartSupport
} = require(
  "../backend/services/jcn-support-integration"
);

const chatId =
  "10000000-0000-4000-8000-000000000001";

const sessionId =
  "20000000-0000-4000-8000-000000000001";

const messageId =
  "30000000-0000-4000-8000-000000000001";

const messageKey =
  "40000000-0000-4000-8000-000000000001";

const createdAt =
  "2026-12-14T00:00:00Z";

const customerBase =
  "/api/customer/support";

const staffBase =
  "/api/staff/support";

const customer = {
  id: "customer-a",
  role: "customer",
  status: "active"
};

const staff = {
  id: "agent-a",
  role: "admin",
  status: "active",
  presence_session_id: sessionId
};

function configuration(
  app,
  calls,
  options = {}
) {

  return {

    app,
    express,

    enabled: options.enabled !== false,

    verifyCustomerToken(req, res, next) {

      if (
        req.headers.authorization !==
          "Bearer customer-token"
      ) {
        return res.status(401).json({
          success: false
        });
      }

      req.customer = customer;

      next();
    },

    verifyStaffToken(req, res, next) {

      if (
        req.headers.authorization !==
          "Bearer staff-token"
      ) {
        return res.status(401).json({
          success: false
        });
      }

      req.staff = staff;

      next();
    },

    supabase: {

      async rpc(name, args) {

        calls.push({ name, args });

        if (options.databaseError) {

          return {

            data: null,

            error: {
              message: "Sensitive database information"
            }
          };
        }

        let data;

        switch (name) {

          case "jcn_support_open_customer_v1":

            data = {

              conversation_id: chatId,

              state: "ai",

              category: "general",

              version: 0,

              first_answered: false,

              created_at: createdAt
            };

            break;

          case "jcn_support_append_customer_v1":

            data = {

              conversation_id: chatId,

              message_id: messageId,

              client_message_id:
                args.p_client_message_id,

              version: 1,

              state: "ai",

              duplicate: false
            };

            break;

          case "jcn_support_admin_inbox_v1":

            data = {

              mode: "hybrid",

              conversations: [],

              next_after_id: null
            };

            break;

          case "jcn_support_admin_history_v1":

            data = {

              conversation_id: chatId,

              state: "human",

              version: 2,

              messages: [],

              next_before_message_id: null
            };

            break;

          case "jcn_support_staff_availability_v1":

            data = {

              agent_id: staff.id,

              role: staff.role,

              online: true,

              accepting:
                args.p_accepting ?? false,

              availability:
                args.p_availability ?? "available"
            };

            break;

          case "jcn_support_admin_accept_v1":

            data = {

              version:
                args.p_expected_version + 1,

              state: "human",

              assigned_agent_id: staff.id,

              message_id: null
            };

            break;

          default:

            throw new Error("Unexpected RPC");
        }

        return {
          data,
          error: null
        };
      }
    }
  };
}

async function fixture(options, callback) {

  const app = express();
  const calls = [];

  const mounted = mountSmartSupport(
    configuration(app, calls, options)
  );

  // Representative existing routes.
  // No original server.js execution.

  app.post("/api/chatbot", (req, res) => {
    res.json({
      existingChatbot: true
    });
  });

  app.get("/api/staff/heartbeat", (req, res) => {
    res.json({
      existingHeartbeat: true
    });
  });

  app.get("/api/existing-error", () => {
    throw new Error("Existing application error");
  });

  app.use((error, req, res, next) => {
    res.status(418).json({
      originalErrorHandler: true
    });
  });

  const server = app.listen(0, "127.0.0.1");

  try {

    await once(server, "listening");

    const origin =
      "http://127.0.0.1:" +
      server.address().port;

    async function request(
      endpoint,
      input = {}
    ) {

      const {

        token = "staff-token",

        method = "GET",

        body

      } = input;

      const headers = {};

      if (token) {
        headers.Authorization =
          "Bearer " + token;
      }

      if (body !== undefined) {
        headers["Content-Type"] =
          "application/json";
      }

      const response = await fetch(

        origin + endpoint,

        {

          method,
          headers,

          body:
            body === undefined
              ? undefined
              : JSON.stringify(body),

          signal: AbortSignal.timeout(5000)
        }
      );

      const text = await response.text();

      let json = null;

      try {
        json = JSON.parse(text);
      } catch {}

      return {

        status: response.status,

        cache:
          response.headers.get("cache-control"),

        json,
        text
      };
    }

    await callback({
      request,
      calls,
      mounted
    });

  } finally {

    await new Promise(resolve => {

      server.close(resolve);

      server.closeAllConnections?.();
    });
  }
}

function check(name, callback, options = {}) {

  test(name, () =>
    fixture(options, callback)
  );
}

test("01 - Mount disabled by default", () => {

  const result = mountSmartSupport();

  assert.equal(result.mounted, false);
});

test("02 - Invalid integration dependencies rejected", () => {

  assert.throws(
    () => mountSmartSupport({
      enabled: true
    }),
    TypeError
  );

  assert.throws(
    () => mountSmartSupport({
      enabled: "true"
    }),
    TypeError
  );
});

test("03 - Registration performs no RPC and prevents duplicate mount", () => {

  const app = express();
  const calls = [];

  const config =
    configuration(app, calls);

  assert.equal(
    mountSmartSupport(config).mounted,
    true
  );

  assert.equal(calls.length, 0);

  assert.throws(
    () => mountSmartSupport(config),
    /already mounted/
  );
});

check("04 - Customer open route connected to persistence service", async f => {

  const r = await f.request(

    customerBase + "/conversations/open",

    {

      method: "POST",

      token: "customer-token",

      body: {}
    }
  );

  assert.equal(r.status, 200);

  assert.equal(
    r.json.data.conversationId,
    chatId
  );

  assert.deepEqual(

    f.calls[0],

    {

      name: "jcn_support_open_customer_v1",

      args: {
        p_customer_id: customer.id
      }
    }
  );
});

check("05 - Customer message route uses permanent storage contract", async f => {

  const r = await f.request(

    customerBase +
      "/conversations/" + chatId + "/messages",

    {

      method: "POST",

      token: "customer-token",

      body: {

        content: "Support question",

        clientMessageId: messageKey
      }
    }
  );

  assert.equal(r.status, 201);

  assert.equal(
    r.json.data.messageId,
    messageId
  );

  assert.equal(
    f.calls[0].name,
    "jcn_support_append_customer_v1"
  );
});

check("06 - Staff inbox route connected to actual service adapter", async f => {

  const r = await f.request(
    staffBase + "/inbox"
  );

  assert.equal(r.status, 200);

  assert.deepEqual(

    f.calls[0],

    {

      name: "jcn_support_admin_inbox_v1",

      args: {

        p_agent_id: staff.id,

        p_session_id: sessionId,

        p_after_id: null,

        p_limit: 30
      }
    }
  );
});

check("07 - Staff history route available alongside mutation routes", async f => {

  const r = await f.request(

    staffBase +
      "/conversations/" + chatId + "/messages"
  );

  assert.equal(r.status, 200);

  assert.equal(
    r.json.data.state,
    "human"
  );

  assert.equal(
    f.calls[0].name,
    "jcn_support_admin_history_v1"
  );
});

check("08 - Availability update uses authenticated staff identity", async f => {

  const r = await f.request(

    staffBase + "/availability",

    {

      method: "PATCH",

      body: {

        accepting: false,

        availability: "busy"
      }
    }
  );

  assert.equal(r.status, 200);

  assert.equal(
    r.json.data.availability,
    "busy"
  );

  assert.equal(
    f.calls[0].args.p_agent_id,
    staff.id
  );
});

check("09 - Human acceptance route connected to lifecycle adapter", async f => {

  const r = await f.request(

    staffBase +
      "/conversations/" + chatId + "/accept",

    {

      method: "POST",

      body: {
        expectedVersion: 1
      }
    }
  );

  assert.equal(r.status, 200);

  assert.equal(
    r.json.data.assignedAgentId,
    staff.id
  );

  assert.equal(
    f.calls[0].name,
    "jcn_support_admin_accept_v1"
  );

  assert.equal(
    f.calls[0].args.p_session_id,
    sessionId
  );
});

check("10 - Customer and staff authentication remain separated", async f => {

  const staffDenied = await f.request(

    staffBase + "/inbox",

    { token: "customer-token" }
  );

  const customerDenied = await f.request(

    customerBase + "/conversations/open",

    {

      method: "POST",

      token: "staff-token",

      body: {}
    }
  );

  assert.equal(staffDenied.status, 401);
  assert.equal(customerDenied.status, 401);
  assert.equal(f.calls.length, 0);
});

check("11 - Internal scheduler and dispatch are not publicly mounted", async f => {

  for (const endpoint of [

    staffBase + "/scheduler",

    staffBase + "/dispatch",

    customerBase + "/worker"

  ]) {

    const r = await f.request(
      endpoint,
      {
        method: "POST",
        body: {}
      }
    );

    assert.equal(r.status, 404);
    assert.equal(r.cache, "no-store");
  }

  assert.equal(f.calls.length, 0);
});

check("12 - Unrelated routes and error handler remain unaffected", async f => {

  const chatbot = await f.request(

    "/api/chatbot",

    { method: "POST" }
  );

  const heartbeat = await f.request(
    "/api/staff/heartbeat"
  );

  const error = await f.request(
    "/api/existing-error"
  );

  assert.equal(
    chatbot.json.existingChatbot,
    true
  );

  assert.equal(
    heartbeat.json.existingHeartbeat,
    true
  );

  assert.equal(error.status, 418);

  assert.equal(
    error.json.originalErrorHandler,
    true
  );

  assert.equal(f.calls.length, 0);
});

check("13 - Disabled integration exposes no support routes", async f => {

  const r = await f.request(
    staffBase + "/inbox"
  );

  assert.equal(f.mounted.mounted, false);
  assert.equal(r.status, 404);
  assert.equal(f.calls.length, 0);

}, { enabled: false });

check("14 - Combined integration sanitizes database errors", async f => {

  const r = await f.request(
    staffBase + "/inbox"
  );

  assert.equal(r.status, 503);

  assert.ok(
    !r.text.includes("Sensitive")
  );

  assert.equal(r.cache, "no-store");

}, { databaseError: true });

test("15 - Actual server contains a single guarded mount", () => {

  const source = fs.readFileSync(

    path.join(
      __dirname,
      "..",
      "server.js"
    ),

    "utf8"
  );

  assert.equal(

    (
      source.match(
        /JCN SMART SUPPORT API MOUNT - BEGIN/g
      ) || []
    ).length,

    1
  );

  const start = source.indexOf(
    "// JCN SMART SUPPORT API MOUNT - BEGIN"
  );

  const end = source.indexOf(
    "// JCN SMART SUPPORT API MOUNT - END"
  );

  assert.ok(start >= 0 && end > start);

  const block = source.slice(start, end);

  assert.ok(block.includes(
    'process.env.JCN_SMART_SUPPORT_API_ENABLED === "true"'
  ));

  assert.ok(block.includes(
    "verifyCustomerToken,"
  ));

  assert.ok(block.includes(
    "verifyStaffToken,"
  ));

  assert.ok(block.includes(
    "supabase,"
  ));

  assert.ok(block.includes(
    "./backend/services/jcn-support-integration"
  ));

  assert.ok(
    !block.includes("setInterval")
  );
});