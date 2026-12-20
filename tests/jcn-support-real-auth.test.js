"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const { once } = require("node:events");
const { randomBytes } = require("node:crypto");

const express = require("express");
const jwt = require("jsonwebtoken");

const integration = require(
  "../backend/services/jcn-support-integration"
);

const SECRET = randomBytes(32).toString("hex");
const WRONG_SECRET = randomBytes(32).toString("hex");

const SESSION =
  "10000000-0000-4000-8000-000000000001";

const FOREIGN_SESSION =
  "10000000-0000-4000-8000-000000000002";

const CHAT =
  "20000000-0000-4000-8000-000000000001";

const CUSTOMER =
  "/api/customer/support/conversations/open";

const INBOX =
  "/api/staff/support/inbox";

const ROLES = [
  "admin",
  "cashier",
  "inventory_staff",
  "graphic_designer"
];

const source = fs.readFileSync(
  path.join(__dirname, "..", "server.js"),
  "utf8"
);


// CORRECTED FUNCTION EXTRACTION.
//
// Only consider standalone closing braces.
// Object endings such as }; are not accepted.
//
// Additionally compile each candidate before
// accepting it as a complete function.
//
// The full server is never executed.

function extractFunction(name) {

  const startPattern = new RegExp(
    "^async function " + name + "\\s*\\(",
    "gm"
  );

  const starts = [
    ...source.matchAll(startPattern)
  ];

  assert.equal(
    starts.length,
    1,
    "Unexpected function anchor: " + name
  );

  const remaining = source.slice(
    starts[0].index
  );

  const endings = /^}[ \t]*\r?$/gm;

  for (const ending of remaining.matchAll(endings)) {

    const candidate = remaining.slice(
      0,
      ending.index + 1
    );

    if (candidate.length > 30000) {
      break;
    }

    let compiled;

    try {

      compiled = new vm.Script(
        "(" + candidate + ")",
        {
          filename: "actual-" + name + ".js"
        }
      );

    } catch (error) {

      if (error.name !== "SyntaxError") {
        throw error;
      }

      continue;
    }

    assert.ok(
      candidate.includes("jwt.verify"),
      "JWT verification missing: " + name
    );

    assert.ok(
      candidate.includes("return next()"),
      "Authentication completion missing: " + name
    );

    return compiled;
  }

  throw new Error(
    "Complete authentication function not found: " + name
  );
}


const customerScript =
  extractFunction("verifyCustomerToken");

const staffScript =
  extractFunction("verifyStaffToken");

console.log(
  "PASS: Complete customer authentication function compiled."
);

console.log(
  "PASS: Complete staff authentication function compiled."
);


const mountBegin =
  "// JCN SMART SUPPORT API MOUNT - BEGIN";

const mountEnd =
  "// JCN SMART SUPPORT API MOUNT - END";

assert.equal(
  source.split(mountBegin).length,
  2
);

assert.equal(
  source.split(mountEnd).length,
  2
);

const begin = source.indexOf(mountBegin);
const end = source.indexOf(mountEnd);

assert.ok(begin >= 0 && end > begin);

const mountScript = new vm.Script(

  source.slice(
    begin + mountBegin.length,
    end
  ),

  {
    filename: "actual-support-mount.js"
  }
);

console.log(
  "PASS: Actual feature-gated mount compiled."
);


// Real JWT signing with synthetic secrets.

function sign(payload, options = {}) {

  return jwt.sign(

    payload,

    options.secret || SECRET,

    {
      algorithm:
        options.algorithm || "HS256",

      expiresIn:
        options.expiresIn ?? 300
    }
  );
}

function customerToken(options = {}) {

  return sign(
    {
      id: "customer-a",
      role: "customer",
      ...options.claims
    },
    options
  );
}

function staffToken(role = "admin", options = {}) {

  return sign(
    {
      id: "staff-" + role,
      role,
      presence_session_id: SESSION,
      ...options.claims
    },
    options
  );
}


async function fixture(options, callback) {

  const accountCalls = [];
  const rpcCalls = [];

  // Synthetic database client only.
  // No network or live Supabase client.

  const supabase = {

    from(table) {

      assert.ok(
        ["customer_users", "admin_users"]
          .includes(table)
      );

      let accountId;

      return {

        select() {
          return this;
        },

        eq(key, value) {

          assert.equal(key, "id");

          accountId = value;

          return this;
        },

        async maybeSingle() {

          accountCalls.push({
            table,
            id: accountId
          });

          if (options.accountError) {

            return {
              data: null,
              error: {
                message: "Synthetic private database error"
              }
            };
          }

          if (options.missingAccount) {
            return {
              data: null,
              error: null
            };
          }

          const common = {

            id: accountId,

            username: "synthetic-account",

            full_name: "Synthetic Account",

            email: "test@example.invalid",

            status:
              options.accountStatus || "active"
          };

          if (table === "customer_users") {

            return {

              error: null,

              data:

                accountId === "customer-a"
                  ? common
                  : null
            };
          }

          const role = ROLES.find(
            r => accountId === "staff-" + r
          );

          return {

            error: null,

            data: role

              ? {
                  ...common,
                  role: options.databaseRole || role
                }

              : null
          };
        }
      };
    },

    async rpc(name, args) {

      rpcCalls.push({
        name,
        args
      });

      if (
        name === "jcn_support_open_customer_v1"
      ) {

        assert.equal(
          args.p_customer_id,
          "customer-a"
        );

        return {

          error: null,

          data: {

            conversation_id: CHAT,

            state: "ai",

            category: "general",

            version: 0,

            first_answered: false,

            created_at:
              "2026-12-14T00:00:00Z"
          }
        };
      }

      if (
        name === (args.p_agent_id === "staff-admin" ? "jcn_support_admin_inbox_v1" : "jcn_support_staff_inbox_v1")
      ) {

        if (
          args.p_session_id !== SESSION ||
          options.sessionRevoked
        ) {

          return {
            data: null,
            error: null
          };
        }

        return {

          error: null,

          data: {
            mode: "hybrid",
            conversations: [],
            next_after_id: null
          }
        };
      }

      throw new Error("Unexpected RPC");
    }
  };


  const app = express();

  const environment = {};

  if (!options.noSecret) {

    environment.JWT_SECRET = SECRET;
  }

  if (!options.absentFlag) {

    environment.JCN_SMART_SUPPORT_API_ENABLED =
      options.flag ?? "true";
  }

  const context = vm.createContext({

    jwt,
    supabase,

    process: {
      env: environment
    },

    console: {
      error() {},
      log() {},
      warn() {}
    },

    app,
    express,

    require(name) {

      assert.equal(
        name,
        "./backend/services/jcn-support-integration"
      );

      return integration;
    }
  });

  // Execute previously compiled complete
  // authentication declarations.

  context.verifyCustomerToken =
    customerScript.runInContext(
      context,
      { timeout: 1000 }
    );

  context.verifyStaffToken =
    staffScript.runInContext(
      context,
      { timeout: 1000 }
    );

  assert.equal(
    typeof context.verifyCustomerToken,
    "function"
  );

  assert.equal(
    typeof context.verifyStaffToken,
    "function"
  );

  mountScript.runInContext(
    context,
    { timeout: 1000 }
  );

  assert.equal(accountCalls.length, 0);
  assert.equal(rpcCalls.length, 0);

  const server = app.listen(
    0,
    "127.0.0.1"
  );

  try {

    await once(server, "listening");

    const origin =
      "http://127.0.0.1:" +
      server.address().port;

    async function request(
      endpoint,
      token,
      input = {}
    ) {

      const headers = {};

      if (token !== null && token !== undefined) {

        headers.Authorization =
          input.rawAuthorization

            ? token

            : "Bearer " + token;
      }

      const method =
        endpoint === CUSTOMER
          ? "POST"
          : "GET";

      let body;

      if (method === "POST") {

        headers["Content-Type"] =
          "application/json";

        body = JSON.stringify(
          input.body || {}
        );
      }

      const response = await fetch(

        origin + endpoint,

        {

          method,
          headers,
          body,

          signal:
            AbortSignal.timeout(5000)
        }
      );

      const text = await response.text();

      let json = null;

      try {
        json = JSON.parse(text);
      } catch {}

      return {

        status: response.status,
        text,
        json,

        cache:
          response.headers.get("cache-control")
      };
    }

    await callback({
      request,
      accountCalls,
      rpcCalls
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

async function denied(
  f,
  endpoint,
  token,
  expected
) {

  const r = await f.request(
    endpoint,
    token
  );

  assert.equal(
    r.status,
    expected,
    r.text
  );

  assert.equal(
    f.rpcCalls.length,
    0,
    "Rejected authentication reached support RPC"
  );

  return r;
}


// 25 authentication acceptance tests.

check("01 - Absent feature flag disables actual mount", async f => {

  await denied(
    f, CUSTOMER, customerToken(), 404
  );

  assert.equal(f.accountCalls.length, 0);

}, {
  absentFlag: true
});


check("02 - Nonexact feature flag remains disabled", async f => {

  await denied(
    f, INBOX, staffToken(), 404
  );

  assert.equal(f.accountCalls.length, 0);

}, {
  flag: "TRUE"
});


check("03 - Valid signed customer JWT accepted", async f => {

  const r = await f.request(
    CUSTOMER,
    customerToken()
  );

  assert.equal(r.status, 200, r.text);

  assert.equal(
    r.json.data.conversationId,
    CHAT
  );

  assert.equal(r.cache, "no-store");

  assert.deepEqual(
    f.accountCalls,
    [{
      table: "customer_users",
      id: "customer-a"
    }]
  );

  assert.equal(
    f.rpcCalls[0].args.p_customer_id,
    "customer-a"
  );
});


check("04 - All four staff roles authenticated", async f => {

  for (const role of ROLES) {

    const r = await f.request(
      INBOX,
      staffToken(role)
    );

    assert.equal(r.status, 200, r.text);
    assert.equal(f.rpcCalls.at(-1).name, role === "admin" ? "jcn_support_admin_inbox_v1" : "jcn_support_staff_inbox_v1");

    assert.equal(
      f.rpcCalls.at(-1).args.p_agent_id,
      "staff-" + role
    );

    assert.equal(
      f.rpcCalls.at(-1).args.p_session_id,
      SESSION
    );
  }

  assert.equal(f.rpcCalls.length, 4);
});


check("05 - Missing authorization rejected", async f => {

  await denied(f, CUSTOMER, null, 401);
  await denied(f, INBOX, null, 401);

  assert.equal(f.accountCalls.length, 0);
});


check("06 - Malformed authorization rejected", async f => {

  for (const endpoint of [CUSTOMER, INBOX]) {

    const r = await f.request(

      endpoint,

      "Basic invalid",

      { rawAuthorization: true }
    );

    assert.equal(r.status, 401);
  }

  assert.equal(f.accountCalls.length, 0);
  assert.equal(f.rpcCalls.length, 0);
});


check("07 - Invalid signature rejected", async f => {

  await denied(

    f, CUSTOMER,

    customerToken({
      secret: WRONG_SECRET
    }),

    401
  );

  await denied(

    f, INBOX,

    staffToken("admin", {
      secret: WRONG_SECRET
    }),

    401
  );

  assert.equal(f.accountCalls.length, 0);
});


check("08 - Expired JWT rejected", async f => {

  await denied(

    f, CUSTOMER,

    customerToken({
      expiresIn: -60
    }),

    401
  );

  await denied(

    f, INBOX,

    staffToken("admin", {
      expiresIn: -60
    }),

    401
  );

  assert.equal(f.accountCalls.length, 0);
});


check("09 - Unsupported algorithm rejected", async f => {

  await denied(

    f, CUSTOMER,

    customerToken({
      algorithm: "HS384"
    }),

    401
  );

  await denied(

    f, INBOX,

    staffToken("admin", {
      algorithm: "HS384"
    }),

    401
  );

  assert.equal(f.accountCalls.length, 0);
});


check("10 - Customer and staff portals isolated", async f => {

  await denied(
    f, CUSTOMER, staffToken(), 403
  );

  await denied(
    f, INBOX, customerToken(), 403
  );

  assert.equal(f.accountCalls.length, 0);
});


check("11 - Missing account identity rejected", async f => {

  await denied(

    f,

    CUSTOMER,

    sign({
      role: "customer"
    }),

    403
  );

  assert.equal(f.accountCalls.length, 0);
});


check("12 - Deleted customer rejected", async f => {

  await denied(
    f, CUSTOMER, customerToken(), 401
  );

}, {
  missingAccount: true
});


check("13 - Deleted staff rejected", async f => {

  await denied(
    f, INBOX, staffToken(), 401
  );

}, {
  missingAccount: true
});


check("14 - Restricted customer rejected", async f => {

  await denied(
    f, CUSTOMER, customerToken(), 403
  );

}, {
  accountStatus: "restricted"
});


check("15 - Restricted staff rejected", async f => {

  await denied(
    f, INBOX, staffToken(), 403
  );

}, {
  accountStatus: "restricted"
});


check("16 - Changed database role invalidates staff token", async f => {

  await denied(
    f, INBOX, staffToken(), 401
  );

}, {
  databaseRole: "cashier"
});


check("17 - Database errors remain sanitized", async f => {

  for (const [endpoint, token] of [

    [CUSTOMER, customerToken()],

    [INBOX, staffToken()]

  ]) {

    const r = await denied(
      f, endpoint, token, 503
    );

    assert.ok(
      !r.text.includes(
        "Synthetic private database error"
      )
    );
  }

}, {
  accountError: true
});


check("18 - Missing JWT secret fails closed", async f => {

  await denied(
    f, CUSTOMER, customerToken(), 500
  );

  await denied(
    f, INBOX, staffToken(), 500
  );

  assert.equal(f.accountCalls.length, 0);

}, {
  noSecret: true
});


check("19 - Missing staff presence session rejected", async f => {

  const r = await denied(

    f,

    INBOX,

    sign({
      id: "staff-admin",
      role: "admin"
    }),

    409
  );

  assert.equal(
    r.json.code,
    "SESSION_REQUIRED"
  );
});


check("20 - Invalid presence session rejected before RPC", async f => {

  await denied(

    f,

    INBOX,

    staffToken("admin", {
      claims: {
        presence_session_id: "invalid"
      }
    }),

    409
  );
});


check("21 - Foreign session rejected by database contract", async f => {

  const r = await f.request(

    INBOX,

    staffToken("admin", {
      claims: {
        presence_session_id: FOREIGN_SESSION
      }
    })
  );

  assert.equal(r.status, 409);

  assert.equal(
    r.json.code,
    "SESSION_REQUIRED"
  );

  assert.equal(f.rpcCalls.length, 1);

  assert.equal(
    f.rpcCalls[0].args.p_session_id,
    FOREIGN_SESSION
  );
});


check("22 - Revoked staff session rejected", async f => {

  const r = await f.request(
    INBOX,
    staffToken()
  );

  assert.equal(r.status, 409);

  assert.equal(
    r.json.code,
    "SESSION_REQUIRED"
  );

  assert.equal(f.rpcCalls.length, 1);

}, {
  sessionRevoked: true
});


check("23 - Customer body identity spoofing blocked", async f => {

  const r = await f.request(

    CUSTOMER,

    customerToken(),

    {
      body: {
        customerId: "another-customer"
      }
    }
  );

  assert.equal(r.status, 400);
  assert.equal(f.accountCalls.length, 1);
  assert.equal(f.rpcCalls.length, 0);
});


check("24 - Tampered JWT payload rejected", async f => {

  const parts =
    customerToken().split(".");

  const payload = JSON.parse(

    Buffer.from(
      parts[1],
      "base64url"
    ).toString("utf8")
  );

  payload.id = "another-customer";

  parts[1] = Buffer.from(
    JSON.stringify(payload)
  ).toString("base64url");

  await denied(

    f,

    CUSTOMER,

    parts.join("."),

    401
  );

  assert.equal(f.accountCalls.length, 0);
});


check("25 - Database-derived staff permissions remain authoritative", async f => {

  const r = await f.request(
    INBOX,
    staffToken()
  );

  assert.equal(r.status, 200, r.text);

  assert.equal(
    f.rpcCalls[0].args.p_agent_id,
    "staff-admin"
  );

}, {
  databaseRole: "ADMIN",
  accountStatus: "ACTIVE"
});