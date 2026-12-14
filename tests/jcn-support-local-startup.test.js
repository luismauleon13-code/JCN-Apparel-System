"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const http = require("node:http");
const fs = require("node:fs");
const vm = require("node:vm");

const startup = require(
  "../backend/services/jcn-support-local-startup"
);

const {
  localOrigin,
  isolatedDatabaseAllowed,
  startupAllowed,
  attachLocalSupportStartup
} = startup;

const ORIGIN = "http://127.0.0.1:54321";

function environment(overrides = {}) {

  return {

    NODE_ENV: "development",

    JCN_SMART_SUPPORT_API_ENABLED: "true",

    JCN_SMART_SUPPORT_RUNTIME_ENABLED: "true",

    JCN_SMART_SUPPORT_LOCAL_SCHEDULER_ENABLED: "true",

    JCN_SMART_SUPPORT_ISOLATED_DB_ORIGIN: ORIGIN,

    SUPABASE_URL: ORIGIN,

    ...overrides
  };
}

function database(url = ORIGIN) {

  return {

    supabaseUrl: url,

    rpc() {
      throw new Error(
        "Unexpected actual database operation"
      );
    }
  };
}

function fixture(options = {}) {

  const env = options.env || environment();

  const supabase = options.supabase || database();

  const events = [];

  const signalTarget = new EventEmitter();

  let starts = 0;
  let stops = 0;
  let runs = 0;
  let closes = 0;

  let running = false;
  let run;

  let host = options.host || "127.0.0.1";

  const server = new EventEmitter();

  server.listening = false;

  server.address = () => server.listening
    ? { address: host, port: 5000 }
    : null;

  server.close = callback => {

    closes++;

    server.listening = false;

    server.emit("close");

    callback?.();
  };

  const control = attachLocalSupportStartup({

    server,

    env,

    supabase,

    signalTarget,

    runtime: options.runtime || {

      enabled: true,

      async runOnce() {

        runs++;

        return {
          privateToken: "synthetic-secret"
        };
      }
    },

    createRunner(config) {

      run = config.runOnce;

      return {

        start() {

          starts++;

          running = true;

          return true;
        },

        async stop() {

          stops++;

          running = false;

          if (options.drain) {

            await options.drain;
          }
        },

        snapshot() {

          return { running };
        }
      };
    },

    onEvent: event => events.push(event)
  });

  return {

    env,
    server,
    supabase,
    signalTarget,
    control,
    events,

    listen() {

      server.listening = true;

      server.emit("listening");
    },

    setHost(value) {
      host = value;
    },

    run: () => run(),

    counts: () => ({
      starts,
      stops,
      runs,
      closes
    })
  };
}


test("01 - Only explicit loopback database origins accepted", () => {

  assert.equal(localOrigin(ORIGIN), ORIGIN);

  assert.equal(
    localOrigin(ORIGIN + "/"),
    ORIGIN
  );

  assert.equal(
    localOrigin("http://[::1]:54321"),
    "http://[::1]:54321"
  );

  for (const value of [

    null,

    "",

    "https://example.supabase.co",

    "http://localhost:54321",

    "http://127.0.0.1",

    "http://127.0.0.2:54321",

    "http://127.0.0.1:54321/rest/v1",

    "http://127.0.0.1:54321?redirect=remote",

    "http://127.0.0.1:54321#fragment",

    "http://user@127.0.0.1:54321",

    "http://127.0.0.1:99999"

  ]) {

    assert.equal(localOrigin(value), null);
  }
});


test("02 - Configured and actual isolated database origins must match", () => {

  assert.equal(

    isolatedDatabaseAllowed(
      environment(),
      database()
    ),

    true
  );

  for (const env of [

    environment({
      SUPABASE_URL: "https://main.supabase.co"
    }),

    environment({
      JCN_SMART_SUPPORT_ISOLATED_DB_ORIGIN: ""
    }),

    environment({
      SUPABASE_URL: "http://127.0.0.1:54322"
    })

  ]) {

    assert.equal(

      isolatedDatabaseAllowed(env, database()),

      false
    );
  }

  assert.equal(

    isolatedDatabaseAllowed(

      environment(),

      database("https://main.supabase.co")
    ),

    false
  );

  assert.equal(

    isolatedDatabaseAllowed(
      environment(),
      { rpc() {} }
    ),

    false
  );
});


test("03 - Complete startup policy requires runtime and exact flags", () => {

  const options = {

    env: environment(),

    host: "127.0.0.1",

    runtime: {
      enabled: true,
      runOnce() {}
    },

    supabase: database()
  };

  assert.equal(startupAllowed(options), true);

  assert.equal(

    startupAllowed({

      ...options,

      runtime: { enabled: false }
    }),

    false
  );

  assert.equal(

    startupAllowed({

      ...options,

      env: environment({
        JCN_SMART_SUPPORT_RUNTIME_ENABLED: "false"
      })
    }),

    false
  );

  assert.equal(

    startupAllowed({

      ...options,

      host: "0.0.0.0"
    }),

    false
  );
});


test("04 - Disabled registration installs no hooks", async () => {

  const f = fixture({

    env: environment({

      JCN_SMART_SUPPORT_LOCAL_SCHEDULER_ENABLED:
        "false"
    })
  });

  assert.equal(
    f.server.listenerCount("listening"),
    0
  );

  assert.equal(
    f.server.listenerCount("close"),
    0
  );

  assert.equal(
    f.signalTarget.listenerCount("SIGINT"),
    0
  );

  f.listen();

  assert.equal(f.counts().starts, 0);

  await f.control.stop();
});


test("05 - Runtime starts only after server listening event", async () => {

  const f = fixture();

  assert.equal(f.counts().starts, 0);

  f.listen();

  assert.equal(f.counts().starts, 1);

  assert.equal(
    f.control.snapshot().started,
    true
  );

  assert.equal(
    f.signalTarget.listenerCount("SIGTERM"),
    1
  );

  f.server.emit("listening");

  assert.equal(f.counts().starts, 1);

  await f.control.stop();
});


test("06 - Remote database blocks runner even on localhost", async () => {

  const f = fixture({

    supabase: database(
      "https://main.supabase.co"
    )
  });

  f.listen();

  assert.equal(f.counts().starts, 0);

  assert.equal(

    f.events.at(-1).code,

    "LOCAL_STARTUP_BLOCKED"
  );

  assert.equal(
    f.signalTarget.listenerCount("SIGINT"),
    0
  );

  await f.control.stop();
});


test("07 - Public HTTP listener blocks automatic execution", async () => {

  const f = fixture({
    host: "0.0.0.0"
  });

  f.listen();

  assert.equal(f.counts().starts, 0);

  await f.control.stop();
});


test("08 - Serverless and production environments blocked", async () => {

  for (const overrides of [

    { VERCEL: "1" },

    { VERCEL_ENV: "production" },

    { AWS_LAMBDA_FUNCTION_NAME: "synthetic" },

    { NODE_ENV: "production" }

  ]) {

    const f = fixture({

      env: environment(overrides)
    });

    f.listen();

    assert.equal(f.counts().starts, 0);

    await f.control.stop();
  }
});


test("09 - Authorized scheduled operation uses existing runtime", async () => {

  const f = fixture();

  f.listen();

  await f.run();

  assert.equal(f.counts().runs, 1);

  assert.ok(

    !JSON.stringify(f.events)
      .includes("synthetic-secret")
  );

  await f.control.stop();
});


test("10 - Runtime database origin change prevents subsequent work", async () => {

  const f = fixture();

  f.listen();

  await f.run();

  f.supabase.supabaseUrl =
    "https://main.supabase.co";

  await f.run();

  assert.equal(f.counts().runs, 1);
  assert.equal(f.counts().stops, 1);

  assert.equal(

    f.events.at(-1).code,

    "LOCAL_RUNTIME_GUARD_BLOCKED"
  );

  await f.control.stop();
});


test("11 - Runtime flag change stops further work", async () => {

  const f = fixture();

  f.listen();

  f.env.JCN_SMART_SUPPORT_RUNTIME_ENABLED =
    "false";

  await f.run();

  assert.equal(f.counts().runs, 0);
  assert.equal(f.counts().stops, 1);

  await f.control.stop();
});


test("12 - Listener closure drains runner and removes signal handlers", async () => {

  const f = fixture();

  f.listen();

  f.server.close();

  await f.control.stop();

  assert.equal(f.counts().stops, 1);

  assert.equal(
    f.signalTarget.listenerCount("SIGINT"),
    0
  );

  assert.equal(
    f.signalTarget.listenerCount("SIGTERM"),
    0
  );
});


test("13 - Shutdown signal closes HTTP server without duplicate stop", async () => {

  const f = fixture();

  f.listen();

  f.signalTarget.emit("SIGTERM");

  await f.control.stop();

  assert.equal(f.counts().closes, 1);
  assert.equal(f.counts().stops, 1);
  assert.equal(f.server.listening, false);

  assert.equal(
    f.control.snapshot().stopped,
    true
  );
});


test("14 - Shutdown waits for existing runner operation", async () => {

  let release;

  const f = fixture({

    drain: new Promise(resolve => {
      release = resolve;
    })
  });

  f.listen();

  let completed = false;

  f.signalTarget.emit("SIGINT");

  const pending = f.control.stop().then(() => {

    completed = true;
  });

  await Promise.resolve();

  assert.equal(completed, false);

  release();

  await pending;

  assert.equal(completed, true);

  assert.equal(f.counts().stops, 1);
});


test("15 - Actual loopback HTTP listener supports guarded startup", async () => {

  const server = http.createServer(
    (req, res) => res.end("synthetic")
  );

  const signalTarget = new EventEmitter();

  let starts = 0;

  const control = attachLocalSupportStartup({

    server,

    env: environment(),

    supabase: database(),

    signalTarget,

    runtime: {

      enabled: true,

      async runOnce() {}
    },

    createRunner() {

      return {

        start() {

          starts++;

          return true;
        },

        async stop() {},

        snapshot() {
          return { running: true };
        }
      };
    }
  });

  try {

    const listening = once(
      server,
      "listening"
    );

    server.listen(0, "127.0.0.1");

    await listening;

    assert.equal(starts, 1);

    assert.equal(
      server.address().address,
      "127.0.0.1"
    );

  } finally {

    await control.stop();

    if (server.listening) {

      await new Promise(resolve =>
        server.close(resolve)
      );
    }
  }
});


test("16 - Actual server startup hook requires explicit opt-in", () => {

  const source = fs.readFileSync(
    "server.js",
    "utf8"
  );

  const begin =
    "// JCN SMART SUPPORT LOCAL STARTUP - BEGIN";

  const end =
    "// JCN SMART SUPPORT LOCAL STARTUP - END";

  assert.equal(source.split(begin).length, 2);
  assert.equal(source.split(end).length, 2);

  assert.ok(

    source.indexOf(begin) >

    source.indexOf("const server = HOST")
  );

  assert.ok(

    source.indexOf(end) <

    source.indexOf(
      'server.on("error", error => {'
    )
  );

  const block = source.slice(

    source.indexOf(begin) + begin.length,

    source.indexOf(end)
  );

  const script = new vm.Script(block);

  for (const flag of [

    undefined,

    "false",

    "TRUE",

    "true"

  ]) {

    let registrations = 0;

    const runtime = { enabled: true };

    const server = {};
    const supabase = {};

    script.runInNewContext({

      server,

      supabase,

      process: {

        env: {

          JCN_SMART_SUPPORT_LOCAL_SCHEDULER_ENABLED:
            flag
        }
      },

      app: {

        locals: {
          jcnSmartSupportRuntime: runtime
        }
      },

      console: {
        log() {}
      },

      require(name) {

        assert.equal(

          name,

          "./backend/services/jcn-support-local-startup"
        );

        return {

          attachLocalSupportStartup(options) {

            assert.equal(options.server, server);

            assert.equal(options.supabase, supabase);

            assert.equal(options.runtime, runtime);

            registrations++;
          }
        };
      }
    });

    assert.equal(

      registrations,

      flag === "true" ? 1 : 0
    );
  }
});