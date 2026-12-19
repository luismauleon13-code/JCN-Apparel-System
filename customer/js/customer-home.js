
/* ==========================================================
   JCN APPAREL PRINTING SERVICES
   CUSTOMER DASHBOARD
========================================================== */

const isLocal = ["localhost", "127.0.0.1"]
  .includes(window.location.hostname);

const API_URL =
  isLocal && window.location.port === "5500"
    ? (window.location.origin + "")
    : "";

const $ = id => document.getElementById(id);

let allProducts = [];
let allAnnouncements = [];
let cart = [];

let selectedBuyProduct = null;
let selectedCategory = "all";

let savedScrollPosition = 0;
let previousFocusedElement = null;
let previousBodyStyle = null;

let modalOpen = false;
let purchaseBusy = false;
let orderCountLoading = false;
let notificationsLoading = false;

let notificationRevision = 0;

const notificationReadPending = new Set();


/* ==========================================================
   CUSTOMER SESSION
========================================================== */

function getCustomer() {
  try {
    return JSON.parse(
      localStorage.getItem("customerUser") || "{}"
    );
  } catch {
    return {};
  }
}

function checkCustomerLogin() {
  const token = localStorage.getItem("customerToken");
  const customer = getCustomer();

  if (!token || !customer?.id) {
    window.location.replace("user-login.html");
    return false;
  }

  return true;
}


/* ==========================================================
   CUSTOMER USERNAME
========================================================== */

function loadCustomerName() {
  const customer = getCustomer();

  if ($("customerName")) {
    $("customerName").textContent =
      customer.username || "Customer";
  }
}


/* ==========================================================
   CUSTOMER-SPECIFIC CART STORAGE
========================================================== */

function getHomeCartKey() {
  const customer = getCustomer();

  if (!customer?.id) return null;

  return `customerCart_${customer.id}`;
}

function getHomeCart() {
  const key = getHomeCartKey();

  if (!key) return [];

  try {
    const stored = JSON.parse(
      localStorage.getItem(key) || "[]"
    );

    return Array.isArray(stored) ? stored : [];

  } catch {
    return [];
  }
}

function saveHomeCart(items) {
  const key = getHomeCartKey();

  if (!key) {
    throw new Error("Please sign in first.");
  }

  localStorage.setItem(
    key,
    JSON.stringify(items)
  );
}


/* ==========================================================
   GENERAL HELPERS
========================================================== */

function parseArray(value) {
  if (Array.isArray(value)) return value;

  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);

      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  return [];
}

function escapeHTML(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    character => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[character]
  );
}

function formatPeso(value) {
  const amount = Number(value || 0);

  return new Intl.NumberFormat("en-PH", {
    style: "currency",
    currency: "PHP",
    minimumFractionDigits: 2
  }).format(
    Number.isFinite(amount) ? amount : 0
  );
}

function getSafeImage(value) {
  const fallback = "../../logo.png";

  if (!value) return fallback;

  try {
    const url = new URL(
      value,
      window.location.href
    );

    if (
      url.protocol !== "https:" &&
      url.protocol !== "http:"
    ) {
      return fallback;
    }

    return url.href;

  } catch {
    return fallback;
  }
}

function showEmptyState(element, message) {
  if (!element) return;

  element.replaceChildren();

  const box = document.createElement("div");
  box.className = "empty-state";
  box.textContent = message;

  element.appendChild(box);
}


/* ==========================================================
   API REQUEST
========================================================== */

async function requestAPI(endpoint, options = {}) {
  const controller = new AbortController();

  const timeout = setTimeout(
    () => controller.abort(),
    20000
  );

  try {
    const response = await fetch(
      `${API_URL}${endpoint}`,
      {
        ...options,
        cache: "no-store",
        signal: controller.signal
      }
    );

    const data = await response.json()
      .catch(() => null);

    if (!response.ok || !data) {
      throw new Error(
        data?.message ||
        `Request failed (${response.status}).`
      );
    }

    if (data.success === false) {
      throw new Error(
        data.message || "Request failed."
      );
    }

    return data;

  } finally {
    clearTimeout(timeout);
  }
}


/* ==========================================================
   SIDEBAR COUNT BADGES
========================================================== */

function setSidebarCount(id, value) {
  const badge = $(id);

  if (!badge) return;

  const count = Math.max(
    0,
    Math.floor(Number(value) || 0)
  );

  badge.textContent =
    count > 99 ? "99+" : String(count);

  badge.hidden = count === 0;

  badge.title = String(count);

  badge.setAttribute(
    "aria-label",
    String(count)
  );
}


/* ==========================================================
   CART QUANTITY COUNTER
========================================================== */

function updateCartCount() {
  cart = getHomeCart();

  const total = cart.reduce((sum, item) => {
    const quantity = Number(item.quantity);

    return sum + (
      Number.isFinite(quantity) && quantity > 0
        ? Math.floor(quantity)
        : 0
    );

  }, 0);

  setSidebarCount("cartCount", total);
}


/* ==========================================================
   PRODUCT INVENTORY
========================================================== */

function getAvailableSizes(product) {
  return parseArray(product.sizes).filter(size => {
    return (
      size &&
      typeof size.size === "string" &&
      Number(size.qty || 0) > 0
    );
  });
}

function getAvailableColors(product) {
  return parseArray(product.colors)
    .filter(color =>
      typeof color === "string" &&
      color.trim()
    );
}

function isProductAvailable(product) {
  return (
    getAvailableSizes(product).length > 0 &&
    getAvailableColors(product).length > 0
  );
}


/* ==========================================================
   SALE PRICE CALCULATION
========================================================== */

function isSaleActive(product) {
  const percent = Number(product.sale_percent || 0);

  if (
    percent <= 0 ||
    percent > 100 ||
    !product.sale_end
  ) {
    return false;
  }

  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());

  const saleEnd = String(
    product.sale_end
  ).slice(0, 10);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(saleEnd)) {
    return false;
  }

  return saleEnd >= today;
}

function getFinalPrice(product) {
  const price = Math.max(
    0,
    Number(product.price || 0)
  );

  if (!isSaleActive(product)) {
    return price;
  }

  const percent = Number(product.sale_percent);

  return Number(
    (price - price * percent / 100)
      .toFixed(2)
  );
}


/* ==========================================================
   PRODUCT COLORS
========================================================== */

const COLOR_MAP = {
  "black": "#111111",
  "white": "#ffffff",
  "mustard": "#c49b34",
  "army green": "#555c3e",
  "navy blue": "#23344f",
  "maroon": "#6d2438",
  "pink": "#efa0b7",
  "rust": "#a75232",
  "fatigue": "#777c60",
  "taupe": "#9d8d80",
  "blue": "#3666b0",
  "gray": "#888888",
  "grey": "#888888",
  "peach": "#efb89d",
  "dark green": "#244b38",
  "deep royal": "#21439b",
  "mint": "#a4d9c3",
  "red": "#c93636",
  "brown": "#79513b",
  "rose": "#cb778d",
  "yellow": "#f2d04e",
  "purple": "#7955a8",
  "orange": "#ed903b",
  "cream": "#eee3cc",
  "beige": "#cdb99c"
};

function createColorSwatches(product) {
  const colors = getAvailableColors(product);

  if (!colors.length) {
    return "";
  }

  const swatches = colors.slice(0, 5).map(color => {
    const key = color.trim().toLowerCase();

    const background = COLOR_MAP[key] || "#a0a0a0";

    return `
      <span
        class="color-swatch"
        style="background:${background}"
        title="${escapeHTML(color)}"
        aria-label="${escapeHTML(color)}"
      ></span>
    `;
  }).join("");

  const remaining = Math.max(
    0,
    colors.length - 5
  );

  return `
    <div class="product-colors">
      ${swatches}

      ${
        remaining > 0
          ? `<span class="more-colors">+${remaining}</span>`
          : ""
      }
    </div>
  `;
}


/* ==========================================================
   LOAD PRODUCTS
========================================================== */

async function loadProducts() {
  const productList = $("productList");

  if (!productList) return;

  try {
    const data = await requestAPI(
      "/api/admin/products"
    );

    allProducts = Array.isArray(data.products)
      ? data.products
      : [];

    if ($("totalProducts")) {
      $("totalProducts").textContent =
        allProducts.length;
    }

    searchProducts();

  } catch (error) {
    console.error(
      "LOAD PRODUCTS ERROR:",
      error.message
    );

    showEmptyState(
      productList,
      "Unable to load products. Please try again."
    );
  }
}


/* ==========================================================
   FEATURED PRODUCT CARDS
========================================================== */

function displayProducts(products) {
  const productList = $("productList");

  if (!productList) return;

  productList.replaceChildren();

  if (!products.length) {
    productList.innerHTML = `
      <div class="no-product-found">
        <i class="fa-solid fa-box-open"></i>
        <h3>No products found</h3>
        <p>Try another category or search keyword.</p>
      </div>
    `;

    return;
  }

  const fragment = document.createDocumentFragment();

  products.forEach(product => {
    const title =
      product.title || "Untitled Product";

    const description =
      product.description || "No description available.";

    const category =
      product.category || "Apparel";

    const image =
      getSafeImage(product.product_image);

    const originalPrice =
      Number(product.price || 0);

    const finalPrice =
      getFinalPrice(product);

    const saleActive =
      isSaleActive(product);

    const salePercent =
      Number(product.sale_percent || 0);

    const available =
      isProductAvailable(product);

    const card = document.createElement("article");

    card.className = "product-card";

    card.tabIndex = 0;

    card.dataset.productId =
      String(product.id);

    card.setAttribute(
      "aria-label",
      `View details for ${title}`
    );

    card.innerHTML = `
      <div class="product-image-wrap">

        <img
          src="${escapeHTML(image)}"
          alt="${escapeHTML(title)}"
          loading="lazy"
        >

        ${
          saleActive
            ? `
              <span class="sale-badge">
                ${salePercent}% OFF
              </span>
            `
            : ""
        }

      </div>

      <div class="product-info">

        <span class="product-category">
          ${escapeHTML(category)}
        </span>

        <h3 title="${escapeHTML(title)}">
          ${escapeHTML(title)}
        </h3>

        <p>
          ${escapeHTML(description)}
        </p>

        ${createColorSwatches(product)}

        <div class="price-row">

          <div>

            ${
              saleActive
                ? `
                  <span class="old-price">
                    ${formatPeso(originalPrice)}
                  </span>
                `
                : ""
            }

            <span class="price">
              ${formatPeso(finalPrice)}
            </span>

          </div>

        </div>

        ${
          saleActive
            ? `
              <small class="sale-expiry">
                Valid until
                ${escapeHTML(
                  String(product.sale_end).slice(0, 10)
                )}
              </small>
            `
            : ""
        }

        <div class="stock-status ${available ? "in" : "out"}">
          ${available ? "In Stock" : "Out of Stock"}
        </div>

        <div class="product-actions">

          <button
            type="button"
            class="add-cart-btn"
            data-action="cart"
            ${available ? "" : "disabled"}
          >
            <i class="fa-solid fa-cart-plus"></i>
            Add to Cart
          </button>

          <button
            type="button"
            class="buy-btn"
            data-action="buy"
            ${available ? "" : "disabled"}
          >
            Buy Now
          </button>

        </div>

      </div>
    `;


    /* IMAGE FALLBACK */

    const cardImage = card.querySelector("img");

    cardImage.addEventListener(
      "error",
      () => {
        cardImage.src = "../../logo.png";
      },
      { once: true }
    );


    /* ENTIRE PRODUCT CARD CLICKABLE */

    card.addEventListener("click", event => {
      if (event.target.closest("button, a")) {
        return;
      }

      openBuyModal(product, "view");
    });


    /* KEYBOARD ACCESSIBILITY */

    card.addEventListener("keydown", event => {
      if (event.target !== card) return;

      if (
        event.key === "Enter" ||
        event.key === " "
      ) {
        event.preventDefault();

        openBuyModal(product, "view");
      }
    });


    /* ADD CART BUTTON */

    card.querySelector(
      '[data-action="cart"]'
    )?.addEventListener("click", event => {
      event.stopPropagation();

      openBuyModal(product, "cart");
    });


    /* BUY NOW BUTTON */

    card.querySelector(
      '[data-action="buy"]'
    )?.addEventListener("click", event => {
      event.stopPropagation();

      openBuyModal(product, "buy");
    });


    fragment.appendChild(card);
  });

  productList.appendChild(fragment);
}


/* ==========================================================
   SEARCH AND CATEGORY FILTER
========================================================== */

function searchProducts() {
  const keyword = String(
    $("searchProduct")?.value || ""
  ).trim().toLowerCase();

  const category =
    selectedCategory.toLowerCase();

  const filtered = allProducts.filter(product => {
    const productCategory = String(
      product.category || ""
    ).trim().toLowerCase();

    const categoryMatch =
      category === "all" ||
      productCategory === category;

    const searchText = [
      product.title,
      product.name,
      product.category,
      product.description
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

    return (
      categoryMatch &&
      searchText.includes(keyword)
    );
  });

  displayProducts(filtered);
}

function initializeProductFilters() {
  $("searchProduct")?.addEventListener(
    "input",
    searchProducts
  );

  const filterContainer =
    $("productCategoryFilters");

  if (!filterContainer) return;

  filterContainer
    .querySelectorAll(".category-btn")
    .forEach(button => {

      button.addEventListener("click", () => {
        selectedCategory =
          button.dataset.category || "all";

        filterContainer
          .querySelectorAll(".category-btn")
          .forEach(item => {

            const active = item === button;

            item.classList.toggle(
              "active",
              active
            );

            item.setAttribute(
              "aria-pressed",
              String(active)
            );
          });

        searchProducts();
      });
    });
}


/* ==========================================================
   PRODUCT MODAL - BACKGROUND SCROLL LOCK
========================================================== */

function lockDashboardScroll() {
  if (previousBodyStyle !== null) return;

  savedScrollPosition = window.scrollY;

  previousBodyStyle = {
    position: document.body.style.position,
    top: document.body.style.top,
    left: document.body.style.left,
    right: document.body.style.right,
    width: document.body.style.width,
    overflow: document.body.style.overflow
  };

  document.documentElement.classList.add(
    "modal-open"
  );

  document.body.classList.add(
    "buy-modal-open"
  );

  document.body.style.position = "fixed";

  document.body.style.top =
    `-${savedScrollPosition}px`;

  document.body.style.left = "0";
  document.body.style.right = "0";
  document.body.style.width = "100%";
  document.body.style.overflow = "hidden";
}

function unlockDashboardScroll() {
  if (previousBodyStyle === null) return;

  Object.assign(
    document.body.style,
    previousBodyStyle
  );

  document.documentElement.classList.remove(
    "modal-open"
  );

  document.body.classList.remove(
    "buy-modal-open"
  );

  previousBodyStyle = null;

  const oldBehavior =
    document.documentElement.style.scrollBehavior;

  document.documentElement.style.scrollBehavior =
    "auto";

  window.scrollTo(
    0,
    savedScrollPosition
  );

  document.documentElement.style.scrollBehavior =
    oldBehavior;
}


/* ==========================================================
   OPEN PRODUCT BY ID
========================================================== */

function openBuyModalById(productId, mode = "view") {
  const product = allProducts.find(item =>
    String(item.id) === String(productId)
  );

  if (!product) {
    showToast("Product not found.", "error");
    return;
  }

  openBuyModal(product, mode);
}


/* ==========================================================
   OPEN PRODUCT QUICK VIEW MODAL
========================================================== */

function openBuyModal(product, mode = "view") {
  const modal = $("buyNowModal");

  if (!modal || purchaseBusy) return;

  selectedBuyProduct = {
    ...product,
    mode
  };

  const sizes = getAvailableSizes(product);
  const colors = getAvailableColors(product);

  const available =
    sizes.length > 0 &&
    colors.length > 0;

  const image = $("buyModalImage");

  if (image) {
    image.src = getSafeImage(
      product.product_image
    );

    image.alt = product.title || "Product";

    image.onerror = () => {
      image.onerror = null;
      image.src = "../../logo.png";
    };
  }

  $("buyModalCategory").textContent =
    product.category || "Apparel";

  $("buyModalTitle").textContent =
    product.title || "Untitled Product";

  $("buyModalDescription").textContent =
    product.description || "No description available.";
  window.JCNGarmentDetails?.quickView(product);

  $("buyModalPrice").textContent =
    formatPeso(getFinalPrice(product));


  /* AVAILABILITY BADGE */

  const availabilityBadge =
    $("buyModalAvailability");

  if (availabilityBadge) {
    availabilityBadge.hidden = false;

    availabilityBadge.textContent =
      available ? "In Stock" : "Out of Stock";

    availabilityBadge.classList.toggle(
      "out",
      !available
    );
  }


  /* SIZE OPTIONS */

  const sizeSelect = $("buyModalSize");

  sizeSelect.replaceChildren();

  if (!sizes.length) {
    sizeSelect.add(
      new Option("No available sizes", "")
    );
  }

  sizes.forEach(size => {
    const option = new Option(
      size.size,
      size.size
    );

    option.dataset.stock =
      String(Number(size.qty || 0));

    sizeSelect.add(option);
  });

  sizeSelect.disabled = !sizes.length;


  /* COLOR OPTIONS */

  const colorSelect = $("buyModalColor");

  colorSelect.replaceChildren();

  if (!colors.length) {
    colorSelect.add(
      new Option("No available colors", "")
    );
  }

  colors.forEach(color => {
    colorSelect.add(
      new Option(color, color)
    );
  });

  colorSelect.disabled = !colors.length;


  /* INITIAL QUANTITY */

  $("buyModalQty").value = 1;

  previousFocusedElement =
    document.activeElement;

  modalOpen = true;

  modal.classList.remove("hidden");

  modal.setAttribute(
    "aria-hidden",
    "false"
  );

  lockDashboardScroll();

  const modalBody =
    modal.querySelector(".buy-modal-body");

  if (modalBody) {
    modalBody.scrollTop = 0;
  }

  updateBuyStockLimit(true);

  modal.querySelector(".buy-close")?.focus({
    preventScroll: true
  });
}


/* ==========================================================
   CURRENT STOCK LIMIT
========================================================== */

function getSelectedStock() {
  const select = $("buyModalSize");

  if (!select) return 0;

  return Math.max(
    0,
    Math.floor(
      Number(
        select.options[select.selectedIndex]
          ?.dataset.stock || 0
      )
    )
  );
}


/* ==========================================================
   UPDATE MODAL STOCK AND QUANTITY
========================================================== */

function updateBuyStockLimit(resetQuantity = false) {
  const quantityInput = $("buyModalQty");

  if (!quantityInput || !selectedBuyProduct) {
    return;
  }

  const stock = getSelectedStock();

  const hasColor = Boolean(
    $("buyModalColor")?.value
  );

  const canPurchase =
    stock > 0 && hasColor;

  quantityInput.max = String(stock);

  quantityInput.disabled = !canPurchase;

  if (resetQuantity) {
    quantityInput.value = canPurchase ? 1 : 0;
  } else {
    let quantity = Number(quantityInput.value);

    if (!Number.isInteger(quantity)) {
      quantity = 1;
    }

    quantityInput.value = canPurchase
      ? Math.min(stock, Math.max(1, quantity))
      : 0;
  }

  const stockText = $("buyStockText");

  if (stockText) {
    stockText.textContent = canPurchase
      ? `Available stock: ${stock} ${stock === 1 ? "piece" : "pieces"}`
      : "This product is currently unavailable.";

    stockText.style.color = canPurchase
      ? "var(--gold)"
      : "var(--danger)";
  }

  updateModalTotal();
}


/* ==========================================================
   ESTIMATED TOTAL AND BUTTON STATES
========================================================== */

function updateModalTotal() {
  if (!selectedBuyProduct) return;

  const quantity = Number(
    $("buyModalQty")?.value || 0
  );

  const stock = getSelectedStock();

  const price = getFinalPrice(
    selectedBuyProduct
  );

  const validQuantity =
    Number.isInteger(quantity) &&
    quantity >= 1 &&
    quantity <= stock;

  const available = Boolean(
    $("buyModalSize")?.value &&
    $("buyModalColor")?.value &&
    validQuantity &&
    !purchaseBusy
  );

  if ($("buyModalTotal")) {
    $("buyModalTotal").textContent =
      formatPeso(
        price * (
          validQuantity ? quantity : 0
        )
      );
  }

  if ($("quickViewAddCartBtn")) {
    $("quickViewAddCartBtn").disabled =
      !available;
  }

  if ($("quickViewBuyNowBtn")) {
    $("quickViewBuyNowBtn").disabled =
      !available;
  }

  if ($("decreaseBuyQty")) {
    $("decreaseBuyQty").disabled =
      !available || quantity <= 1;
  }

  if ($("increaseBuyQty")) {
    $("increaseBuyQty").disabled =
      !available || quantity >= stock;
  }
}


/* ==========================================================
   QUANTITY BUTTONS
========================================================== */

function changeModalQuantity(change) {
  if (!selectedBuyProduct) return;

  const quantityInput = $("buyModalQty");

  const stock = getSelectedStock();

  if (!quantityInput || stock < 1) return;

  const current = Number(
    quantityInput.value || 1
  );

  quantityInput.value = Math.min(
    stock,
    Math.max(1, current + change)
  );

  updateModalTotal();
}


/* ==========================================================
   CLOSE PRODUCT MODAL
========================================================== */

function closeBuyModal() {
  const modal = $("buyNowModal");

  if (!modal || !modalOpen) return;

  modal.classList.add("hidden");

  modal.setAttribute(
    "aria-hidden",
    "true"
  );

  selectedBuyProduct = null;
  modalOpen = false;

  unlockDashboardScroll();

  if (
    previousFocusedElement &&
    previousFocusedElement.isConnected
  ) {
    previousFocusedElement.focus({
      preventScroll: true
    });
  }

  previousFocusedElement = null;
}


/* ==========================================================
   ADD TO CART / BUY NOW
========================================================== */

function confirmBuyNow(mode = null) {
  if (!selectedBuyProduct || purchaseBusy) {
    return;
  }

  const action = mode ||
    selectedBuyProduct.mode;

  if (!["cart", "buy"].includes(action)) {
    return;
  }

  if (!checkCustomerLogin()) return;

  const size = $("buyModalSize")?.value;
  const color = $("buyModalColor")?.value;

  const quantity = Number(
    $("buyModalQty")?.value
  );

  const maxStock = getSelectedStock();

  if (!size || !color) {
    showToast(
      "Please select a size and color.",
      "error"
    );

    return;
  }

  if (
    !Number.isInteger(quantity) ||
    quantity < 1
  ) {
    showToast(
      "Quantity must be at least 1.",
      "error"
    );

    return;
  }

  if (
    maxStock < 1 ||
    quantity > maxStock
  ) {
    showToast(
      `Only ${maxStock} ${maxStock === 1 ? "piece" : "pieces"} available.`,
      "error"
    );

    updateBuyStockLimit();

    return;
  }

  const finalPrice = Number(
    getFinalPrice(selectedBuyProduct).toFixed(2)
  );

  const item = {
    cartKey:
      `${selectedBuyProduct.id}-${size}-${color}`,

    product_id:
      selectedBuyProduct.id,

    title:
      selectedBuyProduct.title,

    image:
      selectedBuyProduct.product_image,

    price:
      finalPrice,

    original_price:
      Number(selectedBuyProduct.price || 0),

    sale_percent:
      isSaleActive(selectedBuyProduct)
        ? Number(selectedBuyProduct.sale_percent || 0)
        : 0,

    size,
    color,
    quantity
  };

  purchaseBusy = true;

  updateModalTotal();

  try {

    /* ========================================
       ADD TO CART
    ======================================== */

    if (action === "cart") {
      cart = getHomeCart();

      // Stock is stored per size in the
      // existing product schema.
      // Count all colors using the same size.

      const existingSizeQuantity = cart.reduce(
        (total, cartItem) => {

          const sameProduct =
            String(cartItem.product_id) ===
            String(item.product_id);

          const sameSize =
            String(cartItem.size) ===
            String(item.size);

          return total + (
            sameProduct && sameSize
              ? Math.max(
                  0,
                  Number(cartItem.quantity) || 0
                )
              : 0
          );
        },
        0
      );

      if (
        existingSizeQuantity + quantity >
        maxStock
      ) {
        const remaining = Math.max(
          0,
          maxStock - existingSizeQuantity
        );

        showToast(
          remaining > 0
            ? `You can add ${remaining} more for size ${size}.`
            : `Your cart already contains all available stock for size ${size}.`,
          "error"
        );

        return;
      }

      const existing = cart.find(
        cartItem =>
          cartItem.cartKey === item.cartKey
      );

      if (existing) {
        existing.quantity =
          Number(existing.quantity || 0) +
          quantity;

        existing.price = item.price;

        existing.original_price =
          item.original_price;

        existing.sale_percent =
          item.sale_percent;

      } else {
        cart.push(item);
      }

      saveHomeCart(cart);

      updateCartCount();

      closeBuyModal();

      showToast(
        "Product successfully added to cart."
      );

      return;
    }


       // =================================================
    // BUY NOW - CUSTOMER CHECKOUT SESSION
    // =================================================

    const checkoutCustomer = JSON.parse(
      localStorage.getItem("customerUser") || "{}"
    );

    if (!checkoutCustomer.id) {
      window.location.href = "user-login.html";
      return;
    }

    const checkoutSession = {
      customer_id: checkoutCustomer.id,

      source: "buy-now",

      items: [item],

      payment_method: "COD",

      created_at: new Date().toISOString()
    };

    // SAVE CUSTOMER CHECKOUT SESSION

    sessionStorage.setItem(
      `checkoutSession_${checkoutCustomer.id}`,
      JSON.stringify(checkoutSession)
    );

    // RESET PREVIOUS PAYMENT SELECTION

    sessionStorage.removeItem(
      `checkoutPayment_${checkoutCustomer.id}`
    );

    // REMOVE OLD SHARED CHECKOUT STORAGE

    localStorage.removeItem("checkoutItems");

    // CLOSE BUY NOW MODAL

    closeBuyModal();

    // PROCEED TO CHECKOUT

    window.location.href =
      "customer-checkout.html";

  } catch (error) {

    console.error(
      "PURCHASE ERROR:",
      error.message
    );

    showToast(
      "Unable to complete this action.",
      "error"
    );

  } finally {

    purchaseBusy = false;

    updateModalTotal();

  }
}

/* ==========================================================
   PRODUCT MODAL EVENT LISTENERS
========================================================== */

function initializeProductModal() {
  $("buyModalSize")?.addEventListener(
    "change",
    () => updateBuyStockLimit(true)
  );

  $("buyModalColor")?.addEventListener(
    "change",
    () => updateBuyStockLimit(false)
  );

  $("buyModalQty")?.addEventListener(
    "input",
    updateModalTotal
  );

  $("buyModalQty")?.addEventListener(
    "change",
    () => updateBuyStockLimit(false)
  );

  $("decreaseBuyQty")?.addEventListener(
    "click",
    () => changeModalQuantity(-1)
  );

  $("increaseBuyQty")?.addEventListener(
    "click",
    () => changeModalQuantity(1)
  );

  $("quickViewAddCartBtn")?.addEventListener(
    "click",
    () => confirmBuyNow("cart")
  );

  $("quickViewBuyNowBtn")?.addEventListener(
    "click",
    () => confirmBuyNow("buy")
  );

  document.addEventListener(
    "keydown",
    event => {
      if (!modalOpen) return;

      if (event.key === "Escape") {
        event.preventDefault();

        closeBuyModal();

        return;
      }

      /* KEEP KEYBOARD FOCUS INSIDE MODAL */

      if (event.key === "Tab") {
        const modal = $("buyNowModal");

        const focusable = Array.from(
          modal.querySelectorAll(
            'button:not(:disabled), ' +
            'input:not(:disabled), ' +
            'select:not(:disabled), ' +
            'a[href]'
          )
        ).filter(element =>
          element.getClientRects().length > 0
        );

        if (!focusable.length) return;

        const first = focusable[0];

        const last =
          focusable[focusable.length - 1];

        if (
          event.shiftKey &&
          document.activeElement === first
        ) {
          event.preventDefault();
          last.focus();

        } else if (
          !event.shiftKey &&
          document.activeElement === last
        ) {
          event.preventDefault();
          first.focus();
        }
      }
    }
  );
}



/* ==========================================================
   JCN CENTRALIZED CUSTOMER NOTIFICATIONS
   DASHBOARD INTEGRATION
========================================================== */


/* ==========================================================
   NOTIFICATION API REQUEST
========================================================== */

async function dashboardNotificationRequest(
  path = "",
  options = {}
) {

  const token =
    localStorage.getItem("customerToken");

  if (!token) {

    throw new Error(
      "Please sign in again."
    );

  }

  return requestAPI(

    `/api/customer/notifications${path}`,

    {

      ...options,

      headers: {

        ...options.headers,

        Authorization: `Bearer ${token}`

      }

    }

  );

}


/* ==========================================================
   PHILIPPINE TIMEZONE PARSER
========================================================== */

function parseDashboardNotificationDate(value) {

  if (!value) return null;

  let timestamp = String(value)
    .trim()
    .replace(" ", "T");

  if (

    timestamp.includes("T") &&

    /[+-]\d{2}$/.test(timestamp)

  ) {

    timestamp += ":00";

  }

  const hasTimezone =
    /(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp);

  if (!hasTimezone && timestamp.includes("T")) {

    timestamp += "Z";

  }

  if (window.JCNTime?.parse) {

    return window.JCNTime.parse(timestamp);

  }

  const date = new Date(timestamp);

  return Number.isNaN(date.getTime())
    ? null
    : date;

}


/* ==========================================================
   NORMALIZE DASHBOARD ANNOUNCEMENT
========================================================== */

function normalizeDashboardAnnouncement(item) {

  return {

    id: String(item.id),

    category: "announcement",

    title:
      String(item.title || "Shop Announcement"),

    message:
      String(item.message || ""),

    created_at:
      item.created_at || null,

    reference_id:
      item.reference_id || null,

    reference_type:
      item.reference_type || null,

    is_read:
      item.is_read === true,

    read_at:
      item.read_at || null

  };

}


/* ==========================================================
   LOAD LATEST ANNOUNCEMENTS

   Only the latest three announcements are displayed
   on the dashboard.

   All notification categories are available inside
   the Customer Notification Center.
========================================================== */

async function loadNotifications() {

  if (

    notificationsLoading ||

    notificationReadPending.size > 0

  ) {

    return;

  }

  if (!checkCustomerLogin()) return;

  const accountId =
    String(getCustomer().id);

  const token =
    localStorage.getItem("customerToken");

  const revision =
    notificationRevision;

  notificationsLoading = true;

  try {

    const data =
      await dashboardNotificationRequest(

        "?category=announcement&limit=3&offset=0"

      );


    /* VERIFY CURRENT CUSTOMER SESSION */

    if (

      String(getCustomer().id) !== accountId ||

      localStorage.getItem("customerToken") !== token ||

      revision !== notificationRevision

    ) {

      return;

    }


    /* VALIDATE RESPONSE */

    if (!Array.isArray(data.notifications)) {

      throw new Error(

        "Invalid notification response."

      );

    }


    /* NORMALIZE DATABASE RECORDS */

    allAnnouncements = data.notifications

      .filter(item =>

        item &&

        item.id != null &&

        item.category === "announcement"

      )

      .map(normalizeDashboardAnnouncement)

      .sort((a, b) => {

        const dateA =
          parseDashboardNotificationDate(a.created_at);

        const dateB =
          parseDashboardNotificationDate(b.created_at);

        return (

          (dateB?.getTime() || 0) -

          (dateA?.getTime() || 0)

        );

      });


    /* DISPLAY LATEST ANNOUNCEMENTS */

    renderNotifications();

  } catch (error) {

    console.error(

      "JCN DASHBOARD NOTIFICATIONS ERROR:",

      error.message

    );

    // Preserve existing announcements when
    // a background request temporarily fails.

    if (!allAnnouncements.length) {

      showEmptyState(

        $("notificationList"),

        "Unable to load announcements."

      );

    }

  } finally {

    notificationsLoading = false;

  }

}


/* ==========================================================
   RENDER DASHBOARD ANNOUNCEMENTS

   Sidebar unread count is handled exclusively
   by global-notifications.js.
========================================================== */

function renderNotifications() {

  const notificationList =
    $("notificationList");

  if (!notificationList) return;

  notificationList.replaceChildren();


  /* EMPTY ANNOUNCEMENT STATE */

  if (!allAnnouncements.length) {

    showEmptyState(

      notificationList,

      "No announcements yet."

    );

    return;

  }


  /* DISPLAY LATEST THREE ANNOUNCEMENTS */

  allAnnouncements.slice(0, 3)

    .forEach(item => {

      const isRead =
        item.is_read === true;

      const row =
        document.createElement("div");

      row.className =

        `notification-item ${isRead ? "read" : ""}`;

      row.tabIndex = 0;

      row.style.cursor = "pointer";

      row.setAttribute(

        "role",

        "button"

      );

      row.setAttribute(

        "aria-label",

        `${isRead ? "Read" : "Unread"} announcement: ${item.title}`

      );


      /* ANNOUNCEMENT CARD */

      row.innerHTML = `

        <i class="fa-solid fa-bell"></i>

        <div>

          <h4>

            ${escapeHTML(
              item.title || "Announcement"
            )}

          </h4>

          <p>

            ${escapeHTML(
              item.message || ""
            )}

          </p>

        </div>

        ${

          !isRead

            ? `

              <span

                class="sidebar-count"

                title="Unread announcement"

              >

                New

              </span>

            `

            : ""

        }

      `;


      /* OPEN ANNOUNCEMENT */

      row.addEventListener(

        "click",

        () => openAnnouncementModal(item)

      );


      /* KEYBOARD ACCESSIBILITY */

      row.addEventListener(

        "keydown",

        event => {

          if (

            event.key === "Enter" ||

            event.key === " "

          ) {

            event.preventDefault();

            openAnnouncementModal(item);

          }

        }

      );

      notificationList.appendChild(row);

    });

}


/* ==========================================================
   MARK ANNOUNCEMENT AS READ

   Read status is saved directly to Supabase.
   No localStorage read status is used.
========================================================== */

async function markAsRead(notificationId) {

  const id = String(notificationId);

  const accountId =
    String(getCustomer().id || "");

  const token =
    localStorage.getItem("customerToken");

  if (!accountId || !token) {

    return false;

  }


  /* FIND NOTIFICATION */

  const notification =
    allAnnouncements.find(

      item => String(item.id) === id

    );

  if (!notification) {

    return false;

  }

  if (notification.is_read === true) {

    return true;

  }


  /* PREVENT DUPLICATE REQUESTS */

  if (notificationReadPending.has(id)) {

    return false;

  }

  notificationReadPending.add(id);

  notificationRevision++;


  try {

    /* UPDATE SUPABASE READ STATUS */

    const data =
      await dashboardNotificationRequest(

        `/${encodeURIComponent(id)}/read`,

        {

          method: "PATCH"

        }

      );


    /* VERIFY CUSTOMER SESSION */

    if (

      String(getCustomer().id) !== accountId ||

      localStorage.getItem("customerToken") !== token

    ) {

      return false;

    }


    /* VALIDATE DATABASE RESPONSE */

    if (

      !data.notification ||

      data.notification.is_read !== true

    ) {

      throw new Error(

        "Unable to confirm notification read status."

      );

    }


    /* UPDATE LOCAL DISPLAY */

    notification.is_read = true;

    notification.read_at =
      data.notification.read_at || null;


    /* REFRESH ANNOUNCEMENT CARDS */

    renderNotifications();


    /* SYNCHRONIZE GLOBAL SIDEBAR COUNT */

    if (window.JCNNotifications?.refresh) {

      window.JCNNotifications.refresh();

    }

    return true;

  } catch (error) {

    console.error(

      "JCN NOTIFICATION READ ERROR:",

      error.message

    );

    if (

      String(getCustomer().id) === accountId &&

      localStorage.getItem("customerToken") === token

    ) {

      showToast(

        "Unable to update notification read status.",

        "error"

      );

    }

    return false;

  } finally {

    notificationReadPending.delete(id);

    notificationRevision++;

  }

}

/* ==========================================================
   ANNOUNCEMENT QUICK VIEW
========================================================== */

function openAnnouncementModal(announcement) {
  const oldDialog =
    $("jcnAnnouncementModal");

  if (oldDialog) oldDialog.remove();

  const dialog = document.createElement("dialog");

  dialog.id = "jcnAnnouncementModal";

  dialog.className =
    "announcement-quick-modal";

  dialog.style.cssText = `
    width: min(500px, calc(100% - 30px));
    max-height: 85dvh;
    margin: auto;
    padding: 24px;
    border: 1px solid var(--gold-border);
    border-radius: 16px;
    background: var(--panel);
    color: var(--text);
    overflow-y: auto;
    overscroll-behavior: contain;
  `;

  dialog.innerHTML = `
    <div style="
      display:flex;
      align-items:center;
      justify-content:space-between;
      gap:12px;
      margin-bottom:18px;
    ">

      <span style="
        color:var(--gold);
        font-size:11px;
        font-weight:800;
        letter-spacing:1px;
      ">
        SHOP ANNOUNCEMENT
      </span>

      <button
        type="button"
        class="buy-close"
        aria-label="Close announcement"
      >
        <i class="fa-solid fa-xmark"></i>
      </button>

    </div>

    <h2 style="
      font-size:22px;
      margin-bottom:12px;
    ">
      ${escapeHTML(
        announcement.title || "Announcement"
      )}
    </h2>

    <p style="
      color:var(--muted);
      font-size:14px;
      line-height:1.8;
      white-space:pre-wrap;
      overflow-wrap:anywhere;
    ">
      ${escapeHTML(announcement.message || "")}
    </p>

    <button
      type="button"
      class="primary-btn announcement-ok-btn"
      style="
        width:100%;
        margin-top:22px;
      "
    >
      Close
    </button>
  `;

  document.body.appendChild(dialog);

  const originalOverflow =
    document.documentElement.style.overflow;

  document.documentElement.style.overflow =
    "hidden";

  const close = () => dialog.close();

  dialog.querySelector(
    ".buy-close"
  ).addEventListener("click", close);

  dialog.querySelector(
    ".announcement-ok-btn"
  ).addEventListener("click", close);

  dialog.addEventListener("click", event => {
    if (event.target === dialog) {
      const rect = dialog.getBoundingClientRect();

      const outside =
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom;

      if (outside) close();
    }
  });

  dialog.addEventListener("close", () => {
    document.documentElement.style.overflow =
      originalOverflow;

    dialog.remove();
  });

  dialog.showModal();

  markAsRead(announcement.id);
}


/* ==========================================================
   ACTIVE ORDER COUNT
========================================================== */

async function loadOrderCount() {
  if (orderCountLoading) return;

  const customer = getCustomer();

  const token =
    localStorage.getItem("customerToken");

  if (!customer?.id || !token) return;

  orderCountLoading = true;

  try {
    const data = await requestAPI(
      `/api/customer/orders/${encodeURIComponent(customer.id)}`,
      {
        headers: {
          Authorization: `Bearer ${token}`
        }
      }
    );

    const orders = Array.isArray(data.orders)
      ? data.orders
      : [];

    const inactiveStatuses = new Set([
      "cancelled",
      "canceled",
      "completed",
      "delivered"
    ]);

    const activeOrders = orders.filter(order => {
      const belongsToCustomer =
        String(order.user_id) ===
        String(customer.id);

      const status = String(
        order.status || ""
      ).trim().toLowerCase();

      return (
        belongsToCustomer &&
        !inactiveStatuses.has(status)
      );
    });

    setSidebarCount(
      "orderCount",
      activeOrders.length
    );

  } catch (error) {
    console.error(
      "ORDER COUNT ERROR:",
      error.message
    );

  } finally {
    orderCountLoading = false;
  }
}


/* ==========================================================
   SHOP MEDIA CAROUSEL
========================================================== */

function initializeShopMedia() {
  const container = $("shopMediaShowcase");

  if (!container) return;

  const slides = Array.from(
    container.querySelectorAll(".media-slide")
  );

  const previousBtn =
    $("previousMediaBtn");

  const nextBtn =
    $("nextMediaBtn");

  const indicators =
    $("mediaIndicators");

  if (!slides.length) return;

  let currentIndex = 0;
  let carouselTimer = null;
  let paused = false;

  const reduceMotion = window.matchMedia(
    "(prefers-reduced-motion: reduce)"
  );

  const multipleSlides = slides.length > 1;

  if (previousBtn) {
    previousBtn.hidden = !multipleSlides;
  }

  if (nextBtn) {
    nextBtn.hidden = !multipleSlides;
  }

  if (indicators) {
    indicators.hidden = !multipleSlides;

    indicators.replaceChildren();
  }


  /* CREATE INDICATORS */

  slides.forEach((slide, index) => {
    if (!indicators || !multipleSlides) return;

    const button = document.createElement("button");

    button.type = "button";

    button.className = "media-dot";

    button.setAttribute(
      "aria-label",
      `Show media ${index + 1}`
    );

    button.addEventListener("click", () => {
      showSlide(index);
      restartTimer();
    });

    indicators.appendChild(button);
  });


  /* DISPLAY ACTIVE MEDIA */

  function showSlide(index) {
    currentIndex = (
      index + slides.length
    ) % slides.length;

    slides.forEach((slide, position) => {
      const active =
        position === currentIndex;

      slide.classList.toggle(
        "active",
        active
      );

      slide.hidden = !active;

      const video =
        slide.querySelector("video");

      if (video) {
        if (active && !paused && !document.hidden) {
          video.muted = true;

          if (!reduceMotion.matches) {
            video.play().catch(() => {});
          }
        } else {
          video.pause();
        }
      }
    });

    indicators
      ?.querySelectorAll("button")
      .forEach((button, position) => {

        const active =
          position === currentIndex;

        button.classList.toggle(
          "active",
          active
        );

        button.setAttribute(
          "aria-current",
          String(active)
        );
      });
  }


  /* AUTOMATIC SLIDESHOW */

  function restartTimer() {
    clearInterval(carouselTimer);

    if (
      !multipleSlides ||
      paused ||
      document.hidden ||
      reduceMotion.matches
    ) {
      return;
    }

    carouselTimer = setInterval(() => {
      showSlide(currentIndex + 1);
    }, 6000);
  }


  /* PREVIOUS / NEXT */

  previousBtn?.addEventListener(
    "click",
    () => {
      showSlide(currentIndex - 1);
      restartTimer();
    }
  );

  nextBtn?.addEventListener(
    "click",
    () => {
      showSlide(currentIndex + 1);
      restartTimer();
    }
  );


  /* PAUSE ON HOVER */

  container.addEventListener(
    "mouseenter",
    () => {
      paused = true;
      clearInterval(carouselTimer);
    }
  );

  container.addEventListener(
    "mouseleave",
    () => {
      paused = false;
      restartTimer();
    }
  );


  /* PAUSE WHEN BROWSER TAB IS HIDDEN */

  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) {
        clearInterval(carouselTimer);

        slides.forEach(slide => {
          slide.querySelector("video")?.pause();
        });
      } else {
        showSlide(currentIndex);
        restartTimer();
      }
    }
  );

  reduceMotion.addEventListener(
    "change",
    () => {
      if (reduceMotion.matches) {
        slides.forEach(slide => {
          slide.querySelector("video")?.pause();
        });
      }

      restartTimer();
    }
  );

  showSlide(0);

  restartTimer();
}


/* ==========================================================
   MOBILE SIDEBAR

   Uses the existing dashboard HTML elements.
   No duplicate hamburger buttons.
========================================================== */

function initializeMobileSidebar() {
  const sidebar = $("customerSidebar");

  const openBtn = $("mobileMenuBtn");

  const closeBtn = $("closeSidebarBtn");

  const overlay = $("sidebarOverlay");

  if (
    !sidebar ||
    !openBtn ||
    !closeBtn ||
    !overlay
  ) {
    return;
  }

  function openMenu() {
    if (window.innerWidth > 800) return;

    document.body.classList.add(
      "sidebar-open"
    );

    overlay.classList.remove("hidden");

    openBtn.setAttribute(
      "aria-expanded",
      "true"
    );

    closeBtn.focus();
  }

  function closeMenu(restoreFocus = false) {
    document.body.classList.remove(
      "sidebar-open"
    );

    overlay.classList.add("hidden");

    openBtn.setAttribute(
      "aria-expanded",
      "false"
    );

    if (restoreFocus) {
      openBtn.focus();
    }
  }

  openBtn.addEventListener("click", () => {
    if (
      document.body.classList.contains(
        "sidebar-open"
      )
    ) {
      closeMenu(true);
    } else {
      openMenu();
    }
  });

  closeBtn.addEventListener(
    "click",
    () => closeMenu(true)
  );

  overlay.addEventListener(
    "click",
    () => closeMenu(true)
  );

  sidebar.querySelectorAll(".menu a")
    .forEach(link => {
      link.addEventListener(
        "click",
        () => closeMenu()
      );
    });

  document.addEventListener(
    "keydown",
    event => {
      if (
        event.key === "Escape" &&
        document.body.classList.contains(
          "sidebar-open"
        )
      ) {
        closeMenu(true);
      }
    }
  );

  window.addEventListener("resize", () => {
    if (window.innerWidth > 800) {
      closeMenu();
    }
  });

  $("customerLogoutBtn")?.addEventListener(
    "click",
    () => closeMenu()
  );
}


/* ==========================================================
   TOAST NOTIFICATIONS
========================================================== */

function showToast(message, type = "success") {
  document.querySelector(".jcn-toast")?.remove();

  const toast = document.createElement("div");

  toast.className = "jcn-toast";

  toast.setAttribute(
    "role",
    type === "error" ? "alert" : "status"
  );

  const icon = document.createElement("i");

  icon.className = type === "error"
    ? "fa-solid fa-circle-exclamation"
    : "fa-solid fa-circle-check";

  icon.style.color = type === "error"
    ? "var(--danger)"
    : "var(--gold)";

  const text = document.createElement("span");

  text.textContent = message;

  toast.append(icon, text);

  document.body.appendChild(toast);

  requestAnimationFrame(() => {
    toast.classList.add("show");
  });

  setTimeout(() => {
    toast.classList.remove("show");

    setTimeout(() => toast.remove(), 300);
  }, 2800);
}


/* ==========================================================
   REFRESH CUSTOMER BADGES
========================================================== */

function refreshDashboardBadges() {
  if (!localStorage.getItem("customerToken")) {
    return;
  }

  updateCartCount();

  loadOrderCount();

  loadNotifications();
}


/* ==========================================================
   STORAGE SYNCHRONIZATION
========================================================== */

window.addEventListener("storage", event => {

  // CART SYNCHRONIZATION

  if (

    event.key === getHomeCartKey() ||

    event.key === null

  ) {

    updateCartCount();

  }


  // CUSTOMER SESSION SYNCHRONIZATION

  if (

    event.key === "customerToken" ||

    event.key === "customerUser" ||

    event.key === null

  ) {

    window.location.reload();

  }

});


/* ==========================================================
   DASHBOARD INITIALIZATION
========================================================== */

document.addEventListener(
  "DOMContentLoaded",
  () => {
    if (!checkCustomerLogin()) return;

    // Username instead of full name
    loadCustomerName();

    // Dashboard controls
    initializeMobileSidebar();
    initializeShopMedia();
    initializeProductFilters();
    initializeProductModal();

    // Database and customer information
    loadProducts();
    loadNotifications();
    updateCartCount();
    loadOrderCount();

    // Refresh every 30 seconds while visible
    setInterval(() => {
      if (!document.hidden && !modalOpen) {
        refreshDashboardBadges();
      }
    }, 30000);
  }
);


/* ==========================================================
   REFRESH WHEN RETURNING TO DASHBOARD
========================================================== */

window.addEventListener(
  "pageshow",
  refreshDashboardBadges
);

window.addEventListener(
  "focus",
  refreshDashboardBadges
);

document.addEventListener(
  "visibilitychange",
  () => {
    if (!document.hidden) {
      refreshDashboardBadges();
    }
  }
);


/* ==========================================================
   GLOBAL FUNCTIONS FOR HTML EVENTS
========================================================== */

window.openBuyModalById = openBuyModalById;
window.closeBuyModal = closeBuyModal;
window.confirmBuyNow = confirmBuyNow;
window.markAsRead = markAsRead;
