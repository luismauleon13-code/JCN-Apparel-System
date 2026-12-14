"use strict";

const {
  createSupportChatbotDispatch
} = require("./jcn-support-chatbot-provider");

const {
  createSupportWorker
} = require("./jcn-support-worker");

const {
  createSupportScheduler
} = require("./jcn-support-scheduler");


function createSmartSupportRuntime(options = {}) {

  const {

    supabase,

    handler,

    enabled = false,

    clock = Date.now,

    batchSize = 4,

    concurrency = 2,

    providerTimeoutMs = 15000,

    queryTimeoutMs = 5000

  } = options;

  if (typeof enabled !== "boolean") {
    throw new TypeError("Invalid runtime feature flag.");
  }

  // Disabled mode never initializes database
  // processing dependencies.

  if (!enabled) {

    return Object.freeze({

      enabled: false,

      async runOnce() {

        return {
          status: "DISABLED"
        };
      }
    });
  }

  if (
    !supabase ||
    typeof supabase.rpc !== "function" ||
    typeof supabase.from !== "function" ||
    typeof handler !== "function" ||
    typeof clock !== "function"
  ) {
    throw new TypeError(
      "Invalid Smart Support runtime dependencies."
    );
  }

  // Conservative runtime limits.
  // Retain time for database operations within
  // the scheduler's 180-second database lease.

  if (
    !Number.isInteger(batchSize) ||
    batchSize < 1 ||
    batchSize > 8 ||
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 2 ||
    concurrency > batchSize ||
    !Number.isInteger(providerTimeoutMs) ||
    providerTimeoutMs < 1 ||
    providerTimeoutMs > 20000 ||
    !Number.isInteger(queryTimeoutMs) ||
    queryTimeoutMs < 1 ||
    queryTimeoutMs > 5000
  ) {
    throw new TypeError(
      "Invalid Smart Support runtime limits."
    );
  }

  const dispatch = createSupportChatbotDispatch(

    supabase,

    handler,

    {
      clock,
      providerTimeoutMs
    }
  );

  const worker = createSupportWorker(

    supabase,

    dispatch,

    {
      enabled: true,
      batchSize,
      concurrency,
      queryTimeoutMs
    }
  );

  const scheduler = createSupportScheduler(

    supabase,

    worker,

    {

      enabled: true,

      clock,

      minimumLeaseMs: 120000
    }
  );

  // Do not expose the raw database client,
  // dispatch claims or scheduler lease tokens.
  //
  // No setInterval, automatic processing,
  // background execution or public HTTP route.

  return Object.freeze({

    enabled: true,

    async runOnce() {

      return scheduler.runOnce();
    }
  });
}


module.exports = {

  createSmartSupportRuntime
};