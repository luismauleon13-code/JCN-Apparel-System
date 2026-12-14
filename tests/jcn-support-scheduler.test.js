"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createSupportScheduler,
  SupportSchedulerError
} = require(
  "../backend/services/jcn-support-scheduler"
);

const now = 1700000000000;

const token =
  "10000000-0000-4000-8000-000000000001";

const cursorA =
  "20000000-0000-4000-8000-000000000001";

const cursorB =
  "20000000-0000-4000-8000-000000000002";

const time = ms =>
  new Date(ms).toISOString();

function fixture(options = {}) {

  const calls = [];
  const workerCalls = [];

  let currentTime = now;

  const lease = {

    lease_token: token,

    expires_at:
      time(now + 180000),

    scan_cursor: cursorA,

    consecutive_failures: 0,

    ...options.lease
  };

  const summary = {

    status: "COMPLETE",

    scanned: 3,

    processed: 3,

    failed: 0,

    counts: {
      IDLE: 2,
      AI_REPLIED: 1
    },

    nextCursor: cursorB,

    sweepComplete: false,

    ...options.summary
  };

  const db = {

    async rpc(name, args) {

      calls.push({ name, args });

      if (options.errorRpc === name) {

        return {

          data: null,

          error: {
            message: "Sensitive database error"
          }
        };
      }

      if (
        name ===
          "jcn_support_worker_acquire_v1"
      ) {

        return {

          data: options.skip
            ? null
            : lease,

          error: null
        };
      }

      if (
        name !==
          "jcn_support_worker_finish_v1"
      ) {
        throw new Error("Unexpected RPC");
      }

      if (options.finishConflict) {

        return {
          data: null,
          error: null
        };
      }

      return {

        error: null,

        data: {

          outcome:
            args.p_success
              ? "success"
              : "failure",

          scan_cursor:

            args.p_success

              ? args.p_next_cursor

              : lease.scan_cursor,

          consecutive_failures:

            args.p_success

              ? 0

              : Math.min(
                  lease.consecutive_failures + 1,
                  6
                ),

          next_run_at:
            time(currentTime + 5000),

          ...options.finishResponse
        }
      };
    }
  };

  const worker = {

    async runOnce(input) {

      workerCalls.push(input);

      if (options.pause) {
        await options.pause;
      }

      if (options.workerError) {

        throw new Error(
          "Sensitive provider information"
        );
      }

      if (options.expireDuringWork) {
        currentTime = now + 180001;
      }

      return summary;
    }
  };

  const scheduler = createSupportScheduler(

    db,

    worker,

    {

      enabled:
        options.enabled !== false,

      clock:
        () => currentTime
    }
  );

  return {

    scheduler,
    calls,
    workerCalls,

    finishCalls() {

      return calls.filter(call =>

        call.name ===
          "jcn_support_worker_finish_v1"
      );
    }
  };
}

test("01 - Disabled by default without database access", async () => {

  const scheduler = createSupportScheduler(

    {
      rpc() {
        throw new Error("Unexpected database query");
      }
    },

    {
      runOnce() {
        throw new Error("Unexpected worker execution");
      }
    }
  );

  assert.equal(
    (await scheduler.runOnce()).status,
    "DISABLED"
  );
});

test("02 - Explicit disabled flag blocks execution", async () => {

  const f = fixture({
    enabled: false
  });

  assert.equal(
    (await f.scheduler.runOnce()).status,
    "DISABLED"
  );

  assert.equal(f.calls.length, 0);
});

test("03 - Unavailable lease skips worker execution", async () => {

  const f = fixture({
    skip: true
  });

  assert.equal(
    (await f.scheduler.runOnce()).status,
    "SKIPPED"
  );

  assert.equal(f.calls.length, 1);
  assert.equal(f.workerCalls.length, 0);
});

test("04 - Persisted scan cursor passed to worker", async () => {

  const f = fixture();

  await f.scheduler.runOnce();

  assert.deepEqual(
    f.workerCalls,
    [{ afterId: cursorA }]
  );
});

test("05 - Successful page persists next cursor", async () => {

  const f = fixture();

  const result =
    await f.scheduler.runOnce();

  assert.equal(result.status, "COMPLETE");
  assert.equal(result.scanCursor, cursorB);

  assert.deepEqual(

    f.finishCalls()[0].args,

    {

      p_lease_token: token,
      p_success: true,
      p_next_cursor: cursorB
    }
  );
});

test("06 - Completed sweep resets checkpoint cursor", async () => {

  const f = fixture({

    summary: {
      nextCursor: null,
      sweepComplete: true
    }
  });

  const result =
    await f.scheduler.runOnce();

  assert.equal(result.scanCursor, null);
  assert.equal(result.sweepComplete, true);
});

test("07 - Partial page advances to avoid blocking other chats", async () => {

  const f = fixture({

    summary: {

      processed: 2,

      failed: 1,

      counts: {
        IDLE: 1,
        AI_REPLIED: 1
      }
    }
  });

  const result =
    await f.scheduler.runOnce();

  assert.equal(result.status, "PARTIAL");
  assert.equal(result.failed, 1);
  assert.equal(result.scanCursor, cursorB);
  assert.equal(
    f.finishCalls()[0].args.p_success,
    true
  );
});

test("08 - Entirely failed page preserves cursor", async () => {

  const f = fixture({

    summary: {

      processed: 0,
      failed: 3,
      counts: {}
    }
  });

  const result =
    await f.scheduler.runOnce();

  assert.equal(result.status, "FAILED");

  assert.equal(
    result.reason,
    "all_conversations_failed"
  );

  assert.equal(result.scanCursor, cursorA);
  assert.equal(result.consecutiveFailures, 1);

  assert.deepEqual(

    f.finishCalls()[0].args,

    {

      p_lease_token: token,
      p_success: false,
      p_next_cursor: null
    }
  );
});

test("09 - Worker exception records sanitized failure", async () => {

  const f = fixture({
    workerError: true
  });

  const result =
    await f.scheduler.runOnce();

  assert.equal(result.status, "FAILED");
  assert.equal(result.scanCursor, cursorA);

  assert.ok(
    !JSON.stringify(result).includes(
      "Sensitive"
    )
  );
});

test("10 - Disabled worker preserves checkpoint", async () => {

  const f = fixture({

    summary: {
      status: "DISABLED"
    }
  });

  const result =
    await f.scheduler.runOnce();

  assert.equal(result.status, "FAILED");
  assert.equal(result.scanCursor, cursorA);

  assert.equal(
    f.finishCalls()[0].args.p_success,
    false
  );
});

test("11 - Busy worker preserves checkpoint", async () => {

  const f = fixture({

    summary: {
      status: "ALREADY_RUNNING"
    }
  });

  assert.equal(
    (await f.scheduler.runOnce()).status,
    "FAILED"
  );
});

test("12 - Expiring lease prevents worker startup", async () => {

  const f = fixture({

    lease: {
      expires_at: time(now + 30000)
    }
  });

  const result =
    await f.scheduler.runOnce();

  assert.equal(
    result.reason,
    "insufficient_lease_time"
  );

  assert.equal(f.workerCalls.length, 0);
  assert.equal(f.finishCalls().length, 1);
});

test("13 - Expired lease cannot save progress", async () => {

  const f = fixture({
    expireDuringWork: true
  });

  assert.equal(
    (await f.scheduler.runOnce()).status,
    "LEASE_LOST"
  );

  assert.equal(f.finishCalls().length, 0);
});

test("14 - Replaced lease rejects checkpoint completion", async () => {

  const f = fixture({
    finishConflict: true
  });

  assert.equal(
    (await f.scheduler.runOnce()).status,
    "LEASE_LOST"
  );

  assert.equal(f.finishCalls().length, 1);
});

test("15 - Scheduler credentials never appear in result", async () => {

  const f = fixture();

  const result =
    await f.scheduler.runOnce();

  assert.ok(
    !JSON.stringify(result).includes(token)
  );

  assert.equal(result.lease_token, undefined);
});

test("16 - Backwards worker cursor rejected", async () => {

  const f = fixture({

    summary: {
      nextCursor: cursorA
    }
  });

  const result =
    await f.scheduler.runOnce();

  assert.equal(result.status, "FAILED");
  assert.equal(result.scanCursor, cursorA);
});

test("17 - Invalid worker counters rejected", async () => {

  const f = fixture({

    summary: {
      processed: 99
    }
  });

  assert.equal(
    (await f.scheduler.runOnce()).status,
    "FAILED"
  );
});

test("18 - Invalid action counts rejected", async () => {

  const f = fixture({

    summary: {

      counts: {
        UNKNOWN_ACTION: 3
      }
    }
  });

  assert.equal(
    (await f.scheduler.runOnce()).status,
    "FAILED"
  );
});

test("19 - Inconsistent sweep result rejected", async () => {

  const f = fixture({

    summary: {
      sweepComplete: true
    }
  });

  assert.equal(
    (await f.scheduler.runOnce()).status,
    "FAILED"
  );
});

test("20 - Same-process scheduler overlap blocked", async () => {

  let release;

  const pause = new Promise(resolve => {
    release = resolve;
  });

  const f = fixture({ pause });

  const first =
    f.scheduler.runOnce();

  try {

    const second =
      await f.scheduler.runOnce();

    assert.equal(
      second.status,
      "ALREADY_RUNNING"
    );

  } finally {

    release();

    await first;
  }

  assert.equal(f.workerCalls.length, 1);
});

test("21 - Acquire error sanitized and local lock released", async () => {

  const f = fixture({

    errorRpc:
      "jcn_support_worker_acquire_v1"
  });

  for (let i = 0; i < 2; i++) {

    await assert.rejects(

      () => f.scheduler.runOnce(),

      error =>
        error instanceof SupportSchedulerError &&
        !error.message.includes("Sensitive")
    );
  }

  assert.equal(f.calls.length, 2);
  assert.equal(f.workerCalls.length, 0);
});

test("22 - Ambiguous finish error not automatically retried", async () => {

  const f = fixture({

    errorRpc:
      "jcn_support_worker_finish_v1"
  });

  await assert.rejects(

    () => f.scheduler.runOnce(),

    SupportSchedulerError
  );

  assert.equal(f.finishCalls().length, 1);
});

test("23 - Unexpected checkpoint response rejected", async () => {

  const f = fixture({

    finishResponse: {
      scan_cursor: cursorA
    }
  });

  await assert.rejects(

    () => f.scheduler.runOnce(),

    SupportSchedulerError
  );

  assert.equal(f.finishCalls().length, 1);
});

test("24 - Invalid database lease rejected", async () => {

  const f = fixture({

    lease: {
      lease_token: "invalid"
    }
  });

  await assert.rejects(

    () => f.scheduler.runOnce(),

    SupportSchedulerError
  );

  assert.equal(f.workerCalls.length, 0);
});

test("25 - Successful empty sweep clears checkpoint", async () => {

  const f = fixture({

    summary: {

      scanned: 0,
      processed: 0,
      failed: 0,
      counts: {},
      nextCursor: null,
      sweepComplete: true
    }
  });

  const result =
    await f.scheduler.runOnce();

  assert.equal(result.status, "COMPLETE");
  assert.equal(result.scanCursor, null);
});

test("26 - Failure counter respects database cap", async () => {

  const f = fixture({

    workerError: true,

    lease: {
      consecutive_failures: 6
    }
  });

  const result =
    await f.scheduler.runOnce();

  assert.equal(result.status, "FAILED");

  assert.equal(
    result.consecutiveFailures,
    6
  );
});

test("27 - Scheduler does not start automatically", () => {

  const f = fixture();

  assert.deepEqual(
    Object.keys(f.scheduler),
    ["runOnce"]
  );

  assert.equal(
    Object.isFrozen(f.scheduler),
    true
  );

  assert.equal(f.calls.length, 0);

  assert.throws(

    () => createSupportScheduler({}, {}),

    TypeError
  );
});