"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");

const source = fs.readFileSync(
  path.join(
    root,
    "admin/js/jcn-admin-support-presence.js"
  ),
  "utf8"
);

async function flush() {
  await new Promise(resolve =>
    setImmediate(resolve)
  );
}

async function fixture(options = {}) {

  const sessionId =
    options.legacy ? null : "admin-session-1";

  const token =
    "header." +
    Buffer.from(
      JSON.stringify({
        role: "admin",
        presence_session_id: sessionId
      })
    ).toString("base64url") +
    ".signature";

  const storage = new Map();

  if (!options.noToken) {
    storage.set("adminToken", token);
  }

  if (options.conflictingStaff) {
    storage.set("staffToken", "different-token");
  }

  const calls = [];
  const timers = new Map();
  const events = new Map();

  let counter = 0;
  let offlineFailure =
    options.networkFailure === true;

  const window = {
    addEventListener(name, callback) {
      events.set(name, callback);
    }
  };

  const navigator = {
    onLine: options.offline !== true
  };

  const context = {

    window,
    navigator,

    document: {
      visibilityState: "visible",

      addEventListener(name, callback) {
        events.set(name, callback);
      }
    },

    localStorage: {
      getItem(key) {
        return storage.get(key) ?? null;
      },

      setItem() {
        throw new Error(
          "Storage modification forbidden"
        );
      },

      removeItem() {
        throw new Error(
          "Storage modification forbidden"
        );
      }
    },

    AbortController,

    atob: value =>
      Buffer.from(value, "base64")
        .toString("binary"),

    setTimeout,
    clearTimeout,

    setInterval(callback, delay) {

      const id = ++counter;

      timers.set(id, {
        callback,
        delay
      });

      return id;
    },

    clearInterval(id) {
      timers.delete(id);
    },

    async fetch(url, init) {

      calls.push({ url, ...init });

      if (offlineFailure) {
        throw new Error(
          "Temporary network failure"
        );
      }

      const isVerify =
        url === "/api/admin/session";

      const status = isVerify
        ? (options.verifyStatus || 200)
        : (
            url === "/api/staff/heartbeat"
              ? (options.heartbeatStatus || 200)
              : 200
          );

      return {

        status,
        ok: status >= 200 && status < 300,

        async json() {

          return {

            success: status === 200,

            user: isVerify
              ? {
                  id: "admin-1",
                  role: "admin",
                  status: "active",

                  presence_session_id:
                    options.wrongSession
                      ? "different-session"
                      : sessionId
                }
              : undefined
          };
        }
      };
    }
  };

  vm.runInNewContext(source, context);

  await flush();

  return {

    token,
    storage,
    timers,
    events,
    navigator,
    calls,

    end:
      window.JCNAdminSupportPresence.end,

    heartbeat() {

      return calls.filter(
        c => c.url === "/api/staff/heartbeat"
      );
    },

    logout() {

      return calls.filter(
        c => c.url === "/api/staff/logout"
      );
    },

    recover() {
      offlineFailure = false;
    },

    async tick() {

      for (const item of timers.values()) {
        await item.callback();
      }

      await flush();
    }
  };
}

test("01 - Missing Admin token makes no requests", async () => {

  const f = await fixture({ noToken: true });

  assert.equal(f.calls.length, 0);
  assert.equal(f.timers.size, 0);
});

test("02 - Legacy JWT leaves existing login untouched", async () => {

  const f = await fixture({ legacy: true });

  assert.equal(f.calls.length, 0);
  assert.equal(f.timers.size, 0);
  assert.equal(f.storage.get("adminToken"), f.token);
});

test("03 - Verification precedes heartbeat", async () => {

  const f = await fixture();

  assert.deepEqual(
    f.calls.map(c => c.url),
    [
      "/api/admin/session",
      "/api/staff/heartbeat"
    ]
  );

  assert.equal(
    f.heartbeat()[0].headers.Authorization,
    "Bearer " + f.token
  );

  assert.equal(f.storage.has("staffToken"), false);
});

test("04 - Invalid Admin verification stops presence", async () => {

  const f = await fixture({
    verifyStatus: 403
  });

  assert.equal(f.heartbeat().length, 0);
  assert.equal(f.timers.size, 0);
});

test("05 - Mismatched session ID is rejected", async () => {

  const f = await fixture({
    wrongSession: true
  });

  assert.equal(f.heartbeat().length, 0);
  assert.equal(f.timers.size, 0);
});

test("06 - Heartbeat repeats every 30 seconds", async () => {

  const f = await fixture();

  assert.equal(
    [...f.timers.values()][0].delay,
    30000
  );

  await f.tick();

  assert.equal(f.heartbeat().length, 2);
});

test("07 - Network failure permits retry", async () => {

  const f = await fixture({
    networkFailure: true
  });

  assert.equal(f.timers.size, 1);

  f.recover();

  await f.tick();

  assert.equal(f.heartbeat().length, 1);
});

test("08 - Reconnect starts offline session verification", async () => {

  const f = await fixture({
    offline: true
  });

  assert.equal(f.calls.length, 0);

  f.navigator.onLine = true;

  f.events.get("online")();

  await flush();

  assert.equal(f.heartbeat().length, 1);
});

test("09 - Forbidden heartbeat does not clear login", async () => {

  const f = await fixture({
    heartbeatStatus: 403
  });

  assert.equal(f.timers.size, 0);

  assert.equal(
    f.storage.get("adminToken"),
    f.token
  );
});

test("10 - Logout notification is sent once", async () => {

  const f = await fixture();

  f.end();
  f.end();

  await flush();

  assert.equal(f.logout().length, 1);
  assert.equal(f.logout()[0].keepalive, true);
  assert.equal(f.timers.size, 0);
  assert.equal(f.storage.get("adminToken"), f.token);
});

test("11 - Stale account cannot end newer session", async () => {

  const f = await fixture();

  f.storage.set("adminToken", "new-token");

  f.events.get("storage")({
    key: "adminToken"
  });

  f.end();

  await flush();

  assert.equal(f.logout().length, 0);
  assert.equal(f.timers.size, 0);

  assert.equal(
    f.storage.get("adminToken"),
    "new-token"
  );
});

test("12 - Conflicting staff session is excluded", async () => {

  const f = await fixture({
    conflictingStaff: true
  });

  assert.equal(f.calls.length, 0);
  assert.equal(f.timers.size, 0);
});

test("13 - All eleven protected Admin pages covered", () => {

  const dir = path.join(root, "admin/html");

  const pages = fs.readdirSync(dir)
    .filter(name => name.endsWith(".html"));

  let covered = 0;

  for (const name of pages) {

    const html = fs.readFileSync(
      path.join(dir, name),
      "utf8"
    );

    const regular = (
      html.match(
        /<script\b[^>]*src=["'][^"']*jcn-admin-support-presence\.js[^"']*["']/gi
      ) || []
    ).length;

    const operations = (
      html.match(
        /<script\b[^>]*src=["'][^"']*admin-operations-session\.js[^"']*["']/gi
      ) || []
    ).length;

    if (name === "admin-login.html") {

      assert.equal(regular + operations, 0);

    } else {

      assert.equal(
        regular + operations,
        1,
        name
      );

      covered++;
    }
  }

  assert.equal(covered, 11);
});

test("14 - Known logout handlers notify presence", () => {

  for (const name of [
    "announcement.js",
    "manage-staff.js",
    "manage-user.js",
    "reports.js",
    "script.js"
  ]) {

    const file = fs.readFileSync(
      path.join(root, "admin/js", name),
      "utf8"
    );

    assert.ok(
      file.includes(
        "window.JCNAdminSupportPresence?.end();"
      ),
      name
    );
  }
});