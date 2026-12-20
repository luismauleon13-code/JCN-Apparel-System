/* ==========================================
   JCN CUSTOMER CART
   STOCK VALIDATION AND CHECKOUT SESSION
========================================== */

const CART_API_BASE =
  ["localhost", "127.0.0.1"].includes(location.hostname) &&
  location.port === "5500"
    ? (window.location.origin + "")
    : "";

const CART_PRODUCTS_API =
  `${CART_API_BASE}/api/customer/products`;

let cart = [];
let selectedCartIndexes = new Set();
let liveProducts = new Map();

let stockLoaded = false;
let stockLoading = false;
let checkoutBusy = false;


/* ==========================================
   CUSTOMER STORAGE
========================================== */

function getCartCustomer() {
  try {
    return JSON.parse(
      localStorage.getItem("customerUser") || "{}"
    );
  } catch {
    return {};
  }
}

function getCustomerCartKey() {
  const customer = getCartCustomer();

  return customer.id
    ? `customerCart_${customer.id}`
    : null;
}

function getSavedCart() {
  const key = getCustomerCartKey();

  if (!key) return [];

  try {
    const data = JSON.parse(
      localStorage.getItem(key) || "[]"
    );

    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function saveCart() {
  const key = getCustomerCartKey();

  if (!key) return;

  localStorage.setItem(key, JSON.stringify(cart));

  renderCart();
}

function escapeCartHTML(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function cartMoney(value) {
  return `₱${Number(value || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function cartQuantity(item) {
  return Math.max(
    1,
    Math.floor(Number(item.quantity) || 1)
  );
}

function cartArray(value) {
  try {
    const data = typeof value === "string"
      ? JSON.parse(value)
      : value;

    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}


/* ==========================================
   ALERT AND SESSION
========================================== */

async function showAlert(icon, title, text) {
  return Swal.fire({
    icon,
    title,
    text,
    confirmButtonText: "OK",
    customClass: {
      popup: "jcn-popup",
      title: icon === "error"
        ? "jcn-error-title"
        : icon === "success"
          ? "jcn-success-title"
          : "jcn-warning-title",
      confirmButton: "jcn-confirm-btn"
    },
    buttonsStyling: false
  });
}

function checkLogin() {
  if (
    localStorage.getItem("customerToken") &&
    getCartCustomer().id
  ) {
    return true;
  }

  showAlert(
    "warning",
    "Login Required",
    "Please login first."
  ).then(() => {
    window.location.href = "user-login.html";
  });

  return false;
}


/* ==========================================
   PRODUCT AVAILABILITY
========================================== */

function getCartProduct(item) {
  return liveProducts.get(
    String(item.product_id || item.id || "")
  );
}

function getCartSizes(product) {
  return cartArray(product?.sizes)
    .filter(size =>
      size &&
      typeof size.size === "string" &&
      size.qty !== null &&
      size.qty !== "" &&
      Number.isSafeInteger(Number(size.qty)) &&
      Number(size.qty) >= 0
    )
    .map(size => ({
      size: size.size,
      qty: Number(size.qty)
    }));
}


function isCustomizedCartItem(item) {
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
      item.studio_approval ||
      item.model_id
    )
  );
}


function getSizeStock(item, size = item.size) {
  const product = getCartProduct(item);

  if (!product) return 0;

  if (product.inventory_mode === "variant") {
    if (!item.color || !window.JCNVariantAvailability) return 0;
    return window.JCNVariantAvailability.stock(product, size, item.color);
  }
  const row = getCartSizes(product).find(
    entry => String(entry.size) === String(size)
  );

  return row?.qty || 0;
}

function getReservedCartQty(index, size) {
  const item = cart[index];

  if (!item) return 0;

  const productId = String(
    item.product_id || item.id || ""
  );

  const exact = getCartProduct(item)?.inventory_mode === "variant";
  return cart.reduce((total, current, i) => {
    if (
      i === index ||
      !selectedCartIndexes.has(i)
    ) {
      return total;
    }

    const currentId = String(
      current.product_id || current.id || ""
    );

    if (
      currentId === productId &&
      (!exact || current.color === item.color) &&
      String(current.size) === String(size)
    ) {
      return total + cartQuantity(current);
    }

    return total;
  }, 0);
}

function getCartAvailability(index) {
  const item = cart[index];

  if (!stockLoaded) {
    return {
      valid: false,
      className: "unverified-stock",
      message: "Stock not verified"
    };
  }

  const product = getCartProduct(item);

  if (!product) {
    return {
      valid: false,
      className: "out-of-stock",
      message: "Product no longer available"
    };
  }

  const stock = getSizeStock(item);

  const colors = cartArray(product.colors);

  if (
    item.color &&
    colors.length &&
    !colors.includes(item.color)
  ) {
    return {
      valid: false,
      className: "out-of-stock",
      message: "Selected color is unavailable"
    };
  }

  if (stock <= 0) {
    return {
      valid: false,
      className: "out-of-stock",
      message: "Out of stock for this selection"
    };
  }

  const reserved = getReservedCartQty(index, item.size);

  if (cartQuantity(item) + reserved > stock) {
    return {
      valid: false,
      className: "out-of-stock",
      message: `Only ${stock} available for this selection`
    };
  }

  return {
    valid: true,
    className: stock <= 5 ? "low-stock" : "in-stock",
    message: stock <= 5
      ? `Low stock — ${stock} left`
      : `In stock — ${stock} available`
  };
}


/* ==========================================
   PRODUCT PRICE
========================================== */

function syncCartProductPrices() {
  cart.forEach(item => {
    const product = getCartProduct(item);

    if (!product) return;

    item.weight_grams = product.weight_grams;

    // Preserve customized pricing.
    if (isCustomizedCartItem(item)) return;

    const price = Number(product.price);
    const percent = Number(product.sale_percent || 0);

    if (!Number.isFinite(price) || price < 0) return;

    let saleEnd = String(product.sale_end || "").trim();

    if (/^\d{4}-\d{2}-\d{2}$/.test(saleEnd)) {
      saleEnd += "T23:59:59.999+08:00";
    } else if (
      saleEnd &&
      !/(Z|[+-]\d{2}:?\d{2})$/i.test(saleEnd)
    ) {
      saleEnd = saleEnd.replace(" ", "T") + "+08:00";
    }

    const saleActive =
      percent >= 1 &&
      percent <= 100 &&
      Number.isFinite(Date.parse(saleEnd)) &&
      Date.parse(saleEnd) > Date.now();

    item.original_price = price;
    item.sale_percent = saleActive ? percent : 0;

    item.price = Number(
      (
        saleActive
          ? price * (1 - percent / 100)
          : price
      ).toFixed(2)
    );
  });
}

async function refreshCartStock() {
  if (stockLoading) return false;

  stockLoading = true;
  stockLoaded = false;

  const button =
    document.getElementById("refreshStockBtn");

  if (button) button.disabled = true;

  updateSummary();

  try {
    const response = await fetch(CART_PRODUCTS_API, {
      headers: {
        Authorization:
          `Bearer ${localStorage.getItem("customerToken") || ""}`
      },
      cache: "no-store"
    });

    const data = await response.json();

    if (!response.ok || data.success === false) {
      throw new Error(
        data.message || "Unable to verify product stock."
      );
    }

    const products = Array.isArray(data)
      ? data
      : data.products;

    if (!Array.isArray(products)) {
      throw new Error("Invalid product data.");
    }

    liveProducts = new Map(
      products.map(product => [
        String(product.id),
        product
      ])
    );

    stockLoaded = true;

    syncCartProductPrices();
    saveCart();

    return true;

  } catch (error) {
    console.error("CART STOCK ERROR:", error);

    stockLoaded = false;
    renderCart();

    return false;

  } finally {
    stockLoading = false;

    if (button) button.disabled = false;

    updateSummary();
  }
}


/* ==========================================
   CART SIZE SELECTOR
========================================== */

function renderCartSizeOptions(item) {
  const product = getCartProduct(item);
  const sizes = getCartSizes(product).map(row => ({...row, qty:getSizeStock(item,row.size)}));

  const currentSize = String(item.size || "N/A");

  if (!sizes.some(size => size.size === currentSize)) {
    sizes.unshift({
      size: currentSize,
      qty: 0
    });
  }

  return sizes.map(size => `
    <option
      value="${escapeCartHTML(size.size)}"
      ${size.size === currentSize ? "selected" : ""}
      ${size.qty <= 0 && size.size !== currentSize
        ? "disabled"
        : ""}
    >
      ${escapeCartHTML(size.size)}
      ${size.qty <= 0 ? " — Out of stock" : ` (${size.qty})`}
    </option>
  `).join("");
}

async function changeCartSize(index, newSize) {
  const item = cart[index];

  if (!item || !stockLoaded) return;

  // Customized sizes may require artwork revalidation.
  if (isCustomizedCartItem(item)) {
    renderCart();

    return showAlert(
      "warning",
      "Customized Product",
      "Please edit the size in the customization studio."
    );
  }

  const stock = getSizeStock(item, newSize);

  const reserved = getReservedCartQty(index, newSize);

  const available = stock - reserved;

  if (available <= 0) {
    renderCart();

    return showAlert(
      "warning",
      "Out of Stock",
      "Please select another available size."
    );
  }

  const newQty = Math.min(
    cartQuantity(item),
    available
  );

  const productId = item.product_id || item.id;

  const existingIndex = cart.findIndex((current, i) =>
    i !== index &&
    !isCustomizedCartItem(current) &&
    String(current.product_id || current.id) ===
      String(productId) &&
    current.size === newSize &&
    current.color === item.color
  );

  if (existingIndex !== -1) {
    const existing = cart[existingIndex];

    if (cartQuantity(existing) + newQty > stock) {
      renderCart();

      return showAlert(
        "warning",
        "Insufficient Stock",
        "The combined quantity exceeds available stock."
      );
    }

    existing.quantity =
      cartQuantity(existing) + newQty;

    if (selectedCartIndexes.has(index)) {
      selectedCartIndexes.add(existingIndex);
    }

    removeItem(index);
    return;
  }

  item.size = newSize;
  item.quantity = newQty;

  item.cartKey =
    `${productId}-${newSize}-${item.color}`;

  saveCart();
}


/* ==========================================
   RENDER CART
========================================== */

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
// A group checkbox always represents every original variant index.
function jcnSelectGroup(indexes, checked) {
  indexes.forEach(index => checked ? selectedCartIndexes.add(index) : selectedCartIndexes.delete(index));
}
function jcnRemoveGroup(indexes) {
  const removed = new Set(indexes);
  const next = [], selection = new Set();
  cart.forEach((item, index) => {
    if (removed.has(index)) return;
    if (selectedCartIndexes.has(index)) selection.add(next.length);
    next.push(item);
  });
  cart = next;
  selectedCartIndexes = selection;
  saveCart();
}
function jcnRenderApprovedGroup(group) {
  const indexes = group.indexes;
  const index = indexes[0], item = cart[index];
  const quantity = indexes.reduce((sum, i) => sum + cartQuantity(cart[i]), 0);
  const subtotal = indexes.reduce((sum, i) => sum + Number(cart[i].price || 0) * cartQuantity(cart[i]), 0);
  const valid = indexes.every(i => getCartAvailability(i).valid);
  const node = document.createElement("div");
  node.className = "cart-item jcn-approved-group" + (valid ? "" : " cart-unavailable");
  node.dataset.jcnStudioCartKey = String(item.cartKey || "");
  node.dataset.jcnCartIndex = String(index);
  node.dataset.jcnGroupCount = String(indexes.length);
  node.innerHTML = `
    <input type="checkbox" class="cart-select" data-index="${index}" aria-label="Select entire approved design">
    <img class="cart-product-image" alt="Approved garment preview">
    <div class="item-info">
      <h3>${escapeCartHTML(item.title || "Customized Garment")}</h3>
      <p class="jcn-group-meta">${quantity >= 10 ? "Bulk order" : "Customized order"} · ${quantity} pieces · ${indexes.length} variant(s)</p>
      <p>Size, color and quantity are locked to the approved design.</p>
      <div class="jcn-variant-list" aria-label="Approved variants">
        ${indexes.map(i => {
          const v = cart[i], a = getCartAvailability(i), qty = cartQuantity(v);
          return `<div class="jcn-variant-row"><div><strong>${escapeCartHTML(v.color || "N/A")} · ${escapeCartHTML(v.size || "N/A")}</strong><p class="stock-status ${a.className}">${escapeCartHTML(a.message)}</p></div><span>Qty: ${qty}</span><strong>${cartMoney(Number(v.price || 0) * qty)}</strong></div>`;
        }).join("")}
      </div>
      <div class="jcn-group-total"><span>Total · ${quantity} pieces</span><strong>${cartMoney(subtotal)}</strong></div>
    </div>
    <div class="item-actions"><button type="button" class="remove-btn"><i class="fa-solid fa-trash"></i> Remove Design</button></div>`;
  const image = node.querySelector(".cart-product-image");
  image.src = item.image || item.product_image || getCartProduct(item)?.product_image || "../../logo.png";
  image.onerror = () => { image.onerror = null; image.src = "../../logo.png"; };
  const checkbox = node.querySelector(".cart-select");
  checkbox.checked = indexes.every(i => selectedCartIndexes.has(i));
  checkbox.indeterminate = !checkbox.checked && indexes.some(i => selectedCartIndexes.has(i));
  checkbox.addEventListener("change", event => { jcnSelectGroup(indexes, event.target.checked); renderCart(); });
  node.querySelector(".remove-btn").addEventListener("click", () => jcnRemoveGroup(indexes));
  return node;
}

function renderCart() {
  const container = document.getElementById("cartItems");
  const count = document.getElementById("cartCount");

  if (!container) return;

  if (count) {
    const groups = jcnDisplayGroups(cart).length;
    count.textContent = `${groups} ${groups === 1 ? "item" : "items"}`;
  }

  container.innerHTML = "";

  if (!cart.length) {
    container.innerHTML =
      '<p class="empty">Your cart is empty.</p>';

    updateSelectAll();
scheduleShippingQuote();

    return;
  }

  jcnDisplayGroups(cart).forEach(group => {
    if (group.key) {
      container.appendChild(jcnRenderApprovedGroup(group));
      return;
    }
    const index = group.indexes[0], item = cart[index];
    const studioLocked = item.source === "studio-v2";
    const availability = getCartAvailability(index);
    const stock = getSizeStock(item);
    const quantity = cartQuantity(item);

    const weight = Number(item.weight_grams);

    const weightText =
      Number.isSafeInteger(weight) && weight > 0
        ? `${(weight / 1000).toFixed(3)} kg / piece`
        : "Weight not set";

    const element = document.createElement("div");

    element.dataset.jcnCartIndex = String(index);
    // Identify the exact customized cart variant.
if (item.source === "studio-v2") {
  element.dataset.jcnStudioCartKey =
    String(item.cartKey || "");
}

    element.className = availability.valid
      ? "cart-item"
      : "cart-item cart-unavailable";

    element.innerHTML = `
      <input
        type="checkbox"
        class="cart-select"
        data-index="${index}"
        aria-label="Select product"
        ${selectedCartIndexes.has(index) ? "checked" : ""}
      >

      <img
        alt="Product"
        class="cart-product-image"
      >

      <div class="item-info">

        <h3>
          ${escapeCartHTML(item.title || "Untitled Product")}
        </h3>

        ${studioLocked ? '<p class="stock-status">Studio V2 - Approved design preview</p><p>Size, color and quantity are locked.</p>' : ""}

        <div class="cart-size-field">

          <label for="cartSize${index}">Size:</label>

          <select
            id="cartSize${index}"
            class="cart-size-select"
            ${!stockLoaded ||
              !getCartProduct(item) ||
              isCustomizedCartItem(item)
              ? "disabled"
              : ""}
          >
            ${renderCartSizeOptions(item)}
          </select>

        </div>

        <p>
          Color: ${escapeCartHTML(item.color || "N/A")}
        </p>

        <p class="stock-status ${availability.className}">
          ${escapeCartHTML(availability.message)}
        </p>

        <p class="cart-item-weight">
          ${weightText}
        </p>

        <p class="item-price">
          ${cartMoney(item.price)}
        </p>

      </div>

      <div class="item-actions">

        <div class="qty-box">

          <button
            type="button"
            class="qty-minus"
            aria-label="Decrease quantity"
            ${studioLocked || quantity <= 1 ? "disabled" : ""}
          >−</button>

          <input
            type="number"
            class="qty-input"
            aria-label="Quantity"
            value="${quantity}"
            min="1"
            step="1"
            ${studioLocked ? "disabled" : ""}
            ${stock > 0 ? `max="${stock}"` : ""}
          >

          <button
            type="button"
            class="qty-plus"
            aria-label="Increase quantity"
            ${studioLocked || !stockLoaded || quantity >= stock
              ? "disabled"
              : ""}
          >+</button>

        </div>

        <button type="button" class="remove-btn">
          <i class="fa-solid fa-trash"></i>
          ${studioLocked ? "Remove Design" : "Remove"}
        </button>

      </div>
    `;

    const image = element.querySelector(
      ".cart-product-image"
    );

    image.src =
      item.image ||
      item.product_image ||
      getCartProduct(item)?.product_image ||
      "../../logo.png";

    image.onerror = () => {
      image.onerror = null;
      image.src = "../../logo.png";
    };

    element.querySelector(".cart-select")
      .addEventListener("change", event => {
        if (event.target.checked) {
          selectedCartIndexes.add(index);
        } else {
          selectedCartIndexes.delete(index);
        }

        renderCart();
      });

    element.querySelector(".cart-size-select")
      .addEventListener("change", event => {
        changeCartSize(index, event.target.value);
      });

    element.querySelector(".qty-minus")
      .addEventListener("click", () => {
        changeQty(index, -1);
      });

    element.querySelector(".qty-plus")
      .addEventListener("click", () => {
        changeQty(index, 1);
      });

    element.querySelector(".qty-input")
      .addEventListener("change", event => {
        setQty(index, event.target.value);
      });

    element.querySelector(".remove-btn")
      .addEventListener("click", () => {
        removeItem(index);
      });

    container.appendChild(element);
});

updateSelectAll();
scheduleShippingQuote();
}


/* ==========================================
   QUANTITY AND REMOVE ITEMS
========================================== */

function changeQty(index, amount) {
  if (!cart[index]) return;

  setQty(
    index,
    cartQuantity(cart[index]) + amount
  );
}

async function setQty(index, value) {
  const item = cart[index];

  if (!item) return;

  if (item.source === "studio-v2") {

    renderCart();

    return showAlert(
      "warning",
      "Approved Design Locked",
      "Change quantity in the customization studio and submit a new review."
    );
  }

  const quantity = Number(value);
  const current = cartQuantity(item);

  if (
    !Number.isSafeInteger(quantity) ||
    quantity < 1
  ) {
    renderCart();
    return;
  }

  const stock = getSizeStock(item);
  const reserved = getReservedCartQty(index, item.size);

  // Allow reducing quantities even if stock changed.
  if (
    quantity > current &&
    (
      !stockLoaded ||
      quantity + reserved > stock
    )
  ) {
    renderCart();

    return showAlert(
      "warning",
      "Insufficient Stock",
      "The requested quantity is not available."
    );
  }

  item.quantity = quantity;
  saveCart();
}

function removeItem(index) {
  if (!cart[index]) return;
  const key = jcnApprovedGroupKey(cart[index]);
  const group = jcnDisplayGroups(cart).find(g => key ? g.key === key : g.indexes.includes(index));
  if (group) jcnRemoveGroup(group.indexes);
}

function getSelectedItems() {
  return cart.filter((item, index) =>
    selectedCartIndexes.has(index)
  );
}

function updateSelectAll() {
  const selectAll = document.getElementById("selectAllCart");

  if (!selectAll) return;

  selectAll.disabled = !cart.length;

  selectAll.checked =
    cart.length > 0 &&
    selectedCartIndexes.size === cart.length;

  selectAll.indeterminate =
    selectedCartIndexes.size > 0 &&
    selectedCartIndexes.size < cart.length;
}


/* ==========================================
   SHIPPING ADDRESS
========================================== */

function getCartShippingAddress() {
  const customer = getCartCustomer();

  const address = customer.address;

  if (typeof address === "string") {
    return address;
  }

  const details =
    address && typeof address === "object"
      ? address
      : customer;

  return [
    details.house_street,
    details.barangay,
    details.city,
    details.province
  ].filter(Boolean).join(", ");
}


/* ==========================================
   SHIPPING QUOTE

   Backend shipping quote integration is
   required before checkout is enabled.
========================================== */

let cartShippingQuote = null;
let shippingQuoteKey = "";

let shippingLoading = false;
let shippingErrorMessage = "";
let shippingRequestId = 0;
let shippingRefreshTimer = null;

function getShippingQuoteKey() {
  return JSON.stringify({
    address: getCartShippingAddress(),
    items: getSelectedItems().map(item => ({
      product_id: item.product_id || item.id,
      size: item.size,
      color: item.color,
      quantity: cartQuantity(item)
    }))
  });
}

/* ==========================================
   FETCH J&T SHIPPING QUOTE
========================================== */

async function refreshShippingQuote() {
  const requestId = ++shippingRequestId;

  cartShippingQuote = null;
  shippingQuoteKey = "";
  shippingErrorMessage = "";

  const items = getSelectedItems();

 if (!items.length || !stockLoaded) {
    shippingLoading = false;
    updateSummary();
    return false;
  }

  const invalid = [...selectedCartIndexes].some(
    index => !getCartAvailability(index).valid
  );

  if (invalid) {
    shippingLoading = false;
    updateSummary();
    return false;
  }

  const requestKey = getShippingQuoteKey();

  shippingLoading = true;

  updateSummary();

  try {

    const response = await fetch(
      `${CART_API_BASE}/api/customer/shipping-quote`,
      {
        method: "POST",
        cache: "no-store",

        headers: {
          "Content-Type": "application/json",

          Authorization:
            `Bearer ${localStorage.getItem("customerToken") || ""}`
        },

        body: JSON.stringify({
          items: items.map(item => ({
            product_id: item.product_id || item.id,
            size: item.size,
            quantity: cartQuantity(item)
          }))
        })
      }
    );

    const data = await response.json();

    // Ignore outdated responses.

    if (
      requestId !== shippingRequestId ||
      requestKey !== getShippingQuoteKey()
    ) {
      return false;
    }

    if (
      !response.ok ||
      !data.success ||
      !data.quote
    ) {
      throw new Error(
        data.message ||
        "Cannot calculate shipping fee."
      );
    }

    const fee = Number(data.quote.delivery_fee);

    if (
      !Number.isFinite(fee) ||
      fee < 0
    ) {
      throw new Error("Invalid shipping quote.");
    }

    cartShippingQuote = data.quote;
    shippingQuoteKey = requestKey;

    return true;

  } catch (error) {

    if (requestId === shippingRequestId) {

      shippingErrorMessage = error.message;

      cartShippingQuote = null;
      shippingQuoteKey = "";

    }

    console.error(
      "SHIPPING QUOTE ERROR:",
      error
    );

    return false;

  } finally {

    if (requestId === shippingRequestId) {

      shippingLoading = false;

      updateSummary();

    }

  }
}


/* ==========================================
   AUTOMATIC SHIPPING REFRESH
========================================== */

function scheduleShippingQuote() {

  clearTimeout(shippingRefreshTimer);

  shippingRequestId++;

  cartShippingQuote = null;
  shippingQuoteKey = "";
  shippingErrorMessage = "";

  shippingLoading =
  stockLoaded &&
  getSelectedItems().length > 0;

  updateSummary();

  shippingRefreshTimer = setTimeout(() => {
    refreshShippingQuote();
  }, 300);

}

function updateSummary() {
  const selectedItems = getSelectedItems();
  const hasStudioV2 = selectedItems.some(item => item.source === "studio-v2");
  const bulk = selectedItems.filter(isCustomizedCartItem).reduce((n, item) => n + cartQuantity(item), 0) >= 10;
  const method = document.getElementById("paymentMethod");
  if (method) {
    const cod = method.querySelector('option[value="COD"]');
    if (cod) cod.disabled = bulk;
    if (bulk) method.value = "PayPal";
  }

  const subtotal = selectedItems.reduce(
    (total, item) =>
      total + Number(item.price || 0) * cartQuantity(item),
    0
  );

  const totalGrams = selectedItems.reduce(
    (total, item) =>
      total + Number(item.weight_grams || 0) * cartQuantity(item),
    0
  );

  const hasMissingWeight = selectedItems.some(item => {
    const weight = Number(item.weight_grams);

    return !Number.isSafeInteger(weight) || weight <= 0;
  });

  const invalidItems = [...selectedCartIndexes].some(
    index => !getCartAvailability(index).valid
  );

  const quoteValid =
    cartShippingQuote !== null &&
    shippingQuoteKey === getShippingQuoteKey() &&
    Number.isFinite(Number(cartShippingQuote.delivery_fee)) &&
    Number(cartShippingQuote.delivery_fee) >= 0;

  const fee = quoteValid
    ? Number(cartShippingQuote.delivery_fee)
    : 0;

  const setText = (id, value) => {
    const element = document.getElementById(id);

    if (element) element.textContent = value;
  };

  setText("subtotal", cartMoney(subtotal));

  setText(
    "totalWeight",
    hasMissingWeight
      ? "Weight unavailable"
      : `${(totalGrams / 1000).toFixed(3)} kg`
  );

  setText(
  "shippingAddress",

  quoteValid
    ? cartShippingQuote.address
    : getCartShippingAddress() ||
      "No delivery address"
);

  setText(
    "shippingRegion",
    quoteValid ? cartShippingQuote.region : "—"
  );

  setText(
  "deliveryFee",

  shippingLoading
    ? "Calculating..."
    : quoteValid
      ? cartMoney(fee)
      : selectedItems.length
        ? "—"
        : "₱0.00"
);

  setText(
    "grandTotal",
    quoteValid
      ? cartMoney(subtotal + fee)
      : selectedItems.length ? "—" : "₱0.00"
  );

  const stockNotice = document.getElementById("cartStockNotice");

  if (stockNotice) {
    stockNotice.classList.toggle(
      "hidden",
      !selectedItems.length || !invalidItems
    );

    stockNotice.textContent = !stockLoaded
      ? "Product availability must be verified."
      : "Some selected products are unavailable. Change size or quantity, or unselect them.";
  }


  /* ==========================================
     SHIPPING AND CHECKOUT NOTICE
  ========================================== */

  const shippingNotice =
    document.getElementById("shippingNotice");

  if (shippingNotice) {

    let message = "";

    if (selectedItems.length) {

      if (hasMissingWeight) {

        message =
          "Some products do not have a configured shipping weight.";

      } else if (shippingLoading) {

        message =
          "Calculating J&T delivery fee...";

      } else if (shippingErrorMessage) {

        message =
          shippingErrorMessage;

      } else if (!quoteValid) {

        message =
          "Delivery fee must be verified before checkout.";

      } else if (hasStudioV2) {

        message =
          "Continue to checkout to verify your approved customized design.";

      }

    }

    shippingNotice.textContent = message;

    shippingNotice.classList.toggle(
      "hidden",
      !message
    );

  }


  /* ==========================================
     CHECKOUT BUTTON VALIDATION
  ========================================== */

  const checkoutButton =
  document.getElementById("checkoutBtn");

if (checkoutButton) {
  checkoutButton.disabled =
    checkoutBusy ||
    stockLoading ||
    shippingLoading ||
    !stockLoaded ||
    !selectedItems.length ||
    invalidItems ||
    hasMissingWeight ||
    !quoteValid;
}

}


/* ==========================================
   PAYMENT METHOD
========================================== */

function getCartPaymentKey() {
  return `checkoutPayment_${getCartCustomer().id}`;
}

function setupPaymentMethod() {
  const select = document.getElementById("paymentMethod");

  if (!select) return;

  const saved = sessionStorage.getItem(
    getCartPaymentKey()
  );

  select.value = saved === "PayPal"
    ? "PayPal"
    : "COD";

  select.addEventListener("change", () => {
    sessionStorage.setItem(
      getCartPaymentKey(),
      select.value
    );
  });
}


/* ==========================================
   CHECKOUT
========================================== */

async function checkout() {

  if (checkoutBusy || !checkLogin()) return;

  checkoutBusy = true;
  updateSummary();

  try {

    // 01. VERIFY PRODUCT STOCK

    const verified = await refreshCartStock();

    if (!verified) {
      return showAlert(
        "error",
        "Stock Verification Failed",
        "Please refresh the cart and try again."
      );
    }

    // 02. CHECK SELECTED PRODUCTS

    const items = getSelectedItems();

    if (!items.length) {
      return showAlert(
        "warning",
        "No Product Selected",
        "Please select a product first."
      );
    }

    // 03. VALIDATE AVAILABLE STOCK

    const invalid = [...selectedCartIndexes].some(
      index => !getCartAvailability(index).valid
    );

    if (invalid) {
      return showAlert(
        "warning",
        "Stock Changed",
        "Please review the available stock."
      );
    }

    // 04. REVALIDATE J&T SHIPPING FEE
    // NEW SHIPPING INTEGRATION

    clearTimeout(shippingRefreshTimer);

    const shippingVerified =
      await refreshShippingQuote();

    if (!shippingVerified) {
      return showAlert(
        "warning",
        "Shipping Verification Failed",
        shippingErrorMessage ||
        "Please verify your delivery address and selected products."
      );
    }

    // 05. VALIDATE SHIPPING QUOTE

    if (
      !cartShippingQuote ||
      shippingQuoteKey !== getShippingQuoteKey()
    ) {
      return showAlert(
        "warning",
        "Shipping Verification Required",
        "A verified delivery fee is required."
      );
    }

    // 06. GET CUSTOMER INFORMATION

    const customer = getCartCustomer();

    // 07. PRESERVE SELECTED PAYMENT METHOD

    const paymentMethod =
      document.getElementById("paymentMethod")?.value === "PayPal"
        ? "PayPal"
        : "COD";

    // 08. CREATE CUSTOMER CHECKOUT SESSION

    const checkoutSession = {
      customer_id: customer.id,
      source: "cart",
      items: getSelectedItems(),
      payment_method: paymentMethod,
      shipping_quote: cartShippingQuote,
      created_at: new Date().toISOString()
    };

    // 09. SAVE CHECKOUT SESSION

    sessionStorage.setItem(
      `checkoutSession_${customer.id}`,
      JSON.stringify(checkoutSession)
    );

    // COMPATIBILITY WITH EXISTING CHECKOUT

    localStorage.setItem(
      "checkoutItems",
      JSON.stringify(checkoutSession.items)
    );

    // SAVE SELECTED PAYMENT METHOD

    sessionStorage.setItem(
      getCartPaymentKey(),
      paymentMethod
    );

    // 10. REDIRECT TO CHECKOUT PAGE

    window.location.href = "customer-checkout.html";

  } catch (error) {

    console.error("CHECKOUT ERROR:", error);

    await showAlert(
      "error",
      "Checkout Failed",
      error.message || "Unable to proceed to checkout."
    );

  } finally {

    checkoutBusy = false;
    updateSummary();

  }
}


/* ==========================================
   PAGE INITIALIZATION
========================================== */

document.addEventListener("DOMContentLoaded", async () => {
  if (!checkLogin()) return;

  cart = getSavedCart();

// Products are unchecked by default.
selectedCartIndexes = new Set();

  setupPaymentMethod();

  document.getElementById("checkoutBtn")
    ?.addEventListener("click", checkout);

  document.getElementById("refreshStockBtn")
    ?.addEventListener("click", refreshCartStock);

  document.getElementById("selectAllCart")
    ?.addEventListener("change", event => {
      selectedCartIndexes = event.target.checked
        ? new Set(cart.map((item, index) => index))
        : new Set();

      renderCart();
    });

  renderCart();

  await refreshCartStock();
});


/* ==========================================
   JCN CUSTOMER CART - MOBILE SIDEBAR
   FIXED CSS + JS INTEGRATION
========================================== */

function initializeCartMobileSidebar() {
  const sidebar = document.querySelector(".sidebar");
  const main = document.querySelector(".main");

  if (!sidebar || !main) return;

  // Prevent duplicate initialization
  if (sidebar.dataset.cartMenuInitialized === "true") return;
  sidebar.dataset.cartMenuInitialized = "true";

  // Find existing mobile navigation
  let mobileBar = document.querySelector(".jcn-cart-mobile-bar");
  let menuBtn = document.querySelector(".jcn-cart-menu-toggle");
  let closeBtn = document.querySelector(".jcn-cart-sidebar-close");
  let overlay = document.querySelector(".jcn-cart-menu-overlay");

  // Create mobile navigation if missing
  if (!mobileBar) {
    mobileBar = document.createElement("div");
    mobileBar.className = "jcn-cart-mobile-bar";

    mobileBar.innerHTML = `
      <button
        type="button"
        class="jcn-cart-menu-toggle"
        aria-label="Open navigation menu"
        aria-expanded="false"
        aria-controls="jcnCartSidebar"
      >
        <i class="fa-solid fa-bars"></i>
      </button>

      <span class="jcn-cart-mobile-logo">J</span>

      <span class="jcn-cart-mobile-name">
        JCN Apparel
      </span>
    `;

    main.prepend(mobileBar);
    menuBtn = mobileBar.querySelector(".jcn-cart-menu-toggle");
  }

  // Create hamburger if mobile bar exists without button
  if (!menuBtn) {
    menuBtn = document.createElement("button");
    menuBtn.type = "button";
    menuBtn.className = "jcn-cart-menu-toggle";
    menuBtn.innerHTML = '<i class="fa-solid fa-bars"></i>';
    menuBtn.setAttribute("aria-label", "Open navigation menu");
    mobileBar.prepend(menuBtn);
  }

  // Set sidebar ID
  if (!sidebar.id) {
    sidebar.id = "jcnCartSidebar";
  }

  menuBtn.setAttribute("aria-controls", sidebar.id);

  // Create sidebar close button
  if (!closeBtn) {
    closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "jcn-cart-sidebar-close";
    closeBtn.setAttribute("aria-label", "Close navigation menu");
    closeBtn.innerHTML = "&times;";

    sidebar.prepend(closeBtn);
  }

  // Create overlay
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.className = "jcn-cart-menu-overlay";
    document.body.appendChild(overlay);
  }


function closeSidebar() {
  document.body.classList.remove("jcn-cart-menu-open");
  sidebar.classList.remove("mobile-open");

  menuBtn.setAttribute("aria-expanded", "false");
  menuBtn.setAttribute("aria-label", "Open navigation menu");
}

function openSidebar() {
  if (window.innerWidth > 800) return;

  document.body.classList.add("jcn-cart-menu-open");
  sidebar.classList.add("mobile-open");

  menuBtn.setAttribute("aria-expanded", "true");
  menuBtn.setAttribute("aria-label", "Close navigation menu");
}


  // Hamburger click
  menuBtn.addEventListener("click", function(event) {
    event.preventDefault();
    event.stopPropagation();

    if (document.body.classList.contains("jcn-cart-menu-open")) {
      closeSidebar();
    } else {
      openSidebar();
    }
  });

  // Close button
  closeBtn.addEventListener("click", closeSidebar);

  // Overlay click
  overlay.addEventListener("click", closeSidebar);

  // Close when clicking a navigation link
  sidebar.querySelectorAll(".menu a").forEach(link => {
    link.addEventListener("click", closeSidebar);
  });

  // Close when pressing Escape
  document.addEventListener("keydown", function(event) {
    if (event.key === "Escape") {
      closeSidebar();
    }
  });

  // Close when resizing to desktop
  window.addEventListener("resize", function() {
    if (window.innerWidth > 800) {
      closeSidebar();
    }
  });
}

// Initialize after DOM loads
if (document.readyState === "loading") {
  document.addEventListener(
    "DOMContentLoaded",
    initializeCartMobileSidebar
  );
} else {
  initializeCartMobileSidebar();
}
