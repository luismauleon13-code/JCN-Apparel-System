"use strict";

const { createHash } = require("node:crypto");

const {
  verifyApproval
} = require("./jcn-studio-v2-approval");

const {
  buildApprovedItems
} = require("./jcn-studio-v2-approved-items");

const {
  createShippingQuote
} = require("./shipping-service");

const {
  cents,
  paymentPlan,
  OrderPolicyError
} = require("./unified-order-policy");

/* =========================================================
   01. CONFIGURATION
========================================================= */

const STAGING_ORIGIN =
  "https://zyjjnskkwiittzrjlode.supabase.co";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(message, status = 409) {
  throw new OrderPolicyError(message, status);
}

/* =========================================================
   02. EXISTING COD ENVIRONMENT VALIDATION
========================================================= */

function verifyEnvironment(
  supabase,
  env,
  customerId,
  localRequest = false
) {
  let configuredOrigin;
  let clientOrigin;

  try {
    configuredOrigin =
      new URL(env.SUPABASE_URL).origin;

    clientOrigin =
      new URL(supabase.supabaseUrl).origin;

  } catch {
    fail(
      "Checkout database configuration unavailable.",
      503
    );
  }

  const MAIN_ORIGIN =
    "https://wxnhqntrydzzwzwrqghk.supabase.co";

  if (
    env.NODE_ENV !== "development" ||
    env.VERCEL ||
    env.VERCEL_ENV ||
    env.VERCEL_TARGET_ENV ||
    env.JCN_STUDIO_V2_COD_ENABLED !== "true" ||
    env.JCN_STUDIO_V2_DB_CONFIG_ENABLED !== "true" ||
    configuredOrigin !== clientOrigin ||
    configuredOrigin !== MAIN_ORIGIN ||
    env.JCN_STUDIO_V2_MAIN_SUPABASE_URL !== MAIN_ORIGIN
  ) {
    fail(
      "Customized COD checkout is not enabled in this environment.",
      503
    );
  }

  if (
    env.JCN_STUDIO_V2_REVIEW_ENV !== "normal-local" ||
    env.JCN_STUDIO_V2_NORMAL_LOCAL_ENABLED !== "true" ||
    env.JCN_STUDIO_V2_MAIN_LOCAL_COD_ENABLED !== "true" ||
    env.JCN_STAGING_LOCAL_ONLY === "true" ||
    localRequest !== true
  ) {
    fail(
      "Customized COD checkout is unavailable.",
      503
    );
  }

  if (
    typeof customerId !== "string" ||
    !UUID.test(customerId)
  ) {
    fail("Invalid customer account.", 403);
  }

  const globalAccountsEnabled =
    env.JCN_STUDIO_V2_COD_GLOBAL_ACCOUNTS_ENABLED === "true";

  if (!globalAccountsEnabled) {

    const allowedCustomer = String(
      env.JCN_STUDIO_V2_COD_TEST_CUSTOMER_ID || ""
    ).trim();

    if (
      !UUID.test(allowedCustomer) ||
      allowedCustomer !== customerId
    ) {
      fail(
        "Customized COD checkout is restricted to the authorized local test customer.",
        503
      );
    }
  }
}

/* =========================================================
   03. EXISTING COMMERCIAL PAYPAL VALIDATION
========================================================= */

function verifyPayPalEnvironment(
  supabase,
  env,
  customerId,
  localRequest
) {
  const main =
    "https://wxnhqntrydzzwzwrqghk.supabase.co";

  let configuredOrigin;
  let clientOrigin;

  try {

    configuredOrigin =
      new URL(env.SUPABASE_URL).origin;

    clientOrigin =
      new URL(supabase.supabaseUrl).origin;

  } catch {

    fail("Payment database unavailable.", 503);

  }

  if (
    !( (env.NODE_ENV === "development" && !env.VERCEL && !env.VERCEL_ENV && !env.VERCEL_TARGET_ENV) || require('./jcn-production-origin.cjs').production(env) ) ||
    configuredOrigin !== main ||
    clientOrigin !== main ||
    env.JCN_STAGING_LOCAL_ONLY === "true" ||
    env.JCN_STUDIO_V2_PAYPAL_ENABLED !== "true" ||
    env.JCN_STUDIO_V2_DB_CONFIG_ENABLED !== "true" ||
    env.JCN_PAYPAL_CHECKOUT_MODE !== "verified" ||
    env.JCN_PAYPAL_ENVIRONMENT !== "live" ||
    env.JCN_PAYPAL_CAPSTONE_TEST_MODE !== "false" ||
    localRequest !== true ||
    !UUID.test(String(customerId || "")) ||
    (
      env.JCN_STUDIO_V2_PAYPAL_GLOBAL_ACCOUNTS_ENABLED !== "true" &&
      env.JCN_STUDIO_V2_PAYPAL_TEST_CUSTOMER_ID !== customerId
    )
  ) {
    fail(
      "Customized PayPal checkout is not enabled in this environment.",
      503
    );
  }
}

/* =========================================================
   04. CAPSTONE DEMONSTRATION ENVIRONMENT

   Separate from commercial PayPal checkout.

   Supported environments:
   - Localhost port 5500
   - Authorized Vercel production deployment

   Customer authorization comes from MAIN Supabase.
========================================================= */

async function verifyCapstoneEnvironment(
  supabase,
  env,
  customerId,
  localRequest,
  demoOrigin
) {

  const main =
    "https://wxnhqntrydzzwzwrqghk.supabase.co";

  const localOrigin =
    "http://localhost:5500";

  const hostedOrigin =
    "https://jcn-apparel-system.vercel.app";

  const local =
    env.NODE_ENV === "development" &&
    !env.VERCEL &&
    !env.VERCEL_ENV &&
    !env.VERCEL_TARGET_ENV &&
    localRequest === true &&
    demoOrigin === localOrigin;

  const hosted =
    env.NODE_ENV === "production" &&
    env.VERCEL === "1" &&
    env.VERCEL_ENV === "production" &&
    demoOrigin === hostedOrigin;

  if (

    !(local || hosted) ||

    demoOrigin !== env.JCN_CAPSTONE_DEMO_ORIGIN ||

    env.JCN_CAPSTONE_DEMO_CHECKOUT_ENABLED !== "true" ||

    env.JCN_PAYPAL_CAPSTONE_TEST_MODE !== "true" ||

    env.JCN_PAYPAL_ENVIRONMENT !== "live" ||

    env.JCN_PAYPAL_CHECKOUT_MODE !== "verified" ||

    env.JCN_STUDIO_V2_PAYPAL_ENABLED !== "false" ||

    env.JCN_REGULAR_PAYPAL_ENABLED !== "false" ||

    env.JCN_REGULAR_PAYPAL_OWNER_APPROVED !== "false" ||

    env.JCN_STAGING_LOCAL_ONLY === "true" ||

    env.JCN_STUDIO_V2_DB_CONFIG_ENABLED !== "true" ||

    env.SUPABASE_URL !== main ||

    supabase.supabaseUrl !== main ||

    !/^[A-Za-z0-9_-]{1,64}$/.test(
      env.JCN_PAYPAL_CAPSTONE_MERCHANT_ID || ""
    )

  ) {

    fail(
      "Capstone checkout preparation is unavailable.",
      503
    );

  }

  if (!UUID.test(String(customerId || ""))) {

    fail(
      "Customer authentication required.",
      401
    );

  }

  const {

    data,

    error

  } = await supabase.rpc(

    "jcn_capstone_customer_allowed_v1",

    {
      p_customer_id: customerId
    }

  );

  if (error) {

    fail(
      "Demo authorization unavailable.",
      503
    );

  }

  if (data !== true) {

    fail(
      "Customer is not authorized for demonstration checkout.",
      403
    );

  }
}

/* =========================================================
   05. DETERMINISTIC CAPSTONE REQUEST IDENTIFIER

   Stable for the same customer, design and revision.
   Separate from commercial order request identifiers.
========================================================= */

function capstoneRequestId(
  customerId,
  reviewId,
  version
) {

  const hex = createHash("sha256")

    .update(

      JSON.stringify([

        "jcn-capstone-v1",

        customerId,

        reviewId,

        version

      ])

    )

    .digest("hex");

  return (

    `${hex.slice(0, 8)}-` +

    `${hex.slice(8, 12)}-` +

    `8${hex.slice(13, 16)}-` +

    `a${hex.slice(17, 20)}-` +

    `${hex.slice(20, 32)}`

  );
}

/* =========================================================
   06. EXACT GARMENT VARIANT SIGNATURE
========================================================= */

function itemSignature(items) {

  if (

    !Array.isArray(items) ||

    !items.length ||

    items.length > 30

  ) {

    fail("Invalid checkout items.", 400);

  }

  const seen = new Set();

  const normalized = items.map(item => {

    if (

      !item ||

      typeof item !== "object" ||

      item.source !== "studio-v2" ||

      item.is_customized !== true

    ) {

      fail(
        "Only approved customized products are supported."
      );

    }

    const quantity =
      Number(item.quantity);

    const version =
      Number(item.approved_design_version);

    if (

      !UUID.test(String(item.product_id || "")) ||

      !UUID.test(String(item.approved_design_id || "")) ||

      item.custom_design_request_id !==
        item.approved_design_id ||

      !Number.isSafeInteger(version) ||

      version < 1 ||

      !Number.isSafeInteger(quantity) ||

      quantity < 1 ||

      quantity > 30 ||

      typeof item.cartKey !== "string" ||

      !item.cartKey ||

      !item.size ||

      !item.color ||

      seen.has(item.cartKey)

    ) {

      fail("Invalid approved garment variant.");

    }

    seen.add(item.cartKey);

    return JSON.stringify([

      item.cartKey,

      item.approved_design_id,

      version,

      item.product_id,

      item.size,

      item.color,

      quantity

    ]);

  });

  return JSON.stringify(
    normalized.sort()
  );
}

/* =========================================================
   07. SAFE COMMERCIAL ORDER RESPONSE
========================================================= */

function safeOrder(order) {

  if (

    !order ||

    !UUID.test(String(order.id || "")) ||

    !order.order_number

  ) {

    fail(
      "Order confirmation unavailable.",
      503
    );

  }

  return {

    id: order.id,

    order_number: order.order_number,

    total_amount: Number(order.total_amount),

    status: order.status

  };
}

/* =========================================================
   08. VERIFIED CUSTOMIZED ORDER PREPARATION

   Modes:
   - Existing customized COD
   - Existing commercial PayPal
   - Existing bulk review
   - Isolated Capstone demonstration preparation
========================================================= */

async function createStudioOrder({

  supabase,

  customerId,

  body,

  env = process.env,

  localRequest = false,

  demoOrigin = null

}, paymentMethod, bulkPrepare = false, capstonePrepare = false, bulkWiringPrepare = false) {

  /* =====================================================
     ENVIRONMENT VALIDATION
  ===================================================== */

  if (bulkWiringPrepare) {
    // Internal read-only preparation, never a commercial checkout.
    const { mainPreviewEnvironment } = require("./jcn-bulk-wiring-preview");
    if (!bulkPrepare || capstonePrepare || paymentMethod !== "PayPal" ||
        localRequest !== true || !mainPreviewEnvironment(env, supabase)) {
      fail("Bulk wiring preview unavailable.", 503);
    }
  } else if (capstonePrepare) {

    if (

      paymentMethod !== "PayPal" ||

      bulkPrepare

    ) {

      fail(
        "Invalid demonstration checkout.",
        400
      );

    }

    await verifyCapstoneEnvironment(

      supabase,

      env,

      customerId,

      localRequest,

      demoOrigin

    );

  } else if (bulkPrepare) {

    if (

      env.NODE_ENV !== "development" ||

      env.VERCEL ||

      env.VERCEL_ENV ||

      env.VERCEL_TARGET_ENV ||

      env.JCN_BULK_APPLICATION_REVIEW_ENABLED !== "true" ||

      env.JCN_BULK_LEDGER_READ_ENABLED !== "true" ||

      env.JCN_PAYPAL_ENVIRONMENT !== "sandbox" ||

      env.JCN_PAYPAL_CAPSTONE_TEST_MODE !== "false" ||

      localRequest !== true ||

      paymentMethod !== "PayPal"

    ) {

      fail(
        "Bulk checkout review is unavailable.",
        503
      );

    }

  } else if (paymentMethod === "COD") {

    verifyEnvironment(

      supabase,

      env,

      customerId,

      localRequest

    );

  } else if (paymentMethod === "PayPal") {

    verifyPayPalEnvironment(

      supabase,

      env,

      customerId,

      localRequest

    );

  } else {

    fail(
      "Unsupported payment method.",
      400
    );

  }

  /* =====================================================
     CUSTOMER AUTHENTICATION
  ===================================================== */

  if (!UUID.test(String(customerId || ""))) {

    fail(
      "Customer authentication required.",
      401
    );

  }

  /* =====================================================
     PAYMENT METHOD VALIDATION
  ===================================================== */

  if (body?.payment_method !== paymentMethod) {

    fail(
      "Invalid payment method for this checkout.",
      400
    );

  }

  const items = body.items;

  const signature =
    itemSignature(items);

  const totalQuantity = items.reduce(

    (sum, item) =>

      sum + Number(item.quantity),

    0

  );

  /* =====================================================
     AUTOMATIC BULK QUANTITY VALIDATION
  ===================================================== */

  if (

    capstonePrepare &&

    (
      totalQuantity < 1 ||

      totalQuantity > 30
    )

  ) {

    fail(
      "Select 1 to 30 approved customized pieces.",
      400
    );

  }

  if (

    bulkPrepare &&

    (
      totalQuantity < 10 ||

      totalQuantity > 30
    )

  ) {

    fail(
      "Select 10 to 30 approved customized pieces.",
      400
    );

  }

  // Keep commercial full-payment protection.

  if (

    !bulkPrepare &&

    !capstonePrepare &&

    paymentMethod === "PayPal" &&

    items.reduce(

      (sum, item) =>

        sum + Number(item.quantity),

      0

    ) >= 10

  ) {

    fail(
      "Bulk customized payments require the verified downpayment workflow."
    );

  }

  /* =====================================================
     CONTACT VALIDATION
  ===================================================== */

  const phone = String(

    body.customer_phone || ""

  ).trim();

  if (!/^09[0-9]{9}$/.test(phone)) {

    fail(
      "Please enter a valid contact number.",
      400
    );

  }

  const requestedTotal = cents(

    body.total_amount,

    "Checkout total",

    false

  );

  const requestedAddress = String(

    body.shipping_address || ""

  ).trim();

  if (!requestedAddress) {

    fail(
      "Shipping address is required.",
      400
    );

  }

  /* =====================================================
     09. ONE APPROVED DESIGN PER CUSTOMIZED CHECKOUT

     Supports multiple sizes, colors and quantities.
  ===================================================== */

  const reviewId =
    items[0].approved_design_id;

  const version =
    Number(items[0].approved_design_version);

  if (

    items.some(item =>

      item.approved_design_id !== reviewId ||

      Number(item.approved_design_version) !== version

    )

  ) {

    fail(
      "Select one approved design per customized COD order."
    );

  }

  /* Stable checkout identifier. */

  const requestId = capstonePrepare

    ? capstoneRequestId(

        customerId,

        reviewId,

        version

      )

    : reviewId;

  /* =====================================================
     10. CUSTOMER-OWNED APPROVED DESIGN
  ===================================================== */

  const {

    data: row,

    error: reviewError

  } = await supabase

    .from("graphic_design_requests")

    .select("*")

    .eq("id", reviewId)

    .eq("user_id", customerId)

    .maybeSingle();

  if (reviewError) {

    fail(
      "Design verification unavailable.",
      503
    );

  }

  if (

    !row ||

    row.id !== reviewId ||

    row.user_id !== customerId

  ) {

    fail(
      "Approved design not found.",
      404
    );

  }

  /* =====================================================
     VERIFY DESIGN APPROVAL

     Actual approved database status: Finalized.
     Existing cryptographic validation remains required.
  ===================================================== */

  if (

    (
      capstonePrepare &&

      row.status !== "Finalized"
    ) ||

    row.design_data?.source !== "studio-v2" ||

    row.revision !== version ||

    !verifyApproval(row, env)

  ) {

    fail(
      "The selected design is no longer approved."
    );

  }

  /* =====================================================
     11. DUPLICATE COMMERCIAL ORDER PROTECTION
  ===================================================== */

  if (row.order_id) {

    if (bulkPrepare || capstonePrepare) {

      fail(
        "This design already has an order. Check My Orders."
      );

    }

    const {

      data: existing,

      error: existingError

    } = await supabase

      .from("orders")

      .select(`

        id,

        order_number,

        total_amount,

        status,

        payment_method,

        customer_phone,

        shipping_address,

        checkout_request_id,

        inventory_items

      `)

      .eq("id", row.order_id)

      .eq("user_id", customerId)

      .eq("checkout_request_id", requestId)

      .maybeSingle();

    if (existingError) {

      fail(
        "Existing order verification unavailable.",
        503
      );

    }

    if (

      !existing ||

      existing.payment_method !== paymentMethod ||

      ["cancelled", "canceled"].includes(

        String(existing.status || "").toLowerCase()

      ) ||

      cents(existing.total_amount) !== requestedTotal ||

      existing.customer_phone !== phone ||

      existing.shipping_address !== requestedAddress ||

      itemSignature(existing.inventory_items) !== signature

    ) {

      fail(
        "This approved design already belongs to an order. Check My Orders."
      );

    }

    return safeOrder(existing);

  }

  /* =====================================================
     12. REVALIDATE APPROVED PRODUCT PRICES AND VARIANTS
  ===================================================== */

  const verifiedItems =

    await buildApprovedItems({

      row,

      customerId,

      version,

      snapshotHash:

        row.design_data.production.sha256,

      supabase,

      env

    });

  if (

    itemSignature(verifiedItems) !== signature

  ) {

    fail(
      "Checkout items do not match the approved design."
    );

  }

  /* =====================================================
     13. CUSTOMER SHIPPING INFORMATION
  ===================================================== */

  const {

    data: customer,

    error: customerError

  } = await supabase

    .from("customer_users")

    .select(`

      id,

      full_name,

      username,

      email,

      status,

      house_street,

      barangay,

      city,

      province,

      region

    `)

    .eq("id", customerId)

    .maybeSingle();

  if (customerError) {

    fail(
      "Customer information unavailable.",
      503
    );

  }

  if (

    !customer ||

    String(customer.status || "")
      .toLowerCase() !== "active"

  ) {

    fail(
      "Customer account unavailable.",
      403
    );

  }

  /* =====================================================
     EXACT SHIPPING ADDRESS SNAPSHOT
  ===================================================== */

  const expectedAddress = {

    house_street:

      customer.house_street ?? null,

    barangay:

      customer.barangay ?? null,

    city:

      customer.city ?? null,

    province:

      customer.province ?? null,

    region:

      customer.region ?? null

  };

  /* =====================================================
     14. VERIFIED SHIPPING QUOTE
  ===================================================== */

  const shippingDatabase = {

    from(table) {

      if (table === "customer_users") {

        return {

          select() {

            return {

              eq(column, value) {

                if (

                  column !== "id" ||

                  value !== customerId

                ) {

                  fail("Invalid customer lookup.");

                }

                return {

                  maybeSingle: async () => ({

                    data: {

                      id: customerId,

                      ...expectedAddress

                    },

                    error: null

                  })

                };

              }

            };

          }

        };

      }

      return supabase.from(table);

    }

  };

  const shipping =

    await createShippingQuote({

      supabase: shippingDatabase,

      customerId,

      items: verifiedItems

    });

  if (shipping.address !== requestedAddress) {

    fail(
      "Your shipping address changed. Refresh checkout."
    );

  }

  if (

    shipping.total_weight_grams >

      (

        (
          bulkPrepare ||

          (
            capstonePrepare &&

            totalQuantity >= 10
          )
        )

          ? 33000

          : 3000

      )

  ) {

    fail(
      "This order requires another shipping quotation."
    );

  }

  /* =====================================================
     15. AUTOMATIC PAYMENT COMPUTATION

     1–9 customized pieces:
     Full payment.

     10+ customized pieces:
     50% merchandise downpayment plus shipping.

     Existing payment policy handles COD restrictions.
  ===================================================== */

  const plan = paymentPlan({

    items: verifiedItems,

    deliveryFee: shipping.delivery_fee,

    paymentMethod

  });

  if (

    !capstonePrepare &&

    plan.bulk !== bulkPrepare

  ) {

    fail(
      "Bulk customized orders require online downpayment."
    );

  }

  if (

    cents(plan.total_approved_amount) !== requestedTotal

  ) {

    fail(
      "The approved price or shipping fee changed. Refresh checkout."
    );

  }

  /* =====================================================
     16. PREPARE SERVER-VERIFIED ORDER ITEMS
  ===================================================== */

  const orderItems = verifiedItems.map(item => ({

    cartKey: item.cartKey,

    source: "studio-v2",

    is_customized: true,

    custom_design_request_id:

      item.custom_design_request_id,

    approved_design_id:

      item.approved_design_id,

    approved_design_version:

      item.approved_design_version,

    product_id:

      item.product_id,

    model_id:

      item.model_id,

    title:

      item.title,

    size:

      item.size,

    color:

      item.color,

    quantity:

      item.quantity,

    price:

      item.price,

    final_price:

      item.price,

    print_specifications:

      item.print_specifications,

    approved_snapshot_sha256:

      row.design_data.production.sha256

  }));

  /* =====================================================
     17. SERVER-VERIFIED ORDER PAYLOAD
  ===================================================== */

  const subtotal =

    orderItems.reduce(

      (sum, item) =>

        sum +

        cents(item.price) * item.quantity,

      0

    ) / 100;

  // Server-selected policy; no client-provided discount is trusted.
  const payload = {
    ...(paymentMethod === "PayPal" && !bulkPrepare && !capstonePrepare ? (() => {
      if (env.JCN_STUDIO_V2_PAYPAL_ONE_PESO_ENABLED !== "true" ||
          env.JCN_STUDIO_V2_PAYPAL_ONE_PESO_OWNER_APPROVED !== "true") {
        fail("Customized PayPal promotion is not authorized.", 503);
      }
      return { studio_paypal_pricing_policy: "studio-v2-paypal-one-peso-v1" };
    })() : {}),

    user_id: customerId,

    customer_name:

      customer.full_name || customer.username,

    customer_email:

      customer.email,

    customer_phone: phone,

    shipping_address: shipping.address,

    payment_method: paymentMethod,

    subtotal,

    delivery_fee:

      shipping.delivery_fee,

    total_amount:

      plan.total_approved_amount,

    total_weight_grams:

      shipping.total_weight_grams,

    shipping_region:

      shipping.region,

    items: orderItems

  };

  /* =====================================================
     18. CAPSTONE DEMONSTRATION PREPARATION

     Internal backend use only.

     This branch:
     - Does not create commercial orders.
     - Does not deduct commercial inventory.
     - Does not capture money.
     - Does not apply simulated payment credits.
     - Prepares the trusted arguments for the new RPC.
  ===================================================== */

  if (capstonePrepare) {

    const demoItems = orderItems

      .map(item => ({

        ...item,

        price: Number(item.price)

      }))

      .sort(

        (a, b) =>

          a.cartKey < b.cartKey

            ? -1

            : a.cartKey > b.cartKey

              ? 1

              : 0

      );

    const snapshot = {

      full_name:

        payload.customer_name,

      email:

        payload.customer_email,

      phone,

      shipping_address:

        shipping.address

    };

    /* =================================================
       IMMUTABLE CHECKOUT FINGERPRINT
    ================================================= */

    const fingerprint = createHash("sha256")

      .update(

        JSON.stringify({

          customerId,

          reviewId,

          version,

          items: demoItems,

          snapshot,

          shipping_minor:

            cents(shipping.delivery_fee),

          merchant_id:

            env.JCN_PAYPAL_CAPSTONE_MERCHANT_ID

        })

      )

      .digest("hex");

    /* =================================================
       TRUSTED DATABASE RPC ARGUMENTS

       Matches:
       public.jcn_capstone_create_order_v1

       Never return rpc_args directly to a browser.
    ================================================= */

    return {

      is_capstone_test: true,

      rpc_args: {

        p_customer_id:

          customerId,

        p_request_id:

          requestId,

        p_review_id:

          reviewId,

        p_review_revision:

          version,

        p_items:

          demoItems,

        p_shipping_minor:

          cents(shipping.delivery_fee),

        p_customer_snapshot:

          snapshot,

        p_paypal_merchant_id:

          env.JCN_PAYPAL_CAPSTONE_MERCHANT_ID,

        p_checkout_fingerprint:

          fingerprint

      },

      quote: {

        quantity:

          totalQuantity,

        bulk:

          plan.bulk,

        subtotal_minor:

          cents(subtotal),

        shipping_minor:

          cents(shipping.delivery_fee),

        total_minor:

          cents(plan.total_approved_amount),

        downpayment_minor:

          cents(plan.required_downpayment),

        initial_due_minor:

          cents(plan.amount_due_now),

        balance_due_minor:

          cents(plan.balance_after_initial_payment),

        actual_test_charge_minor:

          100,

        payment_enabled:

          false,

        actual_payments_enabled:

          false

      }

    };

  }

  /* =====================================================
     19. EXISTING BULK REVIEW

     Preserve existing review-only behavior.
  ===================================================== */

  if (bulkPrepare) {

    if (bulkWiringPrepare) {
      return {
        rpc_args: {
          p_customer_id: customerId, p_review_id: reviewId,
          p_version: version, p_request_id: requestId,
          p_expected_design: row.design_data, p_expected_address: expectedAddress,
          p_payload: payload
        },
        quantity: totalQuantity,
        subtotal_minor: cents(subtotal), shipping_minor: cents(shipping.delivery_fee),
        total_minor: cents(plan.total_approved_amount),
        initial_due_minor: cents(plan.amount_due_now),
        balance_due_minor: cents(plan.balance_after_initial_payment)
      };
    }

    return {

      quantity:

        totalQuantity,

      subtotal_minor:

        cents(subtotal),

      shipping_minor:

        cents(shipping.delivery_fee),

      total_minor:

        cents(plan.total_approved_amount),

      downpayment_minor:

        cents(plan.required_downpayment),

      initial_due_minor:

        cents(plan.amount_due_now),

      balance_due_minor:

        cents(plan.balance_after_initial_payment),

      payment_enabled:

        false,

      actual_payments_enabled:

        false

    };

  }

  /* =====================================================
     20. EXISTING COMMERCIAL ATOMIC ORDER COMMIT

     Existing security and inventory behavior preserved.
  ===================================================== */

  const {

    data: order,

    error: commitError

  } = await supabase.rpc(

    paymentMethod === "COD"

      ? "jcn_studio_v2_commit_cod_v2"

      : "jcn_studio_v2_commit_paypal_v1",

    {

      p_customer_id:

        customerId,

      p_review_id:

        reviewId,

      p_version:

        version,

      p_request_id:

        requestId,

      p_expected_design:

        row.design_data,

      p_expected_address:

        expectedAddress,

      p_payload:

        payload

    }

  );

  if (commitError) {

    console.error(

      "STUDIO ORDER COMMIT ERROR:",

      commitError.code

    );

    fail(
      "Order creation could not be confirmed. Check My Orders before retrying."
    );

  }

  return safeOrder(order);

}

/* =========================================================
   21. EXISTING CUSTOMIZED COD CHECKOUT
========================================================= */

async function createStudioCODOrder(options) {

  return createStudioOrder(

    options,

    "COD"

  );

}

/* =========================================================
   22. EXISTING COMMERCIAL PAYPAL CHECKOUT
========================================================= */

async function createStudioPayPalOrder(options) {

  return createStudioOrder(

    options,

    "PayPal"

  );

}

/* =========================================================
   23. EXISTING BULK REVIEW
========================================================= */

async function prepareStudioBulkOrder(options) {

  return createStudioOrder(

    options,

    "PayPal",

    true

  );

}

/* =========================================================
   24. NEW CAPSTONE CUSTOMIZED ORDER PREPARATION
========================================================= */

async function prepareStudioCapstoneOrder(options) {

  return createStudioOrder(

    options,

    "PayPal",

    false,

    true

  );

}

/* =========================================================
   25. MODULE EXPORTS
========================================================= */

// Internal adapter; never return rpc_args through an HTTP response.
async function prepareStudioBulkWiringSnapshot(options) {
  return createStudioOrder(options, "PayPal", true, false, true);
}

module.exports = {
  prepareStudioBulkWiringSnapshot,

  createStudioCODOrder,

  createStudioPayPalOrder,

  prepareStudioBulkOrder,

  prepareStudioCapstoneOrder

};