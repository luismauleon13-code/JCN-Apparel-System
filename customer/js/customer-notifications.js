/* ==========================================================
   JCN APPAREL PRINTING SERVICES
   CUSTOMER NOTIFICATION CENTER
   CENTRALIZED DATABASE INTEGRATION
========================================================== */

(() => {

  const isLocal = ["localhost", "127.0.0.1"]
    .includes(window.location.hostname);

  const API_URL =
    isLocal && window.location.port === "5500"
      ? (window.location.origin + "")
      : "";

  const $ = id => document.getElementById(id);

  const PAGE_SIZE = 15;

  let notifications = [];

  let selectedNotificationId = null;
  let currentFilter = "all";
  let visibleLimit = PAGE_SIZE;

  let isLoading = false;
  let hasLoaded = false;
  let hasError = false;

  let readMutationBusy = false;
  let readRevision = 0;

  let badgeLoading = false;
  let previousFocusedElement = null;


  /* =====================================================
     CUSTOMER SESSION
  ===================================================== */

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

  function sameSession(id, token) {

    return String(getCustomer().id) === id &&
      localStorage.getItem("customerToken") === token;

  }


  /* =====================================================
     NOTIFICATION DATABASE STATE
  ===================================================== */

  function isNotificationRead(id) {

    return notifications.find(
      item => item.id === String(id)
    )?.is_read === true;

  }

  function notificationRequest(path = "", options = {}) {

    const token =
      localStorage.getItem("customerToken");

    if (!token) {

      throw new Error("Please sign in again.");

    }

    return requestAPI(
      `/api/customer/notifications${path}`,
      {
        ...options,

        headers: {
          ...options.headers,

          Authorization: `Bearer ${token}`
        }
      }
    );
  }


  /* =====================================================
     CUSTOMER CART STORAGE
  ===================================================== */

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


  /* =====================================================
     NOTIFICATION CATEGORY CONFIGURATION
  ===================================================== */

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
    },

    inventory: {
      label: "Inventory",
      icon: "fa-solid fa-boxes-stacked"
    },

    system: {
      label: "System",
      icon: "fa-solid fa-circle-info"
    }

  };


  /* =====================================================
     GENERAL HELPERS
  ===================================================== */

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


  /* =====================================================
     PHILIPPINE TIMEZONE SYSTEM
  ===================================================== */

  function parseNotificationDate(value) {

    if (!value) return null;

    if (value instanceof Date) {

      return Number.isNaN(value.getTime())
        ? null
        : value;
    }

    let timestamp = String(value)
      .trim()
      .replace(" ", "T");

    // Handle timezone offsets such as +00.

    if (
      timestamp.includes("T") &&
      /[+-]\d{2}$/.test(timestamp)
    ) {

      timestamp += ":00";

    }

    const hasTimezone =
      /(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp);

    // Legacy timestamps without timezone are UTC.

    if (!hasTimezone && timestamp.includes("T")) {

      timestamp += "Z";

    }

    if (window.JCNTime?.parse) {

      return window.JCNTime.parse(timestamp);

    }

    const date = new Date(timestamp);

    return Number.isNaN(date.getTime())
      ? null
      : date;

  }


  /* =====================================================
     FORMAT PHILIPPINE DATE
  ===================================================== */

  function formatDate(value) {

    const date = parseNotificationDate(value);

    if (!date) return "Date unavailable";

    return new Intl.DateTimeFormat("en-PH", {

      timeZone: "Asia/Manila",

      year: "numeric",

      month: "short",

      day: "numeric",

      hour: "numeric",

      minute: "2-digit",

      hour12: true

    }).format(date);

  }


  /* =====================================================
     RELATIVE NOTIFICATION TIME
  ===================================================== */

  function formatRelativeTime(value) {

    const date = parseNotificationDate(value);

    if (!date) return "Date unavailable";

    const difference =
      Date.now() - date.getTime();

    if (difference < -60000) {

      return formatDate(date);

    }

    const seconds = Math.max(

      0,

      Math.floor(difference / 1000)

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

    return formatDate(date);

  }


  /* =====================================================
     API REQUEST HELPER
  ===================================================== */

  async function requestAPI(endpoint, options = {}) {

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

      if (response.status === 401) {

        localStorage.removeItem("customerToken");

        localStorage.removeItem("customerUser");

        window.location.replace("user-login.html");

        throw new Error(
          "Your session has expired. Please sign in again."
        );

      }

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

      if (navigator.onLine === false) {

        throw new Error(

          "You are offline. Check your internet connection."

        );

      }

      throw error;

    } finally {

      clearTimeout(timeout);

    }
  }


  /* =====================================================
     SIMPLE DOT LOADING SYSTEM
  ===================================================== */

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


  /* =====================================================
     NORMALIZE DATABASE NOTIFICATION
  ===================================================== */

  function normalizeNotification(item) {

    const category = Object.prototype.hasOwnProperty.call(

      CATEGORY_CONFIG,

      item.category

    )

      ? item.category

      : "system";

    return {

      id: String(item.id),

      category,

      event_type:
        item.event_type || null,

      title:
        String(item.title || "JCN Notification"),

      message:
        String(item.message || ""),

      created_at:
        item.created_at || null,

      reference_id:
        item.reference_id || null,

      reference_type:
        item.reference_type || null,

      status:
        item.status || "info",

      action_url:
        item.action_url || null,

      action_label:
        item.action_label || null,

      is_read:
        item.is_read === true,

      read_at:
        item.read_at || null

    };

  }


  /* =====================================================
     LOAD CENTRALIZED NOTIFICATIONS
  ===================================================== */

  async function loadNotifications({

    silent = false

  } = {}) {

    if (

      isLoading ||

      readMutationBusy ||

      !checkLogin()

    ) {

      return;

    }

    const accountId =
      String(getCustomer().id);

    const token =
      localStorage.getItem("customerToken");

    const revision = readRevision;

    setLoading(true, silent);

    try {

      const records = new Map();

      const limit = 100;

      let offset = 0;

      /* LOAD DATABASE NOTIFICATION PAGES */

      while (true) {

        const data = await notificationRequest(

          `?limit=${limit}&offset=${offset}`

        );

        if (!sameSession(accountId, token)) {

          return;

        }

        if (!Array.isArray(data.notifications)) {

          throw new Error(

            "Invalid notification response."

          );

        }

        const page = data.notifications;

        page.forEach(item => {

          if (item && item.id != null) {

            records.set(

              String(item.id),

              normalizeNotification(item)

            );

          }

        });

        offset += page.length;

        if (

          page.length < limit ||

          offset >= Number(data.total)

        ) {

          break;

        }

      }

      /* AVOID OVERWRITING UPDATED READ STATUS */

      if (

        !sameSession(accountId, token) ||

        revision !== readRevision

      ) {

        return;

      }

      notifications = Array.from(records.values())

        .sort((a, b) => {

          const dateA =
            parseNotificationDate(a.created_at);

          const dateB =
            parseNotificationDate(b.created_at);

          return (

            (dateB?.getTime() || 0) -

            (dateA?.getTime() || 0)

          );

        });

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


  /* =====================================================
     CONNECTION ERROR
  ===================================================== */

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

    errorPanel?.classList.remove("hidden");

  }


  /* =====================================================
     SIDEBAR COUNT BADGES
  ===================================================== */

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


  /* =====================================================
     UPDATE NOTIFICATION COUNTS
  ===================================================== */

  function updateNotificationCounts() {

    const unread = notifications.filter(

      item => item.is_read !== true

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

        isLoading ||

        readMutationBusy;

    }

    const readButton =
      $("markNotificationUnreadBtn");

    if (readButton) {

      readButton.disabled =
        readMutationBusy || isLoading;

    }

  }


  /* =====================================================
     UPDATE CART COUNT
  ===================================================== */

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


  /* =====================================================
     ACTIVE ORDER COUNT
  ===================================================== */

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

        !sameSession(

          String(customer.id),

          token

        )

      ) {

        return;

      }

      const orders = Array.isArray(data.orders)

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


  /* =====================================================
     FILTER NOTIFICATIONS
  ===================================================== */

  function getFilteredNotifications() {

    const search = String(

      $("notificationSearch")?.value || ""

    ).trim().toLowerCase();

    return notifications.filter(item => {

      let matchesCategory = true;

      if (currentFilter === "unread") {

        matchesCategory =
          item.is_read !== true;

      } else if (currentFilter !== "all") {

        matchesCategory =

          item.category === currentFilter;

      }

      const searchText = [

        item.title,

        item.message,

        item.category,

        item.event_type,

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


  /* =====================================================
     RENDER NOTIFICATIONS
  ===================================================== */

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
        item.is_read === true;

      const selected =

        String(item.id) ===

        String(selectedNotificationId);

      const config =

        CATEGORY_CONFIG[item.category] ||

        CATEGORY_CONFIG.system;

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

        list.querySelectorAll(".notification-card")

      ).find(card =>

        card.dataset.id === focusedNotificationId

      );

      focusedCard?.focus({

        preventScroll: true

      });

    }


    /* LOAD MORE */

    $("notificationPagination")
      ?.classList.toggle(

        "hidden",

        filtered.length <= visibleLimit

      );

  }


  /* =====================================================
     OPEN NOTIFICATION
  ===================================================== */

  async function openNotification(id) {

    const notification = notifications.find(

      item =>

        String(item.id) === String(id)

    );

    if (!notification) return;

    previousFocusedElement =
      document.activeElement;

    selectedNotificationId =
      String(notification.id);

    renderNotifications();

    renderNotificationDetails(notification);

    openMobileDetails();

    if (!notification.is_read) {

      await markAsRead(notification.id);

    }

  }


  /* =====================================================
     RENDER NOTIFICATION DETAILS
  ===================================================== */

  function renderNotificationDetails(item) {

    const details =
      $("announcementDetails");

    if (!details) return;

    const config =

      CATEGORY_CONFIG[item.category] ||

      CATEGORY_CONFIG.system;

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

    const unreadButton =
      $("markNotificationUnreadBtn");

    if (unreadButton) {

      unreadButton.innerHTML =

        item.is_read === true

          ? `

            <i class="fa-regular fa-envelope"></i>

            Mark as Unread

          `

          : `

            <i class="fa-solid fa-check"></i>

            Mark as Read

          `;

      unreadButton.disabled =

        readMutationBusy || isLoading;

    }

    updateNotificationAction(item);

    void renderApprovedDesignDetails(item, details);

  }


  /* =====================================================
     SAFE NOTIFICATION ACTION LINKS
  ===================================================== */

  async function renderApprovedDesignDetails(item, details) {

    if (
      item.event_type !== "design_finalized" ||
      item.reference_type !== "graphic_design_request" ||
      !/^[0-9a-f-]{36}$/i.test(String(item.reference_id || ""))
    ) {
      return;
    }

    const host = details.querySelector(".detail-message");
    const token = localStorage.getItem("customerToken");

    if (!host || !token) return;

    const panel = document.createElement("div");

    panel.style.cssText =
      "margin-top:24px;padding-top:18px;" +
      "border-top:1px solid rgba(212,175,55,.25);";

    host.appendChild(panel);

    panel.textContent = "Loading approved design...";

    try {

      const result = await requestAPI(
        "/api/customer/studio-v2/reviews?review_id=" +
          encodeURIComponent(item.reference_id),
        {
          method: "GET",
          headers: {
            Authorization: "Bearer " + token
          }
        }
      );

      if (
        !panel.isConnected ||
        String(selectedNotificationId) !== String(item.id) ||
        localStorage.getItem("customerToken") !== token
      ) {
        return;
      }

      const review = result.review;

      if (
        !review ||
        review.id !== item.reference_id ||
        review.approved !== true ||
        review.status !== "Approved"
      ) {
        panel.textContent =
          "This design is no longer available for approved checkout.";
        return;
      }

      panel.replaceChildren();

      const heading = document.createElement("h4");

      heading.textContent = "Graphic Designer's Comment";
      heading.style.color = "#d4af37";

      const comment = document.createElement("p");

      comment.textContent =
        review.designer_notes || "No additional comments.";

      comment.style.cssText =
        "white-space:pre-wrap;overflow-wrap:anywhere;" +
        "padding:12px;border-radius:8px;" +
        "background:rgba(128,128,128,.10);";

      const approved = document.createElement("p");

      approved.textContent = "Approval Status: Approved";
      approved.style.color = "#86c98b";

      const subtotal = Number(review.approval?.subtotal);

      panel.append(heading, comment, approved);

      if (Number.isFinite(subtotal) && subtotal >= 0) {

        const amount = document.createElement("p");

        amount.textContent =
          "Approved Amount: " +
          subtotal.toLocaleString("en-PH", {
            style: "currency",
            currency: "PHP"
          }) + " (before shipping)";

        panel.appendChild(amount);
      }

      const back = document.createElement("a");

      back.className = "primary-btn";
      back.textContent = "Back to Design";

      back.style.cssText =
        "display:flex;justify-content:center;" +
        "width:100%;margin-top:18px;";

      const destination = new URL(
        "jcn-customize-v2-phase1.html",
        window.location.href
      );

      destination.searchParams.set("review_id", review.id);

      back.href = destination.href;

      panel.appendChild(back);

    } catch (error) {

      if (panel.isConnected) {
        panel.textContent =
          "Approved design details could not be loaded.";
      }
    }
  }

  function getSafeActionURL(value) {

    if (!value) return null;

    try {

      const url = new URL(

        value,

        window.location.href

      );

      if (

        url.protocol !== "http:" &&

        url.protocol !== "https:"

      ) {

        return null;

      }

      const allowedPages = new Set([

        "customer-orders.html",

        "jcn-customize-v2-phase1.html",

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

      );

      if (

        url.origin === window.location.origin &&

        url.pathname ===
          `${customerDirectory.pathname}${page}`

      ) {

        return url.href;

      }

      // Convert known production customer links
      // to local links during development.

      if (

        isLocal &&

        url.origin ===
          "https://jcn-apparel-system.vercel.app" &&

        url.pathname === `/customer/html/${page}`

      ) {

        const localURL = new URL(

          page,

          customerDirectory

        );

        localURL.search = url.search;

        localURL.hash = url.hash;

        return localURL.href;

      }

      return null;

    } catch {

      return null;

    }

  }


  /* =====================================================
     RELATED NOTIFICATION ACTION
  ===================================================== */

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

    // Avoid showing a redundant link that opens
    // the same Notification Center page.

    const destination = new URL(safeURL);

    if (

      destination.pathname ===
        window.location.pathname &&

      !destination.search &&

      !destination.hash

    ) {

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


  /* =====================================================
     REFRESH SELECTED NOTIFICATION
  ===================================================== */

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


  /* =====================================================
     CLEAR DETAILS PANEL
  ===================================================== */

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


  /* =====================================================
     UPDATE DATABASE READ STATUS
  ===================================================== */

  async function setNotificationReadStatus(id, isRead) {

    if (readMutationBusy || isLoading) {

      return false;

    }

    const item = notifications.find(

      notification =>

        notification.id === String(id)

    );

    if (!item) return false;

    if (item.is_read === isRead) {

      return true;

    }

    const accountId =
      String(getCustomer().id);

    const token =
      localStorage.getItem("customerToken");

    readMutationBusy = true;

    readRevision++;

    updateNotificationCounts();

    try {

      const action =

        isRead ? "read" : "unread";

      const data = await notificationRequest(

        `/${encodeURIComponent(id)}/${action}`,

        {

          method: "PATCH"

        }

      );

      if (!sameSession(accountId, token)) {

        return false;

      }

      if (

        !data.notification ||

        data.notification.is_read !== isRead

      ) {

        throw new Error(

          "The server did not confirm the read status."

        );

      }

      item.is_read =
        data.notification.is_read === true;

      item.read_at =
        data.notification.read_at || null;

      return true;

    } catch (error) {

      console.error(

        "NOTIFICATION READ UPDATE ERROR:",

        error.message

      );

      showToast(

        error.message ||

        "Unable to update notification.",

        "error"

      );

      return false;

    } finally {

      readMutationBusy = false;

      readRevision++;

      if (sameSession(accountId, token)) {

        renderNotifications();

        refreshSelectedDetails();

        updateNotificationCounts();

      }

    }

  }


  /* =====================================================
     MARK AS READ
  ===================================================== */

  async function markAsRead(id) {

    return setNotificationReadStatus(

      id,

      true

    );

  }


  /* =====================================================
     MARK AS UNREAD
  ===================================================== */

  async function markAsUnread(id) {

    return setNotificationReadStatus(

      id,

      false

    );

  }


  /* =====================================================
     TOGGLE SELECTED READ STATUS
  ===================================================== */

  async function toggleSelectedReadStatus() {

    if (

      selectedNotificationId === null ||

      readMutationBusy ||

      isLoading

    ) {

      return;

    }

    const id =
      selectedNotificationId;

    const currentlyRead =
      isNotificationRead(id);

    const success = currentlyRead

      ? await markAsUnread(id)

      : await markAsRead(id);

    if (success) {

      showToast(

        currentlyRead

          ? "Notification marked as unread."

          : "Notification marked as read."

      );

    }

  }


  /* =====================================================
     MARK ALL NOTIFICATIONS AS READ
  ===================================================== */

  async function markAllAsRead() {

    if (isLoading || readMutationBusy) {

      return;

    }

    const accountId =
      String(getCustomer().id);

    const token =
      localStorage.getItem("customerToken");

    readMutationBusy = true;

    readRevision++;

    updateNotificationCounts();

    try {

      await notificationRequest(

        "/read-all",

        {

          method: "PATCH"

        }

      );

      if (!sameSession(accountId, token)) {

        return;

      }

      const now =
        new Date().toISOString();

      notifications.forEach(item => {

        if (!item.is_read) {

          item.is_read = true;

          item.read_at = now;

        }

      });

      showToast(

        "All notifications marked as read."

      );

    } catch (error) {

      console.error(

        "MARK ALL READ ERROR:",

        error.message

      );

      showToast(

        error.message ||

        "Unable to update notifications.",

        "error"

      );

    } finally {

      readMutationBusy = false;

      readRevision++;

      if (sameSession(accountId, token)) {

        renderNotifications();

        refreshSelectedDetails();

        updateNotificationCounts();

        loadNotifications({

          silent: true

        });

      }

    }

  }


  /* =====================================================
     FILTER CONTROLS
  ===================================================== */

  function initializeFilters() {

    const container =
      $("notificationFilters");

    container

      ?.querySelectorAll(".notification-filter")

      .forEach(button => {

        button.addEventListener(

          "click",

          () => {

            currentFilter =

              button.dataset.filter ||

              "all";

            visibleLimit = PAGE_SIZE;

            container

              .querySelectorAll(".notification-filter")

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


  /* =====================================================
     MOBILE NOTIFICATION DETAILS
  ===================================================== */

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


  /* =====================================================
     CLOSE MOBILE DETAILS
  ===================================================== */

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

    if (!restoreFocus) return;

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


  /* =====================================================
     MOBILE SIDEBAR
  ===================================================== */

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


  /* =====================================================
     TOAST NOTIFICATIONS
  ===================================================== */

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


  /* =====================================================
     INITIALIZE NOTIFICATION CONTROLS
  ===================================================== */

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

          if (!panel) return;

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


  /* =====================================================
     AUTOMATIC BACKGROUND REFRESH
  ===================================================== */

  function refreshBackgroundData() {

    if (document.hidden) return;

    if (!localStorage.getItem("customerToken")) {

      return;

    }

    updateCartCount();

    loadOrderCount();

    if (

      !isLoading &&

      !readMutationBusy

    ) {

      loadNotifications({

        silent: hasLoaded && !hasError

      });

    }

  }


  /* =====================================================
     STORAGE SYNCHRONIZATION
  ===================================================== */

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

        event.key === "customerToken" ||

        event.key === "customerUser" ||

        event.key === null

      ) {

        window.location.reload();

      }

    }

  );


  /* =====================================================
     CONNECTION RESTORED
  ===================================================== */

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


  /* =====================================================
     PAGE FOCUS REFRESH
  ===================================================== */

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


  /* =====================================================
     NOTIFICATION CENTER INITIALIZATION
  ===================================================== */

  function initializeNotificationCenter() {

    if (!checkLogin()) return;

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


  /* =====================================================
     DOM READY
  ===================================================== */

  if (document.readyState === "loading") {

    document.addEventListener(

      "DOMContentLoaded",

      initializeNotificationCenter,

      {

        once: true

      }

    );

  } else {

    initializeNotificationCenter();

  }

})();