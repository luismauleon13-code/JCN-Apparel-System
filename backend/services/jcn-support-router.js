"use strict";

const MODES = new Set([
  "hybrid",
  "ai_only",
  "human_only",
  "manual_takeover"
]);

const ROLES = new Set([
  "admin",
  "cashier",
  "inventory_staff",
  "graphic_designer"
]);

const DEPARTMENTS = Object.freeze({
  payment: "cashier",
  refund: "cashier",
  stock: "inventory_staff",
  product: "inventory_staff",
  customization: "graphic_designer",
  design: "graphic_designer",
  general: "admin",
  order: "admin"
});

function online(agent, now, ttlMs) {
  return Boolean(
    agent &&
    typeof agent.id === "string" &&
    agent.id &&
    ROLES.has(agent.role) &&
    agent.active === true &&
    Number.isFinite(agent.lastSeenAt) &&
    agent.lastSeenAt <= now &&
    now - agent.lastSeenAt < ttlMs &&
    Number.isFinite(agent.expiresAt) &&
    agent.expiresAt > now
  );
}

function context(input = {}) {
  const {
    mode = "hybrid",
    now,
    agents = [],
    category = "general",
    firstAnswered = false,
    aiInFlight = false,
    assignedAgentId = null,
    waitingSince = null,
    timeoutMs = 60000,
    ttlMs = 90000
  } = input;

  if (
    !MODES.has(mode) ||
    !Number.isFinite(now) ||
    !Array.isArray(agents) ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0 ||
    !Number.isFinite(ttlMs) ||
    ttlMs <= 0 ||
    (
      waitingSince !== null &&
      (
        !Number.isFinite(waitingSince) ||
        waitingSince > now
      )
    )
  ) {
    throw new TypeError(
      "Invalid support routing context"
    );
  }

  const preferred = Object.hasOwn(
    DEPARTMENTS,
    category
  )
    ? DEPARTMENTS[category]
    : "admin";

  const rank = a =>
    a.role === preferred ? 0 :
    a.role === "admin" ? 1 : 2;

  const active = agents.filter(
    a => online(a, now, ttlMs)
  );

  const candidates = active
    .filter(a => a.accepting === true)
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        a.id.localeCompare(b.id)
    );

  return {
    mode,
    now,
    firstAnswered,
    aiInFlight,
    assignedAgentId,
    waitingSince,
    timeoutMs,
    active,
    candidates
  };
}

function route(input) {
  const c = context(input);

  const ai = reason => ({
    action: "AI",
    reason
  });

  const wait = () => ({
    action: "WAIT_HUMAN",

    candidateIds: c.candidates.map(
      a => a.id
    ),

    waitingSince:
      c.waitingSince ?? c.now,

    deadline:
      c.mode === "human_only"
        ? null
        : (c.waitingSince ?? c.now) +
          c.timeoutMs
  });

  // Prevent overlapping AI responses.
  if (c.aiInFlight) {
    return {
      action: "DEFER",
      reason: "ai_in_flight"
    };
  }

  // Admin-controlled AI-only mode.
  if (c.mode === "ai_only") {
    return ai("ai_only");
  }

  // AI always answers the first question
  // in Hybrid Mode.
  if (
    c.mode === "hybrid" &&
    !c.firstAnswered
  ) {
    return ai("first_response");
  }

  // Existing human assignment.
  if (c.assignedAgentId) {
    if (
      c.active.some(
        a => a.id === c.assignedAgentId
      )
    ) {
      return {
        action: "HUMAN",
        agentId: c.assignedAgentId
      };
    }

    if (c.mode !== "human_only") {
      return ai("agent_unavailable");
    }
  }

  // Human-only mode never falls back to AI.
  if (c.mode === "human_only") {
    return wait();
  }

  // AI continues until manual takeover.
  if (c.mode === "manual_takeover") {
    return ai("manual_mode");
  }

  // Automatic AI fallback decision.
  if (
    c.waitingSince !== null &&
    c.now - c.waitingSince >= c.timeoutMs
  ) {
    return ai("handover_timeout");
  }

  // Nobody available to accept.
  if (!c.candidates.length) {
    return ai("no_available_agent");
  }

  // Online agents can accept the conversation.
  return wait();
}

function canTakeOver(input, agentId) {
  const c = context(input);

  if (
    c.mode === "ai_only" ||
    c.aiInFlight ||
    (
      c.mode === "hybrid" &&
      !c.firstAnswered
    )
  ) {
    return false;
  }

  if (
    c.assignedAgentId &&
    c.assignedAgentId !== agentId
  ) {
    return false;
  }

  if (
    c.mode === "hybrid" &&
    c.waitingSince !== null &&
    c.now - c.waitingSince >= c.timeoutMs
  ) {
    return false;
  }

  return c.candidates.some(
    a => a.id === agentId
  );
}

module.exports = {
  route,
  canTakeOver
};