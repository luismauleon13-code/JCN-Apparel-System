
/* =========================================================
   JCN PERSONAL FIT STUDIO V2
   STEP-BY-STEP CUSTOMER GUIDE

   UI guidance only.
   Does not override stock, price, or checkout validation.
========================================================= */

(() => {
  "use strict";

  function initGuide() {
    const panel = document.querySelector(".jcn-v2-selection");
    const addButton = document.getElementById("jcnV2Add");
    const validateButton = document.getElementById("jcnV2Check");

    if (!panel || !addButton || !validateButton) return;
    if (document.getElementById("jcnStepGuide")) return;

    const steps = [
      "Choose your size",
      "Choose your color",
      "Enter the number of pieces",
      "Click Add Variant",
      "Validate garment selection",
      "Continue to Design"
    ];

    const guide = document.createElement("section");
    guide.id = "jcnStepGuide";
    guide.className = "jcn-step-guide";
    guide.setAttribute("aria-label", "Garment selection guide");

    guide.innerHTML = `
      <div class="jcn-guide-title">
        <strong>How to get started</strong>
        <span>6 easy steps</span>
      </div>

      <ol class="jcn-guide-list">
        ${steps.map((step, i) => `
          <li data-guide-step="${i}">
            <span class="jcn-guide-number">${i + 1}</span>
            <span>${step}</span>
          </li>
        `).join("")}
      </ol>

      <p id="jcnGuideMessage"
         class="jcn-guide-message"
         role="status"
         aria-live="polite">
        Choose your preferred size to begin.
      </p>
    `;

    const heading = panel.querySelector(".jcn-v2-head");

    if (heading) {
      heading.after(guide);
    } else {
      panel.prepend(guide);
    }

    const message = guide.querySelector("#jcnGuideMessage");
    let validated = false;
    let lastMessage = "";

    function getSelectedValue(id, chipSelector) {
      const field = document.getElementById(id);
      const activeChip = panel.querySelector(chipSelector);

      if (activeChip) {
        return activeChip.dataset.value ||
          activeChip.dataset.size ||
          activeChip.dataset.color ||
          activeChip.textContent.trim();
      }

      return field?.value?.trim() || "";
    }

    function updateGuide() {
      const size = getSelectedValue(
        "shirtSize",
        ".jcn-v2-size-chip.is-active"
      );

      const color = getSelectedValue(
        "shirtColor",
        ".jcn-v2-color-chip.is-active"
      );

      const quantity = Number(
        document.getElementById("jcnV2AddQty")?.value
      );

      const variants = panel.querySelectorAll(".jcn-v2-row");
      const hasVariants = variants.length > 0;

      let activeStep = 0;
      let text = "";
      let type = "info";

      if (!size) {
        activeStep = 0;
        text = "Step 1: Please choose an available shirt size.";
      } else if (!color) {
        activeStep = 1;
        text = "Step 2: Choose your preferred shirt color.";
      } else if (!Number.isInteger(quantity) || quantity < 1) {
        activeStep = 2;
        text = "Step 3: Enter at least 1 piece.";
        type = "warning";
      } else if (!hasVariants) {
        activeStep = 3;
        text = "Step 4: Click Add Variant to add your selection.";
      } else if (!validated) {
        activeStep = 4;
        text = "Step 5: Click Validate Garment Selection to check stock and price.";
      } else {
        activeStep = 5;
        text = "Selection validated! You can now continue to Design.";
        type = "success";
      }

      guide.querySelectorAll("[data-guide-step]").forEach((item, i) => {
        item.classList.toggle("is-current", i === activeStep);
        item.classList.toggle("is-complete", i < activeStep);
      });

      if (text !== lastMessage) {
        message.textContent = text;
        lastMessage = text;
      }

      message.dataset.type = type;
    }

    addButton.addEventListener("click", () => {
      validated = false;
      setTimeout(updateGuide, 0);
    });

    validateButton.addEventListener("click", () => {
      validated = false;
      updateGuide();
    });

    panel.addEventListener("click", event => {
      if (event.target.closest(
        ".jcn-v2-size-chip, .jcn-v2-color-chip, .jcn-v2-row button"
      )) {
        validated = false;
        setTimeout(updateGuide, 0);
      }
    });

    panel.addEventListener("input", event => {
      if (event.target.matches("input, select")) {
        validated = false;
        updateGuide();
      }
    });

    panel.addEventListener("change", event => {
      if (event.target.matches("input, select")) {
        validated = false;
        updateGuide();
      }
    });

    const status = panel.querySelector(".jcn-v2-status");

    if (status) {
      const observer = new MutationObserver(() => {
        const success =
          status.dataset.type === "success" &&
          /validated/i.test(status.textContent);

        if (success) validated = true;
        updateGuide();
      });

      observer.observe(status, {
        childList: true,
        characterData: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-type"]
      });
    }

    const variantsContainer =
      panel.querySelector(".jcn-v2-variants");

    if (variantsContainer) {
      new MutationObserver(() => {
        validated = false;
        updateGuide();
      }).observe(variantsContainer, {
        childList: true,
        subtree: true
      });
    }

    updateGuide();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initGuide);
  } else {
    initGuide();
  }
})();
