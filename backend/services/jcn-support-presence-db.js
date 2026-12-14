"use strict";

const {
  buildAgents,
  summarizeAvailability
} = require("./jcn-support-presence");

class PresenceDataError extends Error {
  constructor(source) {
    super("Support presence unavailable: " + source);
    this.name = "PresenceDataError";
    this.statusCode = 503;
  }
}

function createPresenceAdapter(
  supabase,
  options = {}
) {
  const {
    pageSize = 100,
    maxRows = 10000,
    clock = Date.now
  } = options;

  if (
    !supabase ||
    typeof supabase.from !== "function" ||
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 500 ||
    !Number.isInteger(maxRows) ||
    maxRows < pageSize ||
    typeof clock !== "function"
  ) {
    throw new TypeError(
      "Invalid presence database configuration"
    );
  }

  // Server-side only.
  // Never expose the database client to customers.

  async function readRows(
    table,
    columns,
    orderColumn,
    applyFilters
  ) {
    const rows = [];
    const seen = new Set();
    let offset = 0;

    try {
      while (true) {
        let query = supabase
          .from(table)
          .select(columns);

        if (applyFilters) {
          query = applyFilters(query);
        }

        const result = await query
          .order(orderColumn, {
            ascending: true
          })
          .range(
            offset,
            offset + pageSize - 1
          );

        if (
          !result ||
          result.error ||
          !Array.isArray(result.data)
        ) {
          throw new PresenceDataError(table);
        }

        const page = result.data;

        if (!page.length) {
          break;
        }

        for (const row of page) {
          const key = row?.[orderColumn];

          if (
            key === null ||
            key === undefined ||
            seen.has(String(key))
          ) {
            throw new PresenceDataError(table);
          }

          seen.add(String(key));
          rows.push(row);
        }

        if (rows.length > maxRows) {
          throw new PresenceDataError(table);
        }

        offset += page.length;
      }

      return rows;

    } catch (error) {
      if (error instanceof PresenceDataError) {
        throw error;
      }

      // Avoid exposing raw database errors
      // or connection details to callers.

      throw new PresenceDataError(table);
    }
  }

  async function load({
    ttlMs = 90000
  } = {}) {

    const now = clock();

    if (
      !Number.isFinite(now) ||
      !Number.isFinite(ttlMs) ||
      ttlMs <= 0
    ) {
      throw new TypeError(
        "Invalid presence timing"
      );
    }

    const cutoff = new Date(
      now - ttlMs
    ).toISOString();

    const currentTime = new Date(
      now
    ).toISOString();

    const [
      accounts,
      sessionRows,
      preferenceRows
    ] = await Promise.all([

      readRows(
        "admin_users",
        "id,role,status",
        "id"
      ),

      readRows(
        "staff_presence_sessions",
        "id,staff_id,last_seen_at,expires_at,logout_at",
        "id",
        query => query
          .is("logout_at", null)
          .gt("last_seen_at", cutoff)
          .gt("expires_at", currentTime)
      ),

      readRows(
        "jcn_support_agents",
        "agent_id,role,accepting,availability",
        "agent_id"
      )

    ]);

    const accountRoles = new Map(
      accounts.map(account => [
        String(account.id),
        String(account.role || "")
          .trim()
          .toLowerCase()
      ])
    );

    const sessions = sessionRows.map(
      row => ({
        id: row.id,
        accountId: row.staff_id,
        lastSeenAt: row.last_seen_at,
        expiresAt: row.expires_at,
        endedAt: row.logout_at
      })
    );

    const preferences = preferenceRows
      .filter(row =>
        accountRoles.get(
          String(row.agent_id)
        ) === row.role
      )
      .map(row => ({
        agentId: row.agent_id,
        accepting: row.accepting,
        availability: row.availability
      }));

    // Recheck time after database reads.

    const evaluatedAt = clock();

    const agents = buildAgents({
      accounts,
      sessions,
      preferences,
      now: evaluatedAt,
      ttlMs
    });

    return {
      agents,
      evaluatedAt,
      ...summarizeAvailability(agents)
    };
  }

  return {
    load
  };
}

module.exports = {
  createPresenceAdapter,
  PresenceDataError
};