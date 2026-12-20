
/* ==========================================================
   JCN APPAREL PRINTING SERVICES
   ADMIN SETTINGS

   01. API Configuration
   02. Settings Fields
   03. Application State
   04. Utility Functions
   05. API Requests
   06. Form Management
   07. Account Navigation
   08. Load Settings
   09. Form Validation
   10. Save Settings
   11. Staff Login Activity
   12. Activity Search and Filters
   13. Global Admin Theme
   14. Logout Modal
   15. Event Listeners
   16. Initialization
========================================================== */

(() => {

  /* ==========================================================
     01. API CONFIGURATION
  ========================================================== */

  const isLocalServer =
    ["localhost", "127.0.0.1"].includes(location.hostname) &&
    location.port === "5500";

  const API_BASE = isLocalServer
    ? (window.location.origin + "")
    : "";

  const SETTINGS_API =
    window.JCN_SETTINGS_API ||
    `${API_BASE}/api/admin/settings`;

  const ACTIVITY_API =
    window.JCN_ACTIVITY_API ||
    SETTINGS_API.replace(
      /\/settings\/?$/,
      "/login-activity"
    );

  const PUBLIC_SHOP_API =
    window.JCN_PUBLIC_SHOP_API ||
    SETTINGS_API.replace(
      /\/admin\/settings\/?$/,
      "/public/shop-info"
    );

  const LOGIN_URL = "admin-login.html";

  const THEME_KEY = "jcnAdminAccountTheme";
  const DEFAULT_THEME = "dark";

  const TIME_ZONE = "Asia/Manila";

  const $ = id => document.getElementById(id);


  /* ==========================================================
     02. SETTINGS FIELDS
  ========================================================== */

  const PROFILE_KEYS = [
    "admin_name",
    "admin_username",
    "admin_email"
  ];

  const SHOP_KEYS = [
    "shop_name",
    "shop_address",
    "shop_phone",
    "shop_email",
    "business_hours",
    "facebook_url",
    "terms_conditions",
    "privacy_policy"
  ];

  const ACCOUNT_KEYS = [
    ...PROFILE_KEYS,
    ...SHOP_KEYS
  ];


  /* PRESERVE EXISTING BACKEND SETTINGS */

  const ALLOWED_FIELDS = [

    ...ACCOUNT_KEYS,

    // Delivery
    "delivery_fee",
    "free_shipping_min",
    "delivery_days",

    // Payment
    "paypal_client_id",
    "paypal_mode",

    // Email
    "email_order_confirmation",
    "email_tracking_updates",
    "email_delivery_updates",

    // AI
    "ai_enabled",
    "ai_style",
    "ai_design_suggestions",

    // Announcements
    "announcement_title",
    "announcement_message",
    "announcement_enabled",

    // Existing security configurations.
    // No longer displayed in the Settings UI.
    "session_timeout",
    "strong_password_required"

  ];


  /* FIELD LENGTH LIMITS */

  const FIELD_LIMITS = {
    admin_name: 120,
    admin_email: 254,

    shop_name: 150,
    shop_address: 500,
    shop_phone: 30,
    shop_email: 254,
    business_hours: 500,
    facebook_url: 2048,
    terms_conditions: 30000,
    privacy_policy: 30000
  };


  /* STAFF ROLE LABELS */

  const ROLE_LABELS = {
    admin: "Administrator",
    inventory_staff: "Inventory Staff",
    cashier: "Cashier",
    graphic_designer: "Graphic Designer"
  };


  /* ==========================================================
     03. APPLICATION STATE
  ========================================================== */

  let savedSettings = null;

  let isBusy = false;

  let accessBlocked = false;

  let hasUnsavedChanges = false;

  let saveUnconfirmed = false;

  let themeInitialized = false;

  let currentPanel = null;


  /* LOGIN ACTIVITY STATE */

  let activityRecords = [];

  let activityLoading = false;

  let activityLoaded = false;

  let activityError = "";

  let activityRequestId = 0;


  /* ==========================================================
     04. UTILITY FUNCTIONS
  ========================================================== */

  function isValidObject(value) {

    return (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value)
    );

  }


  function normalizeText(value) {

    return String(value ?? "").trim();

  }


  function hasOwn(object, key) {

    return Object.prototype.hasOwnProperty.call(
      object,
      key
    );

  }


  function showMessage(
    message,
    type = "info",
    elementId = "settingsMessage"
  ) {

    const messageBox = $(elementId);

    if (!messageBox) return;

    messageBox.textContent = message;

    messageBox.className =
      `settings-message ${type}`;

  }


  function hideMessage(
    elementId = "settingsMessage"
  ) {

    const messageBox = $(elementId);

    if (!messageBox) return;

    messageBox.textContent = "";

    messageBox.className =
      "settings-message d-none";

  }


  function showCurrentMessage(
    message,
    type = "info"
  ) {

    const elementId =
      currentPanel === "shop" &&
      $("shopInfoMessage")

        ? "shopInfoMessage"
        : "settingsMessage";

    showMessage(
      message,
      type,
      elementId
    );

  }


  function hideAllMessages() {

    hideMessage("settingsMessage");

    hideMessage("shopInfoMessage");

    hideMessage("activityMessage");

  }


  function setStatus(message, type = "") {

    const status = $("settingsStatus");

    if (!status) return;

    status.textContent = message;

    status.className =
      `settings-status ${type}`.trim();

  }


  function showSuccessAlert(title, message) {

    if (!window.Swal) return;

    Swal.fire({

      icon: "success",

      title,

      text: message,

      confirmButtonText: "Okay",

      confirmButtonColor: "#f4c542",

      background: "var(--panel-bg)",

      color: "var(--text)",

      customClass: {
        popup: "jcn-popup",
        title: "jcn-title",
        confirmButton: "jcn-confirm-btn"
      }

    });

  }


  /* ==========================================================
     05. API REQUESTS
  ========================================================== */

  async function requestAPI(
    url,
    method = "GET",
    payload,
    authenticated = true
  ) {

    const controller = new AbortController();

    const timeout = setTimeout(() => {

      controller.abort();

    }, 15000);


    try {

      const headers = {
        Accept: "application/json"
      };


      /* ADMIN AUTHENTICATION */

      if (authenticated) {

        const token =
          localStorage.getItem("adminToken");

        if (!token) {

          blockAccess();

          throw new Error(
            "Admin login is required. Please log in again."
          );

        }

        headers.Authorization =
          `Bearer ${token}`;

      }


      /* JSON REQUEST BODY */

      if (payload !== undefined) {

        headers["Content-Type"] =
          "application/json";

      }


      /* SEND REQUEST */

      const response = await fetch(url, {

        method,

        headers,

        signal: controller.signal,

        cache: "no-store",

        ...(payload !== undefined
          ? {
              body: JSON.stringify(payload)
            }
          : {})

      });


      /* SESSION EXPIRED */

      if (
        authenticated &&
        response.status === 401
      ) {

        blockAccess();

        throw new Error(
          "Your admin session has expired. Please log in again."
        );

      }


      /* ACCESS DENIED */

      if (
        authenticated &&
        response.status === 403
      ) {

        blockAccess();

        throw new Error(
          "You do not have permission to access this feature."
        );

      }


      /* API NOT FOUND */

      if (response.status === 404) {

        throw new Error(
          "API endpoint not found. Check your backend routes."
        );

      }


      /* PARSE JSON RESPONSE */

      let data;

      try {

        data = await response.json();

      } catch (error) {

        if (error.name === "AbortError") {

          throw error;

        }

        throw new Error(
          `Invalid server response (HTTP ${response.status}).`
        );

      }


      /* CHECK API RESULT */

      if (
        !response.ok ||
        !isValidObject(data) ||
        data.success === false ||
        (
          authenticated &&
          data.success !== true
        )
      ) {

        throw new Error(

          typeof data?.message === "string"

            ? data.message

            : `Request failed (HTTP ${response.status}).`

        );

      }

      return data;


    } catch (error) {

      if (error.name === "AbortError") {

        throw new Error(
          "Request timed out. Please try again."
        );

      }

      if (error instanceof TypeError) {

        throw new Error(
          "Cannot connect to the backend. Check your server connection."
        );

      }

      throw error;


    } finally {

      clearTimeout(timeout);

    }

  }


  function requestSettings(
    method = "GET",
    payload
  ) {

    return requestAPI(
      SETTINGS_API,
      method,
      payload
    );

  }


  function blockAccess() {

    accessBlocked = true;

    savedSettings = null;

    activityRecords = [];

    activityLoaded = false;

    activityError =
      "Account access is unavailable. Please log in again.";

    activityRequestId++;

    activityLoading = false;

    setStatus(
      "Access unavailable",
      "error"
    );

    updateFormState();

    setActivityLoading(false);

    renderActivity();

  }


  /* ==========================================================
     06. FORM MANAGEMENT
  ========================================================== */

  function canEdit() {

    return (
      !isBusy &&
      Boolean(savedSettings) &&
      !accessBlocked &&
      !saveUnconfirmed
    );

  }


  function updateFormState() {

    const disabled = !canEdit();

    const groups = [

      {
        form: "profileForm",
        fields: "profileFields",
        save: "profileSave"
      },

      {
        form: "shopInfoForm",
        fields: "shopInfoFields",
        save: "shopInfoSave"
      }

    ];


    groups.forEach(group => {

      const fields = $(group.fields);

      const saveButton = $(group.save);

      const form = $(group.form);


      if (fields) {

        fields.disabled = disabled;

      }


      if (saveButton) {

        saveButton.disabled = disabled;

      }


      if (form) {

        form.setAttribute(
          "aria-busy",
          String(isBusy)
        );

      }

    });


    if ($("reloadAccount")) {

      $("reloadAccount").disabled =
        isBusy;

    }

  }


  function setBusy(value) {

    isBusy = value;

    updateFormState();

  }


  /* FILL FORM WITH SAVED VALUES */

  function fillForm() {

    if (!savedSettings) return;


    for (const key of ACCOUNT_KEYS) {

      const field = $(key);

      if (!field) continue;

      field.value =
        savedSettings[key] ?? "";

    }

  }


  /* READ INPUT VALUES */

  function readForm(keys) {

    const values = {};


    for (const key of keys) {

      const field = $(key);

      if (!field) {

        throw new Error(
          `Required input is missing: ${key}`
        );

      }

      values[key] =
        normalizeText(field.value);

    }

    return values;

  }


  /* CHECK UNSAVED CHANGES */

  function updateDirtyState() {

    if (!savedSettings) return;

    hasUnsavedChanges =
      ACCOUNT_KEYS.some(key => {

        const field = $(key);

        if (!field) return false;

        return (

          normalizeText(field.value) !==

          normalizeText(savedSettings[key])

        );

      });


    if (saveUnconfirmed) {

      setStatus(
        "Save not confirmed",
        "error"
      );

    } else if (hasUnsavedChanges) {

      setStatus("Unsaved changes");

    } else {

      setStatus(
        "Settings loaded",
        "success"
      );

    }

  }


  /* DISCARD CHANGES CONFIRMATION */

  function confirmDiscard() {

    if (
      !hasUnsavedChanges &&
      !saveUnconfirmed
    ) {

      return true;

    }

    return window.confirm(
      "Discard your unsaved changes?"
    );

  }


  /* ==========================================================
     07. ACCOUNT SECTION NAVIGATION
  ========================================================== */

  function openPanel(key = null) {

    if (isBusy) return;

    if (key === currentPanel) return;


    const selectedPanel = key
      ? $("panel-" + key)
      : null;


    if (key && !selectedPanel) {

      console.warn(
        "Settings panel not found:",
        key
      );

      return;

    }


    /* CHECK UNSAVED CHANGES */

    if (!confirmDiscard()) return;

    hasUnsavedChanges = false;

    fillForm();

    hideAllMessages();


    /* UPDATE CURRENT PANEL */

    currentPanel = key;


    /* SHOW OR HIDE ACCOUNT HOME */

    const accountHome = $("accountHome");

    if (accountHome) {

      accountHome.hidden = Boolean(key);

    }


    /* SHOW SELECTED SECTION */

    document.querySelectorAll(".account-section")
      .forEach(panel => {

        panel.hidden =
          panel !== selectedPanel;

      });


    if (key === "ai") {
      document.dispatchEvent(new Event("jcn:admin-ai-open"));
    } else if (key === "preferences") {

      refreshTheme();

    }


    /* LOGIN ACTIVITY PANEL */

    else if (key === "activity") {

      loadLoginActivity();

    }


    /* SHOP AND PERSONAL INFORMATION */

    else {

      if (saveUnconfirmed) {

        showCurrentMessage(
          "The previous save could not be verified. Reload your account before editing.",
          "error"
        );

      } else if (accessBlocked) {

        showCurrentMessage(
          "Account access is unavailable. Please log in again.",
          "error"
        );

      } else if (!savedSettings) {

        showCurrentMessage(
          "Settings unavailable. Return to account and reload.",
          "error"
        );

      } else {

        setStatus(
          "Settings loaded",
          "success"
        );

      }

    }


    /* ACCESSIBILITY FOCUS */

    if (selectedPanel) {

      selectedPanel
        .querySelector("h2")
        ?.focus();

    } else {

      document
        .querySelector("[data-open]")
        ?.focus();

    }

  }


  /* ==========================================================
     08. LOAD SETTINGS
  ========================================================== */

  async function loadSettings() {

    if (isBusy) return;

    if (!confirmDiscard()) return;


    setBusy(true);

    setStatus("Connecting...");

    hideAllMessages();


    try {

      const data = await requestSettings();


      if (!isValidObject(data.settings)) {

        throw new Error(
          "Invalid settings response."
        );

      }


      /* UPDATE SAVED SETTINGS */

      savedSettings = {

        ...data.settings

      };


      accessBlocked = false;

      saveUnconfirmed = false;

      hasUnsavedChanges = false;


      /* DISPLAY SAVED VALUES */

      fillForm();


      setStatus(
        "Settings loaded",
        "success"
      );


    } catch (error) {

      savedSettings = null;

      setStatus(
        "Connection failed",
        "error"
      );

      showCurrentMessage(
        error.message,
        "error"
      );

      console.error(
        "Load settings error:",
        error
      );


    } finally {

      setBusy(false);

    }

  }


  /* ==========================================================
     09. FORM VALIDATION
  ========================================================== */

  function isValidEmail(value) {

    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/
      .test(value);

  }


  /* FACEBOOK PAGE VALIDATION */

  function isValidFacebookURL(value) {

    if (!value) return true;


    try {

      const url = new URL(value);

      const allowedHosts = [

        "facebook.com",
        "www.facebook.com",
        "m.facebook.com",
        "web.facebook.com",
        "fb.com",
        "www.fb.com",
        "fb.me"

      ];


      return (

        url.protocol === "https:" &&

        allowedHosts.includes(
          url.hostname.toLowerCase()
        ) &&

        !url.username &&

        !url.password &&

        !url.port

      );


    } catch {

      return false;

    }

  }


  /* VALIDATE FIELD LENGTH */

  function validateFieldLengths(values) {

    Object.entries(values)
      .forEach(([key, value]) => {

        const maxLength =
          FIELD_LIMITS[key];

        if (
          maxLength &&
          value.length > maxLength
        ) {

          const label = key
            .replaceAll("_", " ");

          throw new Error(
            `${label} exceeds the maximum length of ${maxLength} characters.`
          );

        }

      });

  }


  /* VALIDATE PERSONAL INFORMATION */

  function validateProfile(values) {

    if (!values.admin_username) {

      throw new Error(
        "Username is required."
      );

    }


    if (!values.admin_email) {

      throw new Error(
        "Email address is required."
      );

    }


    if (!isValidEmail(values.admin_email)) {

      throw new Error(
        "Enter a valid email address."
      );

    }

  }


  /* VALIDATE SHOP INFORMATION */

  function validateShop(values) {

    if (!values.shop_name) {

      throw new Error(
        "Shop name is required."
      );

    }


    /* SHOP EMAIL */

    if (
      values.shop_email &&
      !isValidEmail(values.shop_email)
    ) {

      throw new Error(
        "Enter a valid shop email address."
      );

    }


    /* SHOP CONTACT NUMBER */

    if (values.shop_phone) {

      const validPhone =
        /^[+\d\s().-]+$/
          .test(values.shop_phone);

      const digits =
        values.shop_phone.replace(/\D/g, "");


      if (
        !validPhone ||
        digits.length < 7 ||
        digits.length > 15
      ) {

        throw new Error(
          "Enter a valid shop contact number."
        );

      }

    }


    /* FACEBOOK LINK */

    if (
      !isValidFacebookURL(
        values.facebook_url
      )
    ) {

      throw new Error(
        "Enter a valid HTTPS Facebook page link."
      );

    }

  }


  function validateForm(keys, values) {

    validateFieldLengths(values);


    if (keys === PROFILE_KEYS) {

      validateProfile(values);

    }


    if (keys === SHOP_KEYS) {

      validateShop(values);

    }

  }


  /* ==========================================================
     10. SAVE ADMIN SETTINGS
  ========================================================== */

  async function saveGroup(event, keys) {

    event.preventDefault();


    if (!canEdit()) return;


    const form = event.currentTarget;


    if (!form.reportValidity()) return;


    hideAllMessages();


    let updatedValues;


    /* VALIDATE INPUT VALUES */

    try {

      updatedValues = readForm(keys);

      validateForm(
        keys,
        updatedValues
      );


    } catch (error) {

      showCurrentMessage(
        error.message,
        "error"
      );

      return;

    }


    const isShopSave =
      keys === SHOP_KEYS;


    let writeAttempted = false;


    setBusy(true);

    setStatus("Saving...");


    try {

      /* GET LATEST SETTINGS */

      const latest =
        await requestSettings();


      if (!isValidObject(latest.settings)) {

        throw new Error(
          "Cannot read the current saved settings."
        );

      }


      /* CHECK FOR CONCURRENT CHANGES */

      const conflict = keys.some(key => {

        return (

          normalizeText(latest.settings[key]) !==

          normalizeText(savedSettings[key])

        );

      });


      if (conflict) {

        throw new Error(
          "These settings were changed elsewhere. Reload your account before saving."
        );

      }


      /* PRESERVE EXISTING CONFIGURATIONS */

      const payload = Object.fromEntries(

        ALLOWED_FIELDS

          .filter(key =>
            hasOwn(latest.settings, key)
          )

          .map(key => [

            key,

            latest.settings[key]

          ])

      );


      /* APPLY NEW VALUES */

      Object.assign(
        payload,
        updatedValues
      );


      /* SAVE TO BACKEND */

      writeAttempted = true;

      await requestSettings(
        "PUT",
        payload
      );


      /* VERIFY SAVED SETTINGS */

      const verified =
        await requestSettings();


      if (!isValidObject(verified.settings)) {

        throw new Error(
          "Saved settings could not be verified."
        );

      }


      /* VERIFY EVERY UPDATED FIELD */

      const matches = keys.every(key => {

        return (

          hasOwn(verified.settings, key) &&

          normalizeText(
            verified.settings[key]
          ) ===

          normalizeText(
            updatedValues[key]
          )

        );

      });


      if (!matches) {

        throw new Error(
          "Saved information does not match your changes."
        );

      }


      /* UPDATE APPLICATION STATE */

      savedSettings = {

        ...verified.settings

      };

      hasUnsavedChanges = false;

      saveUnconfirmed = false;

      fillForm();


      setStatus(
        "Settings saved",
        "success"
      );


      /* NOTIFY OTHER ADMIN COMPONENTS */

      window.dispatchEvent(

        new CustomEvent(
          "jcn:settings-saved",
          {

            detail: Object.fromEntries(

              keys.map(key => [

                key,

                savedSettings[key]

              ])

            )

          }
        )

      );


      /* SHOP INFORMATION SAVED */

      if (isShopSave) {

        await verifyPublicShopInformation(
          updatedValues
        );

      }


      /* PERSONAL INFORMATION SAVED */

      else {

        showCurrentMessage(
          "Personal information saved successfully.",
          "success"
        );

        showSuccessAlert(
          "Settings Saved",
          "Your personal information has been saved."
        );

      }


    } catch (error) {

      console.error(
        "Save settings error:",
        error
      );


      if (writeAttempted) {

        saveUnconfirmed = true;

        setStatus(
          "Save not confirmed",
          "error"
        );

        showCurrentMessage(

          error.message +
          " Reload your account before retrying.",

          "error"

        );


      } else {

        setStatus(
          "Save failed",
          "error"
        );

        showCurrentMessage(
          error.message,
          "error"
        );

      }


    } finally {

      setBusy(false);

    }

  }


  /* ==========================================================
     VERIFY PUBLIC LANDING PAGE CONNECTION
  ========================================================== */

  async function verifyPublicShopInformation(
    updatedValues
  ) {

    try {

      const result = await requestAPI(

        PUBLIC_SHOP_API,

        "GET",

        undefined,

        false

      );


      const publicInfo =
        result.data ||
        result.shop ||
        result;


      if (!isValidObject(publicInfo)) {

        throw new Error(
          "Invalid public shop information."
        );

      }


      const matches = SHOP_KEYS.every(key => {

        return (

          hasOwn(publicInfo, key) &&

          normalizeText(publicInfo[key]) ===

          normalizeText(updatedValues[key])

        );

      });


      if (!matches) {

        throw new Error(
          "Landing page information is not synchronized."
        );

      }


      /* CONFIRMED PUBLIC INFORMATION */

      showCurrentMessage(

        "Shop information saved and published successfully.",

        "success"

      );


      showSuccessAlert(

        "Shop Information Updated",

        "Your changes are now available on the public landing page."

      );


      window.dispatchEvent(

        new CustomEvent(
          "jcn:shop-info-saved",
          {

            detail: {

              ...updatedValues

            }

          }
        )

      );


    } catch (error) {

      /*
        Admin save is already verified.

        Do not report the database save as failed
        if only the public endpoint is unavailable.
      */

      showCurrentMessage(

        "Shop information was saved, but the landing page connection could not be verified. " +
        error.message,

        "info"

      );


      if (window.Swal) {

        Swal.fire({

          icon: "warning",

          title: "Shop Information Saved",

          text:
            "The settings were saved, but the public landing page API could not be verified.",

          confirmButtonColor: "#f4c542",

          background: "var(--panel-bg)",

          color: "var(--text)"

        });

      }

    }

  }


  /* ==========================================================
     11. STAFF LOGIN ACTIVITY
  ========================================================== */

  function normalizeRole(value) {

    return normalizeText(value)

      .toLowerCase()

      .replace(/[\s-]+/g, "_");

  }


  function getRoleLabel(role) {

    return ROLE_LABELS[role] ||

      role
        .replaceAll("_", " ")
        .replace(/\b\w/g, char =>
          char.toUpperCase()
        ) ||

      "Unknown Role";

  }


  /* NORMALIZE LOGIN RECORD */

  function normalizeActivityRecord(record) {

    if (!isValidObject(record)) {

      throw new Error(
        "Invalid login activity record."
      );

    }


    const loginAt =
      normalizeText(record.login_at);


    const loginDate = new Date(loginAt);


    if (
      !loginAt ||
      !Number.isFinite(loginDate.getTime())
    ) {

      throw new Error(
        "Invalid login timestamp received from server."
      );

    }


    if (!record.id || !record.staff_id) {

      throw new Error(
        "Login activity record is missing an ID."
      );

    }


    return {

      id: String(record.id),

      staff_id: String(record.staff_id),

      staff_name:

        normalizeText(record.staff_name) ||

        "Unknown Staff",

      role:

        normalizeRole(record.role) ||

        "unknown",

      login_at: loginAt

    };

  }


  /* LOGIN ACTIVITY LOADING STATE */

  function setActivityLoading(value) {

    activityLoading = value;


    const refreshButton =
      $("refreshActivity");


    if (refreshButton) {

      refreshButton.disabled = value;

      const icon =
        refreshButton.querySelector("i");

      icon?.classList.toggle(
        "fa-spin",
        value
      );

    }


    const filterIds = [

      "activitySearch",

      "activityRoleFilter",

      "activityDateFilter"

    ];


    filterIds.forEach(id => {

      const field = $(id);

      if (field) {

        field.disabled =
          value || accessBlocked;

      }

    });


    $("panel-activity")?.setAttribute(

      "aria-busy",

      String(value)

    );

  }


  /* LOAD LOGIN ACTIVITY FROM BACKEND */

  async function loadLoginActivity() {

    if (activityLoading) return;

    if (!$("activityTableBody")) return;


    if (accessBlocked) {

      showMessage(

        "Admin access is unavailable. Please log in again.",

        "error",

        "activityMessage"

      );

      return;

    }


    const requestId =
      ++activityRequestId;


    setActivityLoading(true);

    activityLoaded = false;

    activityError = "";

    activityRecords = [];


    hideMessage("activityMessage");


    renderActivity();


    try {

      /*
        Expected paginated API response:

        {
          success: true,
          records: [...],
          next_cursor: null
        }

        When next_cursor is present,
        retrieve the next page.
      */

      const records = [];

      const usedCursors = new Set();

      let cursor = null;


      do {

        const url = new URL(

          ACTIVITY_API,

          location.href

        );


        url.searchParams.set(

          "limit",

          "500"

        );


        if (cursor) {

          url.searchParams.set(

            "cursor",

            cursor

          );

        }


        const response =
          await requestAPI(url.href);


        if (requestId !== activityRequestId) {

          return;

        }


        if (!Array.isArray(response.records)) {

          throw new Error(
            "Invalid login activity response."
          );

        }


        records.push(

          ...response.records.map(

            normalizeActivityRecord

          )

        );


        cursor = response.next_cursor || null;


        if (cursor) {

          cursor = String(cursor);


          if (usedCursors.has(cursor)) {

            throw new Error(
              "Invalid login activity pagination."
            );

          }

          usedCursors.add(cursor);

        }

      } while (cursor);


      /* REMOVE DUPLICATE RECORD IDS */

      const uniqueRecords = new Map();


      records.forEach(record => {

        uniqueRecords.set(

          record.id,

          record

        );

      });


      /* SORT NEWEST LOGIN FIRST */

      activityRecords =

        Array.from(uniqueRecords.values())

          .sort((a, b) =>

            new Date(b.login_at) -

            new Date(a.login_at)

          );


      activityLoaded = true;

      activityError = "";


    } catch (error) {

      if (requestId !== activityRequestId) {

        return;

      }


      activityRecords = [];

      activityLoaded = false;

      activityError = error.message;


      showMessage(

        error.message,

        "error",

        "activityMessage"

      );


      console.error(

        "Load login activity error:",

        error

      );


    } finally {

      if (requestId === activityRequestId) {

        setActivityLoading(false);

        renderActivity();

      }

    }

  }


  /* ==========================================================
     PHILIPPINE DATE AND TIME
  ========================================================== */

  function formatLoginTime(value) {

    const date = new Date(value);

    if (!Number.isFinite(date.getTime())) {

      return "—";

    }


    return new Intl.DateTimeFormat(

      "en-PH",

      {

        timeZone: TIME_ZONE,

        hour: "2-digit",

        minute: "2-digit",

        second: "2-digit",

        hour12: true

      }

    ).format(date);

  }


  function formatLoginDate(value) {

    const date = new Date(value);

    if (!Number.isFinite(date.getTime())) {

      return "—";

    }


    return new Intl.DateTimeFormat(

      "en-US",

      {

        timeZone: TIME_ZONE,

        month: "short",

        day: "2-digit",

        year: "numeric"

      }

    ).format(date);

  }


  /* GET PHILIPPINE CALENDAR DATE */

  function getManilaDateKey(value = new Date()) {

    const parts = new Intl.DateTimeFormat(

      "en-CA",

      {

        timeZone: TIME_ZONE,

        year: "numeric",

        month: "2-digit",

        day: "2-digit"

      }

    ).formatToParts(new Date(value));


    const dateParts = {};

    parts.forEach(part => {

      dateParts[part.type] =
        part.value;

    });


    return (

      `${dateParts.year}-` +

      `${dateParts.month}-` +

      `${dateParts.day}`

    );

  }


  /* START OF CURRENT WEEK - MONDAY */

  function getWeekStartKey() {

    const today =
      getManilaDateKey();


    const date =
      new Date(`${today}T00:00:00Z`);


    const day = date.getUTCDay();


    const daysFromMonday =
      (day + 6) % 7;


    date.setUTCDate(

      date.getUTCDate() -

      daysFromMonday

    );


    return date.toISOString()
      .slice(0, 10);

  }


  /* ==========================================================
     12. ACTIVITY SEARCH AND FILTERS
  ========================================================== */

  function matchesDateFilter(
    record,
    filter
  ) {

    if (filter === "all") return true;


    const recordDate =
      getManilaDateKey(record.login_at);


    const today =
      getManilaDateKey();


    /* TODAY */

    if (filter === "today") {

      return recordDate === today;

    }


    /* THIS WEEK */

    if (filter === "week") {

      return (

        recordDate >= getWeekStartKey() &&

        recordDate <= today

      );

    }


    /* THIS MONTH */

    if (filter === "month") {

      return (

        recordDate.slice(0, 7) ===

        today.slice(0, 7)

      );

    }


    return true;

  }


  function getFilteredActivity() {

    const search = normalizeText(

      $("activitySearch")?.value

    ).toLowerCase();


    const roleFilter =

      $("activityRoleFilter")?.value ||

      "all";


    const dateFilter =

      $("activityDateFilter")?.value ||

      "all";


    return activityRecords.filter(record => {


      /* SEARCH BY STAFF NAME */

      const matchesSearch =

        !search ||

        record.staff_name

          .toLowerCase()

          .includes(search);


      /* FILTER BY STAFF ROLE */

      const matchesRole =

        roleFilter === "all" ||

        record.role === roleFilter;


      /* FILTER BY DATE */

      const matchesDate =

        matchesDateFilter(

          record,

          dateFilter

        );


      return (

        matchesSearch &&

        matchesRole &&

        matchesDate

      );

    });

  }


  /* ==========================================================
     ACTIVITY SUMMARY CARDS
  ========================================================== */

  function updateActivitySummary() {

    const todayLoginCount =
      $("todayLoginCount");


    const todayStaffCount =
      $("todayStaffCount");


    const totalLoginCount =
      $("totalLoginCount");


    /* SHOW UNAVAILABLE STATE */

    if (
      !activityLoaded ||
      activityLoading ||
      accessBlocked
    ) {

      [

        todayLoginCount,

        todayStaffCount,

        totalLoginCount

      ].forEach(element => {

        if (element) {

          element.textContent = "—";

        }

      });

      return;

    }


    /* TODAY'S RECORDS */

    const today =
      getManilaDateKey();


    const todayRecords =

      activityRecords.filter(record =>

        getManilaDateKey(record.login_at) ===

        today

      );


    /* UNIQUE STAFF TODAY */

    const uniqueStaff = new Set(

      todayRecords.map(record =>

        record.staff_id

      )

    );


    if (todayLoginCount) {

      todayLoginCount.textContent =

        todayRecords.length.toLocaleString();

    }


    if (todayStaffCount) {

      todayStaffCount.textContent =

        uniqueStaff.size.toLocaleString();

    }


    if (totalLoginCount) {

      totalLoginCount.textContent =

        activityRecords.length.toLocaleString();

    }

  }


  /* ==========================================================
     BUILD STAFF AVATAR INITIALS
  ========================================================== */

  function getInitials(name) {

    return normalizeText(name)

      .split(/\s+/)

      .filter(Boolean)

      .slice(0, 2)

      .map(word =>

        word.charAt(0).toUpperCase()

      )

      .join("") || "?";

  }


  /* ==========================================================
     ACTIVITY EMPTY STATE
  ========================================================== */

  function renderActivityState(
    message,
    iconClass
  ) {

    const tbody =
      $("activityTableBody");

    if (!tbody) return;


    const row =
      document.createElement("tr");


    const cell =
      document.createElement("td");


    cell.colSpan = 4;

    cell.className = "activity-empty";


    const icon =
      document.createElement("i");


    icon.className = iconClass;

    icon.setAttribute("aria-hidden", "true");


    const text =
      document.createElement("p");


    text.textContent = message;


    cell.append(

      icon,

      text

    );


    row.appendChild(cell);


    tbody.replaceChildren(row);

  }


  /* ==========================================================
     CREATE LOGIN ACTIVITY ROW
  ========================================================== */

  function createActivityRow(record) {

    const row =
      document.createElement("tr");


    /* STAFF NAME CELL */

    const nameCell =
      document.createElement("td");


    const staffWrapper =
      document.createElement("div");


    staffWrapper.className =
      "activity-staff";


    const avatar =
      document.createElement("span");


    avatar.className =
      "activity-staff-avatar";


    avatar.textContent =
      getInitials(record.staff_name);


    avatar.setAttribute(
      "aria-hidden",
      "true"
    );


    const staffName =
      document.createElement("span");


    staffName.className =
      "activity-staff-name";


    staffName.textContent =
      record.staff_name;


    staffWrapper.append(

      avatar,

      staffName

    );


    nameCell.appendChild(staffWrapper);


    /* STAFF ROLE CELL */

    const roleCell =
      document.createElement("td");


    const roleBadge =
      document.createElement("span");


    roleBadge.className =
      "activity-role";


    if (hasOwn(ROLE_LABELS, record.role)) {

      roleBadge.classList.add(record.role);

    }


    roleBadge.textContent =
      getRoleLabel(record.role);


    roleCell.appendChild(roleBadge);


    /* LOGIN TIME CELL */

    const timeCell =
      document.createElement("td");


    timeCell.textContent =
      formatLoginTime(record.login_at);


    /* LOGIN DATE CELL */

    const dateCell =
      document.createElement("td");


    dateCell.textContent =
      formatLoginDate(record.login_at);


    /* APPEND ROW CELLS */

    row.append(

      nameCell,

      roleCell,

      timeCell,

      dateCell

    );


    return row;

  }


  /* ==========================================================
     RENDER LOGIN ACTIVITY TABLE
  ========================================================== */

  function renderActivity() {

    const tbody =
      $("activityTableBody");


    const recordCount =
      $("activityRecordCount");


    if (!tbody) return;


    updateActivitySummary();


    /* LOADING STATE */

    if (activityLoading) {

      renderActivityState(

        "Loading staff login records...",

        "fa-solid fa-spinner fa-spin"

      );


      if (recordCount) {

        recordCount.textContent =
          "Loading records...";

      }

      return;

    }


    /* ERROR STATE */

    if (activityError || accessBlocked) {

      renderActivityState(

        activityError ||

        "Admin access is unavailable.",

        "fa-solid fa-triangle-exclamation"

      );


      if (recordCount) {

        recordCount.textContent =
          "Records unavailable";

      }

      return;

    }


    /* NOT YET LOADED */

    if (!activityLoaded) {

      renderActivityState(

        "Login records have not been loaded.",

        "fa-solid fa-clock-rotate-left"

      );

      return;

    }


    const records =
      getFilteredActivity();


    /* NO RECORDS */

    if (!records.length) {

      const message = activityRecords.length

        ? "No login records match your filters."

        : "No staff login records found.";


      renderActivityState(

        message,

        "fa-solid fa-clock-rotate-left"

      );


      if (recordCount) {

        recordCount.textContent =
          `Showing 0 of ${activityRecords.length} records`;

      }

      return;

    }


    /* BUILD TABLE ROWS */

    const fragment =
      document.createDocumentFragment();


    records.forEach(record => {

      fragment.appendChild(

        createActivityRow(record)

      );

    });


    tbody.replaceChildren(fragment);


    /* UPDATE RECORD COUNT */

    if (recordCount) {

      recordCount.textContent =

        `Showing ${records.length.toLocaleString()} of ` +

        `${activityRecords.length.toLocaleString()} records`;

    }

  }


  /* ==========================================================
     SETUP LOGIN ACTIVITY EVENTS
  ========================================================== */

  function setupActivityEvents() {

    $("refreshActivity")?.addEventListener(

      "click",

      loadLoginActivity

    );


    $("activitySearch")?.addEventListener(

      "input",

      renderActivity

    );


    $("activityRoleFilter")?.addEventListener(

      "change",

      renderActivity

    );


    $("activityDateFilter")?.addEventListener(

      "change",

      renderActivity

    );


    /* REFRESH DATE FILTERS WHEN RETURNING TO TAB */

    document.addEventListener(

      "visibilitychange",

      () => {

        if (

          !document.hidden &&

          currentPanel === "activity" &&

          activityLoaded

        ) {

          renderActivity();

        }

      }

    );

  }


  /* ==========================================================
     13. GLOBAL ADMIN THEME
  ========================================================== */

  function normalizeTheme(value) {

    return (

      value === "light" ||

      value === "dark"

    )

      ? value

      : DEFAULT_THEME;

  }


  function getSavedTheme() {

    try {

      return normalizeTheme(

        localStorage.getItem(THEME_KEY)

      );


    } catch {

      return DEFAULT_THEME;

    }

  }


  /* UPDATE THEME BUTTONS */

  function updateThemeButtons(value) {

    const theme =
      normalizeTheme(value);


    document.querySelectorAll(

      "#panel-preferences .theme-option[data-theme-value]"

    ).forEach(button => {

      const isActive =

        button.dataset.themeValue ===

        theme;


      button.disabled = false;


      button.removeAttribute(

        "aria-disabled"

      );


      button.classList.toggle(

        "active",

        isActive

      );


      button.setAttribute(

        "aria-pressed",

        String(isActive)

      );

    });


    /* UPDATE HIDDEN SELECT */

    const select =
      $("accountTheme");


    if (select) {

      select.disabled = false;

      select.value = theme;

    }


    /* OPTIONAL THEME SWITCH */

    document.querySelectorAll(

      ".jcn-admin-theme-switch"

    ).forEach(button => {

      button.disabled = false;

      button.setAttribute(

        "role",

        "switch"

      );


      button.setAttribute(

        "aria-checked",

        String(theme === "light")

      );


      button.setAttribute(

        "aria-label",

        theme === "light"

          ? "Switch to Dark Mode"

          : "Switch to Light Mode"

      );

    });


    /* CURRENT THEME LABEL */

    document.querySelectorAll(

      "[data-jcn-admin-current-theme]"

    ).forEach(element => {

      element.textContent =

        theme === "light"

          ? "Light Mode"

          : "Dark Mode";

    });

  }


  /* APPLY THEME */

  function applyTheme(value) {

    const theme =
      normalizeTheme(value);


    const root =
      document.documentElement;


    root.setAttribute(

      "data-theme",

      theme

    );


    root.setAttribute(

      "data-account-theme",

      theme

    );


    root.setAttribute(

      "data-bs-theme",

      theme

    );


    root.style.colorScheme =
      theme;


    updateThemeButtons(theme);


    return theme;

  }


  /* REFRESH SAVED THEME */

  function refreshTheme() {

    const theme =
      getSavedTheme();


    const controller =
      window.JCNAdminTheme;


    try {

      if (
        typeof controller?.applyTheme ===
        "function"
      ) {

        controller.applyTheme(theme);

      }


    } catch (error) {

      console.warn(

        "[JCN Theme] Refresh failed:",

        error

      );

    }


    return applyTheme(theme);

  }


  /* CHANGE ADMIN THEME */

  function changeTheme(value) {

    if (!["dark", "light"].includes(value)) {

      return;

    }


    const theme =
      normalizeTheme(value);


    try {

      const controller =
        window.JCNAdminTheme;


      let usingGlobalController =
        false;


      /* USE GLOBAL ADMIN THEME CONTROLLER */

      if (
        typeof controller?.setTheme ===
        "function"
      ) {

        controller.setTheme(theme);

        usingGlobalController = true;

      }


      else if (
        typeof controller?.set ===
        "function"
      ) {

        controller.set(theme);

        usingGlobalController = true;

      }


      /* SAVE THEME FALLBACK */

      else {

        localStorage.setItem(

          THEME_KEY,

          theme

        );

      }


      /* APPLY THEME */

      applyTheme(theme);


      /* NOTIFY OTHER COMPONENTS */

      if (!usingGlobalController) {

        document.dispatchEvent(

          new CustomEvent(

            "jcn:admin-themechange",

            {

              detail: { theme }

            }

          )

        );


        window.dispatchEvent(

          new CustomEvent(

            "jcn:admin-theme-changed",

            {

              detail: { theme }

            }

          )

        );

      }


      const themeName =

        theme === "light"

          ? "Light Mode"

          : "Dark Mode";


      showMessage(

        `${themeName} activated.`,

        "success"

      );


    } catch (error) {

      refreshTheme();


      showMessage(

        "Unable to save theme preference.",

        "error"

      );


      console.error(

        "[JCN Theme] Save error:",

        error

      );

    }

  }


  /* SETUP THEME EVENTS */

  function setupTheme() {

    if (themeInitialized) return;


    const panel =
      $("panel-preferences");


    if (!panel) return;


    themeInitialized = true;


    /* DARK MODE AND LIGHT MODE BUTTONS */

    panel.querySelectorAll(

      ".theme-option[data-theme-value]"

    ).forEach(button => {

      button.disabled = false;


      button.removeAttribute(

        "aria-disabled"

      );


      button.addEventListener(

        "click",

        event => {

          event.preventDefault();

          event.stopPropagation();


          changeTheme(

            button.dataset.themeValue

          );

        }

      );

    });


    /* HIDDEN THEME SELECT */

    const themeSelect =
      $("accountTheme");


    if (themeSelect) {

      themeSelect.disabled = false;


      themeSelect.addEventListener(

        "change",

        event => {

          event.stopPropagation();

          changeTheme(themeSelect.value);

        }

      );

    }


    /* OPTIONAL THEME TOGGLE */

    panel.querySelectorAll(

      "[data-jcn-admin-theme-toggle]"

    ).forEach(button => {

      button.disabled = false;


      button.addEventListener(

        "click",

        event => {

          event.preventDefault();

          event.stopPropagation();


          changeTheme(

            getSavedTheme() === "dark"

              ? "light"

              : "dark"

          );

        }

      );

    });


    /* LOAD SAVED THEME */

    refreshTheme();


    /* SYNCHRONIZE BROWSER TABS */

    window.addEventListener(

      "storage",

      event => {

        if (

          event.key === THEME_KEY ||

          event.key === null

        ) {

          refreshTheme();

        }

      }

    );


    /* RESTORE THEME */

    window.addEventListener(

      "pageshow",

      refreshTheme

    );


    /* GLOBAL THEME CHANGE EVENT */

    window.addEventListener(

      "jcn:admin-theme-changed",

      event => {

        const theme =
          event.detail?.theme;


        if (

          ["dark", "light"].includes(theme)

        ) {

          applyTheme(theme);

        }

      }

    );

  }


  /* ==========================================================
     14. PREMIUM LOGOUT MODAL
  ========================================================== */

  function setupLogout() {

    const overlay =
      $("adminLogoutModal");


    const openButton =
      $("adminLogoutBtn");


    const confirmButton =
      $("adminConfirmLogout");


    const cancelButton =
      $("adminCancelLogout");


    const page = document.querySelector(

      "body.dashboard-body > .container-fluid"

    );


    if (

      !overlay ||

      !openButton ||

      !confirmButton ||

      !cancelButton

    ) {

      return;

    }


    let previousOverflow = "";

    let previousInert = false;


    /* OPEN LOGOUT MODAL */

    function openModal() {

      if (

        overlay.classList.contains("show")

      ) {

        return;

      }


      previousOverflow =

        document.body.style.overflow;


      previousInert =

        page ? page.inert : false;


      overlay.classList.add("show");


      overlay.setAttribute(

        "aria-hidden",

        "false"

      );


      document.body.style.overflow =

        "hidden";


      if (page) {

        page.inert = true;

      }


      cancelButton.focus();

    }


    /* CLOSE LOGOUT MODAL */

    function closeModal() {

      if (page) {

        page.inert = previousInert;

      }


      document.body.style.overflow =

        previousOverflow;


      openButton.focus();


      overlay.classList.remove("show");


      overlay.setAttribute(

        "aria-hidden",

        "true"

      );

    }


    /* LOGOUT MODAL BUTTONS */

    openButton.addEventListener(

      "click",

      openModal

    );


    cancelButton.addEventListener(

      "click",

      closeModal

    );


    /* CLICK OUTSIDE TO CLOSE */

    overlay.addEventListener(

      "click",

      event => {

        if (event.target === overlay) {

          closeModal();

        }

      }

    );


    /* KEYBOARD ACCESSIBILITY */

    overlay.addEventListener(

      "keydown",

      event => {


        /* ESCAPE KEY */

        if (event.key === "Escape") {

          event.preventDefault();

          closeModal();

          return;

        }


        /* FOCUS TRAP */

        if (event.key !== "Tab") return;


        if (

          event.shiftKey &&

          document.activeElement ===

          confirmButton

        ) {

          event.preventDefault();

          cancelButton.focus();

        }


        else if (

          !event.shiftKey &&

          document.activeElement ===

          cancelButton

        ) {

          event.preventDefault();

          confirmButton.focus();

        }

      }

    );


    /* CONFIRM LOGOUT */

    confirmButton.addEventListener(

      "click",

      () => {


        if (isBusy) {

          closeModal();


          showCurrentMessage(

            "Please finish the current operation before logging out.",

            "info"

          );

          return;

        }


        /* CHECK UNSAVED CHANGES */

        if (

          (

            hasUnsavedChanges ||

            saveUnconfirmed

          ) &&

          !window.confirm(

            "Log out and discard your current edits?"

          )

        ) {

          return;

        }


        /* CLEAR ADMIN SESSION ONLY */

        try {
          window.JCNAdminSupportPresence?.end();


          localStorage.removeItem(

            "adminToken"

          );


          localStorage.removeItem(

            "adminUser"

          );


          /*
            Do not clear all localStorage.

            Preserve:
            - Admin theme preferences
            - Customer session
            - Staff session
            - Other application preferences
          */


        } catch (error) {

          closeModal();


          showCurrentMessage(

            "Unable to clear your local session.",

            "error"

          );


          console.error(error);

          return;

        }


        /* INVALIDATE PENDING ACTIVITY RESPONSES */

        activityRequestId++;


        activityRecords = [];

        activityLoaded = false;


        /* RESET SETTINGS STATE */

        savedSettings = null;

        hasUnsavedChanges = false;

        saveUnconfirmed = false;


        /* REDIRECT TO ADMIN LOGIN */

        window.location.replace(

          LOGIN_URL

        );

      }

    );

  }


  /* ==========================================================
     15. ACCOUNT EVENT LISTENERS
  ========================================================== */

  function setupEvents() {


    /* OPEN ACCOUNT SECTIONS */

    document.querySelectorAll(

      "[data-open]"

    ).forEach(button => {

      button.addEventListener(

        "click",

        () => {

          openPanel(

            button.dataset.open

          );

        }

      );

    });


    /* BACK TO ACCOUNT MENU */

    document.querySelectorAll(

      "[data-back]"

    ).forEach(button => {

      button.addEventListener(

        "click",

        () => {

          openPanel();

        }

      );

    });


    /* RELOAD ACCOUNT */

    $("reloadAccount")?.addEventListener(

      "click",

      loadSettings

    );


    /* PERSONAL INFORMATION FORM */

    $("profileForm")?.addEventListener(

      "submit",

      event => {

        saveGroup(

          event,

          PROFILE_KEYS

        );

      }

    );


    /* SHOP INFORMATION FORM */

    $("shopInfoForm")?.addEventListener(

      "submit",

      event => {

        saveGroup(

          event,

          SHOP_KEYS

        );

      }

    );


    /* DETECT UNSAVED CHANGES */

    [

      "profileForm",

      "shopInfoForm"

    ].forEach(id => {

      const form = $(id);

      if (!form) return;


      form.addEventListener(

        "input",

        updateDirtyState

      );


      form.addEventListener(

        "change",

        updateDirtyState

      );

    });


    /* WARN ONLY IF THERE ARE UNSAVED CHANGES */

    window.addEventListener(

      "beforeunload",

      event => {

        if (

          !hasUnsavedChanges &&

          !saveUnconfirmed &&

          !isBusy

        ) {

          return;

        }


        event.preventDefault();

        event.returnValue = "";

      }

    );


    /* STAFF LOGIN ACTIVITY EVENTS */

    setupActivityEvents();

  }


  /* ==========================================================
     16. INITIALIZE ADMIN SETTINGS
  ========================================================== */

  function init() {


    /* INITIALIZE GLOBAL ADMIN THEME */

    setupTheme();


    /* INITIALIZE LOGOUT MODAL */

    setupLogout();


    /* REQUIRED HTML ELEMENTS */

    const requiredIds = [

      // Main Account
      "accountHome",
      "settingsMessage",
      "settingsStatus",
      "reloadAccount",

      // Account Panels
      "panel-profile",
      "panel-shop",
      "panel-password",
      "panel-activity",
      "panel-preferences",

      // Personal Information
      "profileForm",
      "profileFields",
      "profileSave",

      // Shop Information
      "shopInfoForm",
      "shopInfoFields",
      "shopInfoSave",

      // Account Fields
      ...ACCOUNT_KEYS

    ];


    const missing =

      requiredIds.filter(id => !$(id));


    if (missing.length > 0) {

      console.error(

        "Missing Settings HTML elements:",

        missing

      );


      showMessage(

        "Settings HTML is incomplete. Missing: " +

        missing.join(", "),

        "error"

      );


      return;

    }


    /* CHECK LOGIN ACTIVITY ELEMENTS */

    const activityIds = [

      "refreshActivity",

      "todayLoginCount",

      "todayStaffCount",

      "totalLoginCount",

      "activityMessage",

      "activitySearch",

      "activityRoleFilter",

      "activityDateFilter",

      "activityTableBody",

      "activityRecordCount"

    ];


    const missingActivity =

      activityIds.filter(id => !$(id));


    if (missingActivity.length > 0) {

      console.warn(

        "Missing Login Activity HTML elements:",

        missingActivity

      );

    }


    /* CHECK ADMIN TOKEN */

    if (!localStorage.getItem("adminToken")) {

      window.location.replace(

        LOGIN_URL

      );

      return;

    }


    /* INITIAL FORM STATE */

    updateFormState();


    /* INITIALIZE EVENT LISTENERS */

    setupEvents();


    /* LOAD ADMIN SETTINGS */

    loadSettings();


    console.log(

      "[JCN Settings] Successfully initialized."

    );

  }


  /* ==========================================================
     DOM READY
  ========================================================== */

  if (document.readyState === "loading") {

    document.addEventListener(

      "DOMContentLoaded",

      init,

      { once: true }

    );

  } else {

    init();

  }

})();

/* ==========================================================
   END OF ADMIN SETTINGS JAVASCRIPT
========================================================== */
