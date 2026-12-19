/* =========================================================
   JCN PERSONAL FIT STUDIO
   FOCUS WORKSPACE + YOUR CREATION + DTF ESTIMATE

   - Preserve existing 3D and BodyFit controllers
   - Shared Your Creation drawer
   - Garment and Design summary
   - Front/Back DTF printing estimate
   - Review summary on the left column
   - Preserve existing checkout restrictions
========================================================= */

(() => {

  "use strict";

  const $ = id => document.getElementById(id);

  const editor = $("editorPanel");
  const center = document.querySelector(".center-panel");
  const header = document.querySelector(".site-header");
  const guidance = $("bottomGuidance");
  const summary = document.querySelector(".order-panel");

  /* ======================================================
     01. VALIDATE REQUIRED ELEMENTS
  ====================================================== */

  if (
    !editor ||
    !center ||
    !header ||
    !guidance ||
    !summary
  ) {
    return;
  }

  // Prevent duplicate workspace initialization.
  if ($("jcnFocusMain")) return;

  const required = [
    "shirtPanel",
    "designPanel",
    "reviewPanel",
    "designStage"
  ];

  if (required.some(id => !$(id))) {

    console.warn(
      "JCN focus workspace: required elements are missing."
    );

    return;
  }

  /* ======================================================
     02. FOCUS WORKSPACE STRUCTURE
  ====================================================== */

  const focus = document.createElement("div");

  focus.className = "jcn-focus-main";
  focus.id = "jcnFocusMain";

  const work = document.createElement("section");

  work.className = "jcn-focus-content";

  work.setAttribute(
    "aria-label",
    "Current customization step"
  );

  const preview = document.createElement("section");

  preview.className = "jcn-focus-preview";

  preview.setAttribute(
    "aria-label",
    "Clothing and fit preview"
  );

  focus.append(work, preview);

  // Move existing DOM elements without cloning.
  for (const id of ["shirtPanel", "reviewPanel"]) {

    work.append($(id));

  }

  preview.append($("designStage"));

  center.insertBefore(focus, guidance);

  /* ======================================================
     03. SELECTED GARMENT HERO
  ====================================================== */

  const shirtPanel = $("shirtPanel");

  const hero = document.createElement("div");

  hero.className = "jcn-focus-product-hero";
  hero.id = "jcnFocusProductHero";

  function handleImageError(image) {

    if (!image) return;

    image.addEventListener("error", () => {

      image.hidden = true;

    });

  }

  const heroImage = document.createElement("img");

  heroImage.hidden = true;
  heroImage.alt = "";

  handleImageError(heroImage);
  handleImageError($("summaryImage"));

  const heroInfo = document.createElement("div");

  heroInfo.className = "jcn-focus-product-info";

  const heroKicker = document.createElement("small");

  heroKicker.textContent = "CURRENT APPAREL";

  const heroTitle = document.createElement("strong");

  heroTitle.textContent = "Choose a product";

  const heroDetails = document.createElement("span");

  heroDetails.textContent =
    "Select an available JCN product.";

  const heroPrice = document.createElement("b");

  heroPrice.textContent =
    "Base price not selected";

  const heroChange = document.createElement("button");

  heroChange.type = "button";

  heroChange.className =
    "jcn-focus-change-apparel";

  heroChange.textContent = "Change Apparel";

  heroChange.addEventListener("click", () => {

    window.JCNStudioPhase1OpenCatalog?.();

  });

  heroInfo.append(
    heroKicker,
    heroTitle,
    heroDetails,
    heroPrice,
    heroChange
  );

  hero.append(
    heroImage,
    heroInfo
  );

  const heroAnchor = shirtPanel?.querySelector(
    ".section-title-row"
  );

  if (heroAnchor) {

    heroAnchor.after(hero);

  }

  /* ======================================================
     04. GARMENT VIEW CONTROLS
  ====================================================== */

  const stage = $("designStage");

  const photo = $("jcnShirtPhoto");

  const shirtViews = {

    garment: $("jcnViewShirtGarment"),

    avatar: $("jcnViewShirtAvatar"),

    photo: $("jcnViewProductPhoto")

  };

  let preferredShirtView;

  let shirtProductId;

  /* ======================================================
     UPDATE GARMENT VIEW
  ====================================================== */

  function updateShirtView(selected) {

    const available =
      preferredShirtView === "photo"
        ? Boolean(selected?.image)
        : Boolean(selected?.model);

    if (!available) {

      preferredShirtView = undefined;

    }

    const view =
      preferredShirtView ??
      (
        selected?.model
          ? "garment"
          : "photo"
      );

    stage.dataset.jcnShirtView = view;

    stage.dataset.jcnShirtPhoto =
      String(view === "photo");

    for (
      const [name, button]
      of Object.entries(shirtViews)
    ) {

      if (!button) continue;

      button.disabled =
        name === "photo"
          ? !selected?.image
          : !selected?.model;

      button.setAttribute(
        "aria-pressed",
        String(view === name)
      );

    }

    const engine = window.JCNStudio3D;

    const framing =
      view === "garment"
        ? "shirt"
        : "full";

    if (
      view !== "photo" &&
      engine &&
      typeof engine.framing === "function" &&
      typeof engine.setMode === "function" &&
      engine.framing() !== framing
    ) {

      engine.setMode(
        "3d",
        framing
      );

    }

  }

  /* ======================================================
     GARMENT / AVATAR / PHOTO BUTTONS
  ====================================================== */

  for (
    const [view, button]
    of Object.entries(shirtViews)
  ) {

    button?.addEventListener("click", () => {

      if (button.disabled) return;

      preferredShirtView = view;

      updateShirtView(
        window.JCNStudio3DBridge?.selection?.()
      );

    });

  }

  const photoUnavailable =
    $("jcnShirtPhotoUnavailable");

  photo?.addEventListener("error", () => {

    photo.hidden = true;

    if (photoUnavailable) {

      photoUnavailable.hidden = false;

    }

  });

  /* ======================================================
     05. UPDATE GARMENT HERO
  ====================================================== */

  function updateHero() {

    const selected =
      window.JCNStudio3DBridge?.selection?.();

    if (shirtProductId !== selected?.id) {

      shirtProductId = selected?.id;

      preferredShirtView = undefined;

    }

    if (
      document.body.dataset.jcnFocusStep === "shirt"
    ) {

      updateShirtView(selected);

    }

    /* ==================================================
       PRODUCT PHOTO
    ================================================== */

    if (photo) {

      const image =
        selected?.image || "";

      if (
        (photo.getAttribute("src") || "") !== image
      ) {

        photo.hidden = !image;

        if (image) {

          photo.src = image;

        } else {

          photo.removeAttribute("src");

        }

      }

      if (photoUnavailable) {

        photoUnavailable.hidden =
          !photo.hidden;

        photoUnavailable.textContent =
          selected
            ? "Catalog photo unavailable."
            : "Choose a garment to see its preview.";

      }

      photo.alt =
        selected?.name || "";

    }

    /* ==================================================
       NO GARMENT SELECTED
    ================================================== */

    if (!selected) {

      heroChange.textContent =
        "Choose Apparel";

      heroImage.hidden = true;

      heroImage.removeAttribute("src");

      heroTitle.textContent =
        "Choose a product";

      heroDetails.textContent =
        "Select an available JCN garment.";

      heroPrice.textContent =
        "Base price not selected";

      return;

    }

    /* ==================================================
       SELECTED GARMENT INFORMATION
    ================================================== */

    heroChange.textContent =
      "Change Apparel";

    heroTitle.textContent =
      selected.name ||
      "Selected JCN garment";

    heroDetails.textContent = [

      selected.category,

      "Preview " +
        (selected.size || "—") +
        " / " +
        (selected.color || "—"),

      selected.model ? "" : "3D unavailable",
      selected.model?.garmentNode === "JCN_Fleece_Hoodie" ? "Select Back to see the hood" : ""

    ]
      .filter(Boolean)
      .join(" · ");

    const image =
      selected.image || "";

    if (
      (heroImage.getAttribute("src") || "") !== image
    ) {

      heroImage.hidden = !image;

      if (image) {

        heroImage.src = image;

      } else {

        heroImage.removeAttribute("src");

      }

    }

    heroPrice.textContent =
      $("basePrice")?.textContent ||
      "Price pending";

  }

  window.addEventListener(
    "jcn:studio3d-selection",
    updateHero
  );

  updateHero();

  /* ======================================================
     06. STEP INTRODUCTION
  ====================================================== */

  const intro = document.createElement("div");

  intro.className =
    "jcn-focus-step-intro";

  intro.innerHTML = `
    <span>YOUR WORKFLOW</span>
    <strong>Personal Fit Studio</strong>
    <small>Make one decision at a time.</small>
  `;

  const stepList =
    editor.querySelector(".steps-list");

  if (stepList) {

    editor.insertBefore(
      intro,
      stepList
    );

  }

  const contextual =
    document.createElement("div");

  contextual.className =
    "jcn-focus-preview-label";

  contextual.id =
    "jcnFocusPreviewLabel";

  preview.prepend(contextual);

  /* ======================================================
     07. SHARED YOUR CREATION SUMMARY
  ====================================================== */

  const basket =
    document.createElement("button");

  basket.type = "button";

  basket.className =
    "jcn-focus-summary-toggle";

  basket.id =
    "jcnFocusSummaryToggle";

  basket.setAttribute(
    "aria-controls",
    "jcnFocusSummary"
  );

  basket.setAttribute(
    "aria-expanded",
    "false"
  );

  basket.textContent =
    "Summary · 0";

  const actions =
    header.querySelector(".header-actions");

  if (actions) {

    actions.prepend(basket);

  }

  summary.id =
    "jcnFocusSummary";

  const summaryHome =
    summary.parentNode;

  const reviewPanel =
    $("reviewPanel");

  /* ======================================================
     CLOSE SUMMARY BUTTON
  ====================================================== */

  const close =
    document.createElement("button");

  close.type = "button";

  close.className =
    "jcn-focus-summary-close";

  close.setAttribute(
    "aria-label",
    "Close order summary"
  );

  close.textContent =
    "Close ×";

  summary.prepend(close);

  /* ======================================================
     SUMMARY BACKDROP
  ====================================================== */

  const veil =
    document.createElement("div");

  veil.className =
    "jcn-focus-summary-veil";

  veil.hidden = true;

  document.body.append(veil);

  /* ======================================================
     08. DTF ESTIMATE
  ====================================================== */

  const totals =
    summary.querySelector(
      ".summary-section.totals"
    );

  const dtfPreview =
    document.createElement("section");

  dtfPreview.id =
    "jcnFocusDtfEstimate";

  dtfPreview.className =
    "summary-section jcn-focus-dtf-estimate";

  dtfPreview.hidden = true;

  dtfPreview.innerHTML = `

    <h3>Design Printing Estimate</h3>

    <div class="detail-price-row">

      <span>DTF printing subtotal</span>

      <strong id="jcnFocusDtfSubtotal">
        —
      </strong>

    </div>

    <div class="detail-price-row">

      <span>Estimated garment + printing</span>

      <strong id="jcnFocusEstimatedTotal">
        —
      </strong>

    </div>

    <p
      id="jcnFocusDtfBreakdown"
      class="muted"
      role="status"
    ></p>

    <small>
      JCN will confirm the final price after your design review.
    </small>

  `;

  if (totals) {

    totals.insertAdjacentElement(
      "afterend",
      dtfPreview
    );

  } else {

    summary.append(dtfPreview);

  }

  /* ======================================================
     09. CURRENCY FORMAT
  ====================================================== */

  const php = value =>

    new Intl.NumberFormat(
      "en-PH",
      {
        style: "currency",
        currency: "PHP"
      }
    ).format(value);

  /* ======================================================
     GET GARMENT SUBTOTAL
  ====================================================== */

  function garmentSubtotal() {

    const text =
      $("garmentSubtotal")
        ?.textContent
        ?.trim() || "";

    if (
      !/^(?:₱|PHP\s*)?[\d,]+(?:\.\d{1,2})?$/i.test(text)
    ) {

      return null;

    }

    const amount = Number(
      text.replace(/[^\d.]/g, "")
    );

    const cents =
      Math.round(amount * 100);

    return (
      Number.isFinite(amount) &&
      Number.isSafeInteger(cents) &&
      cents >= 0
    )
      ? cents
      : null;

  }

  /* ======================================================
     10. LIVE DTF PRICE ESTIMATE

     DESIGN:
     Shared Your Creation drawer.

     REVIEW:
     Full summary on the left column.

     This estimate is display-only.
     No checkout or payment authorization.
  ====================================================== */

  function renderDesignPrice() {

    const activeStep =
      document.body.dataset.jcnFocusStep;

    const showEstimate =
      activeStep === "design" ||
      activeStep === "review";

    dtfPreview.hidden = !showEstimate;

    if (!showEstimate) return;

    const dtf =
      window.JCNStudioDTF;

    const design =
      window.JCNStudioDesign;

    const bridge =
      window.JCNStudio3DBridge;

    const state =
      window.JCNStudioPhase1State?.snapshot?.();

    const subtotalElement =
      $("jcnFocusDtfSubtotal");

    const totalElement =
      $("jcnFocusEstimatedTotal");

    const breakdownElement =
      $("jcnFocusDtfBreakdown");

    if (
      !subtotalElement ||
      !totalElement ||
      !breakdownElement
    ) {

      return;

    }

    /* ==================================================
       GARMENT QUANTITY
    ================================================== */

    const variants =
      Array.isArray(state?.variants)
        ? state.variants
        : [];

    const quantity =
      variants.reduce((total, variant) => {

        const count =
          Number(variant.quantity);

        return total + (

          Number.isSafeInteger(count) &&
          count > 0

            ? count

            : 0

        );

      }, 0);

    /* ==================================================
       PRINT SELECTION AND ARTWORK
    ================================================== */

    const selection =
      design?.printing?.();

    const layers =
      bridge?.layers?.();

    const breakdown = [];

    let unitCents = 0;

    let pricePending =
      !layers ||
      !Number.isSafeInteger(quantity);

    /* ==================================================
       CHECK FRONT AND BACK PRINTING
    ================================================== */

    for (
      const side
      of ["front", "back"]
    ) {

      const sideLayers =
        layers?.[side];

      const hasArtwork =

        Array.isArray(sideLayers) &&

        sideLayers.some(
          layer => !layer.hidden
        );

      if (!hasArtwork) continue;

      const format =
        dtf?.find?.(
          selection?.[side]
        );

      const supported =

        format &&

        typeof dtf?.eligible === "function" &&

        dtf.eligible(
          format,
          side
        );

      const rate =
        Number(format?.unitCents);

      /* ================================================
         INVALID PRINTING CONFIGURATION

         Never display invalid or unsupported
         artwork as a free print.
      ================================================ */

      if (

        !supported ||

        !Number.isSafeInteger(rate) ||

        rate < 0 ||

        (

          selection?.version != null &&

          dtf?.version != null &&

          selection.version !== dtf.version

        )

      ) {

        pricePending = true;

        continue;

      }

      unitCents += rate;

      breakdown.push(

        `${
          side === "front"
            ? "Front"
            : "Back"
        }: ` +

        `${format.name} ` +

        `${php(rate / 100)}/pc`

      );

    }

    /* ==================================================
       VALIDATED GARMENT PRICE
    ================================================== */

    const garmentCents =
      state?.validated
        ? garmentSubtotal()
        : null;

    const validGarment =

      Number.isSafeInteger(quantity) &&

      quantity > 0 &&

      Number.isSafeInteger(garmentCents) &&

      garmentCents >= 0;

    const printingCents =
      unitCents * quantity;

    if (

      !Number.isSafeInteger(printingCents) ||

      (

        validGarment &&

        !Number.isSafeInteger(
          garmentCents + printingCents
        )

      )

    ) {

      pricePending = true;

    }

    /* ==================================================
       DTF SUBTOTAL
    ================================================== */

    subtotalElement.textContent =

      quantity <= 0

        ? "—"

        : pricePending

          ? "Pending print selection"

          : php(printingCents / 100);

    /* ==================================================
       ESTIMATED TOTAL PRICE
    ================================================== */

    totalElement.textContent =

      !validGarment

        ? "Pending garment validation"

        : pricePending

          ? "Pending DTF pricing"

          : php(
              (
                garmentCents +
                printingCents
              ) / 100
            );

    /* ==================================================
       PRINTING BREAKDOWN
    ================================================== */

    breakdownElement.textContent =

      quantity <= 0

        ? "Select garment sizes and quantities first."

        : pricePending

          ? "Choose a valid DTF format for every printed side."

          : breakdown.length

            ? `${
                breakdown.join(" + ")
              } × ${quantity} pc(s).`

            : "No DTF charge. Add visible artwork and select a print format.";

  }

  /* ======================================================
     11. LIVE PRICE UPDATE EVENTS
  ====================================================== */

  const priceEvents = [

    "jcn:studio3d-selection",

    "jcn:studio3d-layers",

    "jcn:studio3d-print-type",

    "jcn:studio-draft-presentation",

    "jcn:studio-draft-restored"

  ];

  for (const event of priceEvents) {

    window.addEventListener(
      event,
      renderDesignPrice
    );

  }

  /* ======================================================
     OBSERVE GARMENT SUBTOTAL CHANGES
  ====================================================== */

  const garmentPriceElement =
    $("garmentSubtotal");

  if (
    garmentPriceElement &&
    window.MutationObserver
  ) {

    const observer =
      new window.MutationObserver(
        renderDesignPrice
      );

    observer.observe(

      garmentPriceElement,

      {

        childList: true,

        characterData: true,

        subtree: true

      }

    );

  }

  /* ======================================================
     12. OPEN AND CLOSE YOUR CREATION
  ====================================================== */

  const background = [

    editor,

    center,

    header,

    $("appNav")

  ].filter(Boolean);

  let previousInert = null;

  /* ======================================================
     CLOSE SUMMARY DRAWER
  ====================================================== */

  function closeSummary() {

    if (previousInert) {

      for (
        const [panel, inert]
        of previousInert
      ) {

        panel.inert = inert;

      }

      previousInert = null;

    }

    summary.removeAttribute(
      "aria-modal"
    );

    summary.removeAttribute(
      "role"
    );

    document.body.classList.remove(
      "jcn-focus-show-summary"
    );

    basket.setAttribute(
      "aria-expanded",
      "false"
    );

    veil.hidden = true;

  }

  /* ======================================================
     OPEN SUMMARY DRAWER
  ====================================================== */

  function openSummary() {

    // The summary is already inline during Review.
    if (
      basket.hidden ||
      previousInert
    ) {

      return;

    }

    renderDesignPrice();

    previousInert =
      background.map(panel => [

        panel,

        Boolean(panel.inert)

      ]);

    for (const panel of background) {

      panel.inert = true;

    }

    summary.setAttribute(
      "aria-modal",
      "true"
    );

    summary.setAttribute(
      "role",
      "dialog"
    );

    document.body.classList.add(
      "jcn-focus-show-summary"
    );

    basket.setAttribute(
      "aria-expanded",
      "true"
    );

    veil.hidden = false;

    close.focus();

  }

  /* ======================================================
     SUMMARY TOGGLE EVENT
  ====================================================== */

  basket.addEventListener("click", () => {

    const opened =
      document.body.classList.contains(
        "jcn-focus-show-summary"
      );

    if (opened) {

      closeSummary();

    } else {

      openSummary();

    }

  });

  /* ======================================================
     CLOSE BUTTON EVENT
  ====================================================== */

  close.addEventListener("click", () => {

    closeSummary();

    if (!basket.hidden) {

      basket.focus();

    }

  });

  /* ======================================================
     BACKDROP CLICK EVENT
  ====================================================== */

  veil.addEventListener("click", () => {

    closeSummary();

    if (!basket.hidden) {

      basket.focus();

    }

  });

  /* ======================================================
     RESPONSIVE SUMMARY HANDLING
  ====================================================== */

  const summaryBreakpoint =
    window.matchMedia?.(
      "(max-width:1250px)"
    );

  summaryBreakpoint?.addEventListener?.(

    "change",

    event => {

      if (!event.matches) {

        closeSummary();

      }

    }

  );

  /* ======================================================
     13. KEYBOARD ACCESSIBILITY
  ====================================================== */

  document.addEventListener("keydown", event => {

    if (

      !document.body.classList.contains(
        "jcn-focus-show-summary"
      )

    ) {

      return;

    }

    /* ==================================================
       ESCAPE KEY
    ================================================== */

    if (event.key === "Escape") {

      event.preventDefault();

      closeSummary();

      if (!basket.hidden) {

        basket.focus();

      }

      return;

    }

    /* ==================================================
       KEYBOARD FOCUS TRAP
    ================================================== */

    if (event.key !== "Tab") return;

    const nodes = [

      ...summary.querySelectorAll(

        "button:not(:disabled)," +

        "a[href]," +

        "input:not(:disabled)," +

        "select:not(:disabled)," +

        "textarea:not(:disabled)"

      )

    ].filter(node =>

      node.getClientRects().length &&

      !node.hidden

    );

    if (!nodes.length) {

      event.preventDefault();

      close.focus();

      return;

    }

    const first = nodes[0];

    const last = nodes.at(-1);

    if (
      event.shiftKey &&
      document.activeElement === first
    ) {

      event.preventDefault();

      last?.focus();

    } else if (

      !event.shiftKey &&

      document.activeElement === last

    ) {

      event.preventDefault();

      first?.focus();

    }

  });

  /* ======================================================
     14. WORKSPACE STEP DEFINITIONS
  ====================================================== */

  const names = {

    shirt: {

      name: "01 / SHIRT & SIZE",

      title: "Choose your garment",

      helper:
        "Select a size, color and quantity to continue."

    },

    design: {

      name: "02 / DESIGN",

      title: "Design workspace",

      helper: ""

    },

    review: {

      name: "03 / REVIEW",

      title: "Review your design",

      helper:
        "Check the artwork and confirmed garment selection."

    }

  };

  const top =
    document.createElement("div");

  top.className =
    "jcn-focus-workspace-head";

  top.innerHTML = `

    <div>

      <span id="jcnFocusStepTag"></span>

      <h1
        id="jcnFocusStepTitle"
        tabindex="-1"
      ></h1>

      <p id="jcnFocusStepHelper"></p>

    </div>

  `;

  center.prepend(top);

  const hideInside =
    editor.querySelector(
      ".editor-intro"
    );

  if (hideInside) {

    hideInside.setAttribute(
      "data-jcn-focus-hidden",
      "true"
    );

  }

  /* ======================================================
     15. STEP NAVIGATION AND SUMMARY VISIBILITY

     GARMENT:
     - Your Creation drawer available
     - DTF estimate hidden

     DESIGN:
     - Your Creation drawer available
     - Live DTF estimate visible inside drawer

     REVIEW:
     - Your Creation on left column
     - Review panel below 3D preview
     - Summary toggle hidden
     - Existing review functionality preserved
  ====================================================== */

  function showStep(step) {

    const key =
      Object.hasOwn(names, step)

        ? step

        : "shirt";

    const item = names[key];

    const previous =
      document.body.dataset.jcnFocusStep;

    /* ==================================================
       CLOSE DRAWER BEFORE MOVING ELEMENTS

       Prevents the inline Review panel from
       inheriting an inert background state.
    ================================================== */

    closeSummary();

    document.body.dataset.jcnFocusStep = key;

    focus.dataset.jcnFocusStep = key;

    /* ==================================================
       SUMMARY VISIBILITY
    ================================================== */

    summary.hidden = false;

    basket.hidden =
      key === "review";

    close.hidden =
      key === "review";

    /* ==================================================
       REVIEW LAYOUT
    ================================================== */

    if (key === "review") {

      /*
       * Move Your Creation to the left column.
       * Preserve existing summary fields.
       */

      if (summary.parentNode !== work) {

        work.prepend(summary);

      }

      /*
       * Move existing Review panel below
       * the 3D preview.
       */

      if (reviewPanel.parentNode !== preview) {

        preview.append(reviewPanel);

      }

    } else {

      /* ================================================
         RESTORE GARMENT AND DESIGN LAYOUT
      ================================================ */

      if (reviewPanel.parentNode !== work) {

        work.append(reviewPanel);

      }

      if (summary.parentNode !== summaryHome) {

        summaryHome.append(summary);

      }

    }

    /* ==================================================
       GARMENT VIEW RESTORATION
    ================================================== */

    if (key === "shirt") {

      updateShirtView(
        window.JCNStudio3DBridge?.selection?.()
      );

    }

    /* ==================================================
       UPDATE WORKSPACE HEADING
    ================================================== */

    $("jcnFocusStepTag").textContent =
      item.name;

    $("jcnFocusStepTitle").textContent =
      item.title;

    $("jcnFocusStepHelper").textContent =
      item.helper;

    $("jcnFocusStepHelper").hidden =
      !item.helper;

    contextual.textContent =
      "GARMENT PREVIEW · AVATAR TRY-ON";

    contextual.hidden =

      key === "design" ||

      key === "review";

    /* ==================================================
       REFRESH PRINTING ESTIMATE
    ================================================== */

    renderDesignPrice();

    /* ==================================================
       RESET WORKSPACE SCROLL
    ================================================== */

    if (typeof work.scrollTo === "function") {

      work.scrollTo({

        top: 0,

        behavior: "instant"

      });

    } else {

      work.scrollTop = 0;

    }

    if (typeof center.scrollTo === "function") {

      center.scrollTo({

        top: 0,

        behavior: "instant"

      });

    } else {

      center.scrollTop = 0;

    }

    /* ==================================================
       STEP CHANGE ACCESSIBILITY
    ================================================== */

    if (
      previous &&
      previous !== key
    ) {

      window.scrollTo?.(0, 0);

      $("jcnFocusStepTitle")?.focus();

    }

  }

  /* ======================================================
     16. WORKSPACE STEP EVENT
  ====================================================== */

  window.addEventListener(

    "jcn:studio3d-step",

    event => {

      showStep(
        event.detail?.step
      );

    }

  );

  /* ======================================================
     17. PREVENT INVALID STEP NAVIGATION
  ====================================================== */

  document.addEventListener(

    "click",

    event => {

      const target =
        event.target?.closest?.(
          ".step-card[data-step]"
        );

      if (

        !target ||

        target.dataset.step === "shirt"

      ) {

        return;

      }

      /* ================================================
         REQUIRE VALIDATED GARMENT SELECTION
      ================================================ */

      if (
        window.JCNStudioPhase1State?.canContinue?.()
      ) {

        return;

      }

      event.preventDefault();

      event.stopImmediatePropagation();

      /* ================================================
         DISPLAY VALIDATION MESSAGE
      ================================================ */

      const status = $("jcnV2Status");

      if (status) {

        status.textContent =

          "Select a size, color and quantity, then " +

          "confirm your selection.";

        status.dataset.type = "error";

      }

      /* ================================================
         RETURN TO GARMENT STEP
      ================================================ */

      const shirtButton =
        document.querySelector(
          '.step-card[data-step="shirt"]'
        );

      if (

        shirtButton &&

        !shirtButton.classList.contains("active")

      ) {

        shirtButton.click();

      }

      /* ================================================
         SCROLL TO GARMENT SELECTOR
      ================================================ */

      const selector = $("jcnNewVariant")?.hidden ? $("jcnV2Check") : $("jcnV2Add");

      if (

        selector &&

        typeof selector.scrollIntoView === "function"

      ) {

        selector.scrollIntoView({

          block: "nearest",

          behavior: "smooth"

        });

      }

    },

    true

  );

  /* ======================================================
     18. INITIALIZE WORKSPACE
  ====================================================== */

  const selected =
    document.querySelector(
      ".step-card.active"
    );

  showStep(
    selected?.dataset.step || "shirt"
  );

  document.body.classList.add(
    "jcn-focused-studio"
  );

  /* ======================================================
     19. CHECKOUT SECURITY BOUNDARY

     Existing Studio review workflow remains
     responsible for verified designer approval.

     This layout module must never authorize
     checkout, payment, or order creation.
  ====================================================== */

  const reviewButton =
    $("reviewButton");

  if (reviewButton) {

    reviewButton.disabled = true;

    reviewButton.title =

      "Studio checkout requires an approved print " +

      "quote and the exact approved proof.";

  }

})();
