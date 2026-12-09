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
  let viewerPromise;
  function getViewer() {
    if (!viewerPromise) viewerPromise = import('../../graphic-designer/js/jcn-designer-3d-preview.js')
      .then(() => {
        if (typeof window.JCNDesigner3D?.mount !== 'function') throw new Error('Garment renderer unavailable.');
        return window.JCNDesigner3D;
      }).catch(error => { viewerPromise = null; throw error; });
    return viewerPromise;
  }
  const style = node('style');
  style.textContent = '.jcn-staff-garment-view .jcn-designer-3d-viewport{width:100%;height:340px;min-height:240px;overflow:hidden;border-radius:10px}.jcn-staff-garment-view canvas{display:block;width:100%;height:100%}.jcn-staff-garment-view .jcn-designer-3d-toolbar{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}.jcn-staff-garment-view .jcn-viewer-heading{display:flex;justify-content:space-between;gap:8px;margin:12px 0}.jcn-staff-garment-view select{max-width:100%;margin-left:8px}.jcn-staff-garment-view .jcn-readonly-label{color:#e6c35c}.jcn-staff-garment-view .hint{font-size:12px;color:#bdbdbd}';
  document.head.append(style);
  window.addEventListener('storage', event => {
    if (active?.open && (event.key === null || event.key === 'staffToken' || event.key === 'staffUser')) active.close();
  });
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
      width: "min(920px, 94vw)", maxHeight: "85vh", overflow: "auto",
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
    let viewer = null;
    dialog.addEventListener("close", () => {
      if (active === dialog) {
        viewer?.dispose();
        active = null;
      }
      dialog.remove();
    }, {once:true});
    document.body.append(dialog);
    dialog.showModal();
    try {
      const response = await fetch(root + "/api/staff/orders/" + encodeURIComponent(orderId) + "/approved-design", {
        cache:"no-store", headers:{Authorization:"Bearer " + token, Accept:"application/json"}
      });
      const data = await response.json();
      if (!response.ok || !data.success || data.order_id !== orderId)
        throw new Error(data.message || "Approved design unavailable.");
      if (!dialog.open || active !== dialog || localStorage.getItem("staffToken") !== token) { if (dialog.open) dialog.close(); return; }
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
      // Original proofs are retained even if WebGL or the GLB is unavailable.
      const original = node("details");
      original.append(node("summary","Original flat artwork proofs (printing reference)"), proofGrid,
        node("p","Print dimensions follow the approved DTF specifications; reopen to refresh expired previews."));
      const garmentHost = node("div");
      garmentHost.className = "jcn-staff-garment-view";
      garmentHost.append(node("p","Loading approved garment and artwork..."));
      const mockupGrid = node("div");
      Object.assign(mockupGrid.style,{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(200px,1fr))",gap:"12px"});
      const mockupTitle = node("h3","Front and back garment views");
      mockupTitle.hidden = true;
      body.append(garmentHost,mockupTitle,mockupGrid,original);
      try {
        viewer = await getViewer();
        if (!dialog.open || active !== dialog || localStorage.getItem("staffToken") !== token) {
          if (dialog.open) dialog.close();
          return;
        }
        await viewer.mount(garmentHost, {
          model_id: data.model_id, garment: data.garment,
          variants: data.variants, prints: data.prints, proofs: data.proofs
        }, data.category, mockups => {
          if (!dialog.open || active !== dialog || localStorage.getItem("staffToken") !== token) return;
          mockupGrid.replaceChildren();
          const valid = mockups && ["front","back"].every(side =>
            typeof mockups[side] === "string" && mockups[side].startsWith("data:image/png;base64,"));
          mockupTitle.hidden = !valid;
          if (!valid) return;
          mockupTitle.textContent = "Garment views · " + mockups.variant.size + " / " + mockups.variant.color;
          for (const side of ["front","back"]) {
            const figure = node("figure");
            figure.style.margin = "0";
            const img = node("img");
            img.alt = "Approved garment — " + side;
            img.src = mockups[side];
            Object.assign(img.style,{width:"100%",height:"auto",borderRadius:"8px"});
            figure.append(node("figcaption",side === "front" ? "Front" : "Back"),img);
            mockupGrid.append(figure);
          }
        });
        if (dialog.open && garmentHost.querySelector(".jcn-viewer-error")) original.open = true;
      } catch {
        if (dialog.open) {
          garmentHost.textContent = "3D garment preview unavailable. Use the approved flat artwork below.";
          original.open = true;
        }
      }
    } catch (error) {
      if (dialog.open) body.textContent = error.message || "Unable to load approved design.";
    }
  });
})();
