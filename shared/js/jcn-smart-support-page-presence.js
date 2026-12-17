(function (root, factory) {

  "use strict";

  const api = factory(root);

  if (typeof module === "object" && module.exports) {

    module.exports = api;

  } else {

    root.JCNSupportPagePresence = api;

    const view =
      root.document.currentScript?.dataset.jcnView;

    if (view) {

      api.mountPage(view);
    }
  }

})(globalThis, function (root) {

  "use strict";

  function createPresence(options = {}) {

    const {

      readToken,

      fetchImpl = root.fetch?.bind(root),

      onReady = () => {},

      onEnd = () => {},

      onStatus = () => {},

      intervalMs = 30000

    } = options;

    if (
      typeof readToken !== "function" ||
      typeof fetchImpl !== "function" ||
      typeof onReady !== "function" ||
      typeof onEnd !== "function" ||
      typeof onStatus !== "function" ||
      !Number.isInteger(intervalMs) ||
      intervalMs < 1000 ||
      intervalMs > 30000
    ) {
      throw new TypeError("Invalid presence configuration.");
    }

    const token = readToken();

    if (typeof token !== "string" || !token.trim()) {
      throw new Error("SESSION_REQUIRED");
    }

    let running = false;
    let ended = false;
    let ready = false;

    let timer = null;
    let active = null;

    function status(code) {
      try {
        onStatus(code);
      } catch {}
    }

    function end(reason = "STOPPED") {

      if (ended) return;

      ended = true;
      running = false;

      if (timer !== null) {

        root.clearTimeout(timer);
        timer = null;
      }

      active?.abort();

      try {
        onEnd(reason);
      } catch {}
    }

    function checkSession() {

      if (ended) return false;

      let current;

      try {
        current = readToken();
      } catch {
        current = null;
      }

      if (current !== token) {

        end("SESSION_CHANGED");

        return false;
      }

      return true;
    }

    function schedule() {

      if (
        !running ||
        ended ||
        timer !== null
      ) {
        return;
      }

      timer = root.setTimeout(() => {

        timer = null;

        void tick();

      }, intervalMs);
    }

    async function tick() {

      if (
        !running ||
        ended ||
        active ||
        !checkSession()
      ) {
        return false;
      }

      const controller = new AbortController();

      active = controller;

      const timeout = root.setTimeout(
        () => controller.abort(),
        10000
      );

      try {

        const response = await fetchImpl(

          "/api/staff/heartbeat",

          {

            method: "POST",

            cache: "no-store",

            credentials: "same-origin",

            redirect: "error",

            signal: controller.signal,

            headers: {

              Authorization: "Bearer " + token,

              Accept: "application/json"
            }
          }
        );

        if (
          !checkSession() ||
          controller.signal.aborted
        ) {
          return false;
        }

        if ([401, 403, 409].includes(response.status)) {

          end("SESSION_REQUIRED");

          return false;
        }

        if (!response.ok) {

          status("RECONNECTING");

          return false;
        }

        const data = await response.json();

        if (
          !checkSession() ||
          controller.signal.aborted
        ) {
          return false;
        }

        if (data?.success !== true) {

          status("RECONNECTING");

          return false;
        }

        if (!ready) {

          try {

            onReady();

            ready = true;

          } catch {

            end("INITIALIZATION_FAILED");

            return false;
          }
        }

        status("ONLINE");

        return true;

      } catch {

        if (!ended && checkSession()) {

          status("RECONNECTING");
        }

        return false;

      } finally {

        root.clearTimeout(timeout);

        if (active === controller) {
          active = null;
        }

        schedule();
      }
    }

    async function start() {

      if (
        running ||
        ended ||
        !checkSession()
      ) {
        return false;
      }

      running = true;

      status("CONNECTING");

      return tick();
    }

    function snapshot() {

      return {

        running,

        ready,

        ended
      };
    }

    return Object.freeze({

      start,

      stop: end,

      checkSession,

      snapshot
    });
  }

  function mountPage(view) {

    const doc = root.document;

    const portalApi = root.JCNSupportPortal;

    const host = doc.getElementById(
      view === "settings"
        ? "settings"
        : "support"
    );

    if (!host || !portalApi) return;

    if (!["staff", "settings"].includes(view)) {
      return;
    }

    const query = new URLSearchParams(
      root.location.search
    );

    const portal =
      view === "settings"
        ? "admin"
        : query.get("portal");

    if (!portalApi.localPreview(root.location)) {

      host.textContent =
        "Smart Support is unavailable at this address.";

      return;
    }

    const session = portalApi.readSession(
      root.localStorage,
      portal
    );

    if (!session) {

      host.textContent =
        "A valid management presence session is required. Sign in again.";

      return;
    }

    const urls = portalApi.links(session.role);

    const nav = doc.createElement("nav");

    nav.style.display = "flex";
    nav.style.flexWrap = "wrap";
    nav.style.gap = "16px";
    nav.style.marginBottom = "18px";

    function addLink(text, href) {

      const a = doc.createElement("a");

      a.textContent = text;
      a.href = href;
      a.style.color = "#d4af37";

      nav.append(a);
    }

    addLink(
      "Return to Management Dashboard",
      urls.back
    );

    if (view === "staff" && urls.settings) {

      addLink(
        "Support Settings",
        urls.settings
      );
    }

    const status = doc.createElement("p");

    status.setAttribute("role", "status");
    status.style.color = "#d4af37";

    if (view === "staff" && session.role !== "admin") {
      const roles = {
        cashier: { title: "Cashier", items: [
          ["/Cashier/html/cashier-dashboard.html", "wallet", "Orders & Payments"],
          ["/Cashier/html/cashier-dashboard.html?view=records", "receipt", "Payment Records"]
        ] },
        inventory_staff: { title: "Inventory Staff", items: [
          ["/Inventory/html/inventory-product.html", "shirt", "Manage Products"],
          ["/Inventory/html/order-preparation.html", "box-open", "Order Preparation"],
          ["/Inventory/html/stock-history.html", "clock-rotate-left", "Stock History"]
        ] },
        graphic_designer: { title: "Graphic Designer", items: [
          ["/graphic-designer/html/designer-dashboard.html", "palette", "Design Requests"]
        ] }
      };
      const config = roles[session.role];
      const make = (tag, cls, text) => {
        const node = doc.createElement(tag);
        if (cls) node.className = cls;
        if (text) node.textContent = text;
        return node;
      };
      const sidebar = make("aside", "jcn-unified-sidebar");
      const brand = make("a", "jcn-unified-brand");
      brand.href = urls.back;
      const name = make("span");
      name.append(make("strong", "", "JCN Apparel"), make("small", "", config.title));
      brand.append(make("span", "jcn-unified-logo", "JCN"), name);
      const menu = make("nav", "jcn-unified-nav");
      menu.setAttribute("aria-label", config.title + " menu");
      function item(href, icon, label, active = false) {
        const a = make("a", active ? "active" : "");
        a.href = href;
        if (active) a.setAttribute("aria-current", "page");
        const i = make("i", "fa-solid fa-" + icon);
        i.setAttribute("aria-hidden", "true");
        a.append(i, make("span", "", label));
        menu.append(a);
      }
      menu.append(make("div", "jcn-admin-nav-heading", "Operations"));
      for (const entry of config.items) item(...entry);
      menu.append(make("div", "jcn-admin-nav-heading", "Customer support"));
      item(urls.dashboard, "headset", "Smart Support", true);
      const logout = make("button", "jcn-unified-logout");
      logout.type = "button";
      logout.append(make("i", "fa-solid fa-right-from-bracket"), make("span", "", "Logout"));
      logout.addEventListener("click", async () => {
        if (!await root.JCNManagementDialogs.confirm("Are you sure you want to logout?", {title:"Logout confirmation", confirmText:"Yes, Logout"})) return;
        const current = portalApi.readSession(root.localStorage, "staff", session.role);
        if (current?.token !== session.token) {
          root.location.replace("/admin/html/admin-login.html");
          return;
        }
        logout.disabled = true;
        presence.stop("LOGOUT");
        const controller = new AbortController();
        const timeout = root.setTimeout(() => controller.abort(), 5000);
        let confirmed = false;
        try {
          const response = await root.fetch("/api/staff/logout", {
            method: "POST", cache: "no-store", credentials: "same-origin",
            keepalive: true, signal: controller.signal,
            headers: { Accept: "application/json", Authorization: "Bearer " + session.token }
          });
          confirmed = response.ok && (await response.json())?.success === true;
        } catch {} finally { root.clearTimeout(timeout); }
        if (root.localStorage.getItem("staffToken") === session.token && !root.localStorage.getItem("adminToken")) {
          root.localStorage.removeItem("staffToken");
          root.localStorage.removeItem("staffUser");
        }
        if (!confirmed) await root.JCNManagementDialogs.alert("Server logout could not be confirmed. Presence will expire automatically.", {title:"Connection notice"});
        root.location.replace("/admin/html/admin-login.html");
      });
      sidebar.append(brand, make("p", "jcn-unified-label", "Staff workspace"), menu, logout);
      doc.body.prepend(sidebar);
      doc.body.classList.add("jcn-unified-fixed", "jcn-unified-support");
      host.before(status);
    } else {
      host.before(nav, status);
    }

    function readToken() {

      const current = portalApi.readSession(

        root.localStorage,

        portal,

        session.role
      );

      return current?.token ?? null;
    }

    let mounted = null;
    let recovering = false;
    let recoveryAttempts = 0;
    // JCN STAFF RECONNECT V2
    const reconnectButton = view === "staff" ? doc.createElement("button") : null;
    if (reconnectButton) {
      reconnectButton.type = "button";
      reconnectButton.className = "ss-button";
      reconnectButton.textContent = "Reconnect Support";
      reconnectButton.style.margin = "0 0 12px";
      status.after(reconnectButton);
      reconnectButton.addEventListener("click", () => void recoverStaffSession(true));
    }

    async function recoverStaffSession(manual = false) {
      if (view !== "staff" || recovering) return;
      // Never restore a signed-out or changed management account.
      const presenceState = presence.snapshot();
      if (presenceState.ended || !presenceState.ready || readToken() !== session.token) {
        if (manual) status.textContent = "Management session not valid. Sign in again.";
        return;
      }
      const state = mounted?.recoveryState?.() || { disposed: true, error: "MOUNT_MISSING", busy: false };
      if (!state.disposed && state.ready) recoveryAttempts = 0;
      if (!manual && !state.disposed) return;
      if (state.busy) {
        if (manual) status.textContent = "Support is processing. Try Reconnect Support again.";
        return;
      }
      if (!manual && recoveryAttempts >= 2) {
        status.textContent = "Support disconnected. Use Reconnect Support.";
        return;
      }
      recovering = true;
      recoveryAttempts++;
      if (reconnectButton) reconnectButton.disabled = true;
      const previousMount = mounted;
      const token = session.token;
      status.textContent = "Verifying support connection...";
      try {
        const endpoints = ["/api/staff/support/availability", "/api/staff/support/inbox?limit=50"];
        const results = await Promise.all(endpoints.map(async endpoint => {
          const response = await root.fetch(endpoint, {
            method: "GET", cache: "no-store", credentials: "same-origin", redirect: "error",
            signal: AbortSignal.timeout(10000),
            headers: { Authorization: "Bearer " + token, Accept: "application/json" }
          });
          if (!response.ok) return false;
          const body = await response.json();
          return body?.success === true && Boolean(body.data);
        }));
        if (presence.snapshot().ended || readToken() !== token || mounted !== previousMount) return;
        if (!results.every(Boolean)) {
          status.textContent = "Support authorization not confirmed. Reconnect or sign in again.";
          return;
        }
        // An action may have started while the verification was in flight.
        if (previousMount?.recoveryState?.()?.busy) {
          status.textContent = "Support is processing. Try Reconnect Support again.";
          return;
        }
        previousMount?.destroy();
        mounted = null;
        mounted = root.JCNSmartSupportStaff.mount({ host, readToken });
        status.textContent = "Support reconnected. Loading inbox...";
        console.info("JCN support: authorized client remounted.");
      } catch {
        if (!presence.snapshot().ended && readToken() === token) {
          status.textContent = "Support reconnection failed. Try Reconnect Support again.";
        }
      } finally {
        recovering = false;
        if (reconnectButton) reconnectButton.disabled = presence.snapshot().ended || readToken() !== token;
      }
    }

    function checkSession() {
      presence.checkSession();
    }

    function pageHide() {

      presence.stop("PAGE_CLOSED");
    }

    function pageShow(event) {

      if (event.persisted) {

        root.location.reload();
      }
    }

    const presence = createPresence({

      readToken,

      onReady() {

        // Verify initial presence successfully
        // before loading private support data.

        const api =
          view === "settings"

            ? root.JCNSmartSupportSettings

            : root.JCNSmartSupportStaff;

        mounted = api.mount({

          host,

          readToken
        });
      },

      onStatus(code) {

        const labels = {

          CONNECTING:
            "Verifying management presence...",

          ONLINE:
            "Management presence connected.",

          RECONNECTING:
            "Presence connection interrupted. Reconnecting..."
        };

        status.textContent =
          labels[code] || "";

        if (code === "ONLINE" && view === "staff") {
          void recoverStaffSession();
        }
      },

      onEnd(reason) {

        if (reconnectButton) reconnectButton.disabled = true;
        mounted?.destroy();

        mounted = null;

        root.removeEventListener(
          "storage",
          checkSession
        );

        root.removeEventListener(
          "focus",
          checkSession
        );

        root.removeEventListener(
          "pagehide",
          pageHide
        );

        doc.removeEventListener(
          "visibilitychange",
          checkSession
        );

        if (reason !== "PAGE_CLOSED") {

          status.textContent =
            reason === "INITIALIZATION_FAILED"

              ? "Support could not initialize. Reload the page."

              : "Support session ended. Return to the management portal.";

          host.replaceChildren();
        }

        // Never call /logout on ordinary
        // navigation or browser page closure.
      }
    });

    root.addEventListener("storage", checkSession);
    root.addEventListener("focus", checkSession);
    root.addEventListener("pagehide", pageHide);
    root.addEventListener("pageshow", pageShow);

    doc.addEventListener(
      "visibilitychange",
      checkSession
    );

    void presence.start();
  }

  return Object.freeze({

    createPresence,

    mountPage
  });

});
