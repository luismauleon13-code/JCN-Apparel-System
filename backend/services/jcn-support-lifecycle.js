"use strict";

const ROLES = new Set([
  "admin",
  "cashier",
  "inventory_staff",
  "graphic_designer"
]);

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class LifecycleError extends Error {

  constructor(code, statusCode, message) {

    super(message);

    this.name = "LifecycleError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function invalid(message) {

  return new LifecycleError(
    "INVALID_INPUT",
    400,
    message
  );
}

function unavailable() {

  return new LifecycleError(
    "SUPPORT_UNAVAILABLE",
    503,
    "Support service is temporarily unavailable."
  );
}

function uuid(value, label) {

  if (
    typeof value !== "string" ||
    !UUID.test(value)
  ) {
    throw invalid("Invalid " + label + ".");
  }

  return value.toLowerCase();
}

function accountId(value) {

  if (
    typeof value !== "string" &&
    !Number.isSafeInteger(value)
  ) {
    throw invalid("Invalid account ID.");
  }

  const id = String(value).trim();

  if (
    !id ||
    id.length > 128 ||
    /[\u0000-\u001f\u007f]/.test(id)
  ) {
    throw invalid("Invalid account ID.");
  }

  return id;
}

function version(value) {

  if (
    typeof value === "string" &&
    /^(0|[1-9][0-9]*)$/.test(value)
  ) {

    value = Number(value);
  }

  if (
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value >= Number.MAX_SAFE_INTEGER
  ) {
    throw invalid(
      "Invalid conversation version."
    );
  }

  return value;
}

// The actor must be provided by authenticated
// server middleware, never from req.body.

function staffIdentity(actor) {

  if (
    !actor ||
    !ROLES.has(actor.role) ||
    actor.status !== "active"
  ) {
    throw new LifecycleError(
      "FORBIDDEN",
      403,
      "Active staff authorization required."
    );
  }

  let id;
  let sessionId;

  try {

    id = accountId(actor.id);

    sessionId = uuid(
      actor.presence_session_id,
      "presence session"
    );

  } catch {

    throw new LifecycleError(
      "SESSION_REQUIRED",
      409,
      "A valid staff presence session is required."
    );
  }

  return {
    id,
    sessionId
  };
}

function messageContent(value) {

  if (typeof value !== "string") {

    throw invalid(
      "Message content is required."
    );
  }

  const content = value.trim();

  if (
    !content ||
    content.length > 6000 ||
    content.includes("\u0000")
  ) {

    throw invalid(
      "Message must contain 1 to 6000 characters."
    );
  }

  return content;
}

function createLifecycleService(supabase) {

  if (
    !supabase ||
    typeof supabase.rpc !== "function"
  ) {
    throw new TypeError(
      "A server-side database client is required."
    );
  }

  async function invoke(
    action,
    conversationId,
    expectedVersion,
    actor,
    extra = {}
  ) {

    const id = uuid(
      conversationId,
      "conversation ID"
    );

    const currentVersion =
      version(expectedVersion);

    const internal = (
      action === "queue" ||
      action === "recover_offline"
    );

    const identity = internal
      ? null
      : staffIdentity(actor);

    const args = {

      p_conversation_id: id,

      p_expected_version:
        currentVersion,

      p_action: action,

      p_actor_id:
        identity?.id ?? null,

      p_session_id:
        identity?.sessionId ?? null,

      p_target_agent_id: null,

      p_content: null,

      p_client_message_id: null
    };

    if (action === "reply") {

      args.p_content =
        messageContent(extra.content);

      args.p_client_message_id = uuid(
        extra.clientMessageId,
        "client message ID"
      );
    }

    if (action === "transfer") {

      args.p_target_agent_id =
        accountId(extra.targetAgentId);

      if (
        args.p_target_agent_id === identity.id
      ) {
        throw invalid(
          "Cannot transfer to the same agent."
        );
      }
    }

    let result;

    try {

      const adminAccept = action === "accept" && actor.role === "admin";
      if (adminAccept) {
        result = await supabase.rpc("jcn_support_admin_accept_v1", {
          p_conversation_id: id,
          p_expected_version: currentVersion,
          p_actor_id: identity.id,
          p_session_id: identity.sessionId
        });
      }
      // PGRST202 means the new RPC was absent and no SQL was executed.
      // Never fall back on a conflict, timeout or unconfirmed mutation.
      if (!adminAccept || result?.error?.code === "PGRST202") {
        result = await supabase.rpc("jcn_support_lifecycle_v1", args);
      }

    } catch {

      // Never expose database credentials,
      // SQL errors or connection details.

      throw unavailable();
    }

    if (!result || result.error) {
      throw unavailable();
    }

    if (result.data === null) {

      // The database rejected the state,
      // ownership, availability or version.
      //
      // Do not automatically retry a mutation.

      throw new LifecycleError(
        "STATE_CONFLICT",
        409,
        "Conversation changed or action is unavailable."
      );
    }

    const data = result.data;

    if (
      !data ||
      typeof data !== "object" ||
      Array.isArray(data) ||
      !Object.hasOwn(data, "assigned_agent_id") ||
      !Object.hasOwn(data, "message_id") ||
      !Object.hasOwn(data, "version")
    ) {
      throw unavailable();
    }

    let nextVersion;

    try {
      nextVersion = version(data.version);
    } catch {
      throw unavailable();
    }

    if (
      nextVersion !== currentVersion + 1
    ) {
      throw unavailable();
    }

    const expectedStates = {

      queue: ["waiting"],

      accept: ["human"],

      reply: ["human"],

      transfer: ["human"],

      return_ai: ["ai"],

      resolve: ["resolved"],

      recover_offline: [
        "ai",
        "waiting"
      ]
    };

    if (
      !expectedStates[action].includes(
        data.state
      )
    ) {
      throw unavailable();
    }

    if (data.state === "human") {

      const expectedOwner =
        action === "transfer"
          ? args.p_target_agent_id
          : identity.id;

      if (
        data.assigned_agent_id !== expectedOwner
      ) {
        throw unavailable();
      }

    } else if (
      data.assigned_agent_id !== null
    ) {

      throw unavailable();
    }

    let messageId = null;

    if (action === "reply") {

      try {

        messageId = uuid(
          data.message_id,
          "message ID"
        );

      } catch {

        throw unavailable();
      }

    } else if (
      data.message_id !== null
    ) {

      throw unavailable();
    }

    // Return only the expected public contract.

    return {

      conversationId: id,

      version: nextVersion,

      state: data.state,

      assignedAgentId:
        data.assigned_agent_id,

      messageId
    };
  }

  // Separate explicit methods.
  // No generic user-controlled action dispatcher.

  return Object.freeze({

    accept(actor, id, expectedVersion) {

      return invoke(
        "accept",
        id,
        expectedVersion,
        actor
      );
    },

    reply(
      actor,
      id,
      expectedVersion,
      content,
      clientMessageId
    ) {

      return invoke(
        "reply",
        id,
        expectedVersion,
        actor,
        {
          content,
          clientMessageId
        }
      );
    },

    transfer(
      actor,
      id,
      expectedVersion,
      targetAgentId
    ) {

      return invoke(
        "transfer",
        id,
        expectedVersion,
        actor,
        {
          targetAgentId
        }
      );
    },

    returnToAI(
      actor,
      id,
      expectedVersion
    ) {

      return invoke(
        "return_ai",
        id,
        expectedVersion,
        actor
      );
    },

    resolve(
      actor,
      id,
      expectedVersion
    ) {

      return invoke(
        "resolve",
        id,
        expectedVersion,
        actor
      );
    },

    // Internal server operations.
    // Do not mount these directly as public routes.

    queueInternal(
      id,
      expectedVersion
    ) {

      return invoke(
        "queue",
        id,
        expectedVersion,
        null
      );
    },

    recoverOfflineInternal(
      id,
      expectedVersion
    ) {

      return invoke(
        "recover_offline",
        id,
        expectedVersion,
        null
      );
    }

  });
}

module.exports = {
  createLifecycleService,
  LifecycleError
};