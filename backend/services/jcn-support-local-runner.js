"use strict";

// JCN Smart Support local scheduler execution controller.
//
// This module does not connect to a database, start a timer
// automatically, create an AI provider or expose an endpoint.
//
// The injected runOnce callback must use the existing
// persistent scheduler and its database lease protections.

const FLAG = "JCN_SMART_SUPPORT_LOCAL_SCHEDULER_ENABLED";

const LOOPBACK = new Set([
  "127.0.0.1",
  "::1"
]);

function localSchedulerAllowed(env = {}, host = null) {

  return Boolean(

    env.NODE_ENV === "development" &&

    env.JCN_SMART_SUPPORT_API_ENABLED === "true" &&

    env[FLAG] === "true" &&

    LOOPBACK.has(host) &&

    !env.VERCEL &&

    !env.VERCEL_ENV &&

    !env.VERCEL_URL &&

    !env.AWS_LAMBDA_FUNCTION_NAME
  );
}

function createLocalSupportRunner(options = {}) {

  const {

    env = process.env,

    host = null,

    runOnce,

    intervalMs = 5000,

    maxRetryMs = 60000,

    setTimer = setTimeout,

    clearTimer = clearTimeout,

    onEvent = () => {}

  } = options;

  if (
    typeof runOnce !== "function" ||
    typeof setTimer !== "function" ||
    typeof clearTimer !== "function" ||
    typeof onEvent !== "function" ||
    !Number.isInteger(intervalMs) ||
    intervalMs < 1000 ||
    intervalMs > 30000 ||
    !Number.isInteger(maxRetryMs) ||
    maxRetryMs < intervalMs ||
    maxRetryMs > 120000
  ) {

    throw new TypeError(
      "Invalid local support runner configuration."
    );
  }

  let running = false;
  let stopped = false;
  let active = null;
  let timer = null;

  let completedRuns = 0;
  let failedRuns = 0;
  let consecutiveFailures = 0;

  let lastOutcome = null;

  function emit(code) {

    // Never forward raw scheduler results,
    // exceptions, database tokens or AI responses.

    try {

      onEvent(Object.freeze({

        code,

        completedRuns,

        failedRuns,

        consecutiveFailures
      }));

    } catch {

      // Observability cannot restart or repeat work.
    }
  }

  function snapshot() {

    return Object.freeze({

      enabled: localSchedulerAllowed(env, host),

      running,

      stopped,

      inFlight: active !== null,

      scheduled: timer !== null,

      completedRuns,

      failedRuns,

      consecutiveFailures,

      lastOutcome
    });
  }

  function cancelTimer() {

    if (timer !== null) {

      clearTimer(timer);

      timer = null;
    }
  }

  function halt(code = "STOPPED") {

    if (stopped) return;

    running = false;
    stopped = true;

    cancelTimer();

    lastOutcome = code;

    emit(code);
  }

  function retryDelay() {

    return Math.min(

      maxRetryMs,

      intervalMs *
        Math.pow(
          2,
          Math.min(consecutiveFailures, 6)
        )
    );
  }

  function schedule(delay) {

    if (
      !running ||
      stopped ||
      active !== null ||
      timer !== null
    ) {

      return false;
    }

    if (!localSchedulerAllowed(env, host)) {

      halt("GUARD_DISABLED");

      return false;
    }

    timer = setTimer(() => {

      timer = null;

      return tick();

    }, delay);

    // Existing HTTP server keeps the process alive.
    // The scheduler alone must not prevent shutdown.

    timer?.unref?.();

    return true;
  }

  function tick() {

    if (
      !running ||
      stopped ||
      active !== null
    ) {

      return Promise.resolve(false);
    }

    if (!localSchedulerAllowed(env, host)) {

      halt("GUARD_DISABLED");

      return Promise.resolve(false);
    }

    // Promise.resolve defers execution until the
    // in-flight lock has been assigned.

    active = Promise.resolve()

      .then(async () => {

        // Recheck the guard before starting work.

        if (
          !running ||
          stopped ||
          !localSchedulerAllowed(env, host)
        ) {

          if (!stopped) {
            halt("GUARD_DISABLED");
          }

          return false;
        }

        try {

          // Existing scheduler owns database acquire,
          // worker dispatch and checkpoint completion.

          await runOnce();

          completedRuns++;

          consecutiveFailures = 0;

          if (!stopped) {

            lastOutcome = "RUN_RETURNED";

            emit(lastOutcome);
          }

          return true;

        } catch {

          failedRuns++;

          consecutiveFailures = Math.min(
            consecutiveFailures + 1,
            6
          );

          if (!stopped) {

            lastOutcome = "RUN_FAILED";

            emit(lastOutcome);
          }

          return false;
        }
      })

      .finally(() => {

        active = null;

        if (
          running &&
          !stopped
        ) {

          schedule(retryDelay());
        }
      });

    return active;
  }

  function start() {

    if (
      running ||
      stopped ||
      active !== null ||
      !localSchedulerAllowed(env, host)
    ) {

      return false;
    }

    running = true;

    lastOutcome = "STARTED";

    emit("STARTED");

    schedule(0);

    return true;
  }

  async function stop() {

    const pending = active;

    halt();

    // Finish the existing scheduler operation rather
    // than interrupting a database commit in progress.
    // No new operation can begin after halt.

    if (pending) {

      await pending;
    }

    return snapshot();
  }

  return Object.freeze({

    start,

    stop,

    snapshot
  });
}

module.exports = {

  localSchedulerAllowed,

  createLocalSupportRunner
};