
/* ======================================================
   JCN APPAREL PRINTING SERVICES
   ADMIN OPERATIONS SESSION MANAGEMENT
====================================================== */

(() => {

  'use strict';

  /* ======================================================
     01. SESSION CONFIGURATION
  ====================================================== */

  const root = document.documentElement;

  const login = '/admin/html/admin-login.html';

  const keys = [
    'adminToken',
    'adminUser',
    'admin',
    'staffToken',
    'staffUser'
  ];

  let token = '';

  let verified = false;

  let leaving = false;

  /* ======================================================
     JCN SMART SUPPORT ADMIN PRESENCE
     Separate from staff session expiration behavior.
  ====================================================== */

  let adminPresenceTimer = null;
  let adminPresenceController = null;
  let adminPresenceBusy = false;

  const ADMIN_PRESENCE_INTERVAL = 30000;

  // Client-side capability hint only.
  // Server still verifies JWT signature,
  // role and presence session ownership.

  function hasPresenceClaim(value) {
    try {
      const parts = String(value).split(".");

      if (parts.length !== 3) {
        return false;
      }

      const payload = JSON.parse(
        atob(
          parts[1]
            .replace(/-/g, "+")
            .replace(/_/g, "/")
        )
      );

      return Boolean(
        payload.role === "admin" &&
        typeof payload.presence_session_id === "string" &&
        payload.presence_session_id.trim()
      );

    } catch {
      return false;
    }
  }

  function isCurrentAdminPresence() {
    return Boolean(
      verified &&
      !leaving &&
      token &&
      localStorage.getItem("adminToken") === token &&
      localStorage.getItem("staffToken") === token &&
      hasPresenceClaim(token)
    );
  }

  function stopAdminPresence() {

    if (adminPresenceTimer !== null) {
      clearInterval(adminPresenceTimer);
      adminPresenceTimer = null;
    }

    if (adminPresenceController) {
      adminPresenceController.abort();
      adminPresenceController = null;
    }

    adminPresenceBusy = false;
  }

  async function adminHeartbeat() {

    if (adminPresenceTimer === null) {
      return false;
    }

    if (!isCurrentAdminPresence()) {
      stopAdminPresence();
      return false;
    }

    if (
      adminPresenceBusy ||
      !navigator.onLine
    ) {
      return false;
    }

    const currentToken = token;
    const controller = new AbortController();

    adminPresenceController = controller;
    adminPresenceBusy = true;

    const timeout = setTimeout(
      () => controller.abort(),
      10000
    );

    try {

      const response = await fetch(
        "/api/staff/heartbeat",
        {
          method: "POST",
          cache: "no-store",
          signal: controller.signal,

          headers: {
            Accept: "application/json",
            Authorization: "Bearer " + currentToken
          }
        }
      );

      if (
        controller.signal.aborted ||
        !isCurrentAdminPresence() ||
        token !== currentToken
      ) {
        return false;
      }

      // Smart Support presence must not
      // terminate the existing Admin login.

      if (
        [401, 403, 409].includes(
          response.status
        )
      ) {
        stopAdminPresence();
        return false;
      }

      if (!response.ok) {
        return false;
      }

      const data = await response.json();

      return Boolean(
        data.success === true
      );

    } catch {

      // Temporary network failure.
      // Retry on the next heartbeat.

      return false;

    } finally {

      clearTimeout(timeout);

      if (
        adminPresenceController === controller
      ) {
        adminPresenceController = null;
        adminPresenceBusy = false;
      }
    }
  }

  function startAdminPresence() {

    if (
      adminPresenceTimer !== null ||
      !isCurrentAdminPresence()
    ) {
      return;
    }

    adminPresenceTimer = setInterval(
      adminHeartbeat,
      ADMIN_PRESENCE_INTERVAL
    );

    void adminHeartbeat();
  }

  function endAdminPresence(currentToken) {

    stopAdminPresence();

    if (
      !verified ||
      !currentToken ||
      !hasPresenceClaim(currentToken) ||
      localStorage.getItem("adminToken") !== currentToken
    ) {
      return;
    }

    // Best-effort logout notification.
    // Existing Admin logout remains authoritative.

    try {

      void fetch(
        "/api/staff/logout",
        {
          method: "POST",
          cache: "no-store",
          keepalive: true,

          headers: {
            Accept: "application/json",
            Authorization: "Bearer " + currentToken
          }
        }
      ).catch(() => {});

    } catch {
      // Never block normal Admin logout.
    }
  }

  window.addEventListener(
    "online",
    () => void adminHeartbeat()
  );

  window.addEventListener(
    "pageshow",
    () => void adminHeartbeat()
  );

  document.addEventListener(
    "visibilitychange",
    () => {
      if (
        document.visibilityState === "visible"
      ) {
        void adminHeartbeat();
      }
    }
  );



  /* ======================================================
     02. REDIRECT TO ADMIN LOGIN
  ====================================================== */

  function redirect() {

    stopAdminPresence();

    verified = false;

    root.dataset.jcnAdminOperations = 'pending';

    if (!leaving) {

      leaving = true;

      window.location.replace(login);

    }

    return false;

  }


  /* ======================================================
     03. ADMIN LOGOUT
  ====================================================== */

  function logout() {

    // Protect newer management sessions from other tabs.

    try {

      if (
        token &&
        localStorage.getItem('adminToken') === token &&
        [null, token].includes(
          localStorage.getItem('staffToken')
        )
      ) {

        endAdminPresence(token);

        keys.forEach(key => {

          localStorage.removeItem(key);

        });

      }

    } finally {

      redirect();

    }

  }


  /* ======================================================
     04. SESSION VERIFICATION FAILURE
  ====================================================== */

  function failure() {

    root.dataset.jcnAdminOperations = 'unavailable';

    return false;

  }


  /* ======================================================
     05. VERIFY ADMINISTRATOR SESSION
  ====================================================== */

  async function verify() {

    try {

      token =
        localStorage.getItem('adminToken') || '';

      const staffToken =
        localStorage.getItem('staffToken');


      /* CHECK EXISTING SESSION */

      if (
        !token ||
        (staffToken && staffToken !== token)
      ) {

        return redirect();

      }


      /* VERIFY SESSION THROUGH BACKEND */

      const response = await fetch(
        '/api/admin/session',
        {

          method: 'GET',

          cache: 'no-store',

          headers: {

            Authorization: `Bearer ${token}`,

            Accept: 'application/json'

          },

          signal: AbortSignal.timeout(15000)

        }
      );


      /* HANDLE UNAUTHORIZED ACCESS */

      if (
        response.status === 401 ||
        response.status === 403
      ) {

        return redirect();

      }


      /* HANDLE SERVER ERRORS */

      if (!response.ok) {

        return failure();

      }


      /* READ VERIFIED ADMINISTRATOR INFORMATION */

      const data = await response.json();

      const user = data?.user;


      /* VALIDATE ACTUAL ADMINISTRATOR ROLE */

      if (
        data?.success !== true ||
        !user?.id ||
        user.role !== 'admin' ||
        user.status !== 'active'
      ) {

        return redirect();

      }


      /* PROTECT AGAINST SESSION CHANGES */

      if (
        localStorage.getItem('adminToken') !== token ||
        ![null, token].includes(
          localStorage.getItem('staffToken')
        )
      ) {

        return redirect();

      }


      /* ==================================================
         06. SHARED OPERATIONAL SESSION

         Use the actual server-verified Administrator.

         Do not impersonate another staff role.
         Do not generate another authentication token.
      ================================================== */

      const actor = JSON.stringify({

        id: user.id,

        username: user.username,

        full_name: user.full_name,

        role: user.role,

        status: user.status

      });


      /* PROVIDE VERIFIED SESSION TO SHARED MODULES */

      localStorage.setItem(
        'staffToken',
        token
      );

      localStorage.setItem(
        'staffUser',
        actor
      );


      /* ENABLE ADMIN OPERATIONS */

      verified = true;

      root.dataset.jcnAdminOperations = 'ready';

      startAdminPresence();

      return true;

    } catch {

      return failure();

    }

  }


  /* ======================================================
     07. CROSS-TAB SESSION PROTECTION
  ====================================================== */

  window.addEventListener('storage', event => {

    if (
      event.key === null ||
      event.key === 'adminToken' ||
      event.key === 'staffToken' ||
      event.key === 'staffUser'
    ) {

      if (!verified) return;

      try {

        const actor = JSON.parse(

          localStorage.getItem('staffUser') || 'null'

        );

        if (
          localStorage.getItem('adminToken') !== token ||
          localStorage.getItem('staffToken') !== token ||
          actor?.role !== 'admin'
        ) {

          redirect();

        }

      } catch {

        redirect();

      }

    }

  });


  /* ======================================================
     08. INITIALIZE ADMIN OPERATIONS
  ====================================================== */

  window.JCNAdminOperations = Object.freeze({

    ready: verify(),

    logout

  });

})();
