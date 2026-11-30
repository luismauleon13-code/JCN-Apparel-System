
/* =====================================================
   JCN APPAREL PRINTING SERVICES
   GLOBAL LOADING CONTROLLER
===================================================== */

(() => {

  if (window.JCNLoading) return;

  const SHOW_DELAY = 300;
  const MIN_VISIBLE_TIME = 250;
  const DEFAULT_TIMEOUT = 30000;

  let overlay = null;

  let showTimer = null;
  let hideTimer = null;

  let visibleSince = 0;

  const activeRequests = new Set();

  const loadingButtons = new WeakMap();

  const inlineLoaders = new WeakMap();


  /* ===================================================
     CREATE SPINNER
  =================================================== */

  function createSpinner(
    className = "jcn-global-spinner"
  ) {

    const spinner =
      document.createElement("div");

    spinner.className = className;

    spinner.setAttribute(
      "aria-hidden",
      "true"
    );

    for (let i = 0; i < 8; i++) {

      const dot =
        document.createElement("span");

      dot.style.setProperty("--i", i);

      spinner.appendChild(dot);
    }

    return spinner;
  }


  /* ===================================================
     CREATE GLOBAL OVERLAY
  =================================================== */

  function initialize() {

    if (overlay?.isConnected) {

      return overlay;
    }

    if (!document.body) return null;

    overlay =
      document.getElementById("jcnGlobalLoader");

    if (overlay) return overlay;

    overlay =
      document.createElement("div");

    overlay.id = "jcnGlobalLoader";

    overlay.setAttribute(
      "role",
      "status"
    );

    overlay.setAttribute(
      "aria-label",
      "Loading"
    );

    overlay.setAttribute(
      "aria-hidden",
      "true"
    );

    overlay.appendChild(
      createSpinner()
    );

    document.body.appendChild(
      overlay
    );

    return overlay;
  }


  /* ===================================================
     DISPLAY OVERLAY
  =================================================== */

  function displayOverlay() {

    const loader = initialize();

    if (!loader) return;

    if (
      loader.classList.contains("is-visible")
    ) {

      return;
    }

    visibleSince = Date.now();

    loader.classList.add(
      "is-visible"
    );

    loader.setAttribute(
      "aria-hidden",
      "false"
    );
  }


  /* ===================================================
     HIDE OVERLAY
  =================================================== */

  function removeOverlay() {

    if (!overlay) return;

    overlay.classList.remove(
      "is-visible"
    );

    overlay.setAttribute(
      "aria-hidden",
      "true"
    );

    visibleSince = 0;
  }


  /* ===================================================
     START GLOBAL LOADING
  =================================================== */

  function show() {

    const requestId = Symbol("jcn-loading");

    activeRequests.add(requestId);

    clearTimeout(hideTimer);

    if (activeRequests.size === 1) {

      clearTimeout(showTimer);

      showTimer = setTimeout(() => {

        if (activeRequests.size > 0) {

          displayOverlay();
        }

      }, SHOW_DELAY);
    }

    return requestId;
  }


  /* ===================================================
     END GLOBAL LOADING
  =================================================== */

  function hide(requestId) {

    if (!activeRequests.has(requestId)) {

      return;
    }

    activeRequests.delete(requestId);

    if (activeRequests.size > 0) {

      return;
    }

    clearTimeout(showTimer);
    clearTimeout(hideTimer);

    const elapsed =
      Date.now() - visibleSince;

    const remaining = Math.max(

      0,

      MIN_VISIBLE_TIME - elapsed
    );

    hideTimer = setTimeout(() => {

      if (activeRequests.size === 0) {

        removeOverlay();
      }

    }, remaining);
  }


  /* ===================================================
     FORCE RESET

     Used when restoring a cached page.
  =================================================== */

  function reset() {

    activeRequests.clear();

    clearTimeout(showTimer);
    clearTimeout(hideTimer);

    removeOverlay();
  }


  /* ===================================================
     INLINE LOADING
  =================================================== */

  function resolveElement(target) {

    if (typeof target === "string") {

      return document.querySelector(target);
    }

    return target;
  }

  function showInline(target) {

    const container =
      resolveElement(target);

    if (!container) return null;

    let state =
      inlineLoaders.get(container);

    if (state) {

      state.count++;

      return container;
    }

    const loader =
      document.createElement("div");

    loader.className =
      "jcn-inline-loader";

    loader.setAttribute(
      "role",
      "status"
    );

    loader.setAttribute(
      "aria-label",
      "Loading"
    );

    loader.appendChild(
      createSpinner()
    );

    const previousBusy =
      container.getAttribute("aria-busy");

    container.setAttribute(
      "aria-busy",
      "true"
    );

    container.appendChild(loader);

    inlineLoaders.set(container, {

      loader,
      previousBusy,
      count: 1
    });

    return container;
  }

  function hideInline(target) {

    const container =
      resolveElement(target);

    if (!container) return;

    const state =
      inlineLoaders.get(container);

    if (!state) return;

    state.count--;

    if (state.count > 0) return;

    state.loader.remove();

    if (state.previousBusy === null) {

      container.removeAttribute(
        "aria-busy"
      );

    } else {

      container.setAttribute(

        "aria-busy",

        state.previousBusy
      );
    }

    inlineLoaders.delete(container);
  }


  /* ===================================================
     BUTTON LOADING
  =================================================== */

  function startButton(target) {

    const button =
      resolveElement(target);

    if (!(button instanceof HTMLButtonElement)) {

      return false;
    }

    if (
      button.disabled ||
      loadingButtons.has(button)
    ) {

      return false;
    }

    const originalNodes =
      Array.from(button.childNodes);

    const label =
      button.getAttribute("aria-label") ||
      button.textContent.trim() ||
      "Processing";

    const previousState = {

      nodes: originalNodes,

      disabled: button.disabled,

      ariaBusy:
        button.getAttribute("aria-busy"),

      ariaLabel:
        button.getAttribute("aria-label")
    };

    const content =
      document.createElement("span");

    content.className =
      "jcn-button-original-content";

    content.append(...originalNodes);

    const spinner =
      createSpinner("jcn-button-spinner");

    button.append(content, spinner);

    button.disabled = true;

    button.classList.add(
      "jcn-button-loading"
    );

    button.setAttribute(
      "aria-busy",
      "true"
    );

    button.setAttribute(
      "aria-label",
      label
    );

    loadingButtons.set(
      button,
      previousState
    );

    return true;
  }


  /* ===================================================
     RESTORE BUTTON
  =================================================== */

  function stopButton(target) {

    const button =
      resolveElement(target);

    if (!button) return;

    const previousState =
      loadingButtons.get(button);

    if (!previousState) return;

    button.replaceChildren(
      ...previousState.nodes
    );

    button.disabled =
      previousState.disabled;

    button.classList.remove(
      "jcn-button-loading"
    );

    if (previousState.ariaBusy === null) {

      button.removeAttribute("aria-busy");

    } else {

      button.setAttribute(

        "aria-busy",

        previousState.ariaBusy
      );
    }

    if (previousState.ariaLabel === null) {

      button.removeAttribute("aria-label");

    } else {

      button.setAttribute(

        "aria-label",

        previousState.ariaLabel
      );
    }

    loadingButtons.delete(button);
  }


  /* ===================================================
     SHARED FETCH REQUEST

     Supported loading modes:

     global
     inline
     button
     none
  =================================================== */

  async function request(

    url,

    options = {}
  ) {

    const {

      loading = "global",

      target = null,

      timeout = DEFAULT_TIMEOUT,

      signal: externalSignal,

      responseType = "json",

      ...fetchOptions

    } = options;

    const controller =
      new AbortController();

    const abortRequest = () => {

      controller.abort();
    };

    if (externalSignal?.aborted) {

      controller.abort();

    } else {

      externalSignal?.addEventListener(

        "abort",

        abortRequest,

        { once: true }
      );
    }

    let requestId = null;

    let buttonStarted = false;

    let inlineTarget = null;

    let timeoutId = null;

    let timedOut = false;

    try {

      if (loading === "global") {

        requestId = show();

      } else if (loading === "inline") {

        inlineTarget = showInline(target);

      } else if (loading === "button") {

        buttonStarted = startButton(target);

        if (!buttonStarted) {

          throw new Error(
            "This action is already processing or disabled."
          );
        }
      }

      if (timeout > 0) {

        timeoutId = setTimeout(() => {

          timedOut = true;

          controller.abort();

        }, timeout);
      }

      const response = await fetch(url, {

        ...fetchOptions,

        signal: controller.signal
      });

      let data;

      if (responseType === "text") {

        data = await response.text();

      } else if (responseType === "blob") {

        data = await response.blob();

      } else if (response.status === 204) {

        data = null;

      } else {

        const text = await response.text();

        try {

          data = text ? JSON.parse(text) : null;

        } catch {

          if (response.ok) {

            throw new Error(
              "Invalid server response."
            );
          }

          data = null;
        }
      }

      if (!response.ok) {

        const error = new Error(

          data?.message ||

          `Request failed (${response.status}).`
        );

        error.status = response.status;

        throw error;
      }

      if (
        responseType === "json" &&
        data?.success === false
      ) {

        throw new Error(

          data.message ||

          "Unable to complete the request."
        );
      }

      return data;

    } catch (error) {

      if (timedOut) {

        throw new Error(

          "The request took too long. Please check its status before trying again."
        );
      }

      if (error.name === "AbortError") {

        throw error;
      }

      if (navigator.onLine === false) {

        throw new Error(

          "You are offline. Please check your internet connection."
        );
      }

      throw error;

    } finally {

      clearTimeout(timeoutId);

      externalSignal?.removeEventListener(

        "abort",

        abortRequest
      );

      if (requestId !== null) {

        hide(requestId);
      }

      if (inlineTarget) {

        hideInline(inlineTarget);
      }

      if (buttonStarted) {

        stopButton(target);
      }
    }
  }


  /* ===================================================
     RUN ANY ASYNC ACTION WITH LOADING
  =================================================== */

  async function run(task) {

    if (typeof task !== "function") {

      throw new TypeError(
        "JCNLoading.run requires a function."
      );
    }

    const requestId = show();

    try {

      return await task();

    } finally {

      hide(requestId);
    }
  }


  /* ===================================================
     EXPOSE GLOBAL LOADING CONTROLLER
  =================================================== */

  window.JCNLoading = {

    show,

    hide,

    reset,

    showInline,

    hideInline,

    startButton,

    stopButton,

    request,

    run
  };


  /* ===================================================
     INITIALIZATION
  =================================================== */

  if (document.readyState === "loading") {

    document.addEventListener(

      "DOMContentLoaded",

      initialize,

      { once: true }
    );

  } else {

    initialize();
  }


  /* ===================================================
     RESTORE PAGE FROM BROWSER CACHE
  =================================================== */

  window.addEventListener(

    "pageshow",

    event => {

      if (event.persisted) {

        reset();
      }
    }
  );

})();
