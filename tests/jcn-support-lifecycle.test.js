"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createLifecycleService,
  LifecycleError
} = require(
  "../backend/services/jcn-support-lifecycle"
);

const chatId =
  "10000000-0000-4000-8000-000000000001";

const sessionId =
  "20000000-0000-4000-8000-000000000001";

const clientMessageId =
  "30000000-0000-4000-8000-000000000001";

const savedMessageId =
  "40000000-0000-4000-8000-000000000001";

const actor = {

  id: "agent-a",

  role: "admin",

  status: "active",

  presence_session_id: sessionId
};

function fixture(options = {}) {

  const calls = [];

  const service = createLifecycleService({

    async rpc(name, args) {

      calls.push({
        name,
        args
      });

      if (options.throwError) {

        throw new Error(
          "Sensitive database connection details"
        );
      }

      if (options.databaseError) {

        return {

          data: null,

          error: {
            message: "Sensitive database error"
          }
        };
      }

      if (options.conflict) {

        return {
          data: null,
          error: null
        };
      }

      const state = {

        queue: "waiting",

        accept: "human",

        reply: "human",

        transfer: "human",

        return_ai: "ai",

        resolve: "resolved",

        recover_offline:
          options.humanOnly
            ? "waiting"
            : "ai"

      }[name === "jcn_support_admin_accept_v1" ? "accept" : args.p_action];

      const owner = state === "human"
        ? (
            args.p_target_agent_id ||
            args.p_actor_id
          )
        : null;

      return {

        error: null,

        data: {

          version:
            args.p_expected_version + 1,

          state,

          assigned_agent_id: owner,

          message_id:
            args.p_action === "reply"
              ? savedMessageId
              : null,

          ...options.response
        }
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
    error instanceof LifecycleError &&
    error.code === code &&
    error.statusCode === statusCode;
}

test("01 - Accept uses authenticated actor and session", async () => {

  const f = fixture();

  const result = await f.service.accept(
    actor,
    chatId,
    0
  );

  assert.deepEqual(
    f.calls[0],
    {

      name: "jcn_support_admin_accept_v1",
      args: {
        p_conversation_id: chatId,
        p_expected_version: 0,
        p_actor_id: "agent-a",
        p_session_id: sessionId
      }
    }
  );

  assert.equal(result.state, "human");
  assert.equal(result.version, 1);
});

test("02 - Reply returns stored message ID", async () => {

  const f = fixture();

  const result = await f.service.reply(

    actor,

    chatId,

    1,

    "  Authorized reply  ",

    clientMessageId
  );

  assert.equal(
    f.calls[0].args.p_content,
    "Authorized reply"
  );

  assert.equal(
    f.calls[0].args.p_client_message_id,
    clientMessageId
  );

  assert.equal(
    result.messageId,
    savedMessageId
  );

  assert.equal(result.version, 2);
});

test("03 - Transfer sends explicit target", async () => {

  const f = fixture();

  const result = await f.service.transfer(
    actor,
    chatId,
    2,
    "agent-b"
  );

  assert.equal(
    result.assignedAgentId,
    "agent-b"
  );

  assert.equal(
    f.calls[0].args.p_actor_id,
    "agent-a"
  );
});

test("04 - Return to AI clears assignment", async () => {

  const f = fixture();

  const result = await f.service.returnToAI(
    actor,
    chatId,
    3
  );

  assert.equal(result.state, "ai");

  assert.equal(
    result.assignedAgentId,
    null
  );
});

test("05 - Resolve returns closed state", async () => {

  const f = fixture();

  const result = await f.service.resolve(
    actor,
    chatId,
    4
  );

  assert.equal(
    result.state,
    "resolved"
  );
});

test("06 - Internal queue sends no staff identity", async () => {

  const f = fixture();

  const result = await f.service.queueInternal(
    chatId,
    0
  );

  assert.equal(result.state, "waiting");

  assert.equal(
    f.calls[0].args.p_actor_id,
    null
  );

  assert.equal(
    f.calls[0].args.p_session_id,
    null
  );
});

test("07 - Offline recovery supports AI and waiting", async () => {

  for (const humanOnly of [false, true]) {

    const f = fixture({
      humanOnly
    });

    const result =
      await f.service.recoverOfflineInternal(
        chatId,
        0
      );

    assert.equal(
      result.state,
      humanOnly ? "waiting" : "ai"
    );
  }
});

test("08 - Missing authenticated actor rejected", async () => {

  const f = fixture();

  await assert.rejects(

    () => f.service.accept(
      null,
      chatId,
      0
    ),

    errorCode("FORBIDDEN", 403)
  );

  assert.equal(f.calls.length, 0);
});

test("09 - Customer role cannot accept chat", async () => {

  const f = fixture();

  await assert.rejects(

    () => f.service.accept(
      { ...actor, role: "customer" },
      chatId,
      0
    ),

    errorCode("FORBIDDEN", 403)
  );

  assert.equal(f.calls.length, 0);
});

test("10 - Restricted staff rejected", async () => {

  const f = fixture();

  await assert.rejects(

    () => f.service.accept(
      { ...actor, status: "restricted" },
      chatId,
      0
    ),

    errorCode("FORBIDDEN", 403)
  );

  assert.equal(f.calls.length, 0);
});

test("11 - Missing presence session rejected", async () => {

  const f = fixture();

  await assert.rejects(

    () => f.service.accept(
      {
        ...actor,
        presence_session_id: null
      },
      chatId,
      0
    ),

    errorCode("SESSION_REQUIRED", 409)
  );

  assert.equal(f.calls.length, 0);
});

test("12 - Invalid conversation ID rejected", async () => {

  const f = fixture();

  await assert.rejects(

    () => f.service.accept(
      actor,
      "invalid-id",
      0
    ),

    errorCode("INVALID_INPUT", 400)
  );

  assert.equal(f.calls.length, 0);
});

test("13 - Invalid versions rejected", async () => {

  const f = fixture();

  for (const value of [
    -1,
    1.5,
    null,
    true,
    "invalid",
    Number.MAX_SAFE_INTEGER
  ]) {

    await assert.rejects(

      () => f.service.accept(
        actor,
        chatId,
        value
      ),

      errorCode("INVALID_INPUT", 400)
    );
  }

  assert.equal(f.calls.length, 0);
});

test("14 - Safe numeric string version accepted", async () => {

  const f = fixture();

  const result = await f.service.accept(
    actor,
    chatId,
    "3"
  );

  assert.equal(
    f.calls[0].args.p_expected_version,
    3
  );

  assert.equal(result.version, 4);
});

test("15 - Empty and oversized replies rejected", async () => {

  const f = fixture();

  for (const content of [
    "",
    "   ",
    "x".repeat(6001),
    null,
    "\u0000"
  ]) {

    await assert.rejects(

      () => f.service.reply(
        actor,
        chatId,
        0,
        content,
        clientMessageId
      ),

      errorCode("INVALID_INPUT", 400)
    );
  }

  assert.equal(f.calls.length, 0);
});

test("16 - Client message ID required", async () => {

  const f = fixture();

  await assert.rejects(

    () => f.service.reply(
      actor,
      chatId,
      0,
      "Message",
      null
    ),

    errorCode("INVALID_INPUT", 400)
  );

  assert.equal(f.calls.length, 0);
});

test("17 - Self-transfer rejected", async () => {

  const f = fixture();

  await assert.rejects(

    () => f.service.transfer(
      actor,
      chatId,
      0,
      actor.id
    ),

    errorCode("INVALID_INPUT", 400)
  );

  assert.equal(f.calls.length, 0);
});

test("18 - Database conflict is not retried", async () => {

  const f = fixture({
    conflict: true
  });

  await assert.rejects(

    () => f.service.accept(
      actor,
      chatId,
      0
    ),

    errorCode("STATE_CONFLICT", 409)
  );

  assert.equal(f.calls.length, 1);
});

test("19 - Database error is sanitized", async () => {

  const f = fixture({
    databaseError: true
  });

  await assert.rejects(

    () => f.service.accept(
      actor,
      chatId,
      0
    ),

    error =>
      errorCode(
        "SUPPORT_UNAVAILABLE",
        503
      )(error) &&
      !error.message.includes("Sensitive")
  );
});

test("20 - Database exception is sanitized", async () => {

  const f = fixture({
    throwError: true
  });

  await assert.rejects(

    () => f.service.accept(
      actor,
      chatId,
      0
    ),

    error =>
      errorCode(
        "SUPPORT_UNAVAILABLE",
        503
      )(error) &&
      !error.message.includes("Sensitive")
  );
});

test("21 - Unexpected returned owner rejected", async () => {

  const f = fixture({

    response: {
      assigned_agent_id: "wrong-owner"
    }
  });

  await assert.rejects(

    () => f.service.accept(
      actor,
      chatId,
      0
    ),

    errorCode("SUPPORT_UNAVAILABLE", 503)
  );
});

test("22 - Unexpected returned state rejected", async () => {

  const f = fixture({

    response: {
      state: "resolved"
    }
  });

  await assert.rejects(

    () => f.service.accept(
      actor,
      chatId,
      0
    ),

    errorCode("SUPPORT_UNAVAILABLE", 503)
  );
});

test("23 - Unexpected version increment rejected", async () => {

  const f = fixture({

    response: {
      version: 99
    }
  });

  await assert.rejects(

    () => f.service.accept(
      actor,
      chatId,
      0
    ),

    errorCode("SUPPORT_UNAVAILABLE", 503)
  );
});

test("24 - Invalid saved message ID rejected", async () => {

  const f = fixture({

    response: {
      message_id: "invalid"
    }
  });

  await assert.rejects(

    () => f.service.reply(
      actor,
      chatId,
      0,
      "Message",
      clientMessageId
    ),

    errorCode("SUPPORT_UNAVAILABLE", 503)
  );
});

test("25 - Unexpected database fields are not exposed", async () => {

  const f = fixture({

    response: {
      private_data: "not-for-browser"
    }
  });

  const result = await f.service.accept(
    actor,
    chatId,
    0
  );

  assert.deepEqual(
    Object.keys(result).sort(),

    [
      "conversationId",
      "version",
      "state",
      "assignedAgentId",
      "messageId"
    ].sort()
  );
});

test("26 - All four management roles supported", async () => {

  for (const role of [
    "admin",
    "cashier",
    "inventory_staff",
    "graphic_designer"
  ]) {

    const f = fixture();

    const result = await f.service.accept(
      { ...actor, role },
      chatId,
      0
    );

    assert.equal(
      result.state,
      "human"
    );
  }
});

test("27 - Generic arbitrary action not exposed", () => {

  const f = fixture();

  assert.equal(
    f.service.invoke,
    undefined
  );

  assert.equal(
    Object.isFrozen(f.service),
    true
  );
});

test("28 - Invalid database client rejected", () => {

  assert.throws(
    () => createLifecycleService({}),
    TypeError
  );
});
test("Non-admin acceptance retains the original lifecycle and actor contract", async () => {
  const f = fixture();
  await f.service.accept({ ...actor, role:"cashier" }, chatId, 0);
  assert.deepEqual(f.calls, [{
    name:"jcn_support_lifecycle_v1",
    args:{
      p_conversation_id:chatId, p_expected_version:0, p_action:"accept",
      p_actor_id:actor.id, p_session_id:sessionId,
      p_target_agent_id:null, p_content:null, p_client_message_id:null
    }
  }]);
});

test("Only an absent Admin RPC permits legacy acceptance, never a lost response", async () => {
  for (const code of ["PGRST202", "57014", "42501"]) {
    const calls = [];
    const service = createLifecycleService({
      async rpc(name) {
        calls.push(name);
        if (calls.length === 1) return { data:null, error:{code} };
        return { data:{version:2,state:"human",assigned_agent_id:actor.id,message_id:null}, error:null };
      }
    });
    if (code === "PGRST202") {
      assert.equal((await service.accept(actor,chatId,1)).state,"human");
      assert.deepEqual(calls,["jcn_support_admin_accept_v1","jcn_support_lifecycle_v1"]);
    } else {
      await assert.rejects(service.accept(actor,chatId,1),LifecycleError);
      assert.deepEqual(calls,["jcn_support_admin_accept_v1"]);
    }
  }
});
