/* =========================================================
   JCN APPAREL PRINTING SERVICES
   CUSTOMER CHECKOUT
   LIVE PAYPAL AND CASH ON DELIVERY
========================================================= */

const API_URL =
    ["localhost", "127.0.0.1"].includes(location.hostname) &&
    location.port === "5500"
        ? window.location.origin
        : "";

let regularPayPalAuthorizedToken = null;
let regularAvailabilityRequest = 0;

function regularPayPalPaused() {
    return !regularPayPalAuthorizedToken ||
        regularPayPalAuthorizedToken !== localStorage.getItem("customerToken");
}

async function refreshRegularPayPalAvailability() {
    const request = ++regularAvailabilityRequest;
    regularPayPalAuthorizedToken = null;
    const token = localStorage.getItem("customerToken");
    if (token) {
        try {
            const response = await fetch(`${API_URL}/api/paypal/regular/capabilities`, {
                cache: "no-store",
                headers: { Authorization: `Bearer ${token}` }
            });
            const data = await response.json();
            if (request === regularAvailabilityRequest && response.ok &&
                data.success === true && data.enabled === true &&
                data.currency === "PHP" && data.payable_minor === 100 &&
                data.pricing_policy === "regular-paypal-one-peso-v1" &&
                token === localStorage.getItem("customerToken")) {
                regularPayPalAuthorizedToken = token;
            }
        } catch { /* Unavailable until server confirms readiness. */ }
    }
    if (request === regularAvailabilityRequest) updateTotals();
    return !regularPayPalPaused();
}
const JCN_REGULAR_PAYPAL_AMOUNT = 1.00;

let capstoneAuthorizedToken = null;
let studioPayPalAuthorizedToken = null;
let studioAvailabilityRequest = 0;
let checkoutSubmitting = false;
let checkoutNavigating = false;
let checkoutShippingQuote = null;
let checkoutBulkPreview = null;
let bulkPaymentMode = 'deposit';
let bulkFullPaymentAvailable = false;
let bulkReviewAvailable = false;
let bulkOrderAvailable = false;
let bulkAvailabilityToken = null;
let bulkOrderNeedsReview = false;
let checkoutShippingLoading = false;
let checkoutShippingError = "";

/* =========================================================
   CAPSTONE PAYMENT CONFIGURATION
========================================================= */

function capstoneCheckoutEnabled() {
    return false;
}

async function refreshCapstoneAvailability() {
    capstoneAuthorizedToken = null;

    if (
        location.protocol !== "http:" ||
        !["localhost", "127.0.0.1"].includes(location.hostname) ||
        location.port !== "5500"
    ) return;

    const token = localStorage.getItem("customerToken");

    if (!token) return;

    try {
        const response = await fetch(
            "/api/paypal/capstone/capabilities",
            {
                cache: "no-store",
                headers: {
                    Authorization: `Bearer ${token}`
                }
            }
        );

        const data = await response.json();

        if (
            response.ok &&
            data.success === true &&
            data.enabled === true &&
            data.test_mode === true &&
            data.amount === 1 &&
            token === localStorage.getItem("customerToken")
        ) {
            capstoneAuthorizedToken = token;
        }
    } catch {
        // Fail closed.
    }

    updateTotals();
}

/* =========================================================
   CUSTOMER STORAGE
========================================================= */

function readCheckoutStorage(storage, key, fallback = null) {
    try {
        return JSON.parse(storage.getItem(key)) ?? fallback;
    } catch {
        return fallback;
    }
}

function getCheckoutCustomer() {
    return readCheckoutStorage(localStorage, "customerUser", {});
}

function getCheckoutCartKey() {
    const user = getCheckoutCustomer();

    return user.id
        ? `customerCart_${user.id}`
        : null;
}

function getCheckoutSessionKey() {
    const user = getCheckoutCustomer();

    return user?.id
        ? `checkoutSession_${user.id}`
        : null;
}

function getCheckoutSession() {
    const user = getCheckoutCustomer();
    const key = getCheckoutSessionKey();

    if (!user?.id || !key) return null;

    const session = readCheckoutStorage(sessionStorage, key);

    if (
        !session ||
        String(session.customer_id) !== String(user.id) ||
        !Array.isArray(session.items) ||
        !session.items.length
    ) {
        return null;
    }

    return session;
}

function getCheckoutItems() {
    const session = getCheckoutSession();

    return session ? session.items : [];
}

/* =========================================================
   CUSTOMIZED CHECKOUT IDENTIFICATION
========================================================= */

function isCustomizedCheckoutItem(item) {
    if (!item || typeof item !== "object") return false;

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

let cart = getCheckoutItems();

/* =========================================================
   PAGE INITIALIZATION
========================================================= */

document.addEventListener("DOMContentLoaded", async () => {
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
    // Commercial checkout only. Historical receipts remain accessible in My Orders.
    await refreshRegularPayPalAvailability();
    if (hasUnverifiedCustomizedCheckoutItems()) await refreshStudioPayPalAvailability();
});

/* =========================================================
   SWEETALERT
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
   CUSTOMER LOGIN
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

    const params = new URLSearchParams(window.location.search);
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
   CUSTOMER INFORMATION
========================================================= */

function fillCustomerInfo() {
    const user =
        JSON.parse(localStorage.getItem("customerUser")) || {};

    const fullNameInput =
        document.getElementById("fullName") ||
        document.getElementById("fullname");

    const emailInput = document.getElementById("email");
    const phoneInput = document.getElementById("phone");
    const addressInput = document.getElementById("address");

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
   ORDER SUMMARY
========================================================= */

// Group approved Studio variants for display only. Never merge checkout records.
function jcnApprovedGroupKey(item) {
  if (!item || item.source !== "studio-v2" || item.is_customized !== true) return null;
  const id = String(item.approved_design_id || "");
  const revision = Number(item.approved_design_version);
  const product = String(item.product_id || "");
  if (!id || id !== String(item.custom_design_request_id || "") ||
      !Number.isSafeInteger(revision) || revision < 1 || !product) return null;
  return JSON.stringify([id, revision, product]);
}
function jcnDisplayGroups(items) {
  const groups = [], lookup = new Map();
  items.forEach((item, index) => {
    const key = jcnApprovedGroupKey(item);
    let group = key && lookup.get(key);
    if (!group) {
      group = { key, indexes: [] };
      groups.push(group);
      if (key) lookup.set(key, group);
    }
    group.indexes.push(index);
  });
  return groups;
}

// Keep displayed totals consistent with the verified bulk breakdown.
function checkoutAmount(value) {
    return Number(value).toLocaleString("en-PH", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
}

function loadOrderSummary() {
    const orderItems = document.getElementById("orderItems");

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

    jcnDisplayGroups(cart).forEach(group => {
        const item = cart[group.indexes[0]];
        if (group.key) {
            const quantity = group.indexes.reduce((n, i) => n + Number(cart[i].quantity || 1), 0);
            const total = group.indexes.reduce((n, i) => n + getItemPrice(cart[i]) * Number(cart[i].quantity || 1), 0);
            orderItems.innerHTML += `<div class="order-item jcn-summary-group">
                <div class="order-item-info"><strong>${escapeHtml(item.title || "Customized Garment")}</strong>
                <p>Approved design · ${quantity} ${quantity === 1 ? "piece" : "pieces"} · Ref: ${escapeHtml(String(item.approved_design_id).slice(0, 8).toUpperCase())}</p>
                ${group.indexes.map(i => { const v = cart[i], q = Number(v.quantity || 1); return `<div class="jcn-summary-variant"><span>${escapeHtml(v.color || "N/A")} · ${escapeHtml(v.size || "N/A")} × ${q}</span><strong>₱${checkoutAmount(getItemPrice(v) * q)}</strong></div>`; }).join("")}
                <div class="jcn-summary-variant jcn-summary-total"><span>Garment subtotal</span><strong>₱${checkoutAmount(total)}</strong></div></div></div>`;
            return;
        }
        const quantity = Number(item.quantity || 1);
        const price = getItemPrice(item);

        orderItems.innerHTML += `
            <div class="order-item">
                <div class="order-item-info">
                    <strong>
                        ${escapeHtml(item.title || item.name || "Product")}
                    </strong>

                    <p>
                        Size: ${escapeHtml(item.size || "N/A")}
                        &nbsp; | &nbsp;
                        Color: ${escapeHtml(item.color || "N/A")}
                        &nbsp; | &nbsp;
                        Quantity: ${quantity}
                    </p>
                </div>

                <div class="order-item-price">
                    ₱${checkoutAmount(price * quantity)}
                </div>
            </div>
        `;
    });

    updateTotals();
}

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

function calculateSubtotal() {
    return cart.reduce((total, item) => {
        const price = getItemPrice(item);
        const quantity = Number(item.quantity || 1);

        return total + price * quantity;
    }, 0);
}

/* =========================================================
   BULK CHECKOUT
========================================================= */

function isBulkCheckoutCandidate() {
    return cart
        .filter(isCustomizedCheckoutItem)
        .reduce(
            (sum, item) => sum + Number(item.quantity || 0),
            0
        ) >= 10;
}

function bulkCheckoutNotice(plan) {
    if (!plan) return "Bulk customized orders require an online downpayment. Payment is temporarily unavailable.";
    const money = n => "₱" + (Number(n) / 100).toLocaleString("en-PH", {minimumFractionDigits: 2, maximumFractionDigits: 2});
    return [
        "BULK ORDER · " + plan.quantity + " pieces",
        "Required downpayment (50%): " + money(plan.downpayment_minor),
        "Shipping payable now: " + money(plan.shipping_minor),
        "Initial payment: " + money(plan.initial_due_minor),
        "Remaining balance: " + money(plan.balance_due_minor),
        "Online payment is currently unavailable. Check My Orders before trying again."
    ].join("\n");
}
function jcnRenderBulkBreakdown(note, plan) {
    note.textContent = "";
    if (!plan) { note.textContent = bulkCheckoutNotice(null); return; }
    const heading = document.createElement("strong");
    heading.className = "jcn-bulk-heading";
    heading.textContent = `BULK PAYMENT BREAKDOWN · ${plan.quantity} pieces`;
    note.append(heading);
    const choices=document.createElement('div');
    choices.style.cssText='display:grid;gap:6px;margin:8px 0;';
    for(const [value,label] of [['deposit','50% Downpayment'],['full','Full Payment']]) {
        const line=document.createElement('label'), radio=document.createElement('input');
        radio.type='radio';radio.name='jcnBulkPaymentMode';radio.value=value;radio.checked=bulkPaymentMode===value;
        radio.disabled=checkoutSubmitting||checkoutNavigating;
        radio.addEventListener('change',()=>{if(radio.checked){bulkPaymentMode=value;updateTotals();}});
        line.style.cssText='display:flex;align-items:center;gap:8px;cursor:pointer;';line.append(radio,document.createTextNode(label));choices.append(line);
    }
    note.append(choices);
    const promo=document.createElement('p');promo.textContent='PayPal promotional payable: '+('₱'+(bulkPaymentMode==='full'?1:2).toFixed(2))+' total. Original price is retained; the difference is a promotional discount, not collected cash.';promo.style.cssText='font-size:12px;line-height:1.5;';note.append(promo);
    const rows = bulkPaymentMode==='full' ? [['Original order value',plan.total_minor],['Shipping included',plan.shipping_minor],['Original full payment',plan.total_minor],['Original remaining balance',0],['Configured PayPal charge',100]] : [["Original order value",plan.total_minor],["50% merchandise downpayment",plan.downpayment_minor],["Shipping included in initial amount",plan.shipping_minor],["Original initial amount",plan.initial_due_minor],["Original remaining balance",plan.balance_due_minor],["Configured PayPal charge for this stage",100],["Configured PayPal remaining payment",100]];
    rows.forEach(([label, minor], index) => {
        const row = document.createElement("span"), name = document.createElement("span"), amount = document.createElement("strong");
        row.className = "jcn-bulk-row" + (index === 3 ? " jcn-bulk-initial" : "");
        name.textContent = label;
        amount.textContent = "₱" + (Number(minor) / 100).toLocaleString("en-PH", {minimumFractionDigits:2,maximumFractionDigits:2});
        row.append(name, amount); note.append(row);
    });
    const message = document.createElement("span");
    message.className = "jcn-bulk-message";
    message.textContent = bulkOrderNeedsReview
        ? "Check My Orders before attempting another checkout."
        : bulkPaymentMode==='full' && !bulkFullPaymentAvailable
            ? 'Full Payment preview only. This option is not yet available for submission.'
        : bulkOrderAvailable
            ? "Order value is shown above. If the server authorizes payment, the PayPal charge is ₱1.00; the difference is not a cash receipt. Otherwise check My Orders for the order status."
            : "Online payment is currently unavailable. Check My Orders before trying again.";
    note.append(message);
}

/* =========================================================
   VERIFIED SHIPPING QUOTE
========================================================= */

async function refreshCheckoutShipping() {
    if (checkoutShippingLoading) return false;

    checkoutShippingLoading = true;
    checkoutShippingQuote = null;
    checkoutBulkPreview = null;
    bulkFullPaymentAvailable = false;
    bulkReviewAvailable = false;
    bulkOrderAvailable = false;
    bulkAvailabilityToken = null;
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

        if (!response.ok || !data.success || !data.quote) {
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
            const model = window.JCNStudioBulkPaymentView;

            if (!model) {
                throw new Error("Bulk payment preview unavailable.");
            }

            checkoutBulkPreview = model.checkout(data.preview);

            if (!checkoutBulkPreview) {
                throw new Error("Verified bulk quote required.");
            }

            if (
                (location.origin === 'https://jcn-apparel-system.vercel.app' || (location.protocol === "http:" && ["localhost", "127.0.0.1"].includes(location.hostname) && location.port === "5500"))
            ) {
                try {
                    const caps = await fetch(
                        "/api/customer/studio-v2/bulk-integration/status",
                        {
                            cache: "no-store",
                            headers: {
                                Authorization: `Bearer ${token}`
                            }
                        }
                    );

                    const c = caps.ok ? await caps.json() : null;

                    const sameSession =
                        token === localStorage.getItem("customerToken");

                    bulkOrderAvailable =
                        sameSession &&
                        c?.success === true &&
                        c.checkout_enabled === true &&
                        c.read_only === false &&
                        c.payment_enabled === false &&
                        c.actual_payments_enabled === false;

                    bulkReviewAvailable =
                        sameSession &&
                        c?.success === true &&
                        c.read_only === true &&
                        c.checkout_enabled === false &&
                        c.payment_enabled === false &&
                        c.actual_payments_enabled === false;

                    bulkFullPaymentAvailable = bulkOrderAvailable && c?.full_payment_enabled === true;
                    if (bulkOrderAvailable || bulkReviewAvailable) {
                        bulkAvailabilityToken = token;
                    }
                } catch {
                    bulkReviewAvailable = false;
                    bulkOrderAvailable = false;
                    bulkAvailabilityToken = null;
                }
            }
        }

        checkoutShippingQuote = quote;

        const addressInput = document.getElementById("address");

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

    const regularTotal =
        deliveryFee !== null
            ? subtotal + deliveryFee
            : null;

    const grandTotal = regularTotal;

    const setText = (id, value) => {
        const element = document.getElementById(id);

        if (element) {
            element.textContent = value;
        }
    };

    setText("subtotal", `₱${checkoutAmount(subtotal)}`);

    setText("shippingRegion", quote?.region || "—");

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
                ? `₱${checkoutAmount(deliveryFee)}`
                : "—"
    );

    setText(
        "grandTotal",
        grandTotal !== null
            ? `₱${checkoutAmount(grandTotal)}`
            : "—"
    );

    const notice =
        document.getElementById("checkoutShippingNotice");

    if (notice) {
        const message = checkoutShippingLoading
            ? "Verifying J&T shipping fee..."
            : checkoutShippingError;

        notice.textContent = message;

        notice.classList.toggle("hidden", !message);

        notice.classList.toggle(
            "shipping-error",
            Boolean(checkoutShippingError)
        );
    }

    const grandTotalElement =
        document.getElementById("grandTotal");

    if (grandTotalElement) {
        let note =
            document.getElementById("jcnPayPalPricingNote");

        if (!note) {
            note = document.createElement("small");
            note.id = "jcnPayPalPricingNote";

            const summaryRow = grandTotalElement.parentElement;

            (
                summaryRow &&
                typeof summaryRow.insertAdjacentElement === "function"
                    ? summaryRow
                    : grandTotalElement
            ).insertAdjacentElement("afterend", note);
        }

        note.style.display =
            isPayPal && quote ? "block" : "none";

        const bulkOrder =
            isBulkCheckoutCandidate() ||
            Boolean(checkoutBulkPreview);

        note.style.whiteSpace = bulkOrder ? "pre-line" : "";

        note.style.display =
            bulkOrder || (isPayPal && quote)
                ? "block"
                : "none";

        const customized = cart.some(isCustomizedCheckoutItem);

        note.style.whiteSpace = "pre-line";
        note.style.lineHeight = "1.8";

        note.classList.toggle("jcn-bulk-breakdown", bulkOrder);
        if (bulkOrder) {
            jcnRenderBulkBreakdown(note, checkoutBulkPreview);

        } else if (!isPayPal || !quote) {
            note.textContent = "";

        } else if (!customized) {

            if (capstoneCheckoutEnabled()) {
                note.textContent =
                    `Capstone demonstration only. Original order value: ₱${Number(grandTotal).toFixed(2)}. Live PayPal test charge: ₱1.00. No discount or commercial order settlement.`;

            } else if (regularPayPalPaused()) {
                note.textContent =
                    "Regular PayPal is temporarily unavailable. Check My Orders before starting another payment.";

            } else if (
                grandTotal !== null &&
                Number.isFinite(grandTotal) &&
                grandTotal >= JCN_REGULAR_PAYPAL_AMOUNT
            ) {
                note.textContent =
                    `PayPal promotional payable: ₱${JCN_REGULAR_PAYPAL_AMOUNT.toFixed(2)}`;

            } else {
                note.textContent =
                    "Please verify your order total.";
            }

        } else {
            note.textContent =
                studioPayPalQuote()
                    ? "PayPal promotional payable: ₱1.00"
                    : "Customized PayPal is temporarily unavailable. Check My Orders before retrying.";
        }
    }

    const confirmButton =
        document.getElementById("confirmOrderBtn");

    if (confirmButton) {
        const studioReady = isPayPal && Boolean(studioPayPalQuote());
        const bulkBlocked = (
            isBulkCheckoutCandidate() || Boolean(checkoutBulkPreview)
        );

        const customized =
            cart.some(isCustomizedCheckoutItem);

        const paypalBlocked =
            isPayPal && !bulkBlocked && (
                customized
                    ? !studioReady
                    : (
                        regularPayPalPaused() &&
                        !capstoneCheckoutEnabled()
                    )
            );

        if (!checkoutSubmitting && !checkoutNavigating) {

            if (bulkBlocked) {
                confirmButton.textContent =
                    bulkPaymentMode==='full' && !bulkFullPaymentAvailable
                        ? 'Full Payment Not Yet Enabled'
                        : bulkOrderNeedsReview
                        ? "Check My Orders"
                        : bulkOrderAvailable
                            ? "Continue to PayPal"
                            : bulkReviewAvailable
                                ? "Review Downpayment (No Payment)"
                                : "Bulk Order Unavailable";

            } else if (paypalBlocked) {
                confirmButton.textContent = "PayPal Unavailable";


            } else {
                confirmButton.textContent =
                    isPayPal
                        ? "Pay with PayPal"
                        : "Confirm Order";
            }
        }

        confirmButton.disabled =
            paypalBlocked ||
            (bulkBlocked && (
                (bulkPaymentMode==='full' && !bulkFullPaymentAvailable) ||
                bulkOrderNeedsReview ||
                bulkAvailabilityToken !== localStorage.getItem("customerToken") ||
                (!bulkReviewAvailable && !bulkOrderAvailable)
            )) ||
            checkoutSubmitting ||
            checkoutNavigating ||
            checkoutShippingLoading ||
            !quote ||
            !cart.length;
    }

    return grandTotal;
}

/* =========================================================
   ORDER NUMBER
========================================================= */

function generateOrderNumber() {
    const date = new Date();

    const year = date.getFullYear();

    const month =
        String(date.getMonth() + 1).padStart(2, "0");

    const day =
        String(date.getDate()).padStart(2, "0");

    const random =
        Math.floor(100000 + Math.random() * 900000);

    return `JCN-${year}${month}${day}-${random}`;
}

/* =========================================================
   PAYMENT METHOD SELECTION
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
            (isBulkCheckoutCandidate() || method === "PayPal") ? "PayPal" : "COD";

        paymentInput.value = selectedMethod;

        cards.forEach(card => {
            const active =
                card.dataset.method === selectedMethod;

            const bulkCod = isBulkCheckoutCandidate() && card.dataset.method === "COD";
            card.hidden = bulkCod;
            card.disabled = bulkCod;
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
            currentSession.payment_method = selectedMethod;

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
            if (checkoutSubmitting || checkoutNavigating) {
                return;
            }

            selectMethod(card.dataset.method);
        });
    });

    selectMethod(savedMethod);
}

/* =========================================================
   CHECKOUT FORM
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

// B7.13A: initiate only an owned, server-authorized, exact-amount PayPal deposit.
// Never infer payment success from an approval URL or from a failed response.
async function jcnStartBulkCheckoutPayPal(order, preview, token, customerId, paymentMode='deposit') {
    const base = '/api/customer/studio-v2/bulk-integration';
    const sameSession = () => ['http://localhost:5500','https://jcn-apparel-system.vercel.app'].includes(location.origin) &&
        token === localStorage.getItem('customerToken') &&
        String(getCheckoutCustomer().id || '') === String(customerId);
    if (!sameSession()) return false;
    const headers = {Authorization: 'Bearer ' + token};
    const response = await fetch(API_URL + base + '/summary/' + encodeURIComponent(order.id), {
        cache: 'no-store', headers
    });
    if (!response.ok || !sameSession()) return false;
    const data = await response.json();
    const s = data?.summary;
    // Compare server ledger amounts with the exact quote the customer saw.
    if (!sameSession() || data?.success !== true || data.payment_enabled !== true ||
        data.actual_payments_enabled !== true || !s || s.payment_enabled !== true ||
        s.actual_payments_enabled !== true || s.order_id !== order.id ||
        s.order_number !== order.order_number || s.order_status !== 'Pending Payment' ||
        !['Pending','Unpaid'].includes(s.payment_status) ||
        s.environment !== 'live' || s.pricing_policy !== (paymentMode==='full'?'bulk-one-peso-full-v1':'bulk-one-peso-per-stage-v1') ||
        s.custom_quantity !== preview.quantity || s.subtotal_minor !== preview.subtotal_minor ||
        s.shipping_minor !== preview.shipping_minor || s.total_minor !== preview.total_minor ||
        s.display_initial_due_minor !== (paymentMode==='full'?preview.total_minor:preview.initial_due_minor) ||
        s.display_balance_due_minor !== (paymentMode==='full'?0:preview.balance_due_minor) ||
        s.actual_initial_due_minor !== 100 || s.actual_balance_due_minor !== (paymentMode==='full'?0:100) ||
        s.actual_paid_minor !== 0 || s.color_confirmed !== true ||
        s.reservation_active !== true || s.exact_reserved !== true || s.next_stage !== 'deposit' || s.deposit_state !== 'ready' ||
        !(Date.parse(s.payment_expires_at) > Date.now())) return false;
    // One request. Unknown outcomes are recovered through My Orders, never retried here.
    setCheckoutLoading(true, 'Connecting to PayPal...');
    const start = await fetch(API_URL + base + '/deposit/start', {
        method: 'POST', cache: 'no-store',
        headers: {...headers, 'Content-Type': 'application/json'},
        body: JSON.stringify({orderId: order.id})
    });
    const result = await start.json();
    const p = result?.payment;
    if (!sameSession() || !start.ok || result?.success !== true ||
        result.payment_enabled !== true || p?.order_id !== order.id || p.stage !== 'deposit' ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(p.paypal_order_id || '') ||
        p.requires_capture_verification === true) return false;
    const url = new URL(p.approve_url);
    if (url.origin !== 'https://www.paypal.com' || url.username || url.password ||
        url.pathname !== '/checkoutnow' || url.searchParams.getAll('token').length !== 1 ||
        url.searchParams.get('token') !== p.paypal_order_id || !sameSession()) return false;
    window.location.assign(url.href);
    return true;
}

async function confirmOrder(event) {
    event.preventDefault();

    if (checkoutSubmitting || checkoutNavigating) return;

    if (isBulkCheckoutCandidate() || checkoutBulkPreview) {
        if (bulkOrderNeedsReview) {
            await showAlert(
                "warning",
                "Check My Orders",
                "A previous bulk order request needs review. Do not submit another order until its status is confirmed."
            );
            return;
        }

        if (
            (bulkPaymentMode==='full' && !bulkFullPaymentAvailable) ||
            (!bulkReviewAvailable && !bulkOrderAvailable) ||
            !checkoutBulkPreview ||
            !checkoutShippingQuote ||
            checkoutShippingLoading ||
            checkoutSubmitting ||
            checkoutNavigating
        ) {
            await showAlert(
                "info",
                "Bulk Payment",
                "Online downpayment integration is not yet available."
            );
            return;
        }

        // Freeze the operation type so a later response cannot change its meaning.
        const placeOrder = bulkOrderAvailable;
        const paymentMode = bulkPaymentMode;
        let orderRequestSent = false;
        checkoutSubmitting = true;
        setCheckoutLoading(
            true,
            placeOrder ? "Creating Bulk Order..." : "Verifying Downpayment..."
        );

        try {
            const token = localStorage.getItem("customerToken");
            const customerId = getCheckoutCustomer().id;
            const address = document.getElementById("address")?.value?.trim();
            const phone = document.getElementById("phone")?.value?.trim();
            const preview = checkoutBulkPreview;

            if (
                !token ||
                token !== bulkAvailabilityToken ||
                !customerId ||
                !address ||
                address !== checkoutShippingQuote.address ||
                !/^09[0-9]{9}$/.test(phone || "") ||
                document.getElementById("paymentMethod")?.value !== "PayPal" ||
                JSON.stringify(cart) !== JSON.stringify(getCheckoutItems())
            ) {
                throw new Error("Verify your checkout session, contact and shipping details.");
            }

            // The server recalculates the approved design and price, validates
            // ownership and handles duplicate order requests atomically.
            const payload = {
                payment_method: "PayPal",
                customer_phone: phone,
                shipping_address: address,
                total_amount: preview.total_minor / 100,
                items: cart,
                ...(placeOrder ? {bulk_payment_mode:paymentMode} : {})
            };

            orderRequestSent = placeOrder;
            const response = await fetch(
                API_URL + (placeOrder
                    ? "/api/customer/studio-v2/bulk-integration/checkout"
                    : "/api/customer/studio-v2/bulk-integration/checkout-preview"),
                {
                    method: "POST",
                    cache: "no-store",
                    headers: {
                        "Content-Type": "application/json",
                        Authorization: `Bearer ${token}`
                    },
                    body: JSON.stringify(payload)
                }
            );

            const data = await response.json();
            if (
                localStorage.getItem("customerToken") !== token ||
                getCheckoutCustomer().id !== customerId
            ) {
                throw new Error("Customer session changed. Check My Orders.");
            }

            if (placeOrder) {
                const order = data?.order;
                const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

                if (
                    !response.ok ||
                    data?.success !== true ||
                    typeof data.payment_enabled !== "boolean" ||
                    !order ||
                    !uuid.test(String(order.id || "")) ||
                    typeof order.order_number !== "string" ||
                    !order.order_number.trim() ||
                    Math.round(Number(order.total_amount) * 100) !== preview.total_minor ||
                    !["Pending Payment", "Pending", "Preparing", "Processing", "To Ship", "To Receive", "Completed"].includes(order.status)
                ) {
                    throw new Error("Order could not be confirmed. Check My Orders before retrying.");
                }

                // The order exists. Never submit another order if the payment start is uncertain.
                bulkOrderNeedsReview = true;
                checkoutNavigating = true;
                if (order.status === 'Pending Payment') {
                    if (await jcnStartBulkCheckoutPayPal(order, preview, token, customerId, paymentMode)) return;
                }
                setCheckoutLoading(true, "Opening My Orders...");
                await showAlert(
                    "info",
                    "Order Recorded",
                    "Order #" + order.order_number +
                    " is recorded. Check My Orders for payment availability or an existing PayPal payment. Do not create a duplicate order."
                );
                window.location.href = "customer-orders.html";
                return;
            }

            const r = data?.preview;
            if (
                !response.ok ||
                data?.success !== true ||
                !r ||
                r.read_only !== true ||
                r.checkout_enabled !== false ||
                r.payment_enabled !== false ||
                r.actual_payments_enabled !== false ||
                [
                    "quantity",
                    "total_minor",
                    "initial_due_minor",
                    "balance_due_minor",
                    "subtotal_minor",
                    "shipping_minor"
                ].some(k => r[k] !== preview[k])
            ) {
                throw new Error("Verified quote changed or is unavailable. Refresh checkout.");
            }

            await showAlert(
                "info",
                "Verified Downpayment Review",
                `Initial payment: PHP ${(r.initial_due_minor / 100).toFixed(2)}. Remaining balance: PHP ${(r.balance_due_minor / 100).toFixed(2)}. No order was placed and no payment was made.`
            );
        } catch (error) {
            if (orderRequestSent) {
                // An unknown response does not establish that checkout failed.
                // Hold further submissions on this page and direct the customer
                // to their existing order records instead of retrying blindly.
                bulkOrderNeedsReview = true;
                checkoutNavigating = true;
                setCheckoutLoading(true, "Opening My Orders...");
                await showAlert(
                    "warning",
                    "Bulk Order Requires Review",
                    "The order or payment outcome could not be confirmed. Check My Orders before retrying. Do not pay twice or submit another order."
                );
                window.location.href = "customer-orders.html";
            } else {
                await showAlert(
                    "error",
                    placeOrder ? "Bulk Checkout Unavailable" : "Bulk Review Failed",
                    error.message || "Unable to verify your checkout."
                );
            }
        } finally {
            if (!checkoutNavigating) {
                checkoutSubmitting = false;
                setCheckoutLoading(false);
                updateTotals();
            }
        }
        return;
    }

    if (checkoutSubmitting || checkoutNavigating) {
        return;
    }

    const selectedPayment =
        document.getElementById("paymentMethod")?.value;

    const priorAttempt =
        getCheckoutSession()?.regularCheckoutAttempt;

    if (
        priorAttempt &&
        priorAttempt.method !== selectedPayment
    ) {
        await showAlert(
            "warning",
            "Previous Checkout Attempt",
            "A previous checkout attempt needs review. Check My Orders before starting a different purchase."
        );

        return;
    }

    if (selectedPayment === "PayPal") {

        const customized =
            cart.some(isCustomizedCheckoutItem);

        if (customized && !studioPayPalQuote()) {
            await showAlert(
                "warning",
                "PayPal Unavailable",
                "Customized PayPal is temporarily unavailable. Please check My Orders before starting another payment."
            );

            return;
        }

        if (
            !customized &&
            regularPayPalPaused() &&
            !capstoneCheckoutEnabled()
        ) {
            await showAlert(
                "info",
                "PayPal Unavailable",
                "Regular PayPal is temporarily unavailable. Check My Orders before starting another payment."
            );

            return;
        }
    }

    checkoutSubmitting = true;

    setCheckoutLoading(true, "Verifying Order...");

    try {
        const previousQuote = checkoutShippingQuote;

        const verified = await refreshCheckoutShipping();

        if (!verified) {
            await showAlert(
                "error",
                "Shipping Verification Failed",
                checkoutShippingError ||
                    "Unable to verify your order."
            );

            return;
        }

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
   CASH ON DELIVERY
========================================================= */

async function createCODOrder() {

    const result = await Swal.fire({
        title: "Confirm Order",
        text: "Do you want to place this Cash on Delivery order?",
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

    setCheckoutLoading(true, "Creating Order...");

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
                <p>Your COD order has been placed.</p>
                <p>Order Number:</p>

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

        window.location.href = "customer-orders.html";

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
   PAYPAL ATTEMPT STORAGE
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

function goToOrders() {
    checkoutNavigating = true;

    setCheckoutLoading(true, "Opening My Orders...");

    window.location.replace("customer-orders.html");
}

/* =========================================================
   CHECKOUT ITEM SIGNATURE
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
   DUPLICATE CHECKOUT PROTECTION
========================================================= */

async function persistRegularCheckoutAttempt(
    method,
    payload,
    preferredId = null,
    capstone = false
) {
    const key = getCheckoutSessionKey();
    const session = getCheckoutSession();

    if (
        !key ||
        !session ||
        !["COD", "PayPal"].includes(method)
    ) {
        throw new Error(
            "Checkout session expired. Please review your cart."
        );
    }

    const items = payload.items.map(item => ({
        product_id: String(
            item.product_id || item.id || ""
        ).toLowerCase(),

        size: String(item.size || ""),
        color: String(item.color || ""),
        quantity: Number(item.quantity)
    }));

    const total =
        Math.round(Number(payload.total_amount) * 100);

    const identity = JSON.stringify({
        items,
        phone: String(payload.customer_phone || "").trim(),
        address: String(payload.shipping_address || "").trim(),
        total,
        method,
        ...(capstone ? {
            mode: "capstone-live-test"
        } : {})
    });

    const originalSession = JSON.stringify(session);

    const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(identity)
    );

    const fingerprint = Array.from(
        new Uint8Array(digest),
        byte => byte.toString(16).padStart(2, "0")
    ).join("");

    if (
        getCheckoutSessionKey() !== key ||
        JSON.stringify(getCheckoutSession()) !== originalSession
    ) {
        throw new Error(
            "Checkout changed. Please review your cart."
        );
    }

    const uuid =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    const existing = session.regularCheckoutAttempt;

    if (existing) {

        if (
            existing.method !== method ||
            Boolean(existing.capstone) !== capstone ||
            existing.fingerprint !== fingerprint ||
            !uuid.test(existing.requestId || "") ||
            (
                method === "COD" &&
                !/^JCN-\d{8}-\d{6}$/.test(
                    existing.orderNumber || ""
                )
            )
        ) {
            throw new Error(
                "A previous checkout attempt needs review. Check My Orders before starting a different purchase."
            );
        }

        return existing;
    }

    const attempt = {
        method,
        ...(capstone ? { capstone: true } : {}),
        fingerprint,
        requestId:
            uuid.test(preferredId || "")
                ? preferredId
                : crypto.randomUUID(),

        ...(method === "COD"
            ? { orderNumber: generateOrderNumber() }
            : {})
    };

    session.regularCheckoutAttempt = attempt;

    sessionStorage.setItem(
        key,
        JSON.stringify(session)
    );

    return attempt;
}

/* =========================================================
   STUDIO V2 CUSTOMIZED PAYPAL

   CANONICAL PAYMENT ORIGINS:
   http://localhost:5500
========================================================= */

function studioPayPalEnabled() {
    return  ["http://localhost:5500","https://jcn-apparel-system.vercel.app"].includes(location.origin) &&
        Boolean(studioPayPalAuthorizedToken) &&
        studioPayPalAuthorizedToken === localStorage.getItem("customerToken");
}

async function refreshStudioPayPalAvailability() {
    const request = ++studioAvailabilityRequest;
    studioPayPalAuthorizedToken = null;
    const token = localStorage.getItem("customerToken");
    if ( ["http://localhost:5500","https://jcn-apparel-system.vercel.app"].includes(location.origin) && token) {
        try {
            const response = await fetch("/api/paypal/studio-v2/capabilities", {
                cache: "no-store", headers: { Authorization: `Bearer ${token}` }
            });
            const data = await response.json();
            if (request === studioAvailabilityRequest && response.ok &&
                data.success === true && data.enabled === true && data.currency === "PHP" &&
                data.pricing_policy === "studio-v2-paypal-one-peso-v1" && data.actual_amount === "1.00" && data.min_quantity === 1 &&
                data.max_quantity === 9 && data.bulk_enabled === false &&
                token === localStorage.getItem("customerToken")) {
                studioPayPalAuthorizedToken = token;
            }
        } catch { /* Fail closed. */ }
    }
    if (request === studioAvailabilityRequest) updateTotals();
    return studioPayPalEnabled();
}

function studioPayPalQuote() {
    if (!studioPayPalEnabled() || !checkoutShippingQuote || checkoutShippingLoading ||
        checkoutBulkPreview || !cart.length || cart.some(item =>
            item.source !== "studio-v2" || item.is_customized !== true)) return null;
    const quantity = cart.reduce((sum, item) => sum + Number(item.quantity), 0);
    const subtotal_minor = cart.reduce((sum, item) => {
        const qty = Number(item.quantity);
        const price = getItemPrice(item);
        if (!Number.isSafeInteger(qty) || qty < 1 || !Number.isFinite(price) || price <= 0) return NaN;
        return sum + Math.round(price * 100) * qty;
    }, 0);
    const shipping_minor = Math.round(Number(checkoutShippingQuote.delivery_fee) * 100);
    const total_minor = subtotal_minor + shipping_minor;
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 9 ||
        !Number.isSafeInteger(subtotal_minor) || subtotal_minor <= 0 ||
        !Number.isSafeInteger(shipping_minor) || shipping_minor < 0 ||
        !Number.isSafeInteger(total_minor) || total_minor < 100) return null;
    return { quantity, subtotal_minor, shipping_minor, total_minor };
}

/* =========================================================
   CREATE CUSTOMIZED PAYPAL CHECKOUT
========================================================= */

async function createCustomizedPayPalCheckout(token, user) {

    if (!(await refreshStudioPayPalAvailability()) || localStorage.getItem("customerToken") !== token) {
        throw new Error("Customized PayPal is unavailable. Check My Orders before retrying.");
    }
    const studioQuote = studioPayPalQuote();
    if (!studioQuote) {
        throw new Error("Review your approved design and shipping quote.");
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

    const version =
        Number(cart[0].approved_design_version);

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

    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 9 || quantity !== studioQuote.quantity) {
        throw new Error("Select 1 to 9 approved customized pieces.");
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

    const total = studioQuote.total_minor / 100;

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

    const sessionSnapshot = JSON.stringify(session);

    const quoteSnapshot =
        JSON.stringify(checkoutShippingQuote);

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
        (previous.mode !== "studio-v2-paypal-one-peso-v1" || previous.fingerprint !== fingerprint)
    ) {
        throw new Error(
            "Previous payment attempt needs review. Check My Orders."
        );
    }

    // The checkout shows the full total; PayPal presents the final approval.
    if (
        !studioPayPalEnabled() ||
        JSON.stringify(studioPayPalQuote()) !== JSON.stringify(studioQuote) ||
        JSON.stringify(cart) !== JSON.stringify(session.items) ||
        JSON.stringify(getCheckoutItems()) !== JSON.stringify(session.items) ||
        localStorage.getItem("customerToken") !== token ||
        getCheckoutCustomer().id !== user.id ||
        JSON.stringify(getCheckoutSession()) !== sessionSnapshot ||
        JSON.stringify(checkoutShippingQuote) !== quoteSnapshot ||
        localStorage.getItem(key) !== raw ||
        (
            document.getElementById("paymentMethod")?.value ||
            "PayPal"
        ) !== "PayPal" ||
        (
            document.getElementById("address")?.value ||
            user.address ||
            ""
        ).trim() !== address ||
        (
            document.getElementById("phone")?.value ||
            user.phone ||
            ""
        ).trim() !== phone
    ) {
        throw new Error(
            "Checkout session changed. Review your cart."
        );
    }

    localStorage.setItem(
        key,
        JSON.stringify({
            fingerprint,
            mode: "studio-v2-paypal-one-peso-v1",
            reviewId,
            version,
            requestId: reviewId,
            ...(previous?.orderId ? { orderId: previous.orderId } : {})
        })
    );

    // Persist the exact purchased items for cleanup only after server-verified capture.
    if (session.source === "cart") {
        const snapshotKey = `jcnPayPalCart_${user.id}_${reviewId}`;
        const snapshot = { customer_id: user.id, request_id: reviewId, source: "cart", items };
        const existing = localStorage.getItem(snapshotKey);
        if (existing) {
            const old = JSON.parse(existing);
            if (String(old.customer_id) !== String(user.id) || old.request_id !== reviewId ||
                old.source !== "cart" || JSON.stringify(old.items) !== JSON.stringify(items)) {
                throw new Error("Previous cart snapshot requires review. Check My Orders.");
            }
        } else {
            localStorage.setItem(snapshotKey, JSON.stringify(snapshot));
        }
    }
    const response = await fetch(API_URL + "/api/paypal/studio-v2/checkout", {
        method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify(payload)
    });
    const data = await response.json();
    const validRef = /^[A-Za-z0-9_-]{1,64}$/;
    if (!response.ok || data.success !== true || data.is_capstone_test === true ||
        !uuid.test(String(data.order_id || "")) ||
        (previous?.orderId && previous.orderId !== data.order_id) ||
        !validRef.test(String(data.paypal_order_id || "")) ||
        String(data.actual_amount) !== "1.00") {
        throw new Error("Payment could not be confirmed. Check My Orders before retrying.");
    }
    if (localStorage.getItem("customerToken") !== token || getCheckoutCustomer().id !== user.id) {
        throw new Error("Customer session changed. Check My Orders.");
    }
    localStorage.setItem(key, JSON.stringify({ fingerprint, mode: "studio-v2-paypal-one-peso-v1",
        reviewId, version, requestId: reviewId, orderId: data.order_id }));
    let destination;
    if (data.requires_capture_verification === true) {
        destination = "/customer/html/customer-orders.html?" + new URLSearchParams({
            studio_paypal: "returned", order_id: data.order_id, paypal_order_id: data.paypal_order_id
        });
    } else {
        const url = new URL(data.approve_url);
        if (!["https://www.paypal.com", "https://paypal.com"].includes(url.origin) ||
            url.username || url.password || url.searchParams.get("token") !== data.paypal_order_id) {
            throw new Error("Invalid PayPal approval URL. Check My Orders.");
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

        const token =
            localStorage.getItem("customerToken");

        const user = JSON.parse(
            localStorage.getItem("customerUser") || "null"
        );

        if (!token || !user?.id) {
            throw new Error("Please sign in again.");
        }

        /* Customized PayPal has its own route. */

        if (cart.some(isCustomizedCheckoutItem)) {

            return await createCustomizedPayPalCheckout(
                token,
                user
            );
        }

        const priorAttempt =
            getCheckoutSession()?.regularCheckoutAttempt;

        if (
            priorAttempt &&
            priorAttempt.method !== "PayPal"
        ) {
            throw new Error(
                "A previous checkout attempt needs review. Check My Orders before starting a different purchase."
            );
        }

        const capstone = capstoneCheckoutEnabled();

        if (!capstone && !(await refreshRegularPayPalAvailability())) {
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

        const checkoutSession = getCheckoutSession();

        const signature = checkoutItemSignature(cart);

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

        const cartSnapshot = JSON.stringify(cart);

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

        if (address !== checkoutShippingQuote.address) {
            throw new Error(
                "Shipping address changed. Please verify your delivery fee."
            );
        }

        const subtotal = calculateSubtotal();

        const deliveryFee =
            Number(checkoutShippingQuote.delivery_fee);

        const originalTotal =
            Math.round((subtotal + deliveryFee) * 100) / 100;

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
            throw new Error("Invalid checkout total.");
        }

        // Regular PayPal: the checkout summary states the actual charge.
        // PayPal itself presents the final merchant/amount approval screen.
        // Keep the historical capstone confirmation if that mode is ever restored.
        if (capstone) {
            const confirmation = await Swal.fire({
                title: "Live ₱1 Capstone Test?",
                icon: "question",
                text: `Original order value: ₱${originalTotal.toFixed(2)}. Live test charge: ₱1.00. Demonstration receipt only; no commercial settlement, stock reservation or fulfillment.`,
                showCancelButton: true,
                confirmButtonText: "Continue to PayPal",
                cancelButtonText: "Cancel",
                customClass: {
                    popup: "jcn-popup",
                    title: "jcn-title",
                    confirmButton: "jcn-confirm-btn",
                    cancelButton: "jcn-cancel-btn"
                },
                buttonsStyling: false
            });
            if (!confirmation.isConfirmed) return;
        }

        /* ================================================
           CHECKOUT SESSION VALIDATION
        ================================================ */

        function verifyCheckoutUnchanged() {

            const currentUser = getCheckoutCustomer();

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
                localStorage.getItem("customerToken") !== token ||

                String(currentUser?.id) !== String(user.id) ||

                JSON.stringify(cart) !== cartSnapshot ||

                JSON.stringify(getCheckoutItems()) !== cartSnapshot ||

                JSON.stringify(checkoutShippingQuote) !== quoteSnapshot ||

                currentAddress !== address ||

                currentPhone !== phone ||

                document.getElementById("paymentMethod")?.value !==
                    "PayPal" ||

                checkoutShippingLoading ||

                (
                    capstone
                        ? !capstoneCheckoutEnabled()
                        : regularPayPalPaused()
                )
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

        /* ================================================
           PAYMENT PAYLOAD
        ================================================ */

        const payload = {
            shipping_address: address,
            customer_phone: phone,
            items: JSON.parse(cartSnapshot),
            total_amount: originalTotal
        };

        const key = capstone
            ? `jcnCapstonePayPal_${user.id}`
            : `jcnDirectPayPal_${user.id}`;

        const fingerprint = JSON.stringify(payload);

        const saved = readCheckoutStorage(
            sessionStorage,
            key
        );

        const attempt = await persistRegularCheckoutAttempt(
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

        const currentSession = getCheckoutSession();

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

        payload.request_id = previous.requestId;

        /* ================================================
           SAVE CART SNAPSHOT
        ================================================ */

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

                        size: item.size,
                        color: item.color,

                        quantity:
                            Number(item.quantity || 1)
                    })),

                    created_at: new Date().toISOString()
                };

                localStorage.setItem(
                    snapshotKey,
                    JSON.stringify(snapshot)
                );
            }
        }

        /* ================================================
           PAYPAL FORM SUBMISSION
        ================================================ */

        const form = document.createElement("form");

        form.method = "POST";

        form.action = capstone
            ? "/api/paypal/capstone/checkout"
            : `${API_URL}/api/paypal/checkout`;

        form.hidden = true;

        for (
            const [name, value] of Object.entries({
                customer_token: token,
                payload: JSON.stringify(payload)
            })
        ) {
            const input = document.createElement("input");

            input.type = "hidden";
            input.name = name;
            input.value = value;

            form.appendChild(input);
        }

        document.body.appendChild(form);

        checkoutNavigating = true;

        setCheckoutLoading(
            true,
            "Connecting to PayPal..."
        );

        form.submit();

    } catch (error) {

        checkoutNavigating = false;

        console.error(
            "PAYPAL CHECKOUT ERROR",
            error.message
        );

        await showAlert(
            "error",
            "PayPal Error",
            error.message || "Unable to connect to PayPal."
        );
    }
}

/* =========================================================
   CREATE SYSTEM ORDER
========================================================= */

async function createSystemOrder(
    paymentMethod,
    expectedSignature = null
) {
    cart = getCheckoutItems();

    if (!cart.length) {
        await showAlert(
            "warning",
            "No Products",
            "Your checkout is empty."
        );

        return null;
    }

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
        document.getElementById("email")?.value?.trim() ||
        user.email ||
        "";

    const customerPhone =
        document.getElementById("phone")?.value?.trim() ||
        user.phone ||
        "";

    const shippingAddress =
        document.getElementById("address")?.value?.trim() ||
        user.address ||
        "";

    if (!customerName) {
        await showAlert(
            "warning",
            "Missing Name",
            "Please enter your full name."
        );

        return null;
    }

    if (!customerEmail) {
        await showAlert(
            "warning",
            "Missing Email",
            "Please enter your email address."
        );

        return null;
    }

    if (!customerPhone) {
        await showAlert(
            "warning",
            "Missing Phone",
            "Please enter your phone number."
        );

        return null;
    }

    if (!shippingAddress) {
        await showAlert(
            "warning",
            "Missing Address",
            "Please enter your shipping address."
        );

        return null;
    }

    if (!user.id) {
        await showAlert(
            "error",
            "Account Error",
            "Customer ID is missing. Please logout and login again."
        );

        return null;
    }

    if (!checkoutShippingQuote) {
        await showAlert(
            "warning",
            "Shipping Required",
            "Please verify your shipping information."
        );

        return null;
    }

    const totalAmount =
        calculateSubtotal() +
        Number(checkoutShippingQuote.delivery_fee);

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

    const orderNumber = generateOrderNumber();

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

    try {

        const hasCustomizedItems =
            cart.some(isCustomizedCheckoutItem);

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

            if (
                cart.some(item =>
                    localStorage.getItem(
                        "jcnStudioPayPalAttempt_" +
                        user.id + "_" +
                        item.approved_design_id
                    )
                )
            ) {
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
                (sum, item) =>
                    sum + Number(item.quantity),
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

        const orderEndpoint = hasCustomizedItems
            ? "/api/customer/studio-v2/orders/cod"
            : "/api/orders";

        if (
            !hasCustomizedItems &&
            paymentMethod === "COD"
        ) {

            const attempt =
                await persistRegularCheckoutAttempt(
                    "COD",
                    requestBody
                );

            requestBody.request_id = attempt.requestId;

            requestBody.order_number = attempt.orderNumber;
        }

        const response = await fetch(
            `${API_URL}${orderEndpoint}`,
            {
                method: "POST",

                cache: "no-store",

                headers: {
                    "Content-Type": "application/json",

                    "Authorization":
                        `Bearer ${customerToken}`
                },

                body: JSON.stringify(requestBody)
            }
        );

        let data;

        try {
            data = await response.json();

        } catch {
            throw new Error(
                "Server returned an invalid response."
            );
        }

        if (!response.ok) {
            throw new Error(
                data?.message ||
                `Request failed (${response.status})`
            );
        }

        if (!data?.success) {
            throw new Error(
                data?.message ||
                "Order could not be created."
            );
        }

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
            error.message || "Cannot connect to the server."
        );

        return null;
    }
}

/* =========================================================
   PAYPAL BROWSER RETURN
========================================================= */

async function handlePayPalReturn() {

    const params =
        new URLSearchParams(window.location.search);

    const payment = params.get("payment");

    const paypal = params.get("paypal");

    if (!payment && !paypal) {
        return false;
    }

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

    } else if (payment === "success") {

        await showAlert(
            "info",
            "Payment Returned",
            "Open My Orders to check your verified payment status."
        );

    } else {

        await showAlert(
            "warning",
            "Payment Needs Review",
            "Check My Orders and your PayPal activity. " +
            "Do not pay again until the previous transaction is verified."
        );
    }

    goToOrders();

    return true;
}

/* =========================================================
   REMOVE CONFIRMED CART ITEMS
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

        const quantity = Number(item.quantity || 1);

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

        const remaining = quantity - removed;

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
   CHECKOUT LOADING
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

        updateTotals();
    }
}

/* =========================================================
   MY ORDERS BUTTON
========================================================= */

function setupOrderButton() {

    const button =
        document.getElementById("goOrdersBtn");

    if (!button) return;

    button.addEventListener("click", () => {

        window.location.href = "customer-orders.html";
    });
}

/* =========================================================
   LOGOUT
========================================================= */

function setupLogoutButton() {

    const logoutBtn =
        document.getElementById("logoutBtn");

    if (!logoutBtn) return;

    logoutBtn.addEventListener(
        "click",
        async event => {

            event.preventDefault();

            if (
                checkoutSubmitting ||
                checkoutNavigating
            ) {
                return;
            }

            const result = await Swal.fire({

                title: "Logout?",

                text: "Are you sure you want to logout?",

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

            if (!result.isConfirmed) return;

            localStorage.removeItem("customerToken");

            localStorage.removeItem("customerUser");

            window.location.href = "user-login.html";
        }
    );
}

/* =========================================================
   HTML ESCAPING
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
   MOBILE SIDEBAR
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

    if (
        sidebar.dataset.checkoutMenuInitialized === "true"
    ) {
        return;
    }

    sidebar.dataset.checkoutMenuInitialized = "true";

    let mobileBar =
        document.querySelector(".jcn-checkout-mobile-bar");

    if (!mobileBar) {

        mobileBar = document.createElement("div");

        mobileBar.className = "jcn-checkout-mobile-bar";

        main.prepend(mobileBar);
    }

    let menuBtn =
        mobileBar.querySelector(".jcn-checkout-menu-toggle");

    if (!menuBtn) {

        menuBtn = document.createElement("button");

        menuBtn.type = "button";

        menuBtn.className = "jcn-checkout-menu-toggle";

        menuBtn.innerHTML = `
            <i
                class="fa-solid fa-bars"
                aria-hidden="true">
            </i>
        `;

        mobileBar.prepend(menuBtn);
    }

    if (
        !mobileBar.querySelector(
            ".jcn-checkout-mobile-logo"
        )
    ) {

        const logo = document.createElement("span");

        logo.className = "jcn-checkout-mobile-logo";

        logo.textContent = "J";

        mobileBar.appendChild(logo);
    }

    if (
        !mobileBar.querySelector(
            ".jcn-checkout-mobile-name"
        )
    ) {

        const name = document.createElement("span");

        name.className = "jcn-checkout-mobile-name";

        name.textContent = "JCN Apparel";

        mobileBar.appendChild(name);
    }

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

    let closeBtn = sidebar.querySelector(
        ".jcn-checkout-sidebar-close"
    );

    if (!closeBtn) {

        closeBtn = document.createElement("button");

        closeBtn.type = "button";

        closeBtn.className = "jcn-checkout-sidebar-close";

        closeBtn.setAttribute(
            "aria-label",
            "Close navigation menu"
        );

        closeBtn.innerHTML = "&times;";

        sidebar.prepend(closeBtn);
    }

    let overlay = document.querySelector(
        ".jcn-checkout-menu-overlay"
    );

    if (!overlay) {

        overlay = document.createElement("div");

        overlay.className = "jcn-checkout-menu-overlay";

        document.body.appendChild(overlay);
    }

    overlay.setAttribute(
        "aria-hidden",
        "true"
    );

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

    function openSidebar() {

        if (window.innerWidth > 800) return;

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

    closeBtn.addEventListener(
        "click",
        () => closeSidebar(true)
    );

    overlay.addEventListener(
        "click",
        () => closeSidebar()
    );

    sidebar.querySelectorAll(".menu a")
        .forEach(link => {

            link.addEventListener(
                "click",
                () => closeSidebar()
            );
        });

    document.addEventListener(
        "keydown",
        event => {

            if (
                event.key === "Escape" &&
                document.body.classList.contains(
                    "jcn-checkout-menu-open"
                )
            ) {
                closeSidebar(true);
            }
        }
    );

    window.addEventListener("resize", () => {

        if (window.innerWidth > 800) {
            closeSidebar();
        }
    });
}

/* =========================================================
   RESET CHECKOUT WHEN RETURNING THROUGH BROWSER HISTORY
========================================================= */

window.addEventListener("pageshow", event => {

    if (event.persisted) {

        checkoutSubmitting = false;

        checkoutNavigating = false;
        studioPayPalAuthorizedToken = null;
        if (isBulkCheckoutCandidate() || checkoutBulkPreview) {
            bulkOrderAvailable = false;
            bulkReviewAvailable = false;
            bulkAvailabilityToken = null;
            void refreshCheckoutShipping();
        }
        setCheckoutLoading(false);
        refreshRegularPayPalAvailability();
        if (hasUnverifiedCustomizedCheckoutItems()) refreshStudioPayPalAvailability();
    }
});