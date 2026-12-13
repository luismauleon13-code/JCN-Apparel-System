
/* =========================================================
   JCN APPAREL PRINTING SERVICES
   STUDIO V2 — GRAPHIC DESIGNER REVIEW WORKFLOW

   01. Configuration
   02. Review UI
   03. Send Button Placement
   04. Review State
   05. Draft Validation
   06. API Requests
   07. Review Status
   08. Artwork Proof Generation
   09. Submit to Graphic Designer
   10. Automatic Status Refresh
   11. Approved Design to Cart

   SECURITY:
   - No direct checkout
   - No payment capture
   - No stock deduction
   - Backend verifies approval before Cart
========================================================= */

(() => {
  "use strict";

  /* =======================================================
     01. CONFIGURATION
  ======================================================= */

  const $ = id => document.getElementById(id);

  const anchor = $("jcnV2QuoteReviewButton");
  const mount = $("jcnStudioReviewMount");

  if (!mount) return;

  const base =
    ["localhost", "127.0.0.1"].includes(
      location.hostname
    ) && location.port === "5500"
      ? (window.location.origin + "")
      : "";

  // Keep the existing quote anchor for compatibility.
  if (anchor) {
    anchor.hidden = true;
    anchor.style.display = "none";
  }

  /* =======================================================
     02. CREATE GRAPHIC DESIGNER REVIEW UI
  ======================================================= */

  const section = document.createElement("section");

  section.className = "jcn-designer-review";
  section.setAttribute(
    "aria-label",
    "Design approval and designer review"
  );

  section.dataset.reviewState = "draft";

  // SEND BUTTON

  const submit = document.createElement("button");

  submit.type = "button";
  submit.id = "jcnSendDesignerTopBtn";
  submit.className = "jcn-review-submit primary-btn";
  submit.textContent = "Send to Graphic Designer";
  submit.hidden = true;

  // HIDDEN REFRESH CONTROL

  const refresh = document.createElement("button");

  refresh.type = "button";
  refresh.id = "jcnReviewRefreshButton";
  refresh.className = "jcn-review-refresh secondary-btn";
  refresh.textContent = "Refresh Review Status";
  refresh.hidden = true;

  // REVIEW STATUS

  const status = document.createElement("p");

  status.className = "jcn-review-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  status.textContent =
    "Draft — save your design before submitting it for review.";

  // CART BUTTON

  const addToCart = document.createElement("button");

  addToCart.type = "button";
  addToCart.className = "jcn-review-cart primary-btn";
  addToCart.textContent = "Add to Cart";
  addToCart.disabled = true;

  addToCart.setAttribute(
    "aria-label",
    "Add designer-approved customized design to cart"
  );

  // CHECKOUT BUTTON

  const checkout = document.createElement("button");

  checkout.type = "button";
  checkout.className = "jcn-review-checkout secondary-btn";
  checkout.textContent = "Checkout";
  checkout.disabled = true;

  checkout.title =
    "Customized checkout requires verified order integration.";

  // INFORMATION NOTICE

  const checkoutNotice = document.createElement("p");

  checkoutNotice.className = "jcn-review-notice muted";

  checkoutNotice.textContent =
    "Only designer-approved designs can be added to the cart or checkout.";

  // ACTION GROUPS

  const actionGroup = document.createElement("div");

  actionGroup.className = "jcn-review-primary-actions";

  const cartGroup = document.createElement("div");

  cartGroup.className = "jcn-review-order-actions";

  actionGroup.append(refresh);
  cartGroup.append(addToCart, checkout);

  section.append(
    actionGroup,
    status,
    cartGroup,
    checkoutNotice
  );

  mount.replaceChildren(section);

  /* =======================================================
     03. SEND BUTTON — CORRECT WORKSPACE POSITION

     Desired:
     - Below workspace heading
     - Above artwork/3D preview
     - Visible only on Review
     - Not inside My Designs
  ======================================================= */

  const centerPanel = document.querySelector(
    ".center-panel"
  );

  const workspaceHeader = document.querySelector(
    ".jcn-focus-workspace-head"
  );

  const designerActionArea = document.createElement("div");

  designerActionArea.id = "jcnDesignerActionArea";
  designerActionArea.className = "jcn-designer-action-area";
  designerActionArea.hidden = true;

  designerActionArea.append(submit);

  if (
    centerPanel &&
    workspaceHeader?.parentNode === centerPanel
  ) {
    workspaceHeader.insertAdjacentElement(
      "afterend",
      designerActionArea
    );

  } else if (centerPanel) {
    centerPanel.prepend(designerActionArea);

  } else {
    // Safe fallback if layout structure changes.
    actionGroup.prepend(submit);
  }

  /* =======================================================
     04. WORKFLOW STATE
  ======================================================= */

  let approvedCartReview = null;
  let cartAdding = false;
  let reviewBusy = false;

  const notificationReviewId =
    typeof URLSearchParams === "function"
      ? new URLSearchParams(location.search || "")
          .get("review_id")
      : null;

  let openingNotification =
    Boolean(notificationReviewId);

  // Prevent stale asynchronous results from being applied
  // after the customer edits/restores another draft.
  let draftGeneration = 0;

  const currentStep = () =>
    document.body.dataset.jcnFocusStep || "shirt";

  function syncDesignerButtonVisibility() {
    const isReview = currentStep() === "review";

    designerActionArea.hidden = !isReview;
    submit.hidden =
      !isReview || openingNotification ||
      Boolean(approvedCartReview);
    refresh.hidden = !isReview;
    refresh.disabled = !isReview || reviewBusy || cartAdding;

    submit.disabled =
      !isReview || reviewBusy || cartAdding;

    checkout.disabled =
      !isReview ||
      reviewBusy ||
      cartAdding ||
      !approvedCartReview?.canDirectCheckout;
  }

  const stepObserver = new MutationObserver(() => {
    syncDesignerButtonVisibility();
    scheduleReviewRefresh();
  });

  stepObserver.observe(document.body, {
    attributes: true,
    attributeFilter: ["data-jcn-focus-step"]
  });

  /* =======================================================
     05. APPROVAL STATE HELPERS
  ======================================================= */

  function resetApprovedCart() {
    approvedCartReview = null;

    addToCart.disabled = true;
    checkout.disabled = true;
    addToCart.textContent = "Add to Cart";

    section.dataset.reviewState = "draft";
  }

  function invalidateReview(message) {
    draftGeneration++;

    resetApprovedCart();

    status.textContent = message;
    section.dataset.reviewState = "draft";
  }

  for (const event of [
    "jcn:studio-draft-change",
    "jcn:studio-draft-restored"
  ]) {
    window.addEventListener(event, () => {
      invalidateReview(
        "Draft — save your changes before sending " +
        "or checking this design. A changed version " +
        "requires a new review."
      );
    });
  }

  /* =======================================================
     06. AUTHENTICATED REVIEW API
  ======================================================= */

  async function request(path, body) {
    const token = localStorage.getItem("customerToken");

    if (!token) {
      throw new Error(
        "Sign in to submit or check a design review."
      );
    }

    const hasBody = body !== undefined;

    const response = await fetch(base + path, {
      method: hasBody ? "POST" : "GET",
      cache: "no-store",

      headers: {
        Authorization: `Bearer ${token}`,

        ...(hasBody
          ? { "Content-Type": "application/json" }
          : {})
      },

      ...(hasBody
        ? { body: JSON.stringify(body) }
        : {})
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok || !data.success) {
      throw new Error(
        data.message ||
        (response.status === 413
          ? "Review upload is too large. Use smaller original artwork and save a new revision."
          : "Review request could not be confirmed.")
      );
    }

    return data;
  }

  /* =======================================================
     07. VALIDATE SAVED DESIGN
  ======================================================= */

  async function savedDesign() {
    const bridge = window.JCNStudioDraftBridge;
    const drafts = window.JCNStudioDrafts;

    if (!bridge || !drafts) {
      throw new Error(
        "Studio draft service is unavailable."
      );
    }

    const saved = await bridge.readForReview();

    const current = drafts.designSnapshot(
      bridge.capture().design
    );

    if (
      JSON.stringify(current) !==
      JSON.stringify(saved.design)
    ) {
      throw new Error(
        "The design has unsaved changes. " +
        "Save Draft before submitting."
      );
    }

    return saved;
  }

  /* =======================================================
     08. DISPLAY REVIEW STATUS
  ======================================================= */

  function show(review, revision) {
    resetApprovedCart();

    if (!review) {
      status.textContent =
        "Draft — this saved design has not been submitted.";

      return;
    }

    if (
      !review.draft ||
      review.draft.revision !== revision
    ) {
      status.textContent =
        "Draft — the saved design has changed. " +
        "Submit this version for a new review.";

      return;
    }

    const isApproved =
      review.approved === true &&
      review.status === "Approved" &&
      typeof review.id === "string" &&
      Number.isSafeInteger(Number(review.revision)) &&
      Number(review.revision) > 0;

    const parts = [
      review.status,
      `Review ${review.id}`
    ];

    if (review.designer_notes) {
      parts.push(review.designer_notes);
    }

    if (
      isApproved &&
      Number.isFinite(Number(review.approval?.subtotal))
    ) {
      parts.push(
        "Approved total before shipping: ₱" +
        Number(review.approval.subtotal).toFixed(2)
      );
    }

    if (!isApproved && review.checkout_message) {
      parts.push(review.checkout_message);
    }

    // Never interpret server-provided notes as HTML.
    status.textContent = parts.join(" · ");

    if (!isApproved) {
      section.dataset.reviewState =
        review.status === "Revision Requested"
          ? "revision"
          : "pending";

      return;
    }

    section.dataset.reviewState = "approved";

    // This reference is not itself a payment authorization.
    // The Cart adapter must reverify it with the backend.
    approvedCartReview = {
      reviewId: review.id,
      version: Number(review.revision),
      draftId: String(review.draft.id || ""),
      draftRevision: revision,
      canDirectCheckout:
        Number.isSafeInteger(
          Number(review.approval?.total_quantity)
        ) &&
        Number(review.approval.total_quantity) > 0 &&
        Number(review.approval.total_quantity) < 10
    };

    addToCart.disabled = false;
    addToCart.textContent = "Add to Cart";

    checkout.disabled =
      !approvedCartReview.canDirectCheckout;

    checkout.title =
      approvedCartReview.canDirectCheckout
        ? "Continue to verified COD checkout"
        : "Bulk orders require online downpayment";

    checkoutNotice.textContent =
      approvedCartReview.canDirectCheckout
        ? "Your design is approved. Add it to your cart or continue to checkout."
        : "Bulk customized orders require online downpayment.";

    syncDesignerButtonVisibility();
  }

  /* =======================================================
     09. PNG / FILE HELPERS
  ======================================================= */

  const png = canvas => new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) {
        resolve(blob);
      } else {
        reject(
          new Error("Unable to render PNG proof.")
        );
      }
    }, "image/png");
  });

  const dataURL = blob => new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = () => resolve(reader.result);

    reader.onerror = () => reject(
      new Error("Artwork could not be read.")
    );

    reader.readAsDataURL(blob);
  });

  /* =======================================================
     10. BUILD FRONT / BACK PROOFS
  ======================================================= */

  async function submission(saved) {
    const snapshot =
      window.JCNStudioV2DesignSnapshot
        .createSnapshot(saved);

    const images = new Map();
    const files = [];

    try {
      if (snapshot.artwork.length > 6) {
        throw new Error(
          "A review supports six original images " +
          "plus front and back proofs."
        );
      }

      // Original artwork files
      for (const asset of snapshot.artwork) {
        const original = saved.assets.get(asset.assetId);

        if (!original) {
          throw new Error(
            "An artwork file is missing. " +
            "Restore the saved artwork."
          );
        }

        const image = await createImageBitmap(original);

        images.set(asset.assetId, image);

        let blob = original;

        // Normalize non-PNG artwork into PNG.
        if (original.type !== "image/png") {
          const canvas = document.createElement("canvas");

          canvas.width = image.width;
          canvas.height = image.height;

          canvas
            .getContext("2d")
            .drawImage(image, 0, 0);

          blob = await png(canvas);
        }

        asset.mimeType = "image/png";
        asset.byteLength = blob.size;

        files.push({
          id: asset.assetId,
          data: await dataURL(blob)
        });
      }

      // Render front and back artwork proofs.
      await document.fonts.ready;

      for (const side of ["front", "back"]) {
        const canvas = document.createElement("canvas");

        canvas.width = window.JCNStudioArtwork.resolution;
        canvas.height = window.JCNStudioArtwork.resolution;

        const context = canvas.getContext("2d");

        for (const layer of snapshot.design.layers[side]) {
          if (!layer.hidden) {
            window.JCNStudioArtwork.paint(
              context,
              layer,
              images.get(layer.assetId)
            );
          }
        }

        files.push({
          id: `proof-${side}`,
          data: await dataURL(await png(canvas))
        });
      }

      // Review payload uses the existing DTF configuration.
      const review =
        window.JCNStudioV2ReviewPayload
          .createReviewPayload(snapshot, {
            dtf: window.JCNStudioDTF
          });

      // Normalize frontend DTF aliases.
      for (const print of review.prints) {
        snapshot.design.printing[print.zone] =
          print.format;
      }

      const body = {
        review,
        snapshot,
        assets: files
      };

      const payloadBytes = new Blob([
        JSON.stringify(body)
      ]).size;

      // Match the hosted API limit; preserve the local development limit.
      const localReview = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
      const reviewLimitMB = localReview ? 7 : 4;
      if (payloadBytes > reviewLimitMB * 1024 * 1024) {
        throw new Error(
          `Review upload exceeds ${reviewLimitMB} MB. ` +
          "Use smaller original artwork and " +
          "save a new revision."
        );
      }

      return body;

    } finally {
      for (const image of images.values()) {
        image.close();
      }
    }
  }

  /* =======================================================
     11. RUN REVIEW ACTION SAFELY
  ======================================================= */

  async function run(action) {
    if (reviewBusy || cartAdding) return;

    reviewBusy = true;

    submit.disabled = true;
    refresh.disabled = true;
    addToCart.disabled = true;

    const generationAtStart = draftGeneration;

    try {
      await action(generationAtStart);

    } catch (error) {
      if (generationAtStart === draftGeneration) {
        resetApprovedCart();

        status.textContent =
          error.message || "Review request failed.";
      }

    } finally {
      reviewBusy = false;

      submit.textContent = "Send to Graphic Designer";
      refresh.disabled = false;
      addToCart.disabled = !approvedCartReview;

      syncDesignerButtonVisibility();
    }
  }

  /* =======================================================
     12. REFRESH REVIEW STATUS
  ======================================================= */

  async function refreshReview() {
    await run(async generation => {
      resetApprovedCart();

      const saved = await savedDesign();

      const data = await request(
        "/api/customer/studio-v2/reviews" +
        "?draft_id=" +
        encodeURIComponent(saved.record.id)
      );

      if (generation !== draftGeneration) return;

      const matchingReview =
        (Array.isArray(data.reviews) ? data.reviews : [])
          .find(row =>
            row.draft?.id === saved.record.id &&
            row.draft?.revision === saved.record.revision
          );

      show(
        matchingReview,
        saved.record.revision
      );
    });
  }

  // Retain the hidden Refresh control for compatibility.
  refresh.addEventListener("click", refreshReview);

  /* =======================================================
     13. SUBMIT DESIGN TO GRAPHIC DESIGNER
  ======================================================= */

  submit.addEventListener("click", () => run(
    async generation => {
      submit.textContent = "Submitting...";
      resetApprovedCart();

      status.textContent =
        "Preparing the saved version and production proofs…";

      const saved = await savedDesign();

      const body = await submission(saved);

      // Revalidate immediately before submitting.
      const latest = await savedDesign();

      if (
        latest.record.id !== saved.record.id ||
        latest.record.revision !== saved.record.revision ||
        generation !== draftGeneration
      ) {
        throw new Error(
          "Draft changed while preparing proofs. " +
          "Submit the new saved version."
        );
      }

      const data = await request(
        "/api/customer/studio-v2/reviews",
        body
      );

      if (generation !== draftGeneration) return;

      show(
        data.review,
        saved.record.revision
      );

      // Show a submitted confirmation only for pending requests.
      // Do not mask a Revision Requested or Approved response.
      if (
        data.review &&
        !data.review.approved &&
        data.review.status === "Pending Review" &&
        data.review.draft?.id === saved.record.id &&
        section.dataset.reviewState === "pending"
      ) {
        status.textContent =
          "Your design has been submitted to the Graphic Designer. " +
          "Please wait for review or revision instructions.";

        const dialog = document.createElement("dialog");

        if (typeof dialog.showModal === "function") {
          dialog.style.cssText =
            "background:#161616;color:#fff;" +
            "border:1px solid #d4ad48;border-radius:16px;" +
            "padding:30px;width:min(420px,85vw);" +
            "text-align:center;";

          dialog.setAttribute("aria-label", "Design submitted successfully");

          const icon = document.createElement("div");
          icon.textContent = "\u2713";
          icon.style.cssText =
            "font-size:48px;color:#86c98b;margin-bottom:12px;";

          const heading = document.createElement("h2");
          heading.textContent = "Design Submitted Successfully!";
          heading.style.color = "#efc65b";

          const message = document.createElement("p");
          message.textContent =
            "Your customized design has been sent to our Graphic Designer for review.";

          const state = document.createElement("p");
          state.textContent = "Status: Pending Review";
          state.style.color = "#efc65b";

          const close = document.createElement("button");
          close.type = "button";
          close.textContent = "OK, Got it!";
          close.style.cssText =
            "background:#efc65b;color:#111;border:0;" +
            "border-radius:8px;padding:12px 30px;" +
            "font-weight:bold;cursor:pointer;";

          close.addEventListener("click", () => dialog.close());
          dialog.addEventListener("close", () => dialog.remove());

          dialog.append(icon, heading, message, state, close);
          document.body.append(dialog);
          dialog.showModal();

        } else if (typeof window.alert === "function") {
          window.alert(
            "Design Submitted Successfully! Your design is pending review."
          );
        }
      }
    }
  ));

  /* =======================================================
     14. AUTOMATIC REVIEW STATUS CHECK

     - On entering Review
     - On returning to browser tab
     - No polling loop
     - No duplicate concurrent requests
  ======================================================= */

  let autoRefreshScheduled = false;

  function scheduleReviewRefresh() {
    if (
      openingNotification ||
      autoRefreshScheduled ||
      currentStep() !== "review" ||
      document.hidden ||
      reviewBusy ||
      cartAdding ||
      !localStorage.getItem("customerToken")
    ) {
      return;
    }

    autoRefreshScheduled = true;

    queueMicrotask(() => {
      autoRefreshScheduled = false;

      if (
        currentStep() !== "review" ||
        document.hidden ||
        reviewBusy ||
        cartAdding
      ) {
        return;
      }

      refreshReview();
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      scheduleReviewRefresh();
    }
  });

  // Restore server approval after returning to Review.
  window.addEventListener(
    "focus",
    scheduleReviewRefresh
  );

  window.addEventListener(
    "jcn:studio-draft-restored",
    scheduleReviewRefresh
  );

  async function openNotificationReview() {

    if (!notificationReviewId) return;

    const token = localStorage.getItem("customerToken");

    try {

      if (!/^[0-9a-f-]{36}$/i.test(notificationReviewId)) {
        throw new Error("Invalid design reference.");
      }

      const endpoint =
        "/api/customer/studio-v2/reviews?review_id=" +
        encodeURIComponent(notificationReviewId);

      const data = await request(endpoint);
      const review = data.review;

      if (
        !review ||
        review.id !== notificationReviewId ||
        review.approved !== true ||
        review.status !== "Approved" ||
        !review.draft?.id ||
        !Number.isSafeInteger(review.draft.revision)
      ) {
        throw new Error("The approved design is unavailable.");
      }

      await window.JCNStudioDraftBridge.openApprovedDraft(
        review.draft.id,
        review.draft.revision
      );

      const saved = await savedDesign();

      if (
        saved.record.id !== review.draft.id ||
        saved.record.revision !== review.draft.revision ||
        currentStep() !== "review"
      ) {
        throw new Error(
          "Open the matching approved version from My Designs."
        );
      }

      const generation = draftGeneration;

      const latest = await request(endpoint);

      if (
        generation !== draftGeneration ||
        token !== localStorage.getItem("customerToken") ||
        latest.review?.id !== review.id ||
        latest.review?.revision !== review.revision ||
        latest.review?.approved !== true ||
        latest.review?.status !== "Approved"
      ) {
        throw new Error("The design approval has changed.");
      }

      show(latest.review, saved.record.revision);

      section.scrollIntoView({
        behavior: "smooth",
        block: "center"
      });

    } catch (error) {

      resetApprovedCart();

      status.textContent =
        error.message || "Unable to recover the approved design.";

      window.alert(
        status.textContent +
        " No new design request was submitted."
      );

    } finally {

      openingNotification = false;

      syncDesignerButtonVisibility();
    }
  }

  if (notificationReviewId) {
    void openNotificationReview();
  }

  // Handles the case when the page begins on Review.
  syncDesignerButtonVisibility();
  scheduleReviewRefresh();

  /* =======================================================
     15. ADD APPROVED DESIGN TO SHARED CART
  ======================================================= */

  async function continueApprovedDesign(
    directCheckout = false
  ) {
    if (
      cartAdding ||
      reviewBusy ||
      !approvedCartReview
    ) {
      return;
    }

    const adapter = window.JCNStudioV2Cart;

    if (
      typeof adapter?.addApprovedReview !== "function"
    ) {
      status.textContent =
        "Studio V2 Cart Adapter is unavailable. " +
        "Refresh the page.";

      return;
    }

    if (
      directCheckout &&
      !approvedCartReview.canDirectCheckout
    ) {
      return;
    }

    const selectedReview = {
      ...approvedCartReview
    };

    const token =
      localStorage.getItem("customerToken");

    const generationAtStart = draftGeneration;

    cartAdding = true;

    checkout.disabled = true;
    addToCart.disabled = true;
    submit.disabled = true;
    refresh.disabled = true;

    addToCart.textContent = "Verifying Approved Design…";

    try {
      const saved = await savedDesign();

      if (
        generationAtStart !== draftGeneration ||
        !approvedCartReview ||
        approvedCartReview.reviewId !==
          selectedReview.reviewId ||
        saved.record.id !== selectedReview.draftId ||
        saved.record.revision !==
          selectedReview.draftRevision
      ) {
        throw new Error(
          "The saved design has changed. " +
          "Refresh the designer review status."
        );
      }

      // Backend verifies the exact approved reference.
      const result = await adapter.addApprovedReview({
        reviewId: selectedReview.reviewId,
        version: selectedReview.version,
        directCheckout,
        canProceed: () =>
          generationAtStart === draftGeneration &&
          localStorage.getItem("customerToken") === token &&
          approvedCartReview?.reviewId ===
            selectedReview.reviewId &&
          approvedCartReview?.version ===
            selectedReview.version
      });

      if (generationAtStart !== draftGeneration) {
        status.textContent =
          "The design changed while adding to cart.";
        return;
      }

      if (directCheckout) {
        if (result.checkoutPrepared !== true) {
          throw new Error(
            "Checkout session could not be prepared."
          );
        }

        window.location.href =
          "customer-checkout.html";

        return;
      }

      status.textContent =
        result.message ||
        "Approved design added to cart preview.";

      addToCart.textContent = "Added to Cart Preview";

    } catch (error) {
      if (generationAtStart === draftGeneration) {
        status.textContent =
          error.message || "Could not add approved design.";

        addToCart.textContent = "Add to Cart";
      }

    } finally {
      cartAdding = false;

      refresh.disabled = false;
      addToCart.disabled = !approvedCartReview;

      syncDesignerButtonVisibility();
    }
  }

  addToCart.addEventListener("click", () =>
    continueApprovedDesign(false)
  );

  checkout.addEventListener("click", () =>
    continueApprovedDesign(true)
  );

})();
