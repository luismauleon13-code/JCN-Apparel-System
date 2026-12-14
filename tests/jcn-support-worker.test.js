"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createSupportWorker,
  SupportWorkerError
} = require(
  "../backend/services/jcn-support-worker"
);

function id(n) {

  return "10000000-0000-4000-8000-" +
    String(n).padStart(12, "0");
}

function row(n, state = "ai", version = 0) {

  return {
    id: id(n),
    state,
    version
  };
}

function fixture(options = {}) {

  const queries = [];
  const calls = [];

  let active = 0;
  let maximumActive = 0;

  let rows = options.rows || [
    row(1),
    row(2, "waiting"),
    row(3, "human")
  ];

  const db = {

    from(table) {

      const query = {

        table,
        filters: [],
        limit: null,
        selected: null,
        single: false
      };

      queries.push(query);

      const builder = {

        select(columns) {
          query.selected = columns;
          return this;
        },

        eq(key, value) {
          query.filters.push(["eq", key, value]);
          return this;
        },

        in(key, values) {
          query.filters.push(["in", key, values]);
          return this;
        },

        gt(key, value) {
          query.filters.push(["gt", key, value]);
          return this;
        },

        order(key, settings) {
          query.order = [key, settings];
          return this;
        },

        limit(value) {
          query.limit = value;
          return this;
        },

        maybeSingle() {
          query.single = true;
          return this;
        },

        async abortSignal(signal) {

          query.hasAbortSignal =
            signal instanceof AbortSignal;

          if (
            options.databaseError === table
          ) {

            return {

              data: null,

              error: {
                message: "Sensitive database error"
              }
            };
          }

          if (
            table === "jcn_support_settings"
          ) {

            return {

              data: {
                enabled:
                  options.databaseEnabled !== false
              },

              error: null
            };
          }

          if (options.rawPage) {

            return {
              data: options.rawPage,
              error: null
            };
          }

          let data = [...rows];

          for (
            const [op, key, value]
            of query.filters
          ) {

            if (op === "in") {

              data = data.filter(
                item => value.includes(item[key])
              );

            } else if (op === "gt") {

              data = data.filter(
                item => item[key] > value
              );
            }
          }

          data.sort((a, b) =>
            a.id.localeCompare(b.id)
          );

          return {

            data: data.slice(
              0,
              query.limit
            ),

            error: null
          };
        }
      };

      return builder;
    }
  };

  const dispatch = {

    async run(conversationId, version) {

      calls.push({
        conversationId,
        version
      });

      active++;

      maximumActive = Math.max(
        maximumActive,
        active
      );

      try {

        if (options.pause) {
          await options.pause;
        }

        await new Promise(resolve =>
          setImmediate(resolve)
        );

        if (
          options.failId === conversationId
        ) {

          throw new Error(
            "Sensitive provider details"
          );
        }

        return {

          action:
            options.actions?.[conversationId] ||
            "IDLE",

          conversationId:

            options.wrongId

              ? id(999)

              : conversationId
        };

      } finally {

        active--;
      }
    }
  };

  const configuration = {

    enabled:
      options.enabled !== false,

    batchSize:
      options.batchSize || 3,

    concurrency:
      options.concurrency || 2
  };

  return {

    worker: createSupportWorker(
      db,
      dispatch,
      configuration
    ),

    newWorker() {

      return createSupportWorker(
        db,
        dispatch,
        configuration
      );
    },

    queries,
    calls,

    maximumActive() {
      return maximumActive;
    },

    replaceRows(next) {
      rows = next;
    }
  };
}

test("01 - Worker disabled by default", async () => {

  const worker = createSupportWorker(

    {
      from() {
        throw new Error("Database must not be queried");
      }
    },

    {
      run() {
        throw new Error("Dispatch must not execute");
      }
    }
  );

  assert.equal(
    (await worker.runOnce()).status,
    "DISABLED"
  );
});

test("02 - Disabled database setting prevents processing", async () => {

  const f = fixture({
    databaseEnabled: false
  });

  const result = await f.worker.runOnce();

  assert.equal(result.status, "DISABLED");
  assert.equal(f.calls.length, 0);
  assert.equal(f.queries.length, 1);
});

test("03 - All three open conversation states scanned", async () => {

  const f = fixture();

  const result = await f.worker.runOnce();

  assert.equal(result.processed, 3);
  assert.equal(result.failed, 0);
  assert.equal(result.counts.IDLE, 3);

  assert.equal(
    f.queries[1].selected,
    "id,version,state"
  );

  assert.ok(
    f.queries[1].hasAbortSignal
  );
});

test("04 - Resolved conversations excluded", async () => {

  const f = fixture({

    rows: [
      row(1),
      row(2, "resolved")
    ]
  });

  await f.worker.runOnce();

  assert.equal(f.calls.length, 1);

  assert.equal(
    f.calls[0].conversationId,
    id(1)
  );
});

test("05 - Fresh database version forwarded", async () => {

  const f = fixture({

    rows: [
      row(1, "waiting", "7")
    ]
  });

  await f.worker.runOnce();

  assert.equal(
    f.calls[0].version,
    7
  );
});

test("06 - Bounded page size and next cursor", async () => {

  const f = fixture({

    batchSize: 2,

    rows: [
      row(1),
      row(2),
      row(3)
    ]
  });

  const first =
    await f.worker.runOnce();

  assert.equal(first.scanned, 2);
  assert.equal(first.nextCursor, id(2));
  assert.equal(first.sweepComplete, false);

  const second =
    await f.worker.runOnce();

  assert.equal(second.scanned, 1);
  assert.equal(second.nextCursor, null);
  assert.equal(second.sweepComplete, true);

  assert.deepEqual(

    f.calls.map(c => c.conversationId),

    [id(1), id(2), id(3)]
  );
});

test("07 - New sweep starts from beginning", async () => {

  const f = fixture({

    rows: [
      row(1)
    ]
  });

  await f.worker.runOnce();
  await f.worker.runOnce();

  assert.equal(f.calls.length, 2);
});

test("08 - New worker can resume supplied cursor", async () => {

  const f = fixture({

    batchSize: 2,

    rows: [
      row(1),
      row(2),
      row(3)
    ]
  });

  const first =
    await f.worker.runOnce();

  const restarted =
    f.newWorker();

  const result =
    await restarted.runOnce({

      afterId: first.nextCursor
    });

  assert.equal(result.scanned, 1);

  assert.equal(
    f.calls.at(-1).conversationId,
    id(3)
  );
});

test("09 - Concurrency remains bounded", async () => {

  const f = fixture({
    concurrency: 2
  });

  await f.worker.runOnce();

  assert.equal(
    f.maximumActive(),
    2
  );
});

test("10 - Same worker cannot overlap executions", async () => {

  let release;

  const pause = new Promise(resolve => {
    release = resolve;
  });

  const f = fixture({ pause });

  const first = f.worker.runOnce();

  try {

    const second =
      await f.worker.runOnce();

    assert.equal(
      second.status,
      "ALREADY_RUNNING"
    );

  } finally {

    release();

    await first;
  }
});

test("11 - Failed conversation does not block others", async () => {

  const f = fixture({
    failId: id(2)
  });

  const result =
    await f.worker.runOnce();

  assert.equal(result.processed, 2);
  assert.equal(result.failed, 1);

  assert.ok(
    !JSON.stringify(result).includes(
      "Sensitive"
    )
  );
});

test("12 - Waiting and fallback actions counted", async () => {

  const f = fixture({

    actions: {

      [id(1)]: "WAIT_HUMAN",

      [id(2)]: "AI_REPLIED",

      [id(3)]: "RETRY_LATER"
    }
  });

  const result =
    await f.worker.runOnce();

  assert.deepEqual(

    result.counts,

    {
      WAIT_HUMAN: 1,
      AI_REPLIED: 1,
      RETRY_LATER: 1
    }
  );
});

test("13 - Conflict does not retry mutation immediately", async () => {

  const f = fixture({

    actions: {
      [id(1)]: "CONFLICT"
    },

    rows: [row(1)]
  });

  const result =
    await f.worker.runOnce();

  assert.equal(result.counts.CONFLICT, 1);
  assert.equal(f.calls.length, 1);
});

test("14 - Recheck uses next sweep and fresh version", async () => {

  const f = fixture({

    actions: {
      [id(1)]: "RECHECK"
    },

    rows: [row(1, "human", 5)]
  });

  await f.worker.runOnce();

  f.replaceRows([
    row(1, "ai", 6)
  ]);

  await f.worker.runOnce();

  assert.deepEqual(

    f.calls.map(c => c.version),

    [5, 6]
  );
});

test("15 - Invalid worker cursor rejected", async () => {

  const f = fixture();

  await assert.rejects(

    () => f.worker.runOnce({
      afterId: "invalid"
    }),

    TypeError
  );

  assert.equal(f.queries.length, 0);
});

test("16 - Duplicate database rows rejected", async () => {

  const f = fixture({

    rawPage: [
      row(1),
      row(1)
    ]
  });

  await assert.rejects(

    () => f.worker.runOnce(),

    SupportWorkerError
  );

  assert.equal(f.calls.length, 0);
});

test("17 - Invalid database versions rejected", async () => {

  const f = fixture({

    rawPage: [
      row(1, "ai", -1)
    ]
  });

  await assert.rejects(

    () => f.worker.runOnce(),

    SupportWorkerError
  );

  assert.equal(f.calls.length, 0);
});

test("18 - Database errors sanitized and run lock released", async () => {

  const f = fixture({

    databaseError:
      "jcn_support_conversations"
  });

  for (let i = 0; i < 2; i++) {

    await assert.rejects(

      () => f.worker.runOnce(),

      error =>
        error instanceof SupportWorkerError &&
        !error.message.includes("Sensitive")
    );
  }

  assert.equal(f.calls.length, 0);
});

test("19 - Unexpected dispatch output isolated", async () => {

  const f = fixture({

    rows: [row(1)],

    wrongId: true
  });

  const result =
    await f.worker.runOnce();

  assert.equal(result.processed, 0);
  assert.equal(result.failed, 1);
});

test("20 - Empty database page completes sweep", async () => {

  const f = fixture({
    rows: []
  });

  const result =
    await f.worker.runOnce();

  assert.equal(result.scanned, 0);
  assert.equal(result.sweepComplete, true);
  assert.equal(result.nextCursor, null);
});

test("21 - Invalid configuration blocked", () => {

  assert.throws(

    () => createSupportWorker({}, {}),

    TypeError
  );

  assert.throws(

    () => createSupportWorker(

      { from() {} },

      { run() {} },

      {
        batchSize: 2,
        concurrency: 4
      }
    ),

    TypeError
  );
});

test("22 - Worker exposes only manual run operation", () => {

  const f = fixture();

  assert.deepEqual(

    Object.keys(f.worker),

    ["runOnce"]
  );

  assert.equal(

    Object.isFrozen(f.worker),

    true
  );

  assert.equal(f.queries.length, 0);
});