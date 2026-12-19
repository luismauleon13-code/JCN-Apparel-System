"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const portal = require(
  "../shared/js/jcn-smart-support-portal"
);

const { createPresence } = require(
  "../shared/js/jcn-smart-support-page-presence"
);

const SESSION =
  "10000000-0000-4000-8000-000000000001";

const ROLES = [

  "admin",

  "cashier",

  "inventory_staff",

  "graphic_designer"
];

function token(role, overrides = {}) {

  const payload = Buffer.from(

    JSON.stringify({

      role,

      presence_session_id: SESSION,

      exp: Math.floor(Date.now() / 1000) + 3600,

      ...overrides
    })

  ).toString("base64url");

  // Synthetic navigation hint only.
  // This is not a signed production token.

  return "header." + payload + ".signature";
}

function storage(admin, staff) {

  return {

    getItem(key) {

      return {

        adminToken: admin ?? null,

        staffToken: staff ?? null

      }[key] ?? null;
    }
  };
}

function location(overrides = {}) {

  return {

    protocol: "http:",

    hostname: "localhost",

    port: "5000",

    search: "?jcnSmartSupport=1",

    ...overrides
  };
}

test("01 - Preview requires explicit local same-origin server opt-in", () => {

  assert.equal(
    portal.localPreview(location()),
    true
  );

  assert.equal(

    portal.localPreview(
      location({ hostname: "127.0.0.1" })
    ),

    true
  );

  assert.equal(
    portal.localPreview(location({ port: "5500" })),
    true
  );

  assert.equal(
    portal.localPreview(location({
      hostname: "127.0.0.1",
      port: "5500"
    })),
    true
  );

  for (const overrides of [

    { hostname: "production.example" },

    { port: "5501" },

    { port: "3000" },

    { port: "5500", search: "" },

    { port: "5500", hostname: "production.example" },

    { protocol: "file:" },

    { search: "" },

    { search: "?jcnSmartSupport=0" }

  ]) {

    assert.equal(

      portal.localPreview(
        location(overrides)
      ),

      false
    );
  }
});

test("02 - Admin and three staff roles select their own sessions", () => {

  for (const role of ROLES) {

    const value = token(role);

    const result = portal.readSession(

      role === "admin"
        ? storage(value, value)
        : storage(null, value),

      role === "admin"
        ? "admin"
        : "staff",

      role
    );

    assert.deepEqual(result, {
      role,
      token: value
    });
  }
});

test("03 - Conflicting management tokens rejected", () => {

  assert.equal(

    portal.readSession(

      storage(token("admin"), token("cashier")),

      "admin"
    ),

    null
  );
});

test("04 - Missing, malformed and expired session hints rejected", () => {

  for (const value of [

    null,

    "invalid-token",

    token("admin", {
      presence_session_id: null
    }),

    token("admin", {
      exp: 1
    })

  ]) {

    assert.equal(

      portal.readSession(
        storage(value, value),
        "admin"
      ),

      null
    );
  }
});

test("05 - Portal role mismatch rejected", () => {

  assert.equal(

    portal.readSession(
      storage(null, token("admin")),
      "staff"
    ),

    null
  );

  assert.equal(

    portal.readSession(

      storage(null, token("cashier")),

      "staff",

      "inventory_staff"
    ),

    null
  );
});

test("06 - Only administrator navigation contains settings", () => {

  for (const role of ROLES) {

    const links = portal.links(role);

    assert.equal(

      Boolean(links.settings),

      role === "admin"
    );

    assert.ok(
      links.dashboard.includes("jcnSmartSupport=1")
    );

    assert.ok(
      links.back.includes("jcnSmartSupport=1")
    );
  }
});

function navigationFixture(role, overrides = {}) {

  function element() {

    return {

      children: [],

      style: {},

      setAttribute() {},

      append(value) {
        this.children.push(value);
      },

      prepend(value) {
        this.children.unshift(value);
      }
    };
  }

  const body = element();

  const sidebar = element();

  const value = token(role);

  const doc = {

    body,

    createElement: element,

    getElementById(id) {

      return [...sidebar.children, ...body.children]
        .find(item => item.id === id) || null;
    },

    querySelector() {

      return overrides.noSidebar
        ? null
        : sidebar;
    }
  };

  return {

    doc,

    sidebar,

    body,

    options: {

      doc,

      location: location(
        overrides.location || {}
      ),

      storage: role === "admin"

        ? storage(value, value)

        : storage(null, value)
    }
  };
}

test("07 - Admin links added once to existing sidebar", () => {

  const f = navigationFixture("admin");

  assert.equal(

    portal.installNavigation("admin", f.options),

    true
  );

  assert.equal(
    f.sidebar.children[0].children.length,
    2
  );

  assert.equal(

    portal.installNavigation("admin", f.options),

    false
  );
});

test("08 - Staff navigation has safe standalone fallback", () => {

  const f = navigationFixture(
    "cashier",
    { noSidebar: true }
  );

  assert.equal(

    portal.installNavigation("cashier", f.options),

    true
  );

  assert.equal(
    f.body.children[0].children.length,
    1
  );
});

test("09 - Production navigation remains unchanged", () => {

  const f = navigationFixture("admin", {

    location: {
      hostname: "production.example"
    }
  });

  assert.equal(

    portal.installNavigation("admin", f.options),

    false
  );

  assert.equal(f.sidebar.children.length, 0);
  assert.equal(f.body.children.length, 0);
});

function presenceFixture(options = {}) {

  let currentToken = "synthetic-token";

  let ready = 0;

  const calls = [];
  const ends = [];
  const statuses = [];

  const presence = createPresence({

    readToken: () => currentToken,

    onReady() {
      ready++;
    },

    onEnd(reason) {
      ends.push(reason);
    },

    onStatus(code) {
      statuses.push(code);
    },

    async fetchImpl(url, init) {

      calls.push({
        url,
        init
      });

      if (options.wait) {
        await options.wait;
      }

      if (options.networkError) {
        throw new Error("Private network error");
      }

      const status = options.status || 200;

      return {

        status,

        ok: status === 200,

        async json() {

          return {

            success:
              options.success !== false
          };
        }
      };
    }
  });

  return {

    presence,

    calls,

    ends,

    statuses,

    ready: () => ready,

    changeToken(value) {

      currentToken = value;
    }
  };
}

test("10 - No heartbeat or private UI initialization before start", () => {

  const f = presenceFixture();

  assert.equal(f.calls.length, 0);
  assert.equal(f.ready(), 0);

  f.presence.stop();
});

test("11 - Successful authenticated heartbeat enables page", async () => {

  const f = presenceFixture();

  try {

    assert.equal(
      await f.presence.start(),
      true
    );

    assert.equal(f.ready(), 1);

    assert.equal(

      f.calls[0].url,

      "/api/staff/heartbeat"
    );

    assert.equal(
      f.calls[0].init.method,
      "POST"
    );

    assert.equal(

      f.calls[0].init.headers.Authorization,

      "Bearer synthetic-token"
    );

    assert.equal(
      f.statuses.at(-1),
      "ONLINE"
    );

    assert.ok(

      !JSON.stringify(f.presence.snapshot())
        .includes("synthetic-token")
    );

  } finally {

    f.presence.stop();
  }
});

test("12 - Missing presence token fails before HTTP", () => {

  assert.throws(

    () => createPresence({

      readToken: () => null,

      fetchImpl: async () => {}

    }),

    /SESSION_REQUIRED/
  );
});

test("13 - Denied heartbeat ends session without mounting UI", async () => {

  for (const status of [401, 403, 409]) {

    const f = presenceFixture({ status });

    assert.equal(
      await f.presence.start(),
      false
    );

    assert.equal(f.ready(), 0);

    assert.equal(
      f.presence.snapshot().ended,
      true
    );

    assert.deepEqual(
      f.ends,
      ["SESSION_REQUIRED"]
    );
  }
});

test("14 - Temporary network error leaves safe retry scheduled", async () => {

  const f = presenceFixture({
    networkError: true
  });

  try {

    assert.equal(
      await f.presence.start(),
      false
    );

    assert.equal(f.ready(), 0);

    assert.equal(
      f.presence.snapshot().running,
      true
    );

    assert.equal(
      f.statuses.at(-1),
      "RECONNECTING"
    );

  } finally {

    f.presence.stop();
  }
});

test("15 - Unsuccessful response cannot authorize page initialization", async () => {

  const f = presenceFixture({
    success: false
  });

  try {

    assert.equal(
      await f.presence.start(),
      false
    );

    assert.equal(f.ready(), 0);

  } finally {

    f.presence.stop();
  }
});

test("16 - Concurrent heartbeat startup blocked", async () => {

  let release;

  const f = presenceFixture({

    wait: new Promise(resolve => {
      release = resolve;
    })
  });

  const first = f.presence.start();

  try {

    assert.equal(
      await f.presence.start(),
      false
    );

    assert.equal(f.calls.length, 1);

  } finally {

    release();

    await first;

    f.presence.stop();
  }
});

test("17 - Account change during heartbeat prevents stale UI mount", async () => {

  let release;

  const f = presenceFixture({

    wait: new Promise(resolve => {
      release = resolve;
    })
  });

  const first = f.presence.start();

  f.changeToken("another-session");

  release();

  assert.equal(await first, false);

  assert.equal(f.ready(), 0);

  assert.deepEqual(

    f.ends,

    ["SESSION_CHANGED"]
  );
});

test("18 - Page closure aborts heartbeat without logging staff out", async () => {

  let release;

  const f = presenceFixture({

    wait: new Promise(resolve => {
      release = resolve;
    })
  });

  const first = f.presence.start();

  f.presence.stop("PAGE_CLOSED");

  assert.equal(
    f.calls[0].init.signal.aborted,
    true
  );

  release();

  await first;

  assert.equal(f.ready(), 0);
  assert.equal(f.calls.length, 1);

  assert.ok(

    !f.calls.some(
      call => call.url.includes("/logout")
    )
  );
});

test("19 - All four actual management pages have one navigation hook", () => {

  const pages = {

    "admin/html/admin-dashboard.html":
      "admin",

    "Cashier/html/cashier-dashboard.html":
      "cashier",

    "Inventory/html/inventory-product.html":
      "inventory_staff",

    "graphic-designer/html/designer-dashboard.html":
      "graphic_designer"
  };

  for (const [file, role] of Object.entries(pages)) {

    const source = fs.readFileSync(
      file,
      "utf8"
    );

    assert.equal(

      source.split(
        "JCN SUPPORT PORTAL INTEGRATION"
      ).length,

      2
    );

    assert.ok(

      source.includes(

        'src="../../shared/js/jcn-smart-support-portal.js" data-jcn-role="' +

        role + '"'
      )
    );
  }
});

test("20 - Both support pages use shared presence bootstrap", () => {
  for (const view of ["staff", "settings"]) {
    const source = fs.readFileSync("shared/jcn-smart-support-" + view + ".html", "utf8");
    const scripts = [...source.matchAll(/<script\b[^>]*\bsrc="js\/jcn-smart-support-page-presence\.js(?:\?v=[a-z0-9_-]+)?"[^>]*>/gi)];
    assert.equal(scripts.length, 1);
    assert.ok(scripts[0][0].includes('data-jcn-view="' + view + '"'));

    assert.equal(

      source.split(
        "JCN SUPPORT PORTAL INTEGRATION"
      ).length,

      2
    );
  }
});