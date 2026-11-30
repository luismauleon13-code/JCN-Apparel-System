
/* ==========================================================
   JCN APPAREL PRINTING SERVICES
   CUSTOMER NOTIFICATION CENTER
========================================================== */

(() => {

  const isLocal = ["localhost", "127.0.0.1"]
    .includes(window.location.hostname);

  const API_URL =
    isLocal && window.location.port === "5500"
      ? "http://localhost:5000"
      : "";

  const $ = id => document.getElementById(id);

  const PAGE_SIZE = 15;

  let notifications = [];
  let readNotifications = [];

  let selectedNotificationId = null;
  let currentFilter = "all";
  let visibleLimit = PAGE_SIZE;

  let isLoading = false;
  let hasLoaded = false;
  let hasError = false;

  let badgeLoading = false;
  let previousFocusedElement = null;


/* ==========================================================
   CUSTOMER SESSION
========================================================== */

  function getCustomer() {
    try {
      return JSON.parse(
        localStorage.getItem("customerUser") || "{}"
      ) || {};

    } catch {
      return {};
    }
  }

  function checkLogin() {

    const token =
      localStorage.getItem("customerToken");

    const customer = getCustomer();

    if (!token || !customer.id) {

      window.location.replace("user-login.html");

      return false;
    }

    return true;
  }


/* ==========================================================
   CUSTOMER-SPECIFIC NOTIFICATION STORAGE
========================================================== */

  function notificationReadKey() {

    const customer = getCustomer();

    return customer.id
      ? `readAnnouncements_${customer.id}`
      : null;
  }

  function loadReadNotifications() {

    const key = notificationReadKey();

    if (!key) {
      readNotifications = [];
      return;
    }

    try {

      const stored = JSON.parse(
        localStorage.getItem(key) || "[]"
      );

      readNotifications = Array.isArray(stored)
        ? stored.map(String)
        : [];

    } catch {

      readNotifications = [];
    }
  }

  function saveReadNotifications() {

    const key = notificationReadKey();

    if (!key) return;

    localStorage.setItem(
      key,
      JSON.stringify(readNotifications)
    );
  }

  function isNotificationRead(id) {

    return readNotifications.includes(
      String(id)
    );
  }


/* ==========================================================
   CUSTOMER-SPECIFIC CART STORAGE
========================================================== */

  function getCartKey() {

    const customer = getCustomer();

    return customer.id
      ? `customerCart_${customer.id}`
      : null;
  }

  function readCustomerCart() {

    const key = getCartKey();

    if (!key) return [];

    try {

      const items = JSON.parse(
        localStorage.getItem(key) || "[]"
      );

      return Array.isArray(items)
        ? items
        : [];

    } catch {

      return [];
    }
  }


/* ==========================================================
   NOTIFICATION CATEGORY CONFIGURATION
========================================================== */

  const CATEGORY_CONFIG = {

    design: {
      label: "Design",
      icon: "fa-solid fa-palette"
    },

    order: {
      label: "Order",
      icon: "fa-solid fa-box"
    },

    payment: {
      label: "Payment",
      icon: "fa-solid fa-credit-card"
    },

    shipping: {
      label: "Shipping",
      icon: "fa-solid fa-truck-fast"
    },

    announcement: {
      label: "Announcement",
      icon: "fa-solid fa-bullhorn"
    },

    account: {
      label: "Account",
      icon: "fa-solid fa-shield-halved"
    }
  };


/* ==========================================================
   GENERAL HELPERS
========================================================== */

  function escapeHTML(value) {

    return String(value ?? "").replace(
      /[&<>"']/g,
      character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
      })[character]
    );
  }

  function formatDate(value) {

    if (!value) return "Date unavailable";

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {
      return "Date unavailable";
    }

    return date.toLocaleString("en-PH", {

      timeZone: "Asia/Manila",

      dateStyle: "medium",

      timeStyle: "short"
    });
  }

  function formatRelativeTime(value) {

    if (!value) return "Date unavailable";

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {
      return "Date unavailable";
    }

    const seconds = Math.max(

      0,

      Math.floor(
        (Date.now() - date.getTime()) / 1000
      )
    );

    if (seconds < 60) {
      return "Just now";
    }

    const minutes = Math.floor(seconds / 60);

    if (minutes < 60) {

      return `${minutes} ${
        minutes === 1 ? "minute" : "minutes"
      } ago`;
    }

    const hours = Math.floor(minutes / 60);

    if (hours < 24) {

      return `${hours} ${
        hours === 1 ? "hour" : "hours"
      } ago`;
    }

    const days = Math.floor(hours / 24);

    if (days < 7) {

      return `${days} ${
        days === 1 ? "day" : "days"
      } ago`;
    }

    return formatDate(value);
  }


/* ==========================================================
   API REQUEST HELPER
   TIMEOUT AND CONNECTION ERROR HANDLING
========================================================== */

  async function requestAPI(

    endpoint,

    options = {}
  ) {

    const controller = new AbortController();

    const timeout = setTimeout(

      () => controller.abort(),

      30000
    );

    try {

      const response = await fetch(

        `${API_URL}${endpoint}`,

        {
          ...options,

          cache: "no-store",

          signal: controller.signal
        }
      );

      const data = await response.json()
        .catch(() => null);

      if (

        !response.ok ||

        !data ||

        data.success === false

      ) {

        throw new Error(

          data?.message ||

          `Request failed (${response.status}).`
        );
      }

      return data;

    } catch (error) {

      if (error.name === "AbortError") {

        throw new Error(
          "The connection is taking too long. Please try again."
        );
      }

      throw error;

    } finally {

      clearTimeout(timeout);
    }
  }


/* ==========================================================
   SIMPLE DOT LOADING CONTROLLER
========================================================== */

  function setLoading(active, silent = false) {

    isLoading = active;

    const loader = $("notificationLoader");

    const list = $("announcementList");

    const refreshButton =
      $("refreshNotificationsBtn");

    const retryButton =
      $("retryNotificationsBtn");

    if (loader) {

      loader.classList.toggle(
        "hidden",
        !active || silent
      );
    }

    if (list) {

      list.setAttribute(
        "aria-busy",
        String(active)
      );

      if (!silent) {

        list.classList.toggle(
          "hidden",
          active
        );
      }
    }

    if (refreshButton) {

      refreshButton.disabled = active;
    }

    if (retryButton) {

      retryButton.disabled = active;
    }

    if (active && !silent) {

      $("notificationEmpty")
        ?.classList.add("hidden");

      $("notificationError")
        ?.classList.add("hidden");

      $("notificationPagination")
        ?.classList.add("hidden");
    }

    updateNotificationCounts();
  }


/* ==========================================================
   NORMALIZE EXISTING ANNOUNCEMENT DATA

   Existing API is used temporarily.
   No fake transaction notifications.
========================================================== */

  function normalizeAnnouncement(item) {

    return {

      id: String(item.id),

      category: "announcement",

      title:
        item.title || "Shop Announcement",

      message:
        item.message || "",

      created_at:
        item.created_at || null,

      reference_id: null,

      status: null,

      action_url: null,

      action_label: null
    };
  }


/* ==========================================================
   LOAD NOTIFICATIONS
========================================================== */

  async function loadNotifications({

    silent = false

  } = {}) {

    if (isLoading) return;

    if (!checkLogin()) return;

    const accountId =
      String(getCustomer().id);

    setLoading(true, silent);

    try {

      const data = await requestAPI(
        "/api/announcements"
      );

      if (

        accountId !== String(getCustomer().id) ||

        !localStorage.getItem("customerToken")

      ) {

        return;
      }

      const records = Array.isArray(
        data.announcements
      )

        ? data.announcements

        : [];

      notifications = records

        .filter(item =>
          item && item.id != null
        )

        .map(normalizeAnnouncement)

        .sort((a, b) => {

          return (

            (Date.parse(b.created_at) || 0) -

            (Date.parse(a.created_at) || 0)
          );
        });

      loadReadNotifications();

      hasLoaded = true;

      hasError = false;

      $("notificationError")
        ?.classList.add("hidden");

      renderNotifications();

      refreshSelectedDetails();

    } catch (error) {

      console.error(

        "JCN NOTIFICATIONS ERROR:",

        error.message
      );

      if (!silent || !hasLoaded) {

        hasError = true;

        showNotificationError(error.message);
      }

    } finally {

      setLoading(false, silent);

      if (!hasError) {

        renderNotifications();
      }
    }
  }


/* ==========================================================
   SHOW CONNECTION ERROR
========================================================== */

  function showNotificationError(message) {

    const errorPanel =
      $("notificationError");

    const errorText =
      $("notificationErrorText");

    $("announcementList")
      ?.classList.add("hidden");

    $("notificationEmpty")
      ?.classList.add("hidden");

    $("notificationPagination")
      ?.classList.add("hidden");

    if (errorText) {

      errorText.textContent =

        navigator.onLine === false

          ? "You are offline. Check your internet connection."

          : message ||

            "Unable to connect to the server.";
    }

    errorPanel?.classList.remove(
      "hidden"
    );
  }


/* ==========================================================
   SIDEBAR COUNT BADGES
========================================================== */

  function setSidebarCount(id, value) {

    const badge = $(id);

    if (!badge) return;

    const count = Math.max(

      0,

      Math.floor(Number(value) || 0)
    );

    badge.textContent =

      count > 99

        ? "99+"

        : String(count);

    badge.hidden = count === 0;

    badge.title = String(count);
  }


/* ==========================================================
   UPDATE NOTIFICATION COUNTS
========================================================== */

  function updateNotificationCounts() {

    const unread = notifications.filter(

      item => !isNotificationRead(item.id)
    ).length;

    setSidebarCount(

      "totalPromos",

      unread
    );

    setSidebarCount(

      "unreadFilterCount",

      unread
    );

    const markAllButton =
      $("markAllReadBtn");

    if (markAllButton) {

      markAllButton.disabled =

        unread === 0 ||

        isLoading;
    }
  }


/* ==========================================================
   UPDATE CART COUNT
========================================================== */

  function updateCartCount() {

    const items = readCustomerCart();

    const count = items.reduce(

      (sum, item) => {

        const quantity =
          Number(item.quantity);

        return sum + (

          Number.isFinite(quantity) &&

          quantity > 0

            ? Math.floor(quantity)

            : 0
        );
      },

      0
    );

    setSidebarCount(
      "cartCount",
      count
    );
  }


/* ==========================================================
   ACTIVE ORDER COUNT
========================================================== */

  async function loadOrderCount() {

    const customer = getCustomer();

    const token = localStorage.getItem(
      "customerToken"
    );

    if (!customer.id || !token) return;

    if (badgeLoading) return;

    badgeLoading = true;

    try {

      const data = await requestAPI(

        `/api/customer/orders/${encodeURIComponent(customer.id)}`,

        {

          headers: {

            Authorization:
              `Bearer ${token}`
          }
        }
      );

      if (

        String(customer.id) !==

        String(getCustomer().id)

      ) {

        return;
      }

      const orders = Array.isArray(
        data.orders
      )

        ? data.orders

        : [];

      const inactiveStatuses = new Set([

        "cancelled",

        "canceled",

        "completed",

        "delivered"
      ]);

      const activeOrders = orders.filter(

        order => {

          const sameCustomer =

            String(order.user_id) ===

            String(customer.id);

          const status = String(

            order.status || ""

          ).trim().toLowerCase();

          return (

            sameCustomer &&

            !inactiveStatuses.has(status)
          );
        }
      );

      setSidebarCount(

        "orderCount",

        activeOrders.length
      );

    } catch (error) {

      console.error(

        "ORDER COUNT ERROR:",

        error.message
      );

    } finally {

      badgeLoading = false;
    }
  }


/* ==========================================================
   FILTER NOTIFICATIONS
========================================================== */

  function getFilteredNotifications() {

    const search = String(

      $("notificationSearch")?.value || ""

    ).trim().toLowerCase();

    return notifications.filter(item => {

      let matchesCategory = true;

      if (currentFilter === "unread") {

        matchesCategory =
          !isNotificationRead(item.id);

      } else if (currentFilter !== "all") {

        matchesCategory =

          item.category === currentFilter;
      }

      const searchText = [

        item.title,

        item.message,

        item.category,

        item.reference_id

      ]

        .filter(Boolean)

        .join(" ")

        .toLowerCase();

      return (

        matchesCategory &&

        searchText.includes(search)
      );
    });
  }


/* ==========================================================
   RENDER NOTIFICATION LIST
========================================================== */

  function renderNotifications() {

    if (hasError) return;

    const list = $("announcementList");

    if (!list) return;

    const filtered =
      getFilteredNotifications();

    const visibleNotifications =
      filtered.slice(0, visibleLimit);

    const count =
      $("announcementCount");

    if (count) {

      count.textContent =
        String(filtered.length);
    }

    const previousScroll =
      list.scrollTop;

    const focusedNotificationId =

      list.contains(document.activeElement)

        ? document.activeElement.dataset.id

        : null;

    list.replaceChildren();

    updateNotificationCounts();


    /* EMPTY STATE */

    if (!filtered.length) {

      list.classList.add("hidden");

      $("notificationPagination")
        ?.classList.add("hidden");

      if (isLoading && !hasLoaded) {

        return;
      }

      const empty =
        $("notificationEmpty");

      const emptyText =
        $("notificationEmptyText");

      if (emptyText) {

        if (currentFilter === "unread") {

          emptyText.textContent =
            "You have no unread notifications.";

        } else if (

          $("notificationSearch")?.value.trim()

        ) {

          emptyText.textContent =
            "No matching notifications found.";

        } else {

          emptyText.textContent =
            "No notifications in this category yet.";
        }
      }

      empty?.classList.remove("hidden");

      return;
    }

    $("notificationEmpty")
      ?.classList.add("hidden");

    list.classList.remove("hidden");


    /* CREATE NOTIFICATION CARDS */

    const fragment =
      document.createDocumentFragment();

    visibleNotifications.forEach(item => {

      const read =
        isNotificationRead(item.id);

      const selected =

        String(item.id) ===

        String(selectedNotificationId);

      const config =

        CATEGORY_CONFIG[item.category] ||

        CATEGORY_CONFIG.announcement;

      const button =
        document.createElement("button");

      button.type = "button";

      button.dataset.id =
        String(item.id);

      button.className = [

        "notification-card",

        "announcement-card",

        read ? "read" : "unread",

        selected ? "selected" : ""

      ].filter(Boolean).join(" ");

      button.setAttribute(

        "aria-pressed",

        String(selected)
      );

      button.setAttribute(

        "aria-label",

        `${read ? "Read" : "Unread"}: ${item.title}`
      );

      button.innerHTML = `

        <div class="notification-icon ${item.category}">

          <i class="${config.icon}"></i>

        </div>

        <div class="notification-content">

          <div class="notification-meta">

            <span class="notification-category ${item.category}">

              ${escapeHTML(config.label)}

            </span>

          </div>

          <h3>

            ${escapeHTML(item.title)}

          </h3>

          <p class="notification-preview">

            ${escapeHTML(item.message)}

          </p>

          <small class="notification-time">

            ${escapeHTML(
              formatRelativeTime(item.created_at)
            )}

          </small>

        </div>

        ${
          !read
            ? '<span class="unread-dot"></span>'
            : ""
        }
      `;

      button.addEventListener(

        "click",

        () => openNotification(item.id)
      );

      fragment.appendChild(button);
    });

    list.appendChild(fragment);

    list.scrollTop = previousScroll;

    if (focusedNotificationId) {

      const focusedCard = Array.from(

        list.querySelectorAll(
          ".notification-card"
        )

      ).find(card =>

        card.dataset.id === focusedNotificationId
      );

      focusedCard?.focus({

        preventScroll: true
      });
    }


    /* LOAD MORE BUTTON */

    $("notificationPagination")
      ?.classList.toggle(

        "hidden",

        filtered.length <= visibleLimit
      );
  }


/* ==========================================================
   SELECT AND OPEN NOTIFICATION
========================================================== */

  function openNotification(id) {

    const notification = notifications.find(

      item =>

        String(item.id) === String(id)
    );

    if (!notification) return;

    previousFocusedElement =
      document.activeElement;

    selectedNotificationId =
      String(notification.id);

    markAsRead(notification.id);

    renderNotificationDetails(notification);

    openMobileDetails();
  }


/* ==========================================================
   RENDER NOTIFICATION DETAILS
========================================================== */

  function renderNotificationDetails(item) {

    const details =
      $("announcementDetails");

    if (!details) return;

    const config =

      CATEGORY_CONFIG[item.category] ||

      CATEGORY_CONFIG.announcement;

    details.innerHTML = `

      <div class="notification-detail-icon notification-icon ${item.category}">

        <i class="${config.icon}"></i>

      </div>

      <p class="detail-category">

        ${escapeHTML(config.label)}

      </p>

      <h2 class="detail-title">

        ${escapeHTML(item.title)}

      </h2>

      <p class="detail-date">

        <i class="fa-regular fa-clock"></i>

        ${escapeHTML(
          formatDate(item.created_at)
        )}

      </p>

      <div class="detail-message">

        ${escapeHTML(item.message)}

      </div>

    `;

    details.scrollTop = 0;

    $("notificationDetailActions")
      ?.classList.remove("hidden");


    /* MARK READ / UNREAD BUTTON */

    const unreadButton =
      $("markNotificationUnreadBtn");

    if (unreadButton) {

      const read =
        isNotificationRead(item.id);

      unreadButton.innerHTML = read

        ? `
          <i class="fa-regular fa-envelope"></i>
          Mark as Unread
        `

        : `
          <i class="fa-solid fa-check"></i>
          Mark as Read
        `;
    }


    /* RELATED TRANSACTION BUTTON */

    updateNotificationAction(item);
  }


/* ==========================================================
   SAFE NOTIFICATION ACTION LINKS

   Only approved customer pages are allowed.
========================================================== */

  function getSafeActionURL(value) {

    if (!value) return null;

    try {

      const url = new URL(

        value,

        window.location.href
      );

      if (

        url.origin !==

        window.location.origin

      ) {

        return null;
      }

      const allowedPages = new Set([

        "customer-orders.html",

        "customer-customize.html",

        "customer-notifications.html",

        "customer-profile.html",

        "customer-shop.html",

        "dashboard.html"
      ]);

      const page =
        url.pathname.split("/").pop();

      if (!allowedPages.has(page)) {

        return null;
      }

      const customerDirectory = new URL(

        "./",

        window.location.href

      ).pathname;

      if (

        url.pathname !==

        `${customerDirectory}${page}`

      ) {

        return null;
      }

      return url.href;

    } catch {

      return null;
    }
  }

  function updateNotificationAction(item) {

    const actionButton =
      $("notificationActionBtn");

    const actionLabel =
      $("notificationActionLabel");

    if (!actionButton) return;

    const safeURL =
      getSafeActionURL(item.action_url);

    if (!safeURL) {

      actionButton.hidden = true;

      actionButton.removeAttribute("href");

      return;
    }

    actionButton.href = safeURL;

    actionButton.hidden = false;

    if (actionLabel) {

      actionLabel.textContent =

        item.action_label ||

        "View Details";
    }
  }


/* ==========================================================
   REFRESH SELECTED NOTIFICATION
========================================================== */

  function refreshSelectedDetails() {

    if (selectedNotificationId === null) {

      return;
    }

    const selected = notifications.find(

      item =>

        String(item.id) ===

        String(selectedNotificationId)
    );

    if (selected) {

      renderNotificationDetails(selected);

    } else {

      clearNotificationDetails();
    }
  }


/* ==========================================================
   CLEAR DETAILS PANEL
========================================================== */

  function clearNotificationDetails() {

    selectedNotificationId = null;

    const details =
      $("announcementDetails");

    if (details) {

      details.innerHTML = `

        <div class="details-placeholder">

          <div class="details-placeholder-icon">

            <i class="fa-regular fa-bell"></i>

          </div>

          <h3>Select a notification</h3>

          <p>

            Choose a notification from the list
            to view its complete details.

          </p>

        </div>

      `;
    }

    $("notificationDetailActions")
      ?.classList.add("hidden");

    closeMobileDetails(false);

    renderNotifications();
  }


/* ==========================================================
   MARK NOTIFICATION AS READ
========================================================== */

  function markAsRead(id) {

    const normalized = String(id);

    if (

      !notifications.some(item =>

        String(item.id) === normalized

      )

    ) {

      return;
    }

    if (!readNotifications.includes(normalized)) {

      readNotifications.push(normalized);

      saveReadNotifications();
    }

    updateNotificationCounts();

    renderNotifications();
  }


/* ==========================================================
   MARK NOTIFICATION AS UNREAD
========================================================== */

  function markAsUnread(id) {

    const normalized = String(id);

    readNotifications =

      readNotifications.filter(

        value => value !== normalized
      );

    saveReadNotifications();

    updateNotificationCounts();

    renderNotifications();

    refreshSelectedDetails();
  }


/* ==========================================================
   TOGGLE SELECTED NOTIFICATION READ STATUS
========================================================== */

  function toggleSelectedReadStatus() {

    if (selectedNotificationId === null) {

      return;
    }

    if (

      isNotificationRead(
        selectedNotificationId
      )

    ) {

      markAsUnread(
        selectedNotificationId
      );

      showToast(
        "Notification marked as unread."
      );

    } else {

      markAsRead(
        selectedNotificationId
      );

      refreshSelectedDetails();

      showToast(
        "Notification marked as read."
      );
    }
  }


/* ==========================================================
   MARK ALL AS READ
========================================================== */

  function markAllAsRead() {

    if (isLoading) return;

    readNotifications = [

      ...new Set([

        ...readNotifications,

        ...notifications.map(

          item => String(item.id)
        )
      ])
    ];

    saveReadNotifications();

    renderNotifications();

    refreshSelectedDetails();

    showToast(

      "All notifications marked as read."
    );
  }


/* ==========================================================
   FILTER CONTROLS
========================================================== */

  function initializeFilters() {

    const container =
      $("notificationFilters");

    container

      ?.querySelectorAll(
        ".notification-filter"
      )

      .forEach(button => {

        button.addEventListener(

          "click",

          () => {

            currentFilter =

              button.dataset.filter ||

              "all";

            visibleLimit = PAGE_SIZE;

            container

              .querySelectorAll(
                ".notification-filter"
              )

              .forEach(item => {

                const active =
                  item === button;

                item.classList.toggle(

                  "active",

                  active
                );

                item.setAttribute(

                  "aria-pressed",

                  String(active)
                );
              });

            renderNotifications();

            const list =
              $("announcementList");

            if (list) {

              list.scrollTop = 0;
            }
          }
        );
      });

    $("notificationSearch")

      ?.addEventListener(

        "input",

        () => {

          visibleLimit = PAGE_SIZE;

          renderNotifications();
        }
      );
  }


/* ==========================================================
   MOBILE NOTIFICATION DETAILS POPUP
========================================================== */

  function openMobileDetails() {

    if (window.innerWidth > 800) return;

    const panel =
      $("notificationDetailsPanel");

    const overlay =
      $("notificationDetailsOverlay");

    if (!panel || !overlay) return;

    panel.classList.add("open");

    overlay.classList.remove("hidden");

    document.body.classList.add(

      "notification-details-open"
    );

    panel.setAttribute(

      "role",

      "dialog"
    );

    panel.setAttribute(

      "aria-modal",

      "true"
    );

    panel.setAttribute(

      "aria-label",

      "Notification details"
    );

    $("closeNotificationDetailsBtn")

      ?.focus({

        preventScroll: true
      });
  }

  function closeMobileDetails(

    restoreFocus = true

  ) {

    const panel =
      $("notificationDetailsPanel");

    const overlay =
      $("notificationDetailsOverlay");

    panel?.classList.remove("open");

    overlay?.classList.add("hidden");

    document.body.classList.remove(

      "notification-details-open"
    );

    panel?.removeAttribute("role");

    panel?.removeAttribute("aria-modal");

    panel?.removeAttribute("aria-label");

    if (restoreFocus) {

      if (

        previousFocusedElement &&

        previousFocusedElement.isConnected

      ) {

        previousFocusedElement.focus({

          preventScroll: true
        });

      } else {

        const list =
          $("announcementList");

        const selectedCard = Array.from(

          list?.querySelectorAll(
            ".notification-card"
          ) || []

        ).find(card =>

          card.dataset.id === selectedNotificationId
        );

        (

          selectedCard ||

          list?.querySelector(".notification-card") ||

          $("notificationSearch")

        )?.focus({

          preventScroll: true
        });
      }
    }
  }


/* ==========================================================
   MOBILE SIDEBAR
========================================================== */

  function initializeMobileSidebar() {

    const sidebar =
      $("customerSidebar");

    const openButton =
      $("mobileMenuBtn");

    const closeButton =
      $("closeSidebarBtn");

    const overlay =
      $("sidebarOverlay");

    if (

      !sidebar ||

      !openButton ||

      !closeButton ||

      !overlay

    ) {

      return;
    }

    function setOpen(open) {

      const active =

        Boolean(open) &&

        window.innerWidth <= 800;

      document.body.classList.toggle(

        "sidebar-open",

        active
      );

      overlay.classList.toggle(

        "hidden",

        !active
      );

      openButton.setAttribute(

        "aria-expanded",

        String(active)
      );

      if (active) {

        closeButton.focus({

          preventScroll: true
        });
      }
    }

    openButton.addEventListener(

      "click",

      () => {

        setOpen(

          !document.body.classList.contains(
            "sidebar-open"
          )
        );
      }
    );

    closeButton.addEventListener(

      "click",

      () => {

        setOpen(false);

        openButton.focus();
      }
    );

    overlay.addEventListener(

      "click",

      () => {

        setOpen(false);

        openButton.focus();
      }
    );

    sidebar.querySelectorAll(".menu a")

      .forEach(link => {

        link.addEventListener(

          "click",

          () => setOpen(false)
        );
      });

    $("customerLogoutBtn")

      ?.addEventListener(

        "click",

        () => setOpen(false)
      );

    document.addEventListener(

      "keydown",

      event => {

        if (

          event.key === "Escape" &&

          document.body.classList.contains(
            "sidebar-open"
          )

        ) {

          setOpen(false);

          openButton.focus();
        }
      }
    );

    window.addEventListener(

      "resize",

      () => {

        if (window.innerWidth > 800) {

          setOpen(false);
        }
      }
    );
  }


/* ==========================================================
   TOAST NOTIFICATIONS
========================================================== */

  function showToast(

    message,

    type = "success"

  ) {

    document.querySelector(".jcn-toast")

      ?.remove();

    const toast =
      document.createElement("div");

    toast.className = "jcn-toast";

    toast.setAttribute(

      "role",

      type === "error"

        ? "alert"

        : "status"
    );

    const icon =
      document.createElement("i");

    icon.className =

      type === "error"

        ? "fa-solid fa-circle-exclamation"

        : "fa-solid fa-circle-check";

    icon.style.color =

      type === "error"

        ? "var(--danger)"

        : "var(--gold)";

    const text =
      document.createElement("span");

    text.textContent = message;

    toast.append(icon, text);

    document.body.appendChild(toast);

    requestAnimationFrame(() => {

      toast.classList.add("show");
    });

    setTimeout(() => {

      toast.classList.remove("show");

      setTimeout(

        () => toast.remove(),

        300
      );

    }, 2500);
  }


/* ==========================================================
   INITIALIZE NOTIFICATION CONTROLS
========================================================== */

  function initializeControls() {

    $("markAllReadBtn")

      ?.addEventListener(

        "click",

        markAllAsRead
      );

    $("markNotificationUnreadBtn")

      ?.addEventListener(

        "click",

        toggleSelectedReadStatus
      );

    $("refreshNotificationsBtn")

      ?.addEventListener(

        "click",

        () => loadNotifications()
      );

    $("retryNotificationsBtn")

      ?.addEventListener(

        "click",

        () => loadNotifications()
      );

    $("loadMoreNotificationsBtn")

      ?.addEventListener(

        "click",

        () => {

          visibleLimit += PAGE_SIZE;

          renderNotifications();
        }
      );

    $("closeNotificationDetailsBtn")

      ?.addEventListener(

        "click",

        () => closeMobileDetails()
      );

    $("notificationDetailsOverlay")

      ?.addEventListener(

        "click",

        () => closeMobileDetails()
      );

    document.addEventListener(

      "keydown",

      event => {

        const detailsOpen =

          document.body.classList.contains(

            "notification-details-open"
          );

        if (!detailsOpen) return;

        if (event.key === "Escape") {

          event.preventDefault();

          closeMobileDetails();

          return;
        }

        if (event.key === "Tab") {

          const panel =
            $("notificationDetailsPanel");

          const focusable = Array.from(

            panel.querySelectorAll(

              "button:not(:disabled), a[href]"

            )

          ).filter(element =>

            element.getClientRects().length > 0
          );

          if (!focusable.length) return;

          const first = focusable[0];

          const last =

            focusable[focusable.length - 1];

          if (

            event.shiftKey &&

            document.activeElement === first

          ) {

            event.preventDefault();

            last.focus();

          } else if (

            !event.shiftKey &&

            document.activeElement === last

          ) {

            event.preventDefault();

            first.focus();
          }
        }
      }
    );

    window.addEventListener(

      "resize",

      () => {

        if (window.innerWidth > 800) {

          closeMobileDetails(false);
        }
      }
    );
  }


/* ==========================================================
   BACKGROUND REFRESH

   No loading overlay for background requests.
========================================================== */

  function refreshBackgroundData() {

    if (document.hidden) return;

    if (!localStorage.getItem("customerToken")) {

      return;
    }

    updateCartCount();

    loadOrderCount();

    if (

      hasLoaded &&

      !hasError &&

      !isLoading

    ) {

      loadNotifications({

        silent: true
      });
    }
  }


/* ==========================================================
   STORAGE SYNCHRONIZATION
========================================================== */

  window.addEventListener(

    "storage",

    event => {

      if (

        event.key === getCartKey() ||

        event.key === null

      ) {

        updateCartCount();
      }

      if (

        event.key === notificationReadKey()

      ) {

        loadReadNotifications();

        renderNotifications();

        refreshSelectedDetails();
      }

      if (

        event.key === "customerToken" ||

        event.key === "customerUser" ||

        event.key === null

      ) {

        window.location.reload();
      }
    }
  );


/* ==========================================================
   CONNECTION RESTORED
========================================================== */

  window.addEventListener(

    "online",

    () => {

      if (!hasLoaded || hasError) {

        loadNotifications();

      } else {

        refreshBackgroundData();
      }
    }
  );


/* ==========================================================
   PAGE FOCUS
========================================================== */

  window.addEventListener(

    "focus",

    refreshBackgroundData
  );

  window.addEventListener(

    "pageshow",

    refreshBackgroundData
  );

  document.addEventListener(

    "visibilitychange",

    () => {

      if (!document.hidden) {

        refreshBackgroundData();
      }
    }
  );


/* ==========================================================
   NOTIFICATION CENTER INITIALIZATION
========================================================== */

  function initializeNotificationCenter() {

    if (!checkLogin()) return;

    loadReadNotifications();

    initializeMobileSidebar();

    initializeFilters();

    initializeControls();

    updateCartCount();

    loadOrderCount();

    loadNotifications();

    setInterval(

      refreshBackgroundData,

      30000
    );
  }

  if (document.readyState === "loading") {

    document.addEventListener(

      "DOMContentLoaded",

      initializeNotificationCenter
    );

  } else {

    initializeNotificationCenter();
  }

})();
