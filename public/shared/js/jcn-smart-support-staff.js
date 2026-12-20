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
      hasPendingMessage: row.hasPendingMessage === true,
      ...(row.canPreview === true && row.state === "ai" ? { canPreview: true } : {})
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
    let beforeMessageId = null;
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
        beforeMessageId,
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
      beforeMessageId = null;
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

    function canPreview(row) {
      return row?.canPreview === true && row.state === "ai" &&
        mode === "hybrid" && availability?.role === "admin";
    }

    async function readHistory(older = false) {
      if (!selected?.assignedToMe && !canPreview(selected)) {
        messages = [];
        beforeMessageId = null;
        return;
      }

      const id = selected.conversationId;
      const cursor = older ? beforeMessageId : null;
      if (older && !cursor) return;
      try {
        const data = await request(
          "/conversations/" + id + "/messages?limit=50" +
          (cursor ? "&beforeMessageId=" + cursor : "")
        );

        if (
          uuid(data.conversationId) !== id ||
          data.state !== selected.state ||
          (selected.state === "ai" && data.canPreview !== true) ||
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

        const next = data.nextBeforeMessageId == null ? null : uuid(data.nextBeforeMessageId);
        if (next && (rows.length !== 50 || rows.at(-1).id !== next)) {
          throw fail("INVALID_RESPONSE");
        }
        if (older) {
          const seen = new Set(messages.map(row => row.id));
          if (rows.some(row => seen.has(row.id))) throw fail("INVALID_RESPONSE");
          messages = messages.concat(rows);
          beforeMessageId = next;
        } else if (messages.length > 50 && next && messages[49]?.id === next) {
          // Retain older pages while polling an unchanged conversation.
          messages = rows.concat(messages.slice(50));
        } else {
          messages = rows;
          beforeMessageId = next;
        }
        selected = { ...selected, version: data.version };

      } catch (err) {

        // Never keep displaying private history
        // after ownership or authorization fails.

        clearSelection();

        throw err;
      }
    }

    async function refreshInternal() {

      const selectedId = selected?.conversationId;
      const previousState = selected?.state;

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

        if (selected?.state !== previousState) {
          messages = [];
          beforeMessageId = null;
        }
        await readHistory();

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

        beforeMessageId = null;
        if (selected.assignedToMe || canPreview(selected)) {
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
      loadEarlier: () => exclusive(() => readHistory(true)),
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

    // JCN INBOX SEARCH AND FILTERS - BEGIN
    const inboxTools = el("div", "ss-inbox-tools");
    const inboxSearchRow = el("div", "ss-inbox-search-row");
    const inboxSearch = el("input", "ss-input ss-inbox-search");
    inboxSearch.type = "search";
    inboxSearch.placeholder = "Search name or inquiry...";
    inboxSearch.maxLength = 120;
    inboxSearch.setAttribute("aria-label", "Search conversations on this page");
    const inboxClear = button("Clear", "ss-button ss-inbox-clear");
    inboxClear.disabled = true;
    inboxSearchRow.append(inboxSearch, inboxClear);
    const inboxFilter = el("select", "ss-input ss-inbox-filter");
    inboxFilter.setAttribute("aria-label", "Filter conversations on this page");
    for (const [value, label] of [["all", "All conversations"], ["waiting", "Waiting for staff"], ["assigned", "Assigned to me"], ["ai", "AI handling"]]) {
      const option = el("option", "", label);
      option.value = value;
      inboxFilter.append(option);
    }
    inboxFilter.value = "all";
    const inboxCount = el("p", "ss-muted ss-inbox-count", "Search and filter this page.");
    inboxCount.setAttribute("aria-live", "polite");
    inboxTools.append(inboxSearchRow, inboxFilter, inboxCount);
    // JCN INBOX SEARCH AND FILTERS - END
    sidebar.append(inboxTools, list, first, next);

    const chat = el("section", "ss-card ss-chat");
    const chatTitle = el("h2", "", "Select a conversation");
    const chatStatus = el("p", "ss-muted");
    const accept = button("Accept conversation", "ss-button ss-gold ss-accept");
    const earlier = button("Load earlier messages", "ss-button ss-earlier");
    accept.addEventListener("click", () => run(() => client.mutate("accept")));
    earlier.addEventListener("click", () => run(() => client.loadEarlier()));
    const history = el("div", "ss-history");

    history.setAttribute("role", "log");

    const reply = el("textarea", "ss-input");

    reply.placeholder = "Type your reply...";
    reply.maxLength = 6000;
    reply.setAttribute("aria-label", "Staff reply");

    const send = button("Send reply", "ss-gold");

    const target = el("select", "ss-input ss-transfer-target");
    target.setAttribute("aria-label", "Select staff member for transfer");

    const transfer = button("Transfer");
    const returnAi = button("Return to AI");
    const resolve = button("Resolve");

    const actions = el("div", "ss-actions");

    actions.append(
      target, transfer, returnAi, resolve
    );

    const composer = el("div", "ss-composer");
    const introTools = el("div", "ss-introduction-tools");
    const introduce = button("Introduce myself", "ss-button ss-introduce");
    introduce.disabled = true;
    introTools.append(introduce, el("small", "", "Optional greeting - edit before sending"));
    const quickReplies = el("select", "ss-input ss-quick-replies");
    quickReplies.setAttribute("aria-label", "Quick reply templates");
    const quickPlaceholder = el("option", "", "Quick replies...");
    quickPlaceholder.value = "";
    quickReplies.append(quickPlaceholder);
    const quickTemplates = [["Greeting","Hello po! Thank you for contacting JCN Apparel. How may I assist you today?"],["Check order","May I have your order number so I can check its current status?"],["Check stock","May I know your preferred product, color, size, and quantity?"],["Customization","What apparel and design would you like to customize?"],["Payment inquiry","May I have your order number and preferred payment method? Please do not share your password, card details, or OTP."],["Delivery inquiry","May I have your order number so I can check the delivery information?"],["Please wait","Kindly give me a moment while I check your inquiry."],["Thank you","Thank you for choosing JCN Apparel! Is there anything else I can assist you with?"]];
    for (const [label, message] of quickTemplates) {
      const item = el("option", "", label);
      item.value = label;
      quickReplies.append(item);
    }
    quickReplies.disabled = true;
    introTools.append(quickReplies);
    composer.append(introTools, reply, send, actions);

    chat.append(
      chatTitle,
      chatStatus,
      history,
      composer
    );

    grid.append(sidebar, chat);
    // JCN STEP 4.15 MOBILE LAYOUT: display-only Inbox/Chat navigation; selection remains owned by client.
    const mobileTools=el('div','ss-mobile-pane-tools');
    mobileTools.setAttribute('role','group');
    mobileTools.setAttribute('aria-label','Smart Support mobile view');
    const mobileInbox=button('Inbox');
    const mobileChat=button('Chat');
    mobileTools.append(mobileInbox,mobileChat);
    grid.prepend(mobileTools);
    function showMobilePane(pane, jump=false){
      grid.dataset.mobilePane=pane;
      mobileInbox.setAttribute('aria-pressed',String(pane==='inbox'));
      mobileChat.setAttribute('aria-pressed',String(pane==='chat'));
      if(jump && root.matchMedia?.('(max-width: 900px)').matches) grid.scrollIntoView?.({block:'start',behavior:'instant'});
    }
    showMobilePane('inbox');
    mobileInbox.addEventListener('click',()=>showMobilePane('inbox',true));
    mobileChat.addEventListener('click',()=>showMobilePane('chat',true));
    list.addEventListener('click',event=>{
      const row=event.target?.closest?.('button.ss-conversation');
      if(row && list.contains(row) && !row.disabled) showMobilePane('chat',true);
    }, true); // Capture before selection disables or replaces the row during refresh.

    const notice = el("div", "ss-notice");

    notice.setAttribute(
      "aria-live",
      "polite"
    );

    let client;
    // JCN STEP 4.12C TYPING UI
    function createTypingUI({side,doc,win,editor,send,indicator,readToken,isVisible,fetchImpl,now=Date.now,auto=true}) {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  let ctx=null, activeUntil=0, sentUntil=0, peerUntil=0, nextAt=0, generation=0;
  let closed=false, running=false, timer=null, controller=null, supported=false;
  const show = flag => { indicator.hidden=!flag; indicator.style.display=flag?'block':'none'; };
  function valid() {
    try { return !closed && ctx && !doc.hidden && isVisible() && readToken()===ctx.token; }
    catch { return false; }
  }
  function reset() {
    generation++; controller?.abort(); activeUntil=0; sentUntil=0; peerUntil=0; nextAt=0; supported=false; show(false);
  }
  function context(next) {
    if(closed) return;
    if(!next || !UUID.test(next.id||'') || typeof next.token!=='string' || !next.token || !Number.isSafeInteger(next.version)) next=null;
    if(next?.id!==ctx?.id || next?.token!==ctx?.token || next?.version!==ctx?.version) { reset(); ctx=next; }
    if(!valid()) { activeUntil=0; peerUntil=0; show(false); }
  }
  function input() {
    if(!valid() || editor.disabled) return;
    activeUntil=editor.value.trim()?now()+4000:0;
  }
  function stop() { activeUntil=0; }
  function visibility() { if(!valid()) { activeUntil=0; peerUntil=0; show(false); } }
  async function tick() {
    const t=now();
    if(!valid()) { visibility(); return; }
    if(peerUntil<=t) show(false);
    if(running || t<nextAt) return;
    const saved=ctx, g=generation;
    const typing=activeUntil>t && !editor.disabled;
    // First request is read-only. Feature-disabled or failed reads never emit typing.
    const write=supported && (typing ? sentUntil<=t+3000 : sentUntil>t);
    const method=write?'POST':'GET';
    const ac=new AbortController(); controller=ac; running=true;
    const timeout=win.setTimeout(()=>ac.abort(),4000);
    nextAt=t+1800;
    try {
      const response=await fetchImpl('/api/'+side+'/support/conversations/'+saved.id+'/typing',{
        method,cache:'no-store',credentials:'same-origin',redirect:'error',signal:ac.signal,
        headers:{Authorization:'Bearer '+saved.token,Accept:'application/json',...(write?{'Content-Type':'application/json'}:{})},
        ...(write?{body:JSON.stringify({typing})}:{})
      });
      if(g!==generation || !valid()) return;
      if(!response.ok) { supported=false; sentUntil=0; peerUntil=0; show(false); nextAt=now()+ (response.status===404?30000:10000); return; }
      const body=await response.json();
      if(g!==generation || !valid()) return;
      if(body?.success!==true || typeof body.data?.peerTyping!=='boolean') throw new Error('Invalid typing response');
      supported=true;
      if(write) sentUntil=typing?t+6000:0;
      // Ignore slow responses rather than showing an old signal.
      peerUntil=body.data.peerTyping && now()-t<4000?t+4000:0;
      show(peerUntil>now());
    } catch { if(g===generation) { supported=false; sentUntil=0; peerUntil=0; show(false); nextAt=now()+10000; } }
    finally { win.clearTimeout(timeout); if(controller===ac) controller=null; running=false; }
  }
  editor.addEventListener('input',input);
  editor.addEventListener('blur',stop);
  send.addEventListener('click',stop,true);
  doc.addEventListener('visibilitychange',visibility);
  function destroy() {
    if(closed) return; closed=true; reset(); ctx=null;
    if(timer!==null) win.clearInterval(timer);
    editor.removeEventListener('input',input); editor.removeEventListener('blur',stop);
    send.removeEventListener('click',stop,true); doc.removeEventListener('visibilitychange',visibility);
    indicator.remove();
  }
  show(false);
  if(auto) timer=win.setInterval(()=>{void tick();},600);
  return {context,stop,visibility,destroy,tick};
}
    const typingLabel = el("p", "ss-typing", "Customer is typing...");
    typingLabel.setAttribute("role", "status");
    typingLabel.setAttribute("aria-live", "polite");
    Object.assign(typingLabel.style,{margin:"0",padding:"2px 8px",fontSize:"12px",color:"#e4b94f",flex:"0 0 auto"});
    history.insertAdjacentElement("afterend", typingLabel);
    const typingUi = createTypingUI({side:"staff",doc,win:root,editor:reply,send,indicator:typingLabel,
      readToken:options.readToken,isVisible:()=>host.isConnected,
      fetchImpl:options.fetchImpl||root.fetch.bind(root)});
    // JCN STEP 4.13C UNREAD UI
    function unreadIncreased(previous,next){return Number.isSafeInteger(previous)&&previous>=0&&Number.isSafeInteger(next)&&next>previous;}
function createSupportSound({win,doc,side,now=Date.now}){
 const key='jcn-support-sound-v1:'+side;
 let wanted=false,closed=false,ctx=null,armed=false,epoch=0,last=-Infinity;
 try{wanted=win.localStorage.getItem(key)==='on'}catch{}
 const control=doc.createElement('button');control.type='button';control.className='jcn-support-sound-control';
 Object.assign(control.style,{border:'1px solid #806635',borderRadius:'6px',background:'transparent',color:'inherit',fontSize:'12px',padding:'5px 9px',cursor:'pointer',alignSelf:'center',maxWidth:'100%',flexShrink:'0',whiteSpace:'nowrap'});
 function paint(){control.textContent=armed&&wanted?'Mute':'Unmute';control.setAttribute('aria-pressed',String(armed&&wanted));control.title=armed&&wanted?'Mute new message alerts':'Click to enable new message alerts';}
 function persist(){try{win.localStorage.setItem(key,wanted?'on':'off')}catch{}}
 function stop(){armed=false;const old=ctx;ctx=null;if(old)try{Promise.resolve(old.close()).catch(()=>{})}catch{}paint()}
 async function enable(){
  const g=++epoch;wanted=true;persist();
  try{
   const Audio=win.AudioContext||win.webkitAudioContext;if(!Audio)throw Error('Audio unsupported');
   const audio=ctx||new Audio();ctx=audio;await audio.resume();
   if(closed||g!==epoch||ctx!==audio)return;
   if(audio.state!=='running')throw Error('Audio blocked');armed=true;paint();
  }catch{if(g===epoch&&!closed){wanted=false;persist();stop()}}
 }
 function click(){if(closed)return;if(wanted&&armed){++epoch;wanted=false;persist();stop()}else void enable()}
 function arrival(){
  if(closed||!wanted||!armed||ctx?.state!=='running'||now()-last<1500)return false;
  try{const a=ctx,t=a.currentTime,osc=a.createOscillator(),gain=a.createGain();osc.type='sine';osc.frequency.setValueAtTime(740,t);osc.frequency.setValueAtTime(980,t+.10);gain.gain.setValueAtTime(.001,t);gain.gain.linearRampToValueAtTime(.075,t+.018);gain.gain.exponentialRampToValueAtTime(.001,t+.23);osc.connect(gain);gain.connect(a.destination);osc.onended=()=>{try{osc.disconnect();gain.disconnect()}catch{}};osc.start(t);osc.stop(t+.24);last=now();return true}catch{return false}
 }
 function storage(e){if(e.key===key&&e.newValue!=='on'){++epoch;wanted=false;stop()}}
 function destroy(){if(closed)return;closed=true;++epoch;stop();control.removeEventListener('click',click);win.removeEventListener?.('storage',storage);control.remove?.()}
 control.addEventListener('click',click);win.addEventListener?.('storage',storage);paint();return {control,arrival,destroy};
}
function createUnreadUI({side,win,readToken,fetchImpl,visibleIds,onChange,onArrival=()=>{},now=Date.now,auto=true}) {
 const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
 let token=null,ids=[],selected=null,closed=false,busy=false,generation=0,timer=null,controllers=new Set(),records=new Map();
 function valid(){try{return !closed&&!!token&&readToken()===token}catch{return false}}
 function cancel(){generation++;for(const ac of controllers)ac.abort();controllers.clear()}
 function notify(){try{onChange()}catch{}}
 function count(id){if(!valid())return null;return records.get(id)?.count??null}
 function context(next){
  if(closed)return;
  const t=typeof next?.token==='string'&&next.token?next.token:null;
  const nextIds=t?[...new Set((next.ids||[]).filter(x=>typeof x==='string'&&uuid.test(x)))].slice(0,50):[];
  const sel=nextIds.includes(next?.selected)?next.selected:null;
  if(t!==token||sel!==selected||nextIds.join('|')!==ids.join('|')){
   cancel();if(t!==token)records.clear();token=t;ids=nextIds;selected=sel;
   for(const id of records.keys())if(!ids.includes(id))records.delete(id);
   for(const id of ids)if(!records.has(id))records.set(id,{count:null,due:0,acked:new Set()});
   if(selected)records.get(selected).due=0;
   notify();
  }
 }
 async function request(id,rec,g){
  const t=now(),ac=new AbortController();controllers.add(ac);
  const timeout=win.setTimeout(()=>ac.abort(),5500);
  let seen=[];
  if(rec.count!==null&&rec.count>0&&selected===id){try{seen=[...new Set(visibleIds(id)||[])].filter(x=>typeof x==='string'&&uuid.test(x)&&!rec.acked.has(x)).slice(0,100)}catch{}}
  const write=seen.length>0;
  rec.due=t+(selected===id?4000:12000);
  try{
   const response=await fetchImpl('/api/'+side+'/support/conversations/'+id+'/unread',{method:write?'POST':'GET',cache:'no-store',credentials:'same-origin',redirect:'error',signal:ac.signal,headers:{Authorization:'Bearer '+token,Accept:'application/json',...(write?{'Content-Type':'application/json'}:{})},...(write?{body:JSON.stringify({seenIds:seen})}:{})});
   if(g!==generation||!valid())return;
   if(!response.ok){rec.count=null;rec.due=now()+(response.status===404?30000:10000);return}
   const body=await response.json();if(g!==generation||!valid())return;
   const n=body?.data?.unreadCount;if(body?.success!==true||!Number.isSafeInteger(n)||n<0)throw new Error('Invalid unread response');
   const increased=unreadIncreased(rec.count,n);
   rec.count=n;if(increased){try{onArrival(id)}catch{}}
   if(write){for(const x of seen)rec.acked.add(x);while(rec.acked.size>1000)rec.acked.delete(rec.acked.values().next().value)}
  }catch{if(g===generation){rec.count=null;rec.due=now()+10000}}
  finally{win.clearTimeout(timeout);controllers.delete(ac)}
 }
 async function tick(){
  if(closed)return;if(!valid()){if(token)context(null);return}if(busy)return;
  const due=ids.filter(id=>records.get(id).due<=now()).sort((a,b)=>records.get(a).due-records.get(b).due);
  if(!due.length)return;
  // Selected conversation gets priority, with at least two slots for the rest of the page.
  if(selected&&due.includes(selected)){due.splice(due.indexOf(selected),1);due.unshift(selected)}
  busy=true;const g=generation;
  try{await Promise.all(due.slice(0,3).map(id=>request(id,records.get(id),g)))}finally{busy=false;if(g===generation)notify()}
 }
 function destroy(){if(closed)return;closed=true;cancel();records.clear();if(timer!==null)win.clearInterval(timer);notify()}
 if(auto)timer=win.setInterval(()=>{void tick()},2500);
 return {context,count,tick,destroy};
}
function visibleUnreadIds(doc,area){
 if(doc.hidden||!doc.hasFocus()||!area.isConnected||!area.getClientRects().length)return [];
 const a=area.getBoundingClientRect(),height=doc.documentElement.clientHeight,width=doc.documentElement.clientWidth;
 return Array.from(area.querySelectorAll('[data-jcn-unread-message]')).filter(node=>{
  const b=node.getBoundingClientRect();const visibleHeight=Math.min(b.bottom,a.bottom,height)-Math.max(b.top,a.top,0);const visibleWidth=Math.min(b.right,a.right,width)-Math.max(b.left,a.left,0);
  return b.height>0&&b.width>0&&visibleHeight>=Math.min(24,b.height)&&visibleWidth>0;
 }).map(n=>n.dataset.jcnUnreadMessage);
}
    // JCN STEP 4.13D SOUND
    const supportSound=createSupportSound({win:root,doc,side:'staff'});
    // JCN STEP 4.13G MUTE HEADER
    supportSound.control.style.marginLeft='auto';
    header.append(supportSound.control);
    let unreadStaffSelected=null;
    let unreadInboxState=null;
    function decorateUnreadInbox(){
      for(const node of list.querySelectorAll('button[data-unread-conversation]')){
        const n=unreadUi.count(node.dataset.unreadConversation);
        let badge=node.querySelector('.ss-unread-count');
        if(!(Number.isInteger(n)&&n>0)){badge?.remove();continue;}
        if(!badge){badge=el('span','ss-unread-count');Object.assign(badge.style,{flex:'0 0 auto',borderRadius:'999px',background:'#e4b94f',color:'#171717',fontSize:'11px',fontWeight:'700',padding:'3px 7px'});node.append(badge);}
        badge.textContent=n>99?'99+':String(n);badge.setAttribute('aria-label',n+' unread messages');
      }
      // Preview only the currently loaded authorized conversation, never query other histories.
      const selected=unreadInboxState?.selected;
      if(!selected?.assignedToMe)return;
      const row=unreadInboxState.messages?.find(x=>x.senderType!=='system');
      if(!row)return;
      const node=Array.from(list.querySelectorAll('button[data-unread-conversation]')).find(n=>n.dataset.unreadConversation===selected.conversationId);
      const info=node?.querySelector('.ss-customer-info');if(!info)return;
      let preview=info.querySelector('.ss-unread-preview');if(!preview){preview=el('small','ss-muted ss-unread-preview');Object.assign(preview.style,{display:'block',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',maxWidth:'100%'});info.append(preview);}
      preview.textContent=(row.senderType==='agent'?'Staff: ':'')+String(row.content||'').replace(/\s+/g,' ').slice(0,100);
    }
    const unreadUi=createUnreadUI({side:'staff',win:root,readToken:options.readToken,fetchImpl:options.fetchImpl||root.fetch.bind(root),onArrival:()=>supportSound.arrival(),
      visibleIds:id=>id===unreadStaffSelected?visibleUnreadIds(doc,history):[],onChange:decorateUnreadInbox});
    let lastSelectedId = null;
    let historySignature = "";
    let inboxSignature = "";
    let historyConversation = null;

    function displayName(row) { return row?.customerName || "Customer"; }
    function initials(name) { return name.trim().split(/\s+/).slice(0,2).map(part => Array.from(part)[0] || "").join("").toUpperCase() || "C"; }
    function avatar(row) { return el("span", "ss-customer-avatar", initials(displayName(row))); }
    function timeLabel(value) { return value ? new Intl.DateTimeFormat("en-PH", {timeZone:"Asia/Manila",hour:"numeric",minute:"2-digit",hour12:true}).format(new Date(value)) : ""; }

    // JCN SMART STAFF TRANSFER UI - BEGIN
    const transferRoleLabels = {
      admin: "Administrator", cashier: "Cashier", inventory_staff: "Inventory Staff",
      graphic_designer: "Graphic Designer"
    };
    let directoryKey = null;
    let directoryRows = [];
    let directorySelf = null;
    let directorySignature = null;
    let directoryController = null;
    let directoryNextAt = 0;
    let directoryFailed = false;
    let directoryClosed = false;

    function resetTransferDirectory(key = null) {
      directoryController?.abort();
      directoryController = null;
      directoryKey = key;
      directoryRows = [];
      directorySelf = null;
      directorySignature = null;
      directoryNextAt = 0;
      directoryFailed = false;
      target.value = "";
    }

    async function loadTransferDirectory(key, ownId) {
      const token = options.readToken();
      if (!token || directoryClosed || directoryController) return;
      const controller = new AbortController();
      directoryController = controller;
      const timeout = root.setTimeout(() => controller.abort(), 12000);
      const isCurrent = () => !directoryClosed && directoryKey === key &&
        directoryController === controller && options.readToken() === token;
      try {
        const fetcher = options.fetchImpl || root.fetch?.bind(root);
        const response = await fetcher(BASE + "/transfer-targets", {
          method: "GET", cache: "no-store", credentials: "same-origin", redirect: "error",
          headers: { Authorization: "Bearer " + token, Accept: "application/json" },
          signal: controller.signal
        });
        if (!response.ok) throw new Error("DIRECTORY_UNAVAILABLE");
        const data = await response.json();
        if (data?.success !== true || !Array.isArray(data.data?.targets) || data.data.targets.length > 64) {
          throw new Error("INVALID_DIRECTORY");
        }
        const seen = new Set();
        const rows = data.data.targets.map(row => {
          if (!row || typeof row.agentId !== "string" || !row.agentId.trim() ||
              row.agentId.length > 128 || /[\u0000-\u001f\u007f]/.test(row.agentId) ||
              row.agentId === ownId || seen.has(row.agentId) ||
              typeof row.displayName !== "string" || !row.displayName.trim() ||
              Array.from(row.displayName).length > 120 ||
              !Object.hasOwn(transferRoleLabels, row.role) || typeof row.available !== "boolean") {
            throw new Error("INVALID_DIRECTORY");
          }
          seen.add(row.agentId);
          return { agentId: row.agentId, displayName: row.displayName, role: row.role, available: row.available };
        });
        if (!isCurrent() || controller.signal.aborted) return;
        directoryRows = rows;
        const own = data.data.self;
        directorySelf = own && own.agentId === ownId &&
          typeof own.displayName === "string" && own.displayName.trim() &&
          Array.from(own.displayName).length <= 120 && Object.hasOwn(transferRoleLabels, own.role)
          ? { agentId: own.agentId, displayName: own.displayName, role: own.role } : null;
        directoryFailed = false;
        directoryNextAt = Date.now() + 15000;
      } catch {
        if (isCurrent()) {
          directoryRows = [];
          directorySelf = null;
          directoryFailed = true;
          directoryNextAt = Date.now() + 5000;
        }
      } finally {
        root.clearTimeout(timeout);
        if (directoryController === controller) {
          directoryController = null;
          if (!directoryClosed && directoryKey === key && options.readToken() === token) {
            // A timed-out response is not a valid directory snapshot.
            if (controller.signal.aborted) {
              directoryRows = [];
              directorySelf = null;
              directoryFailed = true;
              directoryNextAt = Date.now() + 5000;
            }
            render(client.snapshot());
          }
        }
      }
    }

    function renderTransferDirectory(state, blocked) {
      const key = !directoryClosed && !state.disposed && state.availability && state.selected?.assignedToMe
        ? state.selected.conversationId : null;
      if (key !== directoryKey) resetTransferDirectory(key);
      if (key && !directoryController && Date.now() >= directoryNextAt) {
        void loadTransferDirectory(key, state.availability.agentId);
      }
      const available = directoryRows.some(row => row.available);
      const placeholder = !key ? "Select a conversation" : directoryFailed ? "Staff list unavailable - retrying" :
        directoryController && !directoryRows.length ? "Loading staff..." :
        !directoryRows.length ? "No other active staff" : !available ? "No staff available to transfer" : "Select staff member";
      const signature = JSON.stringify([placeholder, directoryRows]);
      if (signature !== directorySignature) {
        const previous = target.value;
        const first = el("option", "", placeholder);
        first.value = "";
        first.disabled = true;
        const items = directoryRows.map(row => {
          const option = el("option", "", row.displayName + " - " + transferRoleLabels[row.role] +
            " (" + (row.available ? "Available" : "Unavailable") + ")");
          option.value = row.agentId;
          option.disabled = !row.available;
          return option;
        });
        target.replaceChildren(first, ...items);
        target.value = directoryRows.some(row => row.available && row.agentId === previous) ? previous : "";
        directorySignature = signature;
      }
      // Directory failure must not disable sending replies or other support actions.
      // Keep the list inspectable when all its choices are unavailable.
      target.disabled = blocked || !key || Boolean(directoryController) || !directoryRows.length;
      transfer.disabled = blocked || !key || Boolean(directoryController) ||
        !directoryRows.some(row => row.available && row.agentId === target.value);
    }
    // JCN SMART STAFF TRANSFER UI - END

    // JCN OPTIONAL STAFF INTRODUCTION - BEGIN
    function introductionText(profile, availability) {
      if (!profile || !availability || profile.role !== availability.role ||
          profile.agentId !== availability.agentId || typeof profile.displayName !== "string") return "";
      const name = profile.displayName.trim().split(/\s+/)[0];
      if (!name || name.length > 60 || /[\u0000-\u001f\u007f]/.test(name) || name === "Unnamed") return "";
      return "Hello po! I'm " + name + " from JCN Apparel. How may I assist you today?";
    }
    // JCN QUICK REPLIES - BEGIN
    function canInsertQuickReply(state) {
      return Boolean(state && !state.disposed && !reply.disabled &&
        state.selected?.assignedToMe && state.selected.conversationId === lastSelectedId &&
        !reply.value.trim());
    }
    function renderQuickReplies(state) {
      quickReplies.disabled = !canInsertQuickReply(state);
      quickReplies.title = reply.value.trim() ? "Send or clear your current draft first" : "Insert an editable reply";
    }
    quickReplies.addEventListener("change", () => {
      const label = quickReplies.value;
      quickReplies.value = "";
      const state = client.snapshot();
      if (!canInsertQuickReply(state)) { renderQuickReplies(state); return; }
      const template = quickTemplates.find(row => row[0] === label);
      if (!template) return;
      reply.value = template[1];
      reply.focus();
      renderIntroduction(state);
    });
    // JCN QUICK REPLIES - END
    function renderIntroduction(state) {
      renderQuickReplies(state);
      const text = introductionText(directorySelf, state.availability);
      const canDraft = !state.disposed && !reply.disabled && state.selected?.assignedToMe &&
        state.selected.conversationId === directoryKey && !directoryClosed && !directoryFailed &&
        Boolean(text) && !reply.value.trim();
      introduce.disabled = !canDraft;
      introduce.title = reply.value.trim() ? "Clear or send your existing draft first" :
        text ? "Insert an editable greeting using your name" : "Your staff profile is not available yet";
    }
    introduce.addEventListener("click", () => {
      const state = client.snapshot();
      renderIntroduction(state);
      if (introduce.disabled) return;
      const text = introductionText(directorySelf, state.availability);
      if (!text) return;
      reply.value = text;
      reply.focus();
      renderIntroduction(state);
    });
    reply.addEventListener("input", () => renderIntroduction(client.snapshot()));
    // JCN OPTIONAL STAFF INTRODUCTION - END

    function filterInboxRows(rows, query, filter) {
      const normalize = value => String(value ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();
      const words = normalize(query).split(/\s+/).filter(Boolean);
      return rows.filter(row => {
        const matchesFilter = filter === "all" ||
          (filter === "waiting" && row.state === "waiting") ||
          (filter === "assigned" && row.assignedToMe === true) ||
          (filter === "ai" && row.state === "ai");
        const searchable = normalize([row.customerName || "Customer", String(row.category || "").replaceAll("_", " ")].join(" "));
        return matchesFilter && words.every(word => searchable.includes(word));
      });
    }
    function renderInbox(state) {
      const query = inboxSearch.value;
      const activeFilter = inboxFilter.value;
      const blocked = state.busy || state.disposed;
      const visibleRows = state.disposed ? [] : filterInboxRows(state.inbox, query, activeFilter);
      inboxSearch.disabled = Boolean(state.disposed);
      inboxFilter.disabled = Boolean(state.disposed);
      inboxClear.disabled = Boolean(state.disposed || (!query && activeFilter === "all"));
      const count = state.disposed ? "Support session ended." : visibleRows.length + " of " + state.inbox.length + " on this page" + (state.nextAfterId ? " | More on next page" : "");
      if (inboxCount.textContent !== count) inboxCount.textContent = count;
      // Preserve inbox DOM during unchanged polling responses.
      const nextInboxSignature = JSON.stringify([state.selected?.conversationId, activeFilter, query, state.disposed,
        visibleRows.map(row => [row.conversationId, row.customerName, row.category, row.state, row.assignedToMe, row.hasPendingMessage])]);
      if (nextInboxSignature !== inboxSignature) {
        inboxSignature = nextInboxSignature;
        const scroll = list.scrollTop;
        list.replaceChildren();
        for (const row of visibleRows) {
          const node = button("", "ss-conversation ss-messenger-row");
          node.dataset.unreadConversation=row.conversationId;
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
        if (!visibleRows.length) list.append(el("p", "ss-muted", state.disposed ? "Support session ended." : state.inbox.length ? "No matching conversations on this page." : "No conversations on this page."));
        list.scrollTop = scroll;
      }
      for (const node of list.querySelectorAll("button.ss-conversation")) node.disabled = blocked;
      decorateUnreadInbox();
    }
    function updateInboxFilter() {
      if (client) renderInbox(client.snapshot());
    }
    inboxSearch.addEventListener("input", updateInboxFilter);
    inboxFilter.addEventListener("change", updateInboxFilter);
    inboxClear.addEventListener("click", () => {
      inboxSearch.value = "";
      inboxFilter.value = "all";
      updateInboxFilter();
      inboxSearch.focus();
    });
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

      unreadInboxState=state;
      unreadStaffSelected=!state.disposed&&!state.error&&state.selected?.assignedToMe?state.selected.conversationId:null;
      unreadUi.context(!state.disposed&&!state.error?{token:options.readToken(),ids:state.inbox.filter(r=>r.assignedToMe).map(r=>r.conversationId),selected:unreadStaffSelected}:null);
      renderInbox(state);

      const selected = state.selected;
      typingUi.context(!state.disposed && !state.error && selected?.assignedToMe && selected.state === "human" ? {id:selected.conversationId,version:selected.version,token:options.readToken()}:null);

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
          : selected.canPreview
          ? "AI handling · Read-only until you accept."
          : "Conversation not assigned. Click again to retry."
        : "Select a customer conversation to start live support.";
      if (selected?.canPreview && !selected.assignedToMe) {
        accept.disabled = blocked || !state.availability?.accepting || state.availability.availability !== "available";
        chatStatus.append(" ", accept);
      }
      earlier.disabled = blocked;
      const signature = JSON.stringify([
        selectedId, displayName(selected), state.beforeMessageId, state.messages
      ]);

      if (signature !== historySignature) {

        const changedConversation = historyConversation !== selectedId;
        const nearBottom = history.scrollHeight - history.scrollTop - history.clientHeight < 80;
        const previousScroll = history.scrollTop;
        historyConversation = selectedId;
        historySignature = signature;

        const oldHeight = history.scrollHeight;
        const loadingOlder = !changedConversation && history.firstChild === earlier && history.scrollTop < 80;
        history.replaceChildren();
        if (state.beforeMessageId) history.append(earlier);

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
          if(row.senderType==="customer") bubble.dataset.jcnUnreadMessage=row.id;
          history.append(bubble);
        }

        history.scrollTop = loadingOlder ? previousScroll + history.scrollHeight - oldHeight :
          changedConversation || nearBottom ? history.scrollHeight : previousScroll;
      }

      composer.hidden = !selected?.assignedToMe;

      for (const node of [
        reply, send, target, transfer, returnAi, resolve
      ]) {
        node.disabled = (node === reply && state.backgroundRefresh ? state.disposed : blocked) || !selected?.assignedToMe;
      }

      renderTransferDirectory(state, blocked);
      renderIntroduction(state);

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

      typingUi.stop();
      const result = await run(() =>
        client.mutate("reply", value)
      );

      if (result?.confirmed) {
        reply.value = "";
        renderIntroduction(client.snapshot());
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

    target.addEventListener("change", () => render(client.snapshot()));
    transfer.addEventListener("click", () => {
      const row = directoryRows.find(item => item.available && item.agentId === target.value);
      if (!transfer.disabled && row) void confirmedAction("transfer",
        "Transfer this conversation to " + row.displayName + " (" + transferRoleLabels[row.role] + ")?",
        "Transfer conversation", row.agentId);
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
      typingUi.destroy();
      unreadUi.destroy();
      supportSound.destroy();

      directoryClosed = true;
      resetTransferDirectory();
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
      refresh: client.refresh,

      recoveryState() {
        const state = client.snapshot();

        return {
          disposed: state.disposed,
          error: state.error,
          ready: Boolean(state.availability),
          busy: state.busy
        };
      }
    });
  }

  return Object.freeze({
    createClient,
    mount
  });

});
