(function (root, factory) {

  "use strict";

  const api = factory(root);

  if (typeof module === "object" && module.exports) {

    module.exports = api;

  } else {

    root.JCNSupportPortal = api;

    const role =
      root.document.currentScript?.dataset.jcnRole;

    if (role) {

      api.installNavigation(role);
    }
  }

})(globalThis, function (root) {

  "use strict";

  const PAGES = Object.freeze({

    admin: "/admin/html/admin-dashboard.html",

    cashier: "/Cashier/html/cashier-dashboard.html",

    inventory_staff: "/Inventory/html/inventory-product.html",

    graphic_designer:
      "/graphic-designer/html/designer-dashboard.html"
  });

  const DASHBOARD =
    "/shared/jcn-smart-support-staff.html";

  const SETTINGS =
    "/shared/jcn-smart-support-settings.html";

  const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function localPreview(location) {

    return Boolean(

      location &&

      ["http:", "https:"].includes(location.protocol) &&

      ((["localhost", "127.0.0.1"].includes(location.hostname) &&
        ["5000", "5500"].includes(location.port)) ||
       (location.protocol === "https:" &&
        !["localhost", "127.0.0.1"].includes(location.hostname) &&
        ["", "443"].includes(location.port))) &&

      new URLSearchParams(location.search)
        .get("jcnSmartSupport") === "1"
    );
  }

  // Unverified JWT decoding is used only for
  // navigation hints and local session selection.
  // Server authentication remains authoritative.

  function claims(token) {

    try {

      if (typeof token !== "string") {
        return null;
      }

      const parts = token.split(".");

      if (parts.length !== 3) {
        return null;
      }

      const base64 = parts[1]
        .replace(/-/g, "+")
        .replace(/_/g, "/");

      const padded = base64.padEnd(
        Math.ceil(base64.length / 4) * 4,
        "="
      );

      const result = JSON.parse(
        root.atob(padded)
      );

      if (
        !result ||
        !Object.hasOwn(PAGES, result.role) ||
        typeof result.presence_session_id !== "string" ||
        !UUID.test(result.presence_session_id) ||
        !Number.isFinite(result.exp) ||
        result.exp <= Date.now() / 1000
      ) {

        return null;
      }

      return result;

    } catch {

      return null;
    }
  }

  function readSession(storage, portal, expectedRole = null) {

    try {

      if (!["admin", "staff"].includes(portal)) {
        return null;
      }

      const admin = storage.getItem("adminToken");
      const staff = storage.getItem("staffToken");

      // Never silently select between two
      // conflicting management accounts.

      if (admin && staff && admin !== staff) {
        return null;
      }

      const token =
        portal === "admin" ? admin : staff;

      const decoded = claims(token);

      if (!decoded) return null;

      if (
        portal === "admin" &&
        decoded.role !== "admin"
      ) {
        return null;
      }

      if (
        portal === "staff" &&
        decoded.role === "admin"
      ) {
        return null;
      }

      if (
        expectedRole &&
        decoded.role !== expectedRole
      ) {
        return null;
      }

      return {

        token,

        role: decoded.role
      };

    } catch {

      return null;
    }
  }

  function links(role) {

    if (!Object.hasOwn(PAGES, role)) {
      throw new TypeError("Unsupported management role.");
    }

    const portal =
      role === "admin" ? "admin" : "staff";

    return {

      dashboard:

        DASHBOARD +
        "?jcnSmartSupport=1&portal=" +
        portal,

      settings:

        role === "admin"
          ? SETTINGS + "?jcnSmartSupport=1"
          : null,

      back:

        PAGES[role] + "?jcnSmartSupport=1"
    };
  }

  function addLink(doc, container, title, href) {

    const anchor = doc.createElement("a");

    anchor.textContent = title;
    anchor.href = href;

    anchor.style.display = "block";
    anchor.style.padding = "10px 12px";
    anchor.style.color = "#d4af37";
    anchor.style.textDecoration = "none";

    container.append(anchor);

    return anchor;
  }

  function installNavigation(role, options = {}) {

    const {

      doc = root.document,

      location = root.location,

      storage = root.localStorage

    } = options;

    // Staff dashboard links must also work without a preview query.
    // This only controls navigation; the support server verifies the session.
    const staticLink = role !== "admin" && doc?.getElementById("jcnStaffSupportLink");
    if (staticLink) {
      const local = Boolean(location &&
        ["http:", "https:"].includes(location.protocol) &&
        ((["localhost", "127.0.0.1"].includes(location.hostname) &&
          ["5000", "5500"].includes(location.port)) ||
         (location.protocol === "https:" &&
          !["localhost", "127.0.0.1"].includes(location.hostname) &&
          ["", "443"].includes(location.port))));
      staticLink.style.display = local ? "" : "none";
      return local;
    }

    if (
      !Object.hasOwn(PAGES, role) ||
      !localPreview(location) ||
      !doc?.body ||
      doc.getElementById("jcnSupportPortalLinks")
    ) {
      return false;
    }

    const session = readSession(

      storage,

      role === "admin" ? "admin" : "staff",

      role
    );

    if (!session) return false;

    const urls = links(role);

    const nav = doc.createElement("nav");

    nav.id = "jcnSupportPortalLinks";

    nav.setAttribute(
      "aria-label",
      "Smart Support navigation"
    );

    nav.style.margin = "8px";
    nav.style.border = "1px solid #79642d";
    nav.style.borderRadius = "8px";
    nav.style.background = "#202020";

    addLink(
      doc,
      nav,
      "Smart Support",
      urls.dashboard
    );

    if (urls.settings) {

      addLink(
        doc,
        nav,
        "Support Settings",
        urls.settings
      );
    }

    // Sidebar placement when available.
    // Otherwise use a dedicated navigation strip.

    const sidebar = doc.querySelector(
      ".sidebar, #sidebar, aside"
    );

    if (sidebar) {

      sidebar.append(nav);

    } else {

      doc.body.prepend(nav);
    }

    return true;
  }

  return Object.freeze({

    localPreview,

    readSession,

    links,

    installNavigation
  });

});
