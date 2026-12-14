"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createCustomerSupportService,
  CustomerSupportError
} = require(
  "../backend/services/jcn-support-customer"
);

const chatId =
  "10000000-0000-4000-8000-000000000001";

const messageId =
  "20000000-0000-4000-8000-000000000001";

const key =
  "30000000-0000-4000-8000-000000000001";

const otherId =
  "40000000-0000-4000-8000-000000000001";

const createdAt =
  "2026-12-14T00:00:00Z";

const actor = {
  id: "customer-a",
  role: "customer",
  status: "active"
};

function fixture(options = {}) {

  const calls = [];

  const service = createCustomerSupportService({

    async rpc(name, args) {

      calls.push({ name, args });

      if (options.throwError) {
        throw new Error(
          "Sensitive connection information"
        );
      }

      if (options.databaseError) {
        return {
          data: null,
          error: {
            message: "Sensitive SQL information"
          }
        };
      }

      if (options.conflict) {
        return {
          data: null,
          error: null
        };
      }

      let data;

      switch (name) {

        case "jcn_support_open_customer_v1":

          data = {
            conversation_id: chatId,
            state: "ai",
            category: "general",
            version: 0,
            first_answered: false,
            created_at: createdAt
          };

          break;

        case "jcn_support_append_customer_v1":

          data = {
            conversation_id: chatId,
            message_id: messageId,
            client_message_id: key,
            version: 1,
            state: "ai",
            duplicate: false
          };

          break;

        case "jcn_support_customer_history_v1":

          data = {
            conversation_id: chatId,
            state: "ai",
            version: 1,
            messages: [
              {
                id: messageId,
                sender_type: "customer",
                content: "Test question",
                created_at: createdAt,
                reply_to_id: null,
                client_message_id: key
              }
            ],
            next_before_message_id: null
          };

          break;

        default:

          throw new Error(
            "Unexpected RPC"
          );
      }

      return {
        data: {
          ...data,
          ...options.response
        },
        error: null
      };
    }
  });

  return {
    service,
    calls
  };
}

function errorCode(code, statusCode) {

  return error =>
    error instanceof CustomerSupportError &&
    error.code === code &&
    error.statusCode === statusCode;
}

test("01 - Open uses authenticated customer identity", async () => {

  const f = fixture();

  const result = await f.service.open(actor);

  assert.deepEqual(
    f.calls[0],
    {
      name: "jcn_support_open_customer_v1",
      args: {
        p_customer_id: actor.id
      }
    }
  );

  assert.equal(result.conversationId, chatId);
  assert.equal(result.firstAnswered, false);
});

test("02 - Append stores normalized customer message", async () => {

  const f = fixture();

  const result = await f.service.append(
    actor,
    chatId,
    key,
    "  Test question  "
  );

  assert.deepEqual(
    f.calls[0],
    {
      name: "jcn_support_append_customer_v1",
      args: {
        p_customer_id: actor.id,
        p_conversation_id: chatId,
        p_client_message_id: key,
        p_content: "Test question"
      }
    }
  );

  assert.equal(result.messageId, messageId);
  assert.equal(result.duplicate, false);
});

test("03 - Retry preserves original message ID", async () => {

  const f = fixture({
    response: {
      duplicate: true
    }
  });

  const result = await f.service.append(
    actor,
    chatId,
    key,
    "Test question"
  );

  assert.equal(result.messageId, messageId);
  assert.equal(result.duplicate, true);
});

test("04 - History is scoped to authenticated customer", async () => {

  const f = fixture();

  const result = await f.service.history(
    actor,
    chatId
  );

  assert.deepEqual(
    f.calls[0],
    {
      name: "jcn_support_customer_history_v1",
      args: {
        p_customer_id: actor.id,
        p_conversation_id: chatId,
        p_before_message_id: null,
        p_limit: 30
      }
    }
  );

  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].id, messageId);
});

test("05 - History cursor and limit forwarded", async () => {

  const f = fixture();

  await f.service.history(
    actor,
    chatId,
    {
      beforeMessageId: otherId,
      limit: 10
    }
  );

  assert.equal(
    f.calls[0].args.p_before_message_id,
    otherId
  );

  assert.equal(
    f.calls[0].args.p_limit,
    10
  );
});

test("06 - Missing customer identity blocked", async () => {

  const f = fixture();

  await assert.rejects(
    () => f.service.open(null),
    errorCode("FORBIDDEN", 403)
  );

  assert.equal(f.calls.length, 0);
});

test("07 - Management roles cannot impersonate customer", async () => {

  const f = fixture();

  for (const role of [
    "admin",
    "cashier",
    "inventory_staff",
    "graphic_designer"
  ]) {

    await assert.rejects(
      () => f.service.open({
        ...actor,
        role
      }),
      errorCode("FORBIDDEN", 403)
    );
  }

  assert.equal(f.calls.length, 0);
});

test("08 - Restricted customer blocked", async () => {

  const f = fixture();

  await assert.rejects(
    () => f.service.open({
      ...actor,
      status: "restricted"
    }),
    errorCode("FORBIDDEN", 403)
  );

  assert.equal(f.calls.length, 0);
});

test("09 - Invalid customer account IDs rejected", async () => {

  const f = fixture();

  for (const id of [
    null,
    "",
    "   ",
    {},
    true,
    "x".repeat(129),
    "invalid\u0000id"
  ]) {

    await assert.rejects(
      () => f.service.open({
        ...actor,
        id
      }),
      errorCode("FORBIDDEN", 403)
    );
  }

  assert.equal(f.calls.length, 0);
});

test("10 - Invalid conversation ID rejected", async () => {

  const f = fixture();

  await assert.rejects(
    () => f.service.append(
      actor,
      "invalid-id",
      key,
      "Message"
    ),
    errorCode("INVALID_INPUT", 400)
  );

  assert.equal(f.calls.length, 0);
});

test("11 - Invalid client message key rejected", async () => {

  const f = fixture();

  await assert.rejects(
    () => f.service.append(
      actor,
      chatId,
      null,
      "Message"
    ),
    errorCode("INVALID_INPUT", 400)
  );

  assert.equal(f.calls.length, 0);
});

test("12 - Empty and oversized messages rejected", async () => {

  const f = fixture();

  for (const content of [
    "",
    " \n\t ",
    null,
    "x".repeat(601),
    "\u0000"
  ]) {

    await assert.rejects(
      () => f.service.append(
        actor,
        chatId,
        key,
        content
      ),
      errorCode("INVALID_INPUT", 400)
    );
  }

  assert.equal(f.calls.length, 0);
});

test("13 - History limit constrained", async () => {

  const f = fixture();

  for (const limit of [
    0,
    51,
    1.5,
    "10",
    null
  ]) {

    await assert.rejects(
      () => f.service.history(
        actor,
        chatId,
        { limit }
      ),
      errorCode("INVALID_INPUT", 400)
    );
  }

  assert.equal(f.calls.length, 0);
});

test("14 - Invalid history cursor rejected", async () => {

  const f = fixture();

  await assert.rejects(
    () => f.service.history(
      actor,
      chatId,
      { beforeMessageId: "invalid" }
    ),
    errorCode("INVALID_INPUT", 400)
  );

  assert.equal(f.calls.length, 0);
});

test("15 - State conflict does not retry mutation", async () => {

  const f = fixture({
    conflict: true
  });

  await assert.rejects(
    () => f.service.append(
      actor,
      chatId,
      key,
      "Message"
    ),
    errorCode("STATE_CONFLICT", 409)
  );

  assert.equal(f.calls.length, 1);
});

test("16 - Unavailable history returns generic not found", async () => {

  const f = fixture({
    conflict: true
  });

  await assert.rejects(
    () => f.service.history(
      actor,
      chatId
    ),
    errorCode("NOT_FOUND", 404)
  );
});

test("17 - Database error details sanitized", async () => {

  for (const options of [
    { databaseError: true },
    { throwError: true }
  ]) {

    const f = fixture(options);

    await assert.rejects(
      () => f.service.open(actor),
      error =>
        errorCode(
          "SUPPORT_UNAVAILABLE",
          503
        )(error) &&
        !error.message.includes("Sensitive")
    );
  }
});

test("18 - Unexpected conversation response rejected", async () => {

  const f = fixture({
    response: {
      conversation_id: otherId
    }
  });

  await assert.rejects(
    () => f.service.append(
      actor,
      chatId,
      key,
      "Message"
    ),
    errorCode("SUPPORT_UNAVAILABLE", 503)
  );
});

test("19 - Unexpected client message key rejected", async () => {

  const f = fixture({
    response: {
      client_message_id: otherId
    }
  });

  await assert.rejects(
    () => f.service.append(
      actor,
      chatId,
      key,
      "Message"
    ),
    errorCode("SUPPORT_UNAVAILABLE", 503)
  );
});

test("20 - Invalid database version rejected", async () => {

  const f = fixture({
    response: {
      version: -1
    }
  });

  await assert.rejects(
    () => f.service.open(actor),
    errorCode("SUPPORT_UNAVAILABLE", 503)
  );
});

test("21 - Safe numeric string versions supported", async () => {

  const f = fixture({
    response: {
      version: "7"
    }
  });

  const result = await f.service.open(actor);

  assert.equal(result.version, 7);
});

test("22 - Resolved history remains readable", async () => {

  const f = fixture({
    response: {
      state: "resolved"
    }
  });

  const result = await f.service.history(
    actor,
    chatId
  );

  assert.equal(result.state, "resolved");
  assert.equal(result.messages.length, 1);
});

test("23 - Closed conversation duplicate retry supported", async () => {

  const f = fixture({
    response: {
      state: "resolved",
      duplicate: true
    }
  });

  const result = await f.service.append(
    actor,
    chatId,
    key,
    "Test question"
  );

  assert.equal(result.duplicate, true);
  assert.equal(result.state, "resolved");
});

test("24 - New message in resolved chat response rejected", async () => {

  const f = fixture({
    response: {
      state: "resolved",
      duplicate: false
    }
  });

  await assert.rejects(
    () => f.service.append(
      actor,
      chatId,
      key,
      "Message"
    ),
    errorCode("SUPPORT_UNAVAILABLE", 503)
  );
});

test("25 - Invalid message sender rejected", async () => {

  const f = fixture({
    response: {
      messages: [
        {
          id: messageId,
          sender_type: "invalid-role",
          content: "Message",
          created_at: createdAt,
          reply_to_id: null,
          client_message_id: null
        }
      ]
    }
  });

  await assert.rejects(
    () => f.service.history(
      actor,
      chatId
    ),
    errorCode("SUPPORT_UNAVAILABLE", 503)
  );
});

test("26 - Duplicate history entries rejected", async () => {

  const message = {
    id: messageId,
    sender_type: "customer",
    content: "Message",
    created_at: createdAt,
    reply_to_id: null,
    client_message_id: key
  };

  const f = fixture({
    response: {
      messages: [message, message]
    }
  });

  await assert.rejects(
    () => f.service.history(
      actor,
      chatId
    ),
    errorCode("SUPPORT_UNAVAILABLE", 503)
  );
});

test("27 - Invalid next-page cursor rejected", async () => {

  const f = fixture({
    response: {
      next_before_message_id: otherId
    }
  });

  await assert.rejects(
    () => f.service.history(
      actor,
      chatId,
      { limit: 1 }
    ),
    errorCode("SUPPORT_UNAVAILABLE", 503)
  );
});

test("28 - Valid next-page cursor retained", async () => {

  const f = fixture({
    response: {
      next_before_message_id: messageId
    }
  });

  const result = await f.service.history(
    actor,
    chatId,
    { limit: 1 }
  );

  assert.equal(
    result.nextBeforeMessageId,
    messageId
  );
});

test("29 - Internal message metadata not exposed", async () => {

  const f = fixture({
    response: {

      private_data: "internal",

      messages: [
        {
          id: messageId,
          sender_type: "agent",
          sender_id: "private-agent-id",
          content: "Human support response",
          created_at: createdAt,
          reply_to_id: null,
          client_message_id: key,
          metadata: {
            private_notes: "internal"
          }
        }
      ]
    }
  });

  const result = await f.service.history(
    actor,
    chatId
  );

  assert.equal(result.private_data, undefined);
  assert.equal(result.messages[0].sender_id, undefined);
  assert.equal(result.messages[0].metadata, undefined);
  assert.equal(result.messages[0].clientMessageId, null);
});

test("30 - Public contract has explicit methods only", () => {

  const f = fixture();

  assert.deepEqual(
    Object.keys(f.service).sort(),
    ["append", "history", "open"]
  );

  assert.equal(
    Object.isFrozen(f.service),
    true
  );

  assert.throws(
    () => createCustomerSupportService({}),
    TypeError
  );
});