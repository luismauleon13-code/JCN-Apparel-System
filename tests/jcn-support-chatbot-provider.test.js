"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const {

  createChatbotProvider,

  createSupportChatbotDispatch,

  normalizeMetadata

} = require(
  "../backend/services/jcn-support-chatbot-provider"
);

const server = fs.readFileSync(
  path.join(__dirname, "..", "server.js"),
  "utf8"
);

const startMarker =
  "// JCN SHARED CHATBOT ENGINE - BEGIN";

const endMarker =
  "// JCN SHARED CHATBOT ENGINE - END";

const start = server.indexOf(startMarker);
const end = server.indexOf(endMarker);

assert.ok(start >= 0 && end > start);

assert.equal(
  server.split(startMarker).length,
  2
);

assert.equal(
  server.split(endMarker).length,
  2
);

// Compile the complete actual handler once.
// Never execute the rest of server.js.

const handlerScript = new vm.Script(

  "(" + server.slice(
    start + startMarker.length,
    end
  ).trim() + ")",

  {
    filename: "actual-shared-chatbot.js"
  }
);

console.log(
  "PASS: Complete existing chatbot handler compiled."
);


const customerId = "synthetic-customer";

const sampleDesign = {
  title: "Sample concept",
  elements: []
};

function input(overrides = {}) {

  return {

    customerId,

    message: "How can I pay?",

    category: "general",

    history: [],

    ...overrides
  };
}


function actualHandler(options = {}) {

  const calls = [];

  const engine = {

    parseIntent(message) {

      calls.push({
        name: "parseIntent",
        message
      });

      return options.catalog
        ? { type: "recommendation" }
        : null;
    },

    buildReply(products) {

      calls.push({
        name: "buildReply",
        products
      });

      return {
        reply: "Catalog recommendation",
        design_concept: sampleDesign,
        design_source: "template"
      };
    }
  };

  const inventory = {

    productionCatalogToolsEnabled() {
      return options.production === true;
    },

    stagingEnabled() {
      return options.staging === true;
    },

    async enrichCatalog(products) {

      calls.push({
        name: "enrichCatalog"
      });

      return products;
    }
  };

  const assistant = {

    async enhance(products, intent, context) {

      calls.push({

        name: "enhance",

        customerId: context.customerId
      });

      return {

        reply: "Design concept recommendation",

        mode: "catalog-ai",

        design_source: "ai",

        design_concept: sampleDesign
      };
    }
  };

  const supabase = {

    from(table) {

      assert.equal(table, "products");

      calls.push({
        name: "products"
      });

      return {

        select() {
          return this;
        },

        order() {
          return this;
        },

        async limit(limit) {

          assert.equal(limit, 200);

          return {

            data: [
              { id: "synthetic-product" }
            ],

            error: options.catalogError

              ? {
                  message: "Private database error"
                }

              : null
          };
        }
      };
    }
  };

  const context = vm.createContext({

    process: {
      env: {}
    },

    supabase,

    console: {
      error() {}
    },

    require(name) {

      const modules = {

        "./backend/services/jcn-chatbot-recommendations":
          engine,

        "./backend/services/jcn-variant-inventory":
          inventory,

        "./backend/services/jcn-chatbot-generative":
          assistant
      };

      assert.ok(
        Object.hasOwn(modules, name),
        "Unexpected dependency"
      );

      return modules[name];
    }
  });

  const handler = handlerScript.runInContext(
    context,
    { timeout: 1000 }
  );

  return {
    handler,
    provider: createChatbotProvider(handler),
    calls
  };
}


test("01 - Legacy route retains customer authentication", () => {

  assert.ok(server.includes(

    'app.post("/api/chatbot", verifyCustomerToken, jcnLegacyChatbotHandler);'
  ));

  assert.equal(

    (
      server.match(
        /app\.post\("\/api\/chatbot"/g
      ) || []
    ).length,

    1
  );
});


test("02 - Actual payment FAQ preserved", async () => {

  const f = actualHandler();

  const result = await f.provider(
    input()
  );

  assert.equal(
    result.metadata.mode,
    "faq"
  );

  assert.equal(
    result.metadata.category,
    "payment"
  );

  assert.match(
    result.reply,
    /PayPal|COD/i
  );
});


test("03 - Actual order FAQ preserved", async () => {

  const f = actualHandler();

  const result = await f.provider(

    input({
      message: "Where is my order?"
    })
  );

  assert.equal(
    result.metadata.category,
    "order"
  );

  assert.ok(result.reply.length > 0);
});


test("04 - Actual customization FAQ preserved", async () => {

  const f = actualHandler();

  const result = await f.provider(

    input({
      message: "How do I customize my shirt?"
    })
  );

  assert.equal(result.metadata.mode, "faq");

  assert.match(
    result.reply,
    /customiz|design/i
  );
});


test("05 - Actual general FAQ remains available", async () => {

  const f = actualHandler();

  const result = await f.provider(

    input({
      message: "Hello there"
    })
  );

  assert.equal(
    result.metadata.category,
    "general"
  );
});


test("06 - Existing production recommendation path reused", async () => {

  const f = actualHandler({

    catalog: true,

    production: true
  });

  const result = await f.provider(
    input()
  );

  assert.equal(
    result.reply,
    "Catalog recommendation"
  );

  assert.equal(
    result.metadata.mode,
    "catalog"
  );

  assert.ok(
    f.calls.some(
      call => call.name === "buildReply"
    )
  );

  assert.ok(
    !f.calls.some(
      call => call.name === "enhance"
    )
  );
});


test("07 - Existing design generation receives verified customer identity", async () => {

  const f = actualHandler({

    catalog: true,

    staging: true
  });

  const result = await f.provider(
    input()
  );

  assert.equal(
    result.metadata.mode,
    "catalog-ai"
  );

  assert.deepEqual(
    result.metadata.design_concept,
    sampleDesign
  );

  assert.equal(

    f.calls.find(
      call => call.name === "enhance"
    ).customerId,

    customerId
  );
});


test("08 - Catalog failure produces no fabricated reply", async () => {

  const f = actualHandler({

    catalog: true,

    production: true,

    catalogError: true
  });

  await assert.rejects(

    () => f.provider(input()),

    error =>

      error.message ===
        "JCN chatbot response is unavailable."
  );
});


test("09 - Invalid input never invokes handler", async () => {

  let calls = 0;

  const provider = createChatbotProvider(
    async () => {
      calls++;
    }
  );

  for (const overrides of [

    { customerId: "" },

    { message: "" },

    { message: "x".repeat(601) },

    { history: Array(11).fill({}) }

  ]) {

    await assert.rejects(
      () => provider(input(overrides))
    );
  }

  assert.equal(calls, 0);
});


test("10 - History converted to existing chatbot format", async () => {

  let captured;

  const provider = createChatbotProvider(
    async (req, res) => {

      captured = req;

      res.json({

        success: true,

        reply: "Reply",

        mode: "faq"
      });
    }
  );

  await provider(

    input({

      history: [

        {
          senderType: "customer",
          content: "Question"
        },

        {
          senderType: "agent",
          content: "Human reply"
        },

        {
          senderType: "ai",
          content: "Assistant reply"
        }
      ]
    })
  );

  assert.deepEqual(

    captured.body.history,

    [

      {
        role: "user",
        content: "Question"
      },

      {
        role: "assistant",
        content: "Human reply"
      },

      {
        role: "assistant",
        content: "Assistant reply"
      }
    ]
  );

  assert.deepEqual(
    captured.customer,
    { id: customerId }
  );
});


test("11 - Private top-level provider fields excluded", () => {

  const metadata = normalizeMetadata({

    mode: "catalog",

    category: "product",

    design_concept: sampleDesign,

    claim_token: "private-token",

    customer_id: "private-customer",

    credentials: "private-credentials"
  });

  assert.deepEqual(

    metadata,

    {

      mode: "catalog",

      category: "product",

      design_concept: sampleDesign
    }
  );
});


test("12 - Oversized design metadata rejected", () => {

  assert.throws(

    () => normalizeMetadata({

      design_concept: {

        text: "x".repeat(17000)
      }
    })
  );
});


test("13 - Aborted operation does not invoke chatbot", async () => {

  let calls = 0;

  const controller = new AbortController();
  controller.abort();

  const provider = createChatbotProvider(
    async () => {
      calls++;
    }
  );

  await assert.rejects(

    () => provider(

      input({
        signal: controller.signal
      })
    )
  );

  assert.equal(calls, 0);
});


// Full dispatch composition using mocked database
// transport and the actual shared chatbot handler.

const chat =
  "10000000-0000-4000-8000-000000000001";

const message =
  "20000000-0000-4000-8000-000000000001";

const token =
  "30000000-0000-4000-8000-000000000001";

const saved =
  "40000000-0000-4000-8000-000000000001";

const now = 1700000000000;

const expiresAt =
  new Date(now + 45000).toISOString();

function dispatchDatabase() {

  const calls = [];

  const db = {

    async rpc(name, args) {

      calls.push({ name, args });

      let data;

      switch (name) {

        case "jcn_support_dispatch_v1":

          data = {

            action: "CLAIM_AI",

            version: 5,

            state: "ai",

            message_id: message,

            claim_token: token,

            expires_at: expiresAt
          };

          break;

        case "jcn_support_customer_allowed_v1":

          assert.equal(
            args.p_customer_id,
            customerId
          );

          data = true;

          break;

        case "jcn_support_finish_ai_v1":

          data = saved;

          break;

        default:

          throw new Error("Unexpected RPC");
      }

      return {
        data,
        error: null
      };
    },

    from(table) {

      return {

        select() {
          return this;
        },

        eq() {
          return this;
        },

        in() {
          return this;
        },

        lt() {
          return this;
        },

        order() {
          return this;
        },

        limit() {
          return this;
        },

        async maybeSingle() {

          const data =

            table === "jcn_support_conversations"

              ? {

                  id: chat,

                  customer_id: customerId,

                  category: "general",

                  state: "ai",

                  ai_reply_to: message,

                  ai_claim_expires_at: expiresAt
                }

              : {

                  id: message,

                  sender_type: "customer",

                  sender_id: customerId,

                  content: "Recommend a design",

                  created_at:
                    new Date(now - 1000)
                      .toISOString()
                };

          return {
            data,
            error: null
          };
        },

        then(resolve, reject) {

          return Promise.resolve({

            data: [],

            error: null

          }).then(resolve, reject);
        }
      };
    }
  };

  return {
    db,
    calls
  };
}


test("14 - Dispatch invokes actual shared chatbot and saves metadata", async () => {

  const f = actualHandler({

    catalog: true,

    staging: true
  });

  const database = dispatchDatabase();

  const service = createSupportChatbotDispatch(

    database.db,

    f.handler,

    {
      clock: () => now
    }
  );

  const result = await service.run(
    chat,
    4
  );

  assert.equal(
    result.action,
    "AI_REPLIED"
  );

  assert.equal(result.messageId, saved);

  assert.ok(
    !JSON.stringify(result).includes(token)
  );

  const finish = database.calls.find(

    call => call.name ===
      "jcn_support_finish_ai_v1"
  );

  assert.equal(
    finish.args.p_claim_token,
    token
  );

  assert.equal(

    finish.args.p_content,

    "Design concept recommendation"
  );

  assert.deepEqual(

    finish.args.p_metadata,

    {

      mode: "catalog-ai",

      design_source: "ai",

      design_concept: sampleDesign,

      source: "jcn_smart_support"
    }
  );
});


test("15 - Shared chatbot failure keeps customer message pending", async () => {

  const database = dispatchDatabase();

  const f = actualHandler({

    catalog: true,

    production: true,

    catalogError: true
  });

  const service = createSupportChatbotDispatch(

    database.db,

    f.handler,

    {
      clock: () => now
    }
  );

  const result = await service.run(
    chat,
    4
  );

  assert.equal(
    result.action,
    "RETRY_LATER"
  );

  assert.ok(

    !database.calls.some(

      call => call.name ===
        "jcn_support_finish_ai_v1"
    )
  );
});


test("16 - Invalid shared chatbot dependency rejected", () => {

  assert.throws(
    () => createChatbotProvider(null),
    TypeError
  );
});