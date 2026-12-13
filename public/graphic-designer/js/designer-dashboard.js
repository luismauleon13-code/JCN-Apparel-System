
/* =========================================================
   JCN APPAREL PRINTING SERVICES
   GRAPHIC DESIGNER DASHBOARD

   - Staff authentication
   - Design request management
   - Read-only 3D garment viewer
   - Front and back garment previews
   - Downloadable garment preview PNG
   - Downloadable original artwork PNG
   - Approval and revision workflow
   - Legacy design compatibility
========================================================= */

const API_ROOT =
  ["localhost", "127.0.0.1"].includes(location.hostname) &&
  location.port === "5500"
    ? (window.location.origin + "")
    : "";

const API = `${API_ROOT}/api/graphic-designer`;

const STAFF_LOGIN_URL =
  "../../admin/html/admin-login.html";

const $ = id => document.getElementById(id);

let page = 1;
let limit = 15;
let total = 0;
let rows = [];
let current = null;


/* =========================================================
   01. HTML ESCAPE
========================================================= */

function html(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    char => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[char]
  );
}


/* =========================================================
   02. API REQUEST
========================================================= */

async function fetchAPI(path, options = {}) {

  const token = localStorage.getItem("staffToken");

  const response = await fetch(`${API}${path}`, {
    ...options,

    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...(options.headers || {})
    }
  });

  let body;

  try {

    body = await response.json();

  } catch {

    throw new Error(
      `Invalid server response (${response.status})`
    );
  }

  if (
    response.status === 401 ||
    response.status === 403
  ) {

    throw new Error(
      "Access denied. Log in with a Graphic Designer or Admin account."
    );
  }

  if (!response.ok || !body.success) {

    throw new Error(
      body.message || "Request failed"
    );
  }

  return body;
}


/* =========================================================
   03. NOTIFICATION
========================================================= */

function notify(message, target = "message") {

  const element = $(target);

  if (element) {

    element.textContent = message;
  }
}


/* =========================================================
   04. STAFF AUTHENTICATION
========================================================= */

function auth() {

  const token =
    localStorage.getItem("staffToken");

  let user = {};

  try {

    user = JSON.parse(
      localStorage.getItem("staffUser") || "{}"
    );

  } catch (error) {

    console.error(
      "Invalid staff session:",
      error
    );
  }

  const role = String(user.role || "")
    .trim()
    .toLowerCase();

  console.log(
    "Graphic Designer Authentication"
  );

  console.log(
    "Has staff token:",
    Boolean(token)
  );

  console.log(
    "Staff role:",
    role
  );

  if (
  !token ||
  !["graphic_designer", "admin"].includes(role) ||
  (
    user.status &&
    String(user.status).trim().toLowerCase() !== "active"
  )
) {

    console.warn(
      "Graphic Designer access denied."
    );

    window.location.replace(STAFF_LOGIN_URL);

    return false;
  }

  const staffName = $("staffName");

  if (staffName) {

    staffName.textContent =
      user.full_name ||
      user.username ||
      "Graphic Designer";
  }

  return true;
}


/* =========================================================
   05. LOAD DESIGN REQUESTS
========================================================= */

async function load() {

  notify("Loading requests...");

  try {

    const status = $("statusFilter").value;

    const query =
      `/requests?page=${page}` +
      (
        status
          ? `&status=${encodeURIComponent(status)}`
          : ""
      );

    const result = await fetchAPI(query);

    rows = result.requests || [];

    total = Number(result.total || 0);

    limit = Number(result.limit || 15);

    $("totalCount").textContent = total;

    $("reviewCount").textContent =
      rows.filter(
        row => row.status === "In Review"
      ).length;

    $("finalCount").textContent =
      rows.filter(
        row => row.status === "Finalized"
      ).length;

    render();

    notify("");

  } catch (error) {

    console.error(
      "LOAD REQUESTS ERROR:",
      error
    );

    notify(error.message);

    $("requestsBody").innerHTML = `
      <tr>
        <td colspan="6">
          Unable to load design requests.
        </td>
      </tr>
    `;
  }
}


/* =========================================================
   06. RENDER DESIGN REQUESTS
========================================================= */

function render() {

  const search = $("searchInput").value
    .toLowerCase()
    .trim();

  const filtered = rows.filter(row =>

    [
      row.id,
      row.customer_name,
      row.apparel_type,
      row.apparel_color
    ].some(value =>

      String(value || "")
        .toLowerCase()
        .includes(search)
    )
  );

  $("requestsBody").innerHTML = filtered.length

    ? filtered.map(row => `

      <tr>

        <td>
          ${html(String(row.id).slice(0, 8))}
        </td>

        <td>
          ${html(row.customer_name)}
        </td>

        <td>
          ${html(row.apparel_type)}
          /
          ${html(row.apparel_color)}
        </td>

        <td>
          <span class="pill">
            ${html(row.status)}
          </span>
        </td>

        <td>
          ${row.created_at
            ? new Date(row.created_at)
                .toLocaleString("en-PH")
            : "—"}
        </td>

        <td>

          <button
            type="button"
            class="review"
            data-id="${html(row.id)}"
          >
            Review
          </button>

        </td>

      </tr>

    `).join("")

    : `

      <tr>
        <td colspan="6">
          No requests found.
        </td>
      </tr>

    `;

  const pages = Math.max(
    1,
    Math.ceil(total / limit)
  );

  $("pageLabel").textContent =
    `Page ${page} of ${pages}`;

  $("prevBtn").disabled =
    page <= 1;

  $("nextBtn").disabled =
    page * limit >= total;
}


/* =========================================================
   07. REQUEST INFORMATION
========================================================= */

function info(label, value) {

  return `

    <div>

      <dt>${html(label)}</dt>

      <dd>${html(value || "—")}</dd>

    </div>

  `;
}


/* =========================================================
   08. OPEN DESIGN REVIEW
========================================================= */

async function openEditor(id) {

  notify("Loading design...");

  try {

    const response = await fetchAPI(
      `/requests/${encodeURIComponent(id)}`
    );

    current = response.request;

    $("requestTitle").textContent =
      `Request ${current.id.slice(0, 8)}`;

    $("requestInfo").innerHTML = [

      info(
        "Customer",
        current.customer_name
      ),

      info(
        "Apparel",
        current.apparel_type
      ),

      info(
        "Color",
        current.apparel_color
      ),

      info(
        "Size",
        current.apparel_size
      ),

      info(
        "Status",
        current.status
      ),

      info(
        "Assigned to",
        current.assigned_designer
      )

    ].join("");

    /* CUSTOMER AND DESIGNER NOTES */

    $("customerNotes").value =
      current.design_notes || "";

    $("designerNotes").value =
      current.designer_notes || "";

    $("editorStatus").value =
      current.status;


    /* LEGACY DESIGN FIELDS */

    $("designText").value =
      current.design_data?.text ??
      current.design_text ??
      "";

    $("fontSize").value =
      current.design_data?.fontSize ?? 28;

    $("posX").value =
      current.design_data?.x ?? 50;

    $("posY").value =
      current.design_data?.y ?? 48;

    $("textColor").value =
      /^#[0-9a-f]{6}$/i.test(
        current.design_data?.textColor
      )
        ? current.design_data.textColor
        : "#ffffff";

    $("apparelColor").value =
      /^#[0-9a-f]{6}$/i.test(
        current.design_data?.apparelHex
      )
        ? current.design_data.apparelHex
        : guessColor(current.apparel_color);


    /* EXISTING PREVIEW LINKS */

    const links = [

      [
        "logoLink",
        current.logo_url
      ],

      [
        "customerPreview",
        current.customer_preview_url
      ],

      [
        "savedPreview",
        current.designer_preview_url
      ]
    ];

    for (const [element, url] of links) {

      const anchor = $(element);

      anchor.hidden = !url;

      if (url) {

        anchor.href = url;

      } else {

        anchor.removeAttribute("href");
      }
    }


    /* FINALIZED REQUEST PROTECTION */

    const finalized =
      current.status === "Finalized";

    [

      "savePreviewBtn",
      "saveRequestBtn",
      "editorStatus",
      "designerNotes",
      "designText",
      "fontSize",
      "posX",
      "posY",
      "textColor",
      "apparelColor"

    ].forEach(elementId => {

      $(elementId).disabled = finalized;
    });


    /* RENDER REVIEW CONTENT */

    renderStudioReview();

    draw();

    notify("", "editorMessage");

    $("editorDialog").showModal();


    /* READ-ONLY 3D GARMENT VIEWER */

    if (current.studio_review) {

      const host =
        $("jcnDesigner3DHost");

      if (window.JCNDesigner3D && host) {

        const openedRequest = current;

        window.JCNDesigner3D.mount(

          host,

          current.studio_review,

          current.apparel_type,

          mockups => {

            if (current === openedRequest) {

              updateStudioMockups(mockups);
            }
          }
        );

      } else if (host) {

        host.textContent =
          "3D viewer unavailable. Original submitted proofs are shown below.";
      }
    }

    notify("");

  } catch (error) {

    console.error(
      "OPEN DESIGN ERROR:",
      error
    );

    notify(error.message);
  }
}


/* =========================================================
   09. LEGACY APPAREL COLOR
========================================================= */

function guessColor(name) {

  const palette = {

    black: "#242424",
    white: "#e8e8e8",
    red: "#aa2525",
    blue: "#223a7c",
    navy: "#182641",
    pink: "#e1a0b4",
    gray: "#777777",
    grey: "#777777",
    green: "#376447",
    maroon: "#632936",
    yellow: "#d1b52b"
  };

  return palette[
    String(name || "").toLowerCase()
  ] || "#303030";
}


/* =========================================================
   10. DRAW LEGACY APPAREL PREVIEW

   Studio V2 does not use this editable canvas.
========================================================= */

function draw() {

  if (current?.studio_review) return;

  const canvas = $("designCanvas");

  const ctx = canvas.getContext("2d");

  ctx.clearRect(0, 0, 520, 540);

  ctx.fillStyle = "#e5e1da";

  ctx.fillRect(0, 0, 520, 540);

  ctx.fillStyle =
    $("apparelColor").value;

  ctx.beginPath();

  ctx.moveTo(174, 65);
  ctx.lineTo(134, 90);
  ctx.lineTo(52, 155);
  ctx.lineTo(104, 233);
  ctx.lineTo(154, 200);
  ctx.lineTo(154, 467);
  ctx.lineTo(367, 467);
  ctx.lineTo(367, 200);
  ctx.lineTo(416, 233);
  ctx.lineTo(468, 155);
  ctx.lineTo(386, 90);
  ctx.lineTo(346, 65);

  ctx.quadraticCurveTo(
    260,
    120,
    174,
    65
  );

  ctx.closePath();

  ctx.fill();

  ctx.strokeStyle = "#7778";

  ctx.lineWidth = 3;

  ctx.stroke();

  const fontSize = Math.min(

    70,

    Math.max(
      12,
      Number($("fontSize").value) || 28
    )
  );

  const x = Number(
    $("posX").value
  );

  const y = Number(
    $("posY").value
  );

  ctx.fillStyle =
    $("textColor").value;

  ctx.font =
    `bold ${fontSize}px Arial`;

  ctx.textAlign = "center";

  ctx.textBaseline = "middle";

  const text =
    $("designText").value ||
    "YOUR DESIGN";

  ctx.fillText(

    text.slice(0, 100),

    155 + x / 100 * 212,

    110 + y / 100 * 340,

    206
  );

  ctx.fillStyle = "#393939";

  ctx.font = "14px Arial";

  ctx.fillText(

    "JCN designer layout preview",

    260,

    510
  );
}


/* =========================================================
   11. COLLECT DESIGN DATA

   Studio V2 remains immutable.
========================================================= */

function designData() {

  if (current?.studio_review) {

    return {
      source: "studio-v2"
    };
  }

  return {

    ...(current.design_data || {}),

    text:
      $("designText").value,

    fontSize:
      Number($("fontSize").value),

    x:
      Number($("posX").value),

    y:
      Number($("posY").value),

    textColor:
      $("textColor").value,

    apparelHex:
      $("apparelColor").value
  };
}


/* =========================================================
   12. DOWNLOAD ORIGINAL ARTWORK PNG

   Preserves the submitted image bytes and transparency.
========================================================= */

async function downloadProofPNG(
  proof,
  filename,
  button,
  note
) {

  const label = button.textContent;

  let objectUrl;

  button.disabled = true;

  button.textContent = "Downloading...";

  try {

    /* VALIDATE PROOF SIDE */

    if (
      !["front", "back"].includes(proof.side)
    ) {

      throw new Error(
        "Invalid proof side."
      );
    }


    /* VALIDATE SIGNED URL */

    const url = new URL(proof.url);

    if (

      url.protocol !== "https:" ||

      url.username ||

      url.password

    ) {

      throw new Error(
        "Invalid proof URL."
      );
    }


    /* FETCH ORIGINAL SUBMITTED FILE */

    const response = await fetch(
      url.href,
      {
        cache: "no-store",
        credentials: "omit"
      }
    );

    if (!response.ok) {

      throw new Error(
        "Reopen the request to refresh the download link."
      );
    }

    const blob = await response.blob();


    /* VERIFY PNG SIGNATURE */

    const bytes = new Uint8Array(

      await blob.slice(0, 8).arrayBuffer()
    );

    const pngSignature = [
      137, 80, 78, 71, 13, 10, 26, 10
    ];

    if (

      bytes.length !== 8 ||

      !pngSignature.every(
        (value, index) =>
          bytes[index] === value
      )

    ) {

      throw new Error(
        "Invalid PNG file."
      );
    }


    /* CREATE DOWNLOAD URL */

    objectUrl = URL.createObjectURL(

      new Blob(
        [blob],
        {
          type: "image/png"
        }
      )
    );

    savePreviewFile(
      objectUrl,
      filename
    );

    note.textContent =
      "Original artwork download requested.";

  } catch (error) {

    note.textContent =
      error.message;

  } finally {

    if (objectUrl) {

      setTimeout(

        () => URL.revokeObjectURL(objectUrl),

        30000
      );
    }

    button.disabled = false;

    button.textContent = label;
  }
}


/* =========================================================
   13. SAVE DOWNLOADABLE PNG
========================================================= */

function savePreviewFile(
  url,
  filename
) {

  const link =
    document.createElement("a");

  link.href = url;

  link.download = filename;

  document.body.appendChild(link);

  try {

    link.click();

  } finally {

    link.remove();
  }
}


/* =========================================================
   14. GARMENT PREVIEW FILENAME

   Used by the 3D garment preview downloader.
========================================================= */

function proofFilename(
  side,
  type,
  variant
) {

  const safe = value =>

    String(value ?? "")
      .replace(
        /[^a-zA-Z0-9_-]/g,
        "-"
      );

  const revision =

    current.studio_review?.draft?.revision ??

    current.revision;

  return (

    "JCN-" +

    safe(current.id) +

    "-R" +

    safe(revision) +

    "-" +

    side +

    (
      variant

        ? "-" +
          safe(variant.size) +
          "-" +
          safe(variant.color)

        : ""
    ) +

    "-" +

    type +

    ".png"
  );
}


/* =========================================================
   15. UPDATE FRONT AND BACK T-SHIRT PREVIEWS
========================================================= */

function updateStudioMockups(data) {

  for (const side of ["front", "back"]) {

    const img =
      $("jcnProofImage-" + side);

    const toggle =
      $("jcnProofToggle-" + side);

    const download =
      $("jcnProofPreviewDownload-" + side);

    const note =
      $("jcnProofNote-" + side);

    if (
      !img ||
      !toggle ||
      !download ||
      !note
    ) {

      continue;
    }


    /* GET ORIGINAL SUBMITTED ARTWORK */

    const artwork =

      (current?.studio_review?.proofs || [])
        .find(
          proof => proof.side === side
        );

    const image = data?.[side];


    /* VERIFY GENERATED 3D PREVIEW */

    const ready =

      typeof image === "string" &&

      image.startsWith(
        "data:image/png;base64,"
      );


    /* FALLBACK TO ORIGINAL ARTWORK */

    if (!ready) {

      if (artwork) {

        img.src = artwork.url;
      }

      toggle.hidden = true;

      download.disabled = true;

      download.onclick = null;

      note.textContent =
        "3D preview unavailable. Original artwork can still be downloaded.";

      continue;
    }


    /* DISPLAY T-SHIRT PREVIEW */

    let showingArtwork = false;

    img.src = image;

    toggle.hidden = false;

    toggle.textContent =
      "View artwork only";

    download.disabled = false;


    /* DOWNLOAD GENERATED GARMENT PREVIEW */

    const filename = proofFilename(

      side,

      "garment-preview",

      data.variant
    );

    download.onclick = () =>

      savePreviewFile(
        image,
        filename
      );


    /* DISPLAY CURRENT INSPECTED VARIANT */

    note.textContent =

      "Preview: " +

      data.variant.size +

      " / " +

      data.variant.color;


    /* SWITCH BETWEEN GARMENT AND ARTWORK */

    toggle.onclick = () => {

      if (!artwork) return;

      showingArtwork =
        !showingArtwork;

      img.src = showingArtwork

        ? artwork.url

        : image;

      toggle.textContent =
        showingArtwork

          ? "Show T-shirt preview"

          : "View artwork only";
    };
  }
}


/* =========================================================
   16. RENDER STUDIO V2 REVIEW

   Read-only garment inspection.
   Customer artwork cannot be edited.
========================================================= */

function renderStudioReview() {

  document
    .getElementById("studioReviewDetails")
    ?.remove();

  const studio = current?.studio_review;


  /* DISPOSE PREVIOUS 3D VIEWER */

  if (typeof window !== "undefined") {

    window.JCNDesigner3D?.dispose();
  }


  /* APPLY STUDIO REVIEW DISPLAY MODE */

  $("editorDialog").setAttribute?.(

    "data-studio-review",

    studio ? "true" : "false"
  );

  const select = $("editorStatus");

  select
    .querySelector('option[value="Rejected"]')
    ?.remove();

  const finalized = select.querySelector(
    'option[value="Finalized"]'
  );

  if (finalized) {

    finalized.textContent =
      studio ? "Approved" : "Finalized";
  }


  /* DISABLE LEGACY EDITING CONTROLS */

  $("designCanvas").hidden =
    Boolean(studio);

  for (const id of [

    "savePreviewBtn",
    "designText",
    "fontSize",
    "posX",
    "posY",
    "textColor",
    "apparelColor"

  ]) {

    $(id).disabled =

      Boolean(studio) ||

      current.status === "Finalized";
  }

  if (!studio) return;


  /* ADD REJECTION OPTION */

  const rejected =
    document.createElement("option");

  rejected.value = "Rejected";

  rejected.textContent = "Rejected";

  select.append(rejected);

  if (
    current.design_data.review_decision === "Rejected"
  ) {

    select.value = "Rejected";
  }


  /* MAIN STUDIO REVIEW PANEL */

  const panel =
    document.createElement("section");

  panel.id =
    "studioReviewDetails";

  panel.style.cssText =
    "max-width:100%;overflow-wrap:anywhere";


  /* SAFE TEXT DISPLAY */

  const line = (label, value) => {

    const p =
      document.createElement("p");

    p.textContent =
      `${label}: ${value}`;

    panel.append(p);
  };


  /* =====================================================
     17. READ-ONLY 3D VIEWER CONTAINER
  ===================================================== */

  const viewer =
    document.createElement("div");

  viewer.id =
    "jcnDesigner3DHost";

  viewer.className =
    "jcn-designer-3d";

  viewer.textContent =
    "Preparing submitted 3D preview...";

  panel.append(viewer);


  /* =====================================================
     18. SUBMITTED GARMENT INFORMATION
  ===================================================== */

  line(

    "Model",

    studio.model_id ||
      "Production snapshot unavailable"
  );

  for (const v of studio.variants || []) {

    line(

      "Variant",

      `${v.size} / ${v.color} × ${v.quantity}`
    );
  }

  for (const p of studio.prints || []) {

    line(

      "Print",

      `${p.zone} / ${p.format}`
    );
  }


  /* SERVER-VERIFIED QUOTATION */

  line(

    "Final quote before shipping",

    studio.quote

      ? `₱${studio.quote.subtotal.toFixed(2)} (garment + print; additional design charge ₱0.00)`

      : "Unavailable — approval blocked"
  );


  /* REVIEW INSTRUCTIONS */

  line(

    "Review",

    "Inspect the submitted 3D design and both production proofs. Only the customer may change the artwork. Approval does not authorize checkout."
  );


  /* =====================================================
     19. FRONT AND BACK GARMENT PREVIEWS
  ===================================================== */

  const proofTitle =
    document.createElement("h3");

  proofTitle.textContent =
    "Submitted Garment Previews";

  panel.append(proofTitle);


  /* BUILD EACH SUBMITTED PROOF CARD */

  for (const proof of studio.proofs || []) {

    if (
      !["front", "back"].includes(proof.side)
    ) {

      continue;
    }

    const side = proof.side;

    const sideName =

      side === "front"

        ? "Front"

        : "Back";


    /* FIGURE CONTAINER */

    const figure =
      document.createElement("figure");


    /* FIGURE CAPTION */

    const caption =
      document.createElement("figcaption");

    caption.textContent = side;


    /* PREVIEW IMAGE */

    const img =
      document.createElement("img");

    img.id =
      "jcnProofImage-" + side;

    img.src =
      proof.url;

    img.alt =
      "Submitted " +
      side +
      " production proof";

    img.style.cssText =
      "width:100%;max-width:420px;background:#bbb";


    /* ===================================================
       20. DOWNLOAD T-SHIRT PREVIEW BUTTON
    =================================================== */

    const preview =
      document.createElement("button");

    preview.type = "button";

    preview.id =
      "jcnProofPreviewDownload-" + side;

    preview.className =
      "jcn-proof-download";

    preview.textContent =
      "Download " +
      sideName +
      " Preview (PNG)";

    // Enabled only after the 3D preview is generated.

    preview.disabled = true;


    /* ===================================================
       21. DOWNLOAD ORIGINAL ARTWORK BUTTON
    =================================================== */

    const artwork =
      document.createElement("button");

    artwork.type = "button";

    artwork.className =
      "jcn-proof-download";

    artwork.textContent =
      "Download Artwork PNG";


    /* ===================================================
       22. GARMENT / ARTWORK VIEW TOGGLE
    =================================================== */

    const toggle =
      document.createElement("button");

    toggle.type = "button";

    toggle.id =
      "jcnProofToggle-" + side;

    toggle.className =
      "jcn-proof-toggle";

    toggle.textContent =
      "View artwork only";

    toggle.hidden = true;


    /* ===================================================
       23. PREVIEW STATUS MESSAGE
    =================================================== */

    const note =
      document.createElement("small");

    note.id =
      "jcnProofNote-" + side;

    note.className =
      "jcn-proof-note";

    note.textContent =
      "Original artwork available. Preparing garment preview...";


    /* ===================================================
       24. CORRECTED ARTWORK FILENAME

       Fix:
       ReferenceError: proofFilename is not defined

       Generate the original artwork filename locally
       so renderStudioReview remains independently usable.
    =================================================== */

    const safeRequestId = String(
      current.id || "design"
    ).replace(
      /[^a-zA-Z0-9_-]/g,
      "-"
    );

    const savedRevision =

      studio.draft?.revision ??

      current.revision ??

      0;

    const safeRevision = String(
      savedRevision
    ).replace(
      /[^a-zA-Z0-9_-]/g,
      "-"
    );

    const filename =
      `JCN-${safeRequestId}-R${safeRevision}-${side}-artwork.png`;


    /* DOWNLOAD ORIGINAL ARTWORK */

    artwork.onclick = () =>

      downloadProofPNG(

        proof,

        filename,

        artwork,

        note
      );


    /* APPEND COMPLETE PREVIEW CARD */

    figure.append(

      caption,

      img,

      preview,

      artwork,

      toggle,

      note
    );

    panel.append(figure);
  }


  /* INSERT STUDIO PANEL */

  $("designCanvas").insertAdjacentElement(

    "beforebegin",

    panel
  );
}


/* =========================================================
   25. UPLOAD LEGACY FINAL PREVIEW

   Studio V2 cannot replace submitted customer artwork.
========================================================= */

async function savePreview() {

  if (

    !current ||

    current.studio_review ||

    current.status === "Finalized"

  ) {

    return;
  }

  $("savePreviewBtn").disabled = true;

  notify(

    "Uploading private preview...",

    "editorMessage"
  );

  try {

    const image_data =
      $("designCanvas").toDataURL(
        "image/png"
      );

    const result = await fetchAPI(

      `/requests/${current.id}/preview`,

      {
        method: "POST",

        body: JSON.stringify({
          image_data
        })
      }
    );

    current = result.request;

    $("savedPreview").hidden =
      !current.designer_preview_url;

    if (current.designer_preview_url) {

      $("savedPreview").href =
        current.designer_preview_url;
    }

    notify(

      "Preview uploaded. Save review next.",

      "editorMessage"
    );

  } catch (error) {

    console.error(

      "PREVIEW ERROR:",

      error
    );

    notify(

      error.message,

      "editorMessage"
    );

  } finally {

    $("savePreviewBtn").disabled = false;
  }
}


/* =========================================================
   26. SAVE REVIEW / APPROVE / REQUEST REVISION
========================================================= */

async function saveReview() {

  if (

    !current ||

    current.status === "Finalized"

  ) {

    return;
  }

  const status =
    $("editorStatus").value;


  /* LEGACY PREVIEW REQUIREMENT */

  if (

    status === "Finalized" &&

    !current.designer_preview_path &&

    !current.studio_review

  ) {

    notify(

      "Upload a preview before finalizing.",

      "editorMessage"
    );

    return;
  }

  $("saveRequestBtn").disabled = true;

  notify(

    "Saving design review...",

    "editorMessage"
  );

  try {

    const body = {

      status,

      revision:
        current.revision,

      designer_notes:
        $("designerNotes").value,

      design_data:
        designData()
    };


    /* SERVER-VERIFIED STUDIO QUOTATION */

    if (current.studio_review) {

      body.approved_quote_subtotal =
        current.studio_review.quote?.subtotal;
    }


    /* SAVE REVIEW DECISION */

    const result = await fetchAPI(

      `/requests/${current.id}`,

      {
        method: "PATCH",

        body: JSON.stringify(body)
      }
    );

    current = result.request;

    notify(

      "Design review saved successfully.",

      "editorMessage"
    );

    $("editorDialog").close();

    await load();

  } catch (error) {

    console.error(

      "SAVE REVIEW ERROR:",

      error
    );

    notify(

      error.message,

      "editorMessage"
    );

  } finally {

    $("saveRequestBtn").disabled = false;
  }
}



/* =========================================================
   27. STAFF LOGOUT
========================================================= */

async function logout() {

  /* ADMINISTRATOR LOGOUT */

  if (window.JCNAdminOperations) {

    return window.JCNAdminOperations.logout();

  }

  /* GRAPHIC DESIGNER STAFF LOGOUT */

  if (window.JCNStaffPresence) {

    await window.JCNStaffPresence.logout(
      STAFF_LOGIN_URL
    );

  } else {

    localStorage.removeItem(
      "staffToken"
    );

    localStorage.removeItem(
      "staffUser"
    );

    window.location.replace(
      STAFF_LOGIN_URL
    );

  }

}


/* =========================================================
   28. DESIGNER LOGOUT CONFIRMATION MODAL
========================================================= */

function setupDesignerLogout() {

  const openButton =
    $("logoutBtn");

  const modal =
    $("designerLogoutModal");

  const confirmButton =
    $("confirmDesignerLogout");

  const cancelButton =
    $("cancelDesignerLogout");


  /* VERIFY REQUIRED ELEMENTS */

  if (

    !openButton ||

    !modal ||

    !confirmButton ||

    !cancelButton

  ) {

    console.error(

      "Designer logout modal elements are missing from HTML."
    );

    return;
  }

  let previousFocus = null;

  let previousOverflow = "";


  /* CLOSE LOGOUT MODAL */

  function closeLogoutModal() {

    modal.hidden = true;

    document.body.style.overflow =
      previousOverflow;

    if (

      previousFocus &&

      previousFocus.isConnected

    ) {

      previousFocus.focus();
    }
  }


  /* OPEN LOGOUT CONFIRMATION */

  openButton.addEventListener(

    "click",

    () => {

      previousFocus =
        document.activeElement;

      previousOverflow =
        document.body.style.overflow;

      modal.hidden = false;

      document.body.style.overflow =
        "hidden";

      cancelButton.focus();
    }
  );


  /* CANCEL LOGOUT */

  cancelButton.addEventListener(

    "click",

    closeLogoutModal
  );


  /* CONFIRM LOGOUT */

  confirmButton.addEventListener(

    "click",

    async () => {

      confirmButton.disabled = true;

      await logout();
    }
  );


  /* BACKDROP CLICK */

  modal.addEventListener(

    "click",

    event => {

      if (event.target === modal) {

        closeLogoutModal();
      }
    }
  );


  /* KEYBOARD SUPPORT */

  document.addEventListener(

    "keydown",

    event => {

      if (modal.hidden) return;


      /* ESCAPE TO CLOSE */

      if (event.key === "Escape") {

        event.preventDefault();

        closeLogoutModal();

        return;
      }


      /* KEYBOARD FOCUS TRAP */

      if (event.key !== "Tab") return;

      const focusable = [

        confirmButton,

        cancelButton
      ];

      const first =
        focusable[0];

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
  );
}


/* =========================================================
   29. PAGE INITIALIZATION
========================================================= */


document.addEventListener(

  "DOMContentLoaded",

  async () => {

    /* ADMIN OPERATIONS SESSION VERIFICATION */

    if (
      document.documentElement?.hasAttribute?.(
        "data-jcn-admin-operations"
      ) &&
      !(await window.JCNAdminOperations?.ready)
    ) {

      return;

    }

    /* VERIFY STAFF SESSION */

    if (!auth()) return;
    
    /* REFRESH REQUESTS */

    $("refreshBtn").addEventListener(

      "click",

      load
    );


    /* SEARCH REQUESTS */

    $("searchInput").addEventListener(

      "input",

      render
    );


    /* STATUS FILTER */

    $("statusFilter").addEventListener(

      "change",

      () => {

        page = 1;

        load();
      }
    );


    /* PREVIOUS PAGE */

    $("prevBtn").addEventListener(

      "click",

      () => {

        if (page > 1) {

          page--;

          load();
        }
      }
    );


    /* NEXT PAGE */

    $("nextBtn").addEventListener(

      "click",

      () => {

        if (page * limit < total) {

          page++;

          load();
        }
      }
    );


    /* OPEN DESIGN REQUEST */

    $("requestsBody").addEventListener(

      "click",

      event => {

        const button =
          event.target.closest(
            "button[data-id]"
          );

        if (button) {

          openEditor(
            button.dataset.id
          );
        }
      }
    );


    /* CLOSE REVIEW DIALOG */

    $("closeDialog").addEventListener(

      "click",

      () => {

        $("editorDialog").close();
      }
    );


    /* LEGACY EDITOR INPUT LISTENERS */

    [

      "designText",
      "fontSize",
      "posX",
      "posY",
      "textColor",
      "apparelColor"

    ].forEach(id => {

      $(id).addEventListener(

        "input",

        draw
      );
    });


    /* LEGACY PREVIEW UPLOAD */

    $("savePreviewBtn").addEventListener(

      "click",

      savePreview
    );


    /* SAVE DESIGNER REVIEW */

    $("saveRequestBtn").addEventListener(

      "click",

      saveReview
    );


    /* DISPOSE 3D VIEWER WHEN DIALOG CLOSES */

    $("editorDialog").addEventListener(

      "close",

      () => {

        window.JCNDesigner3D?.dispose();
      }
    );


    /* INITIALIZE LOGOUT MODAL */

    setupDesignerLogout();


    /* LOAD DESIGN REQUESTS */

    load();
  }
);
