"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const runtimeModule = require(
  "../backend/services/jcn-support-runtime"
);

const {
  createSmartSupportRuntime
} = runtimeModule;

const NOW = 1700000000000;

const CHAT =
  "20000000-0000-4000-8000-000000000001";

const CURSOR =
  "10000000-0000-4000-8000-000000000001";

const MESSAGE =
  "30000000-0000-4000-8000-000000000001";

const CLAIM =
  "40000000-0000-4000-8000-000000000001";

const LEASE =
  "50000000-0000-4000-8000-000000000001";

const SAVED =
  "60000000-0000-4000-8000-000000000001";

const CUSTOMER = "synthetic-customer";

const iso = ms =>
  new Date(NOW + ms).toISOString();


function fixture(options = {}) {

  const calls = [];
  const queries = [];
  const providerCalls = [];

  const db = {

    async rpc(name, args = {}) {

      calls.push({
        name,
        args
      });

      let data;

      switch (name) {

        case "jcn_support_worker_acquire_v1":

          data = options.noLease

            ? null

            : {

                lease_token: LEASE,

                expires_at: iso(180000),

                scan_cursor:
                  options.cursor ?? null,

                consecutive_failures: 0
              };

          break;

        case "jcn_support_worker_finish_v1":

          assert.equal(
            args.p_lease_token,
            LEASE
          );

          data = {

            scan_cursor:

              args.p_success

                ? args.p_next_cursor

                : options.cursor ?? null,

            next_run_at:
              iso(args.p_success ? 5000 : 10000),

            consecutive_failures:
              args.p_success ? 0 : 1,

            outcome:
              args.p_success ? "success" : "failure"
          };

          break;

        case "jcn_support_dispatch_v1":

          if (options.dispatchError) {

            return {

              data: null,

              error: {
                message: "Private synthetic database error"
              }
            };
          }

          assert.equal(
            args.p_conversation_id,
            CHAT
          );

          assert.equal(
            args.p_expected_version,
            4
          );

          data = options.ai

            ? {

                action: "CLAIM_AI",

                version: 5,

                state: "ai",

                message_id: MESSAGE,

                claim_token: CLAIM,

                expires_at: iso(45000)
              }

            : {

                action: "IDLE",

                version: 4,

                state: "ai"
              };

          break;

        case "jcn_support_customer_allowed_v1":

          assert.equal(
            args.p_customer_id,
            CUSTOMER
          );

          data = true;

          break;

        case "jcn_support_finish_ai_v1":

          assert.equal(
            args.p_conversation_id,
            CHAT
          );

          assert.equal(
            args.p_claim_token,
            CLAIM
          );

          data = SAVED;

          break;

        default:

          throw new Error(
            "Unexpected runtime RPC: " + name
          );
      }

      return {
        data,
        error: null
      };
    },

    from(table) {

      const filters = [];

      let single = false;

      queries.push({
        table,
        filters
      });

      const builder = {

        select(value) {

          filters.push(["select", value]);

          return this;
        },

        eq(...args) {

          filters.push(["eq", ...args]);

          return this;
        },

        in(...args) {

          filters.push(["in", ...args]);

          return this;
        },

        gt(...args) {

          filters.push(["gt", ...args]);

          return this;
        },

        lt(...args) {

          filters.push(["lt", ...args]);

          return this;
        },

        order(...args) {

          filters.push(["order", ...args]);

          return this;
        },

        limit(value) {

          filters.push(["limit", value]);

          return this;
        },

        abortSignal() {
          return this;
        },

        maybeSingle() {

          single = true;

          return this;
        },

        then(resolve, reject) {

          let data;

          if (table === "jcn_support_settings") {

            data = {
              enabled: true
            };

          } else if (
            table === "jcn_support_conversations"
          ) {

            if (single) {

              data = {

                id: CHAT,

                customer_id: CUSTOMER,

                category: "general",

                state: "ai",

                ai_reply_to: MESSAGE,

                ai_claim_expires_at: iso(45000)
              };

            } else {

              data = options.empty

                ? []

                : [{

                    id: CHAT,

                    version: 4,

                    state: "ai"
                  }];
            }

          } else if (
            table === "jcn_support_messages"
          ) {

            data = single

              ? {

                  id: MESSAGE,

                  conversation_id: CHAT,

                  sender_type: "customer",

                  sender_id: CUSTOMER,

                  content: "How can I pay?",

                  created_at: iso(-1000)
                }

              : [];

          } else {

            return Promise.reject(

              new Error(
                "Unexpected runtime table"
              )

            ).then(resolve, reject);
          }

          return Promise.resolve({

            data,
            error: null

          }).then(resolve, reject);
        }
      };

      return builder;
    }
  };


  async function handler(req, res) {

    providerCalls.push({

      customerId: req.customer.id,

      message: req.body.message
    });

    res.json({

      success: true,

      mode: "faq",

      category: "payment",

      reply: "JCN accepts PayPal and COD."
    });
  }

  function create(overrides = {}) {

    return createSmartSupportRuntime({

      supabase: db,

      handler,

      enabled: true,

      clock: () => NOW,

      ...overrides
    });
  }

  return {

    db,
    handler,
    create,
    calls,
    queries,
    providerCalls
  };
}


test("01 - Runtime disabled by default without dependencies", async () => {

  const runtime = createSmartSupportRuntime();

  assert.equal(
    runtime.enabled,
    false
  );

  assert.deepEqual(

    await runtime.runOnce(),

    {
      status: "DISABLED"
    }
  );
});


test("02 - Invalid dependencies and runtime limits rejected", () => {

  const f = fixture();

  assert.throws(

    () => createSmartSupportRuntime({
      enabled: true
    }),

    TypeError
  );

  assert.throws(
    () => f.create({ enabled: "true" }),
    TypeError
  );

  assert.throws(
    () => f.create({ batchSize: 100 }),
    TypeError
  );

  assert.throws(
    () => f.create({ concurrency: 10 }),
    TypeError
  );

  assert.throws(
    () => f.create({ providerTimeoutMs: 90000 }),
    TypeError
  );

  assert.equal(f.calls.length, 0);
  assert.equal(f.queries.length, 0);
});


test("03 - Runtime registration performs no database or AI operations", () => {

  const f = fixture();

  const runtime = f.create();

  assert.equal(
    runtime.enabled,
    true
  );

  assert.equal(f.calls.length, 0);
  assert.equal(f.queries.length, 0);
  assert.equal(f.providerCalls.length, 0);

  assert.deepEqual(

    Object.keys(runtime).sort(),

    ["enabled", "runOnce"]
  );

  assert.ok(Object.isFrozen(runtime));
});


test("04 - Unavailable scheduler lease prevents worker execution", async () => {

  const f = fixture({
    noLease: true
  });

  const runtime = f.create();

  await runtime.runOnce();

  assert.deepEqual(

    f.calls.map(c => c.name),

    ["jcn_support_worker_acquire_v1"]
  );

  assert.equal(f.queries.length, 0);
  assert.equal(f.providerCalls.length, 0);
});


test("05 - Empty conversation sweep completes checkpoint", async () => {

  const f = fixture({
    empty: true
  });

  const result = await f.create().runOnce();

  assert.equal(
    result.status,
    "COMPLETE"
  );

  const finish = f.calls.find(

    c => c.name ===
      "jcn_support_worker_finish_v1"
  );

  assert.ok(finish);

  assert.equal(
    finish.args.p_success,
    true
  );

  assert.equal(
    finish.args.p_next_cursor,
    null
  );

  assert.equal(f.providerCalls.length, 0);
});


test("06 - Idle conversation processed without chatbot invocation", async () => {

  const f = fixture();

  const result = await f.create().runOnce();

  assert.equal(
    result.status,
    "COMPLETE"
  );

  assert.ok(

    f.calls.some(

      c => c.name ===
        "jcn_support_dispatch_v1"
    )
  );

  assert.equal(f.providerCalls.length, 0);

  assert.ok(

    !f.calls.some(

      c => c.name ===
        "jcn_support_finish_ai_v1"
    )
  );
});


test("07 - Complete runtime saves chatbot reply and scheduler checkpoint", async () => {

  const f = fixture({
    ai: true
  });

  const result = await f.create().runOnce();

  assert.equal(
    result.status,
    "COMPLETE"
  );

  assert.deepEqual(

    f.providerCalls,

    [{

      customerId: CUSTOMER,

      message: "How can I pay?"
    }]
  );

  const aiFinish = f.calls.find(

    c => c.name ===
      "jcn_support_finish_ai_v1"
  );

  assert.ok(aiFinish);

  assert.equal(

    aiFinish.args.p_content,

    "JCN accepts PayPal and COD."
  );

  assert.deepEqual(

    aiFinish.args.p_metadata,

    {

      mode: "faq",

      category: "payment",

      source: "jcn_smart_support"
    }
  );

  const workerFinish = f.calls.at(-1);

  assert.equal(

    workerFinish.name,

    "jcn_support_worker_finish_v1"
  );

  assert.equal(
    workerFinish.args.p_success,
    true
  );

  const output = JSON.stringify(result);

  assert.ok(!output.includes(CLAIM));
  assert.ok(!output.includes(LEASE));
  assert.ok(!output.includes(CUSTOMER));
});


test("08 - Failed dispatch preserves checkpoint without leaking errors", async () => {

  const f = fixture({
    dispatchError: true
  });

  const result = await f.create().runOnce();

  const finish = f.calls.find(

    c => c.name ===
      "jcn_support_worker_finish_v1"
  );

  assert.ok(finish);

  assert.equal(
    finish.args.p_success,
    false
  );

  assert.equal(
    finish.args.p_next_cursor,
    null
  );

  assert.ok(

    !JSON.stringify(result)
      .includes("Private synthetic")
  );

  assert.equal(f.providerCalls.length, 0);
});


test("09 - Persisted scheduler cursor reaches conversation query", async () => {

  const f = fixture({
    cursor: CURSOR
  });

  await f.create().runOnce();

  const conversationQuery = f.queries.find(

    q => q.table ===
      "jcn_support_conversations"
  );

  assert.ok(conversationQuery);

  assert.ok(

    conversationQuery.filters.some(

      filter =>

        filter[0] === "gt" &&

        filter[1] === "id" &&

        filter[2] === CURSOR
    )
  );
});


test("10 - Actual server runtime requires both exact feature flags", () => {

  const source = fs.readFileSync(

    path.join(
      __dirname,
      "..",
      "server.js"
    ),

    "utf8"
  );

  const begin =
    "// JCN SMART SUPPORT RUNTIME - BEGIN";

  const end =
    "// JCN SMART SUPPORT RUNTIME - END";

  assert.equal(
    source.split(begin).length,
    2
  );

  assert.equal(
    source.split(end).length,
    2
  );

  const block = source.slice(

    source.indexOf(begin) + begin.length,

    source.indexOf(end)
  );

  const script = new vm.Script(block);

  const scenarios = [

    [undefined, undefined, false],

    ["true", undefined, false],

    [undefined, "true", false],

    ["false", "true", false],

    ["true", "TRUE", false],

    ["true", "true", true]
  ];

  for (const [api, worker, expected] of scenarios) {

    const f = fixture();

    const app = {
      locals: {}
    };

    const context = vm.createContext({

      app,

      supabase: f.db,

      jcnLegacyChatbotHandler: f.handler,

      process: {

        env: {

          JCN_SMART_SUPPORT_API_ENABLED:
            api,

          JCN_SMART_SUPPORT_RUNTIME_ENABLED:
            worker
        }
      },

      require(name) {

        if (name === "./backend/services/jcn-support-inquiries") {
          return require('../backend/services/jcn-support-inquiries');
        }

        assert.equal(

          name,

          "./backend/services/jcn-support-runtime"
        );

        return runtimeModule;
      }
    });

    script.runInContext(

      context,

      {
        timeout: 1000
      }
    );

    assert.equal(

      Boolean(
        app.locals.jcnSmartSupportRuntime
      ),

      expected
    );

    assert.equal(f.calls.length, 0);
    assert.equal(f.queries.length, 0);
    assert.equal(f.providerCalls.length, 0);
  }

  assert.ok(!block.includes("setInterval"));
  assert.ok(!block.includes("setTimeout"));
});
