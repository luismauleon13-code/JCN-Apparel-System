// ======================================================
// JCN APPAREL - INVENTORY PRODUCT MANAGEMENT
// ======================================================

// 01. API CONFIGURATION
// ======================================================

const API_BASE_URL =
  ["localhost", "127.0.0.1"].includes(location.hostname) &&
  location.port === "5500"
    ? "http://localhost:5000"
    : "";

const PRODUCTS_API = `${API_BASE_URL}/api/admin/products`;
const STAFF_LOGIN_URL = "../../staff/html/staff-login.html";
const SHOP_TIMEZONE = "Asia/Manila";

const ALERT_THEME = {
  background: "#111111",
  color: "#ffffff",
  confirmButtonColor: "#d4af37"
};


// 02. DEFAULT COLORS AND SIZES
// ======================================================

const defaultColors = [
  "Black", "White", "Mustard", "Army Green",
  "Navy Blue", "Maroon", "Pink", "Rust",
  "Fatigue", "Taupe", "Blue", "Gray",
  "Peach", "Dark Green", "Deep Royal",
  "Mint", "Red", "Brown", "Rose"
];

const defaultSizes = [
  { size: "XS", length: "27", width: "21", sleeve: "9" },
  { size: "S", length: "28", width: "22", sleeve: "9.25" },
  { size: "M", length: "29", width: "23", sleeve: "9.5" },
  { size: "L", length: "30", width: "24", sleeve: "10.25" },
  { size: "XL", length: "31", width: "25", sleeve: "10.5" },
  { size: "2XL", length: "32", width: "26", sleeve: "11" },
  { size: "3XL", length: "33", width: "27", sleeve: "11.5" }
];


// 03. GLOBAL VARIABLES
// ======================================================

let allProducts = [];
let productsLoaded = false;
let productsLoading = false;
let savingProduct = false;
let saleRefreshTimer = null;
let previousSaleState = "";


// 04. GENERAL HELPERS
// ======================================================

function escapeHTML(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function showWarning(title, message) {
  return Swal.fire({
    ...ALERT_THEME,
    icon: "warning",
    title,
    text: message,
    confirmButtonText: "OK"
  });
}

async function readJsonResponse(response) {
  const text = await response.text();

  if (!text) return {};

  try {
    return JSON.parse(text);
  } catch (error) {
    console.error("Invalid JSON response:", error);

    throw new Error(
      "The server returned an invalid response."
    );
  }
}


// 05. STAFF AUTHENTICATION
// ======================================================

function getStaffToken() {
  return localStorage.getItem("staffToken");
}

function getAuthHeaders() {
  const token = getStaffToken();

  return token
    ? { Authorization: `Bearer ${token}` }
    : {};
}

function clearStaffSession() {
  localStorage.removeItem("staffToken");
  localStorage.removeItem("staffUser");
}

function checkInventorySession() {
  const token = getStaffToken();
  const staffData = localStorage.getItem("staffUser");

  if (!token || !staffData) {
    window.location.replace(STAFF_LOGIN_URL);
    return false;
  }

  try {
    const staff = JSON.parse(staffData);

    if (!staff || typeof staff !== "object") {
      throw new Error("Invalid staff user data.");
    }

    const role = String(staff.role || "")
      .trim()
      .toLowerCase();

    if (!["inventory_staff", "admin"].includes(role)) {
      clearStaffSession();

      Swal.fire({
        ...ALERT_THEME,
        icon: "error",
        title: "Access Denied",
        text: "You do not have permission to access Inventory Management."
      }).then(() => {
        window.location.replace(STAFF_LOGIN_URL);
      });

      return false;
    }

    const staffName = document.getElementById(
      "inventoryStaffName"
    );

    if (staffName) {
      staffName.textContent =
        staff.full_name ||
        staff.username ||
        "Inventory Staff";
    }

    return true;

  } catch (error) {
    console.error("Invalid staff session:", error);

    clearStaffSession();
    window.location.replace(STAFF_LOGIN_URL);

    return false;
  }
}


// 06. API WRITE REQUEST
// ======================================================

async function inventoryWrite(url, method, body) {
  const token = getStaffToken();

  if (!token) {
    throw new Error("Please sign in again.");
  }

  const headers = getAuthHeaders();
  const isFormData = body instanceof FormData;

  if (!isFormData) {
    headers["Content-Type"] = "application/json";
  }

  const response = await fetch(url, {
    method,
    headers,
    cache: "no-store",
    body: isFormData ? body : JSON.stringify(body)
  });

  const data = await readJsonResponse(response);

  if (!response.ok || data.success !== true) {
    throw new Error(
      data.message || "Unable to save changes."
    );
  }

  return data;
}


// 07. DATE AND TIME HELPERS
// ======================================================

function getTodayDate() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: SHOP_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());

  const getPart = type =>
    parts.find(part => part.type === type)?.value;

  return `${getPart("year")}-${getPart("month")}-${getPart("day")}`;
}

function isValidDateOnly(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    return false;
  }

  const date = new Date(`${value}T00:00:00Z`);

  return (
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
  );
}

function parseSaleEnd(value) {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }

  const raw = value.trim();
  let normalized;

  // Date only: end of the selected Philippine day.

  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    if (!isValidDateOnly(raw)) return null;

    normalized = `${raw}T23:59:59.999+08:00`;

  } else {
    normalized = raw.replace(" ", "T");

    const match = normalized.match(
      /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|[+-]\d{2}(?::?\d{2})?)?$/i
    );

    if (!match || !isValidDateOnly(match[1])) {
      return null;
    }

    const [
      ,
      datePart,
      hours,
      minutes,
      seconds = "00",
      fraction = "",
      timezone
    ] = match;

    if (
      Number(hours) > 23 ||
      Number(minutes) > 59 ||
      Number(seconds) > 59
    ) {
      return null;
    }

    let zone = timezone || "+08:00";

    if (/^z$/i.test(zone)) {
      zone = "Z";
    } else {
      if (/^[+-]\d{2}$/.test(zone)) {
        zone += ":00";

      } else if (/^[+-]\d{4}$/.test(zone)) {
        zone = `${zone.slice(0, 3)}:${zone.slice(3)}`;
      }

      if (
        Number(zone.slice(1, 3)) > 23 ||
        Number(zone.slice(4, 6)) > 59
      ) {
        return null;
      }
    }

    const milliseconds = fraction
      ? `.${fraction.slice(0, 3).padEnd(3, "0")}`
      : "";

    normalized =
      `${datePart}T${hours}:${minutes}:${seconds}` +
      `${milliseconds}${zone}`;
  }

  const date = new Date(normalized);

  return Number.isFinite(date.getTime())
    ? date
    : null;
}

function formatSaleEnd(date) {
  if (
    !(date instanceof Date) ||
    !Number.isFinite(date.getTime())
  ) {
    return "";
  }

  return date.toLocaleString("en-PH", {
    timeZone: SHOP_TIMEZONE,
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true
  });
}


// 08. SALE INFORMATION AND EXPIRATION
// ======================================================

function getProductSaleInfo(product, now = Date.now()) {
  const saleEnd = parseSaleEnd(product.sale_end);
  const rawPercent = Number(product.sale_percent);

  const isActive =
    saleEnd !== null &&
    saleEnd.getTime() > now &&
    Number.isFinite(rawPercent) &&
    rawPercent >= 1 &&
    rawPercent <= 100;

  return {
    isActive,
    saleEnd,
    salePercent: isActive ? rawPercent : 0
  };
}

function getSaleStateSignature() {
  const now = Date.now();

  return JSON.stringify(
    allProducts.map(product => [
      product.id,
      getProductSaleInfo(product, now).isActive
    ])
  );
}

function refreshExpiredSales() {
  if (
    document.hidden ||
    productsLoading ||
    !productsLoaded
  ) {
    return;
  }

  const currentState = getSaleStateSignature();

  if (currentState === previousSaleState) return;

  previousSaleState = currentState;

  filterProducts();
}

function startSaleExpiryWatcher() {
  if (saleRefreshTimer !== null) return;

  saleRefreshTimer = window.setInterval(
    refreshExpiredSales,
    1000
  );

  document.addEventListener(
    "visibilitychange",
    refreshExpiredSales
  );

  window.addEventListener(
    "focus",
    refreshExpiredSales
  );
}

function stopSaleExpiryWatcher() {
  if (saleRefreshTimer !== null) {
    window.clearInterval(saleRefreshTimer);
    saleRefreshTimer = null;
  }

  document.removeEventListener(
    "visibilitychange",
    refreshExpiredSales
  );

  window.removeEventListener(
    "focus",
    refreshExpiredSales
  );
}


// 09. PRODUCT STOCK HELPERS
// ======================================================

function inventorySizes(product) {
  let rows = product.sizes;

  try {
    if (typeof rows === "string") {
      rows = JSON.parse(rows);
    }
  } catch {
    return [];
  }

  if (!Array.isArray(rows)) return [];

  return rows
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

function getProductTotalQuantity(product) {
  let sizes = product?.sizes;

  if (typeof sizes === "string") {
    try {
      sizes = JSON.parse(sizes);
    } catch {
      sizes = [];
    }
  }

  if (Array.isArray(sizes) && sizes.length > 0) {
    return sizes.reduce((total, item) => {
      const quantity = Number(item?.qty || 0);

      return total + (
        Number.isFinite(quantity)
          ? Math.max(0, quantity)
          : 0
      );
    }, 0);
  }

  const quantity = Number(product?.quantity || 0);

  return Number.isFinite(quantity)
    ? Math.max(0, quantity)
    : 0;
}


// 10. AVAILABLE SIZES AND COLORS
// ======================================================

function renderAvailabilityOptions() {
  const sizesContainer =
    document.getElementById("sizesContainer");

  const colorsContainer =
    document.getElementById("colorsContainer");

  if (!sizesContainer || !colorsContainer) {
    console.error("Size or color container not found.");
    return;
  }

  // SIZE OPTIONS

  sizesContainer.innerHTML = defaultSizes.map(item => `
    <div class="size-qty-box">

      <label
        class="size-option-label"
        for="size-${item.size}"
      >
        <input
          type="checkbox"
          id="size-${item.size}"
          class="sizeCheck"
          value="${item.size}"
        >

        <span>${item.size}</span>
      </label>

      <input
        type="number"
        class="sizeQtyInput"
        data-size="${item.size}"
        min="0"
        step="1"
        value="0"
        disabled
        placeholder="Qty"
      >

    </div>
  `).join("");

  // COLOR OPTIONS

  colorsContainer.innerHTML = defaultColors.map(
    (color, index) => `
      <label
        class="color-option-label"
        for="color-${index}"
      >
        <input
          type="checkbox"
          id="color-${index}"
          class="colorCheck"
          value="${escapeHTML(color)}"
        >

        <span>${escapeHTML(color)}</span>
      </label>
    `
  ).join("");

  // SIZE EVENTS

  sizesContainer
    .querySelectorAll(".sizeCheck")
    .forEach(check => {
      check.addEventListener("change", () => {
        const qtyInput = sizesContainer.querySelector(
          `.sizeQtyInput[data-size="${check.value}"]`
        );

        const box = check.closest(".size-qty-box");

        if (!qtyInput) return;

        qtyInput.disabled = !check.checked;

        if (check.checked) {
          if (Number(qtyInput.value) <= 0) {
            qtyInput.value = 1;
          }

          box?.classList.add("selected");
          qtyInput.focus();

        } else {
          qtyInput.value = 0;
          box?.classList.remove("selected");
        }
      });
    });

  // COLOR EVENTS

  colorsContainer
    .querySelectorAll(".colorCheck")
    .forEach(check => {
      check.addEventListener("change", () => {
        check
          .closest(".color-option-label")
          ?.classList.toggle("selected", check.checked);
      });
    });
}

function getSelectedSizes() {
  return [
    ...document.querySelectorAll(".sizeCheck:checked")
  ].map(input => {
    const sizeData = defaultSizes.find(
      item => item.size === input.value
    );

    const qtyInput = document.querySelector(
      `.sizeQtyInput[data-size="${input.value}"]`
    );

    return {
      ...sizeData,
      qty: Number(qtyInput?.value || 0)
    };
  });
}

function getSelectedColors() {
  return [
    ...document.querySelectorAll(".colorCheck:checked")
  ].map(input => input.value);
}


// 11. LOAD PRODUCTS
// ======================================================

async function loadProducts() {
  const container = document.getElementById(
    "productsContainer"
  );

  if (!container || productsLoading) return;

  productsLoading = true;
  productsLoaded = false;

  container.innerHTML = `
    <div class="loading-products">
      <i class="fa-solid fa-spinner fa-spin"></i>
      <p>Loading products...</p>
    </div>
  `;

  try {
    const response = await fetch(PRODUCTS_API, {
      method: "GET",
      headers: getAuthHeaders(),
      cache: "no-store"
    });

    const data = await readJsonResponse(response);

    if (!response.ok || data.success === false) {
      throw new Error(
        data.message || "Failed to load products."
      );
    }

    allProducts = Array.isArray(data.products)
      ? data.products
      : Array.isArray(data)
        ? data
        : [];

    productsLoaded = true;
    previousSaleState = getSaleStateSignature();

    filterProducts();

  } catch (error) {
    console.error("LOAD PRODUCTS ERROR:", error);

    container.innerHTML = `
      <div class="text-center py-5">

        <i class="fa-solid fa-triangle-exclamation
                  text-warning fs-1 mb-3"></i>

        <p class="text-danger mb-2">
          Cannot load products.
        </p>

        <small class="text-secondary">
          ${escapeHTML(error.message)}
        </small>

      </div>
    `;

  } finally {
    productsLoading = false;
  }
}


// 12. DISPLAY PRODUCTS
// ======================================================

function displayProducts(products) {
  const container = document.getElementById(
    "productsContainer"
  );

  if (!container) return;

  container.innerHTML = "";

  if (!Array.isArray(products) || products.length === 0) {
    container.innerHTML = `
      <div class="text-center py-5">

        <i class="fa-solid fa-shirt
                  text-secondary fs-1 mb-3"></i>

        <p class="text-secondary mb-0">
          No products found.
        </p>

      </div>
    `;

    return;
  }

  const now = Date.now();
  const fragment = document.createDocumentFragment();

  products.forEach(product => {

    // PRODUCT INFORMATION

    const {
      isActive,
      saleEnd,
      salePercent
    } = getProductSaleInfo(product, now);

    const rawPrice = Number(product.price || 0);

    const price = Number.isFinite(rawPrice)
      ? rawPrice
      : 0;

    const quantity = getProductTotalQuantity(product);
    const sizes = inventorySizes(product);
    const weight = Number(product.weight_grams);

    const discountedPrice = isActive
      ? price * (1 - salePercent / 100)
      : price;

    const productId = escapeHTML(product.id);

    const productTitle = escapeHTML(
      product.title || "Untitled Product"
    );

    const productCategory = escapeHTML(
      product.category || "Product"
    );

    const productDescription = escapeHTML(
      product.description || "No description available."
    );

    // STOCK PER SIZE

    const stockHTML = sizes.map(size => {
      const statusClass =
        size.qty === 0
          ? "stock-empty"
          : size.qty <= 5
            ? "stock-low"
            : "stock-ok";

      const statusText =
        size.qty === 0
          ? "Out of stock"
          : size.qty <= 5
            ? "Low stock"
            : "In stock";

      return `
        <span
          class="size-stock ${statusClass}"
          title="${statusText}"
        >
          ${escapeHTML(size.size)}: ${size.qty}
        </span>
      `;
    }).join("");

    // PRODUCT WEIGHT

    const weightText =
      Number.isSafeInteger(weight) && weight > 0
        ? `${(weight / 1000).toFixed(3)} kg / piece`
        : "Not set";

    // PRODUCT IMAGE

    let imageHTML = `
      <div class="product-image-placeholder">
        <i class="fa-solid fa-shirt"></i>
      </div>
    `;

    if (product.product_image) {
      imageHTML = `
        <img
          src="${escapeHTML(product.product_image)}"
          alt="${productTitle}"
          loading="lazy"
          style="
            width: 100%;
            height: 180px;
            object-fit: cover;
            border-radius: 16px;
          "
        >
      `;
    }

    // REGULAR PRICE

    let priceHTML = `
      <div class="new-price">
        ₱${price.toFixed(2)}
      </div>
    `;

    // DISCOUNTED PRICE

    if (isActive) {
      priceHTML = `
        <div class="sale-badge">
          ${salePercent}% OFF
        </div>

        <div class="sale-date">
          <i class="fa-regular fa-clock"></i>

          Valid until:
          ${escapeHTML(formatSaleEnd(saleEnd))} (PH)
        </div>

        <div class="price-wrapper">

          <span class="old-price">
            ₱${price.toFixed(2)}
          </span>

          <span class="new-price">
            ₱${discountedPrice.toFixed(2)}
          </span>

        </div>
      `;
    }

    // PRODUCT CARD

    const card = document.createElement("div");
    card.className = "product-card";

    card.innerHTML = `
      <div class="product-img">
        ${imageHTML}
      </div>

      <div class="product-info">

        <small class="text-gold fw-bold">
          ${productCategory}
        </small>

        <h5>${productTitle}</h5>

        <p>${productDescription}</p>

        <p class="${quantity <= 0
          ? "text-danger"
          : "text-success"}">

          Stock: ${quantity <= 0
            ? "Out of Stock"
            : quantity}

        </p>

        <p class="inventory-weight">
          Weight: ${weightText}
        </p>

        <div class="inventory-size-stock">
          ${stockHTML || "No size stock configured"}
        </div>

        <div class="product-price">
          ${priceHTML}
        </div>

        <div class="product-actions">

          <button
            class="btn-product-action btn-inventory-edit"
            type="button"
            data-action="edit"
            data-id="${productId}"
          >
            <i class="fa-solid fa-pen"></i>
            <span>Edit Product</span>
          </button>

          <button
            class="btn-product-action btn-inventory-adjust"
            type="button"
            data-action="adjust"
            data-id="${productId}"
            ${sizes.length ? "" : "disabled"}
          >
            <i class="fa-solid fa-boxes-stacked"></i>
            <span>Adjust Stock</span>
          </button>

          <button
            class="btn-product-action btn-sale-product"
            type="button"
            data-action="sale"
            data-id="${productId}"
          >
            <i class="fa-solid fa-percent"></i>
            <span>Add Sale</span>
          </button>

          <button
            class="btn-product-action btn-delete-product"
            type="button"
            data-action="delete"
            data-id="${productId}"
          >
            <i class="fa-solid fa-trash"></i>
            <span>Delete</span>
          </button>

        </div>

      </div>
    `;

    fragment.appendChild(card);
  });

  container.appendChild(fragment);
}


// 13. PRODUCT SEARCH AND FILTERS
// ======================================================

function filterProducts() {
  if (!productsLoaded) return;

  const searchValue = String(
    document.getElementById("productSearch")?.value || ""
  ).trim().toLowerCase();

  const categoryValue = String(
    document.getElementById("productCategoryFilter")
      ?.value || "all"
  ).trim().toLowerCase();

  const filteredProducts = allProducts.filter(product => {
    const title = String(
      product.title || ""
    ).toLowerCase();

    const description = String(
      product.description || ""
    ).toLowerCase();

    const category = String(
      product.category || ""
    ).trim().toLowerCase();

    const matchesSearch =
      title.includes(searchValue) ||
      description.includes(searchValue);

    const matchesCategory =
      categoryValue === "all" ||
      category === categoryValue;

    return matchesSearch && matchesCategory;
  });

  displayProducts(filteredProducts);
}

function setupProductFilters() {
  document
    .getElementById("productSearch")
    ?.addEventListener("input", filterProducts);

  document
    .getElementById("productCategoryFilter")
    ?.addEventListener("change", filterProducts);
}


// 14. PRODUCT ACTION BUTTONS
// ======================================================

function setupProductActions() {
  const container = document.getElementById(
    "productsContainer"
  );

  if (!container) return;

  container.addEventListener("click", async event => {
    const button = event.target.closest("[data-action]");

    if (
      !button ||
      !container.contains(button) ||
      button.disabled
    ) {
      return;
    }

    const { action, id } = button.dataset;

    if (
      !id ||
      !["sale", "delete", "edit", "adjust"].includes(action)
    ) {
      return;
    }

    button.disabled = true;

    try {
      switch (action) {
        case "edit":
          await editInventoryProduct(id);
          break;

        case "adjust":
          await adjustInventoryStock(id);
          break;

        case "sale":
          await addSale(id);
          break;

        case "delete":
          await deleteProduct(id);
          break;
      }

    } finally {
      button.disabled = false;
    }
  });
}


// 15. IMAGE VALIDATION
// ======================================================

function getImageValidationError(file) {
  if (!file) {
    return "Please upload a product image.";
  }

  const allowedTypes = [
    "image/png",
    "image/jpeg",
    "image/jpg",
    "image/webp"
  ];

  if (!allowedTypes.includes(file.type)) {
    return "Please select a PNG, JPG, JPEG, or WEBP image.";
  }

  if (file.size > 5 * 1024 * 1024) {
    return "The product image must be 5MB or smaller.";
  }

  return "";
}


// 16. IMAGE PREVIEW
// ======================================================

function clearImagePreview() {
  const previewImage =
    document.getElementById("previewImage");

  const uploadPlaceholder =
    document.getElementById("uploadPlaceholder");

  if (previewImage) {
    previewImage.removeAttribute("src");
    previewImage.style.display = "none";
  }

  if (uploadPlaceholder) {
    uploadPlaceholder.style.display = "flex";
  }
}

function setupImagePreview() {
  const imageInput =
    document.getElementById("productImage");

  const previewImage =
    document.getElementById("previewImage");

  const uploadPlaceholder =
    document.getElementById("uploadPlaceholder");

  if (!imageInput || !previewImage) {
    console.error("Image upload elements not found.");
    return;
  }

  imageInput.addEventListener("change", async event => {
    const file = event.target.files?.[0];

    if (!file) {
      clearImagePreview();
      return;
    }

    const errorMessage = getImageValidationError(file);

    if (errorMessage) {
      imageInput.value = "";
      clearImagePreview();

      await showWarning("Invalid Image", errorMessage);
      return;
    }

    const reader = new FileReader();

    reader.onload = loadEvent => {
      if (imageInput.files?.[0] !== file) return;

      previewImage.src = loadEvent.target.result;
      previewImage.style.display = "block";

      if (uploadPlaceholder) {
        uploadPlaceholder.style.display = "none";
      }
    };

    reader.onerror = async () => {
      if (imageInput.files?.[0] !== file) return;

      imageInput.value = "";
      clearImagePreview();

      await showWarning(
        "Image Error",
        "The selected image could not be read."
      );
    };

    reader.readAsDataURL(file);
  });
}


// 17. ADD NEW PRODUCT
// ======================================================

async function saveProduct(event) {
  event.preventDefault();

  if (savingProduct) return;

  const title = document
    .getElementById("productTitle")
    ?.value.trim();

  const priceValue = document
    .getElementById("productPrice")
    ?.value.trim();

  const price = Number(priceValue);

  const category = document
    .getElementById("productCategory")
    ?.value;

  const description = document
    .getElementById("productDescription")
    ?.value.trim();

  // TITLE VALIDATION

  if (!title) {
    await showWarning(
      "Missing Product Title",
      "Please enter the product title."
    );

    return;
  }

  // PRICE VALIDATION

  if (
    !priceValue ||
    !Number.isFinite(price) ||
    price <= 0
  ) {
    await showWarning(
      "Invalid Price",
      "Please enter a valid product price."
    );

    return;
  }

  // CATEGORY VALIDATION

  if (!category) {
    await showWarning(
      "Missing Product Type",
      "Please select the product type."
    );

    return;
  }

  // SIZE VALIDATION

  const selectedSizes = getSelectedSizes();

  if (!selectedSizes.length) {
    await showWarning(
      "Missing Size",
      "Please select at least one available size."
    );

    return;
  }

  const invalidQuantity = selectedSizes.some(
    item => !Number.isInteger(item.qty) || item.qty <= 0
  );

  if (invalidQuantity) {
    await showWarning(
      "Invalid Quantity",
      "Enter a whole-number quantity greater than 0 for every selected size."
    );

    return;
  }

  // COLOR VALIDATION

  const selectedColors = getSelectedColors();

  if (!selectedColors.length) {
    await showWarning(
      "Missing Color",
      "Please select at least one available color."
    );

    return;
  }

  // TOTAL STOCK

  const totalQuantity = selectedSizes.reduce(
    (total, item) => total + item.qty,
    0
  );

  // IMAGE VALIDATION

  const image = document
    .getElementById("productImage")
    ?.files?.[0];

  const imageError = getImageValidationError(image);

  if (imageError) {
    await showWarning("Product Image", imageError);
    return;
  }

  // WEIGHT VALIDATION

  const weight = Number(
    document.getElementById("productWeight")?.value
  );

  const weightGrams = Math.round(weight * 1000);

  if (
    !Number.isSafeInteger(weightGrams) ||
    weightGrams < 1 ||
    weightGrams > 33000 ||
    Math.abs(weight * 1000 - weightGrams) > 0.000001
  ) {
    await showWarning(
      "Invalid Weight",
      "Enter 0.001 to 33 kg, with up to three decimal places."
    );

    return;
  }

  // FORM DATA

  const formData = new FormData();

  formData.append("title", title);
  formData.append("price", String(price));
  formData.append("category", category);
  formData.append("description", description || "");
  formData.append("quantity", String(totalQuantity));
  formData.append("weight_grams", String(weightGrams));
  formData.append("colors", JSON.stringify(selectedColors));
  formData.append("sizes", JSON.stringify(selectedSizes));
  formData.append("product_image", image);

  const saveButton =
    document.getElementById("saveProductBtn");

  const originalButtonHTML = saveButton?.innerHTML;

  savingProduct = true;

  try {
    if (saveButton) {
      saveButton.disabled = true;

      saveButton.innerHTML = `
        <i class="fa-solid fa-spinner fa-spin me-2"></i>
        Saving...
      `;
    }

    const response = await fetch(PRODUCTS_API, {
      method: "POST",
      headers: getAuthHeaders(),
      body: formData
    });

    const data = await readJsonResponse(response);

    if (!response.ok || data.success === false) {
      throw new Error(
        data.message || "Failed to save product."
      );
    }

    await Swal.fire({
      ...ALERT_THEME,
      icon: "success",
      title: "Product Added",
      text: data.message || "Product added successfully.",
      confirmButtonText: "Continue"
    });

    resetProductForm();

    const modalElement =
      document.getElementById("addProductModal");

    if (
      modalElement &&
      typeof bootstrap !== "undefined"
    ) {
      const modal =
        bootstrap.Modal.getInstance(modalElement) ||
        new bootstrap.Modal(modalElement);

      modal.hide();
    }

    await loadProducts();

  } catch (error) {
    console.error("SAVE PRODUCT ERROR:", error);

    await Swal.fire({
      ...ALERT_THEME,
      icon: "error",
      title: "Save Failed",
      text: error.message || "Cannot save product.",
      confirmButtonText: "OK"
    });

  } finally {
    savingProduct = false;

    if (saveButton) {
      saveButton.disabled = false;

      saveButton.innerHTML =
        originalButtonHTML || "Save Product";
    }
  }
}


// ======================================================
// EDIT PRODUCT - WIDE MODAL
// ======================================================

async function editInventoryProduct(id) {
  const product = allProducts.find(
    item => String(item.id) === String(id)
  );

  if (!product) return;

  // PRODUCT CATEGORIES

  const categories = [
    "T-Shirt",
    "Hoodie",
    "Sweatshirt",
    "Polo Shirt"
  ];

  if (
    product.category &&
    !categories.includes(product.category)
  ) {
    categories.push(product.category);
  }

  // PRODUCT COLORS

  let colors = product.colors;

  try {
    if (typeof colors === "string") {
      colors = JSON.parse(colors);
    }
  } catch {
    colors = [];
  }

  if (!Array.isArray(colors)) {
    colors = [];
  }

  const options = [
    ...new Set([
      ...defaultColors,
      ...colors.filter(color => typeof color === "string")
    ])
  ];

  // PRODUCT WEIGHT

  const weight =
    Number(product.weight_grams) > 0
      ? (Number(product.weight_grams) / 1000).toFixed(3)
      : "";

  // CATEGORY OPTIONS

  const categoryOptions = categories.map(category => `
    <option
      value="${escapeHTML(category)}"
      ${category === product.category ? "selected" : ""}
    >
      ${escapeHTML(category)}
    </option>
  `).join("");

  // COLOR OPTIONS

  const colorOptions = options.map(color => `
    <label>
      <input
        type="checkbox"
        name="jcnEditColor"
        value="${escapeHTML(color)}"
        ${colors.includes(color) ? "checked" : ""}
      >

      <span>${escapeHTML(color)}</span>
    </label>
  `).join("");

  // EDIT PRODUCT MODAL

  const result = await Swal.fire({
    ...ALERT_THEME,

    title: "Edit Product",

    width: 850,

    customClass: {
      popup: "jcn-edit-product-popup"
    },

    showCancelButton: true,

    confirmButtonText: "Save Changes",
    cancelButtonText: "Cancel",

    showLoaderOnConfirm: true,

    reverseButtons: true,

    allowOutsideClick: () => !Swal.isLoading(),
    allowEscapeKey: () => !Swal.isLoading(),

    html: `
      <div class="inventory-edit-fields">

        <!-- PRODUCT TITLE -->

        <div class="edit-field full-width">

          <label for="jcnEditTitle">
            Product Title
          </label>

          <input
            id="jcnEditTitle"
            class="form-control custom-input"
            value="${escapeHTML(product.title)}"
            maxlength="200"
          >

        </div>

        <!-- PRODUCT PRICE -->

        <div class="edit-field">

          <label for="jcnEditPrice">
            Price (PHP)
          </label>

          <input
            id="jcnEditPrice"
            class="form-control custom-input"
            type="number"
            min="0.01"
            step="0.01"
            value="${escapeHTML(product.price)}"
          >

        </div>

        <!-- PRODUCT CATEGORY -->

        <div class="edit-field">

          <label for="jcnEditCategory">
            Category
          </label>

          <select
            id="jcnEditCategory"
            class="form-select custom-input"
          >
            ${categoryOptions}
          </select>

        </div>

        <!-- PRODUCT WEIGHT -->

        <div class="edit-field">

          <label for="jcnEditWeight">
            Weight per piece (kg)
          </label>

          <input
            id="jcnEditWeight"
            class="form-control custom-input"
            type="number"
            min="0.001"
            max="33"
            step="0.001"
            placeholder="Example: 0.250"
            value="${weight}"
          >

        </div>

        <!-- PRODUCT IMAGE -->

        <div class="edit-field">

          <label for="jcnEditImage">
            Replace Image (Optional)
          </label>

          <input
            type="file"
            id="jcnEditImage"
            class="form-control custom-input"
            accept="image/png,image/jpeg,image/webp"
          >

        </div>

        <!-- PRODUCT DESCRIPTION -->

        <div class="edit-field full-width">

          <label for="jcnEditDescription">
            Description
          </label>

          <textarea
            id="jcnEditDescription"
            class="form-control custom-input"
            rows="3"
          >${escapeHTML(product.description)}</textarea>

        </div>

        <!-- AVAILABLE COLORS -->

        <div class="edit-field full-width">

          <label>
            Available Colors
          </label>

          <div class="inventory-edit-colors">
            ${colorOptions}
          </div>

        </div>

        <!-- STOCK ADJUSTMENT NOTE -->

        <div class="edit-note">

          <i class="fa-solid fa-circle-info"></i>

          Use Adjust Stock to change quantities without
          overwriting stock history.

        </div>

      </div>
    `,

    // VALIDATE AND SAVE PRODUCT

    preConfirm: async () => {
      const popup = Swal.getPopup();

      const getElement = id =>
        popup.querySelector("#" + id);

      const title =
        getElement("jcnEditTitle").value.trim();

      const price = Number(
        getElement("jcnEditPrice").value
      );

      const category =
        getElement("jcnEditCategory").value;

      const description =
        getElement("jcnEditDescription").value;

      const kg = Number(
        getElement("jcnEditWeight").value
      );

      const grams = Math.round(kg * 1000);

      const selected = [
        ...popup.querySelectorAll(
          '[name="jcnEditColor"]:checked'
        )
      ].map(color => color.value);

      // VALIDATE PRODUCT INFORMATION

      if (
        !title ||
        !category ||
        !Number.isFinite(price) ||
        price <= 0 ||
        !Number.isSafeInteger(grams) ||
        grams < 1 ||
        grams > 33000 ||
        Math.abs(kg * 1000 - grams) > 0.000001 ||
        !selected.length
      ) {
        return Swal.showValidationMessage(
          "Complete title, price, weight and colors."
        );
      }

      // VALIDATE PRODUCT IMAGE

      const image =
        getElement("jcnEditImage").files[0];

      if (image) {
        const error = getImageValidationError(image);

        if (error) {
          return Swal.showValidationMessage(
            escapeHTML(error)
          );
        }
      }

      // PREPARE FORM DATA

      const body = new FormData();

      const fields = {
        title,
        price,
        category,
        description,
        weight_grams: grams,
        colors: JSON.stringify(selected)
      };

      for (const [key, value] of Object.entries(fields)) {
        body.append(key, String(value));
      }

      if (image) {
        body.append("product_image", image);
      }

      // UPDATE PRODUCT

      try {
        return await inventoryWrite(
          `${PRODUCTS_API}/${encodeURIComponent(id)}`,
          "PATCH",
          body
        );

      } catch (error) {
        Swal.showValidationMessage(
          escapeHTML(error.message)
        );
      }
    }
  });

  // SUCCESSFUL UPDATE

  if (result.isConfirmed && result.value?.success) {
    await loadProducts();

    await Swal.fire({
      ...ALERT_THEME,
      icon: "success",
      title: "Product Updated",
      text: "Product information saved successfully."
    });
  }
}


// 19. ADJUST STOCK
// ======================================================

async function adjustInventoryStock(id) {
  const product = allProducts.find(
    item => String(item.id) === String(id)
  );

  if (!product) return;

  const sizes = inventorySizes(product);

  if (!sizes.length) {
    return showWarning(
      "No sizes",
      "This product has no configured sizes."
    );
  }

  const sizeOptions = sizes.map((size, index) => `
    <option value="${index}">
      ${escapeHTML(size.size)} (${size.qty} available)
    </option>
  `).join("");

  const result = await Swal.fire({
    ...ALERT_THEME,

    title: "Adjust Stock",

    html: `
      <p class="text-secondary">
        ${escapeHTML(product.title)}
        · Stock is tracked per size, not per color.
      </p>

      <div class="inventory-edit-fields">

        <label for="jcnAdjustSize">
          Size
        </label>

        <select
          id="jcnAdjustSize"
          class="form-select custom-input"
        >
          ${sizeOptions}
        </select>

        <label for="jcnAdjustMode">
          Movement
        </label>

        <select
          id="jcnAdjustMode"
          class="form-select custom-input"
        >
          <option value="add">Stock In</option>
          <option value="remove">Stock Out</option>
          <option value="set">Physical Count</option>
        </select>

        <label for="jcnAdjustAmount">
          Quantity
        </label>

        <input
          id="jcnAdjustAmount"
          class="form-control custom-input"
          type="number"
          min="1"
          max="1000000"
          step="1"
          value="1"
        >

        <label for="jcnAdjustReason">
          Reason
        </label>

        <textarea
          id="jcnAdjustReason"
          class="form-control custom-input"
          maxlength="300"
          rows="2"
          required
        ></textarea>

        <p
          id="jcnAdjustPreview"
          aria-live="polite"
        ></p>

      </div>
    `,

    showCancelButton: true,
    confirmButtonText: "Save adjustment",
    showLoaderOnConfirm: true,

    allowOutsideClick: () => !Swal.isLoading(),
    allowEscapeKey: () => !Swal.isLoading(),

    // LIVE STOCK PREVIEW

    didOpen: () => {
      const popup = Swal.getPopup();

      const getElement = id =>
        popup.querySelector(`#${id}`);

      const refresh = () => {
        const size = sizes[
          Number(getElement("jcnAdjustSize").value)
        ];

        const mode =
          getElement("jcnAdjustMode").value;

        const amount = Number(
          getElement("jcnAdjustAmount").value
        );

        getElement("jcnAdjustAmount").min =
          mode === "set" ? "0" : "1";

        const after =
          mode === "set"
            ? amount
            : size.qty + (
              mode === "add" ? amount : -amount
            );

        getElement("jcnAdjustPreview").textContent =
          `Current: ${size.qty} • After: ${after}`;
      };

      [
        "jcnAdjustSize",
        "jcnAdjustMode",
        "jcnAdjustAmount"
      ].forEach(id => {
        getElement(id).addEventListener("input", refresh);
      });

      refresh();
    },

    // VALIDATE AND SAVE ADJUSTMENT

    preConfirm: async () => {
      const popup = Swal.getPopup();

      const getValue = id =>
        popup.querySelector(`#${id}`).value;

      const size = sizes[
        Number(getValue("jcnAdjustSize"))
      ];

      const mode = getValue("jcnAdjustMode");
      const raw = getValue("jcnAdjustAmount");
      const amount = Number(raw);

      const reason = getValue(
        "jcnAdjustReason"
      ).trim();

      if (
        !size ||
        !raw ||
        !Number.isSafeInteger(amount) ||
        amount < 0 ||
        amount > 1000000 ||
        (mode !== "set" && amount === 0) ||
        !reason ||
        reason.length > 300
      ) {
        return Swal.showValidationMessage(
          "Enter a valid quantity and reason."
        );
      }

      const after =
        mode === "set"
          ? amount
          : size.qty + (
            mode === "add" ? amount : -amount
          );

      if (
        after < 0 ||
        after > 2147483647 ||
        after === size.qty
      ) {
        return Swal.showValidationMessage(
          "Invalid or unchanged stock quantity."
        );
      }

      try {
        return await inventoryWrite(
          `${API_BASE_URL}/api/inventory/products/${encodeURIComponent(id)}/adjust`,
          "POST",
          {
            size: size.size,
            mode,
            amount,
            expected: size.qty,
            reason
          }
        );

      } catch (error) {
        Swal.showValidationMessage(
          escapeHTML(error.message) +
          " Close and refresh if stock has changed."
        );
      }
    }
  });

  if (result.isConfirmed && result.value?.success) {
    await loadProducts();

    await Swal.fire({
      ...ALERT_THEME,
      icon: "success",
      title: "Stock and history saved"
    });
  }
}


// 20. ADD SALE DISCOUNT
// ======================================================

async function addSale(id) {
  const sale = await Swal.fire({
    ...ALERT_THEME,

    icon: "question",
    title: "Add Sale Discount",
    text: "Enter the discount percentage.",

    input: "number",
    inputPlaceholder: "Example: 10",

    inputAttributes: {
      min: "1",
      max: "100",
      step: "1"
    },

    showCancelButton: true,
    confirmButtonText: "Next",
    cancelButtonText: "Cancel",

    inputValidator: value => {
      const percent = Number(value);

      if (
        !value ||
        !Number.isInteger(percent) ||
        percent < 1 ||
        percent > 100
      ) {
        return "Enter a whole-number discount from 1 to 100.";
      }

      return undefined;
    }
  });

  if (!sale.isConfirmed) return;

  const salePercent = Number(sale.value);

  const saleEnd = await Swal.fire({
    ...ALERT_THEME,

    icon: "question",
    title: "Sale End Date",
    text: "Choose the sale's final date.",

    input: "date",

    inputAttributes: {
      min: getTodayDate()
    },

    showCancelButton: true,
    confirmButtonText: "Save Sale",
    cancelButtonText: "Cancel",

    inputValidator: value => {
      if (!isValidDateOnly(value)) {
        return "Please choose a valid sale end date.";
      }

      if (value < getTodayDate()) {
        return "Please choose today or a future date.";
      }

      return undefined;
    }
  });

  if (!saleEnd.isConfirmed) return;

  if (
    !isValidDateOnly(saleEnd.value) ||
    saleEnd.value < getTodayDate()
  ) {
    await showWarning(
      "Unavailable Date",
      "Please choose today or a future date."
    );

    return;
  }

  try {
    const response = await fetch(
      `${PRODUCTS_API}/${encodeURIComponent(id)}/sale`,
      {
        method: "PATCH",

        headers: {
          "Content-Type": "application/json",
          ...getAuthHeaders()
        },

        body: JSON.stringify({
          sale_percent: salePercent,
          sale_end: saleEnd.value
        })
      }
    );

    const data = await readJsonResponse(response);

    if (!response.ok || data.success === false) {
      throw new Error(
        data.message || "Failed to add sale."
      );
    }

    await Swal.fire({
      ...ALERT_THEME,
      icon: "success",
      title: "Sale Added",
      text: "Sale added successfully."
    });

    await loadProducts();

  } catch (error) {
    console.error("ADD SALE ERROR:", error);

    await Swal.fire({
      ...ALERT_THEME,
      icon: "error",
      title: "Sale Failed",
      text: error.message || "Cannot update sale."
    });
  }
}


// 21. DELETE PRODUCT
// ======================================================

async function deleteProduct(id) {
  const result = await Swal.fire({
    ...ALERT_THEME,

    icon: "warning",
    title: "Delete Product?",
    text: "This product will be permanently deleted.",

    showCancelButton: true,
    confirmButtonText: "Delete Product",
    cancelButtonText: "Cancel",

    reverseButtons: true,

    confirmButtonColor: "#dc3545",
    cancelButtonColor: "#6c757d"
  });

  if (!result.isConfirmed) return;

  try {
    const response = await fetch(
      `${PRODUCTS_API}/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        headers: getAuthHeaders()
      }
    );

    const data = await readJsonResponse(response);

    if (!response.ok || data.success === false) {
      throw new Error(
        data.message || "Failed to delete product."
      );
    }

    await Swal.fire({
      ...ALERT_THEME,
      icon: "success",
      title: "Deleted",
      text: "Product deleted successfully."
    });

    await loadProducts();

  } catch (error) {
    console.error("DELETE PRODUCT ERROR:", error);

    await Swal.fire({
      ...ALERT_THEME,
      icon: "error",
      title: "Delete Failed",
      text:
        error.message ||
        "Server error while deleting product."
    });
  }
}


// 22. PRODUCT FORM RESET
// ======================================================

function resetProductForm() {
  document
    .getElementById("addProductForm")
    ?.reset();

  const imageInput =
    document.getElementById("productImage");

  if (imageInput) {
    imageInput.value = "";
  }

  clearImagePreview();
  renderAvailabilityOptions();
}

function setupModalReset() {
  const modalElement =
    document.getElementById("addProductModal");

  modalElement?.addEventListener(
    "hidden.bs.modal",
    resetProductForm
  );
}

function setupModalScroll() {
  const modalElement =
    document.getElementById("addProductModal");

  modalElement?.addEventListener(
    "shown.bs.modal",
    () => {
      const modalBody =
        modalElement.querySelector(".modal-body");

      if (modalBody) {
        modalBody.scrollTop = 0;
      }
    }
  );
}


// 23. INVENTORY LOGOUT
// ======================================================

function setupInventoryLogout() {
  const logoutButton =
    document.getElementById("inventoryLogoutBtn");

  const logoutModal =
    document.getElementById("inventoryLogoutModal");

  const confirmLogout =
    document.getElementById("inventoryConfirmLogout");

  const cancelLogout =
    document.getElementById("inventoryCancelLogout");

  const backdrop =
    logoutModal?.querySelector(".logout-backdrop");

  logoutButton?.addEventListener("click", event => {
    event.preventDefault();
    logoutModal?.classList.remove("hidden");
  });

  cancelLogout?.addEventListener("click", event => {
    event.preventDefault();
    logoutModal?.classList.add("hidden");
  });

  backdrop?.addEventListener("click", () => {
    logoutModal?.classList.add("hidden");
  });

  confirmLogout?.addEventListener("click", event => {
    event.preventDefault();

    stopSaleExpiryWatcher();
    clearStaffSession();

    window.location.replace(STAFF_LOGIN_URL);
  });
}


// 24. PAGE INITIALIZATION
// ======================================================

document.addEventListener("DOMContentLoaded", () => {
  console.log("JCN Inventory Product JS loaded.");

  if (!checkInventorySession()) return;

  // PRODUCT SETUP

  renderAvailabilityOptions();
  setupProductActions();
  setupProductFilters();
  setupImagePreview();

  // MODAL AND LOGOUT SETUP

  setupInventoryLogout();
  setupModalReset();
  setupModalScroll();

  // ADD PRODUCT FORM

  const addProductForm =
    document.getElementById("addProductForm");

  if (addProductForm) {
    addProductForm.addEventListener(
      "submit",
      saveProduct
    );
  } else {
    console.error("addProductForm not found.");
  }

  // INITIAL DATA

  loadProducts();
  startSaleExpiryWatcher();
});