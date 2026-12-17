"use strict";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STATES = new Set([
  "ai",
  "waiting",
  "human",
  "resolved"
]);

const SENDERS = new Set([
  "customer",
  "ai",
  "agent",
  "system"
]);

class CustomerSupportError extends Error {

  constructor(code, statusCode, message) {

    super(message);

    this.name = "CustomerSupportError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function invalid(message) {

  return new CustomerSupportError(
    "INVALID_INPUT",
    400,
    message
  );
}

function unavailable() {

  return new CustomerSupportError(
    "SUPPORT_UNAVAILABLE",
    503,
    "Customer support is temporarily unavailable."
  );
}

function validUuid(value) {

  return typeof value === "string" &&
    UUID.test(value);
}

function inputUuid(value, label) {

  if (!validUuid(value)) {
    throw invalid("Invalid " + label + ".");
  }

  return value.toLowerCase();
}

function outputUuid(value) {

  if (!validUuid(value)) {
    throw unavailable();
  }

  return value.toLowerCase();
}

// Identity must come from verifyCustomerToken.
// Never pass req.body as the actor.

function customerIdentity(actor) {

  if (
    !actor ||
    actor.role !== "customer" ||
    actor.status !== "active"
  ) {
    throw new CustomerSupportError(
      "FORBIDDEN",
      403,
      "Active customer authorization required."
    );
  }

  if (
    typeof actor.id !== "string" &&
    !Number.isSafeInteger(actor.id)
  ) {
    throw new CustomerSupportError(
      "FORBIDDEN",
      403,
      "Invalid customer identity."
    );
  }

  const id = String(actor.id).trim();

  if (
    !id ||
    id.length > 128 ||
    /[\u0000-\u001f\u007f]/.test(id)
  ) {
    throw new CustomerSupportError(
      "FORBIDDEN",
      403,
      "Invalid customer identity."
    );
  }

  return id;
}

function messageContent(value) {

  if (typeof value !== "string") {
    throw invalid("Message content is required.");
  }

  const content = value.trim();

  if (
    !content ||
    content.length > 600 ||
    content.includes("\u0000")
  ) {
    throw invalid(
      "Message must contain 1 to 600 characters."
    );
  }

  return content;
}

function outputVersion(value) {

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

function outputState(value) {

  if (!STATES.has(value)) {
    throw unavailable();
  }

  return value;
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

function outputNullableUuid(value) {

  return value === null
    ? null
    : outputUuid(value);
}

function normalizeDesignConcept(value) {

  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    value.placement !== "front"
  ) {
    return null;
  }

  const result = {};

  for (const [key, max] of [

    ["title", 60],

    ["text", 40],

    ["description", 240]

  ]) {

    if (typeof value[key] !== "string") {
      return null;
    }

    const text = value[key].trim();

    const length = Array.from(text).length;

    if (
      length < 1 ||
      length > max ||
      /[<>{}\u0000-\u001f\u007f]/.test(text) ||
      /https?:\/\/|javascript:|data:/i.test(text)
    ) {
      return null;
    }

    result[key] = text;
  }

  return Object.freeze({
    ...result,
    placement: "front"
  });
}

function createCustomerSupportService(supabase) {

  if (
    !supabase ||
    typeof supabase.rpc !== "function"
  ) {
    throw new TypeError(
      "Server-side database client required."
    );
  }

  async function call(name, args, readOnly = false) {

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

      throw new CustomerSupportError(

        readOnly ? "NOT_FOUND" : "STATE_CONFLICT",

        readOnly ? 404 : 409,

        readOnly
          ? "Conversation or history page unavailable."
          : "Conversation action is unavailable."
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

  async function open(actor) {

    const customerId =
      customerIdentity(actor);

    const data = await call(
      "jcn_support_open_customer_v1",
      {
        p_customer_id: customerId
      }
    );

    const state = outputState(data.state);

    if (
      state === "resolved" ||
      typeof data.first_answered !== "boolean" ||
      typeof data.category !== "string" ||
      !data.category.trim()
    ) {
      throw unavailable();
    }

    return {

      conversationId:
        outputUuid(data.conversation_id),

      state,

      category: data.category,

      version:
        outputVersion(data.version),

      firstAnswered:
        data.first_answered,

      createdAt:
        outputTime(data.created_at)
    };
  }

  async function append(
    actor,
    conversationId,
    clientMessageId,
    content
  ) {

    const customerId =
      customerIdentity(actor);

    const id = inputUuid(
      conversationId,
      "conversation ID"
    );

    const key = inputUuid(
      clientMessageId,
      "client message ID"
    );

    const message =
      messageContent(content);

    const data = await call(
      require('./jcn-support-inquiries').humanRequest(message)
        ? "jcn_support_request_human_v1"
        : "jcn_support_append_customer_v1",
      {
        p_customer_id: customerId,
        p_conversation_id: id,
        p_client_message_id: key,
        p_content: message
      }
    );

    if (
      outputUuid(data.conversation_id) !== id ||
      outputUuid(data.client_message_id) !== key ||
      typeof data.duplicate !== "boolean"
    ) {
      throw unavailable();
    }

    const state =
      outputState(data.state);

    if (
      state === "resolved" &&
      !data.duplicate
    ) {
      throw unavailable();
    }

    return {

      conversationId: id,

      messageId:
        outputUuid(data.message_id),

      clientMessageId: key,

      version:
        outputVersion(data.version),

      state,

      duplicate:
        data.duplicate
    };
  }


  // JCN STAFF IDENTITY - BEGIN
  async function enrichStaffIdentity(conversationId, messages) {

    const ids = messages
      .filter(message => message.senderType === "agent")
      .map(message => message.id);

    if (!ids.length) return;

    const roles = new Set([
      "admin",
      "cashier",
      "inventory_staff",
      "graphic_designer"
    ]);

    try {

      // Called only after successful customer-owned history validation.
      const rows = await supabase
        .from("jcn_support_messages")
        .select("id,sender_id")
        .eq("conversation_id", conversationId)
        .eq("sender_type", "agent")
        .in("id", ids)
        .abortSignal(AbortSignal.timeout(1500));

      if (rows.error || !Array.isArray(rows.data)) return;

      const allowedIds = new Set(ids);

      const senders = new Map(
        rows.data
          .filter(row =>
            allowedIds.has(row.id) &&
            validUuid(row.sender_id)
          )
          .map(row => [row.id, row.sender_id.toLowerCase()])
      );

      const staffIds = [...new Set(senders.values())];

      if (!staffIds.length) return;

      const result = await supabase
        .from("admin_users")
        .select("id,full_name,role")
        .in("id", staffIds)
        .abortSignal(AbortSignal.timeout(1500));

      if (result.error || !Array.isArray(result.data)) return;

      const directory = new Map();

      for (const row of result.data) {

        if (!validUuid(row.id) || !roles.has(row.role)) continue;

        const firstName = String(row.full_name || "")
          .trim().split(/\s+/)[0];

        const validName =
          firstName.length > 0 &&
          firstName.length <= 40 &&
          /^[\p{L}\p{M}.'?-]+$/u.test(firstName);

        directory.set(row.id.toLowerCase(), {
          staffDisplayName: validName ? firstName : "JCN",
          staffRole: row.role
        });
      }

      for (const message of messages) {

        if (message.senderType !== "agent") continue;

        const identity = directory.get(senders.get(message.id));

        if (identity) Object.assign(message, identity);
      }

    } catch {
      // Optional identity enrichment must never block conversation history.
    }
  }
  // JCN STAFF IDENTITY - END

  const readStaffAvailability = require('./jcn-support-availability')
    .createStaffAvailabilityReader(supabase);

  async function history(
    actor,
    conversationId,
    options = {}
  ) {

    const customerId =
      customerIdentity(actor);

    const id = inputUuid(
      conversationId,
      "conversation ID"
    );

    if (
      !options ||
      typeof options !== "object" ||
      Array.isArray(options)
    ) {
      throw invalid("Invalid history options.");
    }

    const {
      limit = 30,
      beforeMessageId = null
    } = options;

    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 50
    ) {
      throw invalid(
        "History limit must be between 1 and 50."
      );
    }

    const before = beforeMessageId === null
      ? null
      : inputUuid(
          beforeMessageId,
          "history cursor"
        );

    const data = await call(

      "jcn_support_customer_history_v1",

      {
        p_customer_id: customerId,
        p_conversation_id: id,
        p_before_message_id: before,
        p_limit: limit
      },

      true
    );

    if (
      outputUuid(data.conversation_id) !== id ||
      !Array.isArray(data.messages) ||
      data.messages.length > limit
    ) {
      throw unavailable();
    }

    const seen = new Set();

    const messages = data.messages.map(message => {

      if (
        !message ||
        !SENDERS.has(message.sender_type) ||
        typeof message.content !== "string" ||
        !message.content.trim() ||
        message.content.length > 12000
      ) {
        throw unavailable();
      }

      const messageId =
        outputUuid(message.id);

      if (
        seen.has(messageId) ||
        messageId === before
      ) {
        throw unavailable();
      }

      seen.add(messageId);

      const designConcept =
        message.sender_type === "ai"
          ? normalizeDesignConcept(
              message.design_concept
            )
          : null;

      return {

        ...(designConcept
          ? { designConcept }
          : {}),

        id: messageId,

        senderType:
          message.sender_type,

        content:
          message.content,

        createdAt:
          outputTime(message.created_at),

        replyToId:
          outputNullableUuid(
            message.reply_to_id
          ),

        clientMessageId:
          message.sender_type === "customer"
            ? outputNullableUuid(
                message.client_message_id
              )
            : null
      };
    });

    await enrichStaffIdentity(id, messages);

    const next =
      outputNullableUuid(
        data.next_before_message_id
      );

    if (
      next !== null &&
      (
        messages.length !== limit ||
        messages.at(-1)?.id !== next
      )
    ) {
      throw unavailable();
    }

    const staffAvailability = before === null && data.state === "ai"
      ? await readStaffAvailability() : "unknown";

    return {

      ...(staffAvailability !== "unknown" ? { staffAvailability } : {}),

      conversationId: id,

      state:
        outputState(data.state),

      version:
        outputVersion(data.version),

      messages,

      nextBeforeMessageId: next
    };
  }

  return Object.freeze({
    open,
    append,
    history
  });
}

module.exports = {

  createCustomerSupportService,

  CustomerSupportError
};
