/* ============================================
   JCN AI ASSISTANT - PRIVATE CUSTOMER CHATBOT
   Each signed-in customer has separate history.
============================================ */

const JCN_CHAT_API =
  ["localhost","127.0.0.1"].includes(location.hostname) &&
  location.port==="5500"
    ? "/api/chatbot"
    : "/api/chatbot";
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

async function initializeJCNChatbot() {

  // Explicit local UI preview only.
  if (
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
    const response = await fetch(fragmentURL);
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
      toggle.setAttribute("aria-label", open ? "Minimize JCN AI Assistant" : "Open JCN AI Assistant");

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
      item.textContent = String(text);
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
    console.log("JCN AI Assistant initialized for the signed-in customer.");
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
