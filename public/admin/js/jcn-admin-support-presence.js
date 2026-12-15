/* ======================================================
   JCN SMART SUPPORT
   REGULAR ADMIN PAGE PRESENCE

   Does not replace existing Admin authentication.
   Does not modify browser session storage.
====================================================== */

(() => {

  "use strict";

  if (window.JCNAdminSupportPresence) return;

  const INTERVAL = 30000;

  function readStorage(key) {

    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  const token = readStorage("adminToken") || "";

  function presenceClaim(value) {

    try {

      const parts = String(value).split(".");

      if (parts.length !== 3) {
        return null;
      }

      let encoded = parts[1]
        .replace(/-/g, "+")
        .replace(/_/g, "/");

      encoded += "=".repeat(
        (4 - encoded.length % 4) % 4
      );

      const payload = JSON.parse(
        atob(encoded)
      );

      if (
        payload.role !== "admin" ||
        typeof payload.presence_session_id !== "string" ||
        !payload.presence_session_id.trim()
      ) {
        return null;
      }

      return payload.presence_session_id;

    } catch {
      return null;
    }
  }

  // Capability hint only. Server authorization
  // remains the actual source of trust.

  const sessionId = presenceClaim(token);

  let timer = null;
  let activeRequest = null;
  let verified = false;
  let stopped = false;
  let busy = false;

  function current() {

    const staffToken =
      readStorage("staffToken");

    return Boolean(
      token &&
      sessionId &&
      readStorage("adminToken") === token &&
      (!staffToken || staffToken === token)
    );
  }

  function stop() {

    stopped = true;

    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }

    if (activeRequest) {
      activeRequest.abort();
      activeRequest = null;
    }
  }

  async function tick() {

    if (stopped) return false;

    if (!current()) {
      stop();
      return false;
    }

    if (busy || !navigator.onLine) {
      return false;
    }

    busy = true;

    const request = new AbortController();
    activeRequest = request;

    const timeout = setTimeout(
      () => request.abort(),
      10000
    );

    const options = {
      cache: "no-store",
      signal: request.signal,

      headers: {
        Accept: "application/json",
        Authorization: "Bearer " + token
      }
    };

    try {

      if (!verified) {

        const result = await fetch(
          "/api/admin/session",
          {
            ...options,
            method: "GET"
          }
        );

        if (stopped || !current()) {
          return false;
        }

        if (
          [401, 403, 409].includes(
            result.status
          )
        ) {
          stop();
          return false;
        }

        if (!result.ok) {
          return false;
        }

        const data = await result.json();
        const user = data?.user;

        if (stopped || !current()) {
          return false;
        }

        if (
          data?.success !== true ||
          !user?.id ||
          user.role !== "admin" ||
          user.status !== "active" ||
          user.presence_session_id !== sessionId
        ) {
          stop();
          return false;
        }

        verified = true;
      }

      if (
        stopped ||
        request.signal.aborted ||
        !current()
      ) {
        return false;
      }

      const result = await fetch(
        "/api/staff/heartbeat",
        {
          ...options,
          method: "POST"
        }
      );

      if (
        stopped ||
        request.signal.aborted ||
        !current()
      ) {
        return false;
      }

      if (
        [401, 403, 409].includes(
          result.status
        )
      ) {
        stop();
        return false;
      }

      if (!result.ok) {
        return false;
      }

      const data = await result.json();

      return Boolean(
        data?.success === true &&
        !stopped &&
        current()
      );

    } catch {

      // Retry transient failures.
      // Do not terminate the Admin login.

      return false;

    } finally {

      clearTimeout(timeout);

      if (activeRequest === request) {
        activeRequest = null;
      }

      busy = false;
    }
  }

  function end() {

    const notify =
      !stopped && verified && current();

    stop();

    if (!notify) return;

    try {

      void fetch(
        "/api/staff/logout",
        {
          method: "POST",
          cache: "no-store",
          keepalive: true,

          headers: {
            Accept: "application/json",
            Authorization: "Bearer " + token
          }
        }
      ).catch(() => {});

    } catch {
      // Existing logout must continue.
    }
  }

  window.JCNAdminSupportPresence =
    Object.freeze({
      stop,
      end
    });

  // Old Admin JWTs must remain unaffected.

  if (!current()) {
    stop();
    return;
  }

  window.addEventListener(
    "online",
    () => void tick()
  );

  window.addEventListener(
    "pageshow",
    () => void tick()
  );

  window.addEventListener(
    "storage",
    event => {

      if (
        event.key === null ||
        event.key === "adminToken" ||
        event.key === "staffToken"
      ) {

        if (!current()) {
          stop();
        }
      }
    }
  );

  document.addEventListener(
    "visibilitychange",
    () => {

      if (
        document.visibilityState === "visible"
      ) {
        void tick();
      }
    }
  );

  timer = setInterval(tick, INTERVAL);

  void tick();

})();