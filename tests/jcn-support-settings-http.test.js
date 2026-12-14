"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { once } = require("node:events");
const fs = require("node:fs");
const vm = require("node:vm");

const settingsModule = require(
  "../backend/routes/jcn-smart-support-settings"
);

const { createSettingsRouter } = settingsModule;

const { createClient } = require(
  "../shared/js/jcn-smart-support-settings"
);

const PATH = "/api/admin/support/settings";

const SESSION =
  "10000000-0000-4000-8000-000000000001";

const actor = {

  id: "admin-a",

  role: "admin",

  status: "active",

  presence_session_id: SESSION
};

const update = {

  expectedVersion: 0,

  enabled: true,

  mode: "hybrid",

  handoverSeconds: 60,

  heartbeatSeconds: 90
};

function initial() {

  return {

    outcome: "OK",

    enabled: false,

    mode: "hybrid",

    handover_timeout_seconds: 60,

    heartbeat_timeout_seconds: 90,

    settings_version: 0,

    updated_at: "2026-12-14T00:00:00Z",

    updated_by: null
  };
}

async function fixture(options, callback) {

  const calls = [];

  let current = initial();

  const app = express();

  app.use(createSettingsRouter({

    express,

    enabled: options.enabled !== false,

    verifyStaffToken(req, res, next) {

      if (req.headers.authorization !== "Bearer admin-token") {

        return res.status(401).json({
          success: false
        });
      }

      req.staff = {
        ...actor,
        ...options.actor
      };

      next();
    },

    supabase: {

      async rpc(name, args) {

        calls.push({ name, args });

        if (options.databaseError) {

          return {

            data: null,

            error: {
              message: "Private synthetic database error"
            }
          };
        }

        if (options.denied) {

          return {
            data: null,
            error: null
          };
        }

        if (args.p_expected_version !== null) {

          if (args.p_expected_version !== current.settings_version) {

            return {

              error: null,

              data: {
                outcome: "STATE_CONFLICT"
              }
            };
          }

          current = {

            ...current,

            enabled: args.p_enabled,

            mode: args.p_mode,

            handover_timeout_seconds:
              args.p_handover_seconds,

            heartbeat_timeout_seconds:
              args.p_heartbeat_seconds,

            settings_version:
              current.settings_version + 1,

            updated_by: args.p_admin_id
          };
        }

        return {

          error: null,

          data: {

            ...current,

            internal_secret: "private-token",

            ...options.response
          }
        };
      }
    }
  }));

  app.get("/api/existing", (req, res) => {
    res.json({ success: true });
  });

  const server = app.listen(0, "127.0.0.1");

  try {

    await once(server, "listening");

    const origin =
      "http://127.0.0.1:" + server.address().port;

    async function request(input = {}) {

      const headers = {};

      if (input.token !== null) {

        headers.Authorization =
          "Bearer " + (input.token || "admin-token");
      }

      let body;

      if (input.body !== undefined) {

        headers["Content-Type"] = "application/json";

        body = JSON.stringify(input.body);

      } else if (input.raw !== undefined) {

        headers["Content-Type"] = "application/json";

        body = input.raw;
      }

      const response = await fetch(

        origin + (input.path || PATH),

        {

          method: input.method || "GET",

          headers,

          body,

          signal: AbortSignal.timeout(5000)
        }
      );

      const text = await response.text();

      return {

        status: response.status,

        cache: response.headers.get("cache-control"),

        text,

        json: JSON.parse(text)
      };
    }

    await callback({
      calls,
      request,
      origin
    });

  } finally {

    await new Promise(resolve => {

      server.close(resolve);

      server.closeAllConnections?.();
    });
  }
}

function check(name, callback, options = {}) {
  test(name, () => fixture(options, callback));
}

check("01 - Settings API flag disabled", async f => {

  const r = await f.request();

  assert.equal(r.status, 404);
  assert.equal(f.calls.length, 0);

  assert.equal(
    (await f.request({ path: "/api/existing" })).status,
    200
  );

}, { enabled: false });

check("02 - Settings readable while database master switch is off", async f => {

  const r = await f.request();

  assert.equal(r.status, 200);
  assert.equal(r.json.data.enabled, false);
  assert.equal(r.cache, "no-store");

  assert.deepEqual(f.calls[0], {

    name: "jcn_support_admin_settings_v1",

    args: {

      p_admin_id: actor.id,

      p_session_id: SESSION,

      p_expected_version: null,

      p_enabled: null,

      p_mode: null,

      p_handover_seconds: null,

      p_heartbeat_seconds: null
    }
  });
});

check("03 - Missing and foreign tokens rejected", async f => {

  for (const token of [null, "customer-token"]) {

    const r = await f.request({ token });

    assert.equal(r.status, 401);
  }

  assert.equal(f.calls.length, 0);
});

test("04 - Non-admin roles denied both read and update", async () => {

  for (const role of [
    "cashier",
    "inventory_staff",
    "graphic_designer"
  ]) {

    await fixture({ actor: { role } }, async f => {

      assert.equal(
        (await f.request()).status,
        403
      );

      assert.equal(

        (await f.request({
          method: "PATCH",
          body: update
        })).status,

        403
      );

      assert.equal(f.calls.length, 0);
    });
  }
});

check("05 - Restricted administrator rejected", async f => {

  assert.equal((await f.request()).status, 403);
  assert.equal(f.calls.length, 0);

}, { actor: { status: "restricted" } });

check("06 - Missing presence session rejected", async f => {

  const r = await f.request();

  assert.equal(r.status, 409);
  assert.equal(r.json.code, "SESSION_REQUIRED");
  assert.equal(f.calls.length, 0);

}, { actor: { presence_session_id: null } });

check("07 - All modes and master switch reach authorized RPC", async f => {

  let expectedVersion = 0;

  for (const mode of [

    "hybrid",
    "ai_only",
    "human_only",
    "manual_takeover"

  ]) {

    const r = await f.request({

      method: "PATCH",

      body: {

        ...update,

        mode,

        expectedVersion
      }
    });

    expectedVersion++;

    assert.equal(r.status, 200);
    assert.equal(r.json.data.mode, mode);
    assert.equal(r.json.data.settingsVersion, expectedVersion);
  }

  const off = await f.request({

    method: "PATCH",

    body: {

      ...update,

      expectedVersion,

      enabled: false
    }
  });

  assert.equal(off.json.data.enabled, false);

  assert.equal(
    (await f.request()).json.data.enabled,
    false
  );
});

check("08 - Stale settings version produces conflict", async f => {

  assert.equal(

    (await f.request({

      method: "PATCH",
      body: update

    })).status,

    200
  );

  const stale = await f.request({

    method: "PATCH",

    body: {
      ...update,
      mode: "ai_only"
    }
  });

  assert.equal(stale.status, 409);
  assert.equal(stale.json.code, "STATE_CONFLICT");

  assert.equal(
    (await f.request()).json.data.mode,
    "hybrid"
  );
});

check("09 - Invalid settings and forged identity fields blocked", async f => {

  for (const body of [

    { ...update, mode: "unknown" },

    { ...update, enabled: "true" },

    { ...update, heartbeatSeconds: 59 },

    { ...update, heartbeatSeconds: 601 },

    { ...update, handoverSeconds: 14 },

    { ...update, handoverSeconds: 301 },

    { ...update, expectedVersion: -1 },

    { ...update, adminId: "another-admin" },

    { ...update, sessionId: SESSION },

    { enabled: true }

  ]) {

    const r = await f.request({

      method: "PATCH",

      body
    });

    assert.equal(r.status, 400);
  }

  assert.equal(f.calls.length, 0);
});

check("10 - Invalid JSON and oversized request rejected", async f => {

  const bad = await f.request({

    method: "PATCH",

    raw: '{"enabled":'
  });

  assert.equal(bad.status, 400);

  const large = await f.request({

    method: "PATCH",

    body: {
      ...update,
      mode: "x".repeat(5000)
    }
  });

  assert.equal(large.status, 413);
  assert.equal(f.calls.length, 0);
});

check("11 - Database session denial remains generic", async f => {

  const r = await f.request();

  assert.equal(r.status, 409);
  assert.equal(r.json.code, "SESSION_REQUIRED");

}, { denied: true });

check("12 - Database failures and private fields sanitized", async f => {

  const r = await f.request();

  assert.equal(r.status, 503);

  assert.ok(
    !r.text.includes("Private synthetic")
  );

}, { databaseError: true });

check("13 - Successful response excludes internal database fields", async f => {

  const r = await f.request();

  assert.equal(r.status, 200);

  assert.ok(
    !r.text.includes("private-token")
  );
});

check("14 - Unexpected query and malformed database response rejected", async f => {

  assert.equal(

    (await f.request({
      path: PATH + "?adminId=foreign"
    })).status,

    400
  );

  assert.equal(
    (await f.request()).status,
    503
  );

}, { response: { settings_version: -1 } });

check("15 - Browser controller loads and saves through real HTTP router", async f => {

  const client = createClient({

    readToken: () => "admin-token",

    fetchImpl: (url, options) =>
      fetch(f.origin + url, options)
  });

  try {

    await client.load();

    const saved = await client.save({

      enabled: true,

      mode: "human_only",

      handoverSeconds: 90,

      heartbeatSeconds: 120
    });

    assert.equal(saved.settingsVersion, 1);

    assert.equal(saved.mode, "human_only");

    assert.ok(

      !JSON.stringify(client.snapshot())
        .includes("admin-token")
    );

  } finally {
    client.dispose();
  }
});

check("16 - Browser conflict requires reload without automatic overwrite", async f => {

  const client = createClient({

    readToken: () => "admin-token",

    fetchImpl: (url, options) =>
      fetch(f.origin + url, options)
  });

  try {

    await client.load();

    await f.request({

      method: "PATCH",

      body: update
    });

    const input = {

      enabled: true,

      mode: "ai_only",

      handoverSeconds: 60,

      heartbeatSeconds: 90
    };

    await assert.rejects(

      () => client.save(input),

      /STATE_CONFLICT/
    );

    assert.equal(
      client.snapshot().reloadRequired,
      true
    );

    const count = f.calls.length;

    await assert.rejects(

      () => client.save(input),

      /RELOAD_REQUIRED/
    );

    assert.equal(f.calls.length, count);

    await client.load();

    assert.equal(
      client.snapshot().reloadRequired,
      false
    );

    const saved = await client.save(input);

    assert.equal(saved.settingsVersion, 2);

  } finally {
    client.dispose();
  }
});

check("17 - Changed admin token invalidates browser settings", async f => {

  let token = "admin-token";

  const client = createClient({

    readToken: () => token,

    fetchImpl: (url, options) =>
      fetch(f.origin + url, options)
  });

  await client.load();

  token = "other-token";

  const snapshot = client.snapshot();

  assert.equal(snapshot.disposed, true);
  assert.equal(snapshot.settings, null);
});

test("18 - Actual server settings mount requires exact API flag", () => {

  const source = fs.readFileSync(
    "server.js",
    "utf8"
  );

  const begin =
    "// JCN SMART SUPPORT SETTINGS MOUNT - BEGIN";

  const end =
    "// JCN SMART SUPPORT SETTINGS MOUNT - END";

  assert.equal(source.split(begin).length, 2);
  assert.equal(source.split(end).length, 2);

  const block = source.slice(
    source.indexOf(begin) + begin.length,
    source.indexOf(end)
  );

  const script = new vm.Script(block);

  for (const flag of [undefined, "false", "TRUE", "true"]) {

    let mounts = 0;
    let rpcCalls = 0;

    script.runInNewContext({

      express,

      process: {
        env: {
          JCN_SMART_SUPPORT_API_ENABLED: flag
        }
      },

      app: {
        use() {
          mounts++;
        }
      },

      supabase: {
        async rpc() {
          rpcCalls++;
        }
      },

      verifyStaffToken() {},

      require(name) {

        assert.equal(

          name,

          "./backend/routes/jcn-smart-support-settings"
        );

        return settingsModule;
      }

    }, { timeout: 1000 });

    assert.equal(
      mounts,
      flag === "true" ? 1 : 0
    );

    assert.equal(rpcCalls, 0);
  }
});