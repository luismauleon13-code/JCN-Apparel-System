(function (root, factory) {

  "use strict";

  const api = factory(root);

  if (
    typeof module === "object" &&
    module.exports
  ) {

    module.exports = api;

  } else {

    root.JCNSmartSupportUI = api;
  }

})(globalThis, function (root) {

  "use strict";

  function presentation(snapshot) {

    if (snapshot.disposed) {

      return {
        label: "Session ended",
        tone: "offline"
      };
    }

    switch (snapshot.conversation?.state) {

      case "ai":

        return {
          label: "JCN AI Assistant",
          tone: "ai"
        };

      case "waiting":

        return {
          label: "Waiting for customer service",
          tone: "waiting"
        };

      case "human":

        return {
          label: "Connected to a human agent",
          tone: "human"
        };

      case "resolved":

        return {
          label: "Conversation resolved",
          tone: "resolved"
        };

      default:

        return {
          label: snapshot.busy
            ? "Connecting..."
            : "Customer service",
          tone: "offline"
        };
    }
  }


  function errorMessage(code) {

    const messages = {

      CONNECTION_ERROR:
        "Connection interrupted. Please try again.",

      REQUEST_TIMEOUT:
        "The request took too long. Please try again.",

      HTTP_404:
        "Smart Support is not available yet.",

      HTTP_503:
        "Support is temporarily unavailable.",

      HTTP_409:
        "Conversation changed. Refresh and try again.",

      HISTORY_CHANGED:
        "New messages arrived. Refresh before loading older messages.",

      HISTORY_WINDOW_LIMIT:
        "Maximum history window reached.",

      INVALID_MESSAGE:
        "Please enter a message of 1-600 characters.",

      PENDING_MESSAGE:
        "Confirm your previous message before sending another.",

      STALE_RESPONSE:
        "Please refresh the conversation.",

      BUSY:
        "Please wait for the current request.",

      CONVERSATION_RESOLVED:
        "Start a new conversation to continue."
    };

    return code

      ? messages[code] ||
        "Unable to complete the request."

      : "";
  }


  // Only show a queued-response hint, not an invented typing state.
  function awaitingAiReply(snapshot) {
    if (snapshot.disposed || snapshot.lastError || snapshot.pending ||
        snapshot.conversation?.state !== "ai") return false;
    const latest = snapshot.messages?.[0];
    return latest?.senderType === "customer" && Boolean(latest.id) &&
      !snapshot.messages.some(row =>
        (row.senderType === "ai" || row.senderType === "agent") &&
        row.replyToId === latest.id);
  }

  function controls(snapshot) {

    const resolved =
      snapshot.conversation?.state === "resolved";

    const locked =
      snapshot.busy ||
      snapshot.disposed;

    return {

      canSend:
        !locked &&
        !resolved &&
        !snapshot.pending,

      canRetry:
        !locked &&
        Boolean(snapshot.pending),

      canLoadOlder:
        !locked &&
        Boolean(snapshot.nextBeforeMessageId) &&
        snapshot.messages.length < 500,

      canRefresh:
        !locked,

      canStartNew:
        !locked &&
        resolved &&
        !snapshot.pending
    };
  }


  // JCN SMART SUPPORT DESIGN BRIDGE
  // Reuse the original validated Studio import contract.
  // No new draft format or direct layer mutation.

  function createDesignBridge(options = {}) {

    const {

      readSession,

      isActive = () => true,

      getHelper = () => root.JCNChatDesign,

      getStudio = () => root.JCNStudioAIDesign,

      getStorage = () => root.sessionStorage,

      getLocation = () => root.location,

      confirmAction = message => root.confirm(message),

      navigate = href => root.location.assign(href)

    } = options;

    function fail(code) {

      const error = new Error(code);

      error.code = code;

      return error;
    }

    function identity() {

      const current = readSession();

      if (
        !current ||
        current.id === undefined ||
        current.id === null ||
        !String(current.id).trim() ||
        typeof current.token !== "string" ||
        !current.token.trim()
      ) {

        throw fail("SESSION_REQUIRED");
      }

      return {

        id: String(current.id),

        token: current.token
      };
    }

    const owner = identity();

    function checkSession() {

      const current = identity();

      if (
        !isActive() ||
        current.id !== owner.id ||
        current.token !== owner.token
      ) {

        throw fail("SESSION_CHANGED");
      }
    }

    function prepare(raw) {

      try {

        const helper = getHelper();

        if (typeof helper?.validate !== "function") {
          return null;
        }

        return Object.freeze(
          helper.validate(raw)
        );

      } catch {

        return null;
      }
    }

    function availableStudio() {

      return typeof getStudio()?.apply === "function";
    }

    function activate(raw) {

      checkSession();

      const concept = prepare(raw);

      if (!concept) {

        throw fail("INVALID_DESIGN");
      }

      const studio = getStudio();

      // Existing Studio enforces supported garment,
      // validated variants, Design step and layer limits.

      if (typeof studio?.apply === "function") {

        if (!confirmAction(
          "Add this suggestion as a new editable front text layer?"
        )) {

          return {
            status: "CANCELLED"
          };
        }

        checkSession();

        const result = studio.apply(concept);

        if (result?.success !== true) {

          throw fail("STUDIO_REJECTED");
        }

        return {

          status: "APPLIED"
        };
      }

      const current = new URL(
        getLocation().href
      );

      if (!["http:", "https:"].includes(current.protocol)) {

        throw fail("INVALID_DESTINATION");
      }

      const target = new URL(

        "/customer/html/jcn-customize-v2-phase1.html",

        current.origin
      );

      if (target.origin !== current.origin) {

        throw fail("INVALID_DESTINATION");
      }

      // Do not navigate away from a Studio page
      // whose importer has not initialized yet.

      if (current.pathname === target.pathname) {

        throw fail("STUDIO_NOT_READY");
      }

      if (!confirmAction(
        "Open Customization Studio with this suggestion? This replaces any pending design suggestion, not your existing artwork."
      )) {

        return {
          status: "CANCELLED"
        };
      }

      checkSession();

      const helper = getHelper();

      if (typeof helper?.save !== "function") {

        throw fail("DESIGN_TRANSFER_UNAVAILABLE");
      }

      // Original helper uses a customer-bound,
      // ten-minute pending transfer.

      helper.save(

        getStorage(),

        owner.id,

        concept
      );

      checkSession();

      // Intentionally retain the original Studio URL.
      // Its legacy chatbot restores the pending concept
      // and asks for explicit application.

      navigate(target.href);

      return {

        status: "TRANSFERRED"
      };
    }

    return Object.freeze({

      prepare,

      activate,

      availableStudio
    });
  }

  function mount(options = {}) {

    const {

      classicAppearance = false,
      doc = root.document,

      eventTarget = root,

      readSession,

      fetchImpl,

      randomUUID,

      createClient =
        root.JCNSmartSupportClient?.create

    } = options;

    if (
      !doc?.body ||
      typeof readSession !== "function" ||
      typeof createClient !== "function"
    ) {

      throw new TypeError(
        "Smart Support UI dependencies missing."
      );
    }

    const id = "jcnSmartSupportContainer";

    if (doc.getElementById(id)) {

      throw new Error(
        "Smart Support UI is already mounted."
      );
    }

    let client;

    let destroyed = false;

    let opened = false;

    let messageSignature = "";
    let jumpToLatest = true;
    let lastConversationId = null;

    const completedDesigns = new Set();

    const designBridge = createDesignBridge({

      readSession,

      isActive: () => !destroyed && opened
    });

    function el(
      tag,
      className = "",
      text = ""
    ) {

      const node = doc.createElement(tag);

      if (className) {
        node.className = className;
      }

      node.textContent = text;

      return node;
    }

    function button(
      text,
      className,
      label = text
    ) {

      const node = el(
        "button",
        className,
        text
      );

      node.type = "button";

      node.setAttribute(
        "aria-label",
        label
      );

      return node;
    }

    const container = el(
      "div",
      "jcn-ss-root"
    );

    container.id = id;

    const launcher = button(
      "Support",
      "jcn-ss-launcher",
      "Open JCN Smart Support"
    );

    launcher.id = "jcnSSLauncher";

    launcher.setAttribute(
      "aria-expanded",
      "false"
    );

    const panel = el(
      "section",
      "jcn-ss-panel"
    );

    panel.id = "jcnSSPanel";

    panel.hidden = true;

    panel.setAttribute("role", "region");

    panel.setAttribute(
      "aria-label",
      "JCN Smart Support"
    );

    launcher.setAttribute(
      "aria-controls",
      panel.id
    );

    const header = el(
      "header",
      "jcn-ss-header"
    );

    const logo = el(
      "div",
      "jcn-ss-logo",
      "J"
    );

    logo.setAttribute(
      "aria-hidden",
      "true"
    );

    const heading = el(
      "div",
      "jcn-ss-heading"
    );

    const title = el(
      classicAppearance ? "h4" : "h2",
      "",
      "JCN Smart Support"
    );

    const status = el(
      "div",
      "jcn-ss-status"
    );

    status.id = "jcnSSStatus";

    status.setAttribute(
      "aria-live",
      "polite"
    );

    heading.append(
      title,
      status
    );

    const close = button(
      "×",
      "jcn-ss-close",
      "Close support chat"
    );

    close.id = "jcnSSClose";

    header.append(
      logo,
      heading,
      close
    );

    const toolbar = el(
      "div",
      "jcn-ss-toolbar"
    );

    const older = button(
      "Older messages",
      "jcn-ss-secondary"
    );

    older.id = "jcnSSOlder";

    const refresh = button(
      "Refresh",
      "jcn-ss-secondary"
    );

    refresh.id = "jcnSSRefresh";

    const requestStaff = button("Request staff", "jcn-ss-secondary");
    requestStaff.id = "jcnSSRequestStaff";
    requestStaff.title = "A staff member will join after accepting your request.";
    requestStaff.disabled = true;

    toolbar.append(requestStaff, older, refresh);

    const messages = el(
      "div",
      "jcn-ss-messages"
    );

    messages.id = "jcnSSMessages";

    messages.setAttribute(
      "role",
      "log"
    );

    messages.setAttribute(
      "aria-label",
      "Conversation messages"
    );

    const notice = el(
      "div",
      "jcn-ss-notice"
    );

    notice.setAttribute(
      "aria-live",
      "polite"
    );

    notice.id = "jcnSSNotice";

    const retry = button(
      "Retry message",
      "jcn-ss-action"
    );

    retry.id = "jcnSSRetry";

    const startNew = button(
      "Start new conversation",
      "jcn-ss-action"
    );

    startNew.id = "jcnSSNew";

    const form = el(
      "form",
      "jcn-ss-form"
    );

    form.id = "jcnSSForm";

    const input = el(
      classicAppearance ? "input" : "textarea",
      "jcn-ss-input"
    );

    input.id = "jcnSSInput";
    input.maxLength = 600;
    input.rows = 2;

    input.placeholder =
      "Type your message...";

    input.setAttribute(
      "aria-label",
      "Your message"
    );

    const send = button(
      "Send",
      "jcn-ss-send"
    );

    send.id = "jcnSSSend";
    send.type = "submit";

    form.append(
      input,
      send
    );

    panel.append(
      header,
      toolbar,
      messages,
      notice,
      retry,
      startNew,
      form
    );

    container.append(
      launcher,
      panel
    );


    // JCN CLASSIC SUPPORT SKIN: keep the proven support controller and IDs.
    const classicQuick = [];
    if (classicAppearance) {
      container.className += " jcn-ss-classic";
      function iconize(node, name) {
        const glyph = el("i", "fa-solid fa-" + name);
        glyph.setAttribute("aria-hidden", "true");
        node.replaceChildren(glyph);
      }
      launcher.className = "jcn-chat-toggle";
      iconize(launcher, "comments");
      const dot = el("span", "jcn-chat-dot");
      dot.setAttribute("aria-hidden", "true");
      launcher.append(dot);
      panel.className = "jcn-chat-window";
      header.className = "jcn-chat-header";
      logo.className = "jcn-chat-avatar";
      iconize(logo, "shirt");
      heading.className = "jcn-chat-heading";
      title.textContent = "JCN Smart Support";
      close.className = "jcn-chat-close";
      iconize(close, "minus");
      messages.className = "jcn-chat-messages";
      toolbar.className = "jcn-chat-quick-actions";
      form.className = "jcn-chat-form";
      input.placeholder = "Type your message...";
      send.className = "";
      iconize(send, "paper-plane");
      notice.className = "jcn-chat-status";
      // Use the original shortcut topics; all messages use the shared client.
      for (const [label, question] of [
        ["Design Ideas", "Suggest a minimalist design for a school event."],
        ["Budget Picks", "What T-shirt prices are below 500 pesos?"],
        ["Products", "What products are available?"],
        ["Customize", "How can I customize a shirt?"],
        ["Sizes", "How do I choose a size?"],
        ["Track Order", "Where is my order?"],
        ["Payment", "What payment methods are available?"],
        ["Delivery", "How much is delivery?"]
      ]) {
        const shortcut = button(label, "");
        shortcut.addEventListener("click", () => {
          if (destroyed || shortcut.disabled) return;
          jumpToLatest = true;
          run(() => client.send(question));
        });
        toolbar.insertBefore(shortcut, older);
        classicQuick.push(shortcut);
      }
      panel.insertBefore(toolbar, notice);
    }

    function destroy(disposeClient = true) {

      if (destroyed) return;

      destroyed = true;

      input.value = "";

      messages.replaceChildren();

      completedDesigns.clear();

      if (disposeClient) {

        client?.dispose();
      }

      eventTarget.removeEventListener?.(
        "storage",
        checkSession
      );

      eventTarget.removeEventListener?.(
        "focus",
        checkSession
      );

      eventTarget.removeEventListener?.(
        "pagehide",
        pageHide
      );

      doc.removeEventListener?.(
        "visibilitychange",
        visibilityChanged
      );

      container.remove();
    }


    function appendDesignCard(bubble, row) {

      if (
        row.senderType !== "ai" ||
        !row.designConcept
      ) {

        return;
      }

      const concept = designBridge.prepare(
        row.designConcept
      );

      if (!concept) return;

      const card = el(

        "div",

        "jcn-ss-design-card"
      );

      const heading = el(

        "strong",

        "jcn-ss-design-title",

        concept.title
      );

      const sample = el(

        "div",

        "jcn-ss-design-sample",

        concept.text
      );

      const description = el(

        "p",

        "jcn-ss-design-description",

        concept.description
      );

      const note = el(

        "p",

        "jcn-ss-design-note",

        "Front print concept (illustrative). Adds an editable text layer."
      );

      note.setAttribute(
        "aria-live",
        "polite"
      );

      const action = button(

        designBridge.availableStudio()

          ? "Apply Design to Studio"

          : "Open Studio to Apply",

        "jcn-ss-design-button"
      );

      if (completedDesigns.has(row.id)) {

        action.disabled = true;

        action.textContent = "Design Added";

        note.textContent =
          "Added as an editable front text layer.";
      }

      action.addEventListener("click", () => {

        if (
          destroyed ||
          !opened ||
          action.disabled ||
          completedDesigns.has(row.id)
        ) {

          return;
        }

        const snapshot = client.snapshot();

        if (
          snapshot.disposed ||
          destroyed ||
          !snapshot.messages.some(item =>

            item.id === row.id &&

            item.senderType === "ai" &&

            JSON.stringify(item.designConcept) ===
              JSON.stringify(concept)

          )
        ) {

          return;
        }

        action.disabled = true;

        try {

          const result = designBridge.activate(
            concept
          );

          if (result.status === "CANCELLED") {

            action.disabled = false;

            return;
          }

          if (result.status === "APPLIED") {

            completedDesigns.add(row.id);

            action.textContent = "Design Added";

            note.textContent =
              "Added as an editable text layer. Use Studio Undo if needed.";

            return;
          }

          if (result.status === "TRANSFERRED") {

            note.textContent =
              "Opening Studio with your pending suggestion.";

            return;
          }

          action.disabled = false;

        } catch (error) {

          action.disabled = false;

          const errors = {

            SESSION_REQUIRED:
              "Sign in again before applying a design.",

            SESSION_CHANGED:
              "Your session changed. Reopen the conversation.",

            INVALID_DESIGN:
              "This design suggestion is not supported.",

            STUDIO_NOT_READY:
              "Studio is still loading. Try again.",

            INVALID_DESTINATION:
              "Open JCN from its normal website.",

            DESIGN_TRANSFER_UNAVAILABLE:
              "Design transfer is unavailable."
          };

          note.textContent =

            errors[error?.code] ||

            "Could not add the design. Validate your garment, open Design, and check active dialogs and layer limits.";
        }
      });

      card.append(

        heading,

        sample,

        description,

        note,

        action
      );

      bubble.append(card);
    }

    function render(snapshot) {

      if (destroyed) return;

      if (snapshot.disposed) {

        destroy(false);

        return;
      }

      const state = presentation(snapshot);

      const allowed = controls(snapshot);

      const supportLabels = {
        ai: "AI assistant active",
        human: "Live staff connected",
        waiting: "Connecting to available staff...",
        resolved: "Conversation resolved",
        offline: state.label
      };

      const connectionIssue = Boolean(
        snapshot.lastError
      );

      status.textContent = connectionIssue
        ? "Support connection needs attention"
        : (supportLabels[state.tone] || state.label);

      if (classicAppearance) {
        launcher.dataset.supportTone = connectionIssue
          ? "offline"
          : state.tone;
      }

      status.className =
        "jcn-ss-status jcn-ss-" +
        (connectionIssue ? "offline" : state.tone);

      input.placeholder =
        state.tone === "resolved"
          ? "Conversation resolved"
          : "Type your message...";

      send.disabled = !allowed.canSend;
      requestStaff.disabled = !allowed.canSend || state.tone !== "ai" || connectionIssue;
      for (const shortcut of classicQuick) shortcut.disabled = !allowed.canSend;

      // Background history polling must not disable or blur the composer.
      // The send control and client still enforce the exclusive request lock.
      input.disabled = snapshot.disposed ||
        snapshot.conversation?.state === "resolved";
      input.readOnly = Boolean(snapshot.pending);

      refresh.disabled =
        !allowed.canRefresh;

      older.hidden =
        !snapshot.nextBeforeMessageId;

      older.disabled =
        !allowed.canLoadOlder;

      retry.hidden =
        !snapshot.pending;

      retry.disabled =
        !allowed.canRetry;

      startNew.hidden =
        snapshot.conversation?.state !==
          "resolved";

      startNew.disabled =
        !allowed.canStartNew;

      form.hidden =
        snapshot.conversation?.state ===
          "resolved";

      let note = errorMessage(
        snapshot.lastError
      );

      if (!note && snapshot.pending) {

        note =
          "Waiting for message confirmation.";

      } else if (
        !note &&
        snapshot.conversation?.state ===
          "waiting"
      ) {

        note =
          "Looking for an available staff member.";

      } else if (
        !note &&
        snapshot.conversation?.state ===
          "resolved"
      ) {

        note =
          "This conversation has ended. Your messages remain saved.";
      }

      const waitingForAI = !note && awaitingAiReply(snapshot);
      if (waitingForAI) note = "Waiting for JCN Assistant to respond...";
      notice.className = (classicAppearance ? "jcn-chat-status" : "jcn-ss-notice") +
        (waitingForAI ? " jcn-ss-response-pending" : "");
      notice.textContent = note;
      notice.hidden = !note;

      const conversationId = snapshot.conversation?.conversationId || null;
      if (conversationId !== lastConversationId) {
        lastConversationId = conversationId;
        jumpToLatest = true;
        completedDesigns.clear();
      }

      const signature = JSON.stringify({

        messages: snapshot.messages,

        pending: snapshot.pending
      });

      if (signature === messageSignature) {

        return;
      }

      messageSignature = signature;

      const distance =
        messages.scrollHeight -
        messages.scrollTop -
        messages.clientHeight;

      const atBottom =
        distance < 80;

      const oldHeight =
        messages.scrollHeight;

      const oldTop =
        messages.scrollTop;

      messages.replaceChildren();

      if (
        !snapshot.messages.length &&
        !snapshot.pending
      ) {

        messages.append(

          el(
            "div",
            classicAppearance ? "jcn-msg jcn-msg-bot" : "jcn-ss-empty",
            "Welcome to JCN Apparel. How can we help you?"
          )
        );
      }

      // API history is newest first.
      // Render oldest first.

      const rows =
        [...snapshot.messages].reverse();

      const labels = {

        customer: "You",

        ai: "JCN Assistant",

        agent: "JCN Customer Service",

        system: "System"
      };

      for (const row of rows) {

        const bubble = el(

          "div",

          classicAppearance
            ? "jcn-msg " + (row.senderType === "customer" ? "jcn-msg-user" :
                row.senderType === "system" ? "jcn-ss-classic-system" : "jcn-msg-bot") +
                " jcn-ss-classic-" + row.senderType
            : "jcn-ss-bubble jcn-ss-" + row.senderType
        );

        const label = el(

          "div",

          "jcn-ss-sender",

          labels[row.senderType] ||
            "Message"
        );

        // Never render customer or provider
        // content using innerHTML.

        const body = el(

          "div",

          "jcn-ss-content",

          row.content
        );

        bubble.append(
          label,
          body
        );

        appendDesignCard(bubble, row);

        messages.append(bubble);
      }

      if (snapshot.pending) {

        const bubble = el(

          "div",

          classicAppearance
            ? "jcn-msg jcn-msg-user jcn-ss-pending"
            : "jcn-ss-bubble jcn-ss-customer jcn-ss-pending"
        );

        bubble.append(

          el(
            "div",
            "jcn-ss-sender",
            "You · Unconfirmed"
          ),

          el(
            "div",
            "jcn-ss-content",
            snapshot.pending.content
          )
        );

        messages.append(bubble);
      }

      if (
        jumpToLatest ||
        atBottom ||
        oldHeight === 0
      ) {

        messages.scrollTop =
          messages.scrollHeight;
        jumpToLatest = false;

      } else {

        messages.scrollTop =
          Math.min(
            oldTop,
            messages.scrollHeight
          );
      }
    }


    function checkSession() {

      if (!destroyed) {

        render(
          client.snapshot()
        );
      }
    }


    function visibilityChanged() {

      if (destroyed) return;

      checkSession();

      if (destroyed) return;

      if (doc.hidden) {

        client.stopPolling();

      } else if (opened) {

        client.startPolling();
      }
    }


    function pageHide() {

      destroy();
    }


    function setOpen(value) {

      if (destroyed) return;

      checkSession();

      if (destroyed) return;

      opened = value;

      panel.hidden = !value;

      launcher.setAttribute(

        "aria-expanded",

        String(value)
      );

      if (value) {

        messages.scrollTop = messages.scrollHeight;
        jumpToLatest = false;
        client.startPolling();

        input.focus();

      } else {

        client.stopPolling();

        launcher.focus();
      }
    }


    async function run(action) {

      if (destroyed) return;

      try {

        return await action();

      } catch {

        // The synchronization module provides
        // sanitized error status.

        checkSession();

        return null;
      }
    }


    client = createClient({

      readSession,

      ...(fetchImpl
        ? { fetchImpl }
        : {}),

      ...(randomUUID
        ? { randomUUID }
        : {}),

      onChange: render
    });


    launcher.addEventListener(
      "click",
      () => setOpen(!opened)
    );

    close.addEventListener(
      "click",
      () => setOpen(false)
    );

    refresh.addEventListener(

      "click",

      () => run(
        () => client.refresh()
      )
    );

    older.addEventListener(

      "click",

      () => run(async () => {

        jumpToLatest = false;
        const before =
          messages.scrollHeight;

        const position =
          messages.scrollTop;

        await client.loadOlder();

        messages.scrollTop =
          position +
          Math.max(
            0,
            messages.scrollHeight - before
          );
      })
    );

    retry.addEventListener(

      "click",

      () => run(
        () => client.retryPending()
      )
    );


    requestStaff.addEventListener("click", () => {
      if (destroyed || requestStaff.disabled) return;
      jumpToLatest = true;
      return run(() => client.send("I would like to speak to staff."));
    });

    startNew.addEventListener(

      "click",

      () => run(async () => {

        await client.newConversation();

        if (opened && !destroyed) {

          client.startPolling();
        }
      })
    );

    form.addEventListener(

      "submit",

      async event => {

        event.preventDefault();

        if (destroyed) return;

        const value =
          input.value.trim();

        if (!value || send.disabled) return;

        jumpToLatest = true;
        messages.scrollTop = messages.scrollHeight;
        try {

          await client.send(value);

          // Preserve a newer draft if the user edited while the request ran.
          if (input.value.trim() === value) input.value = "";

        } catch {

          const snapshot =
            client.snapshot();

          // If the message is retained for an
          // idempotent retry, avoid duplicating
          // it in the input field.

          if (
            snapshot.pending?.content === value &&
            input.value.trim() === value
          ) {

            input.value = "";
          }

          render(snapshot);
        }
      }
    );

    input.addEventListener("keydown", event => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing ||
          event.ctrlKey || event.altKey || event.metaKey) return;
      event.preventDefault();
      if (!send.disabled && input.value.trim()) form.requestSubmit?.(send);
    });

    panel.addEventListener(

      "keydown",

      event => {

        if (event.key === "Escape") {

          setOpen(false);
        }
      }
    );

    eventTarget.addEventListener?.(
      "storage",
      checkSession
    );

    eventTarget.addEventListener?.(
      "focus",
      checkSession
    );

    eventTarget.addEventListener?.(
      "pagehide",
      pageHide
    );

    doc.addEventListener?.(
      "visibilitychange",
      visibilityChanged
    );

    doc.body.append(container);

    render(
      client.snapshot()
    );

    return Object.freeze({

      destroy,

      open: () => setOpen(true),

      close: () => setOpen(false)
    });
  }


  return Object.freeze({

    mount,

    createDesignBridge,

    presentation,

    awaitingAiReply,

    errorMessage,

    controls
  });
});
