"use strict";

const ALLOWED_ROLES = new Set([
  "admin",
  "cashier",
  "inventory_staff",
  "graphic_designer"
]);

function normalize(value) {
  return typeof value === "string"
    ? value.trim().toLowerCase()
    : "";
}

function accountId(value) {
  if (
    typeof value !== "string" &&
    typeof value !== "number"
  ) {
    return "";
  }

  if (
    typeof value === "number" &&
    !Number.isSafeInteger(value)
  ) {
    return "";
  }

  return String(value).trim();
}

function timestamp(value) {
  if (typeof value === "number") {
    return Number.isFinite(value)
      ? value
      : NaN;
  }

  if (typeof value !== "string") {
    return NaN;
  }

  return Date.parse(value);
}

// This service receives normalized records
// from a trusted backend database adapter.
//
// Never use browser-provided presence,
// account roles or availability records.

function buildAgents(input = {}) {
  const {
    accounts = [],
    sessions = [],
    preferences = [],
    now,
    ttlMs = 90000
  } = input;

  if (
    !Array.isArray(accounts) ||
    !Array.isArray(sessions) ||
    !Array.isArray(preferences) ||
    !Number.isFinite(now) ||
    !Number.isFinite(ttlMs) ||
    ttlMs <= 0
  ) {
    throw new TypeError(
      "Invalid support presence context"
    );
  }

  const activeAccounts = new Map();

  for (const account of accounts) {
    if (!account) continue;

    const id = accountId(account.id);
    const role = normalize(account.role);

    if (
      !id ||
      !ALLOWED_ROLES.has(role) ||
      normalize(account.status) !== "active"
    ) {
      continue;
    }

    activeAccounts.set(id, {
      id,
      role
    });
  }

  const preferenceMap = new Map();

  for (const preference of preferences) {
    if (!preference) continue;

    const id = accountId(
      preference.agentId
    );

    if (!activeAccounts.has(id)) {
      continue;
    }

    preferenceMap.set(id, {
      accepting:
        preference.accepting === true,

      availability:
        normalize(preference.availability)
    });
  }

  const validSessions = new Map();

  for (const session of sessions) {
    if (!session) continue;

    const id = accountId(
      session.accountId
    );

    if (!activeAccounts.has(id)) {
      continue;
    }

    // Missing or terminated session data
    // must not be treated as online.

    if (
      typeof session.id !== "string" ||
      !session.id.trim() ||
      session.endedAt !== null
    ) {
      continue;
    }

    const lastSeenAt = timestamp(
      session.lastSeenAt
    );

    const expiresAt = timestamp(
      session.expiresAt
    );

    if (
      !Number.isFinite(lastSeenAt) ||
      !Number.isFinite(expiresAt) ||
      lastSeenAt > now ||
      now - lastSeenAt >= ttlMs ||
      expiresAt <= now
    ) {
      continue;
    }

    const previous = validSessions.get(id);

    if (
      !previous ||
      lastSeenAt > previous.lastSeenAt ||
      (
        lastSeenAt === previous.lastSeenAt &&
        expiresAt > previous.expiresAt
      )
    ) {
      validSessions.set(id, {
        lastSeenAt,
        expiresAt
      });
    }
  }

  const agents = [];

  for (const [id, session] of validSessions) {
    const account = activeAccounts.get(id);

    const preference = preferenceMap.get(id);

    agents.push({
      id,
      role: account.role,
      active: true,

      // Default to not accepting new chats
      // until availability is configured.

      accepting: Boolean(
        preference &&
        preference.accepting &&
        preference.availability === "available"
      ),

      lastSeenAt: session.lastSeenAt,
      expiresAt: session.expiresAt
    });
  }

  return agents.sort(
    (a, b) => a.id.localeCompare(b.id)
  );
}

function summarizeAvailability(agents) {
  if (!Array.isArray(agents)) {
    throw new TypeError(
      "Invalid support agent list"
    );
  }

  const onlineCount = agents.filter(
    agent => agent.active === true
  ).length;

  const availableCount = agents.filter(
    agent =>
      agent.active === true &&
      agent.accepting === true
  ).length;

  return {
    onlineCount,
    availableCount,

    humanAvailable:
      availableCount > 0,

    aiFallbackAvailable:
      availableCount === 0
  };
}

module.exports = {
  buildAgents,
  summarizeAvailability
};