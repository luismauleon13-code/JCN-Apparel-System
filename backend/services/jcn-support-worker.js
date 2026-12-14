"use strict";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STATES = Object.freeze([
  "ai",
  "waiting",
  "human"
]);

const ACTIONS = new Set([
  "AI_REPLIED",
  "WAIT_HUMAN",
  "HUMAN_OWNED",
  "DEFER",
  "RECHECK",
  "IDLE",
  "CLOSED",
  "CONFLICT",
  "RETRY_LATER"
]);

class SupportWorkerError extends Error {

  constructor() {

    super(
      "Support worker is temporarily unavailable."
    );

    this.name = "SupportWorkerError";
    this.code = "SUPPORT_WORKER_UNAVAILABLE";
    this.statusCode = 503;
  }
}

function validUuid(value) {

  return typeof value === "string" &&
    UUID.test(value);
}

function normalizeVersion(value) {

  if (
    typeof value === "string" &&
    /^(0|[1-9][0-9]*)$/.test(value)
  ) {

    value = Number(value);
  }

  if (
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value >= Number.MAX_SAFE_INTEGER
  ) {

    throw new SupportWorkerError();
  }

  return value;
}

function createSupportWorker(
  supabase,
  dispatch,
  options = {}
) {

  const {

    enabled = false,

    batchSize = 8,

    concurrency = 2,

    queryTimeoutMs = 5000

  } = options;

  if (
    !supabase ||
    typeof supabase.from !== "function" ||
    !dispatch ||
    typeof dispatch.run !== "function" ||
    typeof enabled !== "boolean" ||
    !Number.isInteger(batchSize) ||
    batchSize < 1 ||
    batchSize > 25 ||
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 4 ||
    concurrency > batchSize ||
    !Number.isInteger(queryTimeoutMs) ||
    queryTimeoutMs < 100 ||
    queryTimeoutMs > 15000
  ) {

    throw new TypeError(
      "Invalid support worker configuration."
    );
  }

  // No automatic startup.
  // Scheduler integration is intentionally separate.

  let running = false;
  let cursor = null;

  async function read(query) {

    try {

      const result = await query.abortSignal(
        AbortSignal.timeout(queryTimeoutMs)
      );

      if (!result || result.error) {
        throw new SupportWorkerError();
      }

      return result.data;

    } catch {

      throw new SupportWorkerError();
    }
  }

  async function databaseEnabled() {

    const data = await read(

      supabase
        .from("jcn_support_settings")
        .select("enabled")
        .eq("id", 1)
        .maybeSingle()
    );

    if (
      !data ||
      typeof data.enabled !== "boolean"
    ) {

      throw new SupportWorkerError();
    }

    return data.enabled;
  }

  async function loadPage(afterId) {

    let query = supabase

      .from("jcn_support_conversations")

      .select("id,version,state")

      .in("state", [...STATES]);

    if (afterId !== null) {

      query = query.gt("id", afterId);
    }

    const data = await read(

      query
        .order("id", {
          ascending: true
        })
        .limit(batchSize)
    );

    if (
      !Array.isArray(data) ||
      data.length > batchSize
    ) {

      throw new SupportWorkerError();
    }

    let previous = afterId;

    return data.map(row => {

      if (
        !row ||
        !validUuid(row.id) ||
        !STATES.includes(row.state)
      ) {

        throw new SupportWorkerError();
      }

      const id = row.id.toLowerCase();

      // Require stable keyset ordering.
      // Reject duplicate or backwards rows.

      if (
        previous !== null &&
        id <= previous
      ) {

        throw new SupportWorkerError();
      }

      previous = id;

      return {

        id,

        version:
          normalizeVersion(row.version)
      };
    });
  }

  async function runOnce(
    { afterId = cursor } = {}
  ) {

    if (!enabled) {

      return {
        status: "DISABLED",
        processed: 0
      };
    }

    if (running) {

      return {
        status: "ALREADY_RUNNING",
        processed: 0
      };
    }

    if (
      afterId !== null &&
      !validUuid(afterId)
    ) {

      throw new TypeError(
        "Invalid support worker cursor."
      );
    }

    if (afterId !== null) {
      afterId = afterId.toLowerCase();
    }

    running = true;

    try {

      // Runtime flag and database setting
      // must both permit processing.

      if (!(await databaseEnabled())) {

        return {
          status: "DISABLED",
          processed: 0
        };
      }

      const rows = await loadPage(afterId);

      const summary = {

        status: "COMPLETE",

        scanned: rows.length,

        processed: 0,

        failed: 0,

        counts: {},

        nextCursor: null,

        sweepComplete: false
      };

      let index = 0;

      async function consume() {

        while (index < rows.length) {

          const row = rows[index++];

          try {

            // Every mutation still uses the
            // atomic database version guard.

            const result = await dispatch.run(
              row.id,
              row.version
            );

            if (
              !result ||
              !ACTIONS.has(result.action) ||
              result.conversationId !== row.id
            ) {

              throw new SupportWorkerError();
            }

            summary.processed++;

            summary.counts[result.action] =

              (summary.counts[result.action] || 0) + 1;

          } catch {

            // Do not expose internal errors,
            // AI prompts or claim credentials.
            //
            // Other conversations can proceed.

            summary.failed++;
          }
        }
      }

      await Promise.all(

        Array.from(

          {
            length: Math.min(
              concurrency,
              rows.length
            )
          },

          () => consume()
        )
      );

      // Move forward only after the page
      // has been completely processed.
      //
      // Failed conversations can be revisited
      // on the next complete sweep.

      cursor = rows.length === batchSize

        ? rows.at(-1).id

        : null;

      summary.nextCursor = cursor;

      summary.sweepComplete =
        cursor === null;

      return summary;

    } finally {

      running = false;
    }
  }

  return Object.freeze({

    runOnce
  });
}

module.exports = {

  createSupportWorker,

  SupportWorkerError
};