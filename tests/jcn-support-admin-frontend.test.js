"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(
  path.join(
    __dirname,
    "../admin/js/admin-operations-session.js"
  ),
  "utf8"
);

function jwtHint(presence = true) {

  const payload = Buffer.from(
    JSON.stringify({
      role: "admin",
      presence_session_id:
        presence ? "test-session-id" : null
    })
  ).toString("base64url");

  return "header." + payload + ".signature";
}

function response(status, data = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    async json() {
      return data;
    }
  };
}

async function flush() {
  await new Promise(resolve =>
    setImmediate(resolve)
  );
}

async function fixture(options = {}) {

  const token = jwtHint(
    options.presence !== false
  );

  const storage = new Map([
    ["adminToken", token]
  ]);

  const events = new Map();
  const timers = new Map();
  const calls = [];
  const redirects = [];

  let timerId = 0;
  let heartbeatStatus =
    options.heartbeatStatus || 200;

  let failNetwork =
    options.failNetwork === true;

  const localStorage = {
    getItem(key) {
      return storage.get(key) ?? null;
    },

    setItem(key, value) {
      storage.set(key, String(value));
    },

    removeItem(key) {
      storage.delete(key);
    }
  };

  const window = {
    location: {
      replace(value) {
        redirects.push(value);
      }
    },

    addEventListener(name, callback) {
      events.set(name, callback);
    }
  };

  const document = {
    documentElement: {
      dataset: {}
    },

    visibilityState: "visible",

    addEventListener(name, callback) {
      events.set(name, callback);
    }
  };

  const navigator = {
    onLine: true
  };

  const sandbox = {

    window,
    document,
    navigator,
    localStorage,
    AbortSignal,
    AbortController,

    atob: value =>
      Buffer.from(
        value,
        "base64"
      ).toString("binary"),

    setTimeout,
    clearTimeout,

    setInterval(callback, delay) {

      const id = ++timerId;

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

      calls.push({
        url,
        ...init
      });

      if (url === "/api/admin/session") {

        return response(
          options.verifyStatus || 200,
          {
            success: true,
            user: {
              id: "admin-1",
              username: "admin",
              role: "admin",
              status: "active"
            }
          }
        );
      }

      if (url === "/api/staff/heartbeat") {

        if (failNetwork) {
          throw new Error(
            "Temporary connection failure"
          );
        }

        return response(
          heartbeatStatus,
          {
            success: heartbeatStatus === 200
          }
        );
      }

      if (url === "/api/staff/logout") {
        return response(200, {
          success: true
        });
      }

      throw new Error(
        "Unexpected API request"
      );
    }
  };

  vm.runInNewContext(source, sandbox);

  await window.JCNAdminOperations.ready;
  await flush();

  return {

    token,
    storage,
    events,
    timers,
    calls,
    redirects,
    navigator,

    logout:
      window.JCNAdminOperations.logout,

    heartbeatCalls() {
      return calls.filter(
        c => c.url === "/api/staff/heartbeat"
      );
    },

    logoutCalls() {
      return calls.filter(
        c => c.url === "/api/staff/logout"
      );
    },

    recoverNetwork() {
      failNetwork = false;
    },

    setHeartbeatStatus(status) {
      heartbeatStatus = status;
    },

    async tick() {

      for (const timer of timers.values()) {
        await timer.callback();
      }

      await flush();
    }
  };
}

test("01 - Legacy Admin JWT does not start heartbeat", async () => {

  const f = await fixture({
    presence: false
  });

  assert.equal(f.heartbeatCalls().length, 0);
  assert.equal(f.timers.size, 0);
  assert.equal(f.redirects.length, 0);
});

test("02 - Verified Admin starts immediate heartbeat", async () => {

  const f = await fixture();

  assert.equal(f.heartbeatCalls().length, 1);

  assert.equal(
    f.heartbeatCalls()[0].headers.Authorization,
    "Bearer " + f.token
  );
});

test("03 - Heartbeat interval is 30 seconds", async () => {

  const f = await fixture();

  assert.equal(f.timers.size, 1);

  assert.equal(
    [...f.timers.values()][0].delay,
    30000
  );

  await f.tick();

  assert.equal(
    f.heartbeatCalls().length,
    2
  );
});

test("04 - Internet reconnection triggers heartbeat", async () => {

  const f = await fixture();

  f.navigator.onLine = false;

  await f.tick();

  assert.equal(
    f.heartbeatCalls().length,
    1
  );

  f.navigator.onLine = true;

  f.events.get("online")();

  await flush();

  assert.equal(
    f.heartbeatCalls().length,
    2
  );
});

test("05 - Forbidden heartbeat preserves Admin login", async () => {

  const f = await fixture({
    heartbeatStatus: 403
  });

  assert.equal(f.timers.size, 0);

  assert.equal(
    f.storage.get("adminToken"),
    f.token
  );

  assert.equal(f.redirects.length, 0);
});

test("06 - Network failure permits heartbeat retry", async () => {

  const f = await fixture({
    failNetwork: true
  });

  assert.equal(f.timers.size, 1);

  f.recoverNetwork();

  await f.tick();

  assert.equal(
    f.heartbeatCalls().length,
    2
  );

  assert.equal(f.redirects.length, 0);
});

test("07 - Admin logout notifies presence endpoint", async () => {

  const f = await fixture();

  f.logout();

  await flush();

  assert.equal(f.logoutCalls().length, 1);

  assert.equal(
    f.logoutCalls()[0].keepalive,
    true
  );

  assert.equal(
    f.logoutCalls()[0].headers.Authorization,
    "Bearer " + f.token
  );

  assert.equal(f.timers.size, 0);
  assert.equal(f.storage.has("adminToken"), false);
});

test("08 - Changed account stops old heartbeat", async () => {

  const f = await fixture();

  f.storage.set(
    "adminToken",
    "new-admin-token"
  );

  await f.tick();

  assert.equal(f.timers.size, 0);

  assert.equal(
    f.heartbeatCalls().length,
    1
  );

  assert.equal(
    f.storage.get("adminToken"),
    "new-admin-token"
  );
});

test("09 - Failed Admin verification never starts presence", async () => {

  const f = await fixture({
    verifyStatus: 401
  });

  assert.equal(f.heartbeatCalls().length, 0);
  assert.equal(f.timers.size, 0);
  assert.equal(f.redirects.length, 1);
});

test("10 - Missing or expired presence preserves Admin login", async () => {

  for (const status of [401, 409]) {

    const f = await fixture({
      heartbeatStatus: status
    });

    assert.equal(f.timers.size, 0);

    assert.equal(
      f.storage.get("adminToken"),
      f.token
    );

    assert.equal(f.redirects.length, 0);
  }
});

test("11 - Old logout cannot clear a newer account", async () => {

  const f = await fixture();

  f.storage.set(
    "adminToken",
    "new-admin-token"
  );

  f.logout();

  await flush();

  assert.equal(f.logoutCalls().length, 0);

  assert.equal(
    f.storage.get("adminToken"),
    "new-admin-token"
  );

  assert.equal(f.timers.size, 0);
});

test("12 - Legacy Admin logout remains unchanged", async () => {

  const f = await fixture({
    presence: false
  });

  f.logout();

  await flush();

  assert.equal(f.logoutCalls().length, 0);
  assert.equal(f.storage.has("adminToken"), false);
  assert.equal(f.redirects.length, 1);
});