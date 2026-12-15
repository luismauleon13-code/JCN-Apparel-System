(function (root, factory) {

  "use strict";

  const api = factory(root);

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.JCNSmartSupportSettings = api;
  }

})(globalThis, function (root) {

  "use strict";

  const ENDPOINT = "/api/admin/support/settings";

  const MODES = [
    "hybrid",
    "ai_only",
    "human_only",
    "manual_takeover"
  ];

  function error(code) {
    const err = new Error(code);
    err.code = code;
    return err;
  }

  function normalize(data) {

    if (
      !data ||
      typeof data.enabled !== "boolean" ||
      !MODES.includes(data.mode) ||
      !Number.isSafeInteger(data.settingsVersion) ||
      data.settingsVersion < 0 ||
      !Number.isInteger(data.handoverSeconds) ||
      data.handoverSeconds < 15 ||
      data.handoverSeconds > 300 ||
      !Number.isInteger(data.heartbeatSeconds) ||
      data.heartbeatSeconds < 30 ||
      data.heartbeatSeconds > 600 ||
      !Number.isFinite(Date.parse(data.updatedAt))
    ) {
      throw error("INVALID_RESPONSE");
    }

    return {

      enabled: data.enabled,

      mode: data.mode,

      handoverSeconds: data.handoverSeconds,

      heartbeatSeconds: data.heartbeatSeconds,

      settingsVersion: data.settingsVersion,

      updatedAt: data.updatedAt
    };
  }

  function createClient(options = {}) {

    const {
      readToken,
      fetchImpl = root.fetch?.bind(root),
      onChange = () => {}
    } = options;

    if (
      typeof readToken !== "function" ||
      typeof fetchImpl !== "function" ||
      typeof onChange !== "function"
    ) {
      throw new TypeError("Settings dependencies missing.");
    }

    const token = readToken();

    if (typeof token !== "string" || !token.trim()) {
      throw error("SESSION_REQUIRED");
    }

    let settings = null;
    let busy = false;
    let disposed = false;
    let reloadRequired = false;
    let lastError = null;
    let controller = null;

    function view() {

      return {

        settings: settings ? { ...settings } : null,

        busy,

        disposed,

        reloadRequired,

        lastError
      };
    }

    function publish() {
      try {
        onChange(view());
      } catch {}
    }

    function dispose() {

      if (disposed) return;

      disposed = true;

      settings = null;

      controller?.abort();

      lastError = "SESSION_REQUIRED";

      publish();
    }

    function assertSession() {

      if (disposed) {
        throw error("SESSION_REQUIRED");
      }

      let current;

      try {
        current = readToken();
      } catch {
        current = null;
      }

      if (current !== token) {

        dispose();

        throw error("SESSION_REQUIRED");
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

    async function request(method, body, endpoint = ENDPOINT, normalizeResult = normalize) {

      assertSession();

      const active = new AbortController();
      controller = active;

      const timer = root.setTimeout(
        () => active.abort(),
        10000
      );

      try {

        const response = await fetchImpl(
          endpoint,
          {

            method,

            headers: {

              Authorization: "Bearer " + token,

              Accept: "application/json",

              ...(body
                ? { "Content-Type": "application/json" }
                : {})
            },

            body: body
              ? JSON.stringify(body)
              : undefined,

            cache: "no-store",

            credentials: "same-origin",

            redirect: "error",

            signal: active.signal
          }
        );

        assertSession();

        if (active.signal.aborted) {
          throw error("REQUEST_TIMEOUT");
        }

        let json;

        try {
          json = await response.json();
        } catch {
          throw error("INVALID_RESPONSE");
        }

        assertSession();

        if (active.signal.aborted) {
          throw error("REQUEST_TIMEOUT");
        }

        if (!response.ok) {

          if (
            [401, 403].includes(response.status) ||
            json?.code === "SESSION_REQUIRED"
          ) {

            dispose();

            throw error("SESSION_REQUIRED");
          }

          if (
            response.status === 409 &&
            json?.code === "STATE_CONFLICT"
          ) {
            throw error("STATE_CONFLICT");
          }

          throw error("HTTP_" + response.status);
        }

        if (json?.success !== true) {
          throw error("INVALID_RESPONSE");
        }

        return normalizeResult(json.data);

      } catch (err) {

        assertSession();

        if (active.signal.aborted) {
          throw error("REQUEST_TIMEOUT");
        }

        if (err?.code) throw err;

        throw error("CONNECTION_ERROR");

      } finally {

        root.clearTimeout(timer);

        if (controller === active) {
          controller = null;
        }
      }
    }

    async function exclusive(action) {

      assertSession();

      if (busy) {
        throw error("BUSY");
      }

      busy = true;
      lastError = null;

      publish();

      try {

        const result = await action();

        assertSession();

        return result;

      } catch (err) {

        if (!disposed) {

          lastError = err?.code || "CONNECTION_ERROR";
        }

        throw err;

      } finally {

        busy = false;

        publish();
      }
    }

    async function load() {

      return exclusive(async () => {

        try {

          settings = await request("GET");

          reloadRequired = false;

          return { ...settings };

        } catch (err) {

          reloadRequired = true;

          throw err;
        }
      });
    }

    async function save(input) {

      return exclusive(async () => {

        if (!settings || reloadRequired) {
          throw error("RELOAD_REQUIRED");
        }

        if (
          !input ||
          typeof input.enabled !== "boolean" ||
          !MODES.includes(input.mode) ||
          !Number.isInteger(input.handoverSeconds) ||
          input.handoverSeconds < 15 ||
          input.handoverSeconds > 300 ||
          !Number.isInteger(input.heartbeatSeconds) ||
          input.heartbeatSeconds < 60 ||
          input.heartbeatSeconds > 600
        ) {
          throw error("INVALID_INPUT");
        }

        const payload = {

          expectedVersion: settings.settingsVersion,

          enabled: input.enabled,

          mode: input.mode,

          handoverSeconds: input.handoverSeconds,

          heartbeatSeconds: input.heartbeatSeconds
        };

        try {

          const updated = await request("PATCH", payload);

          if (
            updated.settingsVersion !==
              payload.expectedVersion + 1 ||
            updated.enabled !== payload.enabled ||
            updated.mode !== payload.mode ||
            updated.handoverSeconds !== payload.handoverSeconds ||
            updated.heartbeatSeconds !== payload.heartbeatSeconds
          ) {
            throw error("INVALID_RESPONSE");
          }

          settings = updated;

          return { ...settings };

        } catch (err) {

          // Do not automatically repeat a save.
          // The previous mutation may have committed.

          reloadRequired = true;

          throw err;
        }
      });
    }

    return Object.freeze({
      load,
      save,
      operations() {
        return exclusive(() => request('GET', undefined, '/api/admin/support/operations', data => {
          if (!data || typeof data.enabled !== 'boolean' || !MODES.includes(data.mode) ||
              !data.conversations || !data.worker ||
              !['ai', 'waiting', 'human', 'resolved'].every(key => Number.isSafeInteger(data.conversations[key]) && data.conversations[key] >= 0)) {
            throw error('INVALID_RESPONSE');
          }
          return data;
        }));
      },
      snapshot,
      dispose
    });
  }

  function mount(options = {}) {

    const doc = options.doc || root.document;
    const host = options.host;

    if (!doc || !host || host.dataset.mounted === "true") {
      throw new TypeError("Settings mount target unavailable.");
    }

    function el(tag, cls = "", text = "") {

      const node = doc.createElement(tag);

      node.className = cls;
      node.textContent = text;

      return node;
    }

    function labeled(text, input) {

      const label = el("label");

      label.append(
        el("div", "ss-muted", text),
        input
      );

      return label;
    }

    const card = el("section", "ss-card");

    card.style.maxWidth = "780px";

    const title = el(
      "h1",
      "",
      "Smart Support Settings"
    );

    const subtitle = el(
      "p",
      "ss-muted",
      "Administrator configuration"
    );

    const form = el("form");

    const enabled = el("input");
    enabled.type = "checkbox";

    const enableLabel = el("label");

    enableLabel.append(
      enabled,
      doc.createTextNode(" Enable Smart Support")
    );

    const modes = el("select", "ss-input");

    const names = {

      hybrid: "Hybrid — AI and human assistance",

      ai_only: "AI Only",

      human_only: "Human Only",

      manual_takeover: "Manual Takeover"
    };

    for (const mode of MODES) {

      const option = el("option", "", names[mode]);

      option.value = mode;

      modes.append(option);
    }

    const description = el("p", "ss-muted");

    const descriptions = {

      hybrid:
        "AI responds first. Staff may take over follow-up inquiries.",

      ai_only:
        "New inquiries are handled by the AI assistant.",

      human_only:
        "Inquiries wait for human customer service.",

      manual_takeover:
        "AI continues until an agent takes ownership."
    };

    modes.addEventListener("change", () => {

      description.textContent =
        descriptions[modes.value] || "";
    });

    function numberInput(min, max) {

      const input = el("input", "ss-input");

      input.type = "number";
      input.min = String(min);
      input.max = String(max);
      input.step = "1";
      input.required = true;

      return input;
    }

    const handover = numberInput(15, 300);
    const heartbeat = numberInput(60, 600);

    const save = el(
      "button",
      "ss-gold",
      "Save settings"
    );

    save.type = "submit";

    const reload = el(
      "button",
      "ss-button",
      "Reload settings"
    );

    reload.type = "button";

    const toolbar = el("div", "ss-toolbar");

    toolbar.append(save, reload);

    const details = el("p", "ss-muted");
    const operations = el('button', 'ss-button', 'Check queue and worker');
    operations.type = 'button';
    const health = el('p', 'ss-muted');
    health.setAttribute('aria-live', 'polite');
    toolbar.append(operations);

    const notice = el("div", "ss-notice");

    notice.setAttribute("aria-live", "polite");

    form.append(

      enableLabel,

      labeled("Customer service mode", modes),

      description,

      labeled(
        "Human handover timeout (15–300 seconds)",
        handover
      ),

      labeled(
        "Staff heartbeat timeout (60–600 seconds)",
        heartbeat
      ),

      toolbar,

      details,

      health,

      notice
    );

    card.append(title, subtitle, form);

    const errors = {

      STATE_CONFLICT:
        "Another administrator changed the settings. Reload before saving again.",

      SESSION_REQUIRED:
        "Your administrator session has ended. Sign in again.",

      RELOAD_REQUIRED:
        "Reload the saved configuration before continuing.",

      HTTP_404:
        "Smart Support settings API is not enabled.",

      HTTP_503:
        "Settings service unavailable. Reload and try again.",

      CONNECTION_ERROR:
        "Connection interrupted. Reload to confirm whether changes were saved.",

      REQUEST_TIMEOUT:
        "Request timed out. Reload to confirm the saved configuration.",

      INVALID_INPUT:
        "Check the selected settings and timeout ranges."
    };

    let renderedVersion = null;

    function populate(data) {

      enabled.checked = data.enabled;
      modes.value = data.mode;

      description.textContent =
        descriptions[data.mode];

      handover.value =
        String(data.handoverSeconds);

      heartbeat.value =
        String(data.heartbeatSeconds);

      details.textContent =
        "Configuration version: " + data.settingsVersion;

      renderedVersion = data.settingsVersion;
    }

    function render(state) {

      const blocked =
        state.busy ||
        state.disposed ||
        !state.settings ||
        state.reloadRequired;

      for (const control of [
        enabled, modes, handover, heartbeat, save
      ]) {
        control.disabled = blocked;
      }

      reload.disabled =
        state.busy || state.disposed;
      operations.disabled = state.busy || state.disposed;

      if (
        state.settings &&
        state.settings.settingsVersion !== renderedVersion
      ) {

        populate(state.settings);
      }

      if (state.disposed) {

        enabled.checked = false;
        modes.selectedIndex = -1;
        description.textContent = "";
        handover.value = "";
        heartbeat.value = "";
        details.textContent = "";
        health.textContent = "";
      }

      notice.textContent = state.lastError

        ? errors[state.lastError] ||
          "Unable to complete the request. Reload settings."

        : state.busy
        ? "Processing..."
        : state.reloadRequired
        ? "Reload required."
        : "";
    }

    const client = createClient({

      readToken: options.readToken,

      fetchImpl: options.fetchImpl,

      onChange: render
    });

    async function load() {

      try {

        populate(await client.load());

        notice.textContent =
          "Current configuration loaded.";

      } catch {
        render(client.snapshot());
      }
    }

    reload.addEventListener("click", load);
    operations.addEventListener('click', async () => {
      try {
        const data = await client.operations();
        const time = data.worker.lastFinishedAt;
        health.textContent = `Support ${data.enabled ? 'enabled' : 'disabled'}; mode: ${data.mode}. ` +
          `AI: ${data.conversations.ai}; waiting: ${data.conversations.waiting}; human: ${data.conversations.human}; resolved: ${data.conversations.resolved}. ` +
          `Last worker completion: ${time && Number.isFinite(Date.parse(time)) ? new Date(time).toLocaleString() : 'not recorded'}. ` +
          `Outcome: ${['success', 'failure'].includes(data.worker.lastOutcome) ? data.worker.lastOutcome : 'not recorded'}.`;
      } catch { health.textContent = client.snapshot().disposed ? '' : 'Operational status could not be verified. Try again.'; }
    });

    form.addEventListener("submit", async event => {

      event.preventDefault();

      if (!form.checkValidity()) return;

      try {

        const data = await client.save({

          enabled: enabled.checked,

          mode: modes.value,

          handoverSeconds:
            Number(handover.value),

          heartbeatSeconds:
            Number(heartbeat.value)
        });

        populate(data);

        notice.textContent =
          "Smart Support settings saved.";

      } catch {
        render(client.snapshot());
      }
    });

    function checkSession() {
      client.snapshot();
    }

    function destroy() {

      client.dispose();

      root.removeEventListener?.("storage", checkSession);
      root.removeEventListener?.("focus", checkSession);
      root.removeEventListener?.("pagehide", destroy);

      doc.removeEventListener?.(
        "visibilitychange",
        checkSession
      );

      host.replaceChildren();

      delete host.dataset.mounted;
    }

    host.dataset.mounted = "true";

    host.append(card);

    root.addEventListener?.("storage", checkSession);
    root.addEventListener?.("focus", checkSession);
    root.addEventListener?.("pagehide", destroy);

    doc.addEventListener?.(
      "visibilitychange",
      checkSession
    );

    render(client.snapshot());

    load();

    return Object.freeze({
      destroy,
      reload: load
    });
  }

  return Object.freeze({
    createClient,
    mount
  });

});
