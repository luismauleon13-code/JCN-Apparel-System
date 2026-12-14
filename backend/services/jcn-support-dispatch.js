"use strict";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class DispatchError extends Error {
  constructor(code, statusCode, message) {
    super(message);
    this.name = "DispatchError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function unavailable() {
  return new DispatchError(
    "SUPPORT_UNAVAILABLE",
    503,
    "Support processing is temporarily unavailable."
  );
}

function validUuid(value) {
  return typeof value === "string" &&
    UUID.test(value);
}

function outputUuid(value) {
  if (!validUuid(value)) {
    throw unavailable();
  }

  return value.toLowerCase();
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

function outputTime(value) {
  if (
    typeof value !== "string" ||
    !Number.isFinite(Date.parse(value))
  ) {
    throw unavailable();
  }

  return value;
}

function createDispatchService(
  supabase,
  options = {}
) {

  const {
    generateReply,
    trustedCustomerProvider = false,
    clock = Date.now,
    providerTimeoutMs = 20000
  } = options;

  if (
    !supabase ||
    typeof supabase.rpc !== "function" ||
    typeof supabase.from !== "function" ||
    typeof generateReply !== "function" ||
    typeof trustedCustomerProvider !== "boolean" ||
    typeof clock !== "function" ||
    !Number.isInteger(providerTimeoutMs) ||
    providerTimeoutMs < 1 ||
    providerTimeoutMs > 30000
  ) {
    throw new TypeError(
      "Invalid support dispatch configuration."
    );
  }

  async function rpc(name, args) {

    try {

      const result = await supabase.rpc(
        name,
        args
      );

      if (!result || result.error) {
        throw unavailable();
      }

      return result.data;

    } catch {
      throw unavailable();
    }
  }

  async function read(query) {

    try {

      const result = await query;

      if (!result || result.error) {
        throw unavailable();
      }

      return result.data;

    } catch {
      throw unavailable();
    }
  }

  // Server-only context loader.
  // Never accept customer identity or AI
  // lease credentials directly from a browser.

  async function loadContext(
    conversationId,
    messageId,
    claimToken
  ) {

    const chat = await read(

      supabase
        .from("jcn_support_conversations")
        .select(
          "id,customer_id,category,state,ai_reply_to,ai_claim_expires_at"
        )
        .eq("id", conversationId)
        .eq("ai_claim_token", claimToken)
        .maybeSingle()
    );

    if (!chat) return null;

    if (
      chat.id !== conversationId ||
      chat.state !== "ai" ||
      chat.ai_reply_to !== messageId ||
      typeof chat.customer_id !== "string" ||
      !chat.customer_id.trim() ||
      typeof chat.category !== "string"
    ) {
      return null;
    }

    const expiresAt = outputTime(
      chat.ai_claim_expires_at
    );

    if (Date.parse(expiresAt) <= clock()) {
      return null;
    }

    // Recheck account status and feature setting.

    const allowed = await rpc(
      "jcn_support_customer_allowed_v1",
      {
        p_customer_id: chat.customer_id
      }
    );

    if (allowed !== true) {
      return null;
    }

    // Only load the customer message associated
    // with the currently claimed conversation.

    const target = await read(

      supabase
        .from("jcn_support_messages")
        .select(
          "id,sender_type,sender_id,content,created_at"
        )
        .eq("conversation_id", conversationId)
        .eq("id", messageId)
        .eq("sender_type", "customer")
        .eq("sender_id", chat.customer_id)
        .maybeSingle()
    );

    if (
      !target ||
      target.id !== messageId ||
      target.sender_type !== "customer" ||
      target.sender_id !== chat.customer_id ||
      typeof target.content !== "string" ||
      !target.content.trim() ||
      target.content.length > 1200
    ) {
      return null;
    }

    const targetTime = outputTime(
      target.created_at
    );

    // Load up to ten earlier messages.
    // Do not include later customer questions.

    const rows = await read(

      supabase
        .from("jcn_support_messages")
        .select("sender_type,content,created_at")
        .eq("conversation_id", conversationId)
        .in("sender_type", [
          "customer",
          "agent",
          "ai"
        ])
        .lt("created_at", targetTime)
        .order("created_at", {
          ascending: false
        })
        .order("id", {
          ascending: false
        })
        .limit(10)
    );

    if (
      !Array.isArray(rows) ||
      rows.length > 10
    ) {
      throw unavailable();
    }

    const history = rows.map(row => {

      if (
        !row ||
        !["customer", "agent", "ai"]
          .includes(row.sender_type) ||
        typeof row.content !== "string" ||
        !row.content.trim() ||
        row.content.length > 12000 ||
        Date.parse(outputTime(row.created_at)) >
          Date.parse(targetTime)
      ) {
        throw unavailable();
      }

      return {
        senderType: row.sender_type,
        content: row.content
      };
    }).reverse();

    return {
      customerId: chat.customer_id,
      expiresAt,
      message: target.content,
      category: chat.category,
      history
    };
  }

  async function providerReply(
    context,
    timeoutMs
  ) {

    const controller = new AbortController();

    let timer;

    try {

      return await Promise.race([

        Promise.resolve().then(() =>

          generateReply({

            message: context.message,
            category: context.category,
            history: context.history,

            ...(trustedCustomerProvider
              ? { customerId: context.customerId }
              : {}),

            signal: controller.signal
          })
        ),

        new Promise((resolve, reject) => {

          timer = setTimeout(() => {

            controller.abort();

            reject(new Error(
              "Support provider timeout"
            ));

          }, timeoutMs);
        })
      ]);

    } finally {

      clearTimeout(timer);
      controller.abort();
    }
  }

  // Internal worker operation.
  // Do not expose as a generic public HTTP route.

  async function run(
    conversationId,
    expectedVersion
  ) {

    if (
      !validUuid(conversationId) ||
      !Number.isSafeInteger(expectedVersion) ||
      expectedVersion < 0 ||
      expectedVersion >= Number.MAX_SAFE_INTEGER
    ) {
      throw new DispatchError(
        "INVALID_INPUT",
        400,
        "Invalid dispatch request."
      );
    }

    conversationId =
      conversationId.toLowerCase();

    const data = await rpc(

      "jcn_support_dispatch_v1",

      {
        p_conversation_id: conversationId,
        p_expected_version: expectedVersion
      }
    );

    function result(action, extra = {}) {

      return {
        action,
        conversationId,
        ...extra
      };
    }

    if (data === null) {
      return result("CONFLICT");
    }

    if (
      !data ||
      typeof data !== "object" ||
      Array.isArray(data)
    ) {
      throw unavailable();
    }

    const action = data.action;

    const version =
      outputVersion(data.version);

    const state = data.state;

    const allowedStates = {

      CLAIM_AI: ["ai"],
      WAIT_HUMAN: ["waiting"],
      HUMAN_OWNED: ["human"],
      DEFER: ["ai"],
      RECHECK: ["ai", "waiting"],
      IDLE: ["ai", "waiting"],
      CLOSED: ["resolved"]
    };

    if (
      !Object.hasOwn(allowedStates, action) ||
      !allowedStates[action].includes(state)
    ) {
      throw unavailable();
    }

    const changed = [
      "CLAIM_AI",
      "RECHECK"
    ].includes(action);

    const validVersions = changed

      ? [expectedVersion + 1]

      : action === "WAIT_HUMAN"

        ? [
            expectedVersion,
            expectedVersion + 1
          ]

        : [expectedVersion];

    if (!validVersions.includes(version)) {
      throw unavailable();
    }

    const base = {
      state,
      version
    };

    switch (action) {

      case "CLOSED":
      case "IDLE":
      case "RECHECK":

        return result(action, base);

      case "DEFER":

        return result(action, {
          ...base,
          retryAt: outputTime(data.retry_at)
        });

      case "WAIT_HUMAN": {

        const waitingSince =
          outputTime(data.waiting_since);

        const deadline = data.deadline === null

          ? null

          : outputTime(data.deadline);

        if (
          deadline !== null &&
          Date.parse(deadline) <
            Date.parse(waitingSince)
        ) {
          throw unavailable();
        }

        return result(action, {

          ...base,

          messageId:
            outputUuid(data.message_id),

          waitingSince,
          deadline
        });
      }

      case "HUMAN_OWNED":

        if (
          typeof data.agent_id !== "string" ||
          !data.agent_id.trim()
        ) {
          throw unavailable();
        }

        return result(action, {

          ...base,

          agentId: data.agent_id,

          messageId: data.message_id === null

            ? null

            : outputUuid(data.message_id)
        });
    }

    // CLAIM_AI: claim token must remain private.

    const messageId =
      outputUuid(data.message_id);

    const claimToken =
      outputUuid(data.claim_token);

    const expiresAt =
      outputTime(data.expires_at);

    function retryLater(reason) {

      return result("RETRY_LATER", {

        ...base,
        messageId,

        retryAt: expiresAt,
        reason
      });
    }

    if (
      Date.parse(expiresAt) - clock() <= 2000
    ) {
      return retryLater("lease_expiring");
    }

    const context = await loadContext(
      conversationId,
      messageId,
      claimToken
    );

    if (!context) {
      return result("CONFLICT");
    }

    if (
      Date.parse(context.expiresAt) !==
      Date.parse(expiresAt)
    ) {
      return result("CONFLICT");
    }

    // Reserve at least two seconds of
    // the remaining lease for completion.

    const budget = Math.min(

      providerTimeoutMs,

      Date.parse(expiresAt) -
        clock() - 2000
    );

    if (budget < 1) {
      return retryLater("lease_expiring");
    }

    let reply;

    try {

      reply = await providerReply(
        context,
        budget
      );

    } catch {

      // Leave the customer message unanswered.
      // A future worker can recover the lease.

      return retryLater("provider_unavailable");
    }

    let metadata = {
      source: "jcn_smart_support"
    };

    // Only the explicitly configured internal JCN
    // provider may return structured chatbot output.

    if (trustedCustomerProvider) {

      try {

        if (
          !reply ||
          typeof reply !== "object" ||
          Array.isArray(reply)
        ) {
          throw new Error("Invalid structured reply");
        }

        const { normalizeMetadata } = require(
          "./jcn-support-chatbot-provider"
        );

        metadata = {
          ...normalizeMetadata(reply.metadata),
          source: "jcn_smart_support"
        };

        reply = reply.reply;

      } catch {

        return retryLater("invalid_provider_reply");
      }
    }

    if (
      typeof reply !== "string" ||
      !reply.trim() ||
      reply.trim().length > 6000 ||
      reply.includes("\u0000")
    ) {

      return retryLater("invalid_provider_reply");
    }

    if (
      Date.parse(expiresAt) - clock() <= 2000
    ) {
      return retryLater("lease_expiring");
    }

    // Check current customer eligibility again.
    // Database completion hardening remains
    // a separate production requirement.

    const stillAllowed = await rpc(
      "jcn_support_customer_allowed_v1",
      {
        p_customer_id: context.customerId
      }
    );

    if (stillAllowed !== true) {
      return result("CONFLICT");
    }

    if (
      Date.parse(expiresAt) - clock() <= 2000
    ) {
      return retryLater("lease_expiring");
    }

    const saved = await rpc(

      "jcn_support_finish_ai_v1",

      {
        p_conversation_id: conversationId,

        p_claim_token: claimToken,

        p_content: reply.trim(),

        p_metadata: metadata
      }
    );

    if (saved === null) {
      return result("CONFLICT");
    }

    // Another customer message may have arrived
    // during AI processing. Do not guess the
    // conversation's final database version.

    return result("AI_REPLIED", {

      messageId:
        outputUuid(saved),

      replyToId:
        messageId,

      requiresRecheck: true
    });
  }

  return Object.freeze({
    run
  });
}

module.exports = {

  createDispatchService,

  DispatchError
};