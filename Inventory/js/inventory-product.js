// ======================================================
// JCN APPAREL - INVENTORY PRODUCT MANAGEMENT
// ======================================================

// 01. API CONFIGURATION
// ======================================================

const API_BASE_URL =
  ["localhost", "127.0.0.1"].includes(location.hostname) &&
  location.port === "5500"
    ? (window.location.origin + "")
    : "";

const PRODUCTS_API = `${API_BASE_URL}/api/admin/products`;
const STAFF_LOGIN_URL = "../../admin/html/admin-login.html";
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

const defaultSizes = ["XS", "S", "M", "L", "XL", "2XL", "3XL"]
  .map(size => ({ size, length: "", width: "", sleeve: "" }));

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

  if (window.JCNAdminOperations) {

    return window.JCNAdminOperations.logout();

  }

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


/* JCN MASTER APPAREL CATALOG INTEGRATION */

let masterApparelCatalog = [];
let activeApparelTemplate = null;

function currentApparelSizes() {
    if (!activeApparelTemplate) {
        return defaultSizes;
    }

    return activeApparelTemplate.sizeChart.map(item => ({
        size: item.size,
        length: "",
        width: "",
        sleeve: ""
    }));
}

function currentApparelColors() {
    if (!activeApparelTemplate) {
        return defaultColors;
    }

    return activeApparelTemplate.colors
        .filter(color => !color.verificationRequired)
        .map(color => color.name);
}

const specFields = [
  ["brand", "Brand", 80], ["sku", "Product code / SKU", 80],
  ["fabric", "Fabric type", 140], ["composition", "Material composition", 180],
  ["gsm", "Fabric weight (GSM)", 4], ["fit", "Garment fit", 80],
  ["care", "Verified care instructions", 600]
];

// This editor never sends stock counts. Missing measurements remain blank.
function garmentEditor(product, sizes) {
  const panel = document.createElement("details");
  panel.className = "jcn-spec-editor edit-field full-width col-12";
  const fields = product?.garment_specs || {};
  const editable = !product || Object.hasOwn(product, "garment_specs");
  panel.innerHTML = `
    <summary>Product specifications &amp; size guide</summary>
    <p>Use verified garment information only. Leave unknown values blank.</p>
    ${editable ? "" : "<p>Additional specifications require the catalog update. Size measurements can still be edited.</p>"}
    <fieldset class="jcn-spec-grid" ${editable ? "" : "disabled"}>
      ${specFields.map(([key, label, limit]) => `<label>${label}
        <input class="form-control custom-input" data-spec="${key}" maxlength="${limit}"
          ${key === "gsm" ? 'inputmode="numeric"' : ''}
          value="${escapeHTML(fields[key])}">
      </label>`).join("")}
    </fieldset>
    <h4>Size guide (inches)</h4>
    <p>Measure the garment laid flat. Width is from underarm to underarm.</p>
    <div class="jcn-measurements">
      <div><b>Size</b><b>Length</b><b>Width</b><b>Sleeve</b></div>
      ${sizes.map(row => `<div data-measure-size="${escapeHTML(row.size)}">
        <strong>${escapeHTML(row.size)}</strong>
        ${["length", "width", "sleeve"].map(key => `<input type="text" inputmode="decimal"
          class="form-control custom-input" aria-label="${escapeHTML(row.size)} ${key} in inches"
          data-measure="${key}" value="${escapeHTML(row[key])}" maxlength="6">`).join("")}
      </div>`).join("")}
    </div>
    <p class="jcn-guide-empty">Select sizes to enter their measurements.</p>`;
  return panel;
}

function updateGuideRows(panel, sizes) {
  for (const row of panel.querySelectorAll("[data-measure-size]")) {
    row.hidden = !sizes.includes(row.dataset.measureSize);
  }
  panel.querySelector(".jcn-guide-empty").hidden = sizes.length > 0;
}

function readGarmentEditor(panel) {
  const specs = {};
  let changed = false;
  function reject(input, reason) {
    panel.open = true;
    input.focus();
    throw new Error(reason);
  }
  for (const input of panel.querySelectorAll("[data-spec]")) {
    const value = input.value.trim();
    if (input.defaultValue.trim() !== value) changed = true;
    if (value) specs[input.dataset.spec] = value;
  }
  if (specs.gsm && !/^[1-9]\d{0,3}$/.test(specs.gsm))
    reject(panel.querySelector('[data-spec="gsm"]'), "Enter a positive whole number for GSM.");
  if (specs.gsm && /^(?:KIGEN[ -]*)?9900$/i.test(specs.sku || "") &&
      (!specs.brand || /^KIGEN$/i.test(specs.brand)))
    reject(panel.querySelector('[data-spec="gsm"]'), "Leave KIGEN 9900 fabric weight blank until the supplier confirms it.");
  const measurements = [];
  for (const row of panel.querySelectorAll("[data-measure-size]:not([hidden])")) {
    const entry = { size: row.dataset.measureSize };
    for (const input of row.querySelectorAll("[data-measure]")) {
      const value = input.value.trim();
      if (input.defaultValue === value) continue;
      if (value && (!/^\d{1,3}(?:\.\d{1,2})?$/.test(value) || Number(value) <= 0))
        reject(input, "Enter positive measurements in inches with up to two decimal places, or leave them blank.");
      entry[input.dataset.measure] = value;
    }
    if (Object.keys(entry).length > 1) measurements.push(entry);
  }
  return { specs: changed ? specs : null, measurements };
}

function useVerifiedReference(panel, ref) {
  const composition = Object.entries(ref.blend).filter(([, percent]) => percent)
    .map(([fiber, percent]) => percent + "% " + fiber).join(" / ");
  const values = { brand: "KIGEN", sku: ref.code, fabric: ref.fabric, composition, fit: ref.fit, gsm: ref.gsm };
  for (const input of panel.querySelectorAll("[data-spec]")) {
    if (Object.hasOwn(values, input.dataset.spec)) input.value = values[input.dataset.spec] ?? "";
  }
  panel.open = true;
}

function describeApparel(product) {
    if (!product) {
        return "Manual product configuration. Enter actual inventory.";
    }

    return [
        product.fabric,
        product.gsm ? product.gsm + " GSM" : "GSM pending supplier confirmation",
        product.fit,
        product.blend.cotton + "% cotton",
        product.blend.polyester + "% polyester"
    ].join(" | ");
}

async function setupMasterApparelCatalog() {

    const title = document.getElementById("productTitle");
    const category = document.getElementById("productCategory");

    if (!title || !category) return;

    if (document.getElementById("jcnApparelTemplate")) return;

    const field = document.createElement("div");
    field.className = "col-12";

    const label = document.createElement("label");
    label.className = "form-label";
    label.htmlFor = "jcnApparelTemplate";
    label.textContent = "JCN Apparel Template";

    const select = document.createElement("select");
    select.id = "jcnApparelTemplate";
    select.className = "form-select custom-input";

    select.add(new Option("Manual product configuration", ""));

    const info = document.createElement("p");
    info.id = "jcnApparelReference";
    info.className = "small mt-2 mb-0";
    info.style.color = "#d4af37";
    info.textContent = "Loading supplier catalog...";

    field.append(label, select, info);

    title.closest(".col-md-8").before(field);

    try {
        const response = await fetch(
            "../../shared/jcn-master-apparel-catalog.json",
            {cache: "no-store"}
        );

        if (!response.ok) {
            throw new Error("Catalog unavailable.");
        }

        const data = await response.json();

        if (!Array.isArray(data.products) ||
            data.products.length !== 7) {
            throw new Error("Invalid catalog.");
        }

        masterApparelCatalog = data.products;

        for (const product of masterApparelCatalog) {

            const pending = product.colors.some(
                color => color.verificationRequired
            );

            const option = new Option(
                product.code + " - " + product.name +
                (pending ? " (color verification pending)" : ""),
                product.code
            );

            // Do not activate ambiguous supplier colorways.
            option.disabled = pending;

            select.add(option);
        }

        info.textContent =
            "Choose a supplier template or configure manually.";

    } catch (error) {
        info.textContent =
            "Supplier catalog unavailable. Manual mode retained.";
        return;
    }

    select.addEventListener("change", async () => {

        const previous = activeApparelTemplate;

        const next = masterApparelCatalog.find(
            product => product.code === select.value
        ) || null;

        if (next && next.colors.some(
            color => color.verificationRequired
        )) {
            select.value = previous?.code || "";
            return;
        }

        const hasSelection = document.querySelector(
            "#sizesContainer .sizeCheck:checked, " +
            "#colorsContainer .colorCheck:checked"
        );

        if (hasSelection) {
            const selectedCode = select.value;
            const confirmed = await window.JCNManagementDialogs.confirm(
                "Changing the apparel template will reset the selected sizes, colors and quantities. Continue?",
                {title: "Change apparel template", confirmText: "Change template"}
            );
            if (!select.isConnected || select.value !== selectedCode || activeApparelTemplate !== previous) return;
            if (!confirmed) {
                select.value = previous?.code || "";
                return;
            }
        }

        activeApparelTemplate = next;

        if (next) {

            if (!title.value.trim() ||
                title.value === previous?.name) {
                title.value = next.name;
            }

            category.value = next.category;

            // Prevent category/template mismatch.
            category.disabled = true;

        } else {
            category.disabled = false;
        }

        info.textContent = describeApparel(next);

        renderAvailabilityOptions();
    });
}

/* Existing product reference only:
   No automatic modification of inventory or measurements. */

function setupEditApparelReference(product) {

    const popup = Swal.getPopup();

    const fields = popup?.querySelector(
        ".inventory-edit-fields"
    );

    if (!fields || !masterApparelCatalog.length) return;

    const panel = document.createElement("div");
    panel.className = "edit-field full-width";

    const label = document.createElement("label");
    label.textContent = "JCN Supplier Reference";

    const select = document.createElement("select");
    select.className = "form-select custom-input";

    select.add(new Option("View apparel reference", ""));

    for (const item of masterApparelCatalog) {

        if (item.category !== product.category) continue;

        select.add(new Option(
            item.code + " - " + item.name,
            item.code
        ));
    }

    const details = document.createElement("div");
    details.style.whiteSpace = "pre-line";
    details.style.fontSize = "12px";
    details.style.lineHeight = "1.7";
    details.style.marginTop = "10px";
    details.style.color = "#d4af37";

    details.textContent =
        "Reference only. Existing product data is not changed.";

    select.addEventListener("change", () => {

        const item = masterApparelCatalog.find(
            entry => entry.code === select.value
        );

        if (!item) {
            details.textContent =
                "Existing product data is not changed.";
            return;
        }

        const chart = item.sizeChart.map(size =>
            size.size + ": " +
            size.length + " L / " +
            size.width + " W / " +
            size.sleeve + " Sleeve"
        ).join("\n");

        const colors = item.colors.map(
            color => color.name
        ).join(", ");

        details.textContent =
            describeApparel(item) +
            "\n\nSize chart (inches)\n" + chart +
            "\n\nSupplier colors:\n" + colors +
            (item.colors.some(c => c.verificationRequired)
                ? "\n\nColorway verification pending."
                : "") +
            "\n\nReference only. No stock changes applied.";
    });

    const apply = document.createElement("button");
    apply.type = "button";
    apply.className = "jcn-use-reference";
    apply.hidden = true;
    const guide = fields.querySelector(".jcn-spec-editor");
    select.addEventListener("change", () => {
      apply.hidden = !select.value || guide.querySelector("fieldset").disabled;
      apply.textContent = "I verified this garment · Use KIGEN " + select.value;
    });
    apply.addEventListener("click", () => {
      const ref = masterApparelCatalog.find(entry => entry.code === select.value);
      if (ref) {
        useVerifiedReference(guide, ref);
        guide.scrollIntoView({ block: "nearest" });
      }
    });
    panel.append(label, select, details, apply);
    fields.prepend(panel);
}


/* Shared add and edit stock matrix */
const jcnNewStockCss = `
#addProductModal .modal-dialog.custom-product-modal {width:min(1120px,96vw)!important;max-width:96vw!important;margin-left:auto!important;margin-right:auto!important;}
#addProductModal .sizeQtyInput {display:none!important;}
#addProductModal .jcn-stock-matrix {min-width:0;max-width:100%;}
.jcn-stock-matrix .jcn-new-stock-scroll {width:100%;max-height:380px;overflow:auto;border:1px solid #645431;border-radius:9px;scrollbar-color:#bd9841 #252525;}
.jcn-stock-matrix table {width:max-content!important;min-width:100%;max-width:none!important;border-collapse:separate;border-spacing:0;table-layout:auto!important;margin:0!important;}
.jcn-stock-matrix th,.jcn-stock-matrix td {display:table-cell!important;white-space:nowrap!important;overflow-wrap:normal!important;word-break:normal!important;min-width:100px;padding:9px!important;text-align:center;vertical-align:middle;background:#202020;color:#f0ede3;border-right:1px solid #39352d;border-bottom:1px solid #39352d;}
.jcn-stock-matrix tfoot td {font-weight:700;color:#f5cd64;background:#302a1d;}
.jcn-stock-matrix thead th {position:sticky;top:0;z-index:3;background:#302a1d;color:#f5cd64;}
.jcn-stock-matrix tr > :first-child {position:sticky;left:0;min-width:64px;width:64px;z-index:2;background:#29251d;color:#f5cd64;}
.jcn-stock-matrix thead tr > :first-child {z-index:4;}
.jcn-stock-matrix .jcn-new-qty {display:block;width:82px;min-width:82px;max-width:82px;height:40px;padding:5px 8px;margin:0 auto;box-sizing:border-box;background:#101010;color:#f5f2e9;border:1px solid #665638;border-radius:7px;font-size:16px;text-align:center;color-scheme:dark;}
.jcn-stock-matrix .jcn-new-qty:focus {outline:2px solid #e6ba49;outline-offset:1px;}
.jcn-stock-matrix .jcn-new-qty[aria-invalid=true] {border-color:#e97575;}
.jcn-stock-matrix .jcn-new-stock-footer {display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding-top:10px;}
.jcn-stock-matrix .jcn-new-stock-total {font-size:19px;font-weight:700;color:#e4b94f;}
.jcn-stock-matrix .jcn-new-stock-note {font-size:12px;color:#d8bd7d;margin:8px 0;line-height:1.5;}
.jcn-stock-matrix .jcn-new-stock-message {font-size:13px;color:#ecad8b;line-height:1.5;}
@media(max-width:600px){#addProductModal .modal-dialog.custom-product-modal {width:96vw!important;}.jcn-stock-matrix th,.jcn-stock-matrix td{padding:7px!important;min-width:90px;}.jcn-stock-matrix tr > :first-child{min-width:48px;width:48px;}.jcn-stock-matrix .jcn-new-qty{width:72px;min-width:72px;max-width:72px;} }
`;
let matrixReady = false;
const jcnNewStockKey = (size,color) => JSON.stringify([size,color]);

function jcnNewStockSelection() {
  const form = document.getElementById('addProductForm');
  return {
    sizes: [...form.querySelectorAll('#sizesContainer .sizeCheck:checked')].map(e=>e.value),
    colors: [...form.querySelectorAll('#colorsContainer .colorCheck:checked')].map(e=>e.value)
  };
}

function updateMatrix(panel) {
  const {sizes,colors} = panel.selection;
  const totals = Object.fromEntries(sizes.map(s=>[s,0]));
  const byColor = Object.fromEntries(colors.map(c=>[c,0]));
  const rows = [];

  if (panel.stockLimits && !panel.matrixLocked) {
    const inputs = [...panel.querySelectorAll('.jcn-new-qty')];

    for (const size of sizes) {
      const cells = inputs.filter(e=>e.dataset.size===size);

      const valid = cells.every(e=>
        !e.validity.badInput &&
        (e.value === '' ||
          (/^\d{1,10}$/.test(e.value) &&
           Number(e.value)<=2147483647))
      );

      const allocated = cells.reduce(
        (sum,e)=>sum+Number(e.value || 0),0
      );

      const full = valid &&
        allocated === (panel.stockLimits.get(size) ?? 0);

      for (const cell of cells) {
        if (full && cell.value === '') {
          cell.value = '0';
        }

        cell.readOnly = full && Number(cell.value) === 0;
        cell.style.opacity = cell.readOnly ? '0.5' : '';
        cell.style.cursor = cell.readOnly ? 'not-allowed' : '';
      }
    }
  }
  for (const input of panel.querySelectorAll('.jcn-new-qty')) {
    const {size,color} = input.dataset;
    panel.values.set(jcnNewStockKey(size,color), input.value);
    const quantity = Number(input.value);
    const valid = /^\d{1,10}$/.test(input.value) && quantity <= 2147483647;
    input.setAttribute('aria-invalid', String(!valid && input.value !== ''));
    if (!valid) continue;
    rows.push({size,color,quantity});
    totals[size] += quantity;
    byColor[color] += quantity;
  }
  const total = Object.values(totals).reduce((a,b)=>a+b,0);
  if (panel.stockLimits) {
    const available = sizes.reduce(
      (sum,size)=>sum+(panel.stockLimits.get(size) ?? 0),0
    );

    for (const e of panel.querySelectorAll('[data-jcn-remaining]')) {
      const size = e.dataset.jcnRemaining;
      const remaining = (panel.stockLimits.get(size) ?? 0)-totals[size];
      e.textContent = String(remaining);
      e.style.color = remaining === 0 ? '#58c98b' : remaining < 0 ? '#ef6666' : '#e7c34d';
    }

    for (const e of panel.querySelectorAll('[data-available-total]'))
      e.textContent = String(available);

    for (const e of panel.querySelectorAll('[data-remaining-total]'))
      e.textContent = String(available-total);

    for (const input of panel.querySelectorAll('.jcn-new-qty')) {
      const size = input.dataset.size;
      const current = /^\d{1,10}$/.test(input.value)
        ? Number(input.value) : 0;
      input.max = String(Math.max(0,
        (panel.stockLimits.get(size) ?? 0)-totals[size]+current
      ));
    }
  }
  for (const e of panel.querySelectorAll('[data-jcn-row-total]')) e.textContent = totals[e.dataset.jcnRowTotal];
  for (const e of panel.querySelectorAll('[data-color-total]')) e.textContent = byColor[e.dataset.colorTotal];
  for (const e of panel.querySelectorAll('[data-grand-total]')) e.textContent = total.toLocaleString();
  panel.querySelector('.jcn-new-stock-total').textContent = total.toLocaleString()+' pcs';
  const error = !sizes.length || !colors.length ? 'Select at least one size and color.'
    : sizes.length*colors.length > 500 ? 'Select at most 500 size and color combinations.'
    : panel.stockLimits && sizes.some(s=>totals[s]>(panel.stockLimits.get(s) ?? 0))
      ? 'Stock limit exceeded. Reduce the allocated quantity.'
    : panel.stockLimits && sizes.some(s=>totals[s]<(panel.stockLimits.get(s) ?? 0))
      ? 'Allocate the remaining stock for each size.'
    : rows.length !== sizes.length*colors.length ? 'Enter valid stock quantities.'
    : total > 2147483647 ? 'The product total exceeds the supported range.' : '';
  panel.querySelector('.jcn-new-stock-message').textContent = error;
  return {sizes,colors,rows,totals,total,valid:!error,message:error};
}

function renderMatrix(panel,selection,note,locked=false) {
  const {sizes,colors} = selection;
  panel.selection = selection;
  panel.matrixLocked = locked;
  panel.classList.add('jcn-stock-matrix');
  const head = colors.map(c=>'<th scope="col">'+escapeHTML(c)+'</th>').join('');
  const body = sizes.map(s=>'<tr><th scope="row">'+escapeHTML(s)+'</th>'+colors.map(c=>
    '<td><input class="jcn-new-qty" type="number" inputmode="numeric" min="0" max="2147483647" step="1" data-size="'+escapeHTML(s)+'" data-color="'+escapeHTML(c)+'" aria-label="'+escapeHTML(s+' '+c+' stock')+'" value="'+escapeHTML(panel.values.get(jcnNewStockKey(s,c))??'')+'"'+(locked?' readonly':'')+'></td>'
  ).join('')+'<td data-jcn-row-total="'+escapeHTML(s)+'"></td>'+
    (panel.stockLimits
      ? '<td>'+String(panel.stockLimits.get(s) ?? 0)+'</td>'+
        '<td data-jcn-remaining="'+escapeHTML(s)+'"></td>'
      : '')+'</tr>').join('');
  const foot = colors.map(c=>'<td data-color-total="'+escapeHTML(c)+'"></td>').join('');
  panel.innerHTML = '<section class="product-option-section"><div class="option-header"><h6><i class="fa-solid fa-boxes-stacked text-gold me-2"></i>Stock by Size &amp; Color</h6></div>'+
    '<p class="jcn-new-stock-note">'+escapeHTML(note)+'</p>'+
    (sizes.length && colors.length ? '<div class="jcn-new-stock-scroll" tabindex="0" role="region" aria-label="Stock matrix"><table><thead><tr><th scope="col">Size</th>'+head+'<th scope="col">Allocated</th>'+
      (panel.stockLimits ? '<th scope="col">Available</th><th scope="col">Remaining</th>' : '')+'</tr></thead><tbody>'+body+
      '</tbody><tfoot><tr><th scope="row">Total</th>'+foot+'<td data-grand-total></td>'+
      (panel.stockLimits ? '<td data-available-total></td><td data-remaining-total></td>' : '')+'</tr></tfoot></table></div>' : '')+
    '<div class="jcn-new-stock-footer"><span class="jcn-new-stock-message" aria-live="polite"></span><span class="jcn-new-stock-total"></span></div></section>';

  panel.oninput = event => {
    const input = event.target;
    if (panel.stockLimits && input.matches('.jcn-new-qty')) {
      if (/^\d{1,10}$/.test(input.value)) {
        const size = input.dataset.size;
        const others = [...panel.querySelectorAll('.jcn-new-qty')]
          .filter(e=>e!==input && e.dataset.size===size)
          .reduce((sum,e)=>sum+(/^\d{1,10}$/.test(e.value)
            ? Number(e.value) : 0),0);

        const available = Math.max(0,
          (panel.stockLimits.get(size) ?? 0)-others
        );

        if (Number(input.value)>available)
          input.value = String(available);
      }

    }

    updateMatrix(panel);
  };
  updateMatrix(panel);
}

function jcnUpdateNewStock() {
  const result = updateMatrix(document.getElementById('jcnNewStockPanel'));
  for (const e of document.querySelectorAll('#sizesContainer .sizeQtyInput')) {
    e.value = String(result.totals[e.dataset.size] ?? 0);
    e.disabled = true;
  }
  return result;
}

function jcnRenderNewStock(reset=false) {
  const form = document.getElementById('addProductForm');
  const colors = form?.querySelector('#colorsContainer');
  if (!colors) return;
  if (!document.getElementById('jcnNewStockStyle')) {
    const style = document.createElement('style');
    style.id='jcnNewStockStyle';
    style.textContent=jcnNewStockCss;
    document.head.append(style);
  }
  const hint=form.querySelector('#sizesContainer')?.closest('.product-option-section')?.querySelector('.option-header small');
  if(hint) hint.textContent='Stock totals are calculated from the size and color matrix below.';
  let panel=form.querySelector('#jcnNewStockPanel');
  if (!panel) {
    panel=document.createElement('div');
    panel.id='jcnNewStockPanel';
    panel.className='col-12';
    colors.closest('.col-12').after(panel);
  }
  if (reset || !panel.values) panel.values=new Map();
  renderMatrix(panel,jcnNewStockSelection(),matrixReady
    ? 'Enter the actual count for each size and color. Totals update automatically.'
    : 'Exact inventory activation is not yet enabled. Saving is paused until the stock service is verified.');
  panel.oninput = jcnUpdateNewStock;
  jcnUpdateNewStock();
}

function setupEditMatrix(popup, state, choices, guide) {
  const panel = popup.querySelector('#jcnEditMatrix');
  panel.stockLimits = state.mode === 'legacy'
    ? new Map(state.snapshot.sizes.map(s=>[s.size,Number(s.qty)]))
    : null;
  const initial = state.snapshot.sizes.map(s=>s.size);
  const sizes = choices.map(({size})=>'<label><input type="checkbox" name="jcnEditSize" value="'+escapeHTML(size)+'"'+
    (initial.includes(size)?' checked disabled':'')+'>'+escapeHTML(size)+'</label>').join('');
  popup.querySelector('#jcnMatrixSizes').innerHTML = sizes;
  const inputs = popup.querySelectorAll('[name="jcnEditColor"],[name="jcnEditSize"]');
  const note=state.stale ? 'Outdated draft. Recount every cell against physical stock. Saving a recount keeps the original draft on file and does not activate stock.'
    : state.mode==='variant' ? 'Actual stock. Stock changes are recorded automatically.'
    : 'Draft only. Each existing size must match its stock total. Exact inventory activation is pending reconciliation.';
  panel.values=new Map(state.rows.map(r=>[jcnNewStockKey(r.size,r.color),String(r.quantity)]));
  if (state.stale) {
    const label=document.createElement('label');
    label.innerHTML='<input id="matrixRecount" type="checkbox"> Start a physical recount of this draft';
    panel.before(label);
    label.querySelector('input').onchange=event=>{
      panel.values=event.target.checked ? new Map() : new Map(state.rows.map(r=>[jcnNewStockKey(r.size,r.color),String(r.quantity)]));
      refresh();
    };
  }
  function refresh() {
    const selected = key=>[...popup.querySelectorAll('[name="'+key+'"]:checked')].map(e=>e.value);
    const sizes=selected('jcnEditSize');
    updateGuideRows(guide,sizes);
    renderMatrix(panel,{sizes,colors:selected('jcnEditColor')},note,state.stale && !popup.querySelector('#matrixRecount').checked);
  }
  for (const input of inputs) {
    if (input.checked || state.stale) input.disabled=true;
    input.addEventListener('change',refresh);
  }
  refresh();
}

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

  const form = document.getElementById("addProductForm");
  form.querySelector(".jcn-spec-editor")?.remove();
  const guide = garmentEditor(null, currentApparelSizes());
  document.getElementById("productDescription").parentElement.after(guide);
  updateGuideRows(guide, []);
  if (activeApparelTemplate) {
    const apply = document.createElement("button");
    apply.type = "button";
    apply.textContent = "I verified this garment · Use KIGEN " + activeApparelTemplate.code;
    apply.addEventListener("click", () => useVerifiedReference(guide, activeApparelTemplate));
    guide.querySelector("fieldset").before(apply);
  }

  sizesContainer.innerHTML = currentApparelSizes().map(item => `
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

  colorsContainer.innerHTML = currentApparelColors().map(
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

        qtyInput.disabled = true;
        box?.classList.toggle("selected",check.checked);
      updateGuideRows(guide, jcnNewStockSelection().sizes);
        jcnRenderNewStock();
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
        jcnRenderNewStock();
      });
    });
  jcnRenderNewStock(true);
}

function getSelectedSizes() {
  return [
    ...document.querySelectorAll(".sizeCheck:checked")
  ].map(input => {
    const sizeData = currentApparelSizes().find(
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
  matrixReady = false;
  try {
    matrixReady = (await variantInventoryRequest("variant-matrix")).ready === true;
  } catch { /* Keep existing stock visible, but do not allow a partial save. */ }
  if (document.getElementById('jcnNewStockPanel')) jcnRenderNewStock();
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


          ${matrixReady ? "" : `<button
            class="btn-product-action btn-inventory-adjust"
            type="button"
            data-action="variants"
            data-id="${productId}"
          >
            <i class="fa-solid fa-table-cells"></i>
            <span>Variant Stock</span>
          </button>`}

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


/* PHASE 2B.1 ? VARIANT STOCK ALLOCATION WORKSPACE */


async function requestVariantAllocation(id, body) {

    const endpoint = API_BASE_URL +
        "/api/inventory/products/" +
        encodeURIComponent(id) +
        "/variant-allocation";

    const response = await fetch(endpoint, {
        method:body ? "PUT" : "GET",
        headers:{
            ...getAuthHeaders(),
            "Content-Type":"application/json"
        },
        ...(body ? {body:JSON.stringify(body)} : {}),
        cache:"no-store"
    });

    const data = await readJsonResponse(response);

    if (!response.ok || !data.success || !data.allocation) {
        throw new Error(
            data.message || "Variant allocation unavailable."
        );
    }

    return data.allocation;
}



/* PHASE 2E.5C - EXACT VARIANT STOCK ADJUSTMENT */

async function variantInventoryRequest(path,body){

    const response = await fetch(
        API_BASE_URL + "/api/inventory/" + path,
        {
            method:body ? "POST" : "GET",
            headers:{
                ...getAuthHeaders(),
                "Content-Type":"application/json"
            },
            ...(body ? {
                body:JSON.stringify(body)
            } : {}),
            cache:"no-store"
        }
    );

    const data = await readJsonResponse(response);

    if(!response.ok || !data.success){
        throw new Error(
            data.message || "Variant inventory unavailable."
        );
    }

    return data;
}

async function openExactVariantAdjustment(id){

    let record;

    try{

        const data = await variantInventoryRequest(
            "variant-stock/" + encodeURIComponent(id)
        );

        record = data.inventory;

        if(data.inventory_mode !== "variant" ||
            !record ||
            !Array.isArray(record.variant_stock) ||
            !record.variant_stock.length){

            throw new Error(
                "Exact inventory is not active for this product."
            );
        }

    }catch(error){

        return showWarning(
            "Variant Stock",
            error.message
        );
    }

    const result = await Swal.fire({

        ...ALERT_THEME,

        title:"Adjust Variant Stock",

        html:
            '<div style="text-align:left;">' +
            '<label for="jcnAdjustVariant">Size and color</label>' +
            '<select id="jcnAdjustVariant" class="form-select mb-3"></select>' +

            '<label for="jcnAdjustMode">Adjustment type</label>' +
            '<select id="jcnAdjustMode" class="form-select mb-3">' +
            '<option value="add">Add Stock</option>' +
            '<option value="remove">Remove Stock</option>' +
            '<option value="set">Set Exact Quantity</option>' +
            '</select>' +

            '<label for="jcnAdjustAmount">Quantity</label>' +
            '<input id="jcnAdjustAmount" type="number" ' +
            'min="0" max="1000000" step="1" ' +
            'class="form-control mb-3" value="1">' +



            '<div id="jcnAdjustmentPreview" ' +
            'style="padding:12px;border:1px solid #d4af37;' +
            'border-radius:8px;"></div></div>',

        showCancelButton:true,
        confirmButtonText:"Save Adjustment",
        showLoaderOnConfirm:true,
        allowOutsideClick:()=>!Swal.isLoading(),

        didOpen:()=>{

            const popup=Swal.getPopup();

            const select=popup.querySelector(
                "#jcnAdjustVariant"
            );

            record.variant_stock.forEach((row,index)=>{

                select.add(new Option(
                    row.size+" / "+row.color+
                    " ("+row.quantity+" in stock)",
                    String(index)
                ));
            });

            const refresh=()=>{

                const row=record.variant_stock[
                    Number(select.value)
                ];

                const mode=popup.querySelector(
                    "#jcnAdjustMode"
                ).value;

                const raw=popup.querySelector(
                    "#jcnAdjustAmount"
                ).value;

                const amount=Number(raw);

                const reason=({add:"Restocking",remove:"Stock deduction",set:"Physical inventory count"})[mode] || "";

                const after=mode==="add"
                    ? row.quantity+amount
                    : mode==="remove"
                        ? row.quantity-amount
                        : amount;

                const valid=raw!=="" &&
                    Number.isSafeInteger(amount) &&
                    amount>=0 &&
                    amount<=1000000 &&
                    Number.isSafeInteger(after) &&
                    after>=0 &&
                    after<=2147483647 &&
                    after!==row.quantity &&
                    reason.length>0 &&
                    reason.length<=300;

                const preview=popup.querySelector(
                    "#jcnAdjustmentPreview"
                );

                preview.textContent=
                    "Current: "+row.quantity+
                    " | New: "+after+
                    " | Change: "+(after-row.quantity);

                preview.style.color=valid
                    ? "#65d6a0"
                    : "#ff8585";

                if(valid){
                    Swal.enableConfirmButton();
                }else{
                    Swal.disableConfirmButton();
                }
            };

            popup.querySelectorAll(
                "input, select, textarea"
            ).forEach(element=>{
                element.addEventListener("input",refresh);
                element.addEventListener("change",refresh);
            });

            refresh();
        },

        preConfirm:async()=>{

            try{

                const popup=Swal.getPopup();

                const value=id=>
                    popup.querySelector("#"+id).value;

                const row=record.variant_stock[
                    Number(value("jcnAdjustVariant"))
                ];

                const mode=value("jcnAdjustMode");
                const raw=value("jcnAdjustAmount");
                const amount=Number(raw);
                const reason=({add:"Restocking",remove:"Stock deduction",set:"Physical inventory count"})[mode] || "";

                if(!row ||
                    !["add","remove","set"].includes(mode) ||
                    raw==="" ||
                    !Number.isSafeInteger(amount) ||
                    amount<0 ||
                    amount>1000000 ||
                    !reason ||
                    reason.length>300){

                    throw new Error(
                        "Enter a valid stock quantity."
                    );
                }

                const after=mode==="add"
                    ? row.quantity+amount
                    : mode==="remove"
                        ? row.quantity-amount
                        : amount;

                if(after<0 ||
                    after>2147483647 ||
                    after===row.quantity){

                    throw new Error(
                        "Invalid resulting stock quantity."
                    );
                }

                return await variantInventoryRequest(
                    "variant-stock/"+
                    encodeURIComponent(id)+"/adjust",
                    {
                        size:row.size,
                        color:row.color,
                        mode,
                        amount,
                        reason,
                        revision:record.revision,
                        expected:row.quantity
                    }
                );

            }catch(error){

                Swal.showValidationMessage(
                    escapeHTML(error.message)
                );

                return false;
            }
        }
    });

    if(result.isConfirmed &&
        result.value?.adjustment?.success){

        await Swal.fire({
            ...ALERT_THEME,
            icon:"success",
            title:"Variant Stock Updated",
            text:"Stock and transaction history updated."
        });

        await loadProducts();
    }
}

async function openVariantStockMatrix(id) {
    if(allProducts.some(item => String(item.id)===String(id) && item.inventory_mode==="variant")){
        return openExactVariantAdjustment(id);
    }


    const product = allProducts.find(
        item => String(item.id) === String(id)
    );

    if (!product) return;

    const api = window.JCNVariantAllocation;

    if (!api) {
        return showWarning(
            "Variant inventory unavailable",
            "Reload the page and try again."
        );
    }

    let model;
    let persisted;

    try {
        persisted = await requestVariantAllocation(id);

        model = api.prepare({
            ...product,
            ...persisted.snapshot
        });
    } catch (error) {
        return showWarning(
            "Inventory reconciliation required",
            error.message
        );
    }

    const saved = persisted.stale
        ? []
        : persisted.rows || [];

    const headers = model.colors.map(color =>
        "<th style='padding:12px;white-space:nowrap;'>" +
        escapeHTML(color) + "</th>"
    ).join("");

    const rows = model.sizes.map((size, rowIndex) => {

        const cells = model.colors.map((color, columnIndex) => {

            const existing = saved.find(item =>
                item.size === size.size &&
                item.color === color
            );

            const value = existing
                ? existing.quantity
                : size.quantity === 0 ? 0 : "";

            return "<td style='padding:6px;'>" +
                "<input type='number' min='0' step='1' inputmode='numeric' " +
                "class='form-control custom-input jcn-variant-qty' " +
                "data-row='" + rowIndex + "' " +
                "data-column='" + columnIndex + "' " +
                "aria-label='" +
                escapeHTML(size.size + " " + color) + "' " +
                "value='" + value + "' " +
                "style='width:90px;text-align:center;'>" +
                "</td>";

        }).join("");

        return "<tr>" +
            "<th style='padding:10px;'>" +
            escapeHTML(size.size) + "</th>" +
            "<td style='padding:10px;'>" +
            size.quantity + "</td>" +
            cells +
            "<td id='jcnVariantTotal" + rowIndex +
            "' style='padding:10px;'>-</td>" +
            "</tr>";

    }).join("");

    const result = await Swal.fire({
        ...ALERT_THEME,

        title: "Variant Stock",

        width: 1200,
        customClass: { ...(ALERT_THEME.customClass || {}), popup: "jcn-variant-stock-popup" },

        html:
            "<div class='jcn-variant-layout'>" +
            "<h5 class='jcn-variant-product'>" +
            escapeHTML(product.title) + "</h5>" +

            "<p>Allocate the existing size stock " +
            "to its actual colors. Enter zero for unavailable colors.</p>" +

            "<p class='jcn-variant-draft-note'>" +
            (persisted.stale
                ? "Previous allocation is outdated. Reconcile again. "
                : "") +
            "Saved allocations are drafts. Active stock remains unchanged.</p>" +

            "<p class='jcn-variant-scroll-hint'>Scroll left or right to see all colors and allocated totals.</p>" +
            "<div class='jcn-variant-table-scroll' tabindex='0' role='region' aria-label='Stock allocation by size and color'>" +
            "<table class='jcn-variant-table'>" +

            "<thead><tr>" +
            "<th style='padding:10px;'>Size</th>" +
            "<th style='padding:10px;'>Current Stock</th>" +
            headers +
            "<th style='padding:10px;'>Allocated</th>" +
            "</tr></thead>" +

            "<tbody>" + rows + "</tbody>" +
            "</table></div>" +

            "<p id='jcnVariantMessage' aria-live='polite' " +
            "style='margin-top:16px;font-weight:600;'></p>" +
            "</div>",

        showCancelButton: true,
        confirmButtonText: "Save Allocation",
        showLoaderOnConfirm: true,
        allowOutsideClick: () => !Swal.isLoading(),
        cancelButtonText: "Cancel",

        didOpen: () => {

            const popup = Swal.getPopup();
            const variantStyle = document.createElement("style");
            variantStyle.textContent = "\n.swal2-popup.jcn-variant-stock-popup {\n  box-sizing:border-box !important; width:min(1200px, 96vw) !important;\n  max-width:96vw !important; min-width:0 !important; padding:20px 20px 16px !important;\n  background:#191919 !important; color:#f5f2e9 !important;\n  border:1px solid #806a35 !important; border-radius:16px !important;\n  max-height:94vh !important; max-height:94dvh !important; overflow-y:auto !important;\n}\n.jcn-variant-stock-popup .swal2-title {\n  padding:0 0 8px !important; font-size:23px !important; line-height:1.25 !important;\n  color:#f4cb59 !important; overflow-wrap:normal !important; word-break:normal !important;\n}\n.jcn-variant-stock-popup .swal2-html-container {\n  min-width:0 !important; max-width:100% !important; width:auto !important;\n  margin:0 !important; padding:0 !important; text-align:left !important;\n  font-size:14px !important; line-height:1.5 !important;\n  color:#e5e0d5 !important; overflow-x:hidden !important; overflow-y:auto !important;\n  word-break:normal !important; overflow-wrap:break-word !important;\n}\n.jcn-variant-stock-popup .jcn-variant-layout { min-width:0; max-width:100%; text-align:left; }\n.jcn-variant-stock-popup .jcn-variant-product { margin:0 0 6px; font-size:18px; color:#e9c657; line-height:1.4; }\n.jcn-variant-stock-popup .jcn-variant-layout p { margin:0 0 9px; line-height:1.45; }\n.jcn-variant-stock-popup .jcn-variant-draft-note { color:#e6c76c; background:#282319; border:1px solid #63552c; padding:9px 12px; border-radius:8px; font-size:13px; }\n.jcn-variant-stock-popup .jcn-variant-scroll-hint { color:#bdb8ae; font-size:12px; margin:8px 0 6px !important; }\n.jcn-variant-stock-popup .jcn-variant-table-scroll {\n  display:block; width:100%; min-width:0; max-width:100%; max-height:48vh;\n  overflow:auto !important; border:1px solid #4b4433; border-radius:9px;\n  scrollbar-width:auto; scrollbar-color:#ad8c37 #242424;\n  overscroll-behavior:contain; -webkit-overflow-scrolling:touch;\n}\n.jcn-variant-stock-popup .jcn-variant-table-scroll:focus-visible { outline:2px solid #f4cb59; outline-offset:2px; }\n.jcn-variant-stock-popup .jcn-variant-table {\n  width:max-content !important; min-width:100% !important; max-width:none !important;\n  border-collapse:separate !important; border-spacing:0 !important; table-layout:auto !important;\n  font-size:13px !important; margin:0 !important; color:#f5f2e9 !important;\n}\n.jcn-variant-stock-popup .jcn-variant-table th,\n.jcn-variant-stock-popup .jcn-variant-table td {\n  box-sizing:border-box; display:table-cell !important; padding:9px 10px !important;\n  min-width:104px; text-align:center !important; vertical-align:middle !important;\n  white-space:nowrap !important; word-break:normal !important; overflow-wrap:normal !important;\n  border-bottom:1px solid #37332b; border-right:1px solid #37332b; background:#202020;\n  font-variant-numeric:tabular-nums;\n}\n.jcn-variant-stock-popup .jcn-variant-table thead th { position:sticky; top:0; z-index:3; background:#302a1d !important; color:#f6d575 !important; font-weight:650; }\n.jcn-variant-stock-popup .jcn-variant-table tr > :first-child { position:sticky; left:0; z-index:2; width:64px; min-width:64px; max-width:64px; background:#25231f; color:#f1d177; }\n.jcn-variant-stock-popup .jcn-variant-table tr > :nth-child(2) { position:sticky; left:64px; z-index:2; width:110px; min-width:110px; max-width:110px; background:#25231f; font-weight:600; box-shadow:3px 0 5px #0004; }\n.jcn-variant-stock-popup .jcn-variant-table thead tr > :nth-child(-n+2) { z-index:5; background:#302a1d !important; }\n.jcn-variant-stock-popup .jcn-variant-table tbody tr > :last-child { min-width:110px; font-weight:700; }\n.jcn-variant-stock-popup .jcn-variant-table .jcn-variant-qty {\n  box-sizing:border-box !important; display:block !important; width:84px !important; min-width:84px !important; max-width:84px !important;\n  height:39px !important; margin:0 auto !important; padding:6px 8px !important;\n  background:#101010 !important; color:#f7f4ed !important; border:1px solid #625433 !important;\n  border-radius:7px !important; box-shadow:none !important; text-align:center !important;\n  font-family:inherit; line-height:1.3; font-size:15px !important; font-weight:600 !important; color-scheme:dark;\n}\n.jcn-variant-stock-popup .jcn-variant-table .jcn-variant-qty:focus { outline:2px solid #e6ba49 !important; outline-offset:1px; border-color:#e6ba49 !important; }\n.jcn-variant-stock-popup #jcnVariantMessage { min-height:20px; margin:12px 0 0 !important; font-size:13px; }\n.jcn-variant-stock-popup .swal2-actions { margin:16px auto 0 !important; gap:10px; width:100%; justify-content:flex-end; flex-wrap:wrap; }\n.jcn-variant-stock-popup .swal2-actions button { min-height:42px; padding:10px 19px !important; font-size:14px !important; margin:0 !important; border-radius:8px !important; font-weight:650 !important; }\n.jcn-variant-stock-popup .swal2-confirm { color:#141414 !important; background:#f3c64b !important; }\n.jcn-variant-stock-popup .swal2-confirm:disabled { opacity:.48 !important; cursor:not-allowed; }\n.jcn-variant-stock-popup .swal2-cancel { background:#202020 !important; color:#f0d078 !important; border:1px solid #a68941 !important; }\n@media(max-width:600px) {\n  .swal2-popup.jcn-variant-stock-popup { width:96vw !important; padding:14px 10px !important; }\n  .jcn-variant-stock-popup .swal2-title { font-size:20px !important; }\n  .jcn-variant-stock-popup .jcn-variant-product { font-size:16px; }\n  .jcn-variant-stock-popup .jcn-variant-table th,.jcn-variant-stock-popup .jcn-variant-table td { min-width:86px; padding:7px 6px !important; }\n  .jcn-variant-stock-popup .jcn-variant-table tr > :first-child { width:48px; min-width:48px; max-width:48px; }\n  .jcn-variant-stock-popup .jcn-variant-table tr > :nth-child(2) { left:48px; width:87px; min-width:87px; max-width:87px; }\n  .jcn-variant-stock-popup .jcn-variant-table .jcn-variant-qty { width:72px !important; min-width:72px !important; max-width:72px !important; font-size:16px !important; }\n  .jcn-variant-stock-popup .jcn-variant-table-scroll { max-height:44vh; }\n  .jcn-variant-stock-popup .swal2-actions { justify-content:stretch; }\n  .jcn-variant-stock-popup .swal2-actions button { flex:1; }\n}\n";
            popup.appendChild(variantStyle);

            function readValues() {
                return model.sizes.map((size, r) =>
                    model.colors.map((color, c) =>
                        popup.querySelector(
                            '[data-row="' + r +
                            '"][data-column="' + c + '"]'
                        ).value
                    )
                );
            }

            // JCN B7.10F: limit each color to the remaining size stock.
            const allocationInputs = model.sizes.map((size, r) =>
                model.colors.map((color, c) => popup.querySelector(
                    '[data-row="' + r + '"][data-column="' + c + '"]'
                ))
            );
            const units = input => {
                const n = Number(input.value);
                return Number.isSafeInteger(n) && n >= 0 ? n : 0;
            };
            function applyAllocationLimits() {
                allocationInputs.forEach((row, r) => {
                    const stock = model.sizes[r].quantity;
                    const total = row.reduce((sum, input) => sum + units(input), 0);
                    row.forEach(input => {
                        const limit = Math.max(0, stock - (total - units(input)));
                        input.max = String(limit);
                        if (total === stock && input.value === "") input.value = "0";
                        const locked = total >= stock && units(input) === 0;
                        input.readOnly = locked;
                        input.classList.toggle("jcn-allocation-full", locked);
                        input.title = locked ? "Size fully allocated. Reduce another color to free stock." : "Maximum: " + limit;
                        if (locked) input.setAttribute("aria-readonly", "true");
                        else input.removeAttribute("aria-readonly");
                    });
                });
            }
            function onAllocationInput(event) {
                const input = event.currentTarget;
                const r = Number(input.dataset.row);
                const row = allocationInputs[r];
                const stock = model.sizes[r].quantity;
                const available = Math.max(0, stock - row.reduce((sum, other) =>
                    sum + (other === input ? 0 : units(other)), 0));
                if (input.value !== "") {
                    const n = Number(input.value);
                    if (!Number.isFinite(n)) input.value = "";
                    else input.value = String(Math.min(available, Math.max(0, Math.floor(n))));
                } else if (available === 0) input.value = "0";
                refresh();
            }
            const limitStyle = document.createElement("style");
            limitStyle.textContent = ".jcn-variant-stock-popup .jcn-variant-qty.jcn-allocation-full{opacity:.48;cursor:not-allowed;background:#252525!important;border-color:#444!important;}";
            popup.appendChild(limitStyle);

            function refresh() {
                applyAllocationLimits();

                const values = readValues();

                model.sizes.forEach((size, index) => {

                    const row = values[index];

                    const total = row.reduce(
                        (sum, value) => sum + Number(value || 0),
                        0
                    );

                    const valid = row.every(value =>
                        value !== "" &&
                        Number.isSafeInteger(Number(value)) &&
                        Number(value) >= 0
                    ) && total === size.quantity;

                    const cell = popup.querySelector(
                        "#jcnVariantTotal" + index
                    );

                    cell.textContent =
                        total + " / " + size.quantity;

                    cell.style.color =
                        valid ? "#65d6a0" : "#ff8585";
                });

                const message = popup.querySelector(
                    "#jcnVariantMessage"
                );

                try {
                    api.validate(model, values);

                    message.textContent =
                        "All size quantities reconcile correctly. Reduce an allocated color to free stock.";

                    message.style.color = "#65d6a0";

                    Swal.enableConfirmButton();

                } catch (error) {
                    message.textContent = error.message;

                    message.style.color = "#ff8585";

                    Swal.disableConfirmButton();
                }
            }

            popup.querySelectorAll(".jcn-variant-qty")
                .forEach(input =>
                    input.addEventListener("input", onAllocationInput)
                );

            refresh();
        },

        preConfirm: async () => {
            try {
                const popup = Swal.getPopup();

                const values = model.sizes.map((size, r) =>
                    model.colors.map((color, c) =>
                        popup.querySelector(
                            '[data-row="' + r +
                            '"][data-column="' + c + '"]'
                        ).value
                    )
                );

                const rows = api.validate(model, values);

                return await requestVariantAllocation(id,{
                    snapshot:persisted.snapshot,
                    revision:persisted.revision,
                    rows
                });

            } catch (error) {
                Swal.showValidationMessage(
                    escapeHTML(error.message)
                );
            }
        }
    });

    if (result.isConfirmed && result.value?.mode === "legacy") {

        await Swal.fire({
            ...ALERT_THEME,
            icon: "success",
            title: "Allocation Saved",
            text:
                result.value.rows.length +
                " variants saved as a draft. " +
                "Active stock remains unchanged."
        });
    }
}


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
      !["sale", "delete", "edit", "adjust", "variants"].includes(action)
    ) {
      return;
    }

    button.disabled = true;

    try {
      switch (action) {
        case "edit":
          await editInventoryProduct(id);
          break;

        case "variants":
          if (matrixReady) await editInventoryProduct(id);
          else await openVariantStockMatrix(id);
          break;

        case "adjust":
          if(allProducts.some(item =>
              String(item.id)===String(id) &&
              item.inventory_mode==="variant"
          )){
              await openExactVariantAdjustment(id);
          }else{
              if (matrixReady) await showWarning("Reconciliation required","This product still uses size totals. Open Edit Product to reconcile stock by size and color.");
          else await adjustInventoryStock(id);
          }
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

  // SIZE AND COLOR STOCK VALIDATION
  if (!matrixReady) return showWarning("Stock setup required","Exact stock is not verified. No product was saved.");
  const stockAllocation = jcnUpdateNewStock();
  if (!stockAllocation.valid) {
    await showWarning("Stock Allocation",stockAllocation.message);
    return;
  }
  const selectedSizes = getSelectedSizes();

  if (!selectedSizes.length) {
    await showWarning(
      "Missing Size",
      "Please select at least one available size."
    );

    return;
  }

  const invalidQuantity = selectedSizes.some(
    item => !Number.isInteger(item.qty) || item.qty < 0
  );

  if (invalidQuantity) {
    await showWarning(
      "Invalid Quantity",
      "Enter a non-negative whole number for each size."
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
  try {
    const { specs, measurements } = readGarmentEditor(document.querySelector("#addProductForm .jcn-spec-editor"));
    if (specs) formData.append("garment_specs", JSON.stringify(specs));
    for (const row of selectedSizes) {
      const changed = measurements.find(entry => entry.size === row.size);
      if (changed) Object.assign(row, changed);
    }
  } catch (error) {
    await showWarning("Check garment details", error.message);
    return;
  }

  formData.append("title", title);
  formData.append("price", String(price));
  formData.append("category", category);
  formData.append("description", description || "");
  formData.append("quantity", String(totalQuantity));
  formData.append("weight_grams", String(weightGrams));
  formData.append("colors", JSON.stringify(selectedColors));
  formData.append("sizes", JSON.stringify(selectedSizes));
  formData.append("stock_matrix", JSON.stringify({rows:stockAllocation.rows}));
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

    if (data.mode !== "variant") throw new Error("Check the saved product before continuing. Exact stock could not be confirmed.");
    await Swal.fire({...ALERT_THEME, icon:"success", title:"Product Added",
      text:"Product and exact size and color quantities saved.", confirmButtonText:"Continue"});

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

  const state = matrixReady ? await variantInventoryRequest('variant-matrix/'+encodeURIComponent(id)) : null;
  if (matrixReady && !state?.ready) return showWarning('Stock unavailable','Refresh inventory before editing.');
  const existing = state?.snapshot.sizes || inventorySizes(product);
  const choices = state ? [...existing, ...defaultSizes.filter(s=>!existing.some(e=>e.size===s.size))] : existing;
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

  let colors = state?.snapshot.colors || product.colors;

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

    didOpen: () => {
      const guide = garmentEditor(product, choices);
      Swal.getPopup().querySelector("#jcnEditDescription").parentElement.after(guide);
      updateGuideRows(guide, inventorySizes(product).map(row => row.size));
      if(state) setupEditMatrix(Swal.getPopup(),state,choices,guide);
      setupEditApparelReference(product);
    },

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

        ${state ? '<div class="edit-field full-width"><label>Available Sizes</label><div class="inventory-edit-colors" id="jcnMatrixSizes"></div></div><div class="edit-field full-width" id="jcnEditMatrix"></div>' +
        '' : ''}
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

      let details;
      try {
        details = readGarmentEditor(popup.querySelector(".jcn-spec-editor"));
      } catch (error) {
        return Swal.showValidationMessage(escapeHTML(error.message));
      }
      if (details.specs) body.append("garment_specs", JSON.stringify(details.specs));
      if (details.measurements.length) body.append("measurements", JSON.stringify(details.measurements));

      const recount = getElement("matrixRecount")?.checked === true;
      if (state && (!state.stale || recount)) {
        const stock = updateMatrix(getElement("jcnEditMatrix"));
        if (!stock.valid) return Swal.showValidationMessage(stock.message);
        const reason = recount ? "Physical stock reconciliation" : "Product stock update";
        const changed = state.rows.some(r=>stock.rows.find(x=>x.size===r.size && x.color===r.color)?.quantity !== r.quantity);

        if (state.mode==="legacy" && state.snapshot.sizes.some(s=>stock.totals[s.size]!==Number(s.qty)))
          return Swal.showValidationMessage("Reconcile each existing size with its recorded total before saving.");
        body.append("stock_matrix",JSON.stringify({rows:stock.rows,mode:state.mode,reason,
          revision:state.revision,snapshot:state.snapshot,...(recount && {recount,previousRows:state.rows})}));
      }
      const fields = {
        title,
        price,
        category,
        description,
        weight_grams: grams,
        colors: JSON.stringify(selected)
      };

      const previous = { ...product, description: product.description || "", colors: JSON.stringify(colors) };
      for (const [key, value] of Object.entries(fields)) {
        if ((!state || (state.stale && !recount)) && key === "colors" && selected.length === colors.length && selected.every(color => colors.includes(color))) continue;
        if (String(previous[key]) !== String(value)) body.append(key, String(value));
      }

      if (image) {
        body.append("product_image", image);
      }
      if (!Array.from(body.keys()).length) {
        if (state?.stale) return Swal.showValidationMessage("Start a physical recount before saving stock.");
        return {success:true};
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
      text: result.value.mode === "legacy" ? "Draft saved. Exact inventory is pending approval." : "Product information saved successfully."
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

      const reasons = {
  add: "Restocking",
  remove: "Stock deduction",
  set: "Physical inventory count"
};

const reason = reasons[mode];

      if (
  !size ||
  !raw ||
  !["add", "remove", "set"].includes(mode) ||
  !Number.isSafeInteger(amount) ||
  amount < 0 ||
  amount > 1000000 ||
  (mode !== "set" && amount === 0)
) {
  return Swal.showValidationMessage(
    "Enter a valid stock quantity."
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
  activeApparelTemplate = null;

  const category = document.getElementById("productCategory");

  if (category) category.disabled = false;

  const reference = document.getElementById("jcnApparelReference");

  if (reference) {
    reference.textContent =
      "Choose a supplier template or configure manually.";
  }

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

  confirmLogout?.addEventListener("click", async event => {

  event.preventDefault();

  confirmLogout.disabled = true;

  stopSaleExpiryWatcher();

  if (window.JCNAdminOperations) {

  window.JCNAdminOperations.logout();

} else if (window.JCNStaffPresence) {

    await window.JCNStaffPresence.logout(
      STAFF_LOGIN_URL
    );

  } else {

    clearStaffSession();

    window.location.replace(STAFF_LOGIN_URL);

  }

});
}

// 24. PAGE INITIALIZATION
// ======================================================

document.addEventListener("DOMContentLoaded", async () => {

  /* ======================================================
     ADMIN OPERATIONS SESSION VERIFICATION
  ====================================================== */

  if (
    document.documentElement?.hasAttribute?.(
      "data-jcn-admin-operations"
    ) &&
    !(await window.JCNAdminOperations?.ready)
  ) {

    return;

  }

  console.log("JCN Inventory Product JS loaded.");

  if (!checkInventorySession()) return;

  // PRODUCT SETUP

  renderAvailabilityOptions();
  setupMasterApparelCatalog();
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
