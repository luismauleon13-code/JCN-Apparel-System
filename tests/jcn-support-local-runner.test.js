"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {

  localSchedulerAllowed,

  createLocalSupportRunner

} = require(
  "../backend/services/jcn-support-local-runner"
);

function environment(overrides = {}) {

  return {

    NODE_ENV: "development",

    JCN_SMART_SUPPORT_API_ENABLED: "true",

    JCN_SMART_SUPPORT_LOCAL_SCHEDULER_ENABLED: "true",

    ...overrides
  };
}

function fixture(options = {}) {

  const env = options.env || environment();

  let nextId = 0;

  let calls = 0;

  let unrefs = 0;

  const timers = new Map();

  const events = [];

  const runner = createLocalSupportRunner({

    env,

    host: options.host || "127.0.0.1",

    intervalMs: 5000,

    maxRetryMs: 20000,

    async runOnce() {

      calls++;

      if (options.runOnce) {

        return options.runOnce();
      }

      return {

        leaseToken: "private-synthetic-lease"
      };
    },

    setTimer(callback, delay) {

      const handle = {

        id: ++nextId,

        unref() {
          unrefs++;
        }
      };

      timers.set(handle, {

        callback,

        delay
      });

      return handle;
    },

    clearTimer(handle) {

      timers.delete(handle);
    },

    onEvent(event) {

      events.push(event);

      if (options.onEvent) {
        options.onEvent(event);
      }
    }
  });

  function takeTimer() {

    assert.equal(timers.size, 1);

    const [handle, item] =
      [...timers.entries()][0];

    timers.delete(handle);

    return item.callback();
  }

  function delay() {

    return [...timers.values()][0]?.delay;
  }

  return {

    runner,

    env,

    timers,

    events,

    takeTimer,

    delay,

    calls: () => calls,

    unrefs: () => unrefs
  };
}

test("01 - Disabled by default", () => {

  assert.equal(
    localSchedulerAllowed(),
    false
  );

  assert.equal(

    localSchedulerAllowed({

      NODE_ENV: "development"

    }, "127.0.0.1"),

    false
  );
});

test("02 - Only exact development flags and loopback host allowed", () => {

  assert.equal(

    localSchedulerAllowed(
      environment(),
      "127.0.0.1"
    ),

    true
  );

  assert.equal(

    localSchedulerAllowed(
      environment(),
      "::1"
    ),

    true
  );

  for (const host of [

    null,

    "localhost",

    "0.0.0.0",

    "::",

    "192.168.1.1"

  ]) {

    assert.equal(

      localSchedulerAllowed(
        environment(),
        host
      ),

      false
    );
  }

  for (const env of [

    environment({
      NODE_ENV: "production"
    }),

    environment({
      JCN_SMART_SUPPORT_API_ENABLED: "false"
    }),

    environment({
      JCN_SMART_SUPPORT_LOCAL_SCHEDULER_ENABLED: "TRUE"
    })

  ]) {

    assert.equal(

      localSchedulerAllowed(
        env,
        "127.0.0.1"
      ),

      false
    );
  }
});

test("03 - Vercel and Lambda environments rejected", () => {

  for (const overrides of [

    { VERCEL: "1" },

    { VERCEL_ENV: "preview" },

    { VERCEL_URL: "preview.invalid" },

    { AWS_LAMBDA_FUNCTION_NAME: "synthetic" }

  ]) {

    assert.equal(

      localSchedulerAllowed(

        environment(overrides),

        "127.0.0.1"
      ),

      false
    );
  }
});

test("04 - Registration creates no timers or execution", async () => {

  const f = fixture();

  assert.equal(f.calls(), 0);
  assert.equal(f.timers.size, 0);

  await f.runner.stop();
});

test("05 - Explicit start required before first execution", async () => {

  const f = fixture();

  assert.equal(f.runner.start(), true);

  assert.equal(f.calls(), 0);
  assert.equal(f.delay(), 0);

  await f.takeTimer();

  assert.equal(f.calls(), 1);

  assert.equal(
    f.runner.snapshot().completedRuns,
    1
  );

  assert.equal(f.delay(), 5000);

  await f.runner.stop();
});

test("06 - Disabled runner cannot start", async () => {

  const f = fixture({

    env: environment({

      JCN_SMART_SUPPORT_LOCAL_SCHEDULER_ENABLED: "false"
    })
  });

  assert.equal(f.runner.start(), false);

  assert.equal(f.calls(), 0);
  assert.equal(f.timers.size, 0);

  await f.runner.stop();
});

test("07 - Duplicate startup prevented", async () => {

  const f = fixture();

  assert.equal(f.runner.start(), true);
  assert.equal(f.runner.start(), false);

  assert.equal(f.timers.size, 1);

  await f.runner.stop();
});

test("08 - Slow execution cannot overlap another run", async () => {

  let release;

  const pending = new Promise(resolve => {
    release = resolve;
  });

  const f = fixture({

    runOnce: () => pending
  });

  f.runner.start();

  const first = f.takeTimer();

  await Promise.resolve();

  assert.equal(f.calls(), 1);

  assert.equal(
    f.runner.snapshot().inFlight,
    true
  );

  assert.equal(f.timers.size, 0);
  assert.equal(f.runner.start(), false);

  release();

  await first;

  assert.equal(f.timers.size, 1);

  await f.runner.stop();
});

test("09 - Execution exceptions use bounded retry delay", async () => {

  const f = fixture({

    runOnce() {

      throw new Error(
        "private-database-detail"
      );
    }
  });

  f.runner.start();

  await f.takeTimer();

  assert.equal(f.delay(), 10000);

  await f.takeTimer();

  assert.equal(f.delay(), 20000);

  await f.takeTimer();

  assert.equal(f.delay(), 20000);

  assert.equal(
    f.runner.snapshot().failedRuns,
    3
  );

  assert.ok(

    !JSON.stringify(f.events)
      .includes("private-database-detail")
  );

  await f.runner.stop();
});

test("10 - Successful execution resets local exception backoff", async () => {

  let failed = false;

  const f = fixture({

    runOnce() {

      if (!failed) {

        failed = true;

        throw new Error("temporary");
      }
    }
  });

  f.runner.start();

  await f.takeTimer();

  assert.equal(f.delay(), 10000);

  await f.takeTimer();

  assert.equal(f.delay(), 5000);

  assert.equal(

    f.runner.snapshot().consecutiveFailures,

    0
  );

  await f.runner.stop();
});

test("11 - Stop cancels scheduled execution", async () => {

  const f = fixture();

  f.runner.start();

  await f.runner.stop();

  assert.equal(f.timers.size, 0);
  assert.equal(f.calls(), 0);

  assert.equal(
    f.runner.snapshot().stopped,
    true
  );
});

test("12 - Stop waits for active operation and prevents rescheduling", async () => {

  let release;

  const f = fixture({

    runOnce: () => new Promise(resolve => {

      release = resolve;
    })
  });

  f.runner.start();

  const running = f.takeTimer();

  await Promise.resolve();

  let drained = false;

  const shutdown = f.runner.stop()
    .then(() => {

      drained = true;
    });

  await Promise.resolve();

  assert.equal(drained, false);

  assert.equal(f.timers.size, 0);
  assert.equal(f.runner.start(), false);

  release();

  await running;
  await shutdown;

  assert.equal(drained, true);
  assert.equal(f.timers.size, 0);

  assert.equal(

    f.runner.snapshot().inFlight,

    false
  );
});

test("13 - Stop before deferred execution prevents new work", async () => {

  const f = fixture();

  f.runner.start();

  const running = f.takeTimer();

  const shutdown = f.runner.stop();

  await running;
  await shutdown;

  assert.equal(f.calls(), 0);
  assert.equal(f.timers.size, 0);
});

test("14 - Changed feature flag blocks next scheduled execution", async () => {

  const f = fixture();

  f.runner.start();

  f.env.JCN_SMART_SUPPORT_LOCAL_SCHEDULER_ENABLED =
    "false";

  await f.takeTimer();

  assert.equal(f.calls(), 0);

  assert.equal(

    f.runner.snapshot().lastOutcome,

    "GUARD_DISABLED"
  );

  assert.equal(f.timers.size, 0);
});

test("15 - Changed guard during active run prevents another execution", async () => {

  let release;

  const f = fixture({

    runOnce: () => new Promise(resolve => {

      release = resolve;
    })
  });

  f.runner.start();

  const running = f.takeTimer();

  await Promise.resolve();

  f.env.NODE_ENV = "production";

  release();

  await running;

  assert.equal(f.calls(), 1);
  assert.equal(f.timers.size, 0);

  assert.equal(

    f.runner.snapshot().stopped,

    true
  );
});

test("16 - Raw scheduler credentials excluded from telemetry", async () => {

  const f = fixture();

  f.runner.start();

  await f.takeTimer();

  assert.ok(

    !JSON.stringify(f.events)
      .includes("private-synthetic-lease")
  );

  assert.ok(

    !JSON.stringify(f.runner.snapshot())
      .includes("private-synthetic-lease")
  );

  await f.runner.stop();
});

test("17 - Telemetry failures cannot restart or duplicate work", async () => {

  const f = fixture({

    onEvent() {

      throw new Error("logging failure");
    }
  });

  f.runner.start();

  await f.takeTimer();

  assert.equal(f.calls(), 1);
  assert.equal(f.timers.size, 1);

  await f.runner.stop();
});

test("18 - Timer does not independently keep process alive", async () => {

  const f = fixture();

  f.runner.start();

  assert.equal(f.unrefs(), 1);

  await f.takeTimer();

  assert.equal(f.unrefs(), 2);

  await f.runner.stop();
});

test("19 - Stopped runner cannot be restarted accidentally", async () => {

  const f = fixture();

  f.runner.start();

  await f.runner.stop();

  assert.equal(f.runner.start(), false);
  assert.equal(f.timers.size, 0);
});

test("20 - Invalid runtime and scheduling dependencies rejected", () => {

  for (const overrides of [

    { runOnce: null },

    { intervalMs: 0 },

    { intervalMs: 31000 },

    { maxRetryMs: 1000 },

    { maxRetryMs: 130000 },

    { setTimer: null },

    { onEvent: null }

  ]) {

    assert.throws(

      () => createLocalSupportRunner({

        runOnce() {},

        ...overrides
      }),

      /Invalid local support runner/
    );
  }
});