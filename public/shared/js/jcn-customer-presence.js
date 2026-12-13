
/* ======================================================
   JCN APPAREL PRINTING SERVICES
   CUSTOMER ONLINE PRESENCE
====================================================== */

(() => {

  /* ======================================================
     01. CONFIGURATION
  ====================================================== */

  const API_URL = "/api/customer/presence/ping";

  const PING_INTERVAL = 30000;

  let heartbeatTimer = null;

  let requestPending = false;

  let currentToken = null;


  /* ======================================================
     02. GET CUSTOMER SESSION
  ====================================================== */

  function getCustomerToken() {

    return localStorage.getItem("customerToken");

  }


  /* ======================================================
     03. SEND CUSTOMER HEARTBEAT
  ====================================================== */

  async function pingPresence() {

    const token = getCustomerToken();

    if (!token) {

      stopPresence();

      return;

    }

    if (requestPending) return;

    requestPending = true;

    try {

      const response = await fetch(API_URL, {

        method: "POST",

        cache: "no-store",

        headers: {

          Authorization: `Bearer ${token}`,

          Accept: "application/json"

        },

        signal: AbortSignal.timeout(10000)

      });

      if (
        response.status === 401 ||
        response.status === 403
      ) {

        if (getCustomerToken() === token) {

          stopPresence();

        }

        return;

      }

      if (!response.ok) {

        throw new Error(

          `Presence request failed: ${response.status}`

        );

      }

    } catch (error) {

      console.warn(

        "[JCN Customer Presence]",

        error.message

      );

    } finally {

      requestPending = false;

    }

  }


  /* ======================================================
     04. START CUSTOMER PRESENCE
  ====================================================== */

  function startPresence() {

    const token = getCustomerToken();

    if (!token) {

      stopPresence();

      return;

    }

    if (
      heartbeatTimer &&
      currentToken === token
    ) {

      return;

    }

    stopPresence();

    currentToken = token;

    pingPresence();

    heartbeatTimer = setInterval(

      pingPresence,

      PING_INTERVAL

    );

  }


  /* ======================================================
     05. STOP CUSTOMER PRESENCE
  ====================================================== */

  function stopPresence() {

    if (heartbeatTimer) {

      clearInterval(heartbeatTimer);

      heartbeatTimer = null;

    }

    currentToken = null;

  }


  /* ======================================================
     06. BROWSER TAB VISIBILITY
  ====================================================== */

  document.addEventListener(

    "visibilitychange",

    () => {

      if (document.visibilityState === "visible") {

        startPresence();

        pingPresence();

      }

    }

  );


  /* ======================================================
     07. INTERNET CONNECTION RECOVERY
  ====================================================== */

  window.addEventListener("online", () => {

    startPresence();

    pingPresence();

  });


  /* ======================================================
     08. CROSS-TAB SESSION MONITORING
  ====================================================== */

  window.addEventListener("storage", event => {

    if (
      event.key === "customerToken" ||
      event.key === null
    ) {

      stopPresence();

      startPresence();

    }

  });


  /* ======================================================
     09. PAGE LIFECYCLE
  ====================================================== */

  window.addEventListener("pagehide", stopPresence);

  window.addEventListener("pageshow", startPresence);


  /* ======================================================
     10. INITIALIZATION
  ====================================================== */

  if (document.readyState === "loading") {

    document.addEventListener(

      "DOMContentLoaded",

      startPresence,

      { once: true }

    );

  } else {

    startPresence();

  }

})();

