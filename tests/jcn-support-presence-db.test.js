"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createPresenceAdapter,
  PresenceDataError
} = require("../backend/services/jcn-support-presence-db");

const {
  route
} = require("../backend/services/jcn-support-router");

const now = 1700000000000;

function fixtures() {
  return {
    admin_users: [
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
    ],

    staff_presence_sessions: [
      {
        id: "session-a",
        staff_id: "admin-1",
        last_seen_at:
          new Date(now - 1000).toISOString(),
        expires_at:
          new Date(now + 300000).toISOString(),
        logout_at: null
      },
      {
        id: "session-b",
        staff_id: "cashier-1",
        last_seen_at:
          new Date(now - 1000).toISOString(),
        expires_at:
          new Date(now + 300000).toISOString(),
        logout_at: null
      }
    ],

    jcn_support_agents: [
      {
        agent_id: "admin-1",
        role: "admin",
        accepting: true,
        availability: "available"
      },
      {
        agent_id: "cashier-1",
        role: "cashier",
        accepting: true,
        availability: "available"
      }
    ]
  };
}

function mockClient(
  data,
  options = {}
) {
  const calls = [];

  const client = {
    from(table) {
      const filters = [];
      let orderColumn;

      const query = {
        select(columns) {
          calls.push({
            table,
            action: "select",
            columns
          });

          return query;
        },

        is(column, value) {
          filters.push(
            row => row[column] === value
          );

          return query;
        },

        gt(column, value) {
          filters.push(
            row => row[column] > value
          );

          return query;
        },

        order(column) {
          orderColumn = column;
          return query;
        },

        async range(start, end) {
          calls.push({
            table,
            action: "range",
            start,
            end
          });

          if (options.throwTable === table) {
            throw new Error(
              "Sensitive database connection error"
            );
          }

          if (options.errorTable === table) {
            return {
              data: null,
              error: {
                message: "Database unavailable"
              }
            };
          }

          let rows = [...data[table]];

          for (const filter of filters) {
            rows = rows.filter(filter);
          }

          rows.sort((a, b) =>
            String(a[orderColumn])
              .localeCompare(
                String(b[orderColumn])
              )
          );

          return {
            data: rows.slice(start, end + 1),
            error: null
          };
        }
      };

      return query;
    }
  };

  return {
    client,
    calls
  };
}

async function load(data, options = {}) {
  const {
    client
  } = mockClient(data, options);

  return createPresenceAdapter(client, {
    clock: () => now,
    ...options
  }).load();
}

test("01 - Actual JCN column names mapped", async () => {
  const result = await load(fixtures());

  assert.equal(result.onlineCount, 2);
  assert.equal(result.availableCount, 2);
  assert.equal(result.agents[0].id, "admin-1");
});

test("02 - Logged-out sessions excluded", async () => {
  const data = fixtures();

  data.staff_presence_sessions[0].logout_at =
    new Date(now).toISOString();

  const result = await load(data);

  assert.equal(result.onlineCount, 1);
});

test("03 - Expired session excluded", async () => {
  const data = fixtures();

  data.staff_presence_sessions[0].expires_at =
    new Date(now).toISOString();

  assert.equal(
    (await load(data)).onlineCount,
    1
  );
});

test("04 - Stale heartbeat excluded", async () => {
  const data = fixtures();

  data.staff_presence_sessions[0].last_seen_at =
    new Date(now - 90000).toISOString();

  assert.equal(
    (await load(data)).onlineCount,
    1
  );
});

test("05 - Restricted account excluded", async () => {
  const data = fixtures();

  data.admin_users[0].status = "restricted";

  assert.equal(
    (await load(data)).onlineCount,
    1
  );
});

test("06 - Busy agent remains online", async () => {
  const data = fixtures();

  data.jcn_support_agents[0].availability =
    "busy";

  const result = await load(data);

  assert.equal(result.onlineCount, 2);
  assert.equal(result.availableCount, 1);
});

test("07 - Missing preference is not accepting", async () => {
  const data = fixtures();

  data.jcn_support_agents = [];

  const result = await load(data);

  assert.equal(result.onlineCount, 2);
  assert.equal(result.availableCount, 0);
});

test("08 - Stale role preference rejected", async () => {
  const data = fixtures();

  data.jcn_support_agents[0].role = "cashier";

  const result = await load(data);

  assert.equal(result.availableCount, 1);

  assert.equal(
    result.agents.find(
      a => a.id === "admin-1"
    ).accepting,
    false
  );
});

test("09 - Pagination retains all agents", async () => {
  const result = await load(fixtures(), {
    pageSize: 1
  });

  assert.equal(result.onlineCount, 2);
  assert.equal(result.availableCount, 2);
});

test("10 - Database errors fail closed", async () => {
  await assert.rejects(
    () => load(fixtures(), {
      errorTable: "staff_presence_sessions"
    }),
    PresenceDataError
  );
});

test("11 - Database exception sanitized", async () => {
  await assert.rejects(
    () => load(fixtures(), {
      throwTable: "admin_users"
    }),
    error =>
      error instanceof PresenceDataError &&
      !error.message.includes("Sensitive")
  );
});

test("12 - Row limit never silently truncates", async () => {
  await assert.rejects(
    () => load(fixtures(), {
      pageSize: 1,
      maxRows: 1
    }),
    PresenceDataError
  );
});

test("13 - Available staff receives follow-up", async () => {
  const result = await load(fixtures());

  assert.equal(
    route({
      now,
      firstAnswered: true,
      agents: result.agents
    }).action,
    "WAIT_HUMAN"
  );
});

test("14 - All offline triggers AI", async () => {
  const data = fixtures();

  data.staff_presence_sessions = [];

  const result = await load(data);

  assert.equal(
    route({
      now,
      firstAnswered: true,
      agents: result.agents
    }).action,
    "AI"
  );
});

test("15 - Admin without session not falsely online", async () => {
  const data = fixtures();

  data.staff_presence_sessions =
    data.staff_presence_sessions.filter(
      s => s.staff_id !== "admin-1"
    );

  const result = await load(data);

  assert.deepEqual(
    result.agents.map(a => a.id),
    ["cashier-1"]
  );
});

test("16 - Adapter selects no private credentials", async () => {
  const {
    client,
    calls
  } = mockClient(fixtures());

  await createPresenceAdapter(client, {
    clock: () => now
  }).load();

  const selections = calls.filter(
    call => call.action === "select"
  );

  assert.ok(selections.length > 0);

  assert.ok(
    selections.every(call =>
      !/password|email|token|\*/i.test(
        call.columns
      )
    )
  );
});