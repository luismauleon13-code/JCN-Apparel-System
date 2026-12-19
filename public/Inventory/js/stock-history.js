/* =========================================================
   JCN APPAREL PRINTING SERVICES
   INVENTORY - STOCK HISTORY

   FEATURES:
   - Staff authentication
   - Stock movement records
   - Search and pagination
   - CSV export
   - Philippine date and time
   - Automatic staff presence
   - Unified logout confirmation
   - Localhost and Vercel support
========================================================= */

(() => {

  /* =====================================================
     01. API CONFIGURATION
  ===================================================== */

  const API_ROOT =
    ["localhost", "127.0.0.1"].includes(location.hostname) &&
    location.port === "5500"
      ? (window.location.origin + "")
      : "";

  const API = `${API_ROOT}/api/inventory`;

  const LOGIN =
    "../../admin/html/admin-login.html";

  const TIMEZONE = "Asia/Manila";

  const $ = id => document.getElementById(id);

  let page = 1;

  let loadingHistory = false;

  let visibleHistory = [];

  let loggingOut = false;


  /* =====================================================
     02. HTML SECURITY
  ===================================================== */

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


  /* =====================================================
     03. SYSTEM NOTIFICATION
  ===================================================== */

  function notify(message) {

    const element =
      $("notice") ||
      $("notification");

    if (element) {

      element.textContent = message;

      element.hidden = !message;

    }

  }


  /* =====================================================
     04. STAFF SESSION
  ===================================================== */

  function getStaffToken() {

    return localStorage.getItem("staffToken") || "";

  }


  function clearStaffSession() {

  if (window.JCNAdminOperations) {

    return window.JCNAdminOperations.logout();

  }

  localStorage.removeItem("staffToken");

  localStorage.removeItem("staffUser");

}


  function checkStaffSession() {

    try {

      const staff = JSON.parse(

        localStorage.getItem("staffUser") || "null"

      );

      const token = getStaffToken();

      const role = String(staff?.role || "")
        .trim()
        .toLowerCase();

      const status = String(staff?.status || "")
        .trim()
        .toLowerCase();

      if (

        !token ||

        !staff ||

        !["inventory_staff", "admin"].includes(role) ||

        (status && status !== "active")

      ) {

        throw new Error("Login required.");

      }

      return staff;

    } catch (error) {

      clearStaffSession();

      window.location.replace(LOGIN);

      return null;

    }

  }


  /* =====================================================
     05. DISPLAY STAFF NAME
  ===================================================== */

  function displayStaffName(staff) {

    const staffName =

      $("inventoryStaffName") ||

      document.querySelector(".topbar .staff");

    if (!staffName || !staff) return;

    staffName.textContent =

      staff.full_name ||

      staff.username ||

      "Inventory Staff";

  }


  /* =====================================================
     06. INVENTORY API REQUEST
  ===================================================== */

  async function inventoryRequest(

    path,

    method = "GET",

    body

  ) {

    const token = getStaffToken();

    if (!token) {

      window.location.replace(LOGIN);

      throw new Error("Please log in again.");

    }

    let response;

    try {

      response = await fetch(`${API}${path}`, {

        method,

        cache: "no-store",

        headers: {

          Authorization: `Bearer ${token}`,

          ...(body !== undefined

            ? { "Content-Type": "application/json" }

            : {})

        },

        ...(body !== undefined

          ? { body: JSON.stringify(body) }

          : {})

      });

    } catch (error) {

      throw new Error(

        "Cannot connect to the server. " +

        "Please check your internet connection."

      );

    }


    /* PREVENT OLD SESSION RESPONSE */

    if (getStaffToken() !== token) {

      throw new Error("Staff session has changed.");

    }


    /* EXPIRED SESSION */

    if (response.status === 401) {

      clearStaffSession();

      window.location.replace(LOGIN);

      throw new Error(

        "Session expired. Please log in again."

      );

    }


    /* READ JSON RESPONSE */

    const data = await response.json().catch(() => null);

    if (!data) {

      throw new Error(

        "The server returned an invalid response."

      );

    }

    if (!response.ok || data.success === false) {

      throw new Error(

        data.message ||

        `Request failed (${response.status}).`

      );

    }

    return data;

  }


  /* =====================================================
     07. PHILIPPINE DATE AND TIME
  ===================================================== */

  function formatDate(dateValue) {

    if (!dateValue) return "Not available";

    const date = new Date(dateValue);

    if (Number.isNaN(date.getTime())) {

      return "Not available";

    }

    return new Intl.DateTimeFormat("en-PH", {

      timeZone: TIMEZONE,

      year: "numeric",

      month: "short",

      day: "numeric",

      hour: "numeric",

      minute: "2-digit",

      hour12: true

    }).format(date);

  }


  /* =====================================================
     08. PAGINATION
  ===================================================== */

  function renderPagination(data) {

    const total = Number(data.total) || 0;

    const limit = Number(data.limit) || 10;

    const totalPages = Math.max(

      1,

      Math.ceil(total / limit)

    );

    return `

      <div class="toolbar" style="margin-top:20px">

        <button

          id="previous"

          type="button"

          class="ghost"

          ${page <= 1 ? "disabled" : ""}

        >

          Previous

        </button>


        <span>

          Page ${page} of ${totalPages}

          · ${total} ${Number(total) === 1 ? "record" : "records"}

        </span>


        <button

          id="next"

          type="button"

          class="ghost"

          ${page >= totalPages ? "disabled" : ""}

        >

          Next

        </button>

      </div>

    `;

  }


  /* =====================================================
     09. PAGINATION EVENTS
  ===================================================== */

  function setupPagination(data) {

    const totalPages = Math.max(

      1,

      Math.ceil(

        (Number(data.total) || 0) /

        (Number(data.limit) || 10)

      )

    );

    $("previous")?.addEventListener("click", () => {

      if (loadingHistory || page <= 1) return;

      page--;

      loadStockHistory();

    });


    $("next")?.addEventListener("click", () => {

      if (loadingHistory || page >= totalPages) return;

      page++;

      loadStockHistory();

    });


    $("refresh")?.addEventListener("click", () => {

      if (loadingHistory) return;

      loadStockHistory();

    });

  }


  /* =====================================================
     10. DISPLAY STOCK HISTORY ROWS
  ===================================================== */

  function displayHistory(history, search = "") {

    const tableBody = $("rows");

    if (!tableBody) return;

    const query = String(search)
      .trim()
      .toLowerCase();

    visibleHistory = history.filter(item => {

      const searchableText = `

        ${item.product || ""}

        ${item.size || ""}

        ${item.reason || ""}

        ${item.actor || ""}

      `.toLowerCase();

      return searchableText.includes(query);

    });


    /* EMPTY TABLE */

    if (!visibleHistory.length) {

      tableBody.innerHTML = `

        <tr>

          <td colspan="5" class="empty">

            No stock movements found on this page.

          </td>

        </tr>

      `;

      if ($("export")) {

        $("export").disabled = true;

      }

      return;

    }


    /* STOCK MOVEMENT RECORDS */

    tableBody.innerHTML = visibleHistory.map(item => {

      const change = Number(item.change_qty);

      const changeClass =

        change > 0

          ? "positive"

          : change < 0

            ? "negative"

            : "";

      const changeText =

        change > 0

          ? `+${change}`

          : Number.isFinite(change)

            ? String(change)

            : "—";

      return `

        <tr>

          <!-- DATE AND STAFF -->

          <td>

            ${escapeHTML(formatDate(item.created_at))}

            <small>

              ${escapeHTML(item.actor || "Unattributed")}

            </small>

          </td>


          <!-- PRODUCT AND SIZE -->

          <td>

            ${escapeHTML(item.product || "Unknown Product")}

            <small>

              ${escapeHTML(item.size || "—")}

            </small>

          </td>


          <!-- QUANTITY CHANGE -->

          <td class="${changeClass}">

            ${escapeHTML(changeText)}

          </td>


          <!-- STOCK BEFORE AND AFTER -->

          <td>

            ${escapeHTML(item.before_qty ?? "—")}

            →

            ${escapeHTML(item.after_qty ?? "—")}

          </td>


          <!-- REASON -->

          <td>

            ${escapeHTML(item.reason || "—")}

          </td>

        </tr>

      `;

    }).join("");


    if ($("export")) {

      $("export").disabled = false;

    }

  }


  /* =====================================================
     11. CSV SECURITY
  ===================================================== */

  function escapeCSV(value) {

    let text = String(value ?? "");

    // Prevent spreadsheet formula injection.

    if (

      typeof value !== "number" &&

      /^[\s]*[=+@-]/.test(text)

    ) {

      text = "'" + text;

    }

    return '"' + text.replace(/"/g, '""') + '"';

  }


  /* =====================================================
     12. EXPORT STOCK HISTORY
  ===================================================== */

  function exportStockHistory() {

    if (!visibleHistory.length) {

      notify("No stock history records to export.");

      return;

    }

    const rows = [

      [

        "Date",

        "Product",

        "Size",

        "Before",

        "Change",

        "After",

        "Reason",

        "Staff"

      ],

      ...visibleHistory.map(item => [

        formatDate(item.created_at),

        item.product,

        item.size,

        item.before_qty,

        item.change_qty,

        item.after_qty,

        item.reason,

        item.actor

      ])

    ];

    const csv = rows

      .map(row => row.map(escapeCSV).join(","))

      .join("\r\n");


    const blob = new Blob(

      ["\ufeff", csv],

      {

        type: "text/csv;charset=utf-8"

      }

    );


    const url = URL.createObjectURL(blob);

    const link = document.createElement("a");

    link.href = url;

    link.download =

      `JCN-stock-history-page-${page}.csv`;

    document.body.appendChild(link);

    link.click();

    link.remove();

    setTimeout(() => {

      URL.revokeObjectURL(url);

    }, 1000);


    notify("Stock history exported successfully.");

  }


  /* =====================================================
     13. ERROR DISPLAY
  ===================================================== */

  function displayError(error) {

    const container = $("main");

    if (!container) return;

    container.innerHTML = `

      <section class="panel">

        <h2>Unable to load stock history</h2>

        <p class="negative">

          ${escapeHTML(error.message)}

        </p>

        <button id="retry" type="button">

          <i class="fa-solid fa-arrows-rotate"></i>

          Retry

        </button>

      </section>

    `;

    $("retry")?.addEventListener(

      "click",

      loadStockHistory

    );

  }


  /* =====================================================
     14. LOAD STOCK HISTORY
  ===================================================== */

  async function loadStockHistory() {

    const container = $("main");

    if (

      !container ||

      loadingHistory ||

      loggingOut

    ) {

      return;

    }

    loadingHistory = true;

    visibleHistory = [];

    container.innerHTML = `

      <section class="panel">

        <p class="empty">

          <i class="fa-solid fa-spinner fa-spin"></i>

          Loading stock history...

        </p>

      </section>

    `;

    try {

      const data = await inventoryRequest(

        `/history?page=${page}`

      );

      if (!Array.isArray(data.history)) {

        throw new Error(

          "Invalid stock history response."

        );

      }

      container.innerHTML = `

        <section class="panel">

          <div class="section-head">

            <h2>Stock History</h2>

            <button

              id="refresh"

              type="button"

            >

              <i class="fa-solid fa-arrows-rotate"></i>

              Refresh

            </button>

          </div>


          <p>

            Permanent stock movement records,

            including quantity adjustments

            and recorded staff activity.

          </p>


          <!-- SEARCH AND EXPORT -->

          <div class="toolbar">

            <input

              type="search"

              id="search"

              placeholder="Search this page..."

              aria-label="Search stock history"

            >


            <button

              id="export"

              type="button"

            >

              <i class="fa-solid fa-file-csv"></i>

              Export displayed rows

            </button>

          </div>


          <!-- STOCK HISTORY TABLE -->

          <div class="table-wrap">

            <table>

              <thead>

                <tr>

                  <th>Date / Staff</th>

                  <th>Product / Size</th>

                  <th>Change</th>

                  <th>Before → After</th>

                  <th>Reason</th>

                </tr>

              </thead>


              <tbody id="rows"></tbody>

            </table>

          </div>


          ${renderPagination(data)}

        </section>

      `;


      /* DISPLAY TABLE RECORDS */

      displayHistory(data.history);


      /* SEARCH EVENT */

      $("search")?.addEventListener("input", event => {

        displayHistory(

          data.history,

          event.target.value

        );

      });


      /* CSV EXPORT EVENT */

      $("export")?.addEventListener(

        "click",

        exportStockHistory

      );


      /* PAGINATION */

      setupPagination(data);

    } catch (error) {

      console.error(

        "STOCK HISTORY ERROR:",

        error.message

      );

      displayError(error);

    } finally {

      loadingHistory = false;

    }

  }


  /* =====================================================
     15. INVENTORY LOGOUT CONFIRMATION
  ===================================================== */

  function setupInventoryLogout() {

    const logoutBtn = $("inventoryLogoutBtn");

    const logoutModal = $("inventoryLogoutModal");

    const confirmLogout = $("inventoryConfirmLogout");

    const cancelLogout = $("inventoryCancelLogout");

    const logoutBackdrop =

      logoutModal?.querySelector(".logout-backdrop");

    if (

      !logoutBtn ||

      !logoutModal ||

      !confirmLogout ||

      !cancelLogout

    ) {

      console.warn(

        "[JCN Inventory] Logout elements are missing."

      );

      return;

    }

    let previousOverflow = "";

    let previousFocus = null;


    /* OPEN LOGOUT MODAL */

    function openInventoryLogout() {

      if (

        loggingOut ||

        !logoutModal.classList.contains("hidden")

      ) {

        return;

      }

      previousFocus = document.activeElement;

      previousOverflow =

        document.body.style.overflow;

      logoutModal.classList.remove("hidden");

      document.body.style.overflow = "hidden";

      cancelLogout.focus();

    }


    /* CLOSE LOGOUT MODAL */

    function closeInventoryLogout() {

      if (

        loggingOut ||

        logoutModal.classList.contains("hidden")

      ) {

        return;

      }

      logoutModal.classList.add("hidden");

      document.body.style.overflow =

        previousOverflow;

      if (previousFocus?.isConnected) {

        previousFocus.focus();

      } else {

        logoutBtn.focus();

      }

    }


    /* LOGOUT BUTTON */

    logoutBtn.addEventListener(

      "click",

      openInventoryLogout

    );


    /* CANCEL LOGOUT */

    cancelLogout.addEventListener(

      "click",

      closeInventoryLogout

    );


    /* CLICK OUTSIDE MODAL */

    logoutBackdrop?.addEventListener(

      "click",

      closeInventoryLogout

    );


    /* KEYBOARD CONTROLS */

    document.addEventListener("keydown", event => {

      if (logoutModal.classList.contains("hidden")) {

        return;

      }

      if (event.key === "Escape") {

        event.preventDefault();

        closeInventoryLogout();

      }

      if (event.key === "Tab") {

        event.preventDefault();

        if (loggingOut) return;

        if (document.activeElement === confirmLogout) {

          cancelLogout.focus();

        } else {

          confirmLogout.focus();

        }

      }

    });


    /* ===================================================
       CONFIRM LOGOUT WITH AUTOMATIC STAFF PRESENCE
    =================================================== */

    confirmLogout.addEventListener("click", async () => {

      if (loggingOut) return;

      if (loadingHistory) {

        notify(

          "Please finish loading stock history first."

        );

        return;

      }

      loggingOut = true;

      confirmLogout.disabled = true;

      cancelLogout.disabled = true;

      confirmLogout.textContent = "Logging out...";


      /* UPDATE AUTOMATIC STAFF PRESENCE */

        if (window.JCNAdminOperations) {

          window.JCNAdminOperations.logout();

        } else if (window.JCNStaffPresence) {

        await window.JCNStaffPresence.logout(

          LOGIN

        );

      } else {

        clearStaffSession();

        window.location.replace(LOGIN);

      }

    });

  }


  
/* =====================================================
   16. ACTIVE NAVIGATION
===================================================== */

function setupActiveNavigation() {

  if (window.JCNAdminOperations) return;

  const currentPage =

    document.body.dataset.page ||

    "stock-history";

  document.querySelectorAll("nav a").forEach(link => {

    link.classList.toggle(

      "active",

      link.getAttribute("href") === `${currentPage}.html`

    );

  });

}


/* =====================================================
   17. PAGE INITIALIZATION
===================================================== */

let initialized = false;

async function initializeStockHistory() {

  /* ADMIN OPERATIONS SESSION VERIFICATION */

  if (
    document.documentElement?.hasAttribute?.(
      "data-jcn-admin-operations"
    ) &&
    !(await window.JCNAdminOperations?.ready)
  ) {

    return;

  }

  if (initialized) return;

  const staff = checkStaffSession();

  if (!staff || !$("main")) return;

  initialized = true;


  /* DISPLAY STAFF INFORMATION */

  displayStaffName(staff);


  /* INITIALIZE NAVIGATION */

  setupActiveNavigation();


  /* INITIALIZE LOGOUT */

  setupInventoryLogout();


  /* LOAD STOCK HISTORY */

  loadStockHistory();


  console.log(

    "[JCN Inventory] Stock History initialized."

  );

}



  /* =====================================================
     18. DOM READY
  ===================================================== */

  if (document.readyState === "loading") {

    document.addEventListener(

      "DOMContentLoaded",

      initializeStockHistory,

      { once: true }

    );

  } else {

    initializeStockHistory();

  }

})();