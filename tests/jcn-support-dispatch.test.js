"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createDispatchService,
  DispatchError
} = require(
  "../backend/services/jcn-support-dispatch"
);

const chatId =
  "10000000-0000-4000-8000-000000000001";

const messageId =
  "20000000-0000-4000-8000-000000000001";

const token =
  "30000000-0000-4000-8000-000000000001";

const replyId =
  "40000000-0000-4000-8000-000000000001";

const otherId =
  "50000000-0000-4000-8000-000000000001";

const now = 1700000000000;

const time = ms =>
  new Date(ms).toISOString();

const expiresAt =
  time(now + 45000);

const createdAt =
  time(now - 1000);

function fixture(options = {}) {

  const calls = [];
  const queries = [];
  const providerCalls = [];

  let currentTime = now;
  let checks = 0;

  const claim = {

    action: "CLAIM_AI",
    state: "ai",
    version: 5,
    message_id: messageId,
    claim_token: token,
    expires_at: expiresAt
  };

  const database = {

    async rpc(name, args) {

      calls.push({
        name,
        args
      });

      if (options.errorRpc === name) {

        return {
          data: null,
          error: {
            message: "Sensitive database error"
          }
        };
      }

      let data;

      if (
        name === "jcn_support_dispatch_v1"
      ) {

        data = Object.hasOwn(
          options,
          "dispatch"
        )

          ? options.dispatch

          : claim;

      } else if (
        name === "jcn_support_customer_allowed_v1"
      ) {

        checks++;

        data = !(
          options.restricted ||
          (
            options.restrictBeforeFinish &&
            checks > 1
          )
        );

      } else if (
        name === "jcn_support_finish_ai_v1"
      ) {

        data = options.finishConflict

          ? null

          : replyId;

      } else {

        throw new Error(
          "Unexpected RPC"
        );
      }

      return {
        data,
        error: null
      };
    },

    from(table) {

      const query = {

        table,
        filters: [],
        selected: null,
        maximum: null
      };

      queries.push(query);

      const builder = {

        select(columns) {

          query.selected = columns;
          return this;
        },

        eq(key, value) {

          query.filters.push([
            "eq", key, value
          ]);

          return this;
        },

        in(key, values) {

          query.filters.push([
            "in", key, values
          ]);

          return this;
        },

        lt(key, value) {

          query.filters.push([
            "lt", key, value
          ]);

          return this;
        },

        order() {
          return this;
        },

        limit(value) {

          query.maximum = value;
          return this;
        },

        async maybeSingle() {

          if (options.readError) {

            return {
              data: null,
              error: {
                message: "Sensitive query error"
              }
            };
          }

          if (
            table === "jcn_support_conversations"
          ) {

            return {

              error: null,

              data: options.missingChat

                ? null

                : {

                    id: chatId,
                    customer_id: "customer-a",
                    category: "general",
                    state: "ai",
                    ai_reply_to: messageId,
                    ai_claim_expires_at: expiresAt,

                    ...options.chat
                  }
            };
          }

          return {

            error: null,

            data: options.missingMessage

              ? null

              : {

                  id: messageId,
                  sender_type: "customer",
                  sender_id: "customer-a",
                  content: "How much is a shirt?",
                  created_at: createdAt,

                  ...options.target
                }
          };
        },

        then(resolve, reject) {

          const data = options.history || [

            {
              sender_type: "ai",
              content: "Welcome to JCN.",
              created_at: time(now - 2000)
            },

            {
              sender_type: "customer",
              content: "Hello",
              created_at: time(now - 3000)
            }
          ];

          return Promise.resolve({

            data,
            error: null

          }).then(resolve, reject);
        }
      };

      return builder;
    }
  };

  const service = createDispatchService(

    database,

    {

      clock: () => currentTime,

      providerTimeoutMs:
        options.timeoutMs || 200,

      async generateReply(input) {

        providerCalls.push(input);

        if (options.providerFailure) {
          throw new Error(
            "Sensitive provider error"
          );
        }

        if (options.providerHangs) {
          return new Promise(() => {});
        }

        if (options.expireDuringProvider) {
          currentTime = now + 45001;
        }

        return Object.hasOwn(
          options,
          "reply"
        )

          ? options.reply

          : "  Please choose your garment.  ";
      }
    }
  );

  return {

    service,
    calls,
    queries,
    providerCalls,

    finishCalls() {

      return calls.filter(call =>

        call.name ===
          "jcn_support_finish_ai_v1"
      );
    }
  };
}

function run(f) {
  return f.service.run(chatId, 4);
}

function isUnavailable(error) {

  return error instanceof DispatchError &&
    error.statusCode === 503 &&
    !error.message.includes("Sensitive");
}

test("01 - AI claim produces and saves a reply", async () => {

  const f = fixture();

  const result = await run(f);

  assert.equal(result.action, "AI_REPLIED");
  assert.equal(result.messageId, replyId);
  assert.equal(result.replyToId, messageId);
  assert.equal(result.requiresRecheck, true);

  assert.deepEqual(
    f.finishCalls()[0].args,
    {
      p_conversation_id: chatId,
      p_claim_token: token,
      p_content: "Please choose your garment.",
      p_metadata: {
        source: "jcn_smart_support"
      }
    }
  );
});

test("02 - Claim token never appears in result", async () => {

  const f = fixture();

  const result = await run(f);

  assert.ok(
    !JSON.stringify(result).includes(token)
  );
});

test("03 - Provider receives only limited chat context", async () => {

  const f = fixture();

  await run(f);

  const input = f.providerCalls[0];

  assert.equal(
    input.message,
    "How much is a shirt?"
  );

  assert.equal(
    input.history[0].content,
    "Hello"
  );

  assert.equal(
    input.history[1].content,
    "Welcome to JCN."
  );

  assert.equal(input.claimToken, undefined);
  assert.equal(input.customerId, undefined);
  assert.equal(input.category, "general");
});

test("04 - Database context scoped to claimed conversation", async () => {

  const f = fixture();

  await run(f);

  assert.deepEqual(
    f.queries[0].filters,
    [
      ["eq", "id", chatId],
      ["eq", "ai_claim_token", token]
    ]
  );

  assert.ok(
    f.queries[1].filters.some(filter =>
      filter[1] === "sender_id" &&
      filter[2] === "customer-a"
    )
  );

  assert.equal(
    f.queries[2].maximum,
    10
  );

  assert.ok(
    f.queries[2].filters.some(filter =>
      filter[0] === "lt" &&
      filter[1] === "created_at" &&
      filter[2] === createdAt
    )
  );
});

const inactive = [

  [
    "05 - Disabled or conflicting dispatch",
    null,
    "CONFLICT"
  ],

  [
    "06 - Waiting queue does not call AI",
    {
      action: "WAIT_HUMAN",
      state: "waiting",
      version: 5,
      message_id: messageId,
      waiting_since: time(now),
      deadline: time(now + 60000)
    },
    "WAIT_HUMAN"
  ],

  [
    "07 - Human-only queue permits null deadline",
    {
      action: "WAIT_HUMAN",
      state: "waiting",
      version: 4,
      message_id: messageId,
      waiting_since: time(now),
      deadline: null
    },
    "WAIT_HUMAN"
  ],

  [
    "08 - Human ownership prevents AI request",
    {
      action: "HUMAN_OWNED",
      state: "human",
      version: 4,
      agent_id: "agent-a",
      message_id: messageId
    },
    "HUMAN_OWNED"
  ],

  [
    "09 - Active lease defers new provider request",
    {
      action: "DEFER",
      state: "ai",
      version: 4,
      retry_at: expiresAt
    },
    "DEFER"
  ],

  [
    "10 - Reconciliation requests fresh evaluation",
    {
      action: "RECHECK",
      state: "ai",
      version: 5
    },
    "RECHECK"
  ],

  [
    "11 - Idle conversation performs no AI request",
    {
      action: "IDLE",
      state: "ai",
      version: 4
    },
    "IDLE"
  ],

  [
    "12 - Resolved conversation remains closed",
    {
      action: "CLOSED",
      state: "resolved",
      version: 4
    },
    "CLOSED"
  ]
];

for (
  const [name, dispatch, expected]
  of inactive
) {

  test(name, async () => {

    const f = fixture({ dispatch });

    const result = await run(f);

    assert.equal(
      result.action,
      expected
    );

    assert.equal(f.calls.length, 1);
    assert.equal(f.providerCalls.length, 0);
    assert.equal(f.finishCalls().length, 0);
  });
}

test("13 - Missing claimed conversation stops execution", async () => {

  const f = fixture({
    missingChat: true
  });

  assert.equal(
    (await run(f)).action,
    "CONFLICT"
  );

  assert.equal(f.providerCalls.length, 0);
});

test("14 - Mismatched lease target blocked", async () => {

  const f = fixture({
    chat: {
      ai_reply_to: otherId
    }
  });

  assert.equal(
    (await run(f)).action,
    "CONFLICT"
  );

  assert.equal(f.providerCalls.length, 0);
});

test("15 - Restricted customer blocks provider", async () => {

  const f = fixture({
    restricted: true
  });

  assert.equal(
    (await run(f)).action,
    "CONFLICT"
  );

  assert.equal(f.providerCalls.length, 0);
});

test("16 - Missing customer message is rejected", async () => {

  const f = fixture({
    missingMessage: true
  });

  assert.equal(
    (await run(f)).action,
    "CONFLICT"
  );

  assert.equal(f.providerCalls.length, 0);
});

test("17 - Foreign sender identity is rejected", async () => {

  const f = fixture({

    target: {
      sender_id: "customer-b"
    }
  });

  assert.equal(
    (await run(f)).action,
    "CONFLICT"
  );

  assert.equal(f.providerCalls.length, 0);
});

test("18 - Provider error leaves message unanswered", async () => {

  const f = fixture({
    providerFailure: true
  });

  const result = await run(f);

  assert.equal(
    result.action,
    "RETRY_LATER"
  );

  assert.equal(
    result.reason,
    "provider_unavailable"
  );

  assert.equal(
    result.retryAt,
    expiresAt
  );

  assert.equal(f.finishCalls().length, 0);

  assert.ok(
    !JSON.stringify(result).includes(
      "Sensitive"
    )
  );
});

test("19 - Provider timeout aborts signal", async () => {

  const f = fixture({
    providerHangs: true,
    timeoutMs: 10
  });

  assert.equal(
    (await run(f)).action,
    "RETRY_LATER"
  );

  assert.equal(
    f.providerCalls[0].signal.aborted,
    true
  );

  assert.equal(f.finishCalls().length, 0);
});

test("20 - Invalid provider replies are not persisted", async () => {

  for (const reply of [
    null,
    "",
    "   ",
    {},
    "x".repeat(6001),
    "\u0000"
  ]) {

    const f = fixture({ reply });

    const result = await run(f);

    assert.equal(
      result.reason,
      "invalid_provider_reply"
    );

    assert.equal(f.finishCalls().length, 0);
  }
});

test("21 - Expired lease prevents late completion", async () => {

  const f = fixture({
    expireDuringProvider: true
  });

  const result = await run(f);

  assert.equal(
    result.reason,
    "lease_expiring"
  );

  assert.equal(f.finishCalls().length, 0);
});

test("22 - Customer restriction rechecked before completion", async () => {

  const f = fixture({
    restrictBeforeFinish: true
  });

  assert.equal(
    (await run(f)).action,
    "CONFLICT"
  );

  assert.equal(f.finishCalls().length, 0);
});

test("23 - Rejected completion is not automatically retried", async () => {

  const f = fixture({
    finishConflict: true
  });

  assert.equal(
    (await run(f)).action,
    "CONFLICT"
  );

  assert.equal(f.finishCalls().length, 1);
});

test("24 - Dispatch database error is sanitized", async () => {

  const f = fixture({
    errorRpc: "jcn_support_dispatch_v1"
  });

  await assert.rejects(
    () => run(f),
    isUnavailable
  );
});

test("25 - Context query error is sanitized", async () => {

  const f = fixture({
    readError: true
  });

  await assert.rejects(
    () => run(f),
    isUnavailable
  );

  assert.equal(f.providerCalls.length, 0);
});

test("26 - Completion database error is not retried", async () => {

  const f = fixture({
    errorRpc: "jcn_support_finish_ai_v1"
  });

  await assert.rejects(
    () => run(f),
    isUnavailable
  );

  assert.equal(f.finishCalls().length, 1);
});

test("27 - Unexpected action and version rejected", async () => {

  for (const dispatch of [

    {
      action: "UNKNOWN",
      state: "ai",
      version: 4
    },

    {
      action: "CLAIM_AI",
      state: "ai",
      version: 99
    },

    {
      action: "CLOSED",
      state: "human",
      version: 4
    }
  ]) {

    const f = fixture({ dispatch });

    await assert.rejects(
      () => run(f),
      isUnavailable
    );

    assert.equal(f.providerCalls.length, 0);
  }
});

test("28 - Invalid dispatch input blocked before database", async () => {

  const f = fixture();

  for (const version of [
    -1,
    null,
    1.5,
    Number.MAX_SAFE_INTEGER
  ]) {

    await assert.rejects(

      () => f.service.run(
        chatId,
        version
      ),

      error => error.statusCode === 400
    );
  }

  await assert.rejects(

    () => f.service.run("invalid", 4),

    error => error.statusCode === 400
  );

  assert.equal(f.calls.length, 0);
});

test("29 - Future history is rejected", async () => {

  const f = fixture({

    history: [
      {
        sender_type: "customer",
        content: "Future message",
        created_at: time(now + 1000)
      }
    ]
  });

  await assert.rejects(
    () => run(f),
    isUnavailable
  );

  assert.equal(f.providerCalls.length, 0);
});

test("30 - Internal service contract is restricted", () => {

  const f = fixture();

  assert.deepEqual(
    Object.keys(f.service),
    ["run"]
  );

  assert.equal(
    Object.isFrozen(f.service),
    true
  );

  assert.throws(

    () => createDispatchService({}),

    TypeError
  );
});