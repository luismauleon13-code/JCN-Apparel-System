(function (root, factory) {
  "use strict";

  const api = factory(root);

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.JCNSmartSupportStaff = api;
  }

})(globalThis, function (root) {
  "use strict";

  const BASE = "/api/staff/support";

  const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const ROLES = [
    "admin",
    "cashier",
    "inventory_staff",
    "graphic_designer"
  ];

  const MODES = [
    "hybrid",
    "ai_only",
    "human_only",
    "manual_takeover"
  ];

  const AVAILABILITY = [
    "available",
    "away",
    "busy"
  ];

  function fail(code, status = 0) {
    const error = new Error(code);
    error.code = code;
    error.status = status;
    return error;
  }

  function uuid(value) {
    if (typeof value !== "string" || !UUID.test(value)) {
      throw fail("INVALID_RESPONSE");
    }
    return value.toLowerCase();
  }

  function revision(value) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw fail("INVALID_RESPONSE");
    }
    return value;
  }

  function preference(data) {
    if (
      !data ||
      typeof data.agentId !== "string" ||
      !data.agentId.trim() ||
      !ROLES.includes(data.role) ||
      data.online !== true ||
      typeof data.accepting !== "boolean" ||
      !AVAILABILITY.includes(data.availability) ||
      (data.accepting && data.availability !== "available")
    ) {
      throw fail("INVALID_RESPONSE");
    }

    return {
      agentId: data.agentId,
      role: data.role,
      online: true,
      accepting: data.accepting,
      availability: data.availability
    };
  }

  function inboxRow(row) {
    if (
      !row ||
      !["ai", "waiting", "human"].includes(row.state) ||
      typeof row.category !== "string" ||
      typeof row.assignedToMe !== "boolean" ||
      row.assignedToMe !== (row.state === "human")
    ) {
      throw fail("INVALID_RESPONSE");
    }

    return {
      conversationId: uuid(row.conversationId),
      state: row.state,
      category: row.category,
      ...(typeof row.customerName === "string" && row.customerName.trim() ? { customerName: Array.from(row.customerName.trim()).slice(0,120).join("") } : {}),
      version: revision(row.version),
      assignedToMe: row.assignedToMe,
      hasPendingMessage: row.hasPendingMessage === true
    };
  }

  function messageRow(row) {
    if (
      !row ||
      !["customer", "ai", "agent", "system"].includes(row.senderType) ||
      typeof row.content !== "string" ||
      !row.content.trim() ||
      Array.from(row.content).length > 6000
    ) {
      throw fail("INVALID_RESPONSE");
    }

    return {
      id: uuid(row.id),
      senderType: row.senderType,
      content: row.content,
      ...(typeof row.createdAt === "string" && Number.isFinite(Date.parse(row.createdAt)) ? {createdAt: row.createdAt} : {})
    };
  }

  function createClient(options = {}) {

    const {
      readToken,
      fetchImpl = root.fetch?.bind(root),
      randomUUID = root.crypto?.randomUUID?.bind(root.crypto),
      onChange = () => {},
      pollMs = 5000
    } = options;

    if (
      typeof readToken !== "function" ||
      typeof fetchImpl !== "function" ||
      typeof randomUUID !== "function" ||
      typeof onChange !== "function" ||
      !Number.isInteger(pollMs) ||
      pollMs < 1000 ||
      pollMs > 60000
    ) {
      throw new TypeError("Invalid support dashboard configuration.");
    }

    const token = readToken();

    if (typeof token !== "string" || !token.trim()) {
      throw fail("SESSION_REQUIRED");
    }

    let availability = null;
    let mode = null;
    let inbox = [];
    let selected = null;
    let messages = [];
    let nextAfterId = null;
    let currentAfterId = null;

    let busy = false;
    let backgroundRefresh = false;
    let disposed = false;
    let polling = false;
    let timer = null;
    let controller = null;

    let error = null;
    let notice = null;

    function view() {
      return {
        availability: availability ? { ...availability } : null,
        mode,
        inbox: inbox.map(row => ({ ...row })),
        selected: selected ? { ...selected } : null,
        messages: messages.map(row => ({ ...row })),
        nextAfterId,
        currentAfterId,
        busy,
        backgroundRefresh,
        disposed,
        error,
        notice
      };
    }

    function publish() {
      try {
        onChange(view());
      } catch {
        // A rendering error must not repeat mutations.
      }
    }

    function clearSelection() {
      selected = null;
      messages = [];
    }

    function stop() {
      polling = false;

      if (timer !== null) {
        root.clearTimeout(timer);
        timer = null;
      }
    }

    function dispose(code = "SESSION_ENDED") {

      if (disposed) return;

      disposed = true;

      stop();

      controller?.abort();

      availability = null;
      mode = null;
      inbox = [];
      nextAfterId = null;
      currentAfterId = null;
      notice = null;

      clearSelection();

      error = code;

      publish();
    }

    function assertSession() {

      if (disposed) {
        throw fail("CLIENT_DISPOSED");
      }

      let current;

      try {
        current = readToken();
      } catch {
        current = null;
      }

      if (current !== token) {
        dispose("SESSION_CHANGED");
        throw fail("SESSION_CHANGED");
      }
    }

    function snapshot() {

      if (!disposed) {
        try {
          assertSession();
        } catch {}
      }

      return view();
    }

    async function request(path, method = "GET", body) {

      assertSession();

      const active = new AbortController();

      controller = active;

      const timeout = root.setTimeout(
        () => active.abort(),
        10000
      );

      try {

        const headers = {
          Authorization: "Bearer " + token,
          Accept: "application/json"
        };

        if (body !== undefined) {
          headers["Content-Type"] = "application/json";
        }

        const response = await fetchImpl(
          BASE + path,
          {
            method,
            headers,
            cache: "no-store",
            credentials: "same-origin",
            redirect: "error",
            signal: active.signal,
            body: body === undefined
              ? undefined
              : JSON.stringify(body)
          }
        );

        assertSession();

        if (active.signal.aborted) {
          throw fail("REQUEST_TIMEOUT");
        }

        let result;

        try {
          result = await response.json();
        } catch {
          result = null;
        }

        assertSession();

        if (active.signal.aborted) {
          throw fail("REQUEST_TIMEOUT");
        }

        if (!response.ok) {

          if (
            response.status === 401 ||
            response.status === 403 ||
            (
              response.status === 409 &&
              result?.code === "SESSION_REQUIRED"
            )
          ) {
            dispose("SESSION_REQUIRED");
          }

          throw fail(
            "HTTP_" + response.status,
            response.status
          );
        }

        if (!result || result.success !== true || !result.data) {
          throw fail("INVALID_RESPONSE");
        }

        return result.data;

      } catch (err) {

        if (err?.code) throw err;

        if (active.signal.aborted) {
          throw fail("REQUEST_TIMEOUT");
        }

        throw fail("CONNECTION_ERROR");

      } finally {

        root.clearTimeout(timeout);

        if (controller === active) {
          controller = null;
        }
      }
    }

    async function exclusive(action, background = false) {

      assertSession();

      if (busy) {
        throw fail("BUSY");
      }

      busy = true;
      backgroundRefresh = background;
      error = null;

      publish();

      try {

        const result = await action();

        assertSession();

        return result;

      } catch (err) {

        if (!disposed) {
          error = err?.code || "CONNECTION_ERROR";
        }

        throw err;

      } finally {

        busy = false;
        backgroundRefresh = false;
        publish();
      }
    }

    async function readHistory() {

      if (!selected?.assignedToMe) {
        messages = [];
        return;
      }

      const id = selected.conversationId;

      try {

        const data = await request(
          "/conversations/" + id + "/messages?limit=50"
        );

        if (
          uuid(data.conversationId) !== id ||
          data.state !== "human" ||
          !Array.isArray(data.messages) ||
          data.messages.length > 50 ||
          revision(data.version) < selected.version
        ) {
          throw fail("INVALID_RESPONSE");
        }

        const rows = data.messages.map(messageRow);

        if (new Set(rows.map(row => row.id)).size !== rows.length) {
          throw fail("INVALID_RESPONSE");
        }

        selected = {
          ...selected,
          version: data.version
        };

        messages = rows;

      } catch (err) {

        // Never keep displaying private history
        // after ownership or authorization fails.

        clearSelection();

        throw err;
      }
    }

    async function refreshInternal() {

      const selectedId = selected?.conversationId;

      try {

        const current = preference(
          await request("/availability")
        );

        if (
          availability &&
          availability.agentId !== current.agentId
        ) {
          dispose("SESSION_CHANGED");
          throw fail("SESSION_CHANGED");
        }

        const query = new URLSearchParams({
          limit: "50"
        });

        if (currentAfterId) {
          query.set("afterId", currentAfterId);
        }

        const data = await request(
          "/inbox?" + query.toString()
        );

        if (
          !MODES.includes(data.mode) ||
          !Array.isArray(data.conversations) ||
          data.conversations.length > 50
        ) {
          throw fail("INVALID_RESPONSE");
        }

        const rows = data.conversations.map(inboxRow);

        let previous = currentAfterId;

        for (const row of rows) {

          if (previous !== null &&
              row.conversationId <= previous) {
            throw fail("INVALID_RESPONSE");
          }

          previous = row.conversationId;
        }

        const cursor = data.nextAfterId === null
          ? null
          : uuid(data.nextAfterId);

        if (
          cursor !== null &&
          (
            rows.length !== 50 ||
            rows.at(-1)?.conversationId !== cursor
          )
        ) {
          throw fail("INVALID_RESPONSE");
        }

        availability = current;
        mode = data.mode;
        inbox = rows;
        nextAfterId = cursor;

        selected =
          rows.find(row =>
            row.conversationId === selectedId
          ) || null;

        if (selected?.assignedToMe) {
          await readHistory();
        } else {
          messages = [];
        }

      } catch (err) {

        inbox = [];
        availability = null;
        mode = null;

        clearSelection();

        throw err;
      }
    }

    async function refresh() {
      return exclusive(refreshInternal);
    }

    async function selectConversation(id, autoTakeover = false) {

      return exclusive(async () => {

        const row = inbox.find(
          item => item.conversationId === id
        );

        if (!row) {
          throw fail("NOT_FOUND");
        }

        selected = { ...row };
        messages = [];
        notice = null;

        if (selected.assignedToMe) {
          await readHistory();
        } else if (
          autoTakeover === true &&
          availability?.accepting &&
          availability?.availability === "available" &&
          mode !== "ai_only"
        ) {
          await mutateInternal("accept");
        }
      });
    }

    async function nextPage() {

      return exclusive(async () => {

        if (!nextAfterId) return;

        currentAfterId = nextAfterId;

        clearSelection();

        await refreshInternal();
      });
    }

    async function firstPage() {

      return exclusive(async () => {

        currentAfterId = null;

        clearSelection();

        await refreshInternal();
      });
    }

    async function setAvailability(value) {

      return exclusive(async () => {

        if (!AVAILABILITY.includes(value)) {
          throw fail("INVALID_INPUT");
        }

        const result = preference(

          await request(
            "/availability",
            "PATCH",
            {
              accepting: value === "available",
              availability: value
            }
          )
        );

        if (result.availability !== value) {
          throw fail("INVALID_RESPONSE");
        }

        await refreshInternal();
      });
    }

    async function mutateInternal(action, value) {

        if (!selected || !availability) {
          throw fail("NOT_FOUND");
        }

        const current = { ...selected };

        const allowed = [
          "accept", "reply", "transfer",
          "return-ai", "resolve"
        ];

        if (!allowed.includes(action)) {
          throw fail("INVALID_INPUT");
        }

        if (action === "accept") {

          if (
            current.assignedToMe ||
            !availability.accepting ||
            availability.availability !== "available" ||
            mode === "ai_only"
          ) {
            throw fail("FORBIDDEN");
          }

        } else if (!current.assignedToMe) {

          throw fail("FORBIDDEN");
        }

        if (action === "return-ai" && mode === "human_only") {
          throw fail("FORBIDDEN");
        }

        const body = {
          expectedVersion: current.version
        };

        if (action === "reply") {

          if (
            typeof value !== "string" ||
            !value.trim() ||
            value.trim().length > 6000 ||
            value.includes("\u0000")
          ) {
            throw fail("INVALID_INPUT");
          }

          body.content = value.trim();
          body.clientMessageId = uuid(randomUUID());
        }

        if (action === "transfer") {

          if (
            typeof value !== "string" ||
            !value.trim() ||
            value.trim().length > 128 ||
            /[\u0000-\u001f\u007f]/.test(value) ||
            value.trim() === availability.agentId
          ) {
            throw fail("INVALID_INPUT");
          }

          body.targetAgentId = value.trim();
        }

        notice = null;

        try {

          const result = await request(
            "/conversations/" +
              current.conversationId +
              "/" + action,
            "POST",
            body
          );

          if (
            uuid(result.conversationId) !== current.conversationId ||
            revision(result.version) <= current.version
          ) {
            throw fail("INVALID_RESPONSE");
          }

        } catch (err) {

          if (disposed) throw err;

          // Never automatically replay a mutation.
          // A lost response may mean it was committed.

          notice =
            "Action not confirmed. Check the latest conversation before trying again.";

          try {
            await refreshInternal();
          } catch {}

          throw err;
        }

        if (["transfer", "return-ai", "resolve"].includes(action)) {
          clearSelection();
        }

        notice = "Action confirmed.";

        try {

          await refreshInternal();

        } catch {

          if (disposed) {
            throw fail("SESSION_ENDED");
          }

          notice =
            "Action saved. Refresh to load the updated conversation.";
        }

        return {
          confirmed: true
        };
    }

    async function mutate(action, value) {
      return exclusive(
        () => mutateInternal(action, value)
      );
    }

    function schedule(delay = pollMs) {

      if (!polling || disposed || timer !== null) return;

      timer = root.setTimeout(async () => {

        timer = null;

        if (!polling || disposed) return;

        try {

          if (!busy) {
            await exclusive(refreshInternal, true);
          }

        } catch {} finally {

          schedule();
        }

      }, delay);
    }

    function start() {

      assertSession();

      if (polling) return;

      polling = true;

      schedule(0);
    }

    return Object.freeze({
      snapshot,
      refresh,
      selectConversation,
      nextPage,
      firstPage,
      setAvailability,
      mutate,
      start,
      stop,
      dispose
    });
  }

  function mount(options = {}) {

    const doc = options.doc || root.document;
    const host = options.host;

    if (!doc || !host) {
      throw new TypeError("Dashboard mount target required.");
    }

    if (host.dataset.mounted === "true") {
      throw new Error("Dashboard already mounted.");
    }

    function el(tag, cls = "", text = "") {
      const node = doc.createElement(tag);
      node.className = cls;
      node.textContent = text;
      return node;
    }

    function button(text, cls = "ss-button") {
      const node = el("button", cls, text);
      node.type = "button";
      return node;
    }

    const header = el("header", "ss-header");
    const title = el("h1", "", "JCN Smart Support");
    const role = el("p", "ss-muted", "Connecting...");
    const headerText = el("div");

    headerText.append(title, role);
    header.append(
      el("div", "ss-logo", "J"),
      headerText
    );

    const toolbar = el("div", "ss-toolbar");
    const statuses = {};

    for (const value of AVAILABILITY) {

      const node = button(
        value[0].toUpperCase() + value.slice(1)
      );

      statuses[value] = node;
      toolbar.append(node);
    }

    const refresh = button("Refresh");
    toolbar.append(refresh);

    const metrics = el("div", "ss-metrics");

    const grid = el("main", "ss-grid");

    const sidebar = el("aside", "ss-card");
    sidebar.append(el("h2", "", "Conversation inbox"));

    const list = el("div", "ss-list");
    const first = button("First page");
    const next = button("Next page");

    sidebar.append(list, first, next);

    const chat = el("section", "ss-card ss-chat");
    const chatTitle = el("h2", "", "Select a conversation");
    const chatStatus = el("p", "ss-muted");
    const history = el("div", "ss-history");

    history.setAttribute("role", "log");

    const reply = el("textarea", "ss-input");

    reply.placeholder = "Type your reply...";
    reply.maxLength = 6000;
    reply.setAttribute("aria-label", "Staff reply");

    const send = button("Send reply", "ss-gold");

    const target = el("input", "ss-input");
    target.placeholder = "Target staff account ID";
    target.maxLength = 128;
    target.setAttribute("aria-label", "Transfer target account ID");

    const transfer = button("Transfer");
    const returnAi = button("Return to AI");
    const resolve = button("Resolve");

    const actions = el("div", "ss-actions");

    actions.append(
      target, transfer, returnAi, resolve
    );

    const composer = el("div", "ss-composer");
    composer.append(reply, send, actions);

    chat.append(
      chatTitle,
      chatStatus,
      history,
      composer
    );

    grid.append(sidebar, chat);

    const notice = el("div", "ss-notice");

    notice.setAttribute(
      "aria-live",
      "polite"
    );

    let client;
    let lastSelectedId = null;
    let historySignature = "";
    let inboxSignature = "";
    let historyConversation = null;

    function displayName(row) { return row?.customerName || "Customer"; }
    function initials(name) { return name.trim().split(/\s+/).slice(0,2).map(part => Array.from(part)[0] || "").join("").toUpperCase() || "C"; }
    function avatar(row) { return el("span", "ss-customer-avatar", initials(displayName(row))); }
    function timeLabel(value) { return value ? new Intl.DateTimeFormat("en-PH", {timeZone:"Asia/Manila",hour:"numeric",minute:"2-digit",hour12:true}).format(new Date(value)) : ""; }

    function render(state) {

      role.textContent = state.disposed
        ? "Session ended. Reopen the management portal."
        : state.availability
        ? state.availability.role.replaceAll("_", " ") +
          " · " + state.availability.availability
        : "Support connection unavailable";

      metrics.textContent = state.disposed
        ? ""
        : "Waiting: " +
          state.inbox.filter(
            row => row.state === "waiting"
          ).length +
          "   |   Assigned: " +
          state.inbox.filter(
            row => row.assignedToMe
          ).length +
          "   |   Mode: " + (state.mode || "—");

      const blocked =
        state.busy || state.disposed;

      for (const value of AVAILABILITY) {

        statuses[value].disabled =
          blocked || !state.availability;

        statuses[value].setAttribute(
          "aria-pressed",
          String(
            state.availability?.availability === value
          )
        );
      }

      refresh.disabled = blocked;
      next.disabled = blocked || !state.nextAfterId;
      first.disabled = blocked || !state.currentAfterId;

      // Preserve inbox DOM during unchanged polling responses.
      const nextInboxSignature = JSON.stringify([state.selected?.conversationId,
        state.inbox.map(row => [row.conversationId, row.customerName, row.category, row.state, row.assignedToMe, row.hasPendingMessage])]);
      if (nextInboxSignature !== inboxSignature) {
        inboxSignature = nextInboxSignature;
        const scroll = list.scrollTop;
        list.replaceChildren();
        for (const row of state.inbox) {
          const node = button("", "ss-conversation ss-messenger-row");
          const info = el("span", "ss-customer-info");
          const status = row.assignedToMe ? "Assigned to you" : row.state === "ai" ? "AI handling" : "Waiting for staff";
          info.append(el("strong", "ss-customer-name", displayName(row)),
            el("small", "ss-muted", row.category.replaceAll("_", " ") + " · " + status));
          node.append(avatar(row), info);
          if (row.hasPendingMessage) node.append(el("span", "ss-pending-dot", ""));
          node.setAttribute("aria-pressed", String(state.selected?.conversationId === row.conversationId));
          node.addEventListener("click", () => run(() => client.selectConversation(row.conversationId, true)));
          list.append(node);
        }
        if (!state.inbox.length) list.append(el("p", "ss-muted", "No conversations on this page."));
        list.scrollTop = scroll;
      }
      for (const node of list.querySelectorAll("button.ss-conversation")) node.disabled = blocked;

      const selected = state.selected;

      const selectedId =
        selected?.conversationId || null;

      if (selectedId !== lastSelectedId || state.disposed) {
        reply.value = "";
        target.value = "";
        lastSelectedId = selectedId;
      }

      const titleKey = selected ? selected.conversationId + "|" + displayName(selected) : "none";
      if (chatTitle.dataset.profileKey !== titleKey) {
        chatTitle.dataset.profileKey = titleKey;
        chatTitle.replaceChildren();
        if (selected) chatTitle.append(avatar(selected), el("span", "ss-customer-name", displayName(selected)));
        else chatTitle.textContent = "Select a conversation";
      }

      chatStatus.textContent = selected
        ? selected.assignedToMe
          ? "Live support active - assigned to you."
          : state.busy
          ? "Connecting to conversation..."
          : state.mode === "ai_only"
          ? "AI-only mode is enabled."
          : !state.availability?.accepting ||
            state.availability?.availability !== "available"
          ? "Set yourself as Available to take over."
          : "Conversation not assigned. Click again to retry."
        : "Select a customer conversation to start live support.";
      const signature = JSON.stringify([
        selectedId, displayName(selected), state.messages
      ]);

      if (signature !== historySignature) {

        const changedConversation = historyConversation !== selectedId;
        const nearBottom = history.scrollHeight - history.scrollTop - history.clientHeight < 80;
        const previousScroll = history.scrollTop;
        historyConversation = selectedId;
        historySignature = signature;

        history.replaceChildren();

        for (const row of [...state.messages].reverse()) {

          const bubble = el(
            "div",
            "ss-message ss-" + row.senderType
          );

          bubble.append(

            el(
              "small",
              "ss-muted",
              {
                customer: displayName(selected),
                agent: "Human Agent",
                ai: "JCN Assistant",
                system: "System"
              }[row.senderType]
            ),

            // Customer content is always text.
            el("div", "", row.content)
          );

          if (row.createdAt) bubble.append(el("small", "ss-message-time", timeLabel(row.createdAt)));
          history.append(bubble);
        }

        history.scrollTop = changedConversation || nearBottom ? history.scrollHeight : previousScroll;
      }

      composer.hidden = !selected?.assignedToMe;

      for (const node of [
        reply, send, target, transfer, returnAi, resolve
      ]) {
        node.disabled = (node === reply && state.backgroundRefresh ? state.disposed : blocked) || !selected?.assignedToMe;
      }

      if (state.mode === "human_only") {
        returnAi.disabled = true;
      }

      const errors = {

        SESSION_REQUIRED: "Sign in again to start a valid staff session.",
        SESSION_CHANGED: "Your management session changed.",
        HTTP_404: "Conversation or support service unavailable.",
        HTTP_409: "Conversation changed. Review the current state.",
        HTTP_503: "Support service temporarily unavailable.",
        CONNECTION_ERROR: "Connection interrupted.",
        REQUEST_TIMEOUT: "Request timed out.",
        INVALID_INPUT: "Check the information entered."
      };

      notice.textContent = [
        state.error
          ? errors[state.error] || "Unable to complete the request."
          : "",
        state.notice || ""
      ].filter(Boolean).join(" ");
    }

    async function run(action) {
      try {
        return await action();
      } catch {
        render(client.snapshot());
        return null;
      }
    }

    client = createClient({
      readToken: options.readToken,
      fetchImpl: options.fetchImpl,
      randomUUID: options.randomUUID,
      onChange: render
    });

    for (const value of AVAILABILITY) {

      statuses[value].addEventListener(
        "click",
        () => run(() =>
          client.setAvailability(value)
        )
      );
    }

    refresh.addEventListener(
      "click",
      () => run(() => client.refresh())
    );

    next.addEventListener(
      "click",
      () => run(() => client.nextPage())
    );

    first.addEventListener(
      "click",
      () => run(() => client.firstPage())
    );


    send.addEventListener("click", async () => {

      const value = reply.value.trim();

      if (!value) return;

      const result = await run(() =>
        client.mutate("reply", value)
      );

      if (result?.confirmed) {
        reply.value = "";
      }
    });

    // Capture the selected conversation/version before an asynchronous dialog.
    // Never apply a confirmed action to a different conversation.
    async function confirmedAction(action, message, title, value) {
      const before = client.snapshot();
      if (before.disposed || before.busy || !before.selected?.assignedToMe) return;
      if (!await root.JCNManagementDialogs.confirm(message, { title, confirmText: "Confirm" })) return;
      const after = client.snapshot();
      if (after.disposed || after.busy || !after.selected?.assignedToMe ||
          after.selected.conversationId !== before.selected.conversationId ||
          after.selected.version !== before.selected.version) {
        await root.JCNManagementDialogs.alert("The conversation changed. Review the current conversation and try again.", {title:"Conversation updated"});
        return;
      }
      await run(() => client.mutate(action, value));
    }

    transfer.addEventListener("click", () => {
      const value = target.value.trim();
      if (value) void confirmedAction("transfer", "Transfer this conversation?", "Transfer conversation", value);
    });
    returnAi.addEventListener("click", () => {
      void confirmedAction("return-ai", "Return this conversation to AI?", "Return to AI");
    });
    resolve.addEventListener("click", () => {
      void confirmedAction("resolve", "Resolve this conversation?", "Resolve conversation");
    });

    function checkSession() {
      render(client.snapshot());
    }

    function visibility() {
      checkSession();

      if (client.snapshot().disposed) return;

      if (doc.hidden) {
        client.stop();
      } else {
        client.start();
      }
    }

    function destroy() {

      client.dispose();

      root.removeEventListener?.("storage", checkSession);
      root.removeEventListener?.("focus", checkSession);
      root.removeEventListener?.("pagehide", destroy);

      doc.removeEventListener?.(
        "visibilitychange",
        visibility
      );

      host.replaceChildren();

      delete host.dataset.mounted;
    }

    host.dataset.mounted = "true";

    host.append(
      header,
      toolbar,
      metrics,
      grid,
      notice
    );

    root.addEventListener?.("storage", checkSession);
    root.addEventListener?.("focus", checkSession);
    root.addEventListener?.("pagehide", destroy);

    doc.addEventListener?.(
      "visibilitychange",
      visibility
    );

    render(client.snapshot());

    client.start();

    return Object.freeze({
      destroy,
      refresh: client.refresh
    });
  }

  return Object.freeze({
    createClient,
    mount
  });

});
