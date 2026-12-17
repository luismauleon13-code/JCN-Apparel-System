"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createClient } = require(
  "../shared/js/jcn-smart-support-staff"
);

const CHAT = "10000000-0000-4000-8000-000000000001";
const OWN = "10000000-0000-4000-8000-000000000002";
const KEY = "20000000-0000-4000-8000-000000000001";
const MSG = "30000000-0000-4000-8000-000000000001";

function fixture(options = {}) {

  let token = "synthetic-token";

  let status = {
    agentId: "agent-a",
    role: options.role || "admin",
    online: true,
    accepting: true,
    availability: "available"
  };

  let rows = [

    {
      conversationId: CHAT,
      category: "payment",
      state: "waiting",
      assignedToMe: false,
      version: 1
    },

    {
      conversationId: OWN,
      category: "order",
      state: "human",
      assignedToMe: true,
      version: 3
    }
  ];

  const calls = [];
  const snapshots = [];

  let unauthorized = false;
  let failHistory = false;
  let loseReply = false;
  let hold = null;

  function response(data, code = 200, error = null) {

    return {
      ok: code >= 200 && code < 300,
      status: code,
      async json() {
        return code < 300
          ? { success: true, data }
          : { success: false, code: error };
      }
    };
  }

  const client = createClient({

    readToken: () => token,

    randomUUID: () => KEY,

    onChange: value => snapshots.push(value),

    async fetchImpl(url, request) {

      const parsed = new URL(url, "http://localhost");

      const path = parsed.pathname;

      const body = request.body
        ? JSON.parse(request.body)
        : null;

      calls.push({
        path,
        body,
        method: request.method,
        headers: request.headers,
        query: parsed.search
      });

      assert.equal(request.cache, "no-store");
      assert.equal(request.redirect, "error");

      if (hold) await hold;

      if (unauthorized) return response(null, 401);

      if (path.endsWith("/availability")) {

        if (request.method === "PATCH") {
          status = { ...status, ...body };
        }

        return response(status);
      }

      if (path.endsWith("/inbox")) {

        return response({
          mode: options.mode || "hybrid",
          conversations: rows.filter(
            row => row.assignedToMe || status.accepting
          ),
          nextAfterId: null
        });
      }

      const match = path.match(
        /\/conversations\/([^/]+)\/([^/]+)$/
      );

      assert.ok(match);

      const row = rows.find(
        item => item.conversationId === match[1]
      );

      if (!row) return response(null, 404);

      if (match[2] === "messages") {

        if (failHistory || !row.assignedToMe) {
          return response(null, 404);
        }

        return response({

          conversationId: row.conversationId,

          state: "human",

          version: row.version,

          messages: [

            {
              id: MSG,
              senderType: "customer",
              content: "Private customer question",
              metadata: "private-internal-value"
            }
          ]
        });
      }

      assert.equal(body.expectedVersion, row.version);

      if (match[2] === "accept") {

        row.assignedToMe = true;
        row.state = "human";

      } else if (
        ["transfer", "return-ai", "resolve"].includes(match[2])
      ) {

        rows = rows.filter(item => item !== row);

      } else if (match[2] === "reply" && loseReply) {

        row.version++;

        throw new Error("Lost acknowledgement");
      }

      row.version++;

      return response({

        conversationId: row.conversationId,

        version: row.version
      });
    }
  });

  return {

    client,
    calls,
    snapshots,

    setToken(value) {
      token = value;
    },

    deny() {
      unauthorized = true;
    },

    loseHistory() {
      failHistory = true;
    },

    loseReply() {
      loseReply = true;
    },

    block(promise) {
      hold = promise;
    },

    removeOwnedChat() {
      rows = rows.filter(
        row => row.conversationId !== OWN
      );
    }
  };
}

test("01 - Client registration performs no network operations", () => {

  const f = fixture();
  assert.equal(f.calls.length, 0);
  f.client.dispose();
});

test("02 - Missing management token rejected", () => {

  assert.throws(() => createClient({

    readToken: () => null,
    fetchImpl: async () => {},
    randomUUID: () => KEY

  }), /SESSION_REQUIRED/);
});

test("03 - Authorized inbox and preferences retrieved", async () => {

  const f = fixture();

  await f.client.refresh();

  const result = f.client.snapshot();

  assert.equal(result.inbox.length, 2);
  assert.equal(result.availability.role, "admin");

  assert.equal(
    f.calls[0].headers.Authorization,
    "Bearer synthetic-token"
  );

  assert.ok(
    !JSON.stringify(result).includes("synthetic-token")
  );

  f.client.dispose();
});

test("04 - Queue selection does not retrieve private messages", async () => {

  const f = fixture();

  await f.client.refresh();

  await f.client.selectConversation(CHAT);

  assert.equal(f.client.snapshot().messages.length, 0);

  assert.equal(
    f.calls.some(call => call.path.endsWith("/messages")),
    false
  );

  f.client.dispose();
});

test("05 - Accept operation uses current version then loads history", async () => {

  const f = fixture();

  await f.client.refresh();
  await f.client.selectConversation(CHAT);

  await f.client.mutate("accept");

  const action = f.calls.find(
    call => call.path.endsWith("/accept")
  );

  assert.deepEqual(
    action.body,
    { expectedVersion: 1 }
  );

  assert.equal(
    f.client.snapshot().selected.assignedToMe,
    true
  );

  assert.equal(f.client.snapshot().messages.length, 1);

  f.client.dispose();
});

test("06 - Owned conversation history excludes private metadata", async () => {

  const f = fixture();

  await f.client.refresh();
  await f.client.selectConversation(OWN);

  const result = f.client.snapshot();

  assert.equal(
    result.messages[0].content,
    "Private customer question"
  );

  assert.equal(
    Object.hasOwn(result.messages[0], "metadata"),
    false
  );

  f.client.dispose();
});

test("07 - Unlisted conversation and unauthorized reply blocked", async () => {

  const f = fixture();

  await f.client.refresh();

  await assert.rejects(
    () => f.client.selectConversation("foreign-chat"),
    /NOT_FOUND/
  );

  await f.client.selectConversation(CHAT);

  const count = f.calls.length;

  await assert.rejects(
    () => f.client.mutate("reply", "Unauthorized reply"),
    /FORBIDDEN/
  );

  assert.equal(f.calls.length, count);

  f.client.dispose();
});

test("08 - Reply uses verified conversation version and unique key", async () => {

  const f = fixture();

  await f.client.refresh();
  await f.client.selectConversation(OWN);

  await f.client.mutate("reply", "Hello po!");

  const action = f.calls.find(
    call => call.path.endsWith("/reply")
  );

  assert.deepEqual(action.body, {
    expectedVersion: 3,
    content: "Hello po!",
    clientMessageId: KEY
  });

  f.client.dispose();
});

test("09 - Transfer validates target and clears old chat", async () => {

  const f = fixture();

  await f.client.refresh();
  await f.client.selectConversation(OWN);

  await assert.rejects(
    () => f.client.mutate("transfer", "agent-a"),
    /INVALID_INPUT/
  );

  await f.client.mutate("transfer", "agent-b");

  assert.equal(
    f.client.snapshot().selected,
    null
  );

  assert.equal(
    f.client.snapshot().messages.length,
    0
  );

  f.client.dispose();
});

test("10 - Return to AI removes human chat ownership", async () => {

  const f = fixture();

  await f.client.refresh();
  await f.client.selectConversation(OWN);

  await f.client.mutate("return-ai");

  assert.equal(f.client.snapshot().selected, null);
  f.client.dispose();
});

test("11 - Resolve clears assigned conversation", async () => {

  const f = fixture();

  await f.client.refresh();
  await f.client.selectConversation(OWN);

  await f.client.mutate("resolve");

  assert.equal(f.client.snapshot().selected, null);
  assert.equal(f.client.snapshot().messages.length, 0);

  f.client.dispose();
});

test("12 - Busy availability excludes unassigned queue", async () => {

  const f = fixture();

  await f.client.refresh();
  await f.client.setAvailability("busy");

  assert.equal(
    f.client.snapshot().availability.accepting,
    false
  );

  assert.equal(
    f.client.snapshot().inbox.length,
    1
  );

  f.client.dispose();
});

test("13 - Invalid availability cannot be submitted", async () => {

  const f = fixture();

  await assert.rejects(
    () => f.client.setAvailability("offline"),
    /INVALID_INPUT/
  );

  assert.equal(f.calls.length, 0);
  f.client.dispose();
});

test("14 - Lost conversation ownership clears cached history", async () => {

  const f = fixture();

  await f.client.refresh();
  await f.client.selectConversation(OWN);

  f.removeOwnedChat();

  await f.client.refresh();

  assert.equal(f.client.snapshot().selected, null);
  assert.equal(f.client.snapshot().messages.length, 0);

  f.client.dispose();
});

test("15 - Denied history clears all selected private data", async () => {

  const f = fixture();

  await f.client.refresh();
  await f.client.selectConversation(OWN);

  f.loseHistory();

  await assert.rejects(
    () => f.client.refresh(),
    /HTTP_404/
  );

  assert.equal(f.client.snapshot().selected, null);
  assert.equal(f.client.snapshot().messages.length, 0);

  f.client.dispose();
});

test("16 - Unauthorized session clears dashboard data", async () => {

  const f = fixture();

  await f.client.refresh();
  await f.client.selectConversation(OWN);

  f.deny();

  await assert.rejects(
    () => f.client.refresh(),
    /HTTP_401/
  );

  assert.equal(f.client.snapshot().disposed, true);
  assert.equal(f.client.snapshot().inbox.length, 0);
  assert.equal(f.client.snapshot().messages.length, 0);
});

test("17 - Changed management token clears private data", async () => {

  const f = fixture();

  await f.client.refresh();
  await f.client.selectConversation(OWN);

  f.setToken("new-session");

  assert.equal(f.client.snapshot().disposed, true);
  assert.equal(f.client.snapshot().messages.length, 0);
});

test("18 - Ambiguous reply is not automatically replayed", async () => {

  const f = fixture();

  await f.client.refresh();
  await f.client.selectConversation(OWN);

  f.loseReply();

  await assert.rejects(
    () => f.client.mutate("reply", "Reply"),
    /CONNECTION_ERROR/
  );

  assert.equal(
    f.calls.filter(
      call => call.path.endsWith("/reply")
    ).length,
    1
  );

  assert.match(
    f.client.snapshot().notice,
    /not confirmed/
  );

  f.client.dispose();
});

test("19 - Concurrent dashboard operation rejected", async () => {

  const f = fixture();

  let release;

  f.block(new Promise(resolve => {
    release = resolve;
  }));

  const first = f.client.refresh();

  await assert.rejects(
    () => f.client.refresh(),
    /BUSY/
  );

  release();

  await first;

  f.client.dispose();
});

test("20 - Human-only mode prevents return to AI", async () => {

  const f = fixture({
    mode: "human_only"
  });

  await f.client.refresh();
  await f.client.selectConversation(OWN);

  await assert.rejects(
    () => f.client.mutate("return-ai"),
    /FORBIDDEN/
  );

  assert.equal(
    f.calls.some(
      call => call.path.endsWith("/return-ai")
    ),
    false
  );

  f.client.dispose();
});

test("21 - All four management roles supported", async () => {

  for (const role of [

    "admin",
    "cashier",
    "inventory_staff",
    "graphic_designer"

  ]) {

    const f = fixture({ role });

    await f.client.refresh();

    assert.equal(
      f.client.snapshot().availability.role,
      role
    );

    f.client.dispose();
  }
});

test("Automatic click takeover uses authenticated acceptance", async () => {

  const f = fixture();

  try {
    await f.client.refresh();
    await f.client.selectConversation(CHAT, true);

    const actions = f.calls.filter(
      call => call.path.endsWith("/accept")
    );

    assert.equal(actions.length, 1);
    assert.deepEqual(actions[0].body, {
      expectedVersion: 1
    });

    assert.equal(
      f.client.snapshot().selected.assignedToMe,
      true
    );

    assert.equal(
      f.client.snapshot().messages.length,
      1
    );
  } finally {
    f.client.dispose();
  }
});

test("Opening owned conversation never accepts twice", async () => {

  const f = fixture();

  try {
    await f.client.refresh();
    await f.client.selectConversation(OWN, true);

    assert.equal(
      f.calls.filter(
        call => call.path.endsWith("/accept")
      ).length,
      0
    );

    assert.equal(
      f.client.snapshot().selected.assignedToMe,
      true
    );
  } finally {
    f.client.dispose();
  }
});

test("AI-only mode blocks automatic takeover", async () => {

  const f = fixture({ mode: "ai_only" });

  try {
    await f.client.refresh();
    await f.client.selectConversation(CHAT, true);

    assert.equal(
      f.calls.some(
        call => call.path.endsWith("/accept")
      ),
      false
    );

    assert.equal(
      f.client.snapshot().messages.length,
      0
    );
  } finally {
    f.client.dispose();
  }
});