
/* =========================================================
   JCN STUDIO V2 — SHARED CUSTOMER CART ADAPTER

   Approved design preview -> Customer Cart

   SAFETY:
   - No checkout activation
   - No payment requests
   - No stock deduction
   - No private artwork or approval signatures
   - Prices are display-only
========================================================= */

(() => {
  "use strict";

  const API_BASE =
    ["localhost", "127.0.0.1"].includes(
      location.hostname
    ) && location.port === "5500"
      ? (window.location.origin + "")
      : "";

  const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  let adding = false;

  function readCustomer() {
    try {
      return JSON.parse(
        localStorage.getItem("customerUser") || "{}"
      );
    } catch {
      return {};
    }
  }

  function getCartKey() {
    const customer = readCustomer();

    return customer?.id
      ? `customerCart_${customer.id}`
      : null;
  }

  function getCart() {
    const key = getCartKey();

    if (!key) {
      throw new Error("Please log in first.");
    }

    try {
      const parsed = JSON.parse(
        localStorage.getItem(key) || "[]"
      );

      if (!Array.isArray(parsed)) {
        throw new Error("Invalid cart data.");
      }

      return parsed;
    } catch {
      throw new Error(
        "Your saved cart could not be read. " +
        "No changes have been made."
      );
    }
  }

  function normalizeApprovedItem(item, reviewId, version) {
    if (
      !item ||
      item.source !== "studio-v2" ||
      item.is_customized !== true ||
      item.approved_design_id !== reviewId ||
      item.custom_design_request_id !== reviewId ||
      Number(item.approved_design_version) !== version ||
      !UUID.test(String(item.product_id || "")) ||
      !Number.isSafeInteger(Number(item.quantity)) ||
      Number(item.quantity) < 1 ||
      !Number.isFinite(Number(item.price)) ||
      Number(item.price) < 0 ||
      !String(item.cartKey || "").startsWith(
        `studio-v2-${reviewId}-${version}-`
      )
    ) {
      throw new Error(
        "The approved design preview is invalid."
      );
    }

    return {
      cartKey: String(item.cartKey),
      source: "studio-v2",
      is_customized: true,

      custom_design_request_id: reviewId,
      approved_design_id: reviewId,
      approved_design_version: version,

      product_id: item.product_id,
      model_id: String(item.model_id || ""),

      title: String(item.title || "Customized Garment"),
      size: String(item.size || ""),
      color: String(item.color || ""),

      quantity: Number(item.quantity),

      // Display only. Never use as the checkout authority.
      price: Number(item.price),

      studio_checkout_ready: false
    };
  }

  async function addApprovedReview({ reviewId, version }) {
    if (adding) {
      throw new Error(
        "A design is already being added."
      );
    }

    if (
      !UUID.test(String(reviewId || "")) ||
      !Number.isSafeInteger(Number(version)) ||
      Number(version) < 1
    ) {
      throw new Error(
        "A valid approved design and revision are required."
      );
    }

    const customer = readCustomer();
    const token = localStorage.getItem("customerToken");
    const cartKey = getCartKey();

    if (!customer?.id || !token || !cartKey) {
      throw new Error(
        "Please sign in to add an approved design."
      );
    }

    adding = true;

    try {
      const response = await fetch(
        `${API_BASE}/api/customer/studio-v2/reviews/` +
          `${encodeURIComponent(reviewId)}/cart-preview` +
          `?version=${encodeURIComponent(version)}`,
        {
          method: "GET",
          cache: "no-store",
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json"
          }
        }
      );

      const result = await response.json();

      if (!response.ok || result.success !== true) {
        throw new Error(
          result.message ||
          "Approved design could not be verified."
        );
      }

      if (
        result.review_id !== reviewId ||
        Number(result.version) !== Number(version) ||
        result.status !== "Approved" ||
        result.checkout_ready !== false ||
        !Array.isArray(result.items) ||
        result.items.length === 0
      ) {
        throw new Error(
          "The server returned an unexpected design preview."
        );
      }

      const incoming = result.items.map(item =>
        normalizeApprovedItem(
          item,
          reviewId,
          Number(version)
        )
      );

      const uniqueKeys = new Set(
        incoming.map(item => item.cartKey)
      );

      if (uniqueKeys.size !== incoming.length) {
        throw new Error(
          "The approved design contains duplicate variants."
        );
      }

      // Re-read immediately before saving to reduce
      // the chance of overwriting another cart update.
      if (
        readCustomer()?.id !== customer.id ||
        localStorage.getItem("customerToken") !== token
      ) {
        throw new Error(
          "The customer session changed. Please sign in again."
        );
      }

      const existing = getCart();

      // Replace only the previous preview for this review.
      // Preserve regular products and other designs.
      const retained = existing.filter(item =>
        !(
          item?.source === "studio-v2" &&
          item?.approved_design_id === reviewId
        )
      );

      const updatedCart = [
        ...incoming,
        ...retained
      ];

      localStorage.setItem(
        cartKey,
        JSON.stringify(updatedCart)
      );

      return {
        success: true,
        count: incoming.length,
        checkout_ready: false,
        message:
          "Approved design added to your cart preview. " +
          "Customized checkout is not yet available."
      };

    } finally {
      adding = false;
    }
  }

  window.JCNStudioV2Cart = Object.freeze({
    addApprovedReview
  });
})();
