"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildAgents,
  summarizeAvailability
} = require("../backend/services/jcn-support-presence");

const {
  route
} = require("../backend/services/jcn-support-router");

const now = 1700000000000;

const accounts = [
  {
    id: "admin-1",
    role: "admin",
    status: "active"
  },
  {
    id: "cashier-1",
    role: "cashier",
    status: "active"
  }
];

function session(id, overrides = {}) {
  return {
    id: "session-" + id,
    accountId: id,
    endedAt: null,
    lastSeenAt: now - 1000,
    expiresAt: now + 300000,
    ...overrides
  };
}

function preference(id, overrides = {}) {
  return {
    agentId: id,
    accepting: true,
    availability: "available",
    ...overrides
  };
}

const base = {
  now,
  accounts,

  sessions: [
    session("admin-1"),
    session("cashier-1")
  ],

  preferences: [
    preference("admin-1"),
    preference("cashier-1")
  ]
};

function build(overrides = {}) {
  return buildAgents({
    ...base,
    ...overrides
  });
}

test("01 - Active staff detected", () => {
  assert.equal(build().length, 2);
});

test("02 - Available staff can accept", () => {
  assert.ok(
    build().every(a => a.accepting)
  );
});

test("03 - No sessions means offline", () => {
  assert.deepEqual(
    build({ sessions: [] }),
    []
  );
});

test("04 - Expired session excluded", () => {
  assert.deepEqual(
    build({
      sessions: [
        session("admin-1", {
          expiresAt: now
        })
      ]
    }),
    []
  );
});

test("05 - Stale heartbeat excluded", () => {
  assert.deepEqual(
    build({
      sessions: [
        session("admin-1", {
          lastSeenAt: now - 90000
        })
      ]
    }),
    []
  );
});

test("06 - Logged-out session excluded", () => {
  assert.deepEqual(
    build({
      sessions: [
        session("admin-1", {
          endedAt: now - 500
        })
      ]
    }),
    []
  );
});

test("07 - Restricted account excluded", () => {
  assert.deepEqual(
    build({
      accounts: [{
        id: "admin-1",
        role: "admin",
        status: "restricted"
      }]
    }),
    []
  );
});

test("08 - Busy and away cannot accept", () => {
  const result = build({
    preferences: [
      preference("admin-1", {
        availability: "busy"
      }),
      preference("cashier-1", {
        availability: "away"
      })
    ]
  });

  assert.equal(result.length, 2);

  assert.ok(
    result.every(a => !a.accepting)
  );
});

test("09 - Missing preference is safe", () => {
  assert.ok(
    build({
      preferences: []
    }).every(a => !a.accepting)
  );
});

test("10 - Duplicate sessions are merged", () => {
  const result = build({
    sessions: [
      session("admin-1", {
        lastSeenAt: now - 5000
      }),
      session("admin-1", {
        id: "new-session",
        lastSeenAt: now - 100
      })
    ]
  });

  assert.equal(result.length, 1);

  assert.equal(
    result[0].lastSeenAt,
    now - 100
  );
});

test("11 - Unauthorized account role rejected", () => {
  assert.deepEqual(
    build({
      accounts: [{
        id: "admin-1",
        role: "customer",
        status: "active"
      }]
    }),
    []
  );
});

test("12 - Invalid and future timestamps rejected", () => {
  assert.deepEqual(
    build({
      sessions: [
        session("admin-1", {
          lastSeenAt: "invalid"
        }),
        session("cashier-1", {
          lastSeenAt: now + 1000
        })
      ]
    }),
    []
  );
});

test("13 - ISO database timestamps supported", () => {
  const result = build({
    sessions: [
      session("admin-1", {
        lastSeenAt:
          new Date(now - 500).toISOString(),

        expiresAt:
          new Date(now + 300000).toISOString()
      })
    ]
  });

  assert.equal(result.length, 1);
  assert.equal(result[0].lastSeenAt, now - 500);
});

test("14 - Missing session termination field rejected", () => {
  const invalid = session("admin-1");

  delete invalid.endedAt;

  assert.deepEqual(
    build({ sessions: [invalid] }),
    []
  );
});

test("15 - Availability summary", () => {
  assert.deepEqual(
    summarizeAvailability(build()),
    {
      onlineCount: 2,
      availableCount: 2,
      humanAvailable: true,
      aiFallbackAvailable: false
    }
  );
});

test("16 - Hybrid first question queues available staff and falls back to AI when offline", () => {
  const first = {now, firstAnswered: false};
  assert.deepEqual(route({...first, agents: build()}), {
    action: "WAIT_HUMAN",
    candidateIds: ["admin-1", "cashier-1"],
    waitingSince: now,
    deadline: now + 60000
  });
  assert.deepEqual(route({...first, agents: build({sessions: []})}), {
    action: "AI", reason: "no_available_agent"
  });
  assert.deepEqual(route({...first, agents: build(), mode: "ai_only"}), {
    action: "AI", reason: "ai_only"
  });
});

test("17 - Online follow-up goes to human queue", () => {
  assert.equal(
    route({
      now,
      agents: build(),
      firstAnswered: true
    }).action,
    "WAIT_HUMAN"
  );
});

test("18 - Offline follow-up goes to AI", () => {
  assert.equal(
    route({
      now,
      agents: build({ sessions: [] }),
      firstAnswered: true
    }).action,
    "AI"
  );
});

test("19 - Payment routes to available cashier first", () => {
  assert.deepEqual(
    route({
      now,
      agents: build(),
      firstAnswered: true,
      category: "payment"
    }).candidateIds,
    ["cashier-1", "admin-1"]
  );
});

test("20 - Busy assigned agent retains conversation", () => {
  const agents = build({
    preferences: [
      preference("admin-1", {
        availability: "busy"
      })
    ]
  });

  assert.deepEqual(
    route({
      now,
      agents,
      firstAnswered: true,
      assignedAgentId: "admin-1"
    }),
    {
      action: "HUMAN",
      agentId: "admin-1"
    }
  );
});

test("21 - Disconnected assigned agent triggers AI fallback", () => {
  assert.equal(
    route({
      now,
      agents: build({
        sessions: []
      }),
      firstAnswered: true,
      assignedAgentId: "admin-1"
    }).reason,
    "agent_unavailable"
  );
});

test("22 - Invalid configuration rejected", () => {
  assert.throws(
    () => build({
      ttlMs: 0
    }),
    TypeError
  );
});