"use strict";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

class SupportSchedulerError extends Error {

  constructor() {

    super(
      "Support scheduler is temporarily unavailable."
    );

    this.name = "SupportSchedulerError";
    this.code = "SUPPORT_SCHEDULER_UNAVAILABLE";
    this.statusCode = 503;
  }
}

function unavailable() {
  return new SupportSchedulerError();
}

function validUuid(value) {

  return typeof value === "string" &&
    UUID.test(value);
}

function nullableUuid(value) {

  if (value === null) return null;

  if (!validUuid(value)) {
    throw unavailable();
  }

  return value.toLowerCase();
}

function timestamp(value) {

  if (
    typeof value !== "string" ||
    !Number.isFinite(Date.parse(value))
  ) {
    throw unavailable();
  }

  return value;
}

function failureCount(value) {

  if (
    !Number.isInteger(value) ||
    value < 0 ||
    value > 6
  ) {
    throw unavailable();
  }

  return value;
}

function normalizeLease(data) {

  if (
    !data ||
    typeof data !== "object" ||
    !validUuid(data.lease_token)
  ) {
    throw unavailable();
  }

  return {

    token: data.lease_token.toLowerCase(),

    expiresAt:
      timestamp(data.expires_at),

    cursor:
      nullableUuid(data.scan_cursor),

    failures:
      failureCount(data.consecutive_failures)
  };
}

function normalizeSummary(data, previousCursor) {

  if (
    !data ||
    data.status !== "COMPLETE"
  ) {
    throw unavailable();
  }

  for (const key of [
    "scanned",
    "processed",
    "failed"
  ]) {

    if (
      !Number.isInteger(data[key]) ||
      data[key] < 0 ||
      data[key] > 25
    ) {
      throw unavailable();
    }
  }

  if (
    data.processed + data.failed !== data.scanned ||
    typeof data.sweepComplete !== "boolean" ||
    !data.counts ||
    typeof data.counts !== "object" ||
    Array.isArray(data.counts)
  ) {
    throw unavailable();
  }

  const nextCursor =
    nullableUuid(data.nextCursor);

  if (
    data.sweepComplete !== (nextCursor === null)
  ) {
    throw unavailable();
  }

  if (
    nextCursor !== null &&
    (
      data.scanned === 0 ||
      (
        previousCursor !== null &&
        nextCursor <= previousCursor
      )
    )
  ) {
    throw unavailable();
  }

  const counts = {};
  let total = 0;

  for (
    const [action, count]
    of Object.entries(data.counts)
  ) {

    if (
      !ACTIONS.has(action) ||
      !Number.isInteger(count) ||
      count < 1 ||
      count > 25
    ) {
      throw unavailable();
    }

    counts[action] = count;
    total += count;
  }

  if (total !== data.processed) {
    throw unavailable();
  }

  // Return only expected worker summary fields.

  return {

    scanned: data.scanned,
    processed: data.processed,
    failed: data.failed,
    counts,
    nextCursor,
    sweepComplete: data.sweepComplete
  };
}

function createSupportScheduler(
  supabase,
  worker,
  options = {}
) {

  const {

    enabled = false,

    clock = Date.now,

    minimumLeaseMs = 120000

  } = options;

  if (
    !supabase ||
    typeof supabase.rpc !== "function" ||
    !worker ||
    typeof worker.runOnce !== "function" ||
    typeof enabled !== "boolean" ||
    typeof clock !== "function" ||
    !Number.isInteger(minimumLeaseMs) ||
    minimumLeaseMs < 1000 ||
    minimumLeaseMs > 170000
  ) {

    throw new TypeError(
      "Invalid support scheduler configuration."
    );
  }

  let running = false;

  function now() {

    const value = clock();

    if (!Number.isFinite(value)) {
      throw unavailable();
    }

    return value;
  }

  async function rpc(name, args = {}) {

    try {

      const result = await supabase.rpc(
        name,
        args
      );

      if (
        !result ||
        result.error ||
        !Object.hasOwn(result, "data")
      ) {
        throw unavailable();
      }

      return result.data;

    } catch {

      // Never return raw SQL errors or
      // server-side database credentials.

      throw unavailable();
    }
  }

  async function finish(
    lease,
    success,
    nextCursor
  ) {

    if (
      Date.parse(lease.expiresAt) <= now()
    ) {
      return null;
    }

    const data = await rpc(

      "jcn_support_worker_finish_v1",

      {

        p_lease_token: lease.token,

        p_success: success,

        p_next_cursor:
          success ? nextCursor : null
      }
    );

    if (data === null) {

      // Database rejected an expired
      // or replaced scheduler lease.

      return null;
    }

    const expectedCursor = success
      ? nextCursor
      : lease.cursor;

    const cursor =
      nullableUuid(data.scan_cursor);

    const failures =
      failureCount(data.consecutive_failures);

    const expectedFailures = success

      ? 0

      : Math.min(
          lease.failures + 1,
          6
        );

    if (
      data.outcome !== (
        success ? "success" : "failure"
      ) ||
      cursor !== expectedCursor ||
      failures !== expectedFailures
    ) {
      throw unavailable();
    }

    return {

      scanCursor: cursor,

      nextRunAt:
        timestamp(data.next_run_at),

      consecutiveFailures: failures
    };
  }

  async function runOnce() {

    if (!enabled) {

      return {
        status: "DISABLED"
      };
    }

    if (running) {

      return {
        status: "ALREADY_RUNNING"
      };
    }

    running = true;

    try {

      const acquired = await rpc(
        "jcn_support_worker_acquire_v1"
      );

      if (acquired === null) {

        // Disabled feature, backoff or
        // another scheduler owns the lease.

        return {
          status: "SKIPPED"
        };
      }

      const lease =
        normalizeLease(acquired);

      let summary;
      let failureReason = null;

      if (
        Date.parse(lease.expiresAt) -
          now() < minimumLeaseMs
      ) {

        failureReason =
          "insufficient_lease_time";

      } else {

        try {

          // Always use the persisted cursor.
          // Ignore the worker's memory cursor.

          const result = await worker.runOnce({

            afterId: lease.cursor
          });

          if (
            result?.status === "DISABLED" ||
            result?.status === "ALREADY_RUNNING"
          ) {

            failureReason =
              "worker_unavailable";

          } else {

            summary = normalizeSummary(
              result,
              lease.cursor
            );
          }

        } catch {

          failureReason =
            "worker_batch_failed";
        }
      }

      // Treat an entirely failed nonempty page
      // as a batch failure.
      //
      // Partial completion advances the cursor
      // so individual failures cannot block all
      // subsequent conversations.

      if (
        !failureReason &&
        summary.scanned > 0 &&
        summary.processed === 0 &&
        summary.failed > 0
      ) {

        failureReason =
          "all_conversations_failed";
      }

      if (failureReason) {

        const checkpoint = await finish(
          lease,
          false,
          null
        );

        if (!checkpoint) {

          return {
            status: "LEASE_LOST"
          };
        }

        return {

          status: "FAILED",

          reason: failureReason,

          ...checkpoint
        };
      }

      const checkpoint = await finish(

        lease,

        true,

        summary.nextCursor
      );

      if (!checkpoint) {

        return {

          status: "LEASE_LOST",

          processed: summary.processed,

          failed: summary.failed
        };
      }

      return {

        status:

          summary.failed > 0
            ? "PARTIAL"
            : "COMPLETE",

        scanned: summary.scanned,

        processed: summary.processed,

        failed: summary.failed,

        counts: summary.counts,

        sweepComplete:
          summary.sweepComplete,

        ...checkpoint
      };

    } finally {

      // Never blindly retry an ambiguous
      // checkpoint mutation.
      //
      // Database lease expiration provides
      // recovery after an interrupted run.

      running = false;
    }
  }

  return Object.freeze({
    runOnce
  });
}

module.exports = {
  createSupportScheduler,
  SupportSchedulerError
};