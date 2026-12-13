/* =========================================================
   JCN APPAREL PRINTING SERVICES
   CUSTOMER CHECKOUT
   LIVE PAYPAL AND CASH ON DELIVERY
========================================================= */

/* =========================================================
   CHECKOUT CONFIGURATION
========================================================= */

const API_URL =
  ["localhost", "127.0.0.1"].includes(location.hostname) &&
  location.port === "5500"
    ? (window.location.origin + "")
    : "";

/* =========================================================
   REGULAR PAYPAL PRICING CONFIGURATION
========================================================= */

const JCN_REGULAR_PAYPAL_PAUSED = true;

const JCN_REGULAR_PAYPAL_AMOUNT = 1.00;
let capstoneAuthorizedToken = null;

function capstoneCheckoutEnabled() {
  return Boolean(capstoneAuthorizedToken &&
    capstoneAuthorizedToken === localStorage.getItem("customerToken") &&
    location.protocol === "http:" && ["localhost", "127.0.0.1"].includes(location.hostname) && location.port === "5500");
}

async function refreshCapstoneAvailability() {
  capstoneAuthorizedToken = null;
  if (location.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(location.hostname) || location.port !== "5500") return;
  const token = localStorage.getItem("customerToken");
  if (!token) return;
  try {
    const response = await fetch("/api/paypal/capstone/capabilities", { cache: "no-store", headers: { Authorization: `Bearer ${token}` } });
    const data = await response.json();
    if (response.ok && data.success === true && data.enabled === true && data.test_mode === true && data.amount === 1 && token === localStorage.getItem("customerToken")) capstoneAuthorizedToken = token;
  } catch { /* fail closed */ }
  updateTotals();
}

let checkoutSubmitting = false;
let checkoutNavigating = false;

let checkoutShippingQuote = null;
let checkoutBulkPreview = null;
let bulkReviewAvailable = false;
let bulkLocalAvailable = false;
let checkoutShippingLoading = false;
let checkoutShippingError = "";


/* =========================================================
   CUSTOMER CHECKOUT STORAGE
========================================================= */

function readCheckoutStorage(storage, key, fallback = null) {
  try {
    return JSON.parse(storage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

function getCheckoutCustomer() {
  return readCheckoutStorage(
    localStorage,
    "customerUser",
    {}
  );
}

function getCheckoutCartKey() {
  const user = getCheckoutCustomer();

  return user.id
    ? `customerCart_${user.id}`
    : null;
}

/* =========================================================
   CUSTOMER CHECKOUT SESSION
   Dashboard | Shop | Cart
========================================================= */

function getCheckoutSessionKey() {
  const user = getCheckoutCustomer();

  return user?.id
    ? `checkoutSession_${user.id}`
    : null;
}


// =========================================================
// GET CUSTOMER CHECKOUT SESSION
// =========================================================


function getCheckoutSession() {

  const user = getCheckoutCustomer();

  const key = getCheckoutSessionKey();

  if (!user?.id || !key) {

    return null;
  }

  const session = readCheckoutStorage(
    sessionStorage,
    key
  );

  if (

    !session ||

    String(session.customer_id) !==
      String(user.id) ||

    !Array.isArray(session.items) ||

    !session.items.length

  ) {

    return null;
  }

  return session;
}



// =========================================================
// GET SELECTED CHECKOUT PRODUCTS
// =========================================================

function getCheckoutItems() {

  const session = getCheckoutSession();

  if (!session) {

    return [];
  }

  return session.items;
}

// =========================================================
// JCN STUDIO V2 — CUSTOMIZED CHECKOUT SAFETY
// =========================================================

function isCustomizedCheckoutItem(item) {
  if (!item || typeof item !== "object") {
    return false;
  }

  return (
    item.source === "studio-v2" ||
    item.is_customized === true ||
    item.customized === true ||
    Boolean(
      item.design_id ||
      item.custom_design ||
      item.design_data ||
      item.customization ||
      item.customization_id ||
      item.custom_design_request_id ||
      item.approved_design_id ||
      item.approved_design_version ||
      item.production_snapshot ||
      item.model_id
    )
  );
}

function hasUnverifiedCustomizedCheckoutItems() {
  return getCheckoutItems().some(isCustomizedCheckoutItem);
}


// =========================================================
// INITIALIZE CHECKOUT ITEMS
// =========================================================

let cart = getCheckoutItems();

/* =========================================================
   PAGE INITIALIZATION
========================================================= */

document.addEventListener(
  "DOMContentLoaded",
  async () => {

    initializeCheckoutMobileSidebar();

    const loggedIn = await checkLogin();

    if (!loggedIn) return;

    if (await handlePayPalReturn()) return;

    fillCustomerInfo();

    setupPaymentMethod();
    loadOrderSummary();
    setupCheckoutForm();
    setupLogoutButton();
    setupOrderButton();

    await refreshCheckoutShipping();
    await refreshCapstoneAvailability();

  }
);


/* =========================================================
   02. ALERT
========================================================= */

async function showAlert(icon, title, text) {
  return Swal.fire({
    icon,
    title,
    text,

    confirmButtonText: "OK",

    customClass: {
      popup: "jcn-popup",

      title:
        icon === "error"
          ? "jcn-error-title"
          : icon === "success"
          ? "jcn-success-title"
          : "jcn-warning-title",

      confirmButton: "jcn-confirm-btn"
    },

    buttonsStyling: false
  });
}


/* =========================================================
   03. CUSTOMER LOGIN CHECK
========================================================= */

async function checkLogin() {
  const token = localStorage.getItem("customerToken");
  const rawUser = localStorage.getItem("customerUser");

  if (!token || !rawUser) {
    await showAlert(
      "warning",
      "Login Required",
      "Please login first."
    );

    window.location.href = "user-login.html";

    return false;
  }

  const params = new URLSearchParams(
    window.location.search
  );

  const payment = params.get("payment");
  const paypal = params.get("paypal");

  if (!cart.length && !payment && !paypal) {
    await showAlert(
      "warning",
      "No Checkout Items",
      "Please select a product first."
    );

    window.location.href = "customer-shop.html";

    return false;
  }

  return true;
}


/* =========================================================
   04. CUSTOMER INFORMATION
========================================================= */

function fillCustomerInfo() {
  const user =
    JSON.parse(localStorage.getItem("customerUser")) || {};

  const fullNameInput =
    document.getElementById("fullName") ||
    document.getElementById("fullname");

  const emailInput =
    document.getElementById("email");

  const phoneInput =
    document.getElementById("phone");

  const addressInput =
    document.getElementById("address");

  if (fullNameInput) {
    fullNameInput.value =
      user.full_name ||
      user.fullname ||
      user.fullName ||
      user.username ||
      "";
  }

  if (emailInput) {
    emailInput.value = user.email || "";
  }

  if (phoneInput) {
    phoneInput.value = user.phone || "";
  }

  if (addressInput) {
    addressInput.value = user.address || "";
  }
}


/* =========================================================
   05. ORDER SUMMARY
========================================================= */

function loadOrderSummary() {
  const orderItems =
    document.getElementById("orderItems");

  if (!orderItems) {
    console.warn("#orderItems not found");
    return;
  }

  orderItems.innerHTML = "";

  if (!cart.length) {
    orderItems.innerHTML = `
      <p class="empty">
        No selected products.
      </p>
    `;

    updateTotals();
    return;
  }

  cart.forEach(item => {
    const quantity = Number(item.quantity || 1);
    const price = getItemPrice(item);

    orderItems.innerHTML += `
      <div class="order-item">

        <div class="order-item-info">

          <strong>
            ${escapeHtml(
              item.title ||
              item.name ||
              "Product"
            )}
          </strong>

          <p>
            Size: ${escapeHtml(item.size || "N/A")}

            &nbsp; | &nbsp;

            Color: ${escapeHtml(item.color || "N/A")}

            &nbsp; | &nbsp;

            Qty: ${quantity}
          </p>

        </div>

        <div class="order-item-price">
          ₱${(price * quantity).toFixed(2)}
        </div>

      </div>
    `;
  });

  updateTotals();
}


/* =========================================================
   06. GET PRODUCT PRICE
========================================================= */

function getItemPrice(item) {
  return Number(
    item.discounted_price ??
    item.discountedPrice ??
    item.final_price ??
    item.finalPrice ??
    item.price ??
    0
  );
}


/* =========================================================
   07. CALCULATE SUBTOTAL
========================================================= */

function calculateSubtotal() {
  return cart.reduce((total, item) => {
    const price = getItemPrice(item);
    const quantity = Number(item.quantity || 1);

    return total + price * quantity;
  }, 0);
}

/* =========================================================
   VERIFY J&T SHIPPING FEE
========================================================= */


function isBulkCheckoutCandidate() {

    return cart.filter(isCustomizedCheckoutItem)
        .reduce(
            (sum, item) =>
                sum + Number(item.quantity || 0),
            0
        ) >= 10;
}

function bulkCheckoutNotice(plan) {

    if (!plan) {

        return "Bulk customized orders require an online downpayment. Payment is temporarily unavailable.";
    }

    const money = n => "?" + (n / 100).toFixed(2);

    return [
        "BULK ORDER ? " + plan.quantity + " pieces",
        "Required downpayment (50%): " +
            money(plan.downpayment_minor),
        "Shipping payable now: " +
            money(plan.shipping_minor),
        "Initial payment: " +
            money(plan.initial_due_minor),
        "Remaining balance: " +
            money(plan.balance_due_minor),
        "Payment unavailable during development."
    ].join("\n");
}

async function refreshCheckoutShipping() {
  if (checkoutShippingLoading) return false;

  checkoutShippingLoading = true;
  checkoutShippingQuote = null;
  checkoutBulkPreview = null;
  bulkReviewAvailable = false;
  bulkLocalAvailable = false;
  checkoutShippingError = "";

  updateTotals();

  try {
    const token = localStorage.getItem("customerToken");

    if (!token || !cart.length) {
      throw new Error("No valid checkout items.");
    }

    const response = await fetch(
      API_URL + (
  hasUnverifiedCustomizedCheckoutItems()
    ? "/api/customer/studio-v2/checkout-preview"
    : "/api/customer/shipping-quote"
),
      {
        method: "POST",
        cache: "no-store",

        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`
        },

        body: JSON.stringify({
        items: hasUnverifiedCustomizedCheckoutItems()
         ? cart
          : cart.map(item => ({
         product_id: item.product_id || item.id,
           size: item.size,
            quantity: Number(item.quantity || 1)
      }))
})
      }
    );

    const data = await response.json();

    if (
      !response.ok ||
      !data.success ||
      !data.quote
    ) {
      throw new Error(
        data.message || "Unable to calculate shipping."
      );
    }

    const quote = data.quote;

    if (
      !Number.isFinite(Number(quote.delivery_fee)) ||
      Number(quote.delivery_fee) < 0 ||
      !Number.isSafeInteger(Number(quote.total_weight_grams)) ||
      Number(quote.total_weight_grams) <= 0 ||
      !quote.address ||
      !quote.region
    ) {
      throw new Error("Invalid shipping information.");
    }

    if (
      data.preview?.bulk === true ||
      isBulkCheckoutCandidate()
    ) {

      const model =
        window.JCNStudioBulkPaymentView;

      if (!model) {
        throw new Error("Bulk payment preview unavailable.");
      }

      checkoutBulkPreview =
        model.checkout(data.preview);

      if (!checkoutBulkPreview) {
        throw new Error("Verified bulk quote required.");
      }
      if (location.protocol === "http:" && ["localhost", "127.0.0.1"].includes(location.hostname) && ["5000", "5500"].includes(location.port)) {
        try {
          const caps = await fetch("/api/customer/studio-v2/bulk-capabilities", {cache:"no-store",headers:{Authorization:`Bearer ${token}`}});
          const c = caps.ok ? await caps.json() : null;
          bulkReviewAvailable = c?.success === true && c.checkout_review === true && c.checkout_enabled === false && c.actual_payments_enabled === false;
          bulkLocalAvailable = bulkReviewAvailable && c.local_checkout_enabled === true;
        } catch { bulkReviewAvailable = false; bulkLocalAvailable = false; }
      }
    }

    checkoutShippingQuote = quote;

    const addressInput =
      document.getElementById("address");

    if (addressInput) {
      addressInput.value = quote.address;
    }

    return true;

  } catch (error) {

    checkoutShippingError =
      error.message || "Shipping verification failed.";

    checkoutShippingQuote = null;

    console.error("SHIPPING ERROR:", error);

    return false;

  } finally {

    checkoutShippingLoading = false;

    updateTotals();

  }
}


/* =========================================================
   UPDATE CHECKOUT TOTALS
========================================================= */

function updateTotals() {
  const subtotal = calculateSubtotal();

  const quote = checkoutShippingQuote;

  const deliveryFee = quote
    ? Number(quote.delivery_fee)
    : null;

  const paymentMethod =
    document.getElementById("paymentMethod")?.value;

  const isPayPal = paymentMethod === "PayPal";

  const regularTotal = deliveryFee !== null
    ? subtotal + deliveryFee
    : null;

  // Both methods display merchandise plus shipping.
  const grandTotal = regularTotal;

  const setText = (id, value) => {
    const element = document.getElementById(id);

    if (element) {
      element.textContent = value;
    }
  };

  setText(
    "subtotal",
    `₱${subtotal.toFixed(2)}`
  );

  setText(
    "shippingRegion",
    quote?.region || "—"
  );

  setText(
    "totalWeight",
    quote
      ? `${(Number(quote.total_weight_grams) / 1000).toFixed(3)} kg`
      : "—"
  );

  setText(
    "deliveryFee",
    checkoutShippingLoading
      ? "Calculating..."
      : deliveryFee !== null
        ? `₱${deliveryFee.toFixed(2)}`
        : "—"
  );

  setText(
    "grandTotal",
    grandTotal !== null
      ? `₱${grandTotal.toFixed(2)}`
      : "—"
  );

  // SHIPPING STATUS

  const notice = document.getElementById(
    "checkoutShippingNotice"
  );

  if (notice) {
    const message = checkoutShippingLoading
      ? "Verifying J&T shipping fee..."
      : checkoutShippingError;

    notice.textContent = message;

    notice.classList.toggle(
      "hidden",
      !message
    );

    notice.classList.toggle(
      "shipping-error",
      Boolean(checkoutShippingError)
    );
  }

  // PAYPAL TEST MODE NOTICE

  const grandTotalElement =
    document.getElementById("grandTotal");

  if (grandTotalElement) {
    let note = document.getElementById(
      "jcnPayPalPricingNote"
    );

    if (!note) {
      note = document.createElement("small");

      note.id = "jcnPayPalPricingNote";

      // Keep the amount on its own summary row.
      const summaryRow = grandTotalElement.parentElement;
      (summaryRow && typeof summaryRow.insertAdjacentElement === "function" ? summaryRow : grandTotalElement).insertAdjacentElement("afterend", note);
    }

    note.style.display =
      isPayPal && quote ? "block" : "none";

    const bulkOrder =
      isBulkCheckoutCandidate() ||
      Boolean(checkoutBulkPreview);

    note.style.whiteSpace =
      bulkOrder ? "pre-line" : "";

    note.style.display =
      bulkOrder || (isPayPal && quote)
        ? "block"
        : "none";

       const customized =
      cart.some(isCustomizedCheckoutItem);

    note.style.whiteSpace = "pre-line";
    note.style.lineHeight = "1.8";

    if (bulkOrder) {

      note.textContent =
        bulkCheckoutNotice(checkoutBulkPreview);

    } else if (!isPayPal || !quote) {

      note.textContent = "";

    } else if (!customized) {

      if (capstoneCheckoutEnabled()) {
        note.textContent = `Capstone demonstration only. Original order value: ₱${Number(grandTotal).toFixed(2)}. Live PayPal test charge: ₱1.00. No discount or commercial order settlement.`;
      } else if (JCN_REGULAR_PAYPAL_PAUSED) {

        note.textContent =
          "Regular PayPal is temporarily unavailable. Check My Orders before starting another payment.";

      } else if (
        grandTotal !== null &&
        Number.isFinite(grandTotal) &&
        grandTotal >= JCN_REGULAR_PAYPAL_AMOUNT
      ) {

        const originalTotal =
          Math.round(grandTotal * 100) / 100;

        const actualPayable =
          JCN_REGULAR_PAYPAL_AMOUNT;

        const discount =
          Math.round(
            (originalTotal - actualPayable) * 100
          ) / 100;

        note.textContent = [

          `Original Order Value: ₱${originalTotal.toFixed(2)}`,

          `PayPal Discount: -₱${discount.toFixed(2)}`,

          `Actual Payable: ₱${actualPayable.toFixed(2)}`,

          "Final amount subject to server verification."

        ].join("\n");

      } else {

        note.textContent =
          "Please verify your order total.";

      }

    } else if (!studioPayPalTestEnabled()) {

      note.textContent =
        "Customized PayPal is currently unavailable on this origin.";

    } else {

      note.textContent =
        "Live PayPal charges the server-verified merchandise total plus shipping. Review the amount before paying.";

    }
  }
  // CHECKOUT BUTTON

  const confirmButton =
    document.getElementById("confirmOrderBtn");

  if (confirmButton) {
    const bulkBlocked =
      isBulkCheckoutCandidate() ||
      Boolean(checkoutBulkPreview);

    const customized = cart.some(isCustomizedCheckoutItem);
    const paypalBlocked = isPayPal && !bulkBlocked && (
      customized ? !studioPayPalTestEnabled() : (JCN_REGULAR_PAYPAL_PAUSED && !capstoneCheckoutEnabled())
    );

    if (!checkoutSubmitting && !checkoutNavigating) {
      if (bulkBlocked) {
        confirmButton.textContent =
          bulkReviewAvailable ? ((typeof bulkLocalAvailable === "boolean" && bulkLocalAvailable) ? "Review / Create Sandbox Order" : "Review Downpayment (No Payment)") : "Bulk Payment Unavailable";
      } else if (paypalBlocked) {
        confirmButton.textContent = "PayPal Unavailable";
      } else {
        confirmButton.textContent = isPayPal
          ? "Pay with PayPal"
          : "Confirm Order";
      }
    }

    confirmButton.disabled =
      paypalBlocked ||
      (bulkBlocked && !bulkReviewAvailable) ||
      checkoutSubmitting ||
      checkoutNavigating ||
      checkoutShippingLoading ||
      !quote ||
      !cart.length;
  }

  return grandTotal;
}


/* =========================================================
   09. GENERATE ORDER NUMBER
========================================================= */

function generateOrderNumber() {
  const date = new Date();

  const year = date.getFullYear();

  const month = String(
    date.getMonth() + 1
  ).padStart(2, "0");

  const day = String(
    date.getDate()
  ).padStart(2, "0");

  const random = Math.floor(
    100000 + Math.random() * 900000
  );

  return `JCN-${year}${month}${day}-${random}`;
}


/* =========================================================
   RESTORE SELECTED PAYMENT METHOD
========================================================= */

function setupPaymentMethod() {
  const cards =
    document.querySelectorAll(".payment-card");

  const paymentInput =
    document.getElementById("paymentMethod");

  const confirmButton =
    document.getElementById("confirmOrderBtn");

  const customer = getCheckoutCustomer();

  if (!paymentInput) return;

  const session = getCheckoutSession();

  const savedMethod =
    session?.payment_method ||
    sessionStorage.getItem(
      `checkoutPayment_${customer.id}`
    );

  function selectMethod(method) {
    const selectedMethod =
      method === "PayPal" ? "PayPal" : "COD";

    paymentInput.value = selectedMethod;

    cards.forEach(card => {
      const active =
        card.dataset.method === selectedMethod;

      card.classList.toggle("active", active);

      card.setAttribute(
        "aria-pressed",
        String(active)
      );
    });

    sessionStorage.setItem(
      `checkoutPayment_${customer.id}`,
      selectedMethod
    );

    const currentSession = getCheckoutSession();

    if (currentSession) {
      currentSession.payment_method =
        selectedMethod;

      sessionStorage.setItem(
        getCheckoutSessionKey(),
        JSON.stringify(currentSession)
      );
    }

    if (confirmButton) {
      confirmButton.textContent =
        selectedMethod === "PayPal"
          ? "Pay with PayPal"
          : "Confirm Order";
    }

    updateTotals();
  }

  cards.forEach(card => {
    card.addEventListener("click", () => {
      if (
        checkoutSubmitting ||
        checkoutNavigating
      ) {
        return;
      }

      selectMethod(card.dataset.method);
    });
  });

  selectMethod(savedMethod);
}


/* =========================================================
   11. CHECKOUT FORM
========================================================= */

function setupCheckoutForm() {
  const checkoutForm =
    document.getElementById("checkoutForm");

  if (!checkoutForm) {
    console.error("ERROR: checkoutForm not found.");
    return;
  }

  console.log("Checkout form connected.");

  checkoutForm.addEventListener(
    "submit",
    confirmOrder
  );
}


/* =========================================================
   CONFIRM ORDER
========================================================= */

async function confirmOrder(event) {
  event.preventDefault();

  if (
    isBulkCheckoutCandidate() ||
    checkoutBulkPreview
  ) {

    if (!bulkReviewAvailable || !checkoutBulkPreview || checkoutSubmitting || checkoutNavigating) {
      await showAlert("info", "Bulk Payment", "Online downpayment integration is not yet available.");
      return;
    }
    checkoutSubmitting = true;
    setCheckoutLoading(true, "Verifying Downpayment...");
    try {
      const token = localStorage.getItem("customerToken");
      const address = document.getElementById("address")?.value?.trim();
      const phone = document.getElementById("phone")?.value?.trim();
      const preview = checkoutBulkPreview;
      if (!token || !address || !/^09[0-9]{9}$/.test(phone || "")) throw Error("Verify your contact and shipping details.");
      const response = await fetch("/api/customer/studio-v2/bulk-checkout/prepare", {method:"POST",cache:"no-store",headers:{"Content-Type":"application/json",Authorization:`Bearer ${token}`},body:JSON.stringify({payment_method:"PayPal",customer_phone:phone,shipping_address:address,total_amount:preview.total_minor/100,items:cart})});
      const data = await response.json(), r = data.review;
      if (!response.ok || data.success !== true || !r || r.payment_enabled !== false || r.actual_payments_enabled !== false || ["quantity","total_minor","initial_due_minor","balance_due_minor","subtotal_minor","shipping_minor","downpayment_minor"].some(k=>r[k]!==preview[k])) throw Error("Verified quote changed or is unavailable. Refresh checkout.");
      if (typeof bulkLocalAvailable === "boolean" && bulkLocalAvailable && window.confirm("Create an isolated SANDBOX order? No PayPal payment will be submitted yet.")) {
        if (localStorage.getItem("customerToken") !== token) throw Error("Session changed. Reopen checkout.");
        const commit = await fetch("/api/customer/studio-v2/bulk-local/checkout", {method:"POST",cache:"no-store",headers:{"Content-Type":"application/json",Authorization:`Bearer ${token}`},body:JSON.stringify({payment_method:"PayPal",customer_phone:phone,shipping_address:address,total_amount:preview.total_minor/100,items:cart})});
        const result = await commit.json();
        if (!commit.ok || result.success !== true || result.local_sandbox !== true || result.actual_payments_enabled !== false || !result.order?.id || result.order.bulk_payment?.total_minor !== r.total_minor) throw Error("Order not confirmed. Check My Orders before retrying.");
        await showAlert("success", "Sandbox Order Created", "Open My Orders to continue the verified sandbox payment. No payment has been made.");
        checkoutNavigating = true;
        window.location.href = "customer-orders.html";
      } else {
      await showAlert("info", "Verified Downpayment Review", `Initial payment: PHP ${(r.initial_due_minor/100).toFixed(2)}. Remaining balance: PHP ${(r.balance_due_minor/100).toFixed(2)}. No order was placed and no payment was made.`);
      }
    } catch (error) { await showAlert("error", "Bulk Review Failed", error.message); }
    finally { checkoutSubmitting=false;setCheckoutLoading(false);updateTotals(); }
    return;
  }

  if (
    checkoutSubmitting ||
    checkoutNavigating
  ) {
    return;
  }

  const selectedPayment = document.getElementById("paymentMethod")?.value;
  const priorAttempt = getCheckoutSession()?.regularCheckoutAttempt;
  if (priorAttempt && priorAttempt.method !== selectedPayment) {
    await showAlert("warning", "Previous Checkout Attempt",
      "A previous checkout attempt needs review. Check My Orders before starting a different purchase.");
    return;
  }
  if (selectedPayment === "PayPal") {
    const customized = cart.some(isCustomizedCheckoutItem);
    if (customized && !studioPayPalTestEnabled()) {
      await showAlert("warning", "PayPal Unavailable",
        "Sign in at http://127.0.0.1:5000 and reopen checkout for controlled Live PayPal testing.");
      return;
    }
    if (!customized && JCN_REGULAR_PAYPAL_PAUSED && !capstoneCheckoutEnabled()) {
      await showAlert("info", "PayPal Unavailable",
        "Regular PayPal is temporarily unavailable. Check My Orders before starting another payment.");
      return;
    }
  }

  checkoutSubmitting = true;

  setCheckoutLoading(
    true,
    "Verifying Order..."
  );

  try {
    const previousQuote =
      checkoutShippingQuote;

    const verified =
      await refreshCheckoutShipping();

    if (!verified) {
      await showAlert(
        "error",
        "Shipping Verification Failed",
        checkoutShippingError ||
        "Unable to verify your order."
      );

      return;
    }

    // Require review if the shipping fee changed.

    if (
      !previousQuote ||
      Number(previousQuote.delivery_fee) !==
        Number(checkoutShippingQuote.delivery_fee) ||
      previousQuote.address !==
        checkoutShippingQuote.address
    ) {
      await showAlert(
        "warning",
        "Shipping Information Updated",
        "Please review your updated order total before continuing."
      );

      return;
    }

    const paymentMethod =
      document.getElementById("paymentMethod")?.value ||
      "COD";

    if (paymentMethod === "PayPal") {
      await createPayPalOrder();
    } else {
      await createCODOrder();
    }

  } catch (error) {

    await showAlert(
      "error",
      "Checkout Failed",
      error.message || "Unable to place your order."
    );

  } finally {

    if (!checkoutNavigating) {
      checkoutSubmitting = false;

      setCheckoutLoading(false);

      updateTotals();
    }

  }
}


/* =========================================================
   13. CASH ON DELIVERY
========================================================= */

async function createCODOrder() {
  const result = await Swal.fire({
    title: "Confirm Order",

    text:
      "Do you want to place this Cash on Delivery order?",

    icon: "question",

    showCancelButton: true,

    confirmButtonText: "Place Order",
    cancelButtonText: "Cancel",

    customClass: {
      popup: "jcn-popup",
      title: "jcn-title",
      confirmButton: "jcn-confirm-btn",
      cancelButton: "jcn-cancel-btn"
    },

    buttonsStyling: false
  });

  if (!result.isConfirmed) return;

  setCheckoutLoading(
    true,
    "Creating Order..."
  );

  try {
    const data = await createSystemOrder("COD");

    if (!data) return;

    removeCheckedOutItemsFromCart();

localStorage.removeItem("checkoutItems");

sessionStorage.removeItem(
  getCheckoutSessionKey()
);

    const orderNumber =
      data.order?.order_number ||
      data.order_number ||
      data.orderNumber ||
      "N/A";

    await Swal.fire({
      icon: "success",

      title: "Order Confirmed!",

      html: `
        <p>
          Your COD order has been placed.
        </p>

        <p>
          Order Number:
        </p>

        <strong style="
          color: #d4af37;
          font-size: 22px;
        ">
          ${escapeHtml(orderNumber)}
        </strong>
      `,

      confirmButtonText: "View My Orders",

      customClass: {
        popup: "jcn-popup",
        title: "jcn-success-title",
        confirmButton: "jcn-confirm-btn"
      },

      buttonsStyling: false
    });

    checkoutNavigating = true;

    window.location.href =
      "customer-orders.html";

  } catch (error) {
    console.error("COD ERROR:", error.message);

    await showAlert(
      "error",
      "Order Failed",
      error.message || "Unable to create COD order."
    );

  } finally {
    if (!checkoutNavigating) {
      setCheckoutLoading(false);
    }
  }
}


/* =========================================================
   14. PAYPAL ATTEMPT STORAGE
========================================================= */

function getPayPalAttemptKey() {
  const user = JSON.parse(
    localStorage.getItem("customerUser") || "null"
  );

  if (!user?.id) {
    throw new Error("Please log in again.");
  }

  return `jcnPendingPayPal_${user.id}`;
}


/* =========================================================
   15. REDIRECT TO MY ORDERS
========================================================= */

function goToOrders() {
  checkoutNavigating = true;

  setCheckoutLoading(
    true,
    "Opening My Orders..."
  );

  window.location.replace(
    "customer-orders.html"
  );
}


/* =========================================================
   16. CHECKOUT ITEM SIGNATURE

   Compare actual products, sizes, colors and quantities.
   Do not compare only the total price.
========================================================= */

function checkoutItemSignature(items) {
  if (typeof items === "string") {
    try {
      items = JSON.parse(items);
    } catch {
      return null;
    }
  }

  if (!Array.isArray(items) || !items.length) {
    return null;
  }

  const counts = new Map();

  for (const item of items) {
    const id = item?.product_id || item?.id;

    const size = String(item?.size || "")
      .trim()
      .toLowerCase();

    const color = String(item?.color || "")
      .trim()
      .toLowerCase();

    const qty = Number(
      item?.quantity ?? item?.qty ?? 1
    );

    if (
      !id ||
      !size ||
      !Number.isSafeInteger(qty) ||
      qty < 1
    ) {
      return null;
    }

    const key = JSON.stringify([
      String(id),
      size,
      color
    ]);

    counts.set(
      key,
      (counts.get(key) || 0) + qty
    );
  }

  return JSON.stringify(
    [...counts.entries()].sort(
      ([a], [b]) => a.localeCompare(b)
    )
  );
}


/* =========================================================
   17. CHECK EXISTING PAYPAL PAYMENT ATTEMPT

   FIX:
   Allow separate new purchases even when earlier
   PayPal orders are still pending.
========================================================= */

// Persist a regular checkout attempt in the existing customer-scoped session.
// The server remains authoritative for pricing, stock and request ownership.
async function persistRegularCheckoutAttempt(method, payload, preferredId = null, capstone = false) {
  const key = getCheckoutSessionKey();
  const session = getCheckoutSession();
  if (!key || !session || !["COD", "PayPal"].includes(method)) {
    throw new Error("Checkout session expired. Please review your cart.");
  }
  const items = payload.items.map(item => ({
    product_id: String(item.product_id || item.id || "").toLowerCase(),
    size: String(item.size || ""),
    color: String(item.color || ""),
    quantity: Number(item.quantity)
  }));
  const total = Math.round(Number(payload.total_amount) * 100);
  const identity = JSON.stringify({
    items,
    phone: String(payload.customer_phone || "").trim(),
    address: String(payload.shipping_address || "").trim(),
    total,
    method,
    ...(capstone ? { mode: "capstone-live-test" } : {})
  });
  const originalSession = JSON.stringify(session);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  if (getCheckoutSessionKey() !== key || JSON.stringify(getCheckoutSession()) !== originalSession) {
    throw new Error("Checkout changed. Please review your cart.");
  }
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const existing = session.regularCheckoutAttempt;
  if (existing) {
    if (existing.method !== method || Boolean(existing.capstone) !== capstone || existing.fingerprint !== fingerprint || !uuid.test(existing.requestId || "") ||
        (method === "COD" && !/^JCN-\d{8}-\d{6}$/.test(existing.orderNumber || ""))) {
      throw new Error("A previous checkout attempt needs review. Check My Orders before starting a different purchase.");
    }
    return existing;
  }
  const attempt = {
    method,
    ...(capstone ? { capstone: true } : {}),
    fingerprint,
    requestId: uuid.test(preferredId || "") ? preferredId : crypto.randomUUID(),
    ...(method === "COD" ? { orderNumber: generateOrderNumber() } : {})
  };
  session.regularCheckoutAttempt = attempt;
  sessionStorage.setItem(key, JSON.stringify(session));
  return attempt;
}

// PayPal uses a normal form POST; no browser fetch or extra confirmation.

/* =========================================================
   STUDIO V2 ? CONTROLLED CUSTOMIZED PAYPAL CHECKOUT
========================================================= */

function studioPayPalTestEnabled() {

    return (
        location.protocol === "http:" &&
        ["localhost", "127.0.0.1"].includes(location.hostname) &&
        location.port === "5000"
    );
}

async function createCustomizedPayPalCheckout(token, user) {

    if (!studioPayPalTestEnabled()) {
        throw new Error(
            "Customized PayPal checkout is not yet available on this origin. " +
            "Sign in at http://127.0.0.1:5000 and reopen checkout."
        );
    }

    const uuid =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    const session = getCheckoutSession();

    if (!session || session.regularCheckoutAttempt) {
        throw new Error(
            "Previous checkout requires review."
        );
    }

    if (
        !cart.length ||
        cart.some(item =>
            item.source !== "studio-v2" ||
            item.is_customized !== true
        )
    ) {
        throw new Error(
            "Mixed customized and regular checkout is not available."
        );
    }

    const reviewId = cart[0].approved_design_id;
    const version = Number(cart[0].approved_design_version);

    const keys = new Set();

    if (
        !uuid.test(String(reviewId || "")) ||
        !Number.isSafeInteger(version) ||
        version < 1 ||
        cart.some(item => {

            if (
                item.approved_design_id !== reviewId ||
                item.custom_design_request_id !== reviewId ||
                Number(item.approved_design_version) !== version ||
                !uuid.test(String(item.product_id || "")) ||
                !item.cartKey ||
                keys.has(item.cartKey) ||
                !item.size ||
                !item.color ||
                !Number.isSafeInteger(Number(item.quantity)) ||
                Number(item.quantity) < 1
            ) {
                return true;
            }

            keys.add(item.cartKey);

            return false;
        })
    ) {
        throw new Error(
            "Select all variants of one approved design."
        );
    }

    const quantity = cart.reduce(
        (sum, item) => sum + Number(item.quantity),
        0
    );

    if (quantity >= 10) {
        throw new Error(
            "Bulk customized orders require the verified downpayment workflow."
        );
    }

    if (!checkoutShippingQuote) {
        throw new Error(
            "Verify your shipping information first."
        );
    }

    const address = (
        document.getElementById("address")?.value ||
        user.address ||
        ""
    ).trim();

    const phone = (
        document.getElementById("phone")?.value ||
        user.phone ||
        ""
    ).trim();

    if (
        !address ||
        address !== checkoutShippingQuote.address ||
        !/^09[0-9]{9}$/.test(phone)
    ) {
        throw new Error(
            "Verify your delivery address and contact number."
        );
    }

    const total = Math.round(
        (
            calculateSubtotal() +
            Number(checkoutShippingQuote.delivery_fee)
        ) * 100
    ) / 100;

    if (!Number.isFinite(total) || total <= 0) {
        throw new Error("Invalid checkout total.");
    }

    const items = cart.map(item => ({
        cartKey: item.cartKey,
        source: "studio-v2",
        is_customized: true,
        approved_design_id: reviewId,
        custom_design_request_id: reviewId,
        approved_design_version: version,
        product_id: item.product_id,
        size: item.size,
        color: item.color,
        quantity: Number(item.quantity)
    }));

    const payload = {
        payment_method: "PayPal",
        request_id: reviewId,
        shipping_address: address,
        customer_phone: phone,
        total_amount: total,
        items
    };

    // Capture the verified session and quote before asynchronous work.
    const sessionSnapshot = JSON.stringify(session);
    const quoteSnapshot = JSON.stringify(checkoutShippingQuote);

    // Preserve checkout identity before network submission.

    const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify(payload))
    );

    const fingerprint = Array.from(
        new Uint8Array(digest),
        b => b.toString(16).padStart(2, "0")
    ).join("");

    const key =
        "jcnStudioPayPalAttempt_" +
        user.id + "_" + reviewId;

    const raw = localStorage.getItem(key);

    const previous = raw ? JSON.parse(raw) : null;

    if (
        previous &&
        previous.fingerprint !== fingerprint
    ) {
        throw new Error(
            "Previous payment attempt needs review. Check My Orders."
        );
    }

    // Explicit user consent replaces the manually typed test URL parameter.
    // This is Live PayPal; no reservation or provider call occurs on Cancel.
    const confirmation = await Swal.fire({
        icon: "warning",
        title: "Continue to Live PayPal?",
        text: `You are about to create an order for PHP ${total.toFixed(2)}, including shipping. ` +
            "This may reserve real stock. Review the merchant and amount on PayPal before approving payment.",
        showCancelButton: true,
        confirmButtonText: "Continue to PayPal",
        cancelButtonText: "Not now",
        customClass: {
            popup: "jcn-popup",
            title: "jcn-warning-title",
            confirmButton: "jcn-confirm-btn",
            cancelButton: "jcn-cancel-btn"
        },
        buttonsStyling: false
    });

    if (!confirmation.isConfirmed) return;

    if (
        !studioPayPalTestEnabled() ||
        localStorage.getItem("customerToken") !== token ||
        getCheckoutCustomer().id !== user.id ||
        JSON.stringify(getCheckoutSession()) !== sessionSnapshot ||
        JSON.stringify(checkoutShippingQuote) !== quoteSnapshot ||
        localStorage.getItem(key) !== raw ||
        (document.getElementById("paymentMethod")?.value || "PayPal") !== "PayPal" ||
        (document.getElementById("address")?.value || user.address || "").trim() !== address ||
        (document.getElementById("phone")?.value || user.phone || "").trim() !== phone
    ) {
        throw new Error(
            "Checkout session changed. Review your cart."
        );
    }

    localStorage.setItem(
        key,
        JSON.stringify({
            fingerprint,
            reviewId,
            version,
            requestId: reviewId
        })
    );

    // Preserve the purchased cart snapshot.
    // Do not clear cart items before verified capture.

    if (session.source === "cart") {

        const snapshotKey =
            "jcnPayPalCart_" +
            user.id + "_" + reviewId;

        if (!localStorage.getItem(snapshotKey)) {

            localStorage.setItem(
                snapshotKey,
                JSON.stringify({
                    customer_id: user.id,
                    request_id: reviewId,
                    source: "cart",
                    items,
                    created_at: new Date().toISOString()
                })
            );
        }
    }

    const response = await fetch(
        API_URL + "/api/paypal/studio-v2/checkout",
        {
            method: "POST",
            cache: "no-store",
            headers: {
                "Content-Type": "application/json",
                Authorization: "Bearer " + token
            },
            body: JSON.stringify(payload)
        }
    );

    const data = await response.json();

    if (
        !response.ok ||
        !data.success ||
        !uuid.test(String(data.order_id || "")) ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(
            String(data.paypal_order_id || "")
        ) ||
        String(data.actual_amount) !== total.toFixed(2)
    ) {
        throw new Error(
            "Payment could not be confirmed. Check My Orders before retrying."
        );
    }

    let destination;

    if (data.requires_capture_verification === true) {

        destination =
            "/customer/html/customer-orders.html?" +
            new URLSearchParams({
                studio_paypal: "returned",
                order_id: data.order_id,
                paypal_order_id: data.paypal_order_id
            });

    } else {

        const url = new URL(data.approve_url);

        if (
            !["https://www.paypal.com", "https://paypal.com"]
                .includes(url.origin) ||
            url.username ||
            url.password
        ) {
            throw new Error(
                "Invalid PayPal approval URL."
            );
        }

        destination = url.href;
    }

    checkoutNavigating = true;

    setCheckoutLoading(
        true,
        "Connecting to PayPal..."
    );

    location.assign(destination);
}


/* =========================================================
   REGULAR PAYPAL CHECKOUT
========================================================= */

async function createPayPalOrder() {

  try {

    /* =====================================================
       01. CUSTOMER AUTHENTICATION
    ===================================================== */

    const token =
      localStorage.getItem("customerToken");

    const user = JSON.parse(
      localStorage.getItem("customerUser") || "null"
    );

    if (!token || !user?.id) {
      throw new Error("Please sign in again.");
    }

    /* =====================================================
       02. CUSTOMIZED PAYPAL CHECKOUT
    ===================================================== */

    if (cart.some(isCustomizedCheckoutItem)) {

      return await createCustomizedPayPalCheckout(
        token,
        user
      );

    }

    /* =====================================================
       03. REGULAR PAYPAL AVAILABILITY
    ===================================================== */

    const priorAttempt = getCheckoutSession()?.regularCheckoutAttempt;
    if (priorAttempt && priorAttempt.method !== "PayPal") {
      throw new Error("A previous checkout attempt needs review. Check My Orders before starting a different purchase.");
    }

    const capstone = capstoneCheckoutEnabled();
    if (JCN_REGULAR_PAYPAL_PAUSED && !capstone) {

      throw new Error(
        "Regular PayPal is temporarily unavailable. " +
        "Check My Orders before starting another payment."
      );

    }

    if (
      isBulkCheckoutCandidate() ||
      checkoutBulkPreview
    ) {

      throw new Error(
        "Use the dedicated bulk payment workflow."
      );

    }

    /* =====================================================
       04. VALIDATE CHECKOUT SESSION
    ===================================================== */

    const checkoutSession =
      getCheckoutSession();

    const signature =
      checkoutItemSignature(cart);

    if (
      !checkoutSession ||
      !signature ||
      !checkoutShippingQuote ||
      checkoutShippingLoading
    ) {

      throw new Error(
        "Please review your checkout items."
      );

    }

    const sessionSnapshot =
      JSON.stringify(checkoutSession);

    const cartSnapshot =
      JSON.stringify(cart);

    const quoteSnapshot =
      JSON.stringify(checkoutShippingQuote);

    if (
      JSON.stringify(getCheckoutItems()) !==
      cartSnapshot
    ) {

      throw new Error(
        "Checkout items changed. Please review your order."
      );

    }

    /* =====================================================
       05. CUSTOMER CONTACT AND SHIPPING INFORMATION
    ===================================================== */

    const address = (
      document.getElementById("address")?.value ||
      user.address ||
      ""
    ).trim();

    const phone = (
      document.getElementById("phone")?.value ||
      user.phone ||
      ""
    ).trim();

    if (
      !address ||
      !/^09[0-9]{9}$/.test(phone)
    ) {

      throw new Error(
        "Valid shipping address and contact number are required."
      );

    }

    if (
      address !== checkoutShippingQuote.address
    ) {

      throw new Error(
        "Shipping address changed. Please verify your delivery fee."
      );

    }

    /* =====================================================
       06. CALCULATE ORIGINAL ORDER PRICE
    ===================================================== */

    const subtotal =
      calculateSubtotal();

    const deliveryFee =
      Number(checkoutShippingQuote.delivery_fee);

    const originalTotal = Math.round(
      (subtotal + deliveryFee) * 100
    ) / 100;

    const actualPayable =
      JCN_REGULAR_PAYPAL_AMOUNT;

    if (
      !Number.isFinite(subtotal) ||

      subtotal <= 0 ||

      !Number.isFinite(deliveryFee) ||

      deliveryFee < 0 ||

      !Number.isFinite(originalTotal) ||

      actualPayable !== 1 ||

      originalTotal < actualPayable
    ) {

      throw new Error(
        "Invalid checkout total."
      );

    }

    const discount = Math.round(
      (originalTotal - actualPayable) * 100
    ) / 100;

    /* =====================================================
       07. PAYPAL PAYMENT CONFIRMATION
    ===================================================== */

    const confirmation = await Swal.fire({

      title: capstone ? "Live ₱1 Capstone Test?" : "Continue to PayPal?",

      icon: "question",

      html: capstone ? `<div style="text-align:left;line-height:1.8">Original order value: <strong>₱${originalTotal.toFixed(2)}</strong><br>Live test charge: <strong>₱1.00</strong><br>No discount. This is a real-money demonstration receipt, not a fully paid commercial order. No actual stock reservation or fulfillment.</div>` : `

        <div style="
          text-align: left;
          line-height: 1.9;
          font-size: 15px;
        ">

          <div style="
            display: flex;
            justify-content: space-between;
          ">
            <span>Merchandise</span>

            <strong>
              ₱${subtotal.toFixed(2)}
            </strong>
          </div>

          <div style="
            display: flex;
            justify-content: space-between;
          ">
            <span>Delivery Fee</span>

            <strong>
              ₱${deliveryFee.toFixed(2)}
            </strong>
          </div>

          <hr>

          <div style="
            display: flex;
            justify-content: space-between;
          ">
            <span>Original Order Value</span>

            <strong>
              ₱${originalTotal.toFixed(2)}
            </strong>
          </div>

          <div style="
            display: flex;
            justify-content: space-between;
          ">
            <span>PayPal Discount</span>

            <strong style="color: #22c55e;">
              -₱${discount.toFixed(2)}
            </strong>
          </div>

          <hr>

          <div style="
            display: flex;
            justify-content: space-between;
            align-items: center;
            font-size: 19px;
          ">

            <strong>Actual Payable</strong>

            <strong style="color: #d4af37;">
              ₱${actualPayable.toFixed(2)}
            </strong>

          </div>

          <p style="
            font-size: 13px;
            margin-top: 16px;
            text-align: center;
          ">

            You will be redirected to Live PayPal
            to complete your payment.

            The final amount will be verified
            by the server.

          </p>

        </div>
      `,

      showCancelButton: true,

      confirmButtonText:
        "Continue to PayPal",

      cancelButtonText:
        "Cancel",

      customClass: {

        popup: "jcn-popup",

        title: "jcn-title",

        confirmButton: "jcn-confirm-btn",

        cancelButton: "jcn-cancel-btn"
      },

      buttonsStyling: false

    });

    if (!confirmation.isConfirmed) {

      return;

    }

    /* =====================================================
       08. VERIFY CHECKOUT INFORMATION DID NOT CHANGE
    ===================================================== */

    function verifyCheckoutUnchanged() {

      const currentUser =
        getCheckoutCustomer();

      const currentAddress = (
        document.getElementById("address")?.value ||
        currentUser?.address ||
        ""
      ).trim();

      const currentPhone = (
        document.getElementById("phone")?.value ||
        currentUser?.phone ||
        ""
      ).trim();

      if (

        localStorage.getItem("customerToken") !==
          token ||

        String(currentUser?.id) !==
          String(user.id) ||

        JSON.stringify(cart) !==
          cartSnapshot ||

        JSON.stringify(getCheckoutItems()) !==
          cartSnapshot ||

        JSON.stringify(checkoutShippingQuote) !==
          quoteSnapshot ||

        currentAddress !== address ||

        currentPhone !== phone ||

        document.getElementById("paymentMethod")?.value !==
          "PayPal" ||

        checkoutShippingLoading ||

        (capstone ? !capstoneCheckoutEnabled() : JCN_REGULAR_PAYPAL_PAUSED)

      ) {

        throw new Error(
          "Checkout information changed. " +
          "Please review your order again."
        );

      }
    }

    verifyCheckoutUnchanged();

    if (
      JSON.stringify(getCheckoutSession()) !==
      sessionSnapshot
    ) {

      throw new Error(
        "Checkout session changed. Please review your order."
      );

    }

    /* =====================================================
       09. PREPARE CHECKOUT PAYLOAD
    ===================================================== */

    // Preserve original order total.
    // The backend calculates the authorized PayPal discount.

    const payload = {

      shipping_address: address,

      customer_phone: phone,

      items: JSON.parse(cartSnapshot),

      total_amount: originalTotal

    };

    /* =====================================================
       10. DUPLICATE CHECKOUT PROTECTION
    ===================================================== */

    const key =
      capstone ? `jcnCapstonePayPal_${user.id}` : `jcnDirectPayPal_${user.id}`;

    const fingerprint =
      JSON.stringify(payload);

    const saved =
      readCheckoutStorage(
        sessionStorage,
        key
      );

    const attempt =
      await persistRegularCheckoutAttempt(

        "PayPal",

        payload,

        saved?.fingerprint === fingerprint
          ? saved.requestId
          : null,
        capstone

      );

    verifyCheckoutUnchanged();

    const uuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    const currentSession =
      getCheckoutSession();

    if (
      !uuid.test(attempt?.requestId || "") ||

      currentSession?.regularCheckoutAttempt?.requestId !==
        attempt.requestId ||

      currentSession?.regularCheckoutAttempt?.method !==
        "PayPal"
    ) {

      throw new Error(
        "Payment attempt could not be verified."
      );

    }

    const previous = {

      fingerprint,

      requestId: attempt.requestId

    };

    sessionStorage.setItem(
      key,
      JSON.stringify(previous)
    );

    payload.request_id =
      previous.requestId;

    /* =====================================================
       11. SAVE PAYPAL CART SNAPSHOT
    ===================================================== */

    if (!capstone && checkoutSession.source === "cart") {

      const snapshotKey =
        `jcnPayPalCart_${user.id}_${previous.requestId}`;

      const existingSnapshot =
        localStorage.getItem(snapshotKey);

      if (!existingSnapshot) {

        const snapshot = {

          customer_id: user.id,

          request_id: previous.requestId,

          source: "cart",

          items: payload.items.map(item => ({

            cartKey:

              item.cartKey ||

              `${item.product_id || item.id}-${item.size}-${item.color}`,

            product_id:
              item.product_id || item.id,

            size:
              item.size,

            color:
              item.color,

            quantity:
              Number(item.quantity || 1)

          })),

          created_at:
            new Date().toISOString()

        };

        localStorage.setItem(

          snapshotKey,

          JSON.stringify(snapshot)

        );

      }

    }

    /* =====================================================
       12. DIRECT PAYPAL FORM SUBMISSION
    ===================================================== */

    const form =
      document.createElement("form");

    form.method = "POST";

    form.action =
      capstone ? "/api/paypal/capstone/checkout" : `${API_URL}/api/paypal/checkout`;

    form.hidden = true;

    for (
      const [name, value] of Object.entries({

        customer_token: token,

        payload: JSON.stringify(payload)

      })
    ) {

      const input =
        document.createElement("input");

      input.type = "hidden";

      input.name = name;

      input.value = value;

      form.appendChild(input);

    }

    /* =====================================================
       13. REDIRECT CUSTOMER TO LIVE PAYPAL
    ===================================================== */

    document.body.appendChild(form);

    checkoutNavigating = true;

    setCheckoutLoading(

      true,

      "Connecting to PayPal..."

    );

    form.submit();

  } catch (error) {

    /* =====================================================
       14. HANDLE CHECKOUT ERRORS
    ===================================================== */

    checkoutNavigating = false;

    console.error(
      "PAYPAL CHECKOUT ERROR",
      error.message
    );

    await showAlert(

      "error",

      "PayPal Error",

      error.message ||
        "Unable to connect to PayPal."

    );

  }
}



/* Existing COD order creation */
async function createSystemOrder(
  paymentMethod,
  expectedSignature = null
) {

  // RETRIEVE CHECKOUT ITEMS

  cart = getCheckoutItems();


  // VALIDATE CHECKOUT ITEMS

  if (!cart.length) {
    await showAlert(
      "warning",
      "No Products",
      "Your checkout is empty."
    );

    return null;
  }


  // PREVENT CHANGED ITEMS AFTER CONFIRMATION

  if (
    paymentMethod === "PayPal" &&
    (
      !expectedSignature ||
      checkoutItemSignature(cart) !== expectedSignature
    )
  ) {
    await showAlert(
      "warning",
      "Checkout Changed",
      "Your checkout items have changed. Please review them again."
    );

    loadOrderSummary();

    return null;
  }


  // VALIDATE CUSTOMER ACCOUNT

  const rawUser =
    localStorage.getItem("customerUser");

  const customerToken =
    localStorage.getItem("customerToken");

  if (!rawUser || !customerToken) {
    await showAlert(
      "warning",
      "Login Required",
      "Please login again."
    );

    return null;
  }

  const user = JSON.parse(rawUser);


  // GET CUSTOMER INFORMATION

  const fullNameInput =
    document.getElementById("fullName") ||
    document.getElementById("fullname");

  const customerName =
    fullNameInput?.value?.trim() ||
    user.full_name ||
    user.fullname ||
    user.username ||
    "";

  const customerEmail =
    document.getElementById("email")
      ?.value?.trim() ||
    user.email ||
    "";

  const customerPhone =
    document.getElementById("phone")
      ?.value?.trim() ||
    user.phone ||
    "";

  const shippingAddress =
    document.getElementById("address")
      ?.value?.trim() ||
    user.address ||
    "";


  // VALIDATE CUSTOMER NAME

  if (!customerName) {
    await showAlert(
      "warning",
      "Missing Name",
      "Please enter your full name."
    );

    return null;
  }


  // VALIDATE CUSTOMER EMAIL

  if (!customerEmail) {
    await showAlert(
      "warning",
      "Missing Email",
      "Please enter your email address."
    );

    return null;
  }


  // VALIDATE CUSTOMER PHONE

  if (!customerPhone) {
    await showAlert(
      "warning",
      "Missing Phone",
      "Please enter your phone number."
    );

    return null;
  }


  // VALIDATE SHIPPING ADDRESS

  if (!shippingAddress) {
    await showAlert(
      "warning",
      "Missing Address",
      "Please enter your shipping address."
    );

    return null;
  }


  // VALIDATE CUSTOMER ID

  if (!user.id) {
    await showAlert(
      "error",
      "Account Error",
      "Customer ID is missing. Please logout and login again."
    );

    return null;
  }


  // VALIDATE TOTAL AMOUNT

  if (!checkoutShippingQuote) {
  await showAlert(
    "warning",
    "Shipping Required",
    "Please verify your shipping information."
  );

  return null;
}

const totalAmount = calculateSubtotal() + Number(checkoutShippingQuote.delivery_fee);

  if (
    !Number.isFinite(totalAmount) ||
    totalAmount <= 0
  ) {
    await showAlert(
      "error",
      "Invalid Total",
      "The order total is invalid."
    );

    return null;
  }


  // GENERATE ORDER NUMBER

  const orderNumber = generateOrderNumber();


  /* =====================================================
     PREPARE ORDER REQUEST
  ===================================================== */

  const requestBody = {
    user_id: user.id,

    order_number: orderNumber,

    customer_name: customerName,

    customer_email: customerEmail,

    customer_phone: customerPhone,

    shipping_address: shippingAddress,

    total_amount: totalAmount,

    payment_method: paymentMethod,

    payment_status:
      paymentMethod === "PayPal"
        ? "Unpaid"
        : "Pending",

    status:
      paymentMethod === "PayPal"
        ? "Pending Payment"
        : "Preparing",

    items: cart
  };



/* =====================================================
   SEND ORDER TO SERVER
===================================================== */

try {

  const hasCustomizedItems =
    cart.some(isCustomizedCheckoutItem);


  /* =====================================================
     01. CUSTOMIZED ORDER VALIDATION
  ===================================================== */

  if (hasCustomizedItems) {

    if (paymentMethod !== "COD") {

      throw new Error(
        "Customized PayPal checkout is not yet available."
      );

    }

    if (

      cart.some(item =>
        item.source !== "studio-v2" ||
        item.is_customized !== true
      )

    ) {

      throw new Error(
        "Mixed customized and regular checkout is not yet available."
      );

    }

    const reviewIds = new Set(
      cart.map(item => item.approved_design_id)
    );

    if (cart.some(item =>
      localStorage.getItem(
        "jcnStudioPayPalAttempt_" +
        user.id + "_" + item.approved_design_id
      )
    )) {
      throw new Error(
        "Previous PayPal attempt needs review. Check My Orders."
      );
    }

    if (
      reviewIds.size !== 1 ||
      !cart[0]?.approved_design_id
    ) {

      throw new Error(
        "Please checkout one approved design at a time."
      );

    }

    const totalQuantity = cart.reduce(
      (sum, item) => sum + Number(item.quantity),
      0
    );

    if (

      !Number.isSafeInteger(totalQuantity) ||
      totalQuantity < 1

    ) {

      throw new Error(
        "Invalid order quantity."
      );

    }

    if (totalQuantity >= 10) {

      throw new Error(
        "Bulk customized orders require online downpayment."
      );

    }

  }


  /* =====================================================
     02. SELECT ORDER ENDPOINT
  ===================================================== */

  const orderEndpoint = hasCustomizedItems

    ? "/api/customer/studio-v2/orders/cod"

    : "/api/orders";

  if (!hasCustomizedItems && paymentMethod === "COD") {
    const attempt = await persistRegularCheckoutAttempt("COD", requestBody);
    requestBody.request_id = attempt.requestId;
    requestBody.order_number = attempt.orderNumber;
  }


  /* =====================================================
     03. SEND ORDER REQUEST
  ===================================================== */

  const response = await fetch(

    `${API_URL}${orderEndpoint}`,

    {

      method: "POST",

      cache: "no-store",

      headers: {

        "Content-Type": "application/json",

        "Authorization": `Bearer ${customerToken}`

      },

      body: JSON.stringify(requestBody)

    }

  );


  /* =====================================================
     04. READ SERVER RESPONSE
  ===================================================== */

  let data;

  try {

    data = await response.json();

  } catch {

    throw new Error(
      "Server returned an invalid response."
    );

  }


  /* =====================================================
     05. HANDLE SERVER ERROR
  ===================================================== */

  if (!response.ok) {

    throw new Error(

      data?.message ||
      `Request failed (${response.status})`

    );

  }


  /* =====================================================
     06. VALIDATE ORDER CREATION
  ===================================================== */

  if (!data?.success) {

    throw new Error(

      data?.message ||
      "Order could not be created."

    );

  }


  /* VERIFY CUSTOMIZED ORDER CONFIRMATION */

  if (

    hasCustomizedItems &&

    (

      !data.order?.id ||

      !data.order?.order_number

    )

  ) {

    throw new Error(

      "Customized order confirmation is incomplete. " +
      "Please check My Orders before retrying."

    );

  }


  /* =====================================================
     07. RETURN CREATED ORDER
  ===================================================== */

  return {

    ...data,

    order_number:

      data.order?.order_number ||

      data.order_number ||

      requestBody.order_number

  };

} catch (error) {

  console.error(

    "CREATE ORDER ERROR:",

    error.message

  );

  await showAlert(

    "error",

    "Order Failed",

    error.message ||
    "Cannot connect to the server."

  );

  return null;

}

}


/* =========================================================
   20. PAYPAL RETURN HANDLING

   Payment capture is handled by server.js.
   Do not capture the transaction again from checkout.
========================================================= */

async function handlePayPalReturn() {
  const params = new URLSearchParams(
    window.location.search
  );

  const payment = params.get("payment");

  const paypal = params.get("paypal");

  if (!payment && !paypal) {
    return false;
  }


  // PAYMENT CANCELLED

  if (
    payment === "cancelled" ||
    paypal === "cancelled"
  ) {
    await showAlert(
      "info",
      "Payment Cancelled",

      "You returned from PayPal. Check your existing " +
      "order before starting another payment."
    );


  // PAYMENT SUCCESS RETURN

  } else if (payment === "success") {
    await showAlert(
      "info",
      "Payment Returned",

      "Open My Orders to check your verified payment status."
    );


  // PAYMENT FAILED OR REQUIRES REVIEW

  } else {
    await showAlert(
      "warning",
      "Payment Needs Review",

      "Check My Orders and your PayPal activity. " +
      "Do not pay again until the previous transaction is verified."
    );
  }


  // OPEN CUSTOMER ORDERS

  goToOrders();

  return true;
}


/* =========================================================
   21. REMOVE PURCHASED ITEMS FROM CART

   Used after successful COD order creation.
   PayPal cleanup requires verified payment status.
========================================================= */

function removeCheckedOutItemsFromCart() {
  const session = getCheckoutSession();

  if (!session || session.source !== "cart") {
    return;
  }

  const cartKey = getCheckoutCartKey();

  if (!cartKey) return;

  const customerCart = readCheckoutStorage(
    localStorage,
    cartKey,
    []
  );

  if (!Array.isArray(customerCart)) return;

  function getItemKey(item) {
    return item.cartKey ||
      `${item.product_id || item.id}-${item.size}-${item.color}`;
  }

  const purchasedQuantities = new Map();

  cart.forEach(item => {
    const key = getItemKey(item);

    const quantity =
      Number(item.quantity || 1);

    purchasedQuantities.set(
      key,
      (purchasedQuantities.get(key) || 0) +
      quantity
    );
  });

  const remainingCart = [];

  customerCart.forEach(item => {
    const key = getItemKey(item);

    const purchased =
      purchasedQuantities.get(key) || 0;

    const quantity =
      Number(item.quantity || 1);

    const removed =
      Math.min(quantity, purchased);

    const remaining =
      quantity - removed;

    purchasedQuantities.set(
      key,
      purchased - removed
    );

    if (remaining > 0) {
      remainingCart.push({
        ...item,
        quantity: remaining
      });
    }
  });

  localStorage.setItem(
    cartKey,
    JSON.stringify(remainingCart)
  );
}

/* =========================================================
   22. CHECKOUT BUTTON LOADING
========================================================= */

function setCheckoutLoading(
  loading,
  text = "Please wait..."
) {
  const button =
    document.querySelector(".confirm-btn");

  if (!button) return;

  if (loading || checkoutNavigating) {
    button.dataset.originalText =
      button.textContent;

    button.disabled = true;

    button.textContent = text;

  } else {
    // Re-evaluate all quote, origin and bulk guards after an attempt.
    updateTotals();
  }
}


/* =========================================================
   23. MY ORDERS BUTTON
========================================================= */

function setupOrderButton() {
  const button =
    document.getElementById("goOrdersBtn");

  if (!button) return;

  button.addEventListener("click", () => {
    window.location.href =
      "customer-orders.html";
  });
}


/* =========================================================
   24. CUSTOMER LOGOUT
========================================================= */

function setupLogoutButton() {
  const logoutBtn =
    document.getElementById("logoutBtn");

  if (!logoutBtn) return;

  logoutBtn.addEventListener("click", async event => {
    event.preventDefault();

    if (checkoutSubmitting || checkoutNavigating) {
      return;
    }

    const result = await Swal.fire({
      title: "Logout?",

      text:
        "Are you sure you want to logout?",

      icon: "question",

      showCancelButton: true,

      confirmButtonText: "Logout",

      cancelButtonText: "Cancel",

      customClass: {
        popup: "jcn-popup",
        confirmButton: "jcn-confirm-btn",
        cancelButton: "jcn-cancel-btn"
      },

      buttonsStyling: false
    });

    if (!result.isConfirmed) {
      return;
    }


    // CLEAR CUSTOMER SESSION ONLY

    localStorage.removeItem("customerToken");

    localStorage.removeItem("customerUser");


    // KEEP THEME AND PAYMENT REFERENCES

    window.location.href =
      "user-login.html";
  });
}


/* =========================================================
   25. HTML SECURITY
========================================================= */

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}


/* =========================================================
   26. CUSTOMER CHECKOUT MOBILE SIDEBAR
========================================================= */

function initializeCheckoutMobileSidebar() {
  const sidebar =
    document.querySelector(".sidebar");

  const main =
    document.querySelector(".main");

  if (!sidebar || !main) {
    console.warn(
      "Checkout mobile sidebar: .sidebar or .main is missing."
    );

    return;
  }


  // PREVENT DUPLICATE INITIALIZATION

  if (
    sidebar.dataset.checkoutMenuInitialized === "true"
  ) {
    return;
  }

  sidebar.dataset.checkoutMenuInitialized = "true";


  // CREATE MOBILE TOP BAR

  let mobileBar = document.querySelector(
    ".jcn-checkout-mobile-bar"
  );

  if (!mobileBar) {
    mobileBar = document.createElement("div");

    mobileBar.className =
      "jcn-checkout-mobile-bar";

    main.prepend(mobileBar);
  }


  // CREATE MOBILE MENU BUTTON

  let menuBtn = mobileBar.querySelector(
    ".jcn-checkout-menu-toggle"
  );

  if (!menuBtn) {
    menuBtn = document.createElement("button");

    menuBtn.type = "button";

    menuBtn.className =
      "jcn-checkout-menu-toggle";

    menuBtn.innerHTML = `
      <i
        class="fa-solid fa-bars"
        aria-hidden="true">
      </i>
    `;

    mobileBar.prepend(menuBtn);
  }


  // MOBILE JCN LOGO

  if (
    !mobileBar.querySelector(
      ".jcn-checkout-mobile-logo"
    )
  ) {
    const logo = document.createElement("span");

    logo.className =
      "jcn-checkout-mobile-logo";

    logo.textContent = "J";

    mobileBar.appendChild(logo);
  }


  // MOBILE BRAND NAME

  if (
    !mobileBar.querySelector(
      ".jcn-checkout-mobile-name"
    )
  ) {
    const name = document.createElement("span");

    name.className =
      "jcn-checkout-mobile-name";

    name.textContent = "JCN Apparel";

    mobileBar.appendChild(name);
  }


  // MOBILE ACCESSIBILITY

  if (!sidebar.id) {
    sidebar.id = "jcnCheckoutSidebar";
  }

  menuBtn.setAttribute(
    "aria-controls",
    sidebar.id
  );

  menuBtn.setAttribute(
    "aria-expanded",
    "false"
  );

  menuBtn.setAttribute(
    "aria-label",
    "Open navigation menu"
  );


  // SIDEBAR CLOSE BUTTON

  let closeBtn = sidebar.querySelector(
    ".jcn-checkout-sidebar-close"
  );

  if (!closeBtn) {
    closeBtn = document.createElement("button");

    closeBtn.type = "button";

    closeBtn.className =
      "jcn-checkout-sidebar-close";

    closeBtn.setAttribute(
      "aria-label",
      "Close navigation menu"
    );

    closeBtn.innerHTML = "&times;";

    sidebar.prepend(closeBtn);
  }


  // MOBILE MENU OVERLAY

  let overlay = document.querySelector(
    ".jcn-checkout-menu-overlay"
  );

  if (!overlay) {
    overlay = document.createElement("div");

    overlay.className =
      "jcn-checkout-menu-overlay";

    document.body.appendChild(overlay);
  }

  overlay.setAttribute(
    "aria-hidden",
    "true"
  );


  // CLOSE SIDEBAR

  function closeSidebar(restoreFocus = false) {
    const wasOpen =
      document.body.classList.contains(
        "jcn-checkout-menu-open"
      );

    document.body.classList.remove(
      "jcn-checkout-menu-open"
    );

    menuBtn.setAttribute(
      "aria-expanded",
      "false"
    );

    menuBtn.setAttribute(
      "aria-label",
      "Open navigation menu"
    );

    if (
      restoreFocus &&
      wasOpen &&
      window.innerWidth <= 800
    ) {
      menuBtn.focus();
    }
  }


  // OPEN SIDEBAR

  function openSidebar() {
    if (window.innerWidth > 800) {
      return;
    }

    document.body.classList.add(
      "jcn-checkout-menu-open"
    );

    menuBtn.setAttribute(
      "aria-expanded",
      "true"
    );

    menuBtn.setAttribute(
      "aria-label",
      "Close navigation menu"
    );

    closeBtn.focus();
  }


  // MOBILE MENU TOGGLE

  menuBtn.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();

    if (
      document.body.classList.contains(
        "jcn-checkout-menu-open"
      )
    ) {
      closeSidebar();

    } else {
      openSidebar();
    }
  });


  // CLOSE BUTTON EVENT

  closeBtn.addEventListener(
    "click",
    () => closeSidebar(true)
  );


  // OVERLAY EVENT

  overlay.addEventListener(
    "click",
    () => closeSidebar()
  );


  // CLOSE WHEN SELECTING MENU LINK

  sidebar.querySelectorAll(".menu a")
    .forEach(link => {
      link.addEventListener(
        "click",
        () => closeSidebar()
      );
    });


  // ESCAPE KEY SUPPORT

  document.addEventListener("keydown", event => {
    if (
      event.key === "Escape" &&
      document.body.classList.contains(
        "jcn-checkout-menu-open"
      )
    ) {
      closeSidebar(true);
    }
  });


  // WINDOW RESIZE SUPPORT

  window.addEventListener("resize", () => {
    if (window.innerWidth > 800) {
      closeSidebar();
    }
  });
}
window.addEventListener("pageshow", event => { if (event.persisted) { checkoutSubmitting = false; checkoutNavigating = false; setCheckoutLoading(false); } });
