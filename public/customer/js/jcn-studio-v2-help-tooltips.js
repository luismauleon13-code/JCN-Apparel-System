
/* =========================================================
   JCN STUDIO V2 — SMART HELP TOOLTIPS

   Explains disabled actions without enabling them.
   Existing validation remains authoritative.
========================================================= */

(() => {
  "use strict";

  function init() {
    const panel = document.querySelector(".jcn-v2-selection");

    if (!panel) return;

    const actions = [
      {
        id: "jcnV2Check",
        getMessage() {
          const variants = panel.querySelectorAll(".jcn-v2-row");

          if (!variants.length) {
            return "You need to add a variant first.";
          }

          return "Complete your garment selection first.";
        }
      },
      {
        id: "reviewButton",
        getMessage() {
          return "Validate your garment selection before continuing.";
        }
      }
    ];

    actions.forEach(({ id, getMessage }) => {
      const button = document.getElementById(id);

      if (!button || button.closest(".jcn-help-wrap")) return;

      const wrapper = document.createElement("div");
      wrapper.className = "jcn-help-wrap";

      const tooltip = document.createElement("span");
      tooltip.className = "jcn-help-tooltip";
      tooltip.id = `${id}-help-tooltip`;
      tooltip.setAttribute("role", "tooltip");

      const overlay = document.createElement("button");
      overlay.type = "button";
      overlay.className = "jcn-help-overlay";
      overlay.setAttribute("aria-label", "Why is this unavailable?");

      button.parentNode.insertBefore(wrapper, button);
      wrapper.appendChild(button);
      wrapper.appendChild(overlay);
      wrapper.appendChild(tooltip);

      let hideTimer;

      function isUnavailable() {
        return button.disabled || button.getAttribute("aria-disabled") === "true";
      }

      function showHelp() {
        if (!isUnavailable()) return;

        clearTimeout(hideTimer);
        tooltip.textContent = getMessage();
        wrapper.classList.add("show-help");
      }

      function hideHelp() {
        wrapper.classList.remove("show-help");
      }

      function showBriefly() {
        showHelp();
        clearTimeout(hideTimer);
        hideTimer = setTimeout(hideHelp, 2500);
      }

      function sync() {
        const unavailable = isUnavailable();

        overlay.hidden = !unavailable;
        overlay.tabIndex = unavailable ? 0 : -1;

        if (!unavailable) hideHelp();
      }

      overlay.addEventListener("mouseenter", showHelp);
      overlay.addEventListener("mouseleave", hideHelp);

      overlay.addEventListener("focus", showHelp);
      overlay.addEventListener("blur", hideHelp);

      overlay.addEventListener("click", showBriefly);

      overlay.addEventListener("keydown", event => {
        if (event.key === "Escape") hideHelp();
      });

      new MutationObserver(sync).observe(button, {
        attributes: true,
        attributeFilter: ["disabled", "aria-disabled"]
      });

      sync();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
