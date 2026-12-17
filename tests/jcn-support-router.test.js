"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  route,
  canTakeOver
} = require("../backend/services/jcn-support-router");

const now = 1000000;

const agent = (
  id,
  role,
  overrides = {}
) => ({
  id,
  role,
  active: true,
  accepting: true,
  lastSeenAt: now - 1000,
  expiresAt: now + 300000,
  ...overrides
});

const admin = agent(
  "admin-1",
  "admin"
);

const cashier = agent(
  "cashier-1",
  "cashier"
);

const base = {
  now,
  firstAnswered: true,
  agents: [admin, cashier]
};

const decide = overrides =>
  route({ ...base, ...overrides });

test("01 - First question prioritizes available staff", () => {
  assert.equal(
    decide({ firstAnswered: false }).action,
    "WAIT_HUMAN"
  );
});

test("02 - All agents offline", () => {
  assert.equal(
    decide({ agents: [] }).reason,
    "no_available_agent"
  );
});

test("03 - Online follow-up goes to queue", () => {
  assert.equal(
    decide({}).action,
    "WAIT_HUMAN"
  );
});

test("04 - Payment prioritizes cashier", () => {
  assert.deepEqual(
    decide({
      category: "payment"
    }).candidateIds,
    [cashier.id, admin.id]
  );
});

test("05 - Assigned agent receives follow-up", () => {
  assert.deepEqual(
    decide({
      assignedAgentId: admin.id
    }),
    {
      action: "HUMAN",
      agentId: admin.id
    }
  );
});

test("06 - Busy agent keeps own conversation", () => {
  assert.equal(
    decide({
      assignedAgentId: admin.id,
      agents: [{
        ...admin,
        accepting: false
      }]
    }).action,
    "HUMAN"
  );
});

test("07 - Agent disconnect triggers fallback", () => {
  assert.equal(
    decide({
      assignedAgentId: admin.id,
      agents: [cashier]
    }).reason,
    "agent_unavailable"
  );
});

test("08 - Stale heartbeat rejected", () => {
  assert.equal(
    decide({
      agents: [{
        ...admin,
        lastSeenAt: now - 90000
      }]
    }).action,
    "AI"
  );
});

test("09 - Expired session rejected", () => {
  assert.equal(
    decide({
      agents: [{
        ...admin,
        expiresAt: now
      }]
    }).action,
    "AI"
  );
});

test("10 - Busy agent excluded from new chat", () => {
  assert.equal(
    decide({
      agents: [{
        ...admin,
        accepting: false
      }]
    }).action,
    "AI"
  );
});

test("11 - Waiting deadline preserved", () => {
  assert.equal(
    decide({
      waitingSince: now - 30000
    }).deadline,
    now + 30000
  );
});

test("12 - 60-second fallback", () => {
  assert.equal(
    decide({
      waitingSince: now - 60000
    }).reason,
    "handover_timeout"
  );
});

test("13 - AI-only mode", () => {
  assert.equal(
    decide({
      mode: "ai_only"
    }).action,
    "AI"
  );
});

test("14 - Human-only offline queue", () => {
  assert.deepEqual(
    decide({
      mode: "human_only",
      agents: [],
      waitingSince: now - 120000
    }),
    {
      action: "WAIT_HUMAN",
      candidateIds: [],
      waitingSince: now - 120000,
      deadline: null
    }
  );
});

test("15 - Manual takeover mode", () => {
  assert.equal(
    decide({
      mode: "manual_takeover"
    }).action,
    "AI"
  );
});

test("16 - AI in-flight response deferred", () => {
  assert.equal(
    decide({
      aiInFlight: true
    }).action,
    "DEFER"
  );
});

test("17 - Valid takeover allowed", () => {
  assert.equal(
    canTakeOver(base, cashier.id),
    true
  );
});

test("18 - Assigned agent protected", () => {
  assert.equal(
    canTakeOver(
      {
        ...base,
        assignedAgentId: admin.id
      },
      cashier.id
    ),
    false
  );
});

test("19 - Takeover allowed before first AI answer", () => {
  assert.equal(
    canTakeOver(
      {
        ...base,
        firstAnswered: false
      },
      admin.id
    ),
    true
  );
});

test("20 - Takeover blocked during AI response", () => {
  assert.equal(
    canTakeOver(
      {
        ...base,
        aiInFlight: true
      },
      admin.id
    ),
    false
  );
});

test("21 - Late takeover rejected", () => {
  assert.equal(
    canTakeOver(
      {
        ...base,
        waitingSince: now - 60000
      },
      admin.id
    ),
    false
  );
});

test("22 - Unauthorized role rejected", () => {
  assert.equal(
    decide({
      agents: [
        agent("x", "customer")
      ]
    }).action,
    "AI"
  );
});

test("23 - Invalid mode rejected", () => {
  assert.throws(
    () => decide({
      mode: "invalid"
    }),
    TypeError
  );
});

test("24 - First inquiry uses AI when nobody is online", () => {
  assert.deepEqual(
    decide({
      firstAnswered: false,
      agents: []
    }),
    {
      action: "AI",
      reason: "no_available_agent"
    }
  );
});

test("25 - First inquiry uses AI when all staff are busy", () => {
  assert.equal(
    decide({
      firstAnswered: false,
      agents: [
        { ...admin, accepting: false },
        { ...cashier, accepting: false }
      ]
    }).action,
    "AI"
  );
});

test("26 - Explicitly busy or away staff are excluded", () => {
  assert.equal(
    decide({
      firstAnswered: false,
      agents: [
        { ...admin, availability: "busy" },
        { ...cashier, availability: "away" }
      ]
    }).action,
    "AI"
  );
});

test("27 - Available cashier handles first payment inquiry", () => {
  assert.deepEqual(
    decide({
      firstAnswered: false,
      category: "payment"
    }).candidateIds,
    [cashier.id, admin.id]
  );
});

test("28 - Existing human ownership remains protected", () => {
  assert.equal(
    decide({
      firstAnswered: false,
      assignedAgentId: admin.id
    }).action,
    "HUMAN"
  );
});

test("29 - Offline staff cannot take over", () => {
  assert.equal(
    canTakeOver(
      {
        ...base,
        firstAnswered: false,
        agents: []
      },
      admin.id
    ),
    false
  );
});