
/* =========================================================
   JCN STUDIO V2 — CUSTOMIZABLE APPAREL CATALOG

   Database-driven plain garment selection
   Shared product inventory
   Verified 3D garment assignments
   Legacy environment compatibility
   Read-only API
========================================================= */

const garmentRegistry = require(
  "../../customer/js/jcn-studio-v2-garments"
);

module.exports = function registerJCNStudioCatalog({
  app,
  supabase,
  env = process.env
}) {

  /* =====================================================
     1. SUPPORTED GARMENT CATEGORIES
  ===================================================== */

  const CATEGORIES = new Map([
    ["t shirt", "T-Shirt"],
    ["tshirt", "T-Shirt"],
    ["tee", "T-Shirt"],
    ["hoodie", "Hoodie"],
    ["polo shirt", "Polo Shirt"],
    ["polo", "Polo Shirt"],
    ["sweatshirt", "Sweatshirt"],
    ["crewneck", "Sweatshirt"]
  ]);

  function canonical(value) {
    return CATEGORIES.get(
      String(value || "")
        .toLowerCase()
        .replace(/[-_]+/g, " ")
        .trim()
    );
  }

  /* =====================================================
     2. PRODUCT ID VALIDATION
  ===================================================== */

  function validId(value) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      String(value || "")
    );
  }

  /* =====================================================
     3. DATABASE CONFIGURATION MODE
  ===================================================== */

  function databaseConfigEnabled() {
    return (
      String(
        env.JCN_STUDIO_V2_DB_CONFIG_ENABLED || ""
      ).trim().toLowerCase() === "true"
    );
  }

  /* =====================================================
     4. LEGACY PRODUCT ALLOWLIST
  ===================================================== */

  function allowlistedIds() {
    return String(
      env.JCN_CUSTOM_PRODUCT_IDS ||
      env.JCN_CUSTOM_TSHIRT_PRODUCT_ID ||
      ""
    )
      .split(",")
      .map(value => value.trim())
      .filter(validId);
  }

  /* =====================================================
     5. ARRAY NORMALIZATION
  ===================================================== */

  function arr(value) {
    if (Array.isArray(value)) {
      return value;
    }

    try {
      const parsed = JSON.parse(value || "[]");

      return Array.isArray(parsed)
        ? parsed
        : [];

    } catch {
      return [];
    }
  }

  /* =====================================================
     6. DATABASE-DRIVEN GARMENT CONFIGURATION
  ===================================================== */

  async function loadDatabaseConfiguration() {

    const { data, error } = await supabase
      .from("jcn_studio_v2_product_config")
      .select(`
        product_id,
        is_plain,
        is_customizable,
        garment_model_id
      `)
      .eq("is_plain", true)
      .eq("is_customizable", true);

    if (error) {
      throw error;
    }

    const configs = new Map();

    for (const row of data || []) {

      const productId = String(
        row.product_id || ""
      ).toLowerCase();

      const modelId = String(
        row.garment_model_id || ""
      ).trim();

      if (
        !validId(productId) ||
        row.is_plain !== true ||
        row.is_customizable !== true ||
        !modelId
      ) {
        continue;
      }

      configs.set(productId, {
        productId,
        modelId
      });
    }

    return configs;
  }

  /* =====================================================
     7. PRODUCT DATA RETRIEVAL
  ===================================================== */

  async function loadProducts(productIds = null) {

    if (
      Array.isArray(productIds) &&
      productIds.length === 0
    ) {
      return [];
    }

    let query = supabase
      .from("products")
      .select("*");

    if (Array.isArray(productIds)) {
      query = query.in("id", productIds);
    }

    const { data, error } = await query.limit(500);

    if (error) {
      throw error;
    }

    return data || [];
  }

  /* =====================================================
     8. ACTIVE SALE CALCULATION
  ===================================================== */

  function getSalePercent(row) {

    const discount = Number(
      row.sale_percent || 0
    );

    if (
      !Number.isFinite(discount) ||
      discount <= 0 ||
      discount >= 100
    ) {
      return 0;
    }

    if (!row.sale_end) {
      return discount;
    }

    const raw = String(row.sale_end).trim();

    const cutoff = /^\d{4}-\d{2}-\d{2}$/.test(raw)
      ? Date.parse(
          `${raw}T23:59:59.999+08:00`
        )
      : Date.parse(raw);

    if (
      !Number.isFinite(cutoff) ||
      cutoff < Date.now()
    ) {
      return 0;
    }

    return discount;
  }

  /* =====================================================
     9. PRODUCT RESPONSE FORMAT
  ===================================================== */

  function formatProduct(row, model) {

    const category = canonical(row.category);

    if (!category) {
      return null;
    }

    const sizes = arr(row.sizes)
      .map(size => ({
        size: String(size?.size || ""),
        qty: Math.max(
          0,
          Math.floor(Number(size?.qty) || 0)
        ),
        length: Number(size?.length) || null,
        width: Number(size?.width) || null,
        sleeve: Number(size?.sleeve) || null
      }))
      .filter(size => size.size);

    const colors = arr(row.colors)
      .map(color => String(color).trim())
      .filter(Boolean);

    const stock = sizes.reduce(
      (total, size) => total + size.qty,
      0
    );

    const base = Number(row.price);

    if (
      !sizes.some(size => size.qty > 0) ||
      !colors.length ||
      stock <= 0 ||
      row.price === null ||
      row.price === undefined ||
      row.price === "" ||
      !Number.isFinite(base) ||
      base <= 0
    ) {
      return null;
    }

    const discount = getSalePercent(row);

    const finalPrice = Math.round(
      base * (1 - discount / 100) * 100
    ) / 100;

    return {
      id: row.id,

      title: String(row.title || ""),

      description: String(
        row.description || ""
      ),

      category,

      ...(row.garment_specs && { garment_specs: row.garment_specs }),
      studio_model_id: model?.id ?? null,

      image: row.product_image || "",

      base_price: finalPrice,

      price: base,

      colors,

      sizes,

      quantity: stock
    };
  }

  /* =====================================================
     10. MAIN DATABASE CATALOG
  ===================================================== */

  async function getDatabaseCatalog() {

    const configs =
      await loadDatabaseConfiguration();

    const productIds = [...configs.keys()];

    const rows = await loadProducts(productIds);

    const products = [];

    for (const row of rows) {

      const productId = String(
        row.id || ""
      ).toLowerCase();

      const config = configs.get(productId);

      if (!config) {
        continue;
      }

      const category = canonical(row.category);

      if (!category) {
        continue;
      }

      /*
       * The database determines eligibility.
       * The trusted garment registry validates the
       * model, category and product assignment.
       */

      const model = garmentRegistry.resolve(
        config.modelId,
        category,
        productId
      );

      /*
       * Never expose a garment without a compatible
       * registered 3D model.
       */

      if (!model) {
        continue;
      }

      const product = formatProduct(row, model);

      if (product) {
        products.push(product);
      }
    }

    products.sort((a, b) =>
      a.category.localeCompare(b.category) ||
      a.title.localeCompare(b.title)
    );

    return {
      success: true,
      mode: "database_config",
      products
    };
  }

  /* =====================================================
     11. LEGACY CATALOG COMPATIBILITY
  ===================================================== */

  async function getLegacyCatalog() {

    const rows = await loadProducts();

    const hasFlag = rows.some(row =>
      Object.prototype.hasOwnProperty.call(
        row,
        "is_customizable"
      )
    );

    const idSet = new Set(
      allowlistedIds()
    );

    const models =
      garmentRegistry.readProductAssignments(
        env.JCN_STUDIO_GARMENT_MODELS
      );

    const allowed = rows.filter(row =>
      hasFlag
        ? row.is_customizable === true
        : idSet.has(row.id)
    );

    const products = allowed
      .map(row => {

        const category = canonical(
          row.category
        );

        if (!category) {
          return null;
        }

        const model = garmentRegistry.forProduct(
          models,
          row.id,
          category
        );

        return formatProduct(row, model);

      })
      .filter(Boolean);

    return {
      success: true,

      mode: hasFlag
        ? "admin_flag"
        : "existing_allowlist",

      products
    };
  }

  /* =====================================================
     12. CUSTOMER STUDIO CATALOG API
  ===================================================== */

  async function readCatalog() {
    const result = databaseConfigEnabled()
      ? await getDatabaseCatalog()
      : await getLegacyCatalog();
    const { enrichCatalog } = require("../services/jcn-variant-inventory");
    result.products = await enrichCatalog(result.products, supabase, env);
    return result;
  }

  app.get(
    "/api/customer/studio/catalog",
    async (req, res) => {

      try {

        /*
         * Prevent stale product, stock and
         * eligibility information.
         */

        res.set("Cache-Control", "no-store");

        return res.json(await readCatalog());

      } catch (error) {

        console.error(
          "JCN STUDIO CATALOG:",
          error
        );

        /*
         * Database configuration failures must
         * not silently fall back to legacy IDs.
         */

        return res.status(500).json({
          success: false,
          message:
            "Unable to retrieve customizable apparel."
        });
      }
    }
  );
  return readCatalog;
};
