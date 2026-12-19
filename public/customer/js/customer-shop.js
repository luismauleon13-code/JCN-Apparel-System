
/* ==========================================================
   JCN APPAREL PRINTING SERVICES
   CUSTOMER SHOP PRODUCTS
========================================================== */

const isLocal = ["localhost", "127.0.0.1"]
  .includes(window.location.hostname);

const API_URL =
  isLocal && window.location.port === "5500"
    ? (window.location.origin + "")
    : "";

const $ = id => document.getElementById(id);

let allProducts = [];
let studioProductIds = new Set();
let cart = [];
let selectedBuyProduct = null;

let modalOpen = false;
let purchaseBusy = false;
let badgesLoading = false;

let savedScrollPosition = 0;
let previousBodyStyle = null;
let previousFocusedElement = null;


/* ==========================================================
   CUSTOMER ACCOUNT
========================================================== */

function getCustomer() {
  try {
    return JSON.parse(
      localStorage.getItem("customerUser") || "{}"
    ) || {};
  } catch {
    return {};
  }
}

function checkLogin() {
  const token = localStorage.getItem("customerToken");
  const customer = getCustomer();

  if (!token || !customer.id) {
    window.location.replace("user-login.html");
    return false;
  }

  return true;
}


/* ==========================================================
   CUSTOMER-SPECIFIC CART
========================================================== */

function getCustomerCartKey() {
  const customer = getCustomer();

  if (!customer.id) return null;

  return `customerCart_${customer.id}`;
}

function readCustomerCart() {
  const key = getCustomerCartKey();

  if (!key) return [];

  try {
    const saved = JSON.parse(
      localStorage.getItem(key) || "[]"
    );

    return Array.isArray(saved) ? saved : [];

  } catch {
    return [];
  }
}

function saveCustomerCart(items) {
  const key = getCustomerCartKey();

  if (!key) {
    throw new Error("Customer session not found.");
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
  const amount = Number(value);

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


/* ==========================================================
   API REQUEST HELPER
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

    if (
      !response.ok ||
      !data ||
      data.success === false
    ) {
      throw new Error(
        data?.message ||
        `Request failed (${response.status}).`
      );
    }

    return data;

  } finally {
    clearTimeout(timeout);
  }
}


/* ==========================================================
   SIDEBAR BADGES
========================================================== */

function setSidebarCount(id, value) {
  const element = $(id);

  if (!element) return;

  const count = Math.max(
    0,
    Math.floor(Number(value) || 0)
  );

  element.textContent =
    count > 99 ? "99+" : String(count);

  element.hidden = count === 0;

  element.title = String(count);

  element.setAttribute(
    "aria-label",
    String(count)
  );
}


/* ==========================================================
   CART COUNT
   TOTAL QUANTITY OF CART ITEMS
========================================================== */

function updateCartCount() {
  cart = readCustomerCart();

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
   UNREAD NOTIFICATION COUNT
========================================================== */

async function loadNotificationCount() {
  try {
    const data = await requestAPI(
      "/api/announcements"
    );

    const announcements = Array.isArray(
      data.announcements
    )
      ? data.announcements
      : [];

    const customer = getCustomer();

const readNotifications = parseArray(
  localStorage.getItem(
    `readAnnouncements_${customer.id}`
  )
).map(String);

    const unreadCount = announcements.filter(
      announcement =>
        !readNotifications.includes(
          String(announcement.id)
        )
    ).length;

    setSidebarCount(
      "totalPromos",
      unreadCount
    );

  } catch (error) {
    console.error(
      "SHOP NOTIFICATION COUNT ERROR:",
      error.message
    );
  }
}


/* ==========================================================
   ACTIVE ORDER COUNT
========================================================== */

async function loadOrderCount() {
  const customer = getCustomer();

  const token = localStorage.getItem(
    "customerToken"
  );

  if (!customer.id || !token) return;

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
      "SHOP ORDER COUNT ERROR:",
      error.message
    );
  }
}


/* ==========================================================
   REFRESH SIDEBAR COUNTS
========================================================== */

async function refreshSidebarCounts() {
  if (!localStorage.getItem("customerToken")) {
    return;
  }

  updateCartCount();

  if (badgesLoading) return;

  badgesLoading = true;

  try {
    await Promise.allSettled([
      loadNotificationCount(),
      loadOrderCount()
    ]);

  } finally {
    badgesLoading = false;
  }
}


/* ==========================================================
   PRODUCT INVENTORY
========================================================== */


function getAvailableSizes(product) {
    return window.JCNVariantAvailability
        .sizes(product)
        .filter(size => size.qty > 0);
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
  const salePercent = Number(
    product.sale_percent || 0
  );

  if (
    salePercent <= 0 ||
    salePercent > 100 ||
    !product.sale_end
  ) {
    return false;
  }

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());

  const datePart = type =>
    parts.find(part => part.type === type)?.value;

  const today = [
    datePart("year"),
    datePart("month"),
    datePart("day")
  ].join("-");

  const saleEnd = String(
    product.sale_end
  ).slice(0, 10);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(saleEnd)) {
    return false;
  }

  return saleEnd >= today;
}

function getFinalPrice(product) {
  const rawPrice = Number(product.price || 0);

  const price = Number.isFinite(rawPrice)
    ? Math.max(0, rawPrice)
    : 0;

  if (!isSaleActive(product)) {
    return price;
  }

  return Number(
    (
      price -
      price * Number(product.sale_percent) / 100
    ).toFixed(2)
  );
}


/* ==========================================================
   AVAILABLE PRODUCT COLORS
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

  const swatches = colors.slice(0, 5)
    .map(color => {
      const key = color.trim().toLowerCase();

      const background =
        COLOR_MAP[key] || "#a0a0a0";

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
   PRODUCT RESULT COUNT
========================================================== */

function updateProductResultCount(count) {
  const resultCount = $("productResultCount");

  if (!resultCount) return;

  resultCount.textContent =
    `${count} ${count === 1 ? "product" : "products"}`;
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

    loadCategories(allProducts);

    filterProducts();

  } catch (error) {
    console.error(
      "LOAD SHOP PRODUCTS ERROR:",
      error.message
    );

    productList.innerHTML = `
      <div class="empty-state">

        <i class="fa-solid fa-circle-exclamation"></i>

        <h3>Unable to load products</h3>

        <p>Please check your connection and try again.</p>

      </div>
    `;

    updateProductResultCount(0);
  }
}


async function loadStudioProductLinks() {
  const catalog = await requestAPI("/api/customer/studio/catalog").catch(() => null);
  const products = Array.isArray(catalog?.products) ? catalog.products : [];
  studioProductIds = new Set(products
    .filter(product => product?.id && product.studio_model_id && isProductAvailable(product))
    .map(product => String(product.id)));

  $("productList")?.querySelectorAll("[data-studio-product]").forEach(link => {
    link.hidden = !studioProductIds.has(link.dataset.studioProduct);
  });
}


/* ==========================================================
   LOAD PRODUCT CATEGORIES
========================================================== */

function loadCategories(products) {
  const categoryFilter = $("categoryFilter");

  if (!categoryFilter) return;

  const previousCategory =
    categoryFilter.value;

  categoryFilter.replaceChildren();

  categoryFilter.add(
    new Option("All Categories", "")
  );

  const categories = [
    ...new Set(
      products
        .map(product => product.category)
        .filter(category =>
          typeof category === "string" &&
          category.trim()
        )
    )
  ].sort((a, b) => a.localeCompare(b));

  categories.forEach(category => {
    categoryFilter.add(
      new Option(category, category)
    );
  });

  if (categories.includes(previousCategory)) {
    categoryFilter.value = previousCategory;
  }
}


/* ==========================================================
   DISPLAY PRODUCT CARDS
========================================================== */

function displayProducts(products) {
  const productList = $("productList");

  if (!productList) return;

  productList.replaceChildren();

  updateProductResultCount(products.length);

  if (!products.length) {
    productList.innerHTML = `
      <div class="no-product-found">

        <i class="fa-solid fa-box-open"></i>

        <h3>No products found</h3>

        <p>Try changing your search or filters.</p>

      </div>
    `;

    return;
  }

  const fragment =
    document.createDocumentFragment();

  products.forEach(product => {

    const title =
      product.title || "Untitled Product";

    const description =
      product.description || "No description available.";

    const category =
      product.category || "Apparel";

    const image = getSafeImage(
      product.product_image
    );

    const originalPrice = Number(
      product.price || 0
    );

    const finalPrice = getFinalPrice(product);

    const saleActive = isSaleActive(product);

    const salePercent = Number(
      product.sale_percent || 0
    );

    const available =
      isProductAvailable(product);


    /* PRODUCT CARD */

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

          ${available ? `
            <a
              class="add-cart-btn studio-customize-link"
              data-studio-product="${escapeHTML(String(product.id))}"
              href="jcn-customize-v2-phase1.html?product=${encodeURIComponent(product.id)}"
              ${studioProductIds.has(String(product.id)) ? "" : "hidden"}
            >
              <i class="fa-solid fa-palette" aria-hidden="true"></i>
              Customize
            </a>
          ` : ""}

        </div>

      </div>
    `;


    /* IMAGE ERROR FALLBACK */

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
   SEARCH, CATEGORY AND SORTING
========================================================== */

function filterProducts() {
  const keyword = String(
    $("searchInput")?.value || ""
  ).trim().toLowerCase();

  const category =
    $("categoryFilter")?.value || "";

  const sort =
    $("sortFilter")?.value || "default";

  let filtered = allProducts.filter(product => {

    const searchableText = [
      product.title,
      product.name,
      product.description,
      product.category
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

    const matchesSearch =
      searchableText.includes(keyword);

    const matchesCategory =
      category === "" ||
      product.category === category;

    return (
      matchesSearch &&
      matchesCategory
    );
  });


  /* SORT AND FILTER OPTIONS */

  switch (sort) {

    case "price-low":

      filtered.sort(
        (a, b) =>
          getFinalPrice(a) - getFinalPrice(b)
      );

      break;


    case "price-high":

      filtered.sort(
        (a, b) =>
          getFinalPrice(b) - getFinalPrice(a)
      );

      break;


    case "name-asc":

      filtered.sort(
        (a, b) =>
          String(a.title || "").localeCompare(
            String(b.title || "")
          )
      );

      break;


    case "name-desc":

      filtered.sort(
        (a, b) =>
          String(b.title || "").localeCompare(
            String(a.title || "")
          )
      );

      break;


    case "sale":

      filtered = filtered.filter(
        isSaleActive
      );

      break;


    case "available":

      filtered = filtered.filter(
        isProductAvailable
      );

      break;


    default:

      break;
  }

  displayProducts(filtered);
}


/* ==========================================================
   RESET FILTERS
========================================================== */

function resetFilters() {
  if ($("searchInput")) {
    $("searchInput").value = "";
  }

  if ($("categoryFilter")) {
    $("categoryFilter").value = "";
  }

  if ($("sortFilter")) {
    $("sortFilter").value = "default";
  }

  filterProducts();
}


/* ==========================================================
   INITIALIZE PRODUCT FILTERS
========================================================== */

function initializeFilters() {
  $("searchInput")?.addEventListener(
    "input",
    filterProducts
  );

  $("categoryFilter")?.addEventListener(
    "change",
    filterProducts
  );

  $("sortFilter")?.addEventListener(
    "change",
    filterProducts
  );

  $("resetFiltersBtn")?.addEventListener(
    "click",
    resetFilters
  );
}


/* ==========================================================
   LOCK BACKGROUND SCROLL
========================================================== */

function lockShopScroll() {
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
    "shop-modal-open"
  );

  document.body.style.position = "fixed";

  document.body.style.top =
    `-${savedScrollPosition}px`;

  document.body.style.left = "0";
  document.body.style.right = "0";
  document.body.style.width = "100%";
  document.body.style.overflow = "hidden";
}


/* ==========================================================
   RESTORE ORIGINAL SCROLL POSITION
========================================================== */

function unlockShopScroll() {
  if (previousBodyStyle === null) return;

  Object.assign(
    document.body.style,
    previousBodyStyle
  );

  document.documentElement.classList.remove(
    "modal-open"
  );

  document.body.classList.remove(
    "shop-modal-open"
  );

  previousBodyStyle = null;

  const previousBehavior =
    document.documentElement.style.scrollBehavior;

  document.documentElement.style.scrollBehavior =
    "auto";

  window.scrollTo(
    0,
    savedScrollPosition
  );

  document.documentElement.style.scrollBehavior =
    previousBehavior;
}


/* ==========================================================
   FIND PRODUCT BY ID
========================================================== */

function openBuyModalById(
  productId,
  mode = "view"
) {
  const product = allProducts.find(
    item =>
      String(item.id) === String(productId)
  );

  if (!product) {
    showToast(
      "Product not found.",
      "error"
    );

    return;
  }

  openBuyModal(product, mode);
}


/* ==========================================================
   OPEN PRODUCT QUICK VIEW
========================================================== */

function openBuyModal(
  product,
  mode = "view"
) {
  const modal = $("buyNowModal");

  if (!modal || modalOpen || purchaseBusy) {
    return;
  }

  selectedBuyProduct = {
    ...product,
    mode
  };

  const sizes = window.JCNVariantAvailability.sizes(product);

  const colors = getAvailableColors(product);

  const available =
    sizes.some(size => size.qty > 0) &&
    colors.length > 0;


  /* PRODUCT IMAGE */

  const image = $("buyModalImage");

  image.src = getSafeImage(
    product.product_image
  );

  image.alt = product.title || "Product";

  image.onerror = () => {
    image.onerror = null;
    image.src = "../../logo.png";
  };


  /* PRODUCT INFORMATION */

  $("buyModalCategory").textContent =
    product.category || "Apparel";

  $("buyModalTitle").textContent =
    product.title || "Untitled Product";

  $("buyModalDescription").textContent =
    product.description || "No description available.";
  window.JCNGarmentDetails?.quickView(product);

  window.JCNPublicProductReviews?.open(
    product,API_URL
  );

  $("buyModalPrice").textContent =
    formatPeso(getFinalPrice(product));


  /* STOCK AVAILABILITY */

  const availabilityBadge =
    $("buyModalAvailability");

  if (availabilityBadge) {

    availabilityBadge.hidden = false;

    availabilityBadge.textContent =
      available
        ? "In Stock"
        : "Out of Stock";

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
      size.size + (size.qty <= 0 ? " - Out of Stock" : ""),
      size.size
    );

    option.disabled = size.qty <= 0;

    option.dataset.stock =
      String(Number(size.qty || 0));

    sizeSelect.add(option);
  });

  sizeSelect.disabled = !sizes.some(size => size.qty > 0);

  const firstAvailableSize = sizes.find(size => size.qty > 0);

  if(firstAvailableSize){
    sizeSelect.value = firstAvailableSize.size;
  }else{
    sizeSelect.selectedIndex = -1;
  }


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


  /* DEFAULT QUANTITY */

  $("buyModalQty").value =
    available ? 1 : 0;


  /* SAVE PREVIOUS FOCUS */

  previousFocusedElement =
    document.activeElement;


  /* OPEN MODAL */

  modalOpen = true;

  modal.classList.remove("hidden");

  modal.setAttribute(
    "aria-hidden",
    "false"
  );

  lockShopScroll();


  /* RESET INTERNAL SCROLL */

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
   SELECTED SIZE STOCK
========================================================== */


function getSelectedStock(){

    const size = $("buyModalSize")?.value;
    const color = $("buyModalColor")?.value;

    if(!selectedBuyProduct || !size || !color){
        return 0;
    }

    return window.JCNVariantAvailability.stock(
        selectedBuyProduct,
        size,
        color
    );
}

function refreshShopVariantColors(){

    if(!selectedBuyProduct) return;

    const api = window.JCNVariantAvailability;
    const select = $("buyModalColor");
    const size = $("buyModalSize")?.value;

    if(!select) return;

    const previous = select.value;

    const colors = api.colors(selectedBuyProduct);

    select.replaceChildren();

    for(const color of colors){

        const available =
            api.stock(selectedBuyProduct,size,color) > 0;

        const option = new Option(
            color + (available ? "" : " - Out of Stock"),
            color
        );

        option.disabled = !available;

        select.add(option);
    }

    const valid = colors.filter(color =>
        api.stock(selectedBuyProduct,size,color) > 0
    );

    select.disabled = !valid.length;

    if(valid.includes(previous)){
        select.value = previous;
    }else if(valid.length){
        select.value = valid[0];
    }else{
        select.selectedIndex = -1;
    }
}

function updateBuyStockLimit(
  resetQuantity = false
) {
  if (!selectedBuyProduct) return;

  const quantityInput = $("buyModalQty");

  refreshShopVariantColors();

  const stock = getSelectedStock();

  const hasColor = Boolean(
    $("buyModalColor")?.value
  );

  const available =
    stock > 0 && hasColor;

  quantityInput.max = String(stock);

  quantityInput.disabled = !available;

  if (resetQuantity) {

    quantityInput.value =
      available ? 1 : 0;

  } else {

    let quantity = Number(
      quantityInput.value
    );

    if (!Number.isInteger(quantity)) {
      quantity = 1;
    }

    quantityInput.value = available
      ? Math.min(
          stock,
          Math.max(1, quantity)
        )
      : 0;
  }


  /* STOCK MESSAGE */

  const stockText = $("buyStockText");

  if (stockText) {

    stockText.textContent = available
      ? `Available stock: ${stock} ${stock === 1 ? "piece" : "pieces"}`
      : "This size and color are currently unavailable.";

    stockText.style.color = available
      ? "var(--gold)"
      : "var(--danger)";
  }

  updateModalTotal();
}


/* ==========================================================
   LIVE ESTIMATED TOTAL
========================================================== */

function updateModalTotal() {
  if (!selectedBuyProduct) return;

  const quantity = Number(
    $("buyModalQty")?.value || 0
  );

  const stock = getSelectedStock();

  const unitPrice = getFinalPrice(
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


  /* UPDATE TOTAL */

  if ($("buyModalTotal")) {

    $("buyModalTotal").textContent =
      formatPeso(
        validQuantity
          ? unitPrice * quantity
          : 0
      );
  }


  /* PURCHASE BUTTONS */

  if ($("quickViewAddCartBtn")) {

    $("quickViewAddCartBtn").disabled =
      !available;
  }

  if ($("quickViewBuyNowBtn")) {

    $("quickViewBuyNowBtn").disabled =
      !available;
  }


  /* QUANTITY BUTTONS */

  if ($("decreaseBuyQty")) {

    $("decreaseBuyQty").disabled =
      purchaseBusy ||
      stock < 1 ||
      quantity <= 1 ||
      !$("buyModalColor")?.value;
  }

  if ($("increaseBuyQty")) {

    $("increaseBuyQty").disabled =
      purchaseBusy ||
      stock < 1 ||
      quantity >= stock ||
      !$("buyModalColor")?.value;
  }
}


/* ==========================================================
   INCREASE / DECREASE QUANTITY
========================================================== */

function changeModalQuantity(change) {
  if (
    !selectedBuyProduct ||
    purchaseBusy
  ) {
    return;
  }

  const stock = getSelectedStock();

  const quantityInput = $("buyModalQty");

  if (
    stock < 1 ||
    !quantityInput ||
    !$("buyModalColor")?.value
  ) {
    return;
  }

  const value = Number(
    quantityInput.value
  );

  const current = Number.isInteger(value)
    ? value
    : 1;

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

  window.JCNPublicProductReviews?.clear();

  selectedBuyProduct = null;

  modalOpen = false;

  unlockShopScroll();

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
  if (
    !selectedBuyProduct ||
    purchaseBusy
  ) {
    return;
  }

  const action =
    mode || selectedBuyProduct.mode;

  if (!["cart", "buy"].includes(action)) {
    return;
  }

  if (!checkLogin()) return;


  /* GET SELECTED VARIANT */

  const size =
    $("buyModalSize")?.value;

  const color =
    $("buyModalColor")?.value;

  const quantity = Number(
    $("buyModalQty")?.value
  );

  const maxStock = getSelectedStock();


  /* VALIDATE VARIANT */

  if (!size || !color) {

    showToast(
      "Please select a size and color.",
      "error"
    );

    return;
  }


  /* VALIDATE QUANTITY */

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


  /* VALIDATE STOCK */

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


  /* FINAL PRODUCT PRICE */

  const finalPrice = Number(
    getFinalPrice(
      selectedBuyProduct
    ).toFixed(2)
  );


  /* PRESERVE EXISTING CART ITEM FORMAT */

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


  /* PREVENT DUPLICATE ACTIONS */

  purchaseBusy = true;

  updateModalTotal();

  try {


    /* ===============================================
       ADD TO CART
    =============================================== */

    if (action === "cart") {

      cart = readCustomerCart();


      /* CHECK TOTAL QUANTITY FOR SAME PRODUCT SIZE */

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


      /* CHECK REMAINING AVAILABLE STOCK */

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


      /* FIND EXISTING CART VARIANT */

      const existing = cart.find(
        cartItem =>
          cartItem.cartKey === item.cartKey
      );


      if (existing) {

        existing.quantity =
          Number(existing.quantity || 0) +
          quantity;

        existing.price =
          item.price;

        existing.original_price =
          item.original_price;

        existing.sale_percent =
          item.sale_percent;

        existing.size =
          item.size;

        existing.color =
          item.color;

        // Move the most recently added variant to the top.
        cart.splice(cart.indexOf(existing), 1);
        cart.unshift(existing);

      } else {

        // New products appear first.
        cart.unshift(item);
      }


      /* SAVE CUSTOMER CART */

      saveCustomerCart(cart);


      /* REFRESH SIDEBAR COUNT */

      updateCartCount();


      /* CLOSE PRODUCT DETAILS */

      closeBuyModal();


      /* SUCCESS MESSAGE */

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
   INITIALIZE PRODUCT MODAL
========================================================== */

function initializeProductModal() {

  /* SIZE */

  $("buyModalSize")?.addEventListener(
    "change",
    () => updateBuyStockLimit(true)
  );


  /* COLOR */

  $("buyModalColor")?.addEventListener(
    "change",
    () => updateBuyStockLimit(false)
  );


  /* QUANTITY INPUT */

  $("buyModalQty")?.addEventListener(
    "input",
    updateModalTotal
  );

  $("buyModalQty")?.addEventListener(
    "change",
    () => updateBuyStockLimit(false)
  );


  /* QUANTITY BUTTONS */

  $("decreaseBuyQty")?.addEventListener(
    "click",
    () => changeModalQuantity(-1)
  );

  $("increaseBuyQty")?.addEventListener(
    "click",
    () => changeModalQuantity(1)
  );


  /* ADD TO CART */

  $("quickViewAddCartBtn")?.addEventListener(
    "click",
    () => confirmBuyNow("cart")
  );


  /* BUY NOW */

  $("quickViewBuyNowBtn")?.addEventListener(
    "click",
    () => confirmBuyNow("buy")
  );


  /* KEYBOARD CONTROLS */

  document.addEventListener(
    "keydown",
    event => {

      if (!modalOpen) return;


      /* ESCAPE TO CLOSE */

      if (event.key === "Escape") {

        event.preventDefault();

        closeBuyModal();

        return;
      }


      /* KEEP FOCUS INSIDE PRODUCT MODAL */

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
   MOBILE SIDEBAR
   MATCH CUSTOMER DASHBOARD
========================================================== */

function initializeMobileSidebar() {
  const sidebar =
    $("customerSidebar");

  const openBtn =
    $("mobileMenuBtn");

  const closeBtn =
    $("closeSidebarBtn");

  const overlay =
    $("sidebarOverlay");

  if (
    !sidebar ||
    !openBtn ||
    !closeBtn ||
    !overlay
  ) {
    return;
  }


  /* OPEN SIDEBAR */

  function openMenu() {
    if (window.innerWidth > 800) return;

    document.body.classList.add(
      "sidebar-open"
    );

    overlay.classList.remove(
      "hidden"
    );

    openBtn.setAttribute(
      "aria-expanded",
      "true"
    );

    closeBtn.focus({
      preventScroll: true
    });
  }


  /* CLOSE SIDEBAR */

  function closeMenu(
    restoreFocus = false
  ) {

    document.body.classList.remove(
      "sidebar-open"
    );

    overlay.classList.add(
      "hidden"
    );

    openBtn.setAttribute(
      "aria-expanded",
      "false"
    );

    if (restoreFocus) {

      openBtn.focus({
        preventScroll: true
      });
    }
  }


  /* HAMBURGER BUTTON */

  openBtn.addEventListener(
    "click",
    () => {

      if (
        document.body.classList.contains(
          "sidebar-open"
        )
      ) {

        closeMenu(true);

      } else {

        openMenu();
      }
    }
  );


  /* CLOSE BUTTON */

  closeBtn.addEventListener(
    "click",
    () => closeMenu(true)
  );


  /* SIDEBAR OVERLAY */

  overlay.addEventListener(
    "click",
    () => closeMenu(true)
  );


  /* CLOSE WHEN SELECTING A MENU */

  sidebar.querySelectorAll(".menu a")
    .forEach(link => {

      link.addEventListener(
        "click",
        () => closeMenu()
      );
    });


  /* CLOSE BEFORE LOGOUT MODAL */

  $("customerLogoutBtn")?.addEventListener(
    "click",
    () => closeMenu()
  );


  /* ESCAPE KEY */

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


  /* RESTORE DESKTOP SIDEBAR */

  window.addEventListener(
    "resize",
    () => {

      if (window.innerWidth > 800) {

        closeMenu();
      }
    }
  );
}


/* ==========================================================
   TOAST NOTIFICATIONS
========================================================== */

function showToast(
  message,
  type = "success"
) {

  document.querySelector(
    ".jcn-toast"
  )?.remove();

  const toast =
    document.createElement("div");

  toast.className = "jcn-toast";

  toast.setAttribute(
    "role",
    type === "error"
      ? "alert"
      : "status"
  );


  /* TOAST ICON */

  const icon =
    document.createElement("i");

  icon.className =
    type === "error"
      ? "fa-solid fa-circle-exclamation"
      : "fa-solid fa-circle-check";

  icon.style.color =
    type === "error"
      ? "var(--danger)"
      : "var(--gold)";


  /* TOAST MESSAGE */

  const text =
    document.createElement("span");

  text.textContent = message;

  toast.append(icon, text);

  document.body.appendChild(toast);


  /* SHOW TOAST */

  requestAnimationFrame(() => {

    toast.classList.add("show");
  });


  /* AUTO REMOVE */

  setTimeout(() => {

    toast.classList.remove("show");

    setTimeout(() => {

      toast.remove();

    }, 300);

  }, 2800);
}


/* ==========================================================
   STORAGE SYNCHRONIZATION
========================================================== */

window.addEventListener(
  "storage",
  event => {

    if (
      event.key === getCustomerCartKey() ||
      event.key === "customerUser" ||
      event.key === null
    ) {

      updateCartCount();
    }

    if (
  event.key === `readAnnouncements_${getCustomer().id}`
) {

      refreshSidebarCounts();
    }

    if (event.key === "customerToken") {

      checkLogin();
    }
  }
);


/* ==========================================================
   REFRESH WHEN RETURNING TO SHOP
========================================================== */

window.addEventListener(
  "pageshow",
  refreshSidebarCounts
);

window.addEventListener(
  "focus",
  refreshSidebarCounts
);

document.addEventListener(
  "visibilitychange",
  () => {

    if (!document.hidden) {

      refreshSidebarCounts();
    }
  }
);


/* ==========================================================
   SHOP INITIALIZATION
========================================================== */

document.addEventListener(
  "DOMContentLoaded",
  () => {

    if (!checkLogin()) return;


    /* INITIALIZE CONTROLS */

    initializeFilters();

    initializeProductModal();

    initializeMobileSidebar();


    /* LOAD SHOP DATA */

    loadProducts();
    loadStudioProductLinks();


    /* LOAD SIDEBAR COUNTS */

    refreshSidebarCounts();


    /* AUTO REFRESH EVERY 30 SECONDS */

    setInterval(() => {

      if (
        !document.hidden &&
        !modalOpen
      ) {

        refreshSidebarCounts();
      }

    }, 30000);
  }
);


/* ==========================================================
   GLOBAL FUNCTIONS FOR HTML EVENTS
========================================================== */

window.openBuyModalById =
  openBuyModalById;

window.openBuyModal =
  openBuyModal;

window.closeBuyModal =
  closeBuyModal;

window.confirmBuyNow =
  confirmBuyNow;
