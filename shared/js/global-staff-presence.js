/* =========================================================
   JCN APPAREL PRINTING SERVICES
   GLOBAL STAFF PRESENCE SYSTEM

   Inventory Staff | Cashier | Graphic Designer
========================================================= */

(() => {

  if (window.JCNStaffPresence) return;

  const API_BASE =
    ["localhost", "127.0.0.1"].includes(location.hostname) &&
    location.port === "5500"
      ? (window.location.origin + "")
      : "";

  const HEARTBEAT_API =
    `${API_BASE}/api/staff/heartbeat`;

  const LOGOUT_API =
    `${API_BASE}/api/staff/logout`;

  const LOGIN_PAGE = new URL(
    "../../admin/html/admin-login.html",
    document.currentScript.src
  ).href;

  const HEARTBEAT_INTERVAL = 30000;

  const STAFF_ROLES = [
    "inventory_staff",
    "cashier",
    "graphic_designer"
  ];

  let heartbeatTimer = null;
  let heartbeatBusy = false;
  let loggingOut = false;
  let logoutPromise = null;
  let sessionToken = null;
  let heartbeatController = null;


  /* =====================================================
     01. GET STAFF SESSION
  ===================================================== */

  function getToken() {

    return localStorage.getItem("staffToken") || "";

  }

  function getStaff() {

    try {

      return JSON.parse(
        localStorage.getItem("staffUser") || "{}"
      ) || {};

    } catch {

      return {};

    }

  }

  function isStaffAccount() {

    const staff = getStaff();

    const role = String(staff.role || "")
      .trim()
      .toLowerCase();

    return Boolean(
      getToken() &&
      staff.id &&
      STAFF_ROLES.includes(role)
    );

  }


  /* =====================================================
     02. STOP HEARTBEAT
  ===================================================== */

  function stopHeartbeat() {

    if (heartbeatTimer !== null) {

      clearInterval(heartbeatTimer);

      heartbeatTimer = null;

    }

    heartbeatController?.abort();

  }


  /* =====================================================
     03. CLEAR STAFF SESSION
  ===================================================== */

  function clearSession() {

    localStorage.removeItem("staffToken");
    localStorage.removeItem("staffUser");

  }


  /* =====================================================
     04. HANDLE EXPIRED SESSION
  ===================================================== */

  function expireSession(token) {

    if (loggingOut || getToken() !== token) return;

    stopHeartbeat();

    clearSession();

    window.location.replace(LOGIN_PAGE);

  }


  /* =====================================================
     05. SEND STAFF HEARTBEAT
  ===================================================== */

  async function heartbeat() {

    if (
      heartbeatBusy ||
      loggingOut ||
      !isStaffAccount() ||
      getToken() !== sessionToken ||
      !navigator.onLine
    ) {

      return false;

    }

    const token = getToken();

    heartbeatBusy = true;

    const controller = new AbortController();

    heartbeatController = controller;

    const timeout = setTimeout(
      () => controller.abort(),
      10000
    );

    try {

      const response = await fetch(

        HEARTBEAT_API,

        {

          method: "POST",

          cache: "no-store",

          signal: controller.signal,

          headers: {

            Accept: "application/json",

            Authorization: `Bearer ${token}`

          }

        }

      );

      if (
        loggingOut ||
        getToken() !== token
      ) {

        return false;

      }

      if (
        [401, 403, 409].includes(response.status)
      ) {

        expireSession(token);

        return false;

      }

      const data = await response.json();

      if (
        !response.ok ||
        data.success !== true
      ) {

        throw new Error(
          data.message ||
          "Heartbeat request failed."
        );

      }

      return true;

    } catch (error) {

      if (
        !loggingOut &&
        error.name !== "AbortError"
      ) {

        console.warn(
          "[JCN Presence] Heartbeat unavailable:",
          error.message
        );

      }

      return false;

    } finally {

      clearTimeout(timeout);

      heartbeatController = null;

      heartbeatBusy = false;

    }

  }


  /* =====================================================
     06. START AUTOMATIC HEARTBEAT
  ===================================================== */

  function startHeartbeat() {

    if (
      heartbeatTimer !== null ||
      loggingOut ||
      !isStaffAccount()
    ) {

      return;

    }

    sessionToken = getToken();

    // SEND IMMEDIATELY

    heartbeat();

    // SEND EVERY 30 SECONDS

    heartbeatTimer = setInterval(

      heartbeat,

      HEARTBEAT_INTERVAL

    );

    console.log(
      "[JCN Presence] Staff heartbeat initialized."
    );

  }


  /* =====================================================
     07. CONFIRMED STAFF LOGOUT
  ===================================================== */

  async function performLogout(redirectUrl) {

    const token = getToken();

    const staffAccount = isStaffAccount();

    loggingOut = true;

    stopHeartbeat();

    if (token && staffAccount) {

      const controller = new AbortController();

      const timeout = setTimeout(
        () => controller.abort(),
        5000
      );

      try {

        const response = await fetch(

          LOGOUT_API,

          {

            method: "POST",

            cache: "no-store",

            signal: controller.signal,

            headers: {

              Accept: "application/json",

              Authorization: `Bearer ${token}`

            }

          }

        );

        if (!response.ok) {

          console.warn(
            "[JCN Presence] Logout request:",
            response.status
          );

        }

      } catch (error) {

        console.warn(
          "[JCN Presence] Logout connection unavailable.",
          error.message
        );

      } finally {

        clearTimeout(timeout);

      }

    }

    // DO NOT CLEAR A NEW ACCOUNT'S SESSION

    if (getToken() !== token) {

      return;

    }

    clearSession();

    window.location.replace(
      redirectUrl || LOGIN_PAGE
    );

  }


  function logout(redirectUrl = LOGIN_PAGE) {

    if (!logoutPromise) {

      logoutPromise = performLogout(
        redirectUrl
      );

    }

    return logoutPromise;

  }


  /* =====================================================
     08. INTERNET RECONNECTION
  ===================================================== */

  window.addEventListener("online", () => {

    heartbeat();

  });


  /* =====================================================
     09. RETURN TO STAFF PORTAL
  ===================================================== */

  document.addEventListener(
    "visibilitychange",
    () => {

      if (document.visibilityState === "visible") {

        heartbeat();

      }

    }
  );

  window.addEventListener("pageshow", () => {

    heartbeat();

  });


  /* =====================================================
     10. SESSION CHANGED IN ANOTHER TAB
  ===================================================== */

  window.addEventListener("storage", event => {

    if (
      event.key === "staffToken" &&
      getToken() !== sessionToken &&
      sessionToken &&
      !loggingOut
    ) {

      stopHeartbeat();

      window.location.replace(LOGIN_PAGE);

    }

  });


  /* =====================================================
     11. EXPOSE GLOBAL FUNCTIONS
  ===================================================== */

  window.JCNStaffPresence = Object.freeze({

    start: startHeartbeat,

    stop: stopHeartbeat,

    heartbeat,

    logout

  });


  /* =====================================================
     12. INITIALIZATION
  ===================================================== */

  if (document.readyState === "loading") {

    document.addEventListener(

      "DOMContentLoaded",

      startHeartbeat,

      { once: true }

    );

  } else {

    startHeartbeat();

  }

})();