"use strict";

const test = require("node:test");

const assert = require(
  "node:assert/strict"
);

const {

  create

} = require(
  "../customer/js/jcn-smart-support-client"
);

const CHAT =
  "10000000-0000-4000-8000-000000000001";

const CHAT2 =
  "10000000-0000-4000-8000-000000000002";

const CLIENT_ID =
  "20000000-0000-4000-8000-000000000001";

const BASE =
  "/api/customer/support/conversations";

function messageId(n) {

  return (

    "30000000-0000-4000-8000-" +

    String(n).padStart(12, "0")
  );
}

function row(n, sender = "ai", content = "Reply") {

  return {

    id: messageId(n),

    senderType: sender,

    content,

    createdAt:
      new Date(
        1700000000000 + n * 1000
      ).toISOString(),

    replyToId: null,

    clientMessageId: null
  };
}


function fixture(options = {}) {

  const calls = [];

  const snapshots = [];

  let session = {

    id: "customer-a",

    token: "synthetic-token"
  };

  let chat = CHAT;

  let chatState = "ai";

  let revision = 0;

  let rows = [];

  let nextId = 1000;

  let failSend = false;

  let failHistory = false;

  let wrongChat = false;

  let duplicateHistory = false;

  let staleHistory = false;

  let unauthorized = false;

  let beforeHistory = null;

  let historyGate = null;

  function response(data, status = 200) {

    return {

      ok: status >= 200 && status < 300,

      status,

      async json() {

        return {
          success: true,
          data
        };
      }
    };
  }

  async function fetchImpl(url, input) {

    assert.ok(url.startsWith(BASE));

    calls.push({

      url,

      method: input.method,

      headers: input.headers,

      body: input.body
        ? JSON.parse(input.body)
        : null
    });

    assert.equal(
      input.cache,
      "no-store"
    );

    assert.equal(
      input.redirect,
      "error"
    );

    if (unauthorized) {

      return response({}, 401);
    }

    if (url === BASE + "/open") {

      if (chatState === "resolved") {

        chat = CHAT2;

        revision = 0;

        rows = [];

        chatState = "ai";
      }

      return response({

        conversationId: chat,

        version: revision,

        state: chatState
      });
    }

    if (
      input.method === "POST" &&
      url.endsWith("/messages")
    ) {

      const body =
        JSON.parse(input.body);

      let existing = rows.find(

        item =>

          item.clientMessageId ===
            body.clientMessageId
      );

      const duplicate = Boolean(existing);

      if (!existing) {

        existing = {

          ...row(
            nextId++,
            "customer",
            body.content
          ),

          clientMessageId:
            body.clientMessageId
        };

        rows.unshift(existing);

        revision++;
      }

      if (failSend) {

        failSend = false;

        // Simulate a saved message with
        // a lost network acknowledgement.

        throw new Error("Lost response");
      }

      return response({

        conversationId: chat,

        messageId: existing.id,

        clientMessageId:
          body.clientMessageId,

        duplicate,

        version: revision,

        state: chatState

      }, duplicate ? 200 : 201);
    }

    if (historyGate) {

      await historyGate;
    }

    if (beforeHistory) {

      await beforeHistory();
    }

    if (failHistory) {

      throw new Error(
        "Private network error"
      );
    }

    const parsed = new URL(

      url,

      "http://localhost"
    );

    const cursor =
      parsed.searchParams.get(
        "beforeMessageId"
      );

    const start =
      cursor
        ? rows.findIndex(
            item => item.id === cursor
          ) + 1
        : 0;

    let page =
      rows.slice(start, start + 50);

    if (duplicateHistory && page.length) {

      page = [
        page[0],
        page[0]
      ];
    }

    return response({

      conversationId:
        wrongChat ? CHAT2 : chat,

      version:

        staleHistory
          ? Math.max(0, revision - 1)
          : revision,

      state: chatState,

      messages: page,

      nextBeforeMessageId:

        page.length === 50
          ? page.at(-1).id
          : null
    });
  }

  const client = create({

    readSession: () => session,

    fetchImpl,

    randomUUID:
      () => CLIENT_ID,

    onChange(value) {

      snapshots.push(value);

      options.onChange?.(value);
    },

    pollMs: 1000,

    requestTimeoutMs: 500
  });

  return {

    client,

    calls,

    snapshots,

    setSession(value) {

      session = value;
    },

    setState(value) {

      chatState = value;

      revision++;
    },

    setRows(value) {

      rows = value;

      revision++;
    },

    loseSendResponse() {

      failSend = true;
    },

    historyFailure(value = true) {

      failHistory = value;
    },

    wrongConversation() {

      wrongChat = true;
    },

    duplicateHistory() {

      duplicateHistory = true;
    },

    staleHistory() {

      staleHistory = true;
    },

    unauthorized() {

      unauthorized = true;
    },

    beforeHistory(callback) {

      beforeHistory = callback;
    },

    blockHistory(promise) {

      historyGate = promise;
    }
  };
}


test("01 - Client creation performs no network requests", () => {

  const f = fixture();

  assert.equal(f.calls.length, 0);

  assert.equal(
    f.client.snapshot().polling,
    false
  );

  f.client.dispose();
});


test("02 - Missing customer session rejected", () => {

  assert.throws(

    () => create({

      readSession: () => null,

      fetchImpl: async () => {},

      randomUUID: () => CLIENT_ID
    }),

    /SESSION_REQUIRED/
  );
});


test("03 - Conversation opens and loads database history", async () => {

  const f = fixture();

  f.setRows([row(1)]);

  await f.client.refresh();

  const current = f.client.snapshot();

  assert.equal(
    current.conversation.conversationId,
    CHAT
  );

  assert.equal(current.messages.length, 1);

  assert.equal(
    f.calls[0].url,
    BASE + "/open"
  );

  assert.equal(

    f.calls[0].headers.Authorization,

    "Bearer synthetic-token"
  );

  assert.deepEqual(f.calls[0].body, {});

  f.client.dispose();
});


test("04 - Sending message uses server persistence contract", async () => {

  const f = fixture();

  const result =
    await f.client.send("Hello");

  assert.equal(result.duplicate, false);

  assert.equal(result.synchronized, true);

  const send = f.calls.find(

    item =>

      item.method === "POST" &&

      item.url.endsWith("/messages")
  );

  assert.deepEqual(

    send.body,

    {

      content: "Hello",

      clientMessageId: CLIENT_ID
    }
  );

  assert.equal(
    f.client.snapshot().pending,
    null
  );

  f.client.dispose();
});


test("05 - Lost send response preserves the retry key", async () => {

  const f = fixture();

  f.loseSendResponse();

  await assert.rejects(

    () => f.client.send("Hello"),

    /CONNECTION_ERROR/
  );

  assert.equal(

    f.client.snapshot().pending
      .clientMessageId,

    CLIENT_ID
  );

  const result =
    await f.client.retryPending();

  assert.equal(result.duplicate, true);

  const sends = f.calls.filter(

    item =>

      item.method === "POST" &&

      item.url.endsWith("/messages")
  );

  assert.equal(sends.length, 2);

  assert.deepEqual(
    sends[0].body,
    sends[1].body
  );

  assert.equal(
    f.client.snapshot().messages.length,
    1
  );

  f.client.dispose();
});


test("06 - New message blocked while previous send is unconfirmed", async () => {

  const f = fixture();

  f.loseSendResponse();

  await assert.rejects(
    () => f.client.send("First")
  );

  const count = f.calls.length;

  await assert.rejects(

    () => f.client.send("Second"),

    /PENDING_MESSAGE/
  );

  assert.equal(
    f.calls.length,
    count
  );

  f.client.dispose();
});


test("07 - History can confirm a previously unacknowledged send", async () => {

  const f = fixture();

  f.loseSendResponse();

  await assert.rejects(
    () => f.client.send("Hello")
  );

  await f.client.refresh();

  assert.equal(
    f.client.snapshot().pending,
    null
  );

  assert.equal(
    f.client.snapshot().messages.length,
    1
  );

  f.client.dispose();
});


test("08 - Incoming AI and human responses synchronize without duplicates", async () => {

  const f = fixture();

  f.setRows([row(1, "customer", "Question")]);

  await f.client.refresh();

  f.setRows([

    row(3, "agent", "Human response"),

    row(2, "ai", "AI response"),

    row(1, "customer", "Question")
  ]);

  await f.client.refresh();

  await f.client.refresh();

  assert.deepEqual(

    f.client.snapshot().messages.map(
      item => item.senderType
    ),

    ["agent", "ai", "customer"]
  );

  f.client.dispose();
});


test("09 - All conversation states synchronize", async () => {

  const f = fixture();

  await f.client.refresh();

  for (const value of [

    "waiting",

    "human",

    "ai",

    "resolved"

  ]) {

    f.setState(value);

    await f.client.refresh();

    assert.equal(

      f.client.snapshot().conversation.state,

      value
    );
  }

  f.client.dispose();
});


test("10 - Resolved conversation requires explicit new chat", async () => {

  const f = fixture();

  await f.client.refresh();

  f.setState("resolved");

  await f.client.refresh();

  await assert.rejects(

    () => f.client.send("New question"),

    /CONVERSATION_RESOLVED/
  );

  assert.equal(

    f.client.snapshot().conversation
      .conversationId,

    CHAT
  );

  await f.client.newConversation();

  assert.equal(

    f.client.snapshot().conversation
      .conversationId,

    CHAT2
  );

  f.client.dispose();
});


test("11 - Existing active conversation cannot be discarded", async () => {

  const f = fixture();

  await f.client.refresh();

  await assert.rejects(

    () => f.client.newConversation(),

    /CONVERSATION_ALREADY_OPEN/
  );

  f.client.dispose();
});


test("12 - Older history pages remain accessible", async () => {

  const f = fixture();

  const rows = Array.from(

    { length: 70 },

    (_, i) => row(70 - i)
  );

  f.setRows(rows);

  await f.client.refresh();

  assert.equal(
    f.client.snapshot().messages.length,
    50
  );

  await f.client.loadOlder();

  assert.equal(
    f.client.snapshot().messages.length,
    70
  );

  assert.equal(

    f.client.snapshot().nextBeforeMessageId,

    null
  );

  f.client.dispose();
});


test("13 - History changes during pagination require refresh", async () => {

  const f = fixture();

  f.setRows(Array.from(

    { length: 70 },

    (_, i) => row(70 - i)
  ));

  await f.client.refresh();

  f.setRows([

    row(71),

    ...Array.from(

      { length: 70 },

      (_, i) => row(70 - i)
    )
  ]);

  await assert.rejects(

    () => f.client.loadOlder(),

    /HISTORY_CHANGED/
  );

  await f.client.refresh();

  assert.equal(

    f.client.snapshot().messages[0].id,

    messageId(71)
  );

  f.client.dispose();
});


test("14 - Foreign conversation history rejected", async () => {

  const f = fixture();

  f.wrongConversation();

  await assert.rejects(

    () => f.client.refresh(),

    /INVALID_RESPONSE/
  );

  f.client.dispose();
});


test("15 - Duplicate server message IDs rejected", async () => {

  const f = fixture();

  f.setRows([row(1)]);

  f.duplicateHistory();

  await assert.rejects(

    () => f.client.refresh(),

    /INVALID_RESPONSE/
  );

  f.client.dispose();
});


test("16 - Stale conversation version rejected", async () => {

  const f = fixture();

  f.setRows([row(1)]);

  await f.client.refresh();

  f.staleHistory();

  await assert.rejects(

    () => f.client.refresh(),

    /STALE_RESPONSE/
  );

  f.client.dispose();
});


test("17 - Concurrent synchronization operation blocked", async () => {

  const f = fixture();

  let release;

  const hold = new Promise(

    resolve => {
      release = resolve;
    }
  );

  f.blockHistory(hold);

  const first = f.client.refresh();

  await assert.rejects(

    () => f.client.refresh(),

    /BUSY/
  );

  release();

  await first;

  f.client.dispose();
});


test("18 - Account change clears all visible private history", async () => {

  const f = fixture();

  f.setRows([row(1)]);

  await f.client.refresh();

  f.setSession({

    id: "customer-b",

    token: "another-token"
  });

  const snapshot = f.client.snapshot();

  assert.equal(snapshot.disposed, true);

  assert.equal(snapshot.conversation, null);

  assert.equal(snapshot.messages.length, 0);

  assert.equal(snapshot.pending, null);
});


test("19 - Session change during HTTP request blocks stale response", async () => {

  const f = fixture();

  f.setRows([row(1)]);

  f.beforeHistory(() => {

    f.setSession({

      id: "customer-b",

      token: "another-token"
    });
  });

  await assert.rejects(

    () => f.client.refresh(),

    /SESSION_CHANGED|CLIENT_DISPOSED/
  );

  assert.equal(

    f.client.snapshot().messages.length,

    0
  );
});


test("20 - Acknowledged send is not retried after history failure", async () => {

  const f = fixture();

  await f.client.refresh();

  f.historyFailure();

  const result =
    await f.client.send("Hello");

  assert.equal(
    result.synchronized,
    false
  );

  assert.equal(
    f.client.snapshot().pending,
    null
  );

  f.historyFailure(false);

  await f.client.refresh();

  assert.equal(
    f.client.snapshot().messages.length,
    1
  );

  f.client.dispose();
});


test("21 - Invalid customer messages blocked without HTTP", async () => {

  const f = fixture();

  for (const content of [

    "",

    "   ",

    "x".repeat(601),

    "\u0000",

    null

  ]) {

    await assert.rejects(

      () => f.client.send(content),

      /INVALID_MESSAGE/
    );
  }

  assert.equal(f.calls.length, 0);

  f.client.dispose();
});


test("22 - Unauthorized response clears private client state", async () => {

  const f = fixture();

  f.setRows([row(1)]);

  await f.client.refresh();

  f.unauthorized();

  await assert.rejects(

    () => f.client.refresh(),

    /HTTP_401/
  );

  const current = f.client.snapshot();

  assert.equal(current.disposed, true);

  assert.equal(current.messages.length, 0);

  assert.equal(current.polling, false);
});


test("23 - Polling can start and stop without overlapping requests", async () => {

  let confirm;

  const updated = new Promise(

    resolve => {
      confirm = resolve;
    }
  );

  const f = fixture({

    onChange(value) {

      if (
        value.conversation &&
        !value.busy
      ) {

        confirm();
      }
    }
  });

  f.client.startPolling();

  f.client.startPolling();

  try {

    await updated;

    f.client.stopPolling();

    assert.equal(
      f.calls.length,
      2
    );

    assert.equal(
      f.client.snapshot().polling,
      false
    );

  } finally {

    f.client.dispose();
  }
});


test("24 - Large history gap resets to a recoverable latest window", async () => {

  const f = fixture();

  f.setRows([row(1)]);

  await f.client.refresh();

  f.setRows(Array.from(

    { length: 70 },

    (_, i) => row(70 - i)
  ));

  await f.client.refresh();

  assert.equal(
    f.client.snapshot().historyReset,
    true
  );

  assert.equal(
    f.client.snapshot().messages.length,
    50
  );

  await f.client.loadOlder();

  assert.equal(
    f.client.snapshot().messages.length,
    70
  );

  f.client.dispose();
});


test("25 - Request timeout keeps unsent confirmation recoverable", async () => {

  const client = create({

    readSession: () => ({

      id: "customer-a",

      token: "synthetic-token"
    }),

    randomUUID: () => CLIENT_ID,

    requestTimeoutMs: 100,

    fetchImpl: async (url, input) => {

      if (url.endsWith("/open")) {

        return {

          ok: true,

          async json() {

            return {

              success: true,

              data: {

                conversationId: CHAT,

                version: 0,

                state: "ai"
              }
            };
          }
        };
      }

      return new Promise(

        (resolve, reject) => {

          input.signal.addEventListener(

            "abort",

            () => reject(
              new Error("Aborted")
            ),

            { once: true }
          );
        }
      );
    }
  });

  try {

    await assert.rejects(

      () => client.send("Hello"),

      /REQUEST_TIMEOUT/
    );

    assert.equal(

      client.snapshot().pending
        .clientMessageId,

      CLIENT_ID
    );

  } finally {

    client.dispose();
  }
});


test("26 - Client snapshots exclude authentication credentials", async () => {

  const f = fixture();

  await f.client.refresh();

  assert.ok(

    !JSON.stringify(f.client.snapshot())

      .includes("synthetic-token")
  );

  assert.ok(

    !JSON.stringify(f.snapshots)

      .includes("synthetic-token")
  );

  f.client.dispose();
});