
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

// =========================================================
// 01. PROJECT PATHS AND FILE READER
// =========================================================

const root = path.resolve(__dirname, "..");

const read = (file) =>
  fs.readFileSync(path.join(root, file), "utf8");

// =========================================================
// 02. MOCK EXPRESS SERVER
// =========================================================
// Records route registrations without starting a server.
//
// External providers and database dependencies are mocked.
// No real Supabase writes, email sending, or payment calls.
// =========================================================

function recordServer(overrides = {}, activeStatus = "active") {
  const routes = [];
  const noop = () => {};

  const app = {
    locals: {},
    listen: () => ({
      on: noop
    })
  };

  for (const method of [
    "get",
    "post",
    "put",
    "patch",
    "delete",
    "use"
  ]) {
    app[method] = (url, ...handlers) => {
      routes.push({
        method,
        url,
        handlers
      });
    };
  }

  const express = Object.assign(
    () => app,
    {
      static: noop,
      json: noop,
      urlencoded: noop
    }
  );

  const multer = Object.assign(
    () => ({
      single: noop
    }),
    {
      memoryStorage: noop
    }
  );

  let accountReads = 0;

  // =======================================================
  // 03. SERVER MODULE MOCKS
  // =======================================================

  const imports = {
    "./backend/services/jcn-capstone-demo-routes": require("../backend/services/jcn-capstone-demo-routes"),
    "./backend/services/jcn-capstone-demo-history": require("../backend/services/jcn-capstone-demo-history"),
    "./backend/services/jcn-bulk-workflow-candidate.cjs": require("../backend/services/jcn-bulk-workflow-candidate.cjs"),
    "./backend/services/jcn-studio-v2-cod-order": require("../backend/services/jcn-studio-v2-cod-order"),
    "./backend/services/jcn-bulk-wiring-preview": require("../backend/services/jcn-bulk-wiring-preview"),
    "./backend/services/jcn-bulk-payment-entrypoints": require("../backend/services/jcn-bulk-payment-entrypoints"),
    "./backend/services/jcn-bulk-execution-mount": require("../backend/services/jcn-bulk-execution-mount"),
    "./backend/services/jcn-bulk-cashier-ledger": require("../backend/services/jcn-bulk-cashier-ledger"),
    "./backend/routes/jcn-studio-v2-ai-design": require("../backend/routes/jcn-studio-v2-ai-design"),
    "./backend/services/jcn-studio-v2-ai-openai": require("../backend/services/jcn-studio-v2-ai-openai"),
    "./backend/services/jcn-studio-v2-ai-quota": require("../backend/services/jcn-studio-v2-ai-quota"),
    "./backend/services/jcn-support-admin-presence": require("../backend/services/jcn-support-admin-presence"),
    "./backend/services/jcn-support-main-local-startup": require("../backend/services/jcn-support-main-local-startup"),
    "./backend/services/jcn-report-money": require("../backend/services/jcn-report-money"),
    "./backend/services/jcn-legacy-paypal-pause": require("../backend/services/jcn-legacy-paypal-pause"),
    "./backend/services/jcn-studio-v2-environment": require("../backend/services/jcn-studio-v2-environment"),
    "./backend/services/jcn-studio-v2-bulk-application": require("../backend/services/jcn-studio-v2-bulk-application"),
    "./backend/services/jcn-studio-v2-bulk-routes": require("../backend/services/jcn-studio-v2-bulk-routes"),
    "./backend/services/jcn-studio-v2-paypal-routes": require("../backend/services/jcn-studio-v2-paypal-routes"),
    "./backend/services/jcn-variant-matrix": require("../backend/services/jcn-variant-matrix"),
    "./backend/services/jcn-variant-inventory": require("../backend/services/jcn-variant-inventory"),
    "./backend/routes/jcn-variant-allocation": require("../backend/routes/jcn-variant-allocation"),
    "./backend/routes/jcn-variant-inventory": require("../backend/routes/jcn-variant-inventory"),
    "./backend/routes/jcn-product-reviews": require("../backend/routes/jcn-product-reviews"),
    "./backend/routes/jcn-public-product-reviews": require("../backend/routes/jcn-public-product-reviews"),
    "./backend/routes/jcn-admin-product-reviews": require("../backend/routes/jcn-admin-product-reviews"),
    "./backend/services/jcn-chatbot-recommendations": require("../backend/services/jcn-chatbot-recommendations"),
    "./backend/services/jcn-chatbot-generative": require("../backend/services/jcn-chatbot-generative"),

    "./backend/services/jcn-garment-specifications":
      require("../backend/services/jcn-garment-specifications"),
    "./backend/services/email-policy":
      require("../backend/services/email-policy"),

    express,
    path,
    multer,

    cors: () => noop,
    bcryptjs: {},
    axios: {},

    dotenv: {
      config: noop
    },

    nodemailer: {
      createTransport: () => ({})
    },

    jsonwebtoken: {
      verify(value, _fixture, options) {
        assert.equal(
          options.algorithms.join(),
          "HS256"
        );

        if (value !== "fixture-token") {
          throw new Error("Rejected fixture");
        }

        return {
          id: "fixture-customer",
          role: "customer"
        };
      }
    },

    "./backend/services/shipping-service": {},

"./backend/services/jcn-studio-v2-checkout-preview":
  require("../backend/services/jcn-studio-v2-checkout-preview"),

    // =====================================================
    // MOCK CUSTOMER DATABASE
    // =====================================================

    "./backend/config/supabaseClient": {
      // Required by the real bulk route registration. Any RPC execution
      // is forbidden in this registration/session-only test fixture.
      rpc(name) {
        throw new Error(`Unexpected RPC in isolated integration fixture: ${name}`);
      },
      from(table) {
        assert.equal(
          table,
          "customer_users"
        );

        accountReads++;

        return {
          select: () => ({
            eq(column, id) {
              assert.equal(column, "id");

              assert.equal(
                id,
                "fixture-customer"
              );

              return {
                maybeSingle: async () => ({
                  data: {
                    id,
                    status: activeStatus
                  }
                })
              };
            }
          })
        };
      }
    },

    "./backend/services/notification-service":
      () => ({}),

    "./backend/routes/inventory":
      () => noop,

    "./backend/routes/graphic-designer-routes.js":
      noop,

    // =====================================================
    // EXISTING CUSTOMIZATION ROUTES
    // =====================================================

    "./backend/routes/jcn-custom-order.js":
      noop,

    // =====================================================
    // STUDIO CATALOG
    // =====================================================

    "./backend/routes/jcn-studio-catalog.js":
      require("../backend/routes/jcn-studio-catalog"),

    // =====================================================
    // NEW STUDIO V2 QUOTATION API
    // =====================================================

    "./backend/services/unified-order-policy": require('../backend/services/unified-order-policy'),
    "./backend/routes/jcn-studio-v2-workflow": require('../backend/routes/jcn-studio-v2-workflow'),

    "./backend/routes/jcn-studio-v2-order.js":
      require("../backend/routes/jcn-studio-v2-order.js"),

    // =====================================================
    // STUDIO SELECTION PREVIEW
    // =====================================================

    "./backend/routes/jcn-studio-selection-preview.js":
      require("../backend/routes/jcn-studio-selection-preview")
  };

  // =======================================================
  // 04. EXECUTE SERVER REGISTRATION IN ISOLATED CONTEXT
  // =======================================================

  vm.runInNewContext(
    read("server.js"),
    {
      __dirname: root,
    module: { exports: {} },

      URL,

      process: {
        env: {
          JWT_SECRET: "fixture-only",
          ...overrides
        }
      },

      require(name) {
        assert.ok(
          Object.hasOwn(imports, name),
          `Unmocked server import: ${name}`
        );

        return imports[name];
      }
    },
    {
      filename: "server.js"
    }
  );

  return {
    routes,
    accountReads: () => accountReads
  };
}

// =========================================================
// 05. EXECUTE MOCKED GET ROUTE
// =========================================================

async function runRoute(
  { routes },
  url,
  authorization
) {
  const route = routes.find(
    (entry) =>
      entry.method === "get" &&
      entry.url === url
  );

  assert.ok(
    route,
    `Missing GET ${url}`
  );

  const headers = {};

  const res = {
    code: 200,

    status(code) {
      this.code = code;
      return this;
    },

    set(name, value) {
      headers[name] = value;
      return this;
    },

    json(payload) {
      this.payload = payload;
      return this;
    }
  };

  const req = {
    headers: {
      authorization
    }
  };

  let index = 0;

  const next = () => {
    const handler = route.handlers[index++];

    assert.equal(
      typeof handler,
      "function",
      `Missing route handler for GET ${url}`
    );

    return handler(req, res, next);
  };

  await next();

  return {
    code: res.code,
    headers,
    payload: res.payload
  };
}

// =========================================================
// TEST 01
// STUDIO ROUTES REGISTER BEFORE API FALLBACK
// =========================================================

test(
  "Studio routes are mounted before the API fallback and existing commerce routes remain",
  () => {
    const { routes } = recordServer();

    const fallback = routes.findIndex(
      (route) =>
        route.method === "use" &&
        route.url === "/api"
    );

    assert.ok(
      fallback > 0,
      "API fallback route was not found."
    );

    const matrix = routes.slice(0, fallback).find(route =>
      route.method === "get" && Array.isArray(route.url) &&
      route.url.includes("/api/inventory/variant-matrix") &&
      route.url.includes("/api/inventory/variant-matrix/:id"));
    assert.ok(matrix, "Both stock matrix reads must precede the API fallback");
    assert.equal(matrix.handlers.length, 3, "Staff authentication, role verification and handler required");

    const requiredRoutes = [
      [
        "get",
        "/api/customer/studio/catalog"
      ],

      [
        "post",
        "/api/customer/studio-v2/quote"
      ],

      [
        "post",
        "/api/customer/studio/selection-preview"
      ],

      [
        "get",
        "/api/customer/studio/session"
      ],

      [
        "get",
        "/api/customer/profile/:id"
      ],

      [
        "post",
        "/api/orders"
      ],

      [
        "post",
        "/api/paypal/create-order"
      ],

      [
        "post",
        "/api/paypal/capture-order"
      ],

      [
        "get",
        "/api/customer/studio-v2/bulk-capabilities"
      ],

      [
        "post",
        "/api/customer/studio-v2/bulk-checkout/prepare"
      ]
    ];

    for (const [method, url] of requiredRoutes) {
      const registered = routes
        .slice(0, fallback)
        .some(
          (route) =>
            route.method === method &&
            route.url === url
        );

      assert.ok(
        registered,
        `Missing route before API fallback: ${method.toUpperCase()} ${url}`
      );
    }

    // Ensure unsupported cloud/production Studio
    // endpoints have not been enabled accidentally.

    assert.ok(
      !routes.some(
        (route) =>
          typeof route.url === "string" &&
          /\/studio\/(drafts|proof|export)/.test(
            route.url
          )
      )
    );
  }
);

// =========================================================
// TEST 02
// LOCAL DRAFT SESSION CUSTOMER AUTHENTICATION
// =========================================================

test(
  "Studio local-draft session returns only the active customer ID",
  async () => {
    const server = recordServer();

    const url =
      "/api/customer/studio/session";

    // No authentication token.

    assert.equal(
      (await runRoute(server, url)).code,
      401
    );

    // Invalid authentication token.

    assert.equal(
      (
        await runRoute(
          server,
          url,
          "Bearer invalid"
        )
      ).code,
      401
    );

    // Invalid sessions must not read customer data.

    assert.equal(
      server.accountReads(),
      0
    );

    // Valid customer session.

    const valid = await runRoute(
      server,
      url,
      "Bearer fixture-token"
    );

    assert.equal(valid.code, 200);

    assert.equal(
      valid.headers["Cache-Control"],
      "no-store"
    );

    assert.equal(
      JSON.stringify(valid.payload),
      '{"success":true,"user":{"id":"fixture-customer"}}'
    );

    assert.equal(
      server.accountReads(),
      1
    );

    // Inactive customer must be rejected.

    const blocked = recordServer(
      {},
      "disabled"
    );

    assert.equal(
      (
        await runRoute(
          blocked,
          url,
          "Bearer fixture-token"
        )
      ).code,
      403
    );

    assert.equal(
      blocked.accountReads(),
      1
    );
  }
);

// =========================================================
// TEST 03
// VERCEL PREVIEW PROTECTION
// =========================================================

test(
  "Studio local-draft session is blocked before account reads in Vercel Preview",
  async () => {
    const url =
      "/api/customer/studio/session";

    for (const setting of [
      "VERCEL_ENV",
      "VERCEL_TARGET_ENV"
    ]) {
      const server = recordServer({
        [setting]: "preview"
      });

      const response = await runRoute(
        server,
        url,
        "Bearer fixture-token"
      );

      assert.equal(
        response.code,
        403
      );

      assert.equal(
        server.accountReads(),
        0
      );
    }
  }
);

// =========================================================
// TEST 04
// STUDIO V2 FEATURE BOUNDARIES
// =========================================================

test(
  "Studio V2 file keeps viewer, checkout, cloud, and export boundaries",
  () => {
    const html = read(
      "customer/html/jcn-customize-v2-phase1.html"
    );

    // Active 3D viewer must remain loaded.

    assert.match(
      html,
      /src="\.\.\/js\/jcn-studio-v2-3d-viewer\.js"/
    );

    // Add to Cart remains disabled until the
    // verified customization order flow is ready.

    assert.match(
      html,
      /<button\b[^>]*id="reviewButton"[^>]*\bdisabled\b/
    );

    // Artwork export is not enabled.

    assert.match(
      html,
      /<button\b[^>]*id="exportButton"[^>]*\bhidden\b[^>]*\bdisabled\b/
    );

    // Unsupported cloud drafting / production
    // export modules remain excluded.

    assert.doesNotMatch(
      html,
      /data-jcn-cloud-drafts|jcn-studio-v2-cloud|review-ui\.js|artwork-export/
    );

    // Existing original Studio viewer must remain.

    const previousStudio = read(
      "customer/html/jcn-customize-phase2-step2.html"
    );

    assert.match(
      previousStudio,
      /src="\.\.\/js\/jcn-studio-3d-viewer\.js"/
    );
  }
);

// =========================================================
// TEST 05
// VERIFIED 3D GARMENT MATERIALS AND UV MAPPING
// =========================================================

test(
  "both active garments carry embedded textures and editable front and back print UVs",
  () => {
    const models = path.join(
      root,
      "customer/assets/models/studio"
    );

    for (const cut of [
      "classic-regular",
      "oversized"
    ]) {
      const file = fs.readFileSync(
        path.join(
          models,
          `jcn-${cut}-tshirt-look-drape.glb`
        )
      );

      // Validate GLB signature.

      assert.equal(
        file.toString("ascii", 0, 4),
        "glTF"
      );

      // Parse embedded GLB JSON.

      const jsonLength =
        file.readUInt32LE(12);

      const gltf = JSON.parse(
        file.toString(
          "utf8",
          20,
          20 + jsonLength
        )
      );

      // Ensure images are embedded in GLB.

      assert.ok(
        gltf.images.length > 0 &&
        gltf.images.every(
          (image) =>
            Number.isInteger(image.bufferView)
        )
      );

      // Verify front and back print materials.

      for (const side of [
        "Front",
        "Back"
      ]) {
        const material =
          gltf.materials.findIndex(
            (value) =>
              value.name ===
              `Fabric_${side}_Print`
          );

        assert.ok(
          material >= 0,
          `Missing ${side} print material`
        );

        const printSurfaces =
          gltf.meshes
            .flatMap(
              (mesh) => mesh.primitives
            )
            .filter(
              (value) =>
                value.material === material
            );

        assert.ok(
          printSurfaces.length > 0 &&
          printSurfaces.every(
            (value) =>
              Number.isInteger(
                value.attributes.TEXCOORD_1
              )
            ),
          `Invalid ${side} print UV mapping`
        );
      }
    }
  }
);
