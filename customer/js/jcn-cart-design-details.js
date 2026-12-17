
/* =========================================================
   JCN APPAREL PRINTING SERVICES
   CUSTOMER CART - PERSONALIZED DESIGN DETAILS

   - Verified approved artwork
   - Actual front/back garment previews
   - Approved print format information
   - Exact customer-owned design revision
   - Legacy customization compatibility
   - Read-only visualization
========================================================= */

(() => {

  "use strict";

  if (window.__jcnCartDetailsLoaded) return;

  window.__jcnCartDetailsLoaded = true;

  const $ = id => document.getElementById(id);

  const API_BASE =
    ["localhost", "127.0.0.1"].includes(
      location.hostname
    ) && location.port === "5500"
      ? (window.location.origin + "")
      : "";

  const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const PRINT_LABELS = Object.freeze({

    pocket_3x3: "Pocket Size (3 × 3 in)",

    pocket_3_5x3_5: "Pocket Size (3.5 × 3.5 in)",

    across_chest_4x12: "Across Chest (4 × 12 in)",

    smaller_than_a4_8_2x6: "Smaller than A4 (8.2 × 6 in)",

    a4_8_2x11_6: "A4 Size (8.2 × 11.6 in)",

    side_print_4x15: "Side Print (4 × 15 in)",

    a3_11_6x16_5: "A3 Size (11.6 × 16.5 in)",

    a2_16x20: "A2 Size (16 × 20 in)"

  });

  const previewCache = new Map();

  let renderQueue = Promise.resolve();

  let viewerPromise = null;

  let cacheSession = null;


  /* =====================================================
     01. CUSTOMER SESSION
  ===================================================== */

  function getSession() {

    try {

      const user = JSON.parse(
        localStorage.getItem("customerUser") || "{}"
      );

      const token =
        localStorage.getItem("customerToken");

      if (!user.id || !token) return null;

      return {
        id: String(user.id),
        token
      };

    } catch {

      return null;
    }
  }

  function sameSession(session) {

    const current = getSession();

    return Boolean(
      current &&
      session &&
      current.id === session.id &&
      current.token === session.token
    );
  }

  function getSavedItems(session) {

    if (!session) return [];

    try {

      const items = JSON.parse(

        localStorage.getItem(
          `customerCart_${session.id}`
        ) || "[]"
      );

      return Array.isArray(items)
        ? items
        : [];

    } catch {

      return [];
    }
  }


  /* =====================================================
     02. SAFE DOM HELPERS
  ===================================================== */

  function create(tag, className, content) {

    const node = document.createElement(tag);

    if (className) {
      node.className = className;
    }

    if (content !== undefined) {
      node.textContent = content;
    }

    return node;
  }

  function addLine(parent, content) {

    const line = create(
      "p",
      "",
      content
    );

    parent.append(line);

    return line;
  }


  /* =====================================================
     03. LOAD APPROVED DESIGN DATA
  ===================================================== */

  async function loadApprovedDesign(item, session) {

    const reviewId =
      String(item.approved_design_id || "");

    const version =
      Number(item.approved_design_version);

    if (
      !UUID.test(reviewId) ||
      !Number.isSafeInteger(version) ||
      version < 1
    ) {

      throw new Error(
        "Invalid approved design reference."
      );
    }

    if (!sameSession(session)) {

      throw new Error(
        "Customer session changed."
      );
    }

    const response = await fetch(

      `${API_BASE}/api/customer/studio-v2/reviews/` +

      `${encodeURIComponent(reviewId)}/cart-artwork` +

      `?version=${encodeURIComponent(version)}`,

      {
        method: "GET",

        cache: "no-store",

        headers: {
          Authorization: `Bearer ${session.token}`,
          Accept: "application/json"
        },

        signal: AbortSignal.timeout(12000)
      }
    );

    const result = await response.json();

    if (!sameSession(session)) {

      throw new Error(
        "Customer session changed."
      );
    }

    if (
      !response.ok ||
      result.success !== true
    ) {

      throw new Error(

        result.message ||

        "Unable to verify the approved design."
      );
    }

    if (
      result.review_id !== reviewId ||
      result.version !== version ||
      result.status !== "Approved" ||
      result.checkout_ready !== false
    ) {

      throw new Error(
        "Unexpected approved design response."
      );
    }

    const studio = result.studio_review;

    if (
      !studio ||
      studio.garment?.productId !== item.product_id ||
      !Array.isArray(studio.variants) ||
      !Array.isArray(studio.prints) ||
      !Array.isArray(studio.proofs)
    ) {

      throw new Error(
        "Approved garment information is unavailable."
      );
    }

    /* Match exact approved variant. */

    const variant = studio.variants.find(v =>

      v.size === item.size &&

      v.color === item.color &&

      v.quantity === Number(item.quantity)
    );

    if (!variant) {

      throw new Error(
        "The cart variant no longer matches the approved design."
      );
    }

    return {
      category: result.category,
      studio,
      variant
    };
  }


  /* =====================================================
     04. LOAD EXISTING READ-ONLY 3D RENDERER
  ===================================================== */

  async function getViewer() {

    if (window.JCNDesigner3D) {

      return window.JCNDesigner3D;
    }

    if (!viewerPromise) {

      viewerPromise = import(

        "../../graphic-designer/js/jcn-designer-3d-preview.js"

      ).then(() => {

        if (
          typeof window.JCNDesigner3D?.mount !==
          "function"
        ) {

          throw new Error(
            "The garment preview renderer is unavailable."
          );
        }

        return window.JCNDesigner3D;

      }).catch(error => {

        viewerPromise = null;

        throw error;
      });
    }

    return viewerPromise;
  }


  /* =====================================================
     05. RENDER EXACT APPROVED GARMENT

     Uses the same GLB and artwork mapping as the
     Graphic Designer Portal.

     Only one renderer is mounted at a time.
  ===================================================== */

  async function generateMockups(data, session) {

    const viewer = await getViewer();

    if (!sameSession(session)) {

      throw new Error(
        "Customer session changed."
      );
    }

    const host = create(
      "div",
      "jcn-cart-render-host"
    );

    host.setAttribute(
      "aria-hidden",
      "true"
    );

    host.inert = true;

    document.body.append(host);

    let mockups = null;

    try {

      const selectedStudio = {

        ...data.studio,

        variants: [data.variant]

      };

      await viewer.mount(

        host,

        selectedStudio,

        data.category,

        result => {

          if (!sameSession(session)) return;

          mockups = result;
        }
      );

      const validPNG = value =>

        typeof value === "string" &&

        value.startsWith(
          "data:image/png;base64,"
        );

      if (
        !mockups ||
        !validPNG(mockups.front) ||
        !validPNG(mockups.back) ||
        !sameSession(session)
      ) {

        throw new Error(
          "3D garment preview could not be generated."
        );
      }

      return {

        front: mockups.front,

        back: mockups.back

      };

    } finally {

      viewer.dispose();

      host.remove();
    }
  }


  /* =====================================================
     06. SESSION-SCOPED PREVIEW CACHE

     No signed URLs or artwork data are written to
     localStorage.

     Prevent repeated GLB loading during cart rendering.
  ===================================================== */

  function previewKey(item) {

    return JSON.stringify([

      item.approved_design_id,

      Number(item.approved_design_version),

      item.product_id,

      item.size,

      item.color,

      Number(item.quantity)

    ]);
  }

  function getPreview(item, session) {

    if (!sameSession(session)) {

      return Promise.reject(
        new Error("Customer session changed.")
      );
    }

    if (
      !cacheSession ||
      cacheSession.id !== session.id ||
      cacheSession.token !== session.token
    ) {

      previewCache.clear();

      cacheSession = session;
    }

    const key = previewKey(item);

    const cached = previewCache.get(key);

    if (
      cached &&
      cached.expires > Date.now()
    ) {

      return cached.promise;
    }

    const task = renderQueue.then(async () => {

      if (!sameSession(session)) {

        throw new Error(
          "Customer session changed."
        );
      }

      const data = await loadApprovedDesign(
        item,
        session
      );

      let images = null;

      try {

        images = await generateMockups(
          data,
          session
        );

      } catch (error) {

        console.warn(
          "JCN Cart preview unavailable:",
          error.message
        );
      }

      if (!sameSession(session)) {

        throw new Error(
          "Customer session changed."
        );
      }

      return {

        prints: data.studio.prints,

        images

      };
    });

    // Keep later previews functional even if one fails.

    renderQueue = task.catch(() => {});

    const entry = {

      promise: task,

      expires: Infinity

    };

    previewCache.set(key, entry);

    task.then(result => {

      entry.expires =
        Date.now() +
        (result.images ? 120000 : 10000);

      // Limit the in-memory preview cache.

      while (previewCache.size > 12) {

        previewCache.delete(
          previewCache.keys().next().value
        );
      }

    }, () => {

      if (previewCache.get(key) === entry) {

        previewCache.delete(key);
      }
    });

    return task;
  }


  /* =====================================================
     07. FORMAT PRINT DETAILS
  ===================================================== */

  function printDescription(prints, side) {

    const print = prints.find(
      value => value.zone === side
    );

    if (!print) {

      return "No print selected";
    }

    return (

      PRINT_LABELS[print.format] ||

      String(print.format || "Print format unavailable")

    );
  }


  /* =====================================================
     08. FRONT AND BACK PREVIEW MODAL
  ===================================================== */

  function openPreview(item, images, session) {

    if (!sameSession(session)) return;

    const old = $("jcnCartDesignDialog");

    if (old) {

      if (old.open) old.close();

      old.remove();
    }

    const dialog = create(
      "dialog",
      "jcn-cart-design-dialog"
    );

    dialog.id = "jcnCartDesignDialog";

    const heading = create(
      "div",
      "jcn-cart-preview-heading"
    );

    const title = create(
      "h2",
      "",
      item.title || "Customized Garment"
    );

    title.id = "jcnCartPreviewTitle";

    dialog.setAttribute(
      "aria-labelledby",
      title.id
    );

    const close = create(
      "button",
      "jcn-cart-preview-button",
      "Close"
    );

    close.type = "button";

    close.addEventListener(
      "click",
      () => dialog.close()
    );

    heading.append(title, close);

    const subtitle = create(

      "p",

      "jcn-cart-preview-subtitle",

      `${item.size} / ${item.color} × ${item.quantity}`
    );

    const grid = create(
      "div",
      "jcn-cart-preview-grid"
    );

    for (const side of ["front", "back"]) {

      const figure = create(
        "figure",
        "jcn-cart-preview-figure"
      );

      const caption = create(

        "figcaption",

        "",

        side === "front"
          ? "Front View"
          : "Back View"
      );

      const image = create("img");

      image.src = images[side];

      image.alt =
        `Approved customized garment - ${side}`;

      figure.append(
        caption,
        image
      );

      grid.append(figure);
    }

    const note = create(

      "p",

      "jcn-cart-preview-subtitle",

      "Read-only preview of your approved design."
    );

    dialog.append(

      heading,

      subtitle,

      grid,

      note
    );

    dialog.addEventListener(

      "close",

      () => dialog.remove(),

      { once: true }
    );

    document.body.append(dialog);

    dialog.showModal();
  }


  /* =====================================================
     09. STUDIO V2 DESIGN DETAILS
  ===================================================== */

  function renderStudioDetails(node, item, session) {

    const info = node.querySelector(
      ".item-info"
    );

    if (
      !info ||
      info.querySelector(".jcn-custom-cart-detail")
    ) {

      return;
    }

    const panel = create(
      "div",
      "jcn-custom-cart-detail"
    );

    const heading = create(

      "strong",

      "",

      "PERSONALIZED JCN DESIGN"
    );

    panel.append(heading);

    addLine(

      panel,

      `Design ref: ${
        String(item.approved_design_id)
          .slice(0, 8)
          .toUpperCase()
      }`
    );

    const status = addLine(

      panel,

      "Verifying approved design..."
    );

    status.className =
      "jcn-cart-design-status";

    const front = addLine(

      panel,

      "Front print: Checking..."
    );

    const back = addLine(

      panel,

      "Back print: Checking..."
    );

    const button = create(

      "button",

      "jcn-cart-preview-button",

      "Preparing garment preview..."
    );

    button.type = "button";

    button.disabled = true;

    const note = create(

      "small",

      "",

      "Size, color and quantity are locked to the approved design."
    );

    panel.append(
      button,
      note
    );

    info.append(panel);

    function stillCurrent() {

      return (

        sameSession(session) &&

        node.isConnected &&

        node.dataset.jcnStudioCartKey ===
          String(item.cartKey)
      );
    }

    getPreview(item, session)

      .then(result => {

        if (!stillCurrent()) return;

        status.textContent =
          "Designer Approved";

        status.classList.add(
          "jcn-design-approved"
        );

        front.textContent =

          "Front print: " +

          printDescription(
            result.prints,
            "front"
          );

        back.textContent =

          "Back print: " +

          printDescription(
            result.prints,
            "back"
          );

        if (!result.images) {

          button.textContent =
            "3D preview unavailable";

          note.textContent =
            "Approval verified. The displayed product image is a catalog fallback.";

          return;
        }

        const productImage =
          node.querySelector(
            ".cart-product-image"
          );

        if (productImage) {

          productImage.src =
            result.images.front;

          productImage.alt =
            "Actual approved customized garment";

          productImage.classList.add(
            "jcn-customized-garment-image"
          );
        }

        button.disabled = false;

        button.textContent =
          "View Front & Back";

        button.addEventListener(

          "click",

          () => {

            if (!stillCurrent()) return;

            openPreview(
              item,
              result.images,
              session
            );
          }
        );

        note.textContent =
          Number(node.dataset.jcnGroupCount || 1) > 1
            ? `Approved artwork shown on ${item.color || "the first color"} · ${item.size || "first size"}. All variants are listed above.`
            : "Actual submitted garment and artwork. Read-only preview.";

      })

      .catch(error => {

        if (!stillCurrent()) return;

        status.textContent =
          "Design verification unavailable";

        status.classList.add(
          "jcn-design-error"
        );

        front.textContent =
          "Front print: Unverified";

        back.textContent =
          "Back print: Unverified";

        button.textContent =
          "Preview unavailable";

        note.textContent =
          error.message ||
          "Refresh the cart to try again.";
      });
  }


  /* =====================================================
     10. LEGACY CUSTOMIZATION DETAILS

     Preserve support for older cart entries.
  ===================================================== */

  function renderLegacyDetails(node, item) {

    const info = node.querySelector(
      ".item-info"
    );

    if (
      !info ||
      info.querySelector(".jcn-custom-cart-detail")
    ) {

      return;
    }

    const panel = create(

      "div",

      "jcn-custom-cart-detail"
    );

    panel.append(

      create(
        "strong",
        "",
        "PERSONALIZED JCN DESIGN"
      )
    );

    addLine(

      panel,

      "Product: " +

      (item.title || "Custom T-shirt")
    );

    addLine(

      panel,

      "Front print: " +

      (item.custom_front_print_size || "none")
    );

    addLine(

      panel,

      "Back print: " +

      (item.custom_back_print_size || "none")
    );

    if (item.custom_front_text) {

      addLine(

        panel,

        "Front text: " +

        item.custom_front_text
      );
    }

    if (item.custom_back_text) {

      addLine(

        panel,

        "Back text: " +

        item.custom_back_text
      );
    }

    addLine(

      panel,

      "Design ref: " +

      String(
        item.custom_design_request_id
      ).slice(0, 8).toUpperCase()
    );

    panel.append(

      create(

        "small",

        "",

        "Legacy customized design. Image shown is the base garment."
      )
    );

    info.append(panel);
  }


  /* =====================================================
     11. RENDER PERSONALIZED CART ITEMS
  ===================================================== */

  function render() {

    const holder = $("cartItems");

    const session = getSession();

    if (!holder || !session) return;

    const items = getSavedItems(session);

    const nodes = [

      ...holder.querySelectorAll(".cart-item")

    ];

    nodes.forEach((node, index) => {

      const key =
        node.dataset.jcnStudioCartKey;

      const item = key

        ? items.find(
            value => value.cartKey === key
          )

        : items[Number(node.dataset.jcnCartIndex ?? index)];

      if (
        !item ||
        !item.is_customized ||
        !item.custom_design_request_id
      ) {

        return;
      }

      const shownTitle = node.querySelector(

        ".item-info h3"

      )?.textContent?.trim();

      if (
        shownTitle &&
        shownTitle !==
          String(item.title || "").trim()
      ) {

        return;
      }

      if (item.source === "studio-v2") {

        if (!key || key !== item.cartKey) return;

        renderStudioDetails(
          node,
          item,
          session
        );

      } else {

        renderLegacyDetails(
          node,
          item
        );
      }
    });
  }


  /* =====================================================
     12. STYLES
  ===================================================== */

  const style = create("style");

  style.textContent = `

    .jcn-custom-cart-detail {
      padding: 13px 14px;
      margin-top: 10px;
      background: #21261d;
      border: 1px solid #b89a47;
      border-radius: 10px;
      color: #eee5d1;
      max-width: 420px;
    }

    .jcn-custom-cart-detail strong {
      display: block;
      color: #f1c965;
      font-size: 11px;
      letter-spacing: 1px;
      margin-bottom: 8px;
    }

    .jcn-custom-cart-detail p {
      margin: 5px 0;
      font-size: 12px;
      line-height: 1.5;
      color: #e9e7dd;
      overflow-wrap: anywhere;
    }

    .jcn-custom-cart-detail small {
      display: block;
      margin-top: 8px;
      color: #b9bead;
      font-size: 11px;
      line-height: 1.5;
      overflow-wrap: anywhere;
    }

    .jcn-design-approved {
      color: #70e2af !important;
      font-weight: 700;
    }

    .jcn-design-error {
      color: #ff9a9a !important;
    }

    .jcn-cart-preview-button {
      width: 100%;
      padding: 10px 14px;
      margin-top: 8px;
      border: 1px solid #b89a47;
      border-radius: 8px;
      color: #f1c965;
      background: #151515;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      transition: 0.2s ease;
    }

    .jcn-cart-preview-button:hover:not(:disabled) {
      background: #f1c965;
      color: #111;
    }

    .jcn-cart-preview-button:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }

    .cart-product-image.jcn-customized-garment-image {
      object-fit: contain !important;
      background: #aeb4bb;
    }

    .jcn-cart-design-dialog {
      width: min(920px, 94vw);
      max-height: 88vh;
      padding: 22px;
      border: 1px solid #b89a47;
      border-radius: 16px;
      background: #151515;
      color: #eee;
      overflow: auto;
    }

    .jcn-cart-design-dialog::backdrop {
      background: rgba(0, 0, 0, 0.8);
    }

    .jcn-cart-preview-heading {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 14px;
    }

    .jcn-cart-preview-heading h2 {
      font-size: 19px;
      color: #f1c965;
    }

    .jcn-cart-preview-heading button {
      width: auto;
    }

    .jcn-cart-preview-subtitle {
      color: #bcbcbc;
      font-size: 13px;
      margin: 12px 0;
    }

    .jcn-cart-preview-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 14px;
    }

    .jcn-cart-preview-figure {
      padding: 12px;
      margin: 0;
      border: 1px solid #554827;
      border-radius: 12px;
      background: #101010;
    }

    .jcn-cart-preview-figure figcaption {
      color: #f1c965;
      margin-bottom: 10px;
      font-weight: 700;
    }

    .jcn-cart-preview-figure img {
      display: block;
      width: 100%;
      height: auto;
      border-radius: 8px;
      background: #aeb4bb;
    }

    /* Offscreen renderer: keep valid canvas dimensions. */

    .jcn-cart-render-host {
      position: fixed;
      top: 0;
      left: -10000px;
      width: 480px;
      pointer-events: none;
    }

    .jcn-cart-render-host .jcn-designer-3d-viewport {
      display: block;
      width: 480px;
      height: 480px;
    }

    .jcn-cart-render-host canvas {
      display: block;
      width: 100%;
      height: 100%;
    }

    @media (max-width: 600px) {

      .jcn-cart-preview-grid {
        grid-template-columns: minmax(0, 1fr);
      }

      .jcn-cart-design-dialog {
        padding: 14px;
      }
    }

  `;

  document.head.append(style);


  /* =====================================================
     13. INITIALIZATION AND CART OBSERVER
  ===================================================== */

  function initialize() {

    const holder = $("cartItems");

    if (!holder) return;

    render();

    const observer = new MutationObserver(
      () => render()
    );

    observer.observe(holder, {

      childList: true,

      subtree: false

    });
  }

  window.addEventListener("storage", event => {

    if (
      event.key !== null &&
      event.key !== "customerToken" &&
      event.key !== "customerUser"
    ) {

      return;
    }

    if (
      cacheSession &&
      !sameSession(cacheSession)
    ) {

      previewCache.clear();

      cacheSession = null;

      const dialog = $("jcnCartDesignDialog");

      if (dialog?.open) {

        dialog.close();
      }

      // Remove old customer data from the page.
      location.reload();
    }
  });

  if (document.readyState === "loading") {

    document.addEventListener(

      "DOMContentLoaded",

      initialize,

      { once: true }
    );

  } else {

    initialize();
  }

})();
