
/* ============================================
   API CONFIGURATION — LOCAL AND VERCEL
============================================ */

const API_URL =
  ["localhost", "127.0.0.1"].includes(window.location.hostname) &&
  window.location.port === "5500"
    ? (window.location.origin + "")
    : "";

let allOrders = [];
let myOrders = [];
let currentFilter = "All";
let selectedOrderId = null;
let trackingRequestId = 0;
let paymentBusy = false;
let bulkLedgerRequestId = 0;

/* ============================================
   PAGE INITIALIZATION
============================================ */

document.addEventListener("DOMContentLoaded", async () => {
  if (!checkLogin()) return;

  setupTabs();
  setupOrderEvents();

  await loadOrders();
  await handlePaymentReturn();
});

/* ============================================
   CHECK CUSTOMER LOGIN
============================================ */

function checkLogin() {
  const token = localStorage.getItem("customerToken");
  const user = localStorage.getItem("customerUser");

  if (!token || !user) {
    Swal.fire({
      icon: "warning",
      title: "Login Required",
      text: "Please login to view your orders.",
      confirmButtonText: "Login",
      customClass: {
        popup: "jcn-popup",
        confirmButton: "jcn-confirm-btn"
      },
      buttonsStyling: false
    }).then(() => {
      window.location.href = "user-login.html";
    });

    return false;
  }

  try {
    const customer = JSON.parse(user);

    if (!customer.id) {
      throw new Error("Customer ID missing");
    }

    return true;
  } catch (error) {
    Swal.fire({
      icon: "error",
      title: "Invalid Session",
      text: "Please login again."
    }).then(() => {
      window.location.href = "user-login.html";
    });

    return false;
  }
}

/* ============================================
   SETUP STATUS TABS
============================================ */

function setupTabs() {

    const pendingTab = document.querySelector(
        '.tab-btn[data-filter="Pending"]'
    );

    if (
        pendingTab &&
        !document.querySelector(
            '.tab-btn[data-filter="PendingVerification"]'
        )
    ) {

        const verificationTab =
            pendingTab.cloneNode(false);

        verificationTab.removeAttribute("id");

        verificationTab.classList.remove("active");

        verificationTab.dataset.filter =
            "PendingVerification";

        verificationTab.textContent =
            "Pending Verification (0)";

        pendingTab.after(verificationTab);
    }

  document.querySelectorAll(".tab-btn").forEach(button => {
    button.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach(tab => {
        tab.classList.remove("active");
      });

      button.classList.add("active");

      currentFilter = button.dataset.filter || "All";

      selectedOrderId = null;
      trackingRequestId++;

      displayOrders();
      showEmptyDetails();
    });
  });
}

/* ============================================
   SETUP ORDER EVENTS
============================================ */

function setupOrderEvents() {
  const ordersList = document.getElementById("ordersList");
  const details = document.getElementById("orderDetails");

  if (ordersList) {
    ordersList.addEventListener("click", event => {
      const card = event.target.closest(".order-card");

      if (!card) return;

      const orderId = card.dataset.orderId;

      if (orderId) {
        selectOrder(orderId);
      }
    });
  }

  if (details) {
    details.addEventListener("click", event => {
      const button = event.target.closest("button");

      if (!button) return;

      const action = button.dataset.action;
      const orderId = selectedOrderId;

      if (action === "refresh-tracking") {
        const order = getSelectedOrder();

        if (order) {
          loadLatestJntUpdate(order);
        }
      }

      if (action === "toggle-history") {
        toggleJntHistory();
      }

      if (!orderId) return;

      if (action === "rate-product") {

        const order=getSelectedOrder();

        if(!order || button.disabled) return;

        button.disabled=true;

        window.JCNProductReviewUI.open(
            order,API_URL
        ).catch(error=>{
            showError(error.message);
        }).finally(()=>{
            button.disabled=false;
        });

        return;
      }

      if (action === "cancel") {
        cancelOrder(orderId);
      }

      if (action === "complete") {
        completeOrder(orderId);
      }

      if (action === "verify-payment") {
        verifyExistingPayment(orderId);
      }

      if (action === "pay") {
        continueToPay(orderId);
      }
    });
  }
}

/* ============================================
   GET CURRENT CUSTOMER
============================================ */

function getCurrentCustomer() {
  try {
    return JSON.parse(
      localStorage.getItem("customerUser") || "{}"
    );
  } catch {
    return {};
  }
}

/* ============================================
   LOAD CUSTOMER ORDERS
============================================ */

async function loadOrders() {
  const ordersList = document.getElementById("ordersList");
  const customer = getCurrentCustomer();

  if (!ordersList) return;

  if (!customer.id) {
    ordersList.innerHTML = `
      <p class="empty">
        Customer information is missing.
      </p>
    `;
    return;
  }

  ordersList.innerHTML = `
    <p class="empty">
      <i class="fa-solid fa-spinner fa-spin"></i>
      Loading orders...
    </p>
  `;

  try {
    const response = await fetch(
      `${API_URL}/api/customer/orders/${encodeURIComponent(customer.id)}`,
      {
        cache: "no-store",
        headers: {
          Authorization: `Bearer ${localStorage.getItem("customerToken")}`
        }
      }
    );

    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(
        data.message || "Unable to load customer orders."
      );
    }

    allOrders = (data.orders || [])
  .filter(order => {
    return String(order.user_id) === String(customer.id);
  })
  .sort((a, b) => {
    return new Date(b.created_at) - new Date(a.created_at);
  });


    // JCN CAPSTONE TEST ORDER HISTORY

    if (
        ["localhost", "127.0.0.1"]
            .includes(window.location.hostname) &&
        ["5000", "5500"].includes(window.location.port)
    ) {

        try {

            const testResponse = await fetch(

                `${API_URL}/api/paypal/capstone/orders`,

                {

                    cache: "no-store",

                    headers: {

                        Authorization:
                            "Bearer " +
                            localStorage.getItem(
                                "customerToken"
                            )
                    }
                }
            );

            if (testResponse.ok) {

                const testData =
                    await testResponse.json();

                const seen = new Set(
                    allOrders.map(order =>
                        String(order.id)
                    )
                );

                for (
                    const order of
                    (testData.orders || [])
                ) {

                    if (
                        order.is_capstone_test === true &&
                        String(order.user_id) ===
                            String(customer.id) &&
                        !seen.has(String(order.id))
                    ) {

                        allOrders.push(order);

                        seen.add(String(order.id));
                    }
                }

                allOrders.sort(
                    (a, b) =>
                        new Date(b.created_at) -
                        new Date(a.created_at)
                );
            }

        } catch (error) {

            console.warn(
                "CAPSTONE HISTORY:",
                error.message
            );
        }
    }


// RECOVER VERIFIED PAYPAL CART CLEANUP

for (const order of allOrders) {

  if (!order.is_capstone_test && isVerifiedPaid(order)) {

    await removeVerifiedPayPalCartItems(order);

  }

}

displayOrders();

    if (selectedOrderId) {
      const selected = getSelectedOrder();

      if (selected && myOrders.some(order =>
        String(order.id) === String(selected.id)
      )) {
        selectOrder(selected.id);
      } else {
        selectedOrderId = null;
        showEmptyDetails();
      }
    }
  } catch (error) {
    console.error("LOAD ORDERS ERROR:", error);

    ordersList.innerHTML = `
      <p class="empty">
        ${escapeHtml(error.message)}
      </p>
    `;
  }
}

/* ============================================
   NORMALIZE ORDER STATUS
============================================ */

function normalizeStatus(status) {
  const value = String(status || "Pending")
    .trim()
    .toLowerCase();

  const statuses = {
    "pending": "Pending",
    "pending payment": "Pending",
    "to pay": "Pending",
    "preparing": "Processing",
    "processing": "Processing",
    "to ship": "To Ship",
    "ready to ship": "To Ship",
    "to deliver": "To Receive",
    "shipped": "To Receive",
    "to receive": "To Receive",
    "in transit": "To Receive",
    "out for delivery": "To Receive",
    "completed": "Completed",
    "delivered": "Completed",
    "cancelled": "Cancelled",
    "canceled": "Cancelled"
  };

  return statuses[value] || status || "Pending";
}

/* ============================================
   ORDER STATUS HELPERS
============================================ */

function isCancelledOrder(order) {
  return (
    normalizeStatus(order.status) === "Cancelled" ||
    String(order.payment_status).toLowerCase() === "cancelled"
  );
}


function isBulkStudioPaymentOrder(order) {

    if (
        String(order?.payment_method || "")
            .toLowerCase() !== "paypal"
    ) {
        return false;
    }

    let items = order.inventory_items;

    if (typeof items === "string") {

        try {
            items = JSON.parse(items);
        } catch {
            return false;
        }
    }

    if (!Array.isArray(items)) return false;

    const custom = items.filter(item =>
        item && (
            item.source === "studio-v2" ||
            item.is_customized === true
        )
    );

    return custom.reduce(
        (sum, item) =>
            sum + Number(item.quantity || 0),
        0
    ) >= 10;
}

function bulkOrderPaymentSummary(order) {

    if (!isBulkStudioPaymentOrder(order)) {
        return "";
    }

    let summary = null;

    try {

        const saved = order.bulk_payment;

        if (
            saved &&
            String(saved.order_id) === String(order.id) &&
            window.JCNStudioBulkPaymentView
        ) {

            const verified =
                window.JCNStudioBulkPaymentView.orders(
                    saved
                );

            if (
                verified &&
                verified.payment_status ===
                    (order.payment_status === "Pending" ? "Unpaid" : order.payment_status) &&
                verified.total_minor ===
                    Math.round(
                        Number(order.total_amount) * 100
                    )
            ) {
                summary = verified;
            }
        }

    } catch {
        summary = null;
    }

    let html =
        '<div class="jcn-order-summary">' +
        '<div class="jcn-section-title">' +
        '<span>BULK PAYMENT SUMMARY</span></div>';

    if (!summary) {

        return html +
            '<p>Verified payment balance is not yet available.</p>' +
            '<button type="button" class="pay-btn" disabled>' +
            'Bulk Payment Unavailable</button></div>';
    }

    html += detailRow(
        "Payment Status",
        summary.payment_status
    );

    html += detailRow(
        "Verified Amount Paid",
        formatCurrency(
            summary.amount_paid_minor / 100
        )
    );

    html += detailRow(
        "Remaining Balance",
        formatCurrency(
            summary.outstanding_minor / 100
        ),
        true
    );

    if (order.bulk_payment?.requires_reconciliation === true) {
        html += '<p>Payment requires support reconciliation before cancellation or refund. No refund has been issued.</p>';
    }

    if (summary.button_label) {

        html +=
            '<button type="button" class="pay-btn" disabled>' +
            escapeHtml(summary.button_label) +
            '</button>';
    }

    return html + "</div>";
}

function isWaitingPayment(order) {
  if (isCancelledOrder(order)) return false;

  const method = String(order.payment_method || "").toLowerCase();
  const payment = String(order.payment_status || "").toLowerCase();
  const status = normalizeStatus(order.status);

  return (
    method === "paypal" &&
    ["unpaid", "pending"].includes(payment) &&
    status === "Pending"
  );
}

function getDisplayStatus(order) {
  if (isCancelledOrder(order)) return "Cancelled";

  if (isWaitingPayment(order)) return "Waiting Payment";

  return normalizeStatus(order.status);
}

/* ============================================
   ORDER STATUS FILTER
============================================ */

function matchesFilter(order, filter = currentFilter) {

  const status = normalizeStatus(order.status);

  const cancelled = isCancelledOrder(order);

  const waitingPayment = isWaitingPayment(order);

  switch (filter) {

    case "Pending":
      return waitingPayment;

    case "PendingVerification":
      return !cancelled &&
        !waitingPayment &&
        status === "Pending" &&
        !order.cashier_verified_at;

    case "Processing":
      return !cancelled &&
        !waitingPayment &&
        status === "Processing";

    case "ToShip":
      return !cancelled &&
        !waitingPayment &&
        status === "To Ship";

    case "ToReceive":
      return !cancelled &&
        !waitingPayment &&
        status === "To Receive";

    case "Completed":
      return !cancelled &&
        !waitingPayment &&
        status === "Completed";

    case "Cancelled":
      return cancelled;

    default:
      return true;

  }

}

/* ============================================
   AUTOMATIC ORDER TAB COUNTERS
============================================ */

function updateOrderTabCounts() {

  const labels = {
    All: "All",
    Pending: "To Pay",
    PendingVerification: "Pending Verification",
    Processing: "Processing",
    ToShip: "To Ship",
    ToReceive: "To Receive",
    Completed: "Completed",
    Cancelled: "Cancelled"
  };

  document.querySelectorAll(".tab-btn").forEach(button => {

    const filter = button.dataset.filter || "All";

    const label = labels[filter] || filter;

    const count = allOrders.filter(order =>
      matchesFilter(order, filter)
    ).length;

    const labelElement = document.createElement("span");

    labelElement.className = "tab-label";

    labelElement.textContent = label;

    const countElement = document.createElement("span");

    countElement.className = "tab-count";

    countElement.textContent = `(${count})`;

    button.replaceChildren(
      labelElement,
      countElement
    );

    button.classList.toggle(
      "has-orders",
      count > 0
    );

    button.setAttribute(
      "aria-label",
      `${label}, ${count} orders`
    );

  });

}

/* ============================================
   DISPLAY ORDER LIST
============================================ */

function displayOrders() {

  // UPDATE ALL ORDER TAB COUNTERS

  updateOrderTabCounts();

  const ordersList = document.getElementById("ordersList");

  if (!ordersList) return;

  myOrders = allOrders.filter(order =>
    matchesFilter(order)
  );

  if (!myOrders.length) {
    ordersList.innerHTML = `
      <p class="empty">
        <i class="fa-solid fa-box-open"></i>
        <span>No orders found.</span>
      </p>
    `;
    return;
  }

  ordersList.innerHTML = myOrders.map(order => {
    const status = getDisplayStatus(order);
    const orderNumber = order.order_number || `Order #${order.id}`;
    const isSelected = String(order.id) === String(selectedOrderId);

    const statusClass = status
      .toLowerCase()
      .replaceAll(" ", "-");

    return `
      <div
        class="order-card ${isSelected ? "selected" : ""} ${isCancelledOrder(order) ? "cancelled-card" : ""}"
        data-order-id="${escapeHtml(order.id)}"
        role="button"
        tabindex="0"
      >

        <div class="order-card-header">
          <h3>${escapeHtml(orderNumber)}</h3>

          <span class="status ${statusClass}">
            ${escapeHtml(status)}
          </span>
        </div>

        <p>
          <i class="fa-regular fa-calendar"></i>
          ${escapeHtml(formatDate(order.created_at))}
        </p>

        <p>
          <i class="fa-solid fa-credit-card"></i>
          ${escapeHtml(order.payment_method || "N/A")}
          •
          ${escapeHtml(order.payment_status || "Pending")}
        </p>

        ${
          order.tracking_number
            ? `
              <p class="order-tracking-number">
                <i class="fa-solid fa-truck-fast"></i>
                J&T: ${escapeHtml(order.tracking_number)}
              </p>
            `
            : ""
        }

        <div class="order-card-footer">
          <span>Order Total</span>
          <strong>${formatCurrency(order.total_amount)}</strong>
        </div>

      </div>
    `;
  }).join("");

  ordersList.querySelectorAll(".order-card").forEach(card => {
    card.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        selectOrder(card.dataset.orderId);
      }
    });
  });
}

/* ============================================
   GET SELECTED ORDER
============================================ */

function getSelectedOrder() {
  return allOrders.find(order =>
    String(order.id) === String(selectedOrderId)
  );
}

/* ============================================
   EMPTY ORDER DETAILS
============================================ */

function showEmptyDetails() {
  const details = document.getElementById("orderDetails");

  if (!details) return;

  details.innerHTML = `
    <div class="order-details-empty">

      <div class="empty-order-icon">
        <i class="fa-solid fa-box-open"></i>
      </div>

      <h3>Select an Order</h3>

      <p>
        Choose an order from the list to view
        payment details, delivery status,
        and J&T tracking information.
      </p>

    </div>
  `;
}

/* ============================================
   SELECT ORDER
============================================ */

function selectOrder(orderId) {
  const order = allOrders.find(item =>
    String(item.id) === String(orderId)
  );

  if (!order) return;

  selectedOrderId = String(order.id);
  trackingRequestId++;
  const ledgerRequest = ++bulkLedgerRequestId;

  document.querySelectorAll(".order-card").forEach(card => {
    card.classList.toggle(
      "selected",
      card.dataset.orderId === selectedOrderId
    );
  });

  const details = document.getElementById("orderDetails");

  if (!details) return;

    if (order.is_capstone_test === true) {

        details.innerHTML = `

            <div class="jcn-order-summary">

                <div class="jcn-section-title">

                    <i class="fa-solid fa-bag-shopping"></i>

                    <span>ORDER INFORMATION</span>

                </div>

                ${detailRow(
                    "Order Number",
                    order.order_number
                )}

                ${detailRow(
    "Customer",
    order.customer_name ||
        getCurrentCustomer().full_name ||
        getCurrentCustomer().username ||
        "Unavailable"
)}
${detailRow(
    "Email",
    order.customer_email ||
        getCurrentCustomer().email ||
        "Unavailable"
)}
${detailRow(
    "Phone",
    order.customer_phone || "Not saved"
)}
${detailRow(
    "Shipping Address",
    order.shipping_address || "Not saved"
)}
${detailRow(
                    "Order Date",
                    formatDate(order.created_at)
                )}

                ${detailRow(
                    "Order Status",
                    order.status
                )}

                ${detailRow(
                    "Payment Method",
                    "PayPal"
                )}

                ${detailRow(
                    "Payment Status",
                    "Paid (Test)"
                )}

                ${detailRow(
                    "Subtotal",
                    formatCurrency(order.subtotal)
                )}

                ${detailRow(
                    "Shipping Fee",
                    formatCurrency(order.delivery_fee)
                )}

                ${detailRow(
                    "Total Amount",
                    formatCurrency(order.total_amount),
                    true
                )}

                ${detailRow(
                    "Actual PayPal Payment",
                    formatCurrency(order.test_amount_paid)
                )}

                ${detailRow(
                    "Cashier Verification",
                    order.cashier_verified_at
                        ? "Verified by " +
                          (order.cashier_verified_name || "Cashier")
                        : "Awaiting Verification"
                )}

            </div>

            <div class="jcn-order-summary">

                <div class="jcn-section-title">

                    <i class="fa-solid fa-circle-info"></i>

                    <span>CAPSTONE TEST ORDER</span>

                </div>

                <p>
                    Payment verified successfully.
                    ${order.cashier_verified_at
                        ? "Verified by cashier. Test order is processing."
                        : "Awaiting cashier verification."}
                </p>

                <p>
                    This is a test transaction.
                    Actual merchandise fulfillment
                    is not enabled.
                </p>

            </div>

        <div class="jcn-order-summary"><div class="jcn-section-title">
    <i class="fa-solid fa-shirt"></i>
    <span>ORDERED ITEMS</span>
</div>
${order.test_items?.length
    ? order.test_items.map(item =>
        detailRow(
            item.title || "Product",
            [
                item.size,
                item.color,
                "Qty: " + item.quantity,
                formatCurrency(item.price) + " / pc"
            ].filter(Boolean).join(" ? ")
        )
    ).join("")
    : "<p>Historical receipt: product details were not saved.</p>"
}
</div>
`;

        return;
    }



  const status = normalizeStatus(order.status);
  const displayStatus = getDisplayStatus(order);
  const cancelled = isCancelledOrder(order);
  const waitingPayment = isWaitingPayment(order);
  const bulkPaymentOrder =
    isBulkStudioPaymentOrder(order);

  details.innerHTML = `

    <!-- ORDER SUMMARY -->
    <div class="jcn-order-summary">

      <div class="jcn-section-title">
        <i class="fa-solid fa-bag-shopping"></i>
        <span>ORDER INFORMATION</span>
      </div>

      ${detailRow(
        "Order Number",
        order.order_number || `Order #${order.id}`
      )}

      ${detailRow(
        "Customer",
        order.customer_name || "Customer"
      )}

      ${detailRow(
        "Order Date",
        formatDate(order.created_at)
      )}

      ${detailRow(
        "Payment Method",
        order.payment_method || "N/A"
      )}

      ${detailRow(
        "Payment Status",
        order.payment_status || "Pending"
      )}

      ${detailRow(
        "Total Amount",
        formatCurrency(order.total_amount),
        true
      )}

      <div class="detail-row">

      <span>Order Status</span>

      <strong class="${cancelled ? "cancelled-status-text" : ""}">

        ${escapeHtml(displayStatus)}

      </strong>

</div>

    </div>

    ${regularPayPalPricing(order) ? `<div class="jcn-order-summary">
      <div class="jcn-section-title"><span>REGULAR PAYPAL PAYMENT SUMMARY</span></div>
      ${detailRow("Original Order Value", formatCurrency(regularPayPalPricing(order).original / 100))}
      ${detailRow("PayPal Discount", formatCurrency(regularPayPalPricing(order).discount / 100))}
      ${detailRow("Net Payable", formatCurrency(regularPayPalPricing(order).payable / 100), true)}
      ${detailRow("Verified Amount Paid", isVerifiedPaid(order) ? formatCurrency(1) : "Not verified")}
      ${detailRow("Remaining Balance", isVerifiedPaid(order) ? formatCurrency(0) : "Pending verification")}
    </div>` : ""}
    ${bulkPaymentOrder ? `<div id="bulkLedgerSummary">${bulkOrderPaymentSummary(order)}</div>` : ""}

    <!-- J&T TRACKING -->
    <div class="jcn-tracking-section">

      <div class="jcn-section-title">
        <i class="fa-solid fa-truck-fast"></i>
        <span>J&T DELIVERY TRACKING</span>
      </div>

      <div
        id="jntLatestUpdate"
        class="jnt-latest-update"
      >
        ${
          order.tracking_number && !cancelled
            ? renderShipmentJourney(order)
            : noTrackingHtml(cancelled, order)
        }
      </div>

    </div>

    ${cancelled ? `

  <div class="cancelled-order-notice">

    <div class="cancelled-notice-icon">
      <i class="fa-solid fa-circle-xmark"></i>
    </div>

    <div>

      <strong>Order Cancelled</strong>

      <p>
        This order has been cancelled and will
        no longer be processed or shipped.
      </p>

    </div>

  </div>

` : ""}

    <!-- ORDER ACTIONS -->
    <div class="order-actions">

      ${window.JCNProductReviewUI?.eligible(order)
        ? '<button type="button" class="complete-btn" '+
          'data-action="rate-product">'+
          '<i class="fa-solid fa-star"></i> Rate Product</button>'
        : ''}

      ${
        waitingPayment && !bulkPaymentOrder &&
          (isStudioPayPalOrder(order) || (regularPayPalPricing(order) && order.paypal_order_id))
          ? `
            <button
              type="button"
              class="pay-btn"
              data-action="${isStudioPayPalOrder(order) && isLocalStudioPaymentPage() && !order.paypal_capture_started_at && !order.paypal_capture_id ? "pay" : (order.paypal_order_id || order.paypal_capture_id ? "verify-payment" : "pay")}"
            >
              <i class="fa-brands fa-paypal"></i>
               ${isRegularPayPalOrder(order) ? "Verify Existing Payment" : "Continue to Pay"}
            </button>
          `
          : ""
      }

      ${waitingPayment && !bulkPaymentOrder &&
        isStudioPayPalOrder(order) &&
        isLocalStudioPaymentPage() &&
        order.paypal_order_id &&
        !order.paypal_capture_started_at &&
        !order.paypal_capture_id
          ? '<button type="button" class="pay-btn" data-action="verify-payment">Verify Existing Payment</button>'
          : ""
      }

      ${
        !bulkPaymentOrder && canCancelOrder(order)
          ? `
            <button
              type="button"
              class="cancel-btn"
              data-action="cancel"
            >
              <i class="fa-solid fa-xmark"></i>
              Cancel Order
            </button>
          `
          : ""
      }

      ${
  shouldShowDeliveryActions(order)
    ? `
      <div class="delivery-actions-section">

        <div class="delivery-actions-grid">

          ${
            status !== "Completed"
              ? `
                <button
                  type="button"
                  id="orderReceivedBtn"
                  class="complete-btn"
                  data-action="complete"
                  disabled
                >
                  <i class="fa-solid fa-circle-check"></i>
                  Order Received
                </button>
              `
              : ""
          }

          <button
            type="button"
            id="returnRefundBtn"
            class="return-refund-btn"
            data-action="return-refund"
            disabled
          >
            <i class="fa-solid fa-rotate-left"></i>
            Return / Refund
          </button>

        </div>

        <div
          id="deliveryActionNotice"
          class="delivery-action-notice"
        >
          <i class="fa-solid fa-lock"></i>

          <span>
            These actions will become available
            once your delivery has been verified.
          </span>
        </div>

      </div>
    `
    : ""
}

    </div>
  `;

  if (order.tracking_number && !cancelled) {
    loadLatestJntUpdate(order);
  }
  if (bulkPaymentOrder && !cancelled) {
    void refreshSelectedBulkLedger(order, ledgerRequest);
  } else if (bulkPaymentOrder && cancelled) {
    void jcn129ClosedReceipt(order, ledgerRequest);
  }
}

// Read-only same-origin local ledger lookup; never submits payment or refund.
async function refreshSelectedBulkLedger(order, requestId) {
  if (window.location.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(window.location.hostname) || !["5000", "5500"].includes(window.location.port)) return;
  const token = localStorage.getItem("customerToken");
  if (!token) return;
  try {
    const response = await fetch(`/api/customer/studio-v2/bulk-orders/${encodeURIComponent(order.id)}/payment`, {
      cache: "no-store", headers: { Authorization: `Bearer ${token}` }
    });
    if (!response.ok) return;
    const data = await response.json();
    const ledger = data.bulk_payment;
    if (data.success !== true || !ledger || ledger.order_id !== order.id ||
        ledger.payment_enabled !== false || ledger.actual_payments_enabled !== false) return;
    if (requestId !== bulkLedgerRequestId || selectedOrderId !== String(order.id) ||
        !allOrders.includes(order) || localStorage.getItem("customerToken") !== token) return;
    const target = document.getElementById("bulkLedgerSummary");
    if (!target) return;
    order.bulk_payment = ledger;
    target.innerHTML = bulkOrderPaymentSummary(order);
    // Only the isolated-contract server can enable these separate controls.
    if (ledger.local_actions_enabled === true && typeof ledger.reconciliation_required === "boolean" && typeof document.createElement === "function") {
      const current = () => requestId === bulkLedgerRequestId && selectedOrderId === String(order.id) && allOrders.includes(order) && localStorage.getItem("customerToken") === token;
      const base = `/api/customer/studio-v2/bulk-local/orders/${encodeURIComponent(order.id)}`;
      const post = async (action, body) => {
        if (!current()) throw Error("Order selection or session changed.");
        const res = await fetch(base + "/" + action, {method:"POST",cache:"no-store",headers:{"Content-Type":"application/json",Authorization:`Bearer ${token}`},body:JSON.stringify(body)});
        const out = await res.json();
        if (!res.ok || out.success !== true || out.local_sandbox !== true || out.actual_payments_enabled !== false) throw Error("Operation not confirmed. Reconcile before retrying.");
        return out;
      };
      const button = (text, act) => {
        const b = document.createElement("button"); b.type="button"; b.className="pay-btn"; b.textContent=text;
        b.onclick=async()=>{if(b.disabled||!current())return;b.disabled=true;try{await act();}catch{await Swal.fire({icon:"warning",title:"Sandbox operation not confirmed",text:"Refresh My Orders or request reconciliation. Do not pay again blindly."});}finally{b.disabled=false;}};
        target.appendChild(b);
      };
      if (ledger.reconciliation_required && ledger.local_refund_status_enabled === true) {
        button("Sandbox refund status / receipt", async()=>{
          if(!current())return;
          const res=await fetch(base+"/refund-status",{cache:"no-store",headers:{Authorization:`Bearer ${token}`}});
          const out=await res.json(),r=out.result;
          if(!current()||!res.ok||out.success!==true||out.local_sandbox!==true||out.actual_payments_enabled!==false||r?.order_id!==order.id||r.hold!==true||!["review-required","refund-confirmed"].includes(r.status)||![r.captured_minor,r.refunded_minor,r.net_paid_minor].every(n=>Number.isSafeInteger(n)&&n>=0)||r.captured_minor-r.refunded_minor!==r.net_paid_minor)throw Error("Refund receipt unavailable");
          await Swal.fire({icon:"info",title:r.status==="refund-confirmed"?"Sandbox refund confirmed":"Sandbox reconciliation pending",text:`Captured PHP ${(r.captured_minor/100).toFixed(2)}; verified refunds PHP ${(r.refunded_minor/100).toFixed(2)}; net paid PHP ${(r.net_paid_minor/100).toFixed(2)}. Order remains on hold.`});
        });
      }
      if (!ledger.reconciliation_required && ["deposit","balance"].includes(ledger.next_stage)) {
        const stage=ledger.next_stage;
        button(stage==="deposit"?"Sandbox Downpayment / Verify":"Sandbox Balance / Verify",async()=>{
          if(!window.confirm("Continue or verify the existing SANDBOX payment?"))return;
          const {result}=await post("start",{stage});
          if(!current()||result?.order_id!==order.id||result.stage!==stage||!(/^[A-Za-z0-9_-]{1,64}$/).test(result.paypal_order_id||""))throw Error("Payment reference mismatch");
          if(result.approve_url){const url=new URL(result.approve_url);if(url.origin!=="https://www.sandbox.paypal.com"||url.username||url.password)throw Error("Invalid approval URL");try{sessionStorage.setItem("jcn128BulkReturn",JSON.stringify({orderId:String(order.id),stage,paypalId:result.paypal_order_id,customerId:String(getCurrentCustomer().id)}));}catch{} window.location.href=url.href;return;}
          if(result.requires_capture_verification!==true||!window.confirm("Verify the existing approved SANDBOX payment?"))return;
          const verified=await post("capture",{stage,paypal_id:result.paypal_order_id});
          if(verified.result?.order_id!==order.id||verified.result?.stage!==stage)throw Error("Receipt mismatch");
          await Swal.fire({icon:"success",title:"Sandbox payment verified",text:"Refresh My Orders for the current ledger."});
          await loadOrders();
        });
      }
      if(!ledger.reconciliation_required && ledger.requires_reconciliation === true)button("Request Sandbox Reconciliation",async()=>{
        if(!window.confirm("Request reconciliation? This places a hold; no refund will be sent."))return;
        const reason=ledger.amount_paid_minor>0?"refund-request":"uncertain-payment";
        await post("reconciliation",{reason});
        await Swal.fire({icon:"info",title:"Reconciliation hold requested",text:"No refund was issued."});await loadOrders();
      });
    }
  } catch { /* Existing unavailable notice remains; never infer payment from failed lookup. */ }
}

/* ============================================
   ORDER DETAIL ROW
============================================ */

function detailRow(label, value, highlight = false) {
  return `
    <div class="detail-row">

      <span>${escapeHtml(label)}</span>

      <strong class="${highlight ? "detail-highlight" : ""}">
        ${escapeHtml(value)}
      </strong>

    </div>
  `;
}

/* ============================================
   ORDER PROGRESS
============================================ */

function buildOrderProgress(order) {
  const status = normalizeStatus(order.status);

  if (isCancelledOrder(order)) {
    return `
      <div class="step cancelled active">
        <span class="dot"></span>

        <div>
          <strong>Cancelled</strong>
          <p>This order has been cancelled.</p>
        </div>
      </div>
    `;
  }

  const steps = isWaitingPayment(order)
    ? ["Waiting Payment", "Processing", "To Ship", "To Receive", "Completed"]
    : ["Processing", "To Ship", "To Receive", "Completed"];

  const currentStatus = isWaitingPayment(order)
    ? "Waiting Payment"
    : status;

  const currentIndex = steps.indexOf(currentStatus);

  return steps.map((step, index) => {
    const completed = currentIndex >= 0 && index < currentIndex;
    const current = index === currentIndex;
    const active = completed || current;

    return `
      <div class="step ${active ? "active" : ""} ${current ? "current" : ""}">

        <span class="dot"></span>

        <div>
          <strong>${escapeHtml(step)}</strong>

          <p>${escapeHtml(getStatusText(step))}</p>
        </div>

      </div>
    `;
  }).join("");
}

/* ============================================
   STATUS DESCRIPTION
============================================ */

function getStatusText(status) {
  const descriptions = {
    "Waiting Payment": "Waiting for PayPal payment.",
    "Processing": "Your order is being prepared.",
    "To Ship": "Your order is ready for shipment.",
    "To Receive": "Your order is on the way.",
    "Completed": "Your order has been completed."
  };

  return descriptions[status] || "";
}

/* ============================================
   SHOPEE-STYLE TRACKING - ORDER + COURIER
   No iframe, no invented courier scans.
============================================ */

function trackingLoadingHtml() {
  return `<p class="jnt-inline-note"><i class="fa-solid fa-spinner fa-spin"></i> Checking live courier updates...</p>`;
}

function noTrackingHtml(cancelled = false, order = null) {
  if (order) return renderShipmentJourney(order, null);
  return `<p class="jnt-inline-note">${cancelled ? "Order cancelled." : "Awaiting tracking number."}</p>`;
}

function getOrderSteps(order) {
  const status = normalizeStatus(order.status);
  const waiting = isWaitingPayment(order);
  const sequence = [
    { label: "Order Placed", detail: "Your order has been placed." },
    { label: "Preparing Order", detail: "Order is being processed." },
    { label: "Ready to Ship", detail: "Order is awaiting courier handoff." },
    { label: "To Receive", detail: "Shipment stage assigned by JCN." },
    { label: "Order Completed", detail: "Customer order marked complete." }
  ];
  let stage = 0;
  if (status === "Processing") stage = 1;
  if (status === "To Ship") stage = 2;
  if (status === "To Receive") stage = 3;
  if (status === "Completed") stage = 4;
  if (waiting) stage = 0;
  return { sequence, stage };
}

function renderShipmentJourney(order, tracking = null, note = "") {
  const cancelled = isCancelledOrder(order);
  const trackingNumber = String(order.tracking_number || "").trim();
  const { sequence, stage } = getOrderSteps(order);
  const status = getDisplayStatus(order);
  const rawHistory = Array.isArray(tracking?.history) ? tracking.history : [];
  const history = rawHistory.filter(x => x && (x.date || x.message || x.location))
    .sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0));
  const currentCourier = String(tracking?.status || "").trim();
  const latest = history[0];

  const timeline = cancelled
    ? `<div class="jcn-journey-step current"><div class="jcn-journey-dot"><i class="fa-solid fa-xmark"></i></div><div><strong>Order Cancelled</strong><p>This order was cancelled.</p></div></div>`
    : sequence.map((step, index) => {
        const done = index < stage;
        const current = index === stage;
        return `<div class="jcn-journey-step ${done ? "done" : ""} ${current ? "current" : ""}">
          <div class="jcn-journey-dot"><i class="fa-solid ${done ? "fa-check" : current ? "fa-box" : "fa-circle"}"></i></div>
          <div><strong>${escapeHtml(step.label)}</strong><p>${escapeHtml(step.detail)}</p></div>
        </div>`;
      }).join("");

  const courierEvents = history.length ? `
    <h4 class="jcn-journey-subtitle"><i class="fa-solid fa-route"></i> Verified courier updates</h4>
    <div class="jcn-courier-events">${history.map((item, index) => `
      <div class="jcn-courier-event ${index === 0 ? "latest" : ""}">
        <strong>${escapeHtml(item.message || "Courier checkpoint")}</strong>
        <p>${escapeHtml(item.location || "Location unavailable")}</p>
        <small>${escapeHtml(item.date ? formatTrackingDate(item.date) : "Date unavailable")}</small>
      </div>`).join("")}</div>`
    : `<p class="jnt-inline-note">${trackingNumber ? "No verified J&T courier scans available yet." : "A J&T tracking number has not been assigned yet."}</p>`;

  return `
    <div class="jcn-journey-card ${cancelled ? "cancelled-journey" : ""}">
      <div class="jcn-journey-heading">
        <strong><i class="fa-solid fa-truck-fast"></i> J&T Express Philippines</strong>
        <span class="jcn-journey-badge">${escapeHtml(cancelled ? "Cancelled" : currentCourier || status)}</span>
      </div>
      <p class="jcn-journey-number">Tracking Number: <strong>${escapeHtml(trackingNumber || "Not yet assigned")}</strong></p>
      <h4 class="jcn-journey-subtitle">Order progress</h4>
      <div class="jcn-journey-timeline">${timeline}</div>
      ${trackingNumber && !cancelled ? `
        <h4 class="jcn-journey-subtitle">J&T shipment journey</h4>
        ${latest ? `<p class="jcn-journey-latest">Latest: ${escapeHtml(latest.message || "Courier update")} ${latest.location ? "— " + escapeHtml(latest.location) : ""}</p>` : ""}
        ${courierEvents}
        <button type="button" class="jnt-history-btn" data-action="refresh-tracking">
          <i class="fa-solid fa-rotate-right"></i> Refresh tracking
        </button>` : ""}
      ${note ? `<p class="jcn-journey-warning">${escapeHtml(note)}</p>` : ""}
    </div>`;
}

async function loadLatestJntUpdate(order) {
  const container = document.getElementById("jntLatestUpdate");
  if (!container || !order || !order.tracking_number || isCancelledOrder(order)) return;
  const requestId = ++trackingRequestId;
  const orderId = String(order.id);
  container.innerHTML = renderShipmentJourney(order, null, "Checking live courier updates...");

  try {
    const token = localStorage.getItem("customerToken");
    if (!token) throw new Error("Customer login required to retrieve courier updates.");
    const response = await fetch(
      `${API_URL}/api/orders/${encodeURIComponent(order.id)}/tracking`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    let data = {};
    try { data = await response.json(); } catch { /* non-JSON server reply */ }
    if (requestId !== trackingRequestId || selectedOrderId !== orderId) return;

    if (!response.ok || !data.success) {
      if (response.status === 401 || response.status === 403) {
        throw new Error("Live courier access requires a valid customer session. Sign in again if this persists; the server tracking route must accept customer tokens.");
      }
      throw new Error(data.message || `Courier updates unavailable (HTTP ${response.status}).`);
    }
    displayJntTracking(data.tracking || {}, order);
  } catch (error) {
    if (requestId !== trackingRequestId || selectedOrderId !== orderId) return;
    console.error("J&T TRACKING ERROR:", error);
    // Preserve order progress even if AfterShip or authentication is unavailable.
    container.innerHTML = renderShipmentJourney(order, null, error.message);
  }
}

/* ============================================
   DISPLAY VERIFIED J&T TRACKING
============================================ */

function displayJntTracking(tracking, order) {

  const container =
    document.getElementById("jntLatestUpdate");

  if (!container) return;

  container.innerHTML =
    renderShipmentJourney(order, tracking);

  updateDeliveryActions(order, tracking);

}


/* ============================================
   LOCK / UNLOCK DELIVERY ACTIONS
============================================ */

function updateDeliveryActions(order, tracking) {

  if (
    String(selectedOrderId) !== String(order.id)
  ) {
    return;
  }

  const delivered =
    isDeliveryVerified(order, tracking);

  const orderReceivedBtn =
    document.getElementById("orderReceivedBtn");

  const returnRefundBtn =
    document.getElementById("returnRefundBtn");

  const notice =
    document.getElementById("deliveryActionNotice");

  const status = normalizeStatus(order.status);

  const paymentEligible =
    String(order.payment_method).toLowerCase() === "cod" ||
    isVerifiedPaid(order);

  if (orderReceivedBtn) {

    orderReceivedBtn.disabled = !(
      delivered &&
      paymentEligible &&
      status !== "Completed"
    );

  }

  if (returnRefundBtn) {

    // Keep locked until the return request API is installed.
    returnRefundBtn.disabled = true;

  }

  if (notice) {

    const message = delivered
      ? "Delivery verified. You may confirm receipt of your order."
      : "These actions will become available once your parcel has been delivered.";

    notice.classList.toggle(
      "delivery-verified",
      delivered
    );

    notice.innerHTML = `
      <i class="fa-solid ${
        delivered
          ? "fa-circle-check"
          : "fa-lock"
      }"></i>

      <span>${message}</span>
    `;

  }

}

// Kept for compatibility with the existing click handler.
function toggleJntHistory() {
  const history = document.getElementById("jntTrackingHistory");
  if (history) history.hidden = !history.hidden;
}

/* ============================================
   VERIFIED DELIVERY ACTIONS
============================================ */

function isDeliveryVerified(order, tracking) {

  if (
    !order ||
    isCancelledOrder(order) ||
    !order.tracking_number
  ) {
    return false;
  }

  return (
    String(tracking?.status || "")
      .trim()
      .toLowerCase() === "delivered"
  );

}

function shouldShowDeliveryActions(order) {

  if (
    !order ||
    isCancelledOrder(order) ||
    isWaitingPayment(order)
  ) {
    return false;
  }

  return [
    "Processing",
    "To Ship",
    "To Receive",
    "Completed"
  ].includes(normalizeStatus(order.status));

}

/* ============================================
   CUSTOMER ORDER CANCELLATION RULES
============================================ */


function isLocalStudioPaymentPage() {

    return (
        window.location.protocol === "http:" &&
        window.location.hostname === "127.0.0.1" &&
        window.location.port === "5000"
    );
}

function canCancelStudioPayment(order) {

    return Boolean(
        isLocalStudioPaymentPage() &&
        isStudioPayPalOrder(order) &&
        order.payment_method === "PayPal" &&
        order.stock_reserved_at &&
        ["Pending", "Pending Payment"]
            .includes(order.status) &&
        ["Unpaid", "Pending"]
            .includes(order.payment_status) &&
        [
            "paypal_order_id",
            "paypal_capture_id",
            "paypal_started_at",
            "paypal_capture_started_at",
            "paypal_verified_at",
            "paypal_environment",
            "paypal_amount_minor"
        ].every(field => order[field] == null)
    );
}

async function cancelStudioPayment(orderId) {

    if (paymentBusy) return;

    paymentBusy = true;

    try {

        requireStudioPaymentLocalOrigin();

        const order =
            await fetchFreshPaymentOrder(orderId);

        if (!canCancelStudioPayment(order)) {
            throw new Error(
                "This payment requires reconciliation before cancellation."
            );
        }

        const customer = getCurrentCustomer();

        const token =
            localStorage.getItem("customerToken");

        if (!token || order.user_id !== customer.id) {
            throw new Error("Invalid customer session.");
        }

        const confirmed = await Swal.fire({
            icon: "warning",
            title: "Cancel Customized Order?",
            text:
                "Cancel this unpaid order and release its reserved inventory?",
            showCancelButton: true,
            confirmButtonText: "Cancel Order",
            cancelButtonText: "Keep Order"
        });

        if (!confirmed.isConfirmed) return;

        if (
            localStorage.getItem("customerToken") !== token ||
            getCurrentCustomer().id !== customer.id
        ) {
            throw new Error("Customer session changed.");
        }

        const response = await fetch(
            API_URL +
                "/api/paypal/studio-v2/cancel-order",
            {
                method: "POST",
                cache: "no-store",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: "Bearer " + token
                },
                body: JSON.stringify({
                    system_order_id: order.id
                })
            }
        );

        const data = await response.json();

        if (
            !response.ok ||
            !data.success ||
            data.order_id !== order.id ||
            data.status !== "Cancelled"
        ) {
            throw new Error(
                "Cancellation could not be confirmed."
            );
        }

        const saved =
            await fetchFreshPaymentOrder(order.id);

        if (
            saved.user_id !== customer.id ||
            saved.status !== "Cancelled"
        ) {
            throw new Error(
                "Cancellation needs further verification."
            );
        }

        // Preserve the cart and payment attempt history.

        await loadOrders();

        showSuccess("Order cancellation confirmed.");

    } catch (error) {

        await showError(error.message);

    } finally {

        paymentBusy = false;
    }
}

async function resumeStudioPayment(order) {

    requireStudioPaymentLocalOrigin();

    if (
        !isStudioPayPalOrder(order) ||
        !isWaitingPayment(order) ||
        order.paypal_capture_id ||
        order.paypal_capture_started_at ||
        order.paypal_verified_at
    ) {
        throw new Error(
            "Use Verify Existing Payment or contact JCN support."
        );
    }

    const customer = getCurrentCustomer();

    const token =
        localStorage.getItem("customerToken");

    const amount = Number(order.total_amount);

    if (
        !token ||
        order.user_id !== customer.id ||
        !Number.isFinite(amount) ||
        amount <= 0
    ) {
        throw new Error("Invalid payment session.");
    }

    const confirmed = await Swal.fire({
        icon: "question",
        title: "Continue Customized Payment",
        text:
            "Resume this order for " +
            formatCurrency(amount) +
            ". No duplicate system order will be created.",
        showCancelButton: true,
        confirmButtonText: "Continue",
        cancelButtonText: "Cancel"
    });

    if (!confirmed.isConfirmed) return;

    if (
        localStorage.getItem("customerToken") !== token ||
        getCurrentCustomer().id !== customer.id
    ) {
        throw new Error("Customer session changed.");
    }

    const response = await fetch(
        API_URL + "/api/paypal/studio-v2/resume",
        {
            method: "POST",
            cache: "no-store",
            headers: {
                "Content-Type": "application/json",
                Authorization: "Bearer " + token
            },
            body: JSON.stringify({
                system_order_id: order.id
            })
        }
    );

    const data = await response.json();

    if (
        !response.ok ||
        !data.success ||
        data.order_id !== order.id ||
        String(data.actual_amount) !== amount.toFixed(2) ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(
            String(data.paypal_order_id || "")
        ) ||
        (
            order.paypal_order_id &&
            order.paypal_order_id !== data.paypal_order_id
        )
    ) {
        throw new Error(
            "Payment could not be safely resumed."
        );
    }

    if (data.requires_capture_verification === true) {

        window.location.assign(
            "/customer/html/customer-orders.html?" +
            new URLSearchParams({
                studio_paypal: "returned",
                order_id: order.id,
                paypal_order_id: data.paypal_order_id
            })
        );

        return;
    }

    const url = new URL(data.approve_url);

    if (
        !["https://www.paypal.com", "https://paypal.com"]
            .includes(url.origin) ||
        url.username ||
        url.password
    ) {
        throw new Error("Invalid PayPal approval URL.");
    }

    window.location.assign(url.href);
}

function canCancelOrder(order) {

  if (!order || isCancelledOrder(order)) {
    return false;
  }

  const status = normalizeStatus(order.status);

  const method = String(order.payment_method || "")
    .trim()
    .toLowerCase();

  const payment = String(order.payment_status || "")
    .trim()
    .toLowerCase();

  // RETAIN EXISTING PAYPAL CANCELLATION RESTRICTION

  if (method === "paypal" && isStudioPayPalOrder(order)) {
    return canCancelStudioPayment(order);
  }

  if (method !== "cod") {
    return false;
  }

  // PREVENT CANCELLATION OF PAID ORDERS

  if (payment === "paid") {
    return false;
  }

  // ALLOW CANCELLATION BEFORE PROCESSING ONLY

  return status === "Pending";

}

/* ============================================
   CANCEL CUSTOMER ORDER
============================================ */

async function cancelOrder(orderId) {
  const order = allOrders.find(item =>
    String(item.id) === String(orderId)
  );

  if (
    order?.payment_method === "PayPal" &&
    isStudioPayPalOrder(order)
  ) {
    return await cancelStudioPayment(orderId);
  }

  if (!order || !canCancelOrder(order)) {
    await showError("This order can no longer be cancelled.");
    return;
  }

  const result = await Swal.fire({
    icon: "warning",
    title: "Cancel Order?",
    text: "Are you sure you want to cancel this order?",
    showCancelButton: true,
    confirmButtonText: "Yes, Cancel Order",
    cancelButtonText: "Keep Order",
    customClass: {
      popup: "jcn-popup",
      title: "jcn-warning-title",
      confirmButton: "jcn-danger-btn",
      cancelButton: "jcn-cancel-btn"
    },
    buttonsStyling: false
  });

  if (!result.isConfirmed) return;

  try {
    const response = await fetch(
      `${API_URL}/api/customer/orders/${encodeURIComponent(orderId)}/cancel`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${localStorage.getItem("customerToken")}`
        }
      }
    );

    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(
        data.message || "Failed to cancel order."
      );
    }

    showSuccess("Order cancelled successfully.");

    await loadOrders();
  } catch (error) {
    console.error("CANCEL ORDER ERROR:", error);
    await showError(error.message);
  }
}

/* ============================================
   COMPLETE CUSTOMER ORDER
============================================ */

async function completeOrder(orderId) {
  const order = allOrders.find(item =>
    String(item.id) === String(orderId)
  );

  if (
    !order ||
    isCancelledOrder(order) ||
    normalizeStatus(order.status) !== "To Receive"
  ) {
    await showError("This order is not ready for receipt confirmation.");
    return;
  }

  const result = await Swal.fire({
    icon: "question",
    title: "Order Received?",
    text: "Confirm that you have already received this order.",
    showCancelButton: true,
    confirmButtonText: "Yes, I Received It",
    cancelButtonText: "Cancel",
    customClass: {
      popup: "jcn-popup",
      confirmButton: "jcn-confirm-btn",
      cancelButton: "jcn-cancel-btn"
    },
    buttonsStyling: false
  });

  if (!result.isConfirmed) return;

  try {
    const response = await fetch(
      `${API_URL}/api/customer/orders/${encodeURIComponent(orderId)}/complete`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${localStorage.getItem("customerToken")}`
        }
      }
    );

    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(
        data.message || "Failed to complete order."
      );
    }

    showSuccess("Order received successfully!");

    await loadOrders();
  } catch (error) {
    console.error("COMPLETE ORDER ERROR:", error);
    await showError(error.message);
  }
}

/* ============================================
   CONTINUE PAYPAL PAYMENT
============================================ */

async function fetchFreshPaymentOrder(orderId) {
  const customer = getCurrentCustomer();
  const token = localStorage.getItem("customerToken");
  if (!customer.id || !token) throw new Error("Please log in again.");
  const response = await fetch(`${API_URL}/api/customer/orders/${encodeURIComponent(customer.id)}`, {
    cache: "no-store", headers: { Authorization: `Bearer ${token}` }
  });
  const data = await response.json();
  if (!response.ok || !data.success || !Array.isArray(data.orders)) throw new Error("Unable to verify order status.");
  const order = data.orders.find(x => String(x.id) === String(orderId) && String(x.user_id) === String(customer.id));
  if (!order) throw new Error("Order not found.");
  return order;
}

function isRegularPayPalOrder(order) {
  return Boolean(order && order.payment_method === "PayPal" &&
    !order.is_capstone_test && !isStudioPayPalOrder(order) &&
    !isBulkStudioPaymentOrder(order) &&
    order.paypal_pricing_policy === "regular-paypal-one-peso-v1");
}

function regularPayPalPricing(order) {
  if (!isRegularPayPalOrder(order)) return null;
  const original = Math.round(Number(order.total_amount) * 100);
  const discount = Number(order.paypal_discount_minor);
  const payable = Number(order.paypal_payable_minor);
  if (!Number.isSafeInteger(original) || original < 100 ||
      order.paypal_discount_minor == null ||
      !Number.isSafeInteger(discount) || discount < 0 ||
      payable !== 100 || discount + payable !== original) return null;
  return { original, discount, payable };
}

function isVerifiedPaid(order) {
  if (!order || order.payment_method !== "PayPal" ||
      order.payment_status !== "Paid" || !order.paypal_capture_id ||
      isCancelledOrder(order)) return false;
  if (isStudioPayPalOrder(order)) return isStudioPaymentVerified(order);
  const pricing = regularPayPalPricing(order);
  return Boolean(pricing && order.paypal_environment === "live" &&
    Number(order.paypal_amount_minor) === pricing.payable &&
    order.paypal_verified_at && order.paypal_order_id &&
    order.stock_reserved_at && order.checkout_request_id);
}

/* ============================================
   REMOVE VERIFIED PAYPAL PURCHASED ITEMS
============================================ */

async function removeVerifiedPayPalCartItems(order) {

  // 01. VERIFY PAYMENT

  if (!isVerifiedPaid(order)) return false;

  const customer = getCurrentCustomer();

  if (
    !customer.id ||
    String(order.user_id) !== String(customer.id) ||
    !order.checkout_request_id
  ) {
    return false;
  }

  // 02. CUSTOMER-SPECIFIC STORAGE

  const snapshotKey =
    `jcnPayPalCart_${customer.id}_${order.checkout_request_id}`;

  const cartKey =
    `customerCart_${customer.id}`;

  const processedKey =
    `jcnPayPalCartProcessed_${customer.id}_${order.id}`;

  function processCart() {

    try {

      // PREVENT REPEATED CART REMOVAL

      if (localStorage.getItem(processedKey)) {
        return false;
      }

      const snapshot = JSON.parse(
        localStorage.getItem(snapshotKey) || "null"
      );

      if (
        !snapshot ||
        String(snapshot.customer_id) !== String(customer.id) ||
        String(snapshot.request_id) !== String(order.checkout_request_id) ||
        snapshot.source !== "cart" ||
        !Array.isArray(snapshot.items) ||
        !snapshot.items.length
      ) {
        return false;
      }

      // 03. VERIFY ACTUAL ORDER ITEMS

      let orderItems = order.inventory_items;

      if (typeof orderItems === "string") {
        orderItems = JSON.parse(orderItems);
      }

      if (
        !Array.isArray(orderItems) ||
        !orderItems.length
      ) {
        return false;
      }

      function getItemKey(item) {
        return item.cartKey ||
          `${item.product_id || item.id}-${item.size}-${item.color}`;
      }

      function getItemSignature(items) {

        const quantities = new Map();

        for (const item of items) {

          const quantity = Number(
            item.quantity || item.qty || 1
          );

          if (
            !Number.isSafeInteger(quantity) ||
            quantity < 1
          ) {
            throw new Error("Invalid purchased quantity.");
          }

          const key = JSON.stringify([
            String(item.product_id || item.id),
            String(item.size || ""),
            String(item.color || ""),
            String(getItemKey(item))
          ]);

          quantities.set(
            key,
            (quantities.get(key) || 0) + quantity
          );

        }

        return JSON.stringify(
          [...quantities.entries()].sort(
            ([a], [b]) => a.localeCompare(b)
          )
        );

      }

      if (
        getItemSignature(snapshot.items) !==
        getItemSignature(orderItems)
      ) {
        console.warn(
          "PayPal cart snapshot does not match order."
        );

        return false;
      }

      // 04. LOAD CUSTOMER CART

      const customerCart = JSON.parse(
        localStorage.getItem(cartKey) || "[]"
      );

      if (!Array.isArray(customerCart)) {
        return false;
      }

      const purchasedQuantities = new Map();

      snapshot.items.forEach(item => {

        const key = getItemKey(item);

        const quantity = Number(item.quantity);

        purchasedQuantities.set(
          key,
          (purchasedQuantities.get(key) || 0) +
          quantity
        );

      });

      // 05. REMOVE PURCHASED QUANTITIES ONLY

      const remainingCart = [];

      customerCart.forEach(item => {

        const key = getItemKey(item);

        const purchased =
          purchasedQuantities.get(key) || 0;

        const quantity = Number(item.quantity || 1);

        if (
          !Number.isSafeInteger(quantity) ||
          quantity < 1
        ) {
          remainingCart.push(item);
          return;
        }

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

      // 06. SAVE UPDATED CART

      // Mark first to avoid subtracting twice if cleanup
      // is interrupted. Roll back marker if saving fails.

      localStorage.setItem(
        processedKey,
        new Date().toISOString()
      );

      try {

        localStorage.setItem(
          cartKey,
          JSON.stringify(remainingCart)
        );

      } catch (error) {

        localStorage.removeItem(processedKey);
        throw error;

      }

      // 07. CLEAR COMPLETED SNAPSHOT

      localStorage.removeItem(snapshotKey);

      // ONLY CLEAR THE MATCHING CHECKOUT SESSION

      const sessionKey =
        `checkoutSession_${customer.id}`;

      const session = JSON.parse(
        sessionStorage.getItem(sessionKey) || "null"
      );

      if (
        session?.source === "cart" &&
        session?.payment_method === "PayPal" &&
        Array.isArray(session.items) &&
        getItemSignature(session.items) ===
          getItemSignature(snapshot.items)
      ) {

        const direct = JSON.parse(
          sessionStorage.getItem(
            `jcnDirectPayPal_${customer.id}`
          ) || "null"
        );

        if (
          direct?.requestId === order.checkout_request_id
        ) {
          sessionStorage.removeItem(sessionKey);
        }

      }

      console.log(
        "Verified PayPal purchased items removed:",
        order.order_number
      );

      return true;

    } catch (error) {

      console.error(
        "PAYPAL CART CLEANUP ERROR:",
        error.message
      );

      return false;

    }

  }

  // PREVENT SIMULTANEOUS CLEANUP IN SUPPORTED BROWSERS

  if (navigator.locks?.request) {

    return navigator.locks.request(
      `jcn-paypal-cart-${customer.id}`,
      processCart
    );

  }

  return processCart();

}

/* ============================================
   CLEAR VERIFIED PAYPAL PAYMENT REFERENCES
============================================ */

async function clearVerifiedAttempt(order) {

  if (!isVerifiedPaid(order)) return;

  const customer = getCurrentCustomer();

  if (
    !customer.id ||
    String(order.user_id) !== String(customer.id)
  ) {
    return;
  }

  // REMOVE PURCHASED CART ITEMS FIRST

  await removeVerifiedPayPalCartItems(order);

  // CLEAR EXISTING PAYMENT REFERENCES

  const key =
    `jcnPendingPayPal_${customer.id}`;

  try {

    const directKey =
      `jcnDirectPayPal_${customer.id}`;

    const direct = JSON.parse(
      sessionStorage.getItem(directKey) || "null"
    );

    if (
      order.checkout_request_id &&
      direct?.requestId === order.checkout_request_id
    ) {

      sessionStorage.removeItem(directKey);

    }

    const saved = JSON.parse(
      localStorage.getItem(key) || "null"
    );

    if (
      String(saved?.orderId) === String(order.id)
    ) {

      localStorage.removeItem(key);

    }

    if (
      localStorage.getItem("lastOrderId") ===
      String(order.id)
    ) {

      localStorage.removeItem("lastOrderId");

      localStorage.removeItem("lastOrderNumber");

      localStorage.removeItem("paypalOrderId");

    }

  } catch (error) {

    console.warn(
      "Payment reference cleanup:",
      error.message
    );

  }

}


async function handleCapstonePaymentReturn(url) {

    const requestId =
        url.searchParams.get("capstone_request_id");

    const paypalOrderId =
        url.searchParams.get("capstone_token");

    const authToken =
        localStorage.getItem("customerToken");

    try {

        if (!requestId || !paypalOrderId || !authToken) {
            throw new Error(
                "Missing payment reference or customer session."
            );
        }

        Swal.fire({

            title: "Verifying Payment",

            text: "Please do not close this page.",

            allowOutsideClick: false,

            allowEscapeKey: false,

            showConfirmButton: false,

            customClass: {
                popup: "jcn-popup"
            },

            didOpen: () => Swal.showLoading()
        });

        const response = await fetch(

            `${API_URL}/api/paypal/capstone/capture`,

            {

                method: "POST",

                headers: {

                    "Content-Type": "application/json",

                    Authorization:
                        "Bearer " + authToken
                },

                body: JSON.stringify({

                    request_id: requestId,

                    paypal_order_id: paypalOrderId
                })
            }
        );

        const result = await response.json();

        if (
            !response.ok ||
            !result.success ||
            result.test_mode !== true ||
            result.test_amount_paid !== 1
        ) {
            throw new Error(
                result.message ||
                "Test payment requires review."
            );
        }

        // Clear only the matching capstone attempt after verified capture. Never debit the cart.
        if (localStorage.getItem("customerToken") === authToken) {
            try {
                const customer = JSON.parse(localStorage.getItem("customerUser") || "null");
                const key = `checkoutSession_${customer?.id}`;
                const session = JSON.parse(sessionStorage.getItem(key) || "null");
                if (customer?.id && String(session?.customer_id) === String(customer.id) && session?.regularCheckoutAttempt?.capstone === true && session.regularCheckoutAttempt.requestId === requestId) {
                    delete session.regularCheckoutAttempt;
                    sessionStorage.setItem(key, JSON.stringify(session));
                    const attemptKey = `jcnCapstonePayPal_${customer.id}`;
                    if (JSON.parse(sessionStorage.getItem(attemptKey) || "null")?.requestId === requestId) sessionStorage.removeItem(attemptKey);
                }
            } catch { /* capture is verified; leave uncertain client state for review */ }
        }

        await Swal.fire({

            icon: "success",

            title: "Test Payment Successful",

            text:
                "Order value: " +
                formatCurrency(result.order_total) +
                " | PayPal test payment: " +
                formatCurrency(result.test_amount_paid) +
                ". No real fulfillment was created.",

            confirmButtonText: "OK",

            customClass: {

                popup: "jcn-popup",

                confirmButton: "jcn-confirm-btn"
            },

            buttonsStyling: false
        });

        try {

            await loadOrders();

        } catch (error) {

            console.warn(

                "PAYMENT HISTORY REFRESH:",

                error.message
            );
        }

        for (const key of [

            "capstone_payment",

            "capstone_request_id",

            "capstone_token"

        ]) {
            url.searchParams.delete(key);
        }

        history.replaceState(

            {},

            document.title,

            url.pathname + url.search + url.hash
        );

    } catch (error) {

        await showError(

            error.message +
            " Check your existing payment before paying again."
        );

        // Keep the references for safe reconciliation.
    }
}



/* ============================================
   STUDIO V2 CUSTOMIZED PAYPAL VERIFICATION
============================================ */

function isStudioPayPalOrder(order) {

    let items = order?.inventory_items;

    if (typeof items === "string") {
        try {
            items = JSON.parse(items);
        } catch {
            return false;
        }
    }

    return Array.isArray(items) &&
        items.some(item =>
            item.source === "studio-v2" ||
            item.is_customized === true ||
            Boolean(item.approved_design_id)
        );
}

function requireStudioPaymentLocalOrigin() {

    if (
        window.location.protocol !== "http:" ||
        window.location.hostname !== "127.0.0.1" ||
        window.location.port !== "5000"
    ) {
        throw new Error(
            "Customized payment verification is not available in this environment."
        );
    }
}

function isStudioPaymentVerified(order) {

    const totalMinor =
        Math.round(Number(order.total_amount) * 100);

    return (
        order.paypal_environment === "live" &&
        Boolean(order.paypal_verified_at) &&
        Boolean(order.paypal_order_id) &&
        Boolean(order.stock_reserved_at) &&
        Number.isSafeInteger(totalMinor) &&
        totalMinor > 0 &&
        Number(order.paypal_amount_minor) === totalMinor
    );
}

function studioPaymentCaptureEndpoint(order) {

    if (!isStudioPayPalOrder(order)) {
        return "/api/paypal/capture-order";
    }

    requireStudioPaymentLocalOrigin();

    return "/api/paypal/studio-v2/capture";
}

async function handleStudioPayPalReturn(url) {

    const state =
        url.searchParams.get("studio_paypal");

    if (!state) return false;

    try {

        requireStudioPaymentLocalOrigin();

        if (state === "cancelled") {

            await Swal.fire({
                icon: "info",
                title: "Payment Cancelled",
                text:
                    "Payment was not confirmed. Check My Orders before retrying."
            });

            return true;
        }

        if (state !== "returned") {
            throw new Error("Invalid payment return.");
        }

        const orderId =
            url.searchParams.get("order_id");

        const paypalId =
            url.searchParams.get("paypal_order_id");

        const uuid =
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

        if (
            !uuid.test(String(orderId || "")) ||
            !/^[A-Za-z0-9_-]{1,64}$/.test(
                String(paypalId || "")
            )
        ) {
            throw new Error(
                "Invalid payment reference."
            );
        }

        const token =
            localStorage.getItem("customerToken");

        const customer = getCurrentCustomer();

        if (!token || !customer?.id) {
            throw new Error("Please sign in again.");
        }

        let order =
            await fetchFreshPaymentOrder(orderId);

        if (
            !isStudioPayPalOrder(order) ||
            String(order.user_id) !== String(customer.id) ||
            order.paypal_order_id !== paypalId ||
            order.payment_method !== "PayPal"
        ) {
            throw new Error(
                "Payment reference does not match your order."
            );
        }

        if (!isVerifiedPaid(order)) {

            if (!isWaitingPayment(order)) {
                throw new Error(
                    "This payment requires reconciliation."
                );
            }

            const response = await fetch(
                API_URL +
                studioPaymentCaptureEndpoint(order),
                {
                    method: "POST",
                    cache: "no-store",
                    headers: {
                        "Content-Type": "application/json",
                        Authorization: "Bearer " + token
                    },
                    body: JSON.stringify({
                        system_order_id: orderId,
                        paypal_order_id: paypalId
                    })
                }
            );

            const data = await response.json();

            if (
                !response.ok ||
                !data.success ||
                !data.paypal_capture_id
            ) {
                throw new Error(
                    "Payment needs review. Do not pay again."
                );
            }

            order =
                await fetchFreshPaymentOrder(orderId);

            if (
                !isStudioPayPalOrder(order) ||
                String(order.user_id) !== String(customer.id) ||
                order.paypal_order_id !== paypalId ||
                order.paypal_capture_id !==
                    data.paypal_capture_id ||
                !isVerifiedPaid(order)
            ) {
                throw new Error(
                    "Payment is not yet confirmed in JCN."
                );
            }
        }

        if (
            localStorage.getItem("customerToken") !== token ||
            getCurrentCustomer().id !== customer.id
        ) {
            throw new Error(
                "Customer session changed."
            );
        }

        await clearVerifiedAttempt(order);

        await loadOrders();

        selectOrder(order.id);

        await Swal.fire({
            icon: "success",
            title: "Payment Verified",
            text:
                "Your customized order payment has been confirmed."
        });

        return true;

    } catch (error) {

        await showError(error.message);

        return true;

    } finally {

        for (const key of [
            "studio_paypal",
            "order_id",
            "paypal_order_id"
        ]) {
            url.searchParams.delete(key);
        }

        history.replaceState(
            {},
            document.title,
            url.pathname + url.search + url.hash
        );
    }
}

/* ============================================
   REGULAR PAYPAL RETURN VERIFICATION
============================================ */

async function handleRegularPayPalReturn(url) {
  const state = url.searchParams.get("regular_paypal");
  if (!state) return false;
  if (paymentBusy) return true;
  paymentBusy = true;

  try {
    if (state === "cancelled") {
      await Swal.fire({ icon: "info", title: "Returned from PayPal",
        text: "Payment was not confirmed. Check your existing order before paying again." });
      return true;
    }
    if (state !== "returned") throw new Error("Invalid PayPal return.");
    const orderId = url.searchParams.get("order_id");
    const paypalId = url.searchParams.get("paypal_order_id");
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuid.test(orderId || "") || !/^[A-Za-z0-9_-]{1,64}$/.test(paypalId || "")) {
      throw new Error("Invalid payment reference.");
    }
    const token = localStorage.getItem("customerToken");
    const customer = getCurrentCustomer();
    if (!token || !customer?.id) throw new Error("Please sign in again.");
    const checkSession = () => {
      if (localStorage.getItem("customerToken") !== token ||
          String(getCurrentCustomer().id) !== String(customer.id)) {
        throw new Error("Customer session changed.");
      }
    };
    const checkOrder = order => {
      if (!regularPayPalPricing(order) || String(order.id) !== orderId ||
          String(order.user_id) !== String(customer.id) || order.paypal_order_id !== paypalId) {
        throw new Error("Payment reference does not match your order.");
      }
    };
    let order = await fetchFreshPaymentOrder(orderId);
    checkSession();
    checkOrder(order);
    if (!isVerifiedPaid(order)) {
      if (!isWaitingPayment(order)) throw new Error("Payment requires reconciliation.");
      const attempt = JSON.parse(sessionStorage.getItem(`jcnDirectPayPal_${customer.id}`) || "null");
      if (!order.checkout_request_id || attempt?.requestId !== order.checkout_request_id) {
        throw new Error("Open your order and select Verify Existing Payment.");
      }
      checkSession();
      const response = await fetch(`${API_URL}/api/paypal/capture-order`, {
        method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ system_order_id: orderId, paypal_order_id: paypalId })
      });
      const data = await response.json();
      if (!response.ok || data.success !== true || String(data.order_id) !== orderId ||
          !data.paypal_capture_id || Number(data.paid_amount) !== 1) {
        throw new Error("Payment needs review. Do not pay again.");
      }
      checkSession();
      order = await fetchFreshPaymentOrder(orderId);
      checkSession();
      checkOrder(order);
      if (order.paypal_capture_id !== data.paypal_capture_id || !isVerifiedPaid(order)) {
        throw new Error("Payment is not yet confirmed in JCN.");
      }
    }
    checkSession();
    await clearVerifiedAttempt(order);
    await loadOrders();
    checkSession();
    selectOrder(order.id);
    await Swal.fire({ icon: "success", title: "Payment Verified!",
      text: "Your ₱1.00 PayPal payment has been successfully verified.",
      confirmButtonText: "View Order", customClass: { popup: "jcn-popup",
        title: "jcn-success-title", confirmButton: "jcn-confirm-btn" }, buttonsStyling: false });
    return true;
  } catch (error) {
    await showError(error.message);
    return true;
  } finally {
    paymentBusy = false;
    for (const key of ["regular_paypal", "order_id", "paypal_order_id"]) url.searchParams.delete(key);
    history.replaceState({}, document.title, url.pathname + url.search + url.hash);
  }
}

async function handlePaymentReturn() {
    if (await jcn128BulkReturn()) return;
    if (await handleRegularPayPalReturn(new URL(window.location.href))) return;


    if (
        await handleStudioPayPalReturn(
            new URL(window.location.href)
        )
    ) {
        return;
    }


    const capstoneUrl = new URL(window.location.href);

    if (
        capstoneUrl.searchParams.get("capstone_payment")
            === "verify"
    ) {

        await handleCapstonePaymentReturn(capstoneUrl);

        return;
    }

  const url = new URL(window.location.href);
  const payment = url.searchParams.get("payment");
  if (!payment) return;
  try {
    const id = url.searchParams.get("order_id");
    if (!id) throw new Error("Payment needs review. Check My Orders and PayPal activity before paying again.");
    const order = await fetchFreshPaymentOrder(id);
    if (!isVerifiedPaid(order)) throw new Error("Payment is not yet confirmed in JCN. Do not pay again until reviewed.");
    await clearVerifiedAttempt(order);
    await loadOrders();
    selectOrder(order.id);
    await Swal.fire({ icon: "success", title: "Payment Verified", text: `Payment recorded for ${order.order_number || order.id}.`, confirmButtonText: "OK", customClass: { popup: "jcn-popup", confirmButton: "jcn-confirm-btn" }, buttonsStyling: false });
  } catch (error) { await showError(error.message); }
  finally {
    for (const key of ["payment", "order_id", "order_number"]) url.searchParams.delete(key);
    history.replaceState({}, document.title, url.pathname + url.search + url.hash);
  }
}

async function verifyExistingPayment(orderId) {
  if (paymentBusy) return;
  paymentBusy = true;
  try {
    const token = localStorage.getItem("customerToken");
    const customer = getCurrentCustomer();
    if (!token || !customer?.id) throw new Error("Please sign in again.");
    const checkSession = () => {
      if (localStorage.getItem("customerToken") !== token ||
          String(getCurrentCustomer().id) !== String(customer.id)) throw new Error("Customer session changed.");
    };
    const order = await fetchFreshPaymentOrder(orderId);
    checkSession();
    if (isVerifiedPaid(order)) { await clearVerifiedAttempt(order); showSuccess("Payment already verified."); await loadOrders(); return; }
    if (isBulkStudioPaymentOrder(order) || (!isStudioPayPalOrder(order) && !regularPayPalPricing(order)) ||
        !isWaitingPayment(order) || !order.paypal_order_id) throw new Error("Payment needs manual review. Contact JCN support.");
    const amount = isRegularPayPalOrder(order) ? 1 : Number(order.total_amount);
    const result = await Swal.fire({ icon: "question", title: "Verify Existing PayPal Payment",
      text: `Check the existing ${formatCurrency(amount)} transaction. If already approved, the server may complete its capture. No new PayPal order will be created.`,
      showCancelButton: true, confirmButtonText: "Verify Existing Payment", cancelButtonText: "Cancel" });
    if (!result.isConfirmed) return;
    checkSession();
    const response = await fetch(`${API_URL}${studioPaymentCaptureEndpoint(order)}`, {
      method: "POST", cache: "no-store", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ system_order_id: order.id, paypal_order_id: order.paypal_order_id }) });
    const data = await response.json();
    if (!response.ok || !data.success || !data.paypal_capture_id ||
        (isRegularPayPalOrder(order) && (String(data.order_id) !== String(order.id) || Number(data.paid_amount) !== 1))) {
      throw new Error("Payment needs review. Do not pay again.");
    }
    checkSession();
    const updated = await fetchFreshPaymentOrder(order.id);
    checkSession();
    if (!isVerifiedPaid(updated) || updated.paypal_order_id !== order.paypal_order_id ||
        updated.paypal_capture_id !== data.paypal_capture_id ||
        (isRegularPayPalOrder(order) && !isRegularPayPalOrder(updated))) {
      throw new Error("Payment is not yet confirmed. Contact JCN support.");
    }
    await clearVerifiedAttempt(updated);
    await loadOrders();
    showSuccess("Payment verified successfully.");
  } catch (error) { await showError(error.message); }
  finally { paymentBusy = false; }
}

async function continueToPay(orderId) {
  if (paymentBusy) return;
  paymentBusy = true;
  try {
    const order = await fetchFreshPaymentOrder(orderId);
    if (isVerifiedPaid(order)) { await clearVerifiedAttempt(order); await loadOrders(); showSuccess("Payment already verified."); return; }
    if (!isWaitingPayment(order)) throw new Error("This order is not awaiting PayPal payment.");

    if (isStudioPayPalOrder(order)) {
        return await resumeStudioPayment(order);
    }
    if (!isRegularPayPalOrder(order)) throw new Error("Historical PayPal order requires support review.");
    throw new Error("Regular PayPal resume is not yet available. Check your existing payment before retrying.");
  } catch (error) { await showError(error.message); await loadOrders(); }
  finally { paymentBusy = false; }
}

/* ============================================
   SUCCESS TOAST
============================================ */

function showSuccess(message) {
  const existing = document.querySelector(".jcn-success-toast");

  if (existing) existing.remove();

  const toast = document.createElement("div");

  toast.className = "jcn-success-toast";

  toast.innerHTML = `
    <i class="fa-solid fa-circle-check"></i>
    <span>${escapeHtml(message)}</span>
  `;

  document.body.appendChild(toast);

  requestAnimationFrame(() => {
    toast.classList.add("show");
  });

  setTimeout(() => {
    toast.classList.remove("show");

    setTimeout(() => {
      toast.remove();
    }, 300);
  }, 2500);
}

/* ============================================
   ERROR ALERT
============================================ */

async function showError(message) {
  await Swal.fire({
    icon: "error",
    title: "Error",
    text: String(message || "An error occurred."),
    confirmButtonText: "OK",
    customClass: {
      popup: "jcn-popup",
      confirmButton: "jcn-confirm-btn"
    },
    buttonsStyling: false
  });
}

/* ============================================
   FORMAT CURRENCY
============================================ */

function formatCurrency(amount) {
  return new Intl.NumberFormat("en-PH", {
    style: "currency",
    currency: "PHP",
    minimumFractionDigits: 2
  }).format(Number(amount) || 0);
}

/* ============================================
   FORMAT ORDER DATE
============================================ */

function formatDate(value) {
  if (!value) return "N/A";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return String(value);
  }

  return date.toLocaleDateString("en-PH", {
    timeZone: "Asia/Manila",
    month: "short",
    day: "numeric",
    year: "numeric"
  });
}

/* ============================================
   FORMAT TRACKING DATE
============================================ */

function formatTrackingDate(value) {
  if (!value) return "Waiting for update";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return String(value);
  }

  return date.toLocaleString("en-PH", {
    timeZone: "Asia/Manila",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true
  });
}

/* ============================================
   HTML SECURITY
============================================ */

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

/* ============================================
   GLOBAL FUNCTIONS
============================================ */

window.selectOrder = selectOrder;
window.cancelOrder = cancelOrder;
window.completeOrder = completeOrder;
window.continueToPay = continueToPay;
window.toggleJntHistory = toggleJntHistory;
window.loadOrders = loadOrders;


/* ============================================
   JCN ORDERS — MOBILE SIDEBAR NAVIGATION
   Uses existing .sidebar and .main elements.
============================================ */
(() => {
  function initializeOrdersMobileSidebar() {
    const sidebar = document.querySelector('.sidebar');
    const main = document.querySelector('.main');
    if (!sidebar || !main) return;
    if (document.getElementById('jcnOrdersMenuToggle')) return;

    const bar = document.createElement('div');
    bar.className = 'jcn-orders-mobile-bar';
    bar.innerHTML = `
      <button type="button" id="jcnOrdersMenuToggle"
        class="jcn-orders-menu-toggle" aria-label="Open navigation menu"
        aria-expanded="false" aria-controls="jcnOrdersSidebar">
        <i class="fa-solid fa-bars" aria-hidden="true"></i>
      </button>
      <span class="jcn-orders-mobile-logo" aria-hidden="true">J</span>
      <span class="jcn-orders-mobile-name">JCN Apparel</span>
    `;
    main.prepend(bar);
    const toggle = bar.querySelector('.jcn-orders-menu-toggle');

    if (!sidebar.id) sidebar.id = 'jcnOrdersSidebar';
    toggle.setAttribute('aria-controls', sidebar.id);

    let close = sidebar.querySelector('.jcn-orders-sidebar-close');
    if (!close) {
      close = document.createElement('button');
      close.type = 'button';
      close.className = 'jcn-orders-sidebar-close';
      close.setAttribute('aria-label', 'Close navigation menu');
      close.innerHTML = '&times;';
      sidebar.prepend(close);
    }

    let overlay = document.querySelector('.jcn-orders-menu-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 'jcn-orders-menu-overlay';
      document.body.appendChild(overlay);
    }

    function closeMenu() {
      document.body.classList.remove('jcn-orders-menu-open');
      toggle.setAttribute('aria-expanded', 'false');
      toggle.setAttribute('aria-label', 'Open navigation menu');
    }
    function openMenu() {
      if (window.innerWidth > 800) return;
      document.body.classList.add('jcn-orders-menu-open');
      toggle.setAttribute('aria-expanded', 'true');
      toggle.setAttribute('aria-label', 'Close navigation menu');
    }

    toggle.addEventListener('click', event => {
      event.preventDefault();
      if (document.body.classList.contains('jcn-orders-menu-open')) closeMenu();
      else openMenu();
    });
    close.addEventListener('click', closeMenu);
    overlay.addEventListener('click', closeMenu);
    sidebar.querySelectorAll('.menu a').forEach(link => {
      link.addEventListener('click', closeMenu);
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') closeMenu();
    });
    window.addEventListener('resize', () => {
      if (window.innerWidth > 800) closeMenu();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeOrdersMobileSidebar);
  } else {
    initializeOrdersMobileSidebar();
  }
})();

// A provider return is not a receipt. Never use query parameters as payment evidence.
async function jcn128BulkReturn(){
 const url=new URL(window.location.href),mode=url.searchParams.get('jcn_bulk_return');
 if(mode===null)return false;
 const clean=()=>{for(const k of ['jcn_bulk_return','token','PayerID'])url.searchParams.delete(k);history.replaceState({},document.title,url.pathname+url.search+url.hash);};
 try{
  if(window.location.protocol!=='http:'||!['localhost','127.0.0.1'].includes(window.location.hostname)||!['5000','5500'].includes(window.location.port))return true;
  const saved=JSON.parse(sessionStorage.getItem('jcn128BulkReturn')||'null'),customer=getCurrentCustomer();
  if(!saved||String(customer.id)!==saved.customerId||!['deposit','balance'].includes(saved.stage)||!(/^[0-9a-f-]{36}$/).test(saved.orderId)||!(/^[A-Za-z0-9_-]{1,64}$/).test(saved.paypalId)||!allOrders.some(o=>String(o.id)===saved.orderId&&String(o.user_id)===saved.customerId&&isBulkStudioPaymentOrder(o)))throw Error('Sandbox return requires manual order review.');
  selectOrder(saved.orderId);
  if(mode==='cancel'){await Swal.fire({icon:'info',title:'Sandbox approval cancelled',text:'No capture was submitted by this return. Check the existing order before retrying.'});return true;}
  if(mode!=='approved'||url.searchParams.get('token')!==saved.paypalId)throw Error('Sandbox reference mismatch. Verify the existing payment from My Orders.');
  const result=await Swal.fire({icon:'question',title:'Verify existing sandbox payment?',text:'The server will check the existing approved transaction. This does not create a new PayPal order.',showCancelButton:true});
  if(!result.isConfirmed)return true;
  const token=localStorage.getItem('customerToken');if(!token||String(getCurrentCustomer().id)!==saved.customerId)throw Error('Session changed.');
  const res=await fetch('/api/customer/studio-v2/bulk-local/orders/'+encodeURIComponent(saved.orderId)+'/capture',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({stage:saved.stage,paypal_id:saved.paypalId})});
  const data=await res.json();if(!res.ok||data.success!==true||data.local_sandbox!==true||data.actual_payments_enabled!==false||data.result?.order_id!==saved.orderId||data.result?.stage!==saved.stage||!['Partially Paid','Paid'].includes(data.result.payment_status))throw Error('Capture not confirmed. Request reconciliation before paying again.');
  sessionStorage.removeItem('jcn128BulkReturn');await loadOrders();selectOrder(saved.orderId);await Swal.fire({icon:'success',title:'Sandbox payment verified',text:'The ledger has been refreshed.'});
 }catch(e){await Swal.fire({icon:'warning',title:'Sandbox payment needs review',text:e.message});}
 finally{clean();}
 return true;
}


// Read only: the original payment ledger intentionally rejects cancelled orders.
async function jcn129ClosedReceipt(order,requestId){
 if(window.location.protocol!=='http:'||!['localhost','127.0.0.1'].includes(window.location.hostname)||!['5000','5500'].includes(window.location.port))return;
 const token=localStorage.getItem('customerToken');if(!token)return;
 try{const r=await fetch('/api/customer/studio-v2/bulk-local/orders/'+encodeURIComponent(order.id)+'/refund-status',{cache:'no-store',headers:{Authorization:'Bearer '+token}});if(!r.ok)return;const d=await r.json(),v=d.result;
  if(requestId!==bulkLedgerRequestId||selectedOrderId!==String(order.id)||!allOrders.includes(order)||localStorage.getItem('customerToken')!==token||d.success!==true||d.local_sandbox!==true||d.actual_payments_enabled!==false||v?.order_id!==order.id||v.status!=='refund-confirmed'||v.hold!==true||!Number.isSafeInteger(v.captured_minor)||v.captured_minor<=0||v.refunded_minor!==v.captured_minor||v.net_paid_minor!==0)return;
  const target=document.getElementById('bulkLedgerSummary');if(target)target.textContent='Sandbox refund receipt: PHP '+(v.refunded_minor/100).toFixed(2)+' verified refunded. No remaining payment. Order cancelled.';
 }catch{}
}
