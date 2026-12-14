"use strict";

const {
  localSchedulerAllowed,
  createLocalSupportRunner
} = require("./jcn-support-local-runner");


// Accept only explicit numeric loopback HTTP origins.
// Never accept a remote Supabase project URL,
// credentials, query strings, paths or arbitrary DNS names.

function localOrigin(value) {

  if (typeof value !== "string") {
    return null;
  }

  const raw = value.trim();

  if (
    !/^http:\/\/(?:127\.0\.0\.1|\[::1\]):[1-9]\d{0,4}\/?$/.test(raw)
  ) {
    return null;
  }

  try {

    const url = new URL(raw);

    if (
      url.protocol !== "http:" ||
      !["127.0.0.1", "[::1]"].includes(url.hostname) ||
      !url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/"
    ) {
      return null;
    }

    return url.origin;

  } catch {

    return null;
  }
}


function isolatedDatabaseAllowed(env, supabase) {

  if (
    !env ||
    !supabase ||
    typeof supabase.rpc !== "function"
  ) {
    return false;
  }

  const expected = localOrigin(
    env.JCN_SMART_SUPPORT_ISOLATED_DB_ORIGIN
  );

  const configured = localOrigin(
    env.SUPABASE_URL
  );

  const actual = localOrigin(
    supabase.supabaseUrl
  );

  return Boolean(

    expected &&

    configured === expected &&

    actual === expected
  );
}


function startupAllowed(options = {}) {

  const {
    env,
    host,
    runtime,
    supabase
  } = options;

  return Boolean(

    localSchedulerAllowed(env, host) &&

    env.JCN_SMART_SUPPORT_RUNTIME_ENABLED === "true" &&

    runtime?.enabled === true &&

    typeof runtime.runOnce === "function" &&

    isolatedDatabaseAllowed(env, supabase)
  );
}


function attachLocalSupportStartup(options = {}) {

  const {
    server,
    runtime,
    supabase,
    env = process.env,
    signalTarget = process,
    createRunner = createLocalSupportRunner,
    onEvent = () => {}
  } = options;

  if (
    !server ||
    typeof server.once !== "function" ||
    typeof server.removeListener !== "function" ||
    typeof server.address !== "function" ||
    typeof server.close !== "function" ||
    typeof signalTarget.on !== "function" ||
    typeof signalTarget.removeListener !== "function" ||
    typeof createRunner !== "function" ||
    typeof onEvent !== "function"
  ) {
    throw new TypeError(
      "Invalid local startup dependencies."
    );
  }

  let runner = null;
  let closed = false;
  let stopPromise = null;

  function report(code) {

    try {

      onEvent(Object.freeze({ code }));

    } catch {}
  }

  function address() {

    const value = server.address();

    return value &&
      typeof value === "object"
        ? value.address
        : null;
  }

  function allowed() {

    return startupAllowed({

      env,

      host: address(),

      runtime,

      supabase
    });
  }

  function detach() {

    server.removeListener(
      "listening",
      onListening
    );

    server.removeListener(
      "close",
      onClose
    );

    signalTarget.removeListener(
      "SIGINT",
      onSignal
    );

    signalTarget.removeListener(
      "SIGTERM",
      onSignal
    );
  }

  function stop() {

    if (stopPromise) {
      return stopPromise;
    }

    closed = true;

    detach();

    try {

      stopPromise = Promise.resolve(
        runner?.stop()
      );

    } catch {

      stopPromise = Promise.reject(
        new Error("LOCAL_SHUTDOWN_FAILED")
      );
    }

    return stopPromise;
  }

  function drain() {

    const pending = stop();

    pending.catch(() => {

      report("LOCAL_SHUTDOWN_FAILED");
    });

    return pending;
  }

  function onClose() {

    void drain();
  }

  function onSignal() {

    if (closed) return;

    // Prevent new scheduler work immediately.
    // Allow an existing scheduler commit to finish.

    const pending = drain();

    // Stop accepting new HTTP connections.
    // Existing HTTP requests may finish normally.

    try {

      if (server.listening) {

        server.close(error => {

          if (error) {
            report("HTTP_CLOSE_FAILED");
          }
        });
      }

    } catch {

      report("HTTP_CLOSE_FAILED");
    }

    pending.then(

      () => report("LOCAL_DRAINED"),

      () => {}
    );

    // No forced process.exit().
    // No shutdown signal handlers remain installed.
  }

  function onListening() {

    if (closed || runner) return;

    if (!allowed()) {

      report("LOCAL_STARTUP_BLOCKED");

      void drain();

      return;
    }

    try {

      runner = createRunner({

        env,

        host: address(),

        async runOnce() {

          // Recheck the complete database-origin
          // policy before each scheduled execution.

          if (closed || !allowed()) {

            report("LOCAL_RUNTIME_GUARD_BLOCKED");

            // Do not await our own in-flight run.
            void drain();

            return;
          }

          return runtime.runOnce();
        }
      });

      if (!runner.start()) {

        report("LOCAL_STARTUP_BLOCKED");

        void drain();

        return;
      }

      signalTarget.on("SIGINT", onSignal);
      signalTarget.on("SIGTERM", onSignal);

      report("LOCAL_SCHEDULER_STARTED");

    } catch {

      report("LOCAL_STARTUP_FAILED");

      void drain();
    }
  }

  const control = Object.freeze({

    stop,

    snapshot() {

      return Object.freeze({

        attached: !closed,

        started: Boolean(
          runner?.snapshot().running
        ),

        stopped: closed
      });
    }
  });

  // Disabled registration installs no hooks.

  if (
    env.JCN_SMART_SUPPORT_LOCAL_SCHEDULER_ENABLED !== "true"
  ) {

    closed = true;

    return control;
  }

  server.once("close", onClose);

  if (server.listening) {

    onListening();

  } else {

    server.once("listening", onListening);
  }

  return control;
}


module.exports = {

  localOrigin,

  isolatedDatabaseAllowed,

  startupAllowed,

  attachLocalSupportStartup
};