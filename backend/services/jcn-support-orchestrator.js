"use strict";

const {
  route
} = require("./jcn-support-router");

const MODES = new Set([
  "hybrid",
  "ai_only",
  "human_only",
  "manual_takeover"
]);

const STATES = new Set([
  "ai",
  "waiting",
  "human",
  "resolved"
]);

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validUuid(value) {

  return typeof value === "string" &&
    UUID.test(value);
}

function validId(value) {

  return typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= 128;
}

function reject() {

  throw new TypeError(
    "Invalid support orchestration context."
  );
}

function validate(input) {

  if (!input || typeof input !== "object") {
    reject();
  }

  const {
    settings,
    conversation,
    pendingMessageId,
    agents,
    now
  } = input;

  if (
    !settings ||
    typeof settings.enabled !== "boolean" ||
    !MODES.has(settings.mode) ||
    !Number.isInteger(settings.handoverTimeoutSeconds) ||
    settings.handoverTimeoutSeconds < 15 ||
    settings.handoverTimeoutSeconds > 300 ||
    !Number.isInteger(settings.heartbeatTimeoutSeconds) ||
    settings.heartbeatTimeoutSeconds < 30 ||
    settings.heartbeatTimeoutSeconds > 600
  ) {
    reject();
  }

  if (
    !conversation ||
    !validUuid(conversation.id) ||
    !STATES.has(conversation.state) ||
    !Number.isSafeInteger(conversation.version) ||
    conversation.version < 0 ||
    conversation.version >= Number.MAX_SAFE_INTEGER ||
    typeof conversation.firstAnswered !== "boolean" ||
    typeof conversation.category !== "string" ||
    !conversation.category.trim()
  ) {
    reject();
  }

  if (
    !Number.isFinite(now) ||
    !Array.isArray(agents) ||
    (
      pendingMessageId !== null &&
      !validUuid(pendingMessageId)
    )
  ) {
    reject();
  }

  const owner = conversation.assignedAgentId;

  if (
    conversation.state === "human"
      ? !validId(owner)
      : owner !== null
  ) {
    reject();
  }

  const waitingSince =
    conversation.waitingSince;

  if (
    conversation.state === "waiting"
      ? (
          !Number.isFinite(waitingSince) ||
          waitingSince > now
        )
      : waitingSince !== null
  ) {
    reject();
  }

  const lease = conversation.aiClaimToken;
  const expires = conversation.aiClaimExpiresAt;
  const replyTo = conversation.aiReplyTo;

  if (lease === null) {

    if (
      expires !== null ||
      replyTo !== null
    ) {
      reject();
    }

  } else {

    if (
      !validUuid(lease) ||
      !validUuid(replyTo) ||
      !Number.isFinite(expires) ||
      conversation.state !== "ai"
    ) {
      reject();
    }
  }

  return input;
}

// This module receives server-authoritative,
// normalized database snapshots.
//
// pendingMessageId must represent the oldest
// outstanding customer message.
//
// This service only plans actions.
// Database functions must revalidate all
// conditions before executing mutations.

function decide(input) {

  const {
    settings,
    conversation: chat,
    pendingMessageId,
    agents,
    now
  } = validate(input);

  function plan(action, details = {}) {

    return {

      action,

      conversationId: chat.id,

      expectedVersion: chat.version,

      ...details
    };
  }

  if (!settings.enabled) {

    return plan("DISABLED");
  }

  if (chat.state === "resolved") {

    return plan("CLOSED");
  }

  const activeLease = Boolean(
    chat.aiClaimToken !== null &&
    chat.aiClaimExpiresAt > now
  );

  // Never overlap AI processing with
  // another AI claim or human takeover.

  if (activeLease) {

    return plan("DEFER", {

      reason: "ai_in_flight",

      retryAfter: chat.aiClaimExpiresAt
    });
  }

  // Existing human ownership must be reconciled
  // before switching to AI-only mode.

  if (
    chat.state === "human" &&
    settings.mode === "ai_only"
  ) {

    return plan("RECONCILE_MODE", {

      reason: "human_owner_in_ai_only_mode"
    });
  }

  const decision = route({

    mode: settings.mode,

    now,

    agents,

    category: chat.category,

    firstAnswered:
      chat.state === "human"
        ? true
        : chat.firstAnswered,

    assignedAgentId:
      chat.assignedAgentId,

    waitingSince:
      chat.waitingSince,

    aiInFlight: false,

    timeoutMs:
      settings.handoverTimeoutSeconds * 1000,

    ttlMs:
      settings.heartbeatTimeoutSeconds * 1000
  });

  // Recover disconnected ownership before
  // performing any further routing action.

  if (
    chat.state === "human" &&
    decision.action !== "HUMAN"
  ) {

    return plan("RECOVER_OFFLINE", {

      previousAgentId:
        chat.assignedAgentId
    });
  }

  if (pendingMessageId === null) {

    return plan("IDLE");
  }

  switch (decision.action) {

    case "HUMAN":

      return plan("HUMAN_OWNED", {

        agentId: decision.agentId,

        messageId: pendingMessageId
      });

    case "WAIT_HUMAN":

      if (chat.state === "waiting") {

        return plan("WAIT_HUMAN", {

          candidateIds:
            decision.candidateIds,

          waitingSince:
            decision.waitingSince,

          deadline:
            decision.deadline
        });
      }

      // The database must establish the actual
      // waiting timestamp atomically.

      return plan("QUEUE_HUMAN", {

        candidateIds:
          decision.candidateIds
      });

    case "AI":

      return plan("CLAIM_AI", {

        messageId:
          pendingMessageId,

        reason:
          decision.reason
      });

    case "DEFER":

      return plan("DEFER", {

        reason: decision.reason
      });

    default:

      reject();
  }
}

module.exports = {
  decide
};