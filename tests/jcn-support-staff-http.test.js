"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { once } = require("node:events");

const {
  createStaffSupportService
} = require("../backend/services/jcn-support-staff");

const {
  createStaffInboxRouter
} = require("../backend/routes/jcn-smart-support-inbox");

const actor = {

  id: "agent-a",
  role: "admin",
  status: "active",

  presence_session_id:
    "10000000-0000-4000-8000-000000000001"
};

const chatId =
  "20000000-0000-4000-8000-000000000001";

const otherId =
  "20000000-0000-4000-8000-000000000002";

const messageId =
  "30000000-0000-4000-8000-000000000001";

const createdAt =
  "2026-12-14T00:00:00Z";

const base = "/api/staff/support";

const historyPath =
  base + "/conversations/" + chatId + "/messages";

async function fixture(options, callback) {

  const calls = [];

  const staff = {
    ...actor,
    ...options.actor
  };

  const service = createStaffSupportService({

    async rpc(name, args) {

      calls.push({ name, args });

      if (options.databaseError) {

        return {
          data: null,
          error: {
            message: "Sensitive database credentials"
          }
        };
      }

      if (options.denied) {

        return {
          data: null,
          error: null
        };
      }

      let data;

      if (
        name === "jcn_support_staff_availability_v1"
      ) {

        data = {

          agent_id: staff.id,
          role: staff.role,
          online: true,

          accepting:
            args.p_accepting ?? false,

          availability:
            args.p_availability ?? "available"
        };

      } else if (
        name === (staff.role === "admin" ? "jcn_support_admin_inbox_v1" : "jcn_support_staff_inbox_v1")
      ) {

        data = {

          mode: "hybrid",

          conversations: [

            {

              conversation_id: chatId,

              state: "waiting",

              category: "payment",

              version: 3,

              assigned_to_me: false,

              waiting_since: createdAt,

              updated_at: createdAt,

              has_pending_message: true,

              customer_id: "private-customer",

              ai_claim_token: "private-token"
            }
          ],

          next_after_id: null
        };

      } else if (
        name === (staff.role === "admin" ? "jcn_support_admin_history_v1" : "jcn_support_staff_history_v1")
      ) {

        data = {

          conversation_id: chatId,

          state: "human",

          version: 4,

          messages: [

            {

              id: messageId,

              sender_type: "customer",

              content: "Customer question",

              created_at: createdAt,

              reply_to_id: null,

              client_message_id:
                "private-retry-key",

              metadata: {
                secret: "private-metadata"
              }
            }
          ],

          next_before_message_id: null
        };

      } else {

        throw new Error("Unexpected RPC.");
      }

      return {

        error: null,

        data: {
          ...data,
          ...options.response
        }
      };
    }
  });

  const app = express();

  const configuration = {

    express,

    staffService: service,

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
    }
  };

  if (Object.hasOwn(options, "enabled")) {
    configuration.enabled = options.enabled;
  }

  app.use(
    createStaffInboxRouter(configuration)
  );

  app.get("/api/existing", (req, res) => {
    res.json({ success: true });
  });

  const server = app.listen(
    0,
    "127.0.0.1"
  );

  try {

    await once(server, "listening");

    const address =
      "http://127.0.0.1:" +
      server.address().port;

    async function request(path, input = {}) {

      const {

        method = "GET",

        token = "staff-token",

        body,

        raw

      } = input;

      const headers = {};

      if (token) {
        headers.Authorization =
          "Bearer " + token;
      }

      let content;

      if (raw !== undefined) {

        headers["Content-Type"] =
          "application/json";

        content = raw;

      } else if (body !== undefined) {

        headers["Content-Type"] =
          "application/json";

        content = JSON.stringify(body);
      }

      const response = await fetch(

        address + path,

        {

          method,
          headers,

          body: content,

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

        text,
        json
      };
    }

    await callback({ calls, request });

  } finally {

    await new Promise(resolve => {

      server.close(resolve);

      server.closeAllConnections?.();
    });
  }
}

function check(
  name,
  callback,
  options = {}
) {

  test(name, () => fixture(

    {
      enabled: true,
      ...options
    },

    callback
  ));
}

function update(f, body) {

  return f.request(

    base + "/availability",

    {

      method: "PATCH",

      body
    }
  );
}

test("01 - Router disabled by default", () => fixture(

  {},

  async f => {

    const r = await f.request(base + "/inbox");

    assert.equal(r.status, 404);
    assert.equal(f.calls.length, 0);

    assert.equal(
      (await f.request("/api/existing")).status,
      200
    );
  }
));

check("02 - Missing staff token rejected", async f => {

  const r = await f.request(

    base + "/inbox",

    { token: null }
  );

  assert.equal(r.status, 401);
  assert.equal(f.calls.length, 0);
});

check("03 - Customer token rejected", async f => {

  const r = await f.request(

    base + "/inbox",

    { token: "customer-token" }
  );

  assert.equal(r.status, 401);
  assert.equal(f.calls.length, 0);
});

check("04 - Restricted staff blocked", async f => {

  const r = await f.request(base + "/inbox");

  assert.equal(r.status, 403);
  assert.equal(f.calls.length, 0);

}, {
  actor: {
    status: "restricted"
  }
});

check("05 - Invalid presence session blocked", async f => {

  const r = await f.request(base + "/inbox");

  assert.equal(r.status, 409);

  assert.equal(
    r.json.code,
    "SESSION_REQUIRED"
  );

  assert.equal(f.calls.length, 0);

}, {
  actor: {
    presence_session_id: null
  }
});

check("06 - Availability uses verified staff session", async f => {

  const r = await f.request(
    base + "/availability"
  );

  assert.equal(r.status, 200);
  assert.equal(r.json.data.accepting, false);

  assert.deepEqual(

    f.calls[0],

    {

      name: "jcn_support_staff_availability_v1",

      args: {

        p_agent_id: actor.id,

        p_session_id:
          actor.presence_session_id,

        p_accepting: null,

        p_availability: null
      }
    }
  );
});

check("07 - Available preference persisted", async f => {

  const r = await update(f, {

    accepting: true,

    availability: "available"
  });

  assert.equal(r.status, 200);
  assert.equal(r.json.data.accepting, true);
  assert.equal(f.calls[0].args.p_accepting, true);
});

check("08 - Busy and away preferences supported", async f => {

  for (const availability of ["busy", "away"]) {

    const r = await update(f, {

      accepting: false,

      availability
    });

    assert.equal(r.status, 200);

    assert.equal(
      r.json.data.availability,
      availability
    );
  }
});

check("09 - Invalid availability combinations rejected", async f => {

  for (const body of [

    { accepting: true, availability: "busy" },

    { accepting: true, availability: "away" },

    { accepting: false, availability: "offline" },

    { accepting: "true", availability: "available" }

  ]) {

    assert.equal(
      (await update(f, body)).status,
      400
    );
  }

  assert.equal(f.calls.length, 0);
});

check("10 - Forged agent fields blocked", async f => {

  const r = await update(f, {

    accepting: true,

    availability: "available",

    agentId: "agent-b"
  });

  assert.equal(r.status, 400);
  assert.equal(f.calls.length, 0);
});

check("11 - Missing availability fields blocked", async f => {

  const r = await update(f, {
    accepting: true
  });

  assert.equal(r.status, 400);
  assert.equal(f.calls.length, 0);
});

check("12 - Inbox retrieves authorized queue metadata", async f => {

  const r = await f.request(base + "/inbox");

  assert.equal(r.status, 200);

  assert.equal(
    r.json.data.conversations[0].conversationId,
    chatId
  );

  assert.deepEqual(

    f.calls[0].args,

    {

      p_agent_id: actor.id,

      p_session_id: actor.presence_session_id,

      p_after_id: null,

      p_limit: 30
    }
  );
});

check("13 - Private inbox fields stripped", async f => {

  const r = await f.request(base + "/inbox");

  assert.ok(!r.text.includes("private-customer"));
  assert.ok(!r.text.includes("private-token"));
});

check("14 - Inbox pagination forwarded", async f => {

  const r = await f.request(

    base + "/inbox?limit=10&afterId=" +
      "00000000-0000-4000-8000-000000000001"
  );

  assert.equal(r.status, 200);
  assert.equal(f.calls[0].args.p_limit, 10);

  assert.equal(

    f.calls[0].args.p_after_id,

    "00000000-0000-4000-8000-000000000001"
  );
});

check("15 - Invalid pagination and identity queries blocked", async f => {

  for (const query of [

    "limit=51",
    "limit=0",
    "limit=1.5",
    "limit=2&limit=3",
    "afterId=invalid",
    "agentId=agent-b"

  ]) {

    const r = await f.request(
      base + "/inbox?" + query
    );

    assert.equal(r.status, 400);
  }

  assert.equal(f.calls.length, 0);
});

check("16 - Owner history uses verified session", async f => {

  const r = await f.request(historyPath);

  assert.equal(r.status, 200);

  assert.equal(
    r.json.data.messages[0].content,
    "Customer question"
  );

  assert.deepEqual(

    f.calls[0].args,

    {

      p_agent_id: actor.id,

      p_session_id: actor.presence_session_id,

      p_conversation_id: chatId,

      p_before_message_id: null,

      p_limit: 30
    }
  );
});

check("17 - History excludes internal metadata", async f => {

  const r = await f.request(historyPath);

  assert.ok(!r.text.includes("private-retry-key"));
  assert.ok(!r.text.includes("private-metadata"));
});

check("18 - Invalid conversation ID rejected", async f => {

  const r = await f.request(

    base + "/conversations/invalid/messages"
  );

  assert.equal(r.status, 400);
  assert.equal(f.calls.length, 0);
});

check("19 - Database ownership rejection produces generic 404", async f => {

  const r = await f.request(historyPath);

  assert.equal(r.status, 404);
  assert.equal(r.json.code, "NOT_FOUND");

}, {
  denied: true
});

check("20 - Expired database session returns 409", async f => {

  const r = await f.request(base + "/inbox");

  assert.equal(r.status, 409);
  assert.equal(r.json.code, "SESSION_REQUIRED");

}, {
  denied: true
});

check("21 - Database errors sanitized", async f => {

  const r = await f.request(base + "/inbox");

  assert.equal(r.status, 503);
  assert.ok(!r.text.includes("Sensitive"));

}, {
  databaseError: true
});

check("22 - Foreign history response rejected", async f => {

  const r = await f.request(historyPath);

  assert.equal(r.status, 503);

}, {
  response: {
    conversation_id: otherId
  }
});

check("23 - Invalid inbox cursor response rejected", async f => {

  const r = await f.request(
    base + "/inbox?limit=1"
  );

  assert.equal(r.status, 503);

}, {
  response: {
    next_after_id: otherId
  }
});

check("24 - Invalid database preference rejected", async f => {

  const r = await f.request(
    base + "/availability"
  );

  assert.equal(r.status, 503);

}, {
  response: {
    accepting: true,
    availability: "busy"
  }
});

check("25 - Malformed and oversized JSON rejected", async f => {

  const malformed = await f.request(

    base + "/availability",

    {

      method: "PATCH",

      raw: '{"accepting":'
    }
  );

  assert.equal(malformed.status, 400);

  const oversized = await update(f, {

    accepting: false,

    availability: "x".repeat(10000)
  });

  assert.equal(oversized.status, 413);
  assert.equal(f.calls.length, 0);
});

check("26 - Support responses disable caching", async f => {

  const r = await f.request(base + "/inbox");

  assert.equal(r.cache, "no-store");

  const denied = await f.request(

    base + "/inbox",

    { token: null }
  );

  assert.equal(denied.cache, "no-store");
});

check("27 - Internal operations remain inaccessible", async f => {

  const r = await f.request(

    base + "/scheduler",

    {
      method: "POST",
      body: {}
    }
  );

  assert.equal(r.status, 404);
  assert.equal(f.calls.length, 0);
});

test("28 - All four management roles supported", async () => {

  for (const role of [

    "admin",
    "cashier",
    "inventory_staff",
    "graphic_designer"

  ]) {

    await fixture(

      {

        enabled: true,

        actor: { role }
      },

      async f => {

        const r = await f.request(
          base + "/availability"
        );

        assert.equal(r.status, 200);
        assert.equal(r.json.data.role, role);
      }
    );
  }
});

test("29 - Invalid service dependencies rejected", () => {

  assert.throws(

    () => createStaffSupportService({}),

    TypeError
  );

  assert.throws(

    () => createStaffInboxRouter({ express }),

    TypeError
  );
});
test("Preview history requires both an Admin session and an explicit AI preview grant", async () => {
  for (const role of ["admin","cashier","inventory_staff","graphic_designer"]) {
    for (const permit of [true,false]) {
      const service = createStaffSupportService({
        async rpc() {
          return {data:{ conversation_id:chatId, state:"ai", can_preview:permit, version:3,
            messages:[], next_before_message_id:null },error:null};
        }
      });
      const call = service.history({...actor,role},chatId);
      if (role === "admin" && permit) assert.equal((await call).canPreview,true);
      else await assert.rejects(call, {code:"SUPPORT_UNAVAILABLE"});
    }
  }
});

test("Older databases continue to serve the authorized inbox without granting previews", async () => {
  const calls = [];
  const service = createStaffSupportService({
    async rpc(name) {
      calls.push(name);
      if (calls.length === 1) return {data:null,error:{code:"PGRST202"}};
      return {data:{mode:"hybrid",conversations:[],next_after_id:null},error:null};
    }
  });
  assert.deepEqual((await service.inbox(actor)).conversations,[]);
  assert.deepEqual(calls,["jcn_support_admin_inbox_v1","jcn_support_staff_inbox_v1"]);
});
