
/* ==================================================
   JCN APPAREL PRINTING SERVICES
   LANDING PAGE FUNCTIONALITY
================================================== */

(() => {

  /* ==================================================
     API CONFIGURATION
  ================================================== */

  /* ==========================================================
   API CONFIGURATION - LOCAL TESTING AND LIVE DOMAIN
========================================================== */

const isLocalServer =
  ["localhost", "127.0.0.1"].includes(window.location.hostname) &&
  window.location.port === "5500";

const API_BASE = isLocalServer
  ? "http://localhost:5000"
  : window.location.origin;

const API_URL = `${API_BASE}/api/public/shop-info`;

  const DEFAULT_SHOP_INFO = {
    shop_name: "JCN Apparel Printing Services",
    shop_address: "",
    shop_phone: "",
    shop_email: "",
    business_hours: "",
    facebook_url: "",
    terms_conditions: "",
    privacy_policy: ""
  };

  /* ==================================================
     ELEMENT HELPER
  ================================================== */

  const $ = (id) => document.getElementById(id);

  /* ==================================================
     INITIALIZE LANDING PAGE
  ================================================== */

  function initializeLandingPage() {

    updateCopyrightYear();

    initializeModals();

    renderShopInformation(DEFAULT_SHOP_INFO);

    loadShopInformation();

  }

  /* ==================================================
     AUTOMATIC COPYRIGHT YEAR
  ================================================== */

  function updateCopyrightYear() {

    const yearElement = $("currentYear");

    if (yearElement) {
      yearElement.textContent = new Date().getFullYear();
    }

  }

  /* ==================================================
     TEXT VALIDATION
  ================================================== */

  function normalizeText(value, fallback = "") {

    if (typeof value !== "string") {
      return fallback;
    }

    const text = value.trim();

    return text || fallback;

  }

  /* ==================================================
     SAFE TEXT DISPLAY
  ================================================== */

  function setText(id, value, fallback = "Not yet provided") {

    const element = $(id);

    if (!element) return;

    element.textContent = normalizeText(value, fallback);

  }

  /* ==================================================
     LOAD SHOP INFORMATION FROM SERVER
  ================================================== */

  async function loadShopInformation() {

    try {

      const response = await fetch(API_URL, {
        method: "GET",
        headers: {
          "Accept": "application/json"
        },
        cache: "no-store"
      });

      if (!response.ok) {

        throw new Error(
          `Unable to load shop information. HTTP ${response.status}`
        );

      }

      const result = await response.json();

      const shopInfo = result.data || result.shop || result;

      if (
        !shopInfo ||
        typeof shopInfo !== "object" ||
        Array.isArray(shopInfo)
      ) {

        throw new Error("Invalid shop information response.");

      }

      renderShopInformation({
        ...DEFAULT_SHOP_INFO,
        ...shopInfo
      });

      console.log("JCN shop information loaded successfully.");

    } catch (error) {

      console.warn(
        "JCN Landing Page:",
        error.message
      );

      renderShopInformation(DEFAULT_SHOP_INFO);

    }

  }

  /* ==================================================
     RENDER SHOP INFORMATION
  ================================================== */

  function renderShopInformation(shopInfo) {

    const shopName = normalizeText(
      shopInfo.shop_name,
      DEFAULT_SHOP_INFO.shop_name
    );

    /* UPDATE SHOP NAME */

    document.querySelectorAll("[data-shop-name]")
      .forEach((element) => {

        element.textContent = shopName;

      });

    document.title = shopName;

    /* SHOP ADDRESS */

    setText(
      "shopAddress",
      shopInfo.shop_address,
      "Address not yet provided"
    );

    /* CONTACT NUMBER */

    setText(
      "shopPhone",
      shopInfo.shop_phone,
      "Contact number not yet provided"
    );

    /* EMAIL ADDRESS */

    setText(
      "shopEmail",
      shopInfo.shop_email,
      "Email not yet provided"
    );

    /* BUSINESS HOURS */

    setText(
      "shopHours",
      shopInfo.business_hours,
      "Business hours not yet provided"
    );

    /* FACEBOOK PAGE */

    updateFacebookLink(
      shopInfo.facebook_url
    );

    /* TERMS AND CONDITIONS */

    setText(
      "termsContent",
      shopInfo.terms_conditions,
      "Terms and conditions have not yet been published."
    );

    /* PRIVACY POLICY */

    setText(
      "privacyContent",
      shopInfo.privacy_policy,
      "Privacy policy has not yet been published."
    );

  }

  /* ==================================================
     FACEBOOK URL VALIDATION
  ================================================== */

  function validateFacebookURL(value) {

    const text = normalizeText(value);

    if (!text) return null;

    try {

      const url = new URL(text);

      const hostname = url.hostname.toLowerCase();

      const allowedHosts = [
        "facebook.com",
        "www.facebook.com",
        "m.facebook.com",
        "web.facebook.com",
        "fb.com",
        "www.fb.com",
        "fb.me"
      ];

      const validProtocol =
        url.protocol === "https:";

      const validHostname =
        allowedHosts.includes(hostname);

      const validCredentials =
        !url.username && !url.password;

      const validPort =
        !url.port;

      if (
        !validProtocol ||
        !validHostname ||
        !validCredentials ||
        !validPort
      ) {
        return null;
      }

      return url.href;

    } catch {

      return null;

    }

  }

  /* ==================================================
     UPDATE FACEBOOK BUTTON
  ================================================== */

  function updateFacebookLink(value) {

    const facebookLink = $("facebookLink");

    const facebookPlaceholder = $("facebookPlaceholder");

    if (!facebookLink) return;

    const validURL = validateFacebookURL(value);

    if (validURL) {

      facebookLink.href = validURL;

      facebookLink.target = "_blank";

      facebookLink.rel = "noopener noreferrer";

      facebookLink.hidden = false;

      if (facebookPlaceholder) {

        facebookPlaceholder.hidden = true;

      }

    } else {

      facebookLink.removeAttribute("href");

      facebookLink.hidden = true;

      if (facebookPlaceholder) {

        facebookPlaceholder.hidden = false;

        facebookPlaceholder.textContent =
          "Facebook page not yet provided.";

      }

    }

  }

  /* ==================================================
     MODAL CONFIGURATION
  ================================================== */

  function initializeModals() {

    const openTerms = $("openTerms");

    const openPrivacy = $("openPrivacy");

    /* OPEN TERMS AND CONDITIONS */

    if (openTerms) {

      openTerms.addEventListener("click", () => {

        openModal("termsModal");

      });

    }

    /* OPEN PRIVACY POLICY */

    if (openPrivacy) {

      openPrivacy.addEventListener("click", () => {

        openModal("privacyModal");

      });

    }

    /* CLOSE BUTTONS */

    document
      .querySelectorAll("[data-close-modal]")
      .forEach((button) => {

        button.addEventListener("click", () => {

          closeModal(
            button.dataset.closeModal
          );

        });

      });

    /* CLICK OUTSIDE MODAL */

    document
      .querySelectorAll(".legal-modal")
      .forEach((modal) => {

        modal.addEventListener("click", (event) => {

          if (event.target !== modal) return;

          const rect = modal.getBoundingClientRect();

          const clickedOutside =
            event.clientX < rect.left ||
            event.clientX > rect.right ||
            event.clientY < rect.top ||
            event.clientY > rect.bottom;

          if (clickedOutside) {

            modal.close();

          }

        });

      });

  }

  /* ==================================================
     OPEN MODAL
  ================================================== */

  function openModal(modalId) {

    const modal = $(modalId);

    if (!modal) return;

    if (typeof modal.showModal !== "function") {

      console.warn("Dialog is not supported by this browser.");

      return;

    }

    if (!modal.open) {

      modal.showModal();

    }

    /* RESET MODAL SCROLL */

    const modalBody = modal.querySelector(".modal-body");

    if (modalBody) {

      modalBody.scrollTop = 0;

    }

  }

  /* ==================================================
     CLOSE MODAL
  ================================================== */

  function closeModal(modalId) {

    const modal = $(modalId);

    if (modal && modal.open) {

      modal.close();

    }

  }

  /* ==================================================
     START APPLICATION
  ================================================== */

  if (document.readyState === "loading") {

    document.addEventListener(
      "DOMContentLoaded",
      initializeLandingPage
    );

  } else {

    initializeLandingPage();

  }

})();
