(() => {
  const labels = {
    brand: "Brand", sku: "Product code / SKU", fabric: "Fabric type",
    composition: "Material", gsm: "Fabric weight", fit: "Fit", care: "Care instructions"
  };
  function node(parent, tag, text) {
    const child = document.createElement(tag);
    if (text != null) child.textContent = text;
    parent.append(child);
    return child;
  }

  function specifications(host, product) {
    host.replaceChildren();
    const list = node(host, "dl");
    list.className = "jcn-garment-details";
    const specs = product?.garment_specs || {};
    for (const [key, label] of Object.entries(labels)) {
      const value = specs[key];
      if (!value || !["number", "string"].includes(typeof value)) continue;
      node(list, "dt", label);
      node(list, "dd", key === "gsm" ? value + " GSM" : value);
    }
    host.hidden = !list.childElementCount;
  }

  function sizeGuide(host, sizes, stockColumn) {
    host.replaceChildren();
    const rows = Array.isArray(sizes) ? sizes.filter(row => row?.size) : [];
    if (!rows.length) {
      node(host, "p", "Measurements are unavailable for this garment.");
      return;
    }
    const table = node(host, "table");
    table.className = "jcn-garment-guide";
    node(table, "caption", "Garment measurements in inches");
    const head = table.createTHead().insertRow();
    const headings = ["Size", "Length", "Flat width", "Sleeve"];
    if (stockColumn) headings.push(stockColumn.label);
    for (const label of headings) node(head, "th", label).scope = "col";
    const body = table.createTBody();
    for (const row of rows) {
      const line = body.insertRow();
      node(line, "th", row.size).scope = "row";
      for (const field of ["length", "width", "sleeve"]) {
        const value = Number(row[field]);
        node(line, "td", Number.isFinite(value) && value > 0 ? value : "—");
      }
      if (stockColumn) node(line, "td", stockColumn.read(row.size));
    }
    node(host, "small", "Flat width is measured from underarm to underarm. A dash means no measurement is available.");
  }

  function quickView(product) {
    const root = document.getElementById("jcnProductDetails");
    if (!root) return;
    root.replaceChildren();
    const specs = node(root, "details");
    node(specs, "summary", "Product specifications");
    const content = node(specs, "div");
    specifications(content, product);
    specs.hidden = content.hidden;
    const guide = node(root, "details");
    node(guide, "summary", "Size guide");
    let rows = product.sizes;
    if (typeof rows === "string") {
      try { rows = JSON.parse(rows); } catch { rows = []; }
    }
    sizeGuide(node(guide, "div"), rows);
  }
  window.JCNGarmentDetails = { specifications, sizeGuide, quickView };
})();
