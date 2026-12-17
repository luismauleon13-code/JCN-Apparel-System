/* ============================================
   JCN AI ASSISTANT - PRIVATE CUSTOMER CHATBOT
   Each signed-in customer has separate history.
============================================ */

const JCN_IS_LOCAL = [
  "localhost",
  "127.0.0.1"
].includes(location.hostname);

const JCN_API_ORIGIN = location.origin;

const JCN_CHAT_API =
  `${JCN_API_ORIGIN}/api/chatbot`;

const JCN_CHAT_STORAGE_PREFIX = "jcnChatHistory_customer_";
const JCN_CHAT_HISTORY_LIMIT = 20;
const JCN_CHAT_TIMEOUT_MS = 20000;

function jcnReadCustomerSession() {
  let user = null;

  try {
    user = JSON.parse(localStorage.getItem("customerUser") || "null");
  } catch (error) {
    console.warn("Invalid customer session data:", error);
  }

  const token = localStorage.getItem("customerToken");
  const id = user && (user.id || user.user_id);

  // Do NOT use a shared storage key or username/email as a fallback.
  if (!token || !id || (typeof id !== "string" && typeof id !== "number")) {
    return null;
  }

  return {
    id: String(id),
    token,
    storageKey: JCN_CHAT_STORAGE_PREFIX + String(id)
  };
}

function jcnReadHistory(key) {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || "[]");

    if (!Array.isArray(raw)) return [];

    return raw.filter(item =>
      item &&
      (item.role === "user" || item.role === "assistant") &&
      typeof item.content === "string"
    ).slice(-JCN_CHAT_HISTORY_LIMIT);
  } catch (error) {
    console.warn("Unable to read customer chat history:", error);
    return [];
  }
}

function jcnSaveHistory(key, history) {
  try {
    localStorage.setItem(key, JSON.stringify(history.slice(-JCN_CHAT_HISTORY_LIMIT)));
  } catch (error) {
    console.warn("Unable to save customer chat history:", error);
  }
}

// JCN SMART SUPPORT UI BOOTSTRAP - BEGIN
// Local preview opt-in only.
// Existing chatbot stays the default.

const jcnSmartSupportScriptUrl =
  document.currentScript?.src || null;

let jcnSmartSupportMountPromise = null;

function jcnSmartSupportLocalPreviewEnabled() {

  return (
    ["localhost", "127.0.0.1"]
      .includes(location.hostname) &&

    new URLSearchParams(location.search)
      .get("jcnSmartSupport") === "1"
  );
}

function jcnSmartSupportLoadAsset(relative, css = false) {

  return new Promise((resolve, reject) => {

    if (!jcnSmartSupportScriptUrl) {
      return reject(new Error("Missing script URL"));
    }

    const url = new URL(
      relative,
      jcnSmartSupportScriptUrl
    );

    if (url.origin !== location.origin) {
      return reject(new Error("Invalid asset origin"));
    }

    const element = document.createElement(
      css ? "link" : "script"
    );

    if (css) {

      element.rel = "stylesheet";
      element.href = url.href;

    } else {

      element.src = url.href;
      element.async = true;
    }

    element.onload = resolve;

    element.onerror = () => {

      element.remove();

      reject(
        new Error("Smart Support asset unavailable")
      );
    };

    document.head.append(element);
  });
}

async function jcnSmartSupportTryMount() {

  if (!jcnSmartSupportLocalPreviewEnabled()) {
    return false;
  }

  if (jcnSmartSupportMountPromise) {
    return jcnSmartSupportMountPromise;
  }

  if (!jcnReadCustomerSession()) {
    return false;
  }

  jcnSmartSupportMountPromise = (async () => {

    try {

      await jcnSmartSupportLoadAsset(
        "../css/jcn-smart-support.css",
        true
      );

      await jcnSmartSupportLoadAsset(
        "./jcn-smart-support-client.js"
      );

      await jcnSmartSupportLoadAsset(
        "./jcn-smart-support-ui.js"
      );

      if (!jcnReadCustomerSession()) {
        return false;
      }

      window.JCNSmartSupportUI.mount({

        classicAppearance: true,
        readSession:
          jcnReadCustomerSession
      });

      return true;

    } catch {

      console.warn(
        "Smart Support preview could not initialize."
      );

      // No Smart Support message is sent
      // during initialization.
      // Legacy chatbot remains available.

      return false;
    }

  })();

  return jcnSmartSupportMountPromise;
}
// JCN SMART SUPPORT UI BOOTSTRAP - END

// JCN STRUCTURED RESPONSE FORMATTER - BEGIN

function jcnFormatAssistantReply(target, raw) {

  const value = String(raw ?? "");
  const doc = target.ownerDocument;

  const lines = value.split(/\r?\n/);

  function el(tag, className, content) {
    const node = doc.createElement(tag);
    node.className = className;

    if (content !== undefined) {
      node.textContent = String(content);
    }

    return node;
  }

  function card(title, label) {

    const box = el("span", "jcn-reply-card");

    box.append(
      el("span", "jcn-reply-label", label),
      el("strong", "jcn-reply-title", title)
    );

    return box;
  }

  const sharedNote =
    "These quantities are shared across listed colors; " +
    "an exact color-size quantity is not recorded.";

  const fragment = doc.createDocumentFragment();

  let recognized = false;
  let sharedStock = false;

  for (const rawLine of lines) {

    const line = rawLine.trim();

    if (!line) continue;

    // PRODUCT STOCK

    const stock = line.match(
      /^(.+?)\s*\u2014\s*(shared-size|exact color-size) stock:\s*(.+)$/i
    );

    if (stock) {

      const box = card(
        stock[1],
        stock[2] === "shared-size"
          ? "SHARED-SIZE STOCK"
          : "EXACT COLOR-SIZE STOCK"
      );

      let body = stock[3];

      if (
        stock[2] === "shared-size" &&
        body.includes(sharedNote)
      ) {
        body = body.replace(sharedNote, "");
        sharedStock = true;
      }

      const grid = el("span", "jcn-reply-grid");
      const extra = [];

      let quantityCount = 0;

      for (const part of body.split(";")) {

        const entry = part.trim();

        if (!entry) continue;

        const match = entry.match(
          /^(.+?):\s*(\d+)\.?$/
        );

        if (!match) {
          extra.push(entry);
          continue;
        }

        const cell = el("span", "jcn-reply-size");

        cell.append(
          el("strong", "", match[1]),
          el(
            "span",
            "jcn-reply-quantity",
            match[2] + " pcs"
          )
        );

        grid.appendChild(cell);
        quantityCount++;
      }

      if (quantityCount > 0) {

        box.appendChild(grid);

        for (const note of extra) {
          box.appendChild(
            el("span", "jcn-reply-note", note)
          );
        }

        fragment.appendChild(box);
        recognized = true;
        continue;
      }
    }

    // PRODUCT PRICING

    const price = line.match(
      /^(.+?):\s*PHP\s+([\d,]+\.\d{2})(.*)$/i
    );

    if (price) {

      const box = card(price[1], "CATALOG PRICE");

      box.appendChild(
        el(
          "strong",
          "jcn-reply-price",
          "\u20b1" + price[2]
        )
      );

      if (price[3].trim()) {
        box.appendChild(
          el(
            "span",
            "jcn-reply-note",
            price[3].trim()
          )
        );
      }

      fragment.appendChild(box);

      recognized = true;
      continue;
    }

    // LISTED PRODUCT COLORS AND SIZES

    const options = line.match(
      /^(.+?):\s*(Listed (?:colors|sizes):.+)$/i
    );

    if (options) {

      const box = card(
        options[1],
        "PRODUCT OPTIONS"
      );

      for (const entry of options[2].split(";")) {

        const match = entry.trim().match(
          /^(Listed colors|Listed sizes):\s*(.+)$/i
        );

        if (!match) {

          box.appendChild(
            el("span", "jcn-reply-note", entry)
          );

          continue;
        }

        box.appendChild(
          el("strong", "jcn-reply-option-label", match[1])
        );

        const tags = el("span", "jcn-reply-tags");

        for (const item of match[2].split(",")) {

          tags.appendChild(
            el(
              "span",
              "jcn-reply-tag",
              item.trim()
            )
          );
        }

        box.appendChild(tags);
      }

      fragment.appendChild(box);

      recognized = true;
      continue;
    }

    // DISCLAIMERS AND NORMAL TEXT

    const isNotice =
      /^(Stock was checked|Catalog garment prices|Showing up to|These are catalog options|Listed catalog prices)/i
        .test(line);

    fragment.appendChild(
      el(
        "span",
        isNotice
          ? "jcn-reply-note"
          : "jcn-reply-paragraph",
        line
      )
    );
  }

  // Preserve normal messages exactly as received.

  if (!recognized) {
    target.textContent = value;
    return;
  }

  if (sharedStock) {

    fragment.appendChild(
      el(
        "span",
        "jcn-reply-note",
        "For shared-size stock above: " + sharedNote
      )
    );
  }

  target.classList.add("jcn-reply-structured");
  target.replaceChildren(fragment);
}

// JCN STRUCTURED RESPONSE FORMATTER - END

async function initializeJCNChatbot() {

  // JCN LOCAL ALL COMMERCE SUPPORT
  const useManualSupport =
    ((JCN_IS_LOCAL && ["5000", "5500"].includes(location.port)) ||
      (!JCN_IS_LOCAL && location.protocol === "https:" && ["", "443"].includes(location.port))) &&
    ["dashboard.html","customer-shop.html","customer-notifications.html","customer-cart.html","customer-checkout.html","customer-orders.html","customer-profile.html"].includes(location.pathname.split("/").pop());

  if (
    !useManualSupport &&
    jcnSmartSupportLocalPreviewEnabled() &&
    await jcnSmartSupportTryMount()
  ) {
    return;
  }


  if (document.getElementById("jcnChatbotContainer")) return;

  // Hide chatbot outside an authenticated customer session.
  const session = jcnReadCustomerSession();
  if (!session) {
    console.info("JCN chatbot: customer login required.");
    return;
  }

  try {
    const fragmentURL = new URL("chatbot.html", document.baseURI);
    const response = await fetch(fragmentURL, { cache: "no-store" });
    if (!response.ok) {
      throw new Error(`Chatbot HTML not found: HTTP ${response.status}`);
    }

    // If the account changed while the HTML was loading, do not mount old chat.
    const currentSession = jcnReadCustomerSession();
    if (!currentSession || currentSession.id !== session.id || currentSession.token !== session.token) {
      return;
    }

    const container = document.createElement("div");
    container.id = "jcnChatbotContainer";
    container.innerHTML = await response.text();
    document.body.appendChild(container);

    const toggle = container.querySelector("#jcnChatToggle");
    const chatWindow = container.querySelector("#jcnChatWindow");
    const close = container.querySelector("#jcnChatClose");
    const messages = container.querySelector("#jcnChatMessages");
    const form = container.querySelector("#jcnChatForm");
    const input = container.querySelector("#jcnChatInput");
    const send = container.querySelector("#jcnChatSend");
    const status = container.querySelector("#jcnChatStatus");
    const shortcuts = container.querySelectorAll("[data-jcn-question]");

    if ([toggle, chatWindow, close, messages, form, input, send, status].some(element => !element)) {
      throw new Error("Missing required chatbot HTML elements.");
    }



// ==========================================
// JCN MANUAL SMART SUPPORT INTEGRATION
// ==========================================

if (useManualSupport) {

  await jcnSmartSupportLoadAsset(
    "./jcn-smart-support-client.js"
  );

  const current = jcnReadCustomerSession();

  if (
    !current ||
    current.id !== session.id ||
    current.token !== session.token
  ) {
    container.remove();
    return;
  }

  const get = id => container.querySelector("#" + id);

  const availability = get("jcnChatAvailability");
  const indicator = get("jcnChatOnlineIndicator");
  const info = get("jcnChatConversationInfo");
  const stateText = get("jcnChatConversationState");

  const refresh = get("jcnChatRefresh");
  const retryArea = get("jcnChatRetryArea");
  const retry = get("jcnChatRetry");

  const resolvedArea = get("jcnChatResolvedArea");
  const startNew = get("jcnChatNewConversation");
  const older = get("jcnChatLoadOlder");

  const required = [
    availability,
    indicator,
    info,
    stateText,
    refresh,
    retryArea,
    retry,
    resolvedArea,
    startNew,
    older
  ];

  if (required.some(node => !node)) {
    throw new Error(
      "Updated chatbot.html is required."
    );
  }

  let client;
  let destroyed = false;
  let messageSignature = "";

  const welcome =
    "Hello po! Welcome to JCN Apparel Printing Services. " +
    "I can help you with products, prices, stock, " +
    "customization, payments, delivery and order tracking.";

  const states = {
    ai: "AI assistant active",
    waiting: "Waiting for staff assistance",
    human: "Live staff connected",
    resolved: "Conversation resolved",
    offline: "Customer Support"
  };

  const colors = {
    ai: "#35c66f",
    waiting: "#f4bd50",
    human: "#60a5fa",
    resolved: "#9ca3af",
    offline: "#9ca3af"
  };

  const errors = {
    HTTP_404: "Smart Support API is unavailable.",
    HTTP_409: "Support is disabled or conversation changed. Refresh and try again.",
    HTTP_503: "Customer support is temporarily unavailable.",
    CONNECTION_ERROR: "Cannot connect to the support server.",
    REQUEST_TIMEOUT: "Connection timed out. Please try again.",
    HISTORY_CHANGED: "Refresh before loading older messages.",
    STALE_RESPONSE: "Refresh the conversation.",
    PENDING_MESSAGE: "Retry or confirm your previous message first.",
    SESSION_REQUIRED: "Please sign in again."
  };

  function supportFetch(path, options) {

    const url = new URL(path, JCN_API_ORIGIN);
    const base = "/api/customer/support/conversations";

    if (
      url.origin !== JCN_API_ORIGIN ||
      !(
        url.pathname === base ||
        url.pathname.startsWith(base + "/")
      )
    ) {
      throw new Error("Invalid support endpoint.");
    }

    // Process only the authenticated customer's own conversation.
    // Keep older history pages read-only and leave local polling unchanged by default.
    const useRequestSync = !JCN_IS_LOCAL ||
      new URLSearchParams(location.search).get("jcnRequestSync") === "1";
    if (useRequestSync && options?.method === "GET" &&
        /^\/api\/customer\/support\/conversations\/[0-9a-f-]{36}\/messages$/i.test(url.pathname) &&
        !url.searchParams.has("beforeMessageId")) {
      url.pathname = url.pathname.replace(/\/messages$/, "/sync");
      return fetch(url.href, { ...options, method: "POST", credentials: "omit", redirect: "error" });
    }
    return fetch(url.href, {
      ...options,
      credentials: "omit",
      redirect: "error"
    });
  }

  function renderMessage(content, sender, createdAt) {

    const roles = {
      customer: "user",
      ai: "bot",
      agent: "agent",
      system: "system"
    };

    const bubble = document.createElement("div");

    bubble.className =
      "jcn-msg jcn-msg-" + (roles[sender] || "bot");

    if (sender === "agent") {

      const name = document.createElement("span");
      name.className = "jcn-chat-sender";
      name.textContent = "JCN Customer Service";

      bubble.appendChild(name);
    }

    const text = document.createElement("span");
    if (sender === "ai") {
          jcnFormatAssistantReply(text, content);
        } else {
          text.textContent = String(content);
        }

    bubble.appendChild(text);

    if (createdAt) {

      const time = document.createElement("small");

      time.className = "jcn-chat-message-time";

      time.textContent = new Date(
        createdAt
      ).toLocaleTimeString("en-PH", {
        hour: "numeric",
        minute: "2-digit"
      });

      bubble.appendChild(time);
    }

    messages.appendChild(bubble);
  }

  function destroy() {

    if (destroyed) return;
    destroyed = true;

    window.removeEventListener("storage", checkSession);
    window.removeEventListener("focus", checkSession);
    window.removeEventListener("pagehide", destroy);
    document.removeEventListener("visibilitychange", visibilityChanged);
    document.removeEventListener("keydown", handleEscape);

    client?.dispose();
    container.remove();
  }

  function render(snapshot) {

    if (destroyed) return;

    if (snapshot.disposed) {
      destroy();
      return;
    }

    const state =
      snapshot.conversation?.state || "offline";

    const isResolved = state === "resolved";
    const hasPending = Boolean(snapshot.pending);

    const connected = Boolean(
      snapshot.conversation &&
      !snapshot.lastError
    );

    const locked =
      snapshot.busy || hasPending || isResolved;

    chatWindow.dataset.supportState = state;

    availability.textContent = snapshot.lastError ? "Support connection unavailable" : states[state];
    indicator.style.color = colors[snapshot.lastError ? "offline" : state];

    const dot = container.querySelector(".jcn-chat-dot");

    if (dot) {
      dot.style.backgroundColor = colors[snapshot.lastError ? "offline" : state];
    }

    info.hidden = ![
      "waiting",
      "human"
    ].includes(state);

    stateText.textContent = states[state];

    input.disabled = isResolved;
    send.disabled = !connected || locked;

    shortcuts.forEach(button => {
      button.disabled = !connected || locked;
    });


    refresh.disabled = snapshot.busy;
    refresh.hidden = true;

    retryArea.hidden = !hasPending;
    retry.disabled = snapshot.busy;

    resolvedArea.hidden = !isResolved;
    startNew.disabled = snapshot.busy || hasPending;

    older.hidden =
      !snapshot.nextBeforeMessageId ||
      snapshot.messages.length >= 500;

    older.disabled = snapshot.busy;

    const signature = JSON.stringify([
      snapshot.conversation?.conversationId,
      snapshot.messages
    ]);

    if (signature !== messageSignature) {

      const previousHeight = messages.scrollHeight;
      const previousTop = messages.scrollTop;

      const nearBottom =
        previousHeight -
        previousTop -
        messages.clientHeight < 70;

      messages.replaceChildren();

      if (!snapshot.messages.length) {

        renderMessage(welcome, "ai");

      } else {

        [...snapshot.messages]
          .reverse()
          .forEach(message => {

            renderMessage(
              message.content,
              message.senderType,
              message.createdAt
            );
          });
      }

      messageSignature = signature;

      messages.scrollTop = nearBottom
        ? messages.scrollHeight
        : Math.max(
            0,
            previousTop +
            messages.scrollHeight -
            previousHeight
          );
    }

    status.textContent = snapshot.lastError
      ? errors[snapshot.lastError] ||
        "Unable to synchronize conversation."
      : snapshot.busy && (!connected || hasPending)
      ? "Synchronizing..."
      : hasPending
      ? "Message not yet confirmed. Retry or refresh."
      : state === "waiting"
      ? "Waiting for staff assistance..."
      : state === "human"
      ? "Live customer support"
      : state === "ai"
      ? "Automated customer support"
      : states[state];

    if (
      snapshot.lastError &&
      !snapshot.conversation &&
      !snapshot.busy &&
      snapshot.polling
    ) {
      client.stopPolling();
    }
  }

  client = window.JCNSmartSupportClient.create({

    readSession: jcnReadCustomerSession,

    fetchImpl: supportFetch,

    pollMs: 3000,

    requestTimeoutMs: 30000,

    onChange: render

  });

  function checkSession() {

    if (destroyed) return;

    const snapshot = client.snapshot();

    if (snapshot.disposed) {
      destroy();
    }
  }

  async function run(action) {

    if (destroyed) return false;

    const snapshot = client.snapshot();

    if (snapshot.busy || snapshot.disposed) {
      return false;
    }

    try {

      await action();

      return true;

    } catch {

      if (!destroyed) {
        render(client.snapshot());
      }

      return false;
    }
  }

  async function refreshConversation() {

    const success = await run(
      () => client.refresh()
    );

    if (
      success &&
      !destroyed &&
      !chatWindow.hidden &&
      !document.hidden &&
      client.snapshot().conversation?.state !== "resolved"
    ) {
      client.startPolling();
    }
  }

  function setSupportOpen(open) {

    checkSession();

    if (destroyed) return;

    chatWindow.hidden = !open;

    toggle.setAttribute(
      "aria-expanded",
      String(open)
    );

    toggle.setAttribute(
      "aria-label",
      open
        ? "Minimize JCN Smart Support"
        : "Open JCN Smart Support"
    );

    if (open) {

      messages.scrollTop = messages.scrollHeight;

      void refreshConversation();

    } else {

      client.stopPolling();
      toggle.focus();
    }
  }

  async function sendSupportMessage(rawText) {

    const content = String(rawText || "").trim();

    if (
      destroyed ||
      send.disabled ||
      !content
    ) return;

    if (content.length > 600) {

      status.textContent =
        "Maximum 600 characters per message.";

      return;
    }

    const success = await run(
      () => client.send(content)
    );

    if (destroyed) return;

    if (
      success ||
      client.snapshot().pending?.content === content
    ) {

      if (input.value.trim() === content) {
        input.value = "";
      }

      messages.scrollTop = messages.scrollHeight;
    }

    if (!input.disabled) {
      input.focus();
    }
  }

  toggle.addEventListener("click", () => {

    setSupportOpen(chatWindow.hidden);

  });

  close.addEventListener("click", () => {

    setSupportOpen(false);

  });

  form.addEventListener("submit", event => {

    event.preventDefault();

    void sendSupportMessage(input.value);

  });

  shortcuts.forEach(button => {

    button.addEventListener("click", () => {

      void sendSupportMessage(
        button.dataset.jcnQuestion
      );

    });
  });


  refresh.addEventListener("click", () => {

    void refreshConversation();

  });

  retry.addEventListener("click", () => {

    void run(() => client.retryPending());

  });

  older.addEventListener("click", () => {

    void run(() => client.loadOlder());

  });

  startNew.addEventListener("click", async () => {

    const success = await run(
      () => client.newConversation()
    );

    if (
      success &&
      !destroyed &&
      !chatWindow.hidden &&
      !document.hidden
    ) {
      client.startPolling();
    }

  });

  function handleEscape(event) {

    if (
      event.key === "Escape" &&
      !chatWindow.hidden
    ) {
      setSupportOpen(false);
    }
  }

  function visibilityChanged() {

    checkSession();

    if (destroyed) return;

    if (document.hidden) {

      client.stopPolling();

    } else if (!chatWindow.hidden) {

      void refreshConversation();
    }
  }

  document.addEventListener("keydown", handleEscape);

  document.addEventListener(
    "visibilitychange",
    visibilityChanged
  );

  window.addEventListener("storage", checkSession);
  window.addEventListener("focus", checkSession);
  window.addEventListener("pagehide", destroy);

  chatWindow.hidden = true;

  render(client.snapshot());

  console.log(
    "JCN Classic Smart Support initialized."
  );

  return;
}

// ==========================================
// END MANUAL SMART SUPPORT INTEGRATION
// ==========================================


    let busy = false;
    let history = jcnReadHistory(session.storageKey);
    let activeController = null;

    function belongsToCurrentCustomer() {
      const current = jcnReadCustomerSession();
      return Boolean(current && current.id === session.id && current.token === session.token);
    }

    function saveHistory() {
      if (!belongsToCurrentCustomer()) return;
      jcnSaveHistory(session.storageKey, history);
    }

    function setOpen(open) {
      if (!belongsToCurrentCustomer()) {
        activeController?.abort();
        container.remove();
        return;
      }

      chatWindow.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.setAttribute("aria-label", open ? "Minimize JCN Smart Support" : "Open JCN Smart Support");

      if (open) {
        input.focus();
        messages.scrollTop = messages.scrollHeight;
      } else {
        toggle.focus();
      }
    }

    toggle.addEventListener("click", () => setOpen(chatWindow.hidden));
    close.addEventListener("click", () => setOpen(false));

    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && container.isConnected && !chatWindow.hidden) {
        setOpen(false);
      }
    });

    function addMessage(text, role) {
      if (!belongsToCurrentCustomer() || !container.isConnected) return;
      const item = document.createElement("div");
      item.className = `jcn-msg jcn-msg-${role}`;
      if (role === "bot") {
          jcnFormatAssistantReply(item, text);
        } else {
          item.textContent = String(text);
        }
      messages.appendChild(item);
      messages.scrollTop = messages.scrollHeight;
    }

    function addDesignAction(rawConcept,fromPending=false){

      const helper=window.JCNChatDesign;

      if(!helper || !belongsToCurrentCustomer()){
        return;
      }

      let concept;

      try{
        concept=helper.validate(rawConcept);
      }catch{
        return;
      }

      const card=document.createElement("div");
      card.className="jcn-msg jcn-msg-bot";

      const title=document.createElement("strong");
      title.textContent=concept.title;

      const sample=document.createElement("p");
      sample.textContent=concept.text;
      sample.style.cssText=
        "font-size:18px;font-weight:700;color:#b99a43;"+
        "overflow-wrap:anywhere;margin:8px 0;";

      const description=document.createElement("p");
      description.textContent=concept.description;

      const note=document.createElement("small");
      note.textContent=
        "Adds editable front text. Existing artwork is preserved.";

      const button=document.createElement("button");
      button.type="button";

      const inStudio=Boolean(window.JCNStudioAIDesign);

      button.textContent=inStudio
        ? "Apply Design to Studio"
        : "Open Studio to Apply";

      button.style.cssText=
        "display:block;width:100%;margin-top:10px;"+
        "padding:9px;border:1px solid #d4af37;"+
        "background:#d4af37;color:#141414;"+
        "font-weight:700;border-radius:7px;cursor:pointer;";

      button.addEventListener("click",()=>{

        if(!belongsToCurrentCustomer() || button.disabled){
          return;
        }

        button.disabled=true;

        try{

          if(window.JCNStudioAIDesign){

            const result=window.JCNStudioAIDesign.apply(
              concept
            );

            if(result?.success!==true){
              throw Error("The design could not be applied.");
            }

            if(fromPending){
              try{
                helper.clear(sessionStorage);
              }catch{}
            }

            button.textContent="Design Added";
            note.textContent=
              "Added as an editable text layer. You can undo it.";

            status.textContent="Design added to Studio.";

            setOpen(false);

            return;
          }

          if(!window.confirm(
            "Open Customization Studio with this design suggestion?"
          )){
            button.disabled=false;
            return;
          }

          helper.save(
            sessionStorage,
            session.id,
            concept
          );

          const target=new URL(
            "jcn-customize-v2-phase1.html",
            document.baseURI
          );

          if(target.origin!==location.origin){
            throw Error("Invalid Studio destination.");
          }

          location.assign(target.href);

        }catch(error){

          status.textContent=error.message;
          note.textContent=error.message;
          button.disabled=false;
        }
      });

      card.append(
        title,sample,description,note,button
      );

      messages.appendChild(card);
      messages.scrollTop=messages.scrollHeight;
    }

    function displayHistory() {
      messages.replaceChildren();
      if (history.length) {
        history.forEach(item => addMessage(item.content, item.role === "assistant" ? "bot" : "user"));
      } else {
        addMessage(
          "Hello po! 👋 Welcome to JCN Apparel Printing Services. " +
          "I can help you with order tracking, clothing customization, " +
          "and payment methods. Ano po ang concern ninyo?",
          "bot"
        );
      }
    }

    displayHistory();

    if(window.JCNStudioAIDesign && window.JCNChatDesign){

      const pending=window.JCNChatDesign.load(
        sessionStorage,
        session.id
      );

      if(pending){

        addDesignAction(pending,true);

        setOpen(true);

        status.textContent=
          "Validate your garment and open Design before applying the suggestion.";
      }
    }

    function setBusy(value) {
      busy = value;
      send.disabled = value;
      input.disabled = value;
      shortcuts.forEach(button => { button.disabled = value; });
    }

    async function sendMessage(rawText) {
      const message = String(rawText || "").trim();
      if (!message || busy || !belongsToCurrentCustomer()) return;

      if (message.length > 600) {
        status.textContent = "Maximum 600 characters per message.";
        return;
      }

      input.value = "";
      status.textContent = "";
      addMessage(message, "user");

      const previousHistory = history.slice(-10);
      history.push({ role: "user", content: message });
      history = history.slice(-JCN_CHAT_HISTORY_LIMIT);
      saveHistory();
      setBusy(true);
      status.textContent = "JCN Assistant is typing...";

      const controller = new AbortController();
      activeController = controller;
      const timeoutId = setTimeout(() => controller.abort(), JCN_CHAT_TIMEOUT_MS);

      try {
        const apiResponse = await fetch(JCN_CHAT_API, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session.token}`
          },
          body: JSON.stringify({ message, history: previousHistory }),
          signal: controller.signal
        });

        const data = await apiResponse.json().catch(() => null);

        if (!belongsToCurrentCustomer() || !container.isConnected) return;

        if (!apiResponse.ok || !data || data.success === false) {
          throw new Error(data?.message || `Chatbot HTTP ${apiResponse.status}`);
        }

        const reply = data.reply || data.response || data.message;
        if (typeof reply !== "string" || !reply.trim()) {
          throw new Error("The chatbot returned an empty reply.");
        }

        addMessage(reply, "bot");

        if(data.design_concept){
          addDesignAction(data.design_concept);
        }
        history.push({ role: "assistant", content: reply });
        history = history.slice(-JCN_CHAT_HISTORY_LIMIT);
        saveHistory();

        status.textContent = data.mode === "catalog-ai"
          ? "AI-generated design concept"
          : data.design_source === "template"
          ? "Built-in design suggestion"
          : data.mode === "catalog"
          ? "Based on current product catalog"
          : data.mode === "faq" || data.category
          ? "Automated customer support"
          : "";
      } catch (error) {
        if (!belongsToCurrentCustomer() || !container.isConnected) return;
        console.error("JCN CHATBOT ERROR:", error);
        const errorMessage = error.name === "AbortError"
          ? "Sorry po! The chatbot took too long to respond. Please try again."
          : "Sorry po! Hindi makakonekta sa chatbot service. Please try again.";
        addMessage(errorMessage, "bot");
        status.textContent = "Connection problem";
      } finally {
        clearTimeout(timeoutId);
        if (activeController === controller) activeController = null;
        if (belongsToCurrentCustomer() && container.isConnected) {
          setBusy(false);
          if (!chatWindow.hidden) input.focus();
        }
      }
    }

    form.addEventListener("submit", event => {
      event.preventDefault();
      sendMessage(input.value);
    });

    shortcuts.forEach(button => {
      button.addEventListener("click", () => sendMessage(button.dataset.jcnQuestion));
    });

    // Session changes in another tab: remove old account's visible messages.
    window.addEventListener("storage", event => {
      if (event.key === "customerUser" || event.key === "customerToken") {
        if (!belongsToCurrentCustomer()) {
          activeController?.abort();
          container.remove();
        }
      }
    });

    setOpen(false);
    console.log("JCN Smart Support initialized for the signed-in customer.");
  } catch (error) {
    console.error("JCN CHATBOT INITIALIZATION ERROR:", error);
    document.getElementById("jcnChatbotContainer")?.remove();
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initializeJCNChatbot, { once: true });
} else {
  initializeJCNChatbot();
}
