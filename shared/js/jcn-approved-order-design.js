/* JCN: read-only order-bound production proofs for Cashier and Inventory. */
(() => {
  "use strict";
  const root = ["localhost","127.0.0.1"].includes(location.hostname) && location.port === "5500"
    ? "http://localhost:5000" : "";
  const labels = {
    pocket_3x3: "Pocket — 3 × 3 in", pocket_3_5x3_5: "Pocket — 3.5 × 3.5 in",
    across_chest_4x12: "Across chest — 4 × 12 in", smaller_than_a4_8_2x6: "Smaller than A4 — 8.2 × 6 in",
    a4_8_2x11_6: "A4 — 8.2 × 11.6 in", side_print_4x15: "Side print — 4 × 15 in",
    a3_11_6x16_5: "A3 — 11.6 × 16.5 in", a2_16x20: "A2 — 16 × 20 in"
  };
  const node = (tag, text) => {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = String(text);
    return el;
  };
  let active;
  document.addEventListener("click", async event => {
    const trigger = event.target.closest?.("button[data-jcn-approved-order]");
    if (!trigger) return;
    event.preventDefault();
    if (active?.open) return;
    const orderId = trigger.dataset.jcnApprovedOrder;
    const token = localStorage.getItem("staffToken");
    if (!token) { alert("Staff login required."); return; }
    const dialog = node("dialog");
    active = dialog;
    dialog.setAttribute("aria-label", "Approved production design");
    Object.assign(dialog.style, {
      width: "min(760px, 92vw)", maxHeight: "85vh", overflow: "auto",
      background: "#141414", color: "#fff", border: "1px solid #c9a33b",
      borderRadius: "14px", padding: "22px"
    });
    const heading = node("h2", "Approved production design");
    const close = node("button", "Close");
    close.type = "button";
    Object.assign(close.style, {float:"right",padding:"8px 16px",cursor:"pointer"});
    close.addEventListener("click", () => dialog.close());
    const body = node("section", "Loading verified artwork...");
    dialog.append(close, heading, body);
    dialog.addEventListener("close", () => { dialog.remove(); if (active === dialog) active = null; }, {once:true});
    document.body.append(dialog);
    dialog.showModal();
    try {
      const response = await fetch(root + "/api/staff/orders/" + encodeURIComponent(orderId) + "/approved-design", {
        cache:"no-store", headers:{Authorization:"Bearer " + token, Accept:"application/json"}
      });
      const data = await response.json();
      if (!response.ok || !data.success || data.order_id !== orderId)
        throw new Error(data.message || "Approved design unavailable.");
      if (!dialog.open) return;
      body.replaceChildren(
        node("p", "Approved · Revision " + data.version),
        node("p", "Design reference: " + data.review_id),
        node("p", "Garment model: " + data.model_id)
      );
      body.append(node("h3","Garment variants"));
      for (const item of data.variants || [])
        body.append(node("p", item.size + " / " + item.color + " · " + item.quantity + " piece(s)"));
      body.append(node("h3","Approved DTF print specifications"));
      for (const print of data.prints || [])
        body.append(node("p", String(print.zone).replace(/_/g," ") + ": " + (labels[print.format] || print.format)));
      const proofGrid = node("div");
      Object.assign(proofGrid.style,{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(200px,1fr))",gap:"12px"});
      for (const proof of data.proofs || []) {
        if (!["front","back"].includes(proof.side)) continue;
        const url = new URL(proof.url);
        if (url.protocol !== "https:" || url.username || url.password) throw new Error("Invalid proof URL.");
        const figure = node("figure");
        figure.style.margin = "0";
        const caption = node("figcaption", proof.side === "front" ? "Front" : "Back");
        const img = node("img");
        img.alt = "Approved " + proof.side + " design";
        img.referrerPolicy = "no-referrer";
        Object.assign(img.style,{width:"100%",height:"auto",background:"#fff",borderRadius:"6px"});
        img.addEventListener("error", () => { caption.textContent += " — preview unavailable; reopen to refresh."; }, {once:true});
        img.src = url.href;
        figure.append(caption,img); proofGrid.append(figure);
      }
      body.append(proofGrid,node("p","Read-only approved proofs. Print dimensions follow the approved DTF specifications; reopen to refresh expired previews."));
    } catch (error) {
      if (dialog.open) body.textContent = error.message || "Unable to load approved design.";
    }
  });
})();
