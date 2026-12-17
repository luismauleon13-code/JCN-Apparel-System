"use strict";

const ROLES = new Set([
  "admin",
  "cashier",
  "inventory_staff",
  "graphic_designer"
]);

const MODES = new Set([
  "hybrid",
  "ai_only",
  "human_only",
  "manual_takeover"
]);

const AVAILABILITY = new Set([
  "available",
  "away",
  "busy"
]);

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class StaffSupportError extends Error {

  constructor(code, statusCode) {

    const messages = {

      INVALID_INPUT:
        "Invalid support request.",

      FORBIDDEN:
        "Support access is not permitted.",

      SESSION_REQUIRED:
        "A valid staff session is required.",

      NOT_FOUND:
        "Conversation is unavailable.",

      SUPPORT_UNAVAILABLE:
        "Support service is temporarily unavailable."
    };

    super(messages[code] || messages.SUPPORT_UNAVAILABLE);

    this.name = "StaffSupportError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function invalid() {
  return new StaffSupportError("INVALID_INPUT", 400);
}

function unavailable() {
  return new StaffSupportError("SUPPORT_UNAVAILABLE", 503);
}

function validUuid(value) {
  return typeof value === "string" && UUID.test(value);
}

function inputUuid(value) {

  if (!validUuid(value)) throw invalid();

  return value.toLowerCase();
}

function outputUuid(value) {

  if (!validUuid(value)) throw unavailable();

  return value.toLowerCase();
}

function nullableUuid(value) {

  return value === null
    ? null
    : outputUuid(value);
}

function outputTime(value) {

  if (
    typeof value !== "string" ||
    !Number.isFinite(Date.parse(value))
  ) {
    throw unavailable();
  }

  return value;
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
    value < 0
  ) {
    throw unavailable();
  }

  return value;
}

function identity(actor) {

  if (
    !actor ||
    !ROLES.has(actor.role) ||
    actor.status !== "active"
  ) {
    throw new StaffSupportError("FORBIDDEN", 403);
  }

  if (
    typeof actor.id !== "string" &&
    !Number.isSafeInteger(actor.id)
  ) {
    throw new StaffSupportError("FORBIDDEN", 403);
  }

  const id = String(actor.id).trim();

  if (
    !id ||
    id.length > 128 ||
    /[\u0000-\u001f\u007f]/.test(id)
  ) {
    throw new StaffSupportError("FORBIDDEN", 403);
  }

  if (!validUuid(actor.presence_session_id)) {

    throw new StaffSupportError(
      "SESSION_REQUIRED",
      409
    );
  }

  return {

    id,
    role: actor.role,

    sessionId:
      actor.presence_session_id.toLowerCase()
  };
}

function pagination(options, cursorName) {

  if (
    !options ||
    typeof options !== "object" ||
    Array.isArray(options)
  ) {
    throw invalid();
  }

  if (
    Object.keys(options).some(
      key => !["limit", cursorName].includes(key)
    )
  ) {
    throw invalid();
  }

  const limit = options.limit === undefined
    ? 30
    : options.limit;

  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50
  ) {
    throw invalid();
  }

  const cursor = options[cursorName] ?? null;

  return {

    limit,

    cursor: cursor === null
      ? null
      : inputUuid(cursor)
  };
}

function createStaffSupportService(supabase) {

  if (
    !supabase ||
    typeof supabase.rpc !== "function"
  ) {
    throw new TypeError(
      "Server-side database client required."
    );
  }

  async function call(
    name,
    args,
    notFound = false
  ) {

    let result;

    try {
      result = await supabase.rpc(name, args);
    } catch {
      throw unavailable();
    }

    if (!result || result.error) {
      throw unavailable();
    }

    if (result.data === null) {

      throw new StaffSupportError(
        notFound ? "NOT_FOUND" : "SESSION_REQUIRED",
        notFound ? 404 : 409
      );
    }

    if (
      !result.data ||
      typeof result.data !== "object" ||
      Array.isArray(result.data)
    ) {
      throw unavailable();
    }

    return result.data;
  }

  async function availability(
    actor,
    preference = null
  ) {

    const staff = identity(actor);

    let accepting = null;
    let status = null;

    if (preference !== null) {

      if (
        typeof preference !== "object" ||
        Array.isArray(preference) ||
        Object.keys(preference).length !== 2 ||
        typeof preference.accepting !== "boolean" ||
        !AVAILABILITY.has(preference.availability) ||
        (
          preference.accepting &&
          preference.availability !== "available"
        )
      ) {
        throw invalid();
      }

      accepting = preference.accepting;
      status = preference.availability;
    }

    const data = await call(

      "jcn_support_staff_availability_v1",

      {

        p_agent_id: staff.id,

        p_session_id: staff.sessionId,

        p_accepting: accepting,

        p_availability: status
      }
    );

    if (
      data.agent_id !== staff.id ||
      data.role !== staff.role ||
      data.online !== true ||
      typeof data.accepting !== "boolean" ||
      !AVAILABILITY.has(data.availability) ||
      (
        data.accepting &&
        data.availability !== "available"
      )
    ) {
      throw unavailable();
    }

    if (
      preference !== null &&
      (
        data.accepting !== accepting ||
        data.availability !== status
      )
    ) {
      throw unavailable();
    }

    return {

      agentId: staff.id,
      role: staff.role,
      online: true,

      accepting: data.accepting,

      availability: data.availability
    };
  }

  async function inbox(actor, options = {}) {

    const staff = identity(actor);

    const { cursor, limit } =
      pagination(options, "afterId");

    const data = await call(

      "jcn_support_staff_inbox_v1",

      {

        p_agent_id: staff.id,

        p_session_id: staff.sessionId,

        p_after_id: cursor,

        p_limit: limit
      }
    );

    if (
      !MODES.has(data.mode) ||
      !Array.isArray(data.conversations) ||
      data.conversations.length > limit
    ) {
      throw unavailable();
    }

    let previous = cursor;

    const conversations =
      data.conversations.map(row => {

        if (!row) throw unavailable();

        const id =
          outputUuid(row.conversation_id);

        if (
          previous !== null &&
          id <= previous
        ) {
          throw unavailable();
        }

        previous = id;

        if (
          !["ai", "waiting", "human"].includes(
            row.state
          ) ||
          typeof row.category !== "string" ||
          !row.category.trim() ||
          typeof row.assigned_to_me !== "boolean" ||
          typeof row.has_pending_message !== "boolean" ||
          row.assigned_to_me !== (row.state === "human")
        ) {
          throw unavailable();
        }

        if (
          row.state !== "human" &&
          (
            !row.has_pending_message ||
            data.mode === "ai_only" ||
            (
              row.state === "ai" &&
              !["manual_takeover", "hybrid"].includes(data.mode)
            )
          )
        ) {
          throw unavailable();
        }

        if (
          (row.state === "waiting") !==
          (row.waiting_since !== null)
        ) {
          throw unavailable();
        }

        return {

          conversationId: id,

          category: row.category,

          ...(typeof row.customer_name === "string" && row.customer_name.trim() ? { customerName: Array.from(row.customer_name.trim()).slice(0,120).join("") } : {}),

          state: row.state,

          version: version(row.version),

          assignedToMe: row.assigned_to_me,

          hasPendingMessage:
            row.has_pending_message,

          waitingSince:

            row.waiting_since === null
              ? null
              : outputTime(row.waiting_since),

          updatedAt:
            outputTime(row.updated_at)
        };
      });

    const nextAfterId =
      nullableUuid(data.next_after_id);

    if (
      nextAfterId !== null &&
      (
        conversations.length !== limit ||
        conversations.at(-1)?.conversationId !== nextAfterId
      )
    ) {
      throw unavailable();
    }

    // Explicit output fields prevent accidental
    // disclosure of customer identities or AI tokens.

    return {

      mode: data.mode,

      conversations,

      nextAfterId
    };
  }

  async function history(
    actor,
    conversationId,
    options = {}
  ) {

    const staff = identity(actor);

    const id = inputUuid(conversationId);

    const { cursor, limit } =
      pagination(options, "beforeMessageId");

    const data = await call(

      "jcn_support_staff_history_v1",

      {

        p_agent_id: staff.id,

        p_session_id: staff.sessionId,

        p_conversation_id: id,

        p_before_message_id: cursor,

        p_limit: limit
      },

      true
    );

    if (
      outputUuid(data.conversation_id) !== id ||
      data.state !== "human" ||
      !Array.isArray(data.messages) ||
      data.messages.length > limit
    ) {
      throw unavailable();
    }

    const seen = new Set();

    const messages = data.messages.map(row => {

      if (
        !row ||
        !["customer", "agent", "ai", "system"]
          .includes(row.sender_type) ||
        typeof row.content !== "string" ||
        !row.content.trim()
      ) {
        throw unavailable();
      }

      const maximum =
        row.sender_type === "customer"
          ? 600
          : 6000;

      // Match PostgreSQL character counting
      // rather than UTF-16 code-unit counting.

      if (Array.from(row.content).length > maximum) {
        throw unavailable();
      }

      const messageId = outputUuid(row.id);

      if (
        seen.has(messageId) ||
        messageId === cursor
      ) {
        throw unavailable();
      }

      seen.add(messageId);

      return {

        id: messageId,

        senderType: row.sender_type,

        content: row.content,

        createdAt: outputTime(row.created_at),

        replyToId:
          nullableUuid(row.reply_to_id)
      };
    });

    const nextBeforeMessageId =
      nullableUuid(data.next_before_message_id);

    if (
      nextBeforeMessageId !== null &&
      (
        messages.length !== limit ||
        messages.at(-1)?.id !== nextBeforeMessageId
      )
    ) {
      throw unavailable();
    }

    return {

      conversationId: id,

      state: "human",

      version: version(data.version),

      messages,

      nextBeforeMessageId
    };
  }

  return Object.freeze({
    availability,
    inbox,
    history
  });
}

module.exports = {

  createStaffSupportService,

  StaffSupportError
};
