"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createCustomerSupportService } = require(
  "../backend/services/jcn-support-customer"
);

const { create } = require(
  "../customer/js/jcn-smart-support-client"
);

const CHAT = "10000000-0000-4000-8000-000000000001";
const MESSAGE = "10000000-0000-4000-8000-000000000002";

const ACTOR = {
  id: "customer-a",
  role: "customer",
  status: "active"
};

const TIME = "2026-12-14T00:00:00Z";

const DESIGN = {
  title: "Urban Expression",
  text: "MAKE YOUR MARK",
  description: "Bold typography.",
  placement: "front"
};

function databaseFixture(value, sender = "ai") {

  return {

    conversation_id: CHAT,

    version: 1,

    state: "ai",

    messages: [{

      id: MESSAGE,

      sender_type: sender,

      content: "Original message",

      created_at: TIME,

      reply_to_id: null,

      client_message_id: null,

      design_concept: value,

      metadata: {
        secret: "private-value"
      }
    }],

    next_before_message_id: null
  };
}

function serviceFixture(value, sender = "ai") {

  return createCustomerSupportService({

    async rpc(name, args) {

      assert.equal(
        name,
        "jcn_support_customer_history_v1"
      );

      assert.equal(
        args.p_customer_id,
        ACTOR.id
      );

      return {

        data: databaseFixture(value, sender),

        error: null
      };
    }
  });
}

async function history(value, sender = "ai") {

  const service = serviceFixture(value, sender);

  return service.history(ACTOR, CHAT);
}

async function browser(value, sender = "ai") {

  const client = create({

    readSession: () => ({
      id: ACTOR.id,
      token: "synthetic-token"
    }),

    randomUUID: () => MESSAGE,

    async fetchImpl(url) {

      let data;

      if (url.endsWith("/open")) {

        data = {

          conversationId: CHAT,

          state: "ai",

          version: 1
        };

      } else {

        data = {

          conversationId: CHAT,

          state: "ai",

          version: 1,

          messages: [{

            id: MESSAGE,

            senderType: sender,

            content: "Original message",

            createdAt: TIME,

            replyToId: null,

            clientMessageId: null,

            designConcept: value
          }],

          nextBeforeMessageId: null
        };
      }

      return {

        ok: true,

        async json() {

          return {
            success: true,
            data
          };
        }
      };
    }
  });

  try {

    await client.refresh();

    return client.snapshot();

  } finally {

    client.dispose();
  }
}

test("01 - Backend returns existing valid design concept", async () => {

  const result = await history(DESIGN);

  assert.deepEqual(
    result.messages[0].designConcept,
    DESIGN
  );
});

test("02 - Unknown design and private metadata stripped", async () => {

  const result = await history({

    ...DESIGN,

    secret: "private-design-value",

    href: "https://example.invalid"
  });

  assert.deepEqual(
    result.messages[0].designConcept,
    DESIGN
  );

  assert.ok(
    !JSON.stringify(result).includes("private")
  );
});

test("03 - Non-AI sender cannot expose design concept", async () => {

  for (const sender of [
    "customer",
    "agent",
    "system"
  ]) {

    const result = await history(DESIGN, sender);

    assert.equal(
      result.messages[0].designConcept,
      undefined
    );
  }
});

test("04 - Invalid design does not break ordinary chat history", async () => {

  const invalid = [

    null,

    [],

    {},

    "invalid",

    { ...DESIGN, title: "" },

    { ...DESIGN, text: 123 },

    { ...DESIGN, text: "x".repeat(41) },

    { ...DESIGN, description: "x".repeat(241) },

    { ...DESIGN, placement: "back" },

    { ...DESIGN, text: "<script>" },

    { ...DESIGN, text: "javascript:alert(1)" },

    { ...DESIGN, text: "https://example.invalid" }
  ];

  for (const value of invalid) {

    const result = await history(value);

    assert.equal(
      result.messages[0].designConcept,
      undefined
    );

    assert.equal(
      result.messages[0].content,
      "Original message"
    );
  }
});

test("05 - Browser receives valid design during synchronization", async () => {

  const result = await browser(DESIGN);

  assert.deepEqual(
    result.messages[0].designConcept,
    DESIGN
  );
});

test("06 - Browser independently validates unsafe design", async () => {

  const result = await browser({

    ...DESIGN,

    text: "<img src=x onerror=alert(1)>"
  });

  assert.equal(
    result.messages[0].designConcept,
    undefined
  );

  assert.equal(
    result.messages[0].content,
    "Original message"
  );
});

test("07 - Browser excludes forged customer design metadata", async () => {

  const result = await browser(
    DESIGN,
    "customer"
  );

  assert.equal(
    result.messages[0].designConcept,
    undefined
  );
});

test("08 - Browser projects four immutable design fields", async () => {

  const result = await browser({

    ...DESIGN,

    privateToken: "do-not-expose"
  });

  const concept = result.messages[0].designConcept;

  assert.deepEqual(concept, DESIGN);

  assert.equal(
    Object.isFrozen(concept),
    true
  );

  assert.ok(
    !JSON.stringify(result).includes("do-not-expose")
  );
});

test("09 - Legacy messages remain compatible", async () => {

  const result = await browser(undefined);

  assert.equal(
    result.messages[0].designConcept,
    undefined
  );

  assert.equal(
    result.messages[0].content,
    "Original message"
  );
});

test("10 - Whitespace normalized without changing original reply", async () => {

  const result = await history({

    ...DESIGN,

    text: "  MAKE YOUR MARK  "
  });

  assert.equal(
    result.messages[0].designConcept.text,
    DESIGN.text
  );

  assert.equal(
    result.messages[0].content,
    "Original message"
  );
});