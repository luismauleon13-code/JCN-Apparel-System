/* ==========================================================
   JCN APPAREL PRINTING SERVICES
   GLOBAL CUSTOMER NOTIFICATION COUNTER
========================================================== */

(() => {

  if (window.JCNNotifications) return;

  const isLocal = ["localhost", "127.0.0.1"]
    .includes(window.location.hostname);

  const API_URL =
    isLocal && window.location.port === "5500"
      ? (window.location.origin + "")
      : "";

  let loading = false;

  let unreadCount = 0;

  let refreshPending = false;


  /* =====================================================
     UPDATE NOTIFICATION BADGES
  ===================================================== */

  function updateBadges(count) {

    unreadCount = Math.max(
      0,
      Math.floor(Number(count) || 0)
    );

    const badges = document.querySelectorAll(
      "#totalPromos, [data-notification-count]"
    );

    badges.forEach(badge => {

      badge.textContent =
        unreadCount > 99
          ? "99+"
          : String(unreadCount);

      badge.hidden = unreadCount === 0;

      badge.title =
        `${unreadCount} unread notification(s)`;

      badge.setAttribute(
        "aria-label",
        `${unreadCount} unread notifications`
      );

    });

  }


  /* =====================================================
     FETCH UNREAD NOTIFICATION COUNT
  ===================================================== */

  async function refresh() {

    if (document.hidden) return;

    if (loading) {

      refreshPending = true;

      return;
    }

    const token =
      localStorage.getItem("customerToken");

    if (!token) {

      updateBadges(0);

      return;
    }

    loading = true;

    const controller = new AbortController();

    const timeout = setTimeout(
      () => controller.abort(),
      15000
    );

    try {

      const response = await fetch(

        `${API_URL}/api/customer/notifications/unread-count`,

        {
          method: "GET",

          cache: "no-store",

          headers: {
            Authorization: `Bearer ${token}`
          },

          signal: controller.signal
        }

      );

      const data = await response.json();

      if (
        token !== localStorage.getItem("customerToken")
      ) {

        return;
      }

      if (response.status === 401) {

        updateBadges(0);

        return;
      }

      if (
        !response.ok ||
        data.success !== true
      ) {

        throw new Error(
          data.message ||
          "Unable to load notification count."
        );

      }

      updateBadges(data.count);

    } catch (error) {

      console.warn(
        "JCN NOTIFICATION COUNT:",
        error.message
      );

      // Keep the previous count during connection errors.

    } finally {

      clearTimeout(timeout);

      loading = false;

      if (refreshPending) {

        refreshPending = false;

        refresh();

      }

    }

  }


  /* =====================================================
     PUBLIC FUNCTIONS
  ===================================================== */

  window.JCNNotifications = {

    refresh,

    getCount() {
      return unreadCount;
    }

  };


  /* =====================================================
     AUTOMATIC REFRESH
  ===================================================== */

  function initialize() {

    refresh();

    setInterval(refresh, 15000);

  }


  /* =====================================================
     PAGE EVENTS
  ===================================================== */

  window.addEventListener(
    "focus",
    refresh
  );

  window.addEventListener(
    "pageshow",
    refresh
  );

  window.addEventListener(
    "online",
    refresh
  );

  document.addEventListener(
    "visibilitychange",
    () => {

      if (!document.hidden) {

        refresh();

      }

    }
  );


  /* =====================================================
     SESSION SYNCHRONIZATION
  ===================================================== */

  window.addEventListener(
    "storage",
    event => {

      if (
        event.key === "customerToken" ||
        event.key === "customerUser" ||
        event.key === null
      ) {

        updateBadges(0);

        refresh();

      }

    }
  );


  /* =====================================================
     DOM READY
  ===================================================== */

  if (document.readyState === "loading") {

    document.addEventListener(
      "DOMContentLoaded",
      initialize,
      { once: true }
    );

  } else {

    initialize();

  }

})();