"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  decide
} = require(
  "../backend/services/jcn-support-orchestrator"
);

const now = 1700000000000;

const chatId =
  "10000000-0000-4000-8000-000000000001";

const messageId =
  "20000000-0000-4000-8000-000000000001";

const leaseId =
  "30000000-0000-4000-8000-000000000001";

function agent(id, role, overrides = {}) {

  return {

    id,
    role,

    active: true,
    accepting: true,

    lastSeenAt: now - 1000,
    expiresAt: now + 300000,

    ...overrides
  };
}

function context(options = {}) {

  return {

    now,

    pendingMessageId:
      messageId,

    agents: [
      agent("admin-1", "admin"),
      agent("cashier-1", "cashier")
    ],

    ...options,

    settings: {

      enabled: true,
      mode: "hybrid",
      handoverTimeoutSeconds: 60,
      heartbeatTimeoutSeconds: 90,

      ...options.settings
    },

    conversation: {

      id: chatId,
      version: 4,

      state: "ai",
      category: "general",
      firstAnswered: true,

      assignedAgentId: null,
      waitingSince: null,

      aiClaimToken: null,
      aiClaimExpiresAt: null,
      aiReplyTo: null,

      ...options.conversation
    }
  };
}

const cases = [

  {
    name: "01 - Disabled feature performs no action",
    input: {
      settings: {
        enabled: false
      }
    },
    expected: "DISABLED"
  },

  {
    name: "02 - Resolved conversation stays closed",
    input: {
      conversation: {
        state: "resolved"
      }
    },
    expected: "CLOSED"
  },

  {
    name: "03 - First question prioritizes human support",
    input: {
      conversation: {
        firstAnswered: false
      }
    },
    expected: "QUEUE_HUMAN",
    check(result) {
      assert.deepEqual(
        result.candidateIds,
        ["admin-1", "cashier-1"]
      );
    }
  },

  {
    name: "04 - Online follow-up enters human queue",
    input: {},
    expected: "QUEUE_HUMAN"
  },

  {
    name: "05 - Payment prioritizes cashier",
    input: {
      conversation: {
        category: "payment"
      }
    },
    expected: "QUEUE_HUMAN",
    check(result) {

      assert.deepEqual(
        result.candidateIds,
        ["cashier-1", "admin-1"]
      );
    }
  },

  {
    name: "06 - All staff offline triggers AI",
    input: {
      agents: []
    },
    expected: "CLAIM_AI"
  },

  {
    name: "07 - Busy staff excluded from new queue",
    input: {
      agents: [
        agent("admin-1", "admin", {
          accepting: false
        })
      ]
    },
    expected: "CLAIM_AI"
  },

  {
    name: "08 - Waiting deadline preserved",
    input: {
      conversation: {
        state: "waiting",
        waitingSince: now - 20000
      }
    },
    expected: "WAIT_HUMAN",
    check(result) {

      assert.equal(
        result.deadline,
        now + 40000
      );

      assert.equal(
        result.waitingSince,
        now - 20000
      );
    }
  },

  {
    name: "09 - Sixty-second timeout triggers AI",
    input: {
      conversation: {
        state: "waiting",
        waitingSince: now - 60000
      }
    },
    expected: "CLAIM_AI",
    check(result) {

      assert.equal(
        result.reason,
        "handover_timeout"
      );
    }
  },

  {
    name: "10 - Custom handover timeout respected",
    input: {
      settings: {
        handoverTimeoutSeconds: 120
      },
      conversation: {
        state: "waiting",
        waitingSince: now - 60000
      }
    },
    expected: "WAIT_HUMAN",
    check(result) {

      assert.equal(
        result.deadline,
        now + 60000
      );
    }
  },

  {
    name: "11 - Assigned human keeps conversation",
    input: {
      conversation: {
        state: "human",
        assignedAgentId: "admin-1"
      }
    },
    expected: "HUMAN_OWNED",
    check(result) {

      assert.equal(
        result.agentId,
        "admin-1"
      );
    }
  },

  {
    name: "12 - Busy assigned agent retains ownership",
    input: {
      agents: [
        agent("admin-1", "admin", {
          accepting: false
        })
      ],
      conversation: {
        state: "human",
        assignedAgentId: "admin-1"
      }
    },
    expected: "HUMAN_OWNED"
  },

  {
    name: "13 - Offline owner must be released first",
    input: {
      agents: [],
      conversation: {
        state: "human",
        assignedAgentId: "admin-1"
      }
    },
    expected: "RECOVER_OFFLINE"
  },

  {
    name: "14 - Human-only offline recovery is supported",
    input: {
      settings: {
        mode: "human_only"
      },
      agents: [],
      conversation: {
        state: "human",
        assignedAgentId: "admin-1"
      }
    },
    expected: "RECOVER_OFFLINE"
  },

  {
    name: "15 - Human-only mode queues first question",
    input: {
      settings: {
        mode: "human_only"
      },
      agents: [],
      conversation: {
        firstAnswered: false
      }
    },
    expected: "QUEUE_HUMAN"
  },

  {
    name: "16 - Human-only mode has no AI timeout",
    input: {
      settings: {
        mode: "human_only"
      },
      agents: [],
      conversation: {
        state: "waiting",
        waitingSince: now - 600000
      }
    },
    expected: "WAIT_HUMAN",
    check(result) {

      assert.equal(
        result.deadline,
        null
      );
    }
  },

  {
    name: "17 - AI-only bypasses human queue",
    input: {
      settings: {
        mode: "ai_only"
      }
    },
    expected: "CLAIM_AI"
  },

  {
    name: "18 - AI-only mode reconciles existing owner",
    input: {
      settings: {
        mode: "ai_only"
      },
      conversation: {
        state: "human",
        assignedAgentId: "admin-1"
      }
    },
    expected: "RECONCILE_MODE"
  },

  {
    name: "19 - Manual takeover mode defaults to AI",
    input: {
      settings: {
        mode: "manual_takeover"
      }
    },
    expected: "CLAIM_AI"
  },

  {
    name: "20 - Active AI lease blocks overlapping work",
    input: {
      conversation: {
        aiClaimToken: leaseId,
        aiClaimExpiresAt: now + 45000,
        aiReplyTo: messageId
      }
    },
    expected: "DEFER",
    check(result) {

      assert.equal(
        result.retryAfter,
        now + 45000
      );
    }
  },

  {
    name: "21 - Expired AI lease permits new decision",
    input: {
      agents: [],
      conversation: {
        aiClaimToken: leaseId,
        aiClaimExpiresAt: now - 1,
        aiReplyTo: messageId
      }
    },
    expected: "CLAIM_AI"
  },

  {
    name: "22 - No pending message means idle",
    input: {
      pendingMessageId: null
    },
    expected: "IDLE"
  },

  {
    name: "23 - Stale heartbeat triggers AI fallback",
    input: {
      agents: [
        agent("admin-1", "admin", {
          lastSeenAt: now - 90000
        })
      ]
    },
    expected: "CLAIM_AI"
  },

  {
    name: "24 - Waiting queue with all agents offline",
    input: {
      agents: [],
      conversation: {
        state: "waiting",
        waitingSince: now - 1000
      }
    },
    expected: "CLAIM_AI"
  }

];

for (const item of cases) {

  test(item.name, () => {

    const result = decide(
      context(item.input)
    );

    assert.equal(
      result.action,
      item.expected
    );

    assert.equal(
      result.conversationId,
      chatId
    );

    assert.equal(
      result.expectedVersion,
      4
    );

    if (item.check) {
      item.check(result);
    }
  });
}

test("25 - Invalid ownership state rejected", () => {

  assert.throws(

    () => decide(context({

      conversation: {
        state: "human",
        assignedAgentId: null
      }

    })),

    TypeError
  );
});

test("26 - Invalid waiting timestamp rejected", () => {

  assert.throws(

    () => decide(context({

      conversation: {
        state: "waiting",
        waitingSince: now + 1000
      }

    })),

    TypeError
  );
});

test("27 - Incomplete AI lease rejected", () => {

  assert.throws(

    () => decide(context({

      conversation: {
        aiClaimToken: leaseId,
        aiClaimExpiresAt: null
      }

    })),

    TypeError
  );
});

test("28 - Invalid timing configuration rejected", () => {

  for (const timeout of [0, 301, null]) {

    assert.throws(

      () => decide(context({

        settings: {
          handoverTimeoutSeconds: timeout
        }

      })),

      TypeError
    );
  }
});

test("29 - Invalid pending message ID rejected", () => {

  assert.throws(

    () => decide(context({

      pendingMessageId: "invalid"

    })),

    TypeError
  );
});

test("30 - Planning does not mutate database snapshot", () => {

  const input = context();

  const before = JSON.stringify(input);

  decide(input);

  assert.equal(

    JSON.stringify(input),

    before
  );
});

test("First inquiry with no available agents claims AI", () => {
  const result = decide(
    context({
      agents: [],
      conversation: {
        firstAnswered: false
      }
    })
  );

  assert.equal(result.action, "CLAIM_AI");
  assert.equal(result.reason, "no_available_agent");
});