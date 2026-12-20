
/* =========================================================
   JCN STUDIO V2 — GARMENT SELECTION PREVIEW

   Database-driven plain garment validation
   Verified garment model assignment
   Size and color validation
   Shared inventory validation
   Server-side garment pricing
   Legacy environment compatibility

   Read-only:
   No stock reservation, orders, carts or payments
========================================================= */

const garmentRegistry = require(
  "../../customer/js/jcn-studio-v2-garments"
);

module.exports = function registerStudioSelectionPreview({
  app,
  supabase,
  env = process.env
}) {

  /* =====================================================
     1. CONFIGURATION
  ===================================================== */

  const MAX_LINES = 20;
  const MAX_QUANTITY = 30;

  const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const SUPPORTED_SIZES = new Set([
    "XS",
    "S",
    "M",
    "L",
    "XL",
    "2XL",
    "3XL"
  ]);

  /* =====================================================
     2. HELPER FUNCTIONS
  ===================================================== */

  function parseArray(value) {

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

  function cents(amount) {

    return Math.round(
      (Number(amount) + Number.EPSILON) * 100
    );
  }

  function databaseConfigEnabled() {

    return String(
      env.JCN_STUDIO_V2_DB_CONFIG_ENABLED || ""
    ).trim().toLowerCase() === "true";
  }

  /* =====================================================
     3. LEGACY PRODUCT ELIGIBILITY
  ===================================================== */

  function isCustomizable(product) {

    if (
      Object.prototype.hasOwnProperty.call(
        product,
        "is_customizable"
      )
    ) {
      return product.is_customizable === true;
    }

    const ids = String(
      env.JCN_CUSTOM_PRODUCT_IDS ||
      env.JCN_CUSTOM_TSHIRT_PRODUCT_ID ||
      ""
    )
      .split(",")
      .map(id => id.trim().toLowerCase())
      .filter(id => UUID.test(id));

    return ids.includes(
      String(product.id).toLowerCase()
    );
  }

  /* =====================================================
     4. DATABASE GARMENT MODEL VALIDATION
  ===================================================== */

  async function resolveDatabaseModel(product) {

    const productId = String(
      product.id || ""
    ).toLowerCase();

    if (!UUID.test(productId)) {
      return null;
    }

    const { data: config, error } = await supabase
      .from("jcn_studio_v2_product_config")
      .select(
        "product_id,is_plain,is_customizable,garment_model_id"
      )
      .eq("product_id", productId)
      .maybeSingle();

    if (error) {
      throw error;
    }

    if (
      !config ||
      String(config.product_id).toLowerCase() !== productId ||
      config.is_plain !== true ||
      config.is_customizable !== true
    ) {
      return null;
    }

    const modelId = String(
      config.garment_model_id || ""
    ).trim();

    if (!modelId) {
      return null;
    }

    /*
     * A database assignment is not enough.
     * The garment must also be recognized by the
     * trusted 3D model registry.
     */

    return garmentRegistry.resolve(
      modelId,
      product.category,
      productId
    );
  }

  /* =====================================================
     5. LEGACY GARMENT MODEL VALIDATION
  ===================================================== */

  function resolveLegacyModel(product) {

    if (!isCustomizable(product)) {
      return null;
    }

    const models =
      garmentRegistry.readProductAssignments(
        env.JCN_STUDIO_GARMENT_MODELS
      );

    return garmentRegistry.forProduct(
      models,
      product.id,
      product.category
    );
  }

  /* =====================================================
     6. PRODUCT MODEL RESOLUTION
  ===================================================== */

  async function resolveEligibleModel(product) {

    if (!product) {
      return null;
    }

    if (databaseConfigEnabled()) {

      /*
       * Database mode must fail closed.
       * Never fall back to the legacy allowlist
       * when database validation fails.
       */

      return resolveDatabaseModel(product);
    }

    return resolveLegacyModel(product);
  }

  /* =====================================================
     7. SERVER-SIDE GARMENT PRICE
  ===================================================== */

  function currentBasePrice(product) {

    const regular = Number(product.price);

    if (
      product.price === null ||
      product.price === undefined ||
      product.price === "" ||
      !Number.isFinite(regular) ||
      regular < 0 ||
      (databaseConfigEnabled() && regular === 0)
    ) {
      return null;
    }

    const discount = Number(
      product.sale_percent || 0
    );

    if (
      !Number.isFinite(discount) ||
      discount <= 0 ||
      discount >= 100
    ) {
      return cents(regular);
    }

    if (!product.sale_end) {

      return cents(
        regular * (1 - discount / 100)
      );
    }

    const raw = String(
      product.sale_end
    ).trim();

    let cutoff;

    if (databaseConfigEnabled()) {

      cutoff = /^\d{4}-\d{2}-\d{2}$/.test(raw)

        ? Date.parse(
            `${raw}T23:59:59.999+08:00`
          )

        : Date.parse(raw);

    } else {

      cutoff = Date.parse(
        raw.endsWith("Z")
          ? raw
          : raw.replace(" ", "T") + "Z"
      );
    }

    const activeSale =
      Number.isFinite(cutoff) &&
      cutoff >= Date.now();

    return cents(
      regular *
      (activeSale ? 1 - discount / 100 : 1)
    );
  }

  /* =====================================================
     8. SELECTION PREVIEW API
  ===================================================== */

  app.post(
    "/api/customer/studio/selection-preview",

    async (req, res) => {

      res.set(
        "Cache-Control",
        "no-store"
      );

      /* ===============================================
         VERCEL PREVIEW SAFETY
      =============================================== */

      if (
        env.VERCEL_ENV === "preview" ||
        env.VERCEL_TARGET_ENV === "preview"
      ) {

        return res.status(403).json({
          success: false,
          message:
            "Selection validation is unavailable in this Preview."
        });
      }

      try {

        /* =============================================
           9. REQUEST VALIDATION
        ============================================= */

        const productId = String(
          req.body?.product_id || ""
        ).trim().toLowerCase();

        const requested = req.body?.variants;

        if (
          !UUID.test(productId) ||
          !Array.isArray(requested) ||
          requested.length < 1 ||
          requested.length > MAX_LINES
        ) {

          return res.status(400).json({

            success: false,

            message:
              "Choose an apparel and 1–20 size/color entries."
          });
        }

        /* =============================================
           10. GET ACTUAL PRODUCT FROM SUPABASE
        ============================================= */

        const { data: rawItem, error } = await supabase
          .from("products")
          .select("*")
          .eq("id", productId)
          .maybeSingle();

        if (error) {
          throw error;
        }

        /* =============================================
           11. VALIDATE CUSTOMIZATION ELIGIBILITY
        ============================================= */

        const item = rawItem && (await require("../services/jcn-variant-inventory")
          .enrichCatalog([rawItem],supabase,env))[0];
        const model = await resolveEligibleModel(item);

        if (!item || !model) {

          return res.status(404).json({

            success: false,

            message:
              "Customizable apparel is not available."
          });
        }

        /* =============================================
           12. GET AVAILABLE SIZES AND STOCK
        ============================================= */

        const sizes = new Map();

        for (const entry of parseArray(item.sizes)) {

          const size = String(
            entry?.size || ""
          ).trim();

          const quantity = Number(entry?.qty);

          if (
            !SUPPORTED_SIZES.has(size) ||
            !Number.isSafeInteger(quantity) ||
            quantity < 0
          ) {
            continue;
          }

          if (sizes.has(size)) {

            return res.status(409).json({

              success: false,

              message:
                "This apparel has duplicate inventory size records."
            });
          }

          sizes.set(size, quantity);
        }

        /* =============================================
           13. GET AVAILABLE PRODUCT COLORS
        ============================================= */

        const colors = new Map();

        for (const value of parseArray(item.colors)) {

          const color = String(
            value || ""
          ).trim();

          if (!color) {
            continue;
          }

          colors.set(
            color.toLowerCase(),
            color
          );
        }

        /* =============================================
           14. GET ACTUAL GARMENT PRICE
        ============================================= */

        const baseCents = currentBasePrice(item);

        if (
          baseCents === null ||
          !Number.isSafeInteger(baseCents) ||
          colors.size === 0 ||
          sizes.size === 0
        ) {

          return res.status(409).json({

            success: false,

            message:
              "This apparel has incomplete pricing or inventory details."
          });
        }

        /* =============================================
           15. VALIDATE SIZE AND COLOR VARIANTS
        ============================================= */

        const seen = new Set();

        const totalsBySize = new Map();

        const variants = [];

        let totalQuantity = 0;

        for (const input of requested) {

          const size = String(
            input?.size || ""
          ).trim();

          const requestedColor = String(
            input?.color || ""
          ).trim();

          const colorKey =
            requestedColor.toLowerCase();

          const quantity = Number(
            input?.quantity
          );

          const key =
            size + "|" + colorKey;

          if (
            !sizes.has(size) ||
            !colors.has(colorKey) ||
            !Number.isSafeInteger(quantity) ||
            quantity < 1 ||
            seen.has(key)
          ) {

            return res.status(400).json({

              success: false,

              message:
                "Invalid or duplicate size/color selection."
            });
          }

          const actualColor =
            colors.get(colorKey);

          if (item.inventory_mode === "variant" && quantity >
              require("../../shared/js/jcn-variant-availability").stock(item,size,actualColor)) {
            return res.status(409).json({success:false,message:"Insufficient stock for this size and color."});
          }
          seen.add(key);

          totalQuantity += quantity;

          /* ===========================================
             16. MAXIMUM QUANTITY VALIDATION
          =========================================== */

          if (totalQuantity > MAX_QUANTITY) {

            return res.status(409).json({

              success: false,

              message:
                "Phase 1 preview supports up to 30 garments per design. Bulk order limits will be configurable in a later phase."
            });
          }

          totalsBySize.set(

            size,

            (totalsBySize.get(size) || 0) +
              quantity
          );

          variants.push({

            size,

            color: actualColor,

            quantity,

            garment_unit_price:
              baseCents / 100,

            garment_subtotal:
              (baseCents * quantity) / 100
          });
        }

        /* =============================================
           17. SHARED STOCK VALIDATION
        ============================================= */

        for (const [size, quantity] of totalsBySize) {

          const available = sizes.get(size);

          if (quantity > available) {

            return res.status(409).json({

              success: false,

              message:
                "Only " +
                available +
                " garments remain in size " +
                size +
                " (shared across colors)."
            });
          }
        }

        /* =============================================
           18. SUCCESSFUL SELECTION PREVIEW
        ============================================= */

        return res.json({

          success: true,

          valid: true,

          product_id: item.id,

          name: item.title,

          studio_model_id: model.id,

          variants,

          total_quantity: totalQuantity,

          garment_subtotal:
            (baseCents * totalQuantity) / 100,

          pricing_scope: "garment_only",

          stock_basis:
            item.inventory_mode === "variant" ? "size_and_color" : "size_shared_across_colors",

          stock_reserved: false,

          checkout_ready: false,

          note:
            "This preview does not reserve inventory. Printing fees and final checkout validation are not included."
        });

      } catch (error) {

        console.error(
          "JCN STUDIO SELECTION PREVIEW:",
          error?.message ||
          "Product lookup or validation failed."
        );

        return res.status(500).json({

          success: false,

          message:
            "Unable to validate garment selection right now."
        });
      }
    }
  );
};
