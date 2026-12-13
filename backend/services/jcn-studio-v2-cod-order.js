
"use strict";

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

  throw new OrderPolicyError(
    message,
    status
  );
}


/* =========================================================
   02. STAGING / CONTROLLED MAIN-LOCAL SAFETY

   Main requires an explicit local-only customer allowlist.
   Hosted checkout remains disabled.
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
    configuredOrigin = new URL(env.SUPABASE_URL).origin;
    clientOrigin = new URL(supabase.supabaseUrl).origin;
  } catch {
    fail("Checkout database configuration unavailable.", 503);
  }

  const MAIN_ORIGIN =
    "https://wxnhqntrydzzwzwrqghk.supabase.co";

  // Verify feature and database configuration.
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

  // Controlled localhost environment.
  if (
    env.JCN_STUDIO_V2_REVIEW_ENV !== "normal-local" ||
    env.JCN_STUDIO_V2_NORMAL_LOCAL_ENABLED !== "true" ||
    env.JCN_STUDIO_V2_MAIN_LOCAL_COD_ENABLED !== "true" ||
    env.JCN_STAGING_LOCAL_ONLY === "true" ||
    localRequest !== true
  ) {
    fail("Customized COD checkout is unavailable.", 503);
  }

  // Require a valid authenticated customer ID.
  if (
    typeof customerId !== "string" ||
    !UUID.test(customerId)
  ) {
    fail("Invalid customer account.", 403);
  }

  // Allow all authenticated active customers when enabled.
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
   03. EXACT VARIANT SIGNATURE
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
            env.NODE_ENV !== "development" ||
            env.VERCEL ||
            env.VERCEL_ENV ||
            env.VERCEL_TARGET_ENV ||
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
   04. SAFE ORDER RESPONSE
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
   05. CREATE VERIFIED CUSTOMIZED COD ORDER
========================================================= */

async function createStudioOrder({

  supabase,

  customerId,

  body,

  env = process.env,

  localRequest = false

}, paymentMethod, bulkPrepare = false, bulkCommit = false) {

  if (bulkPrepare) {
    if (env.NODE_ENV !== "development" || env.VERCEL || env.VERCEL_ENV || env.VERCEL_TARGET_ENV ||
        env.JCN_BULK_APPLICATION_REVIEW_ENABLED !== "true" || env.JCN_BULK_LEDGER_READ_ENABLED !== "true" || env.JCN_PAYPAL_ENVIRONMENT !== "sandbox" ||
        env.JCN_PAYPAL_CAPSTONE_TEST_MODE !== "false" || localRequest !== true || paymentMethod !== "PayPal") {
      fail("Bulk checkout review is unavailable.", 503);
    }
  } else if (paymentMethod === "COD") {

    verifyEnvironment(
      supabase, env, customerId, localRequest
    );

  } else if (paymentMethod === "PayPal") {

    verifyPayPalEnvironment(
      supabase, env, customerId, localRequest
    );

  } else {

    fail("Unsupported payment method.", 400);

  }


  /* CUSTOMER AUTHENTICATION */

  if (!UUID.test(String(customerId || ""))) {

    fail(
      "Customer authentication required.",
      401
    );
  }


  /* PAYMENT VALIDATION */

  if (body?.payment_method !== paymentMethod) {

    fail(
      "Invalid payment method for this checkout.",
      400
    );
  }

  const items = body.items;

  const signature =
    itemSignature(items);

  const totalQuantity = items.reduce((sum, item) => sum + Number(item.quantity), 0);
  if (bulkPrepare && (totalQuantity < 10 || totalQuantity > 30)) {
    fail("Select 10 to 30 approved customized pieces.", 400);
  }

  if (
    !bulkPrepare && paymentMethod === "PayPal" &&
    items.reduce(
      (sum, item) => sum + Number(item.quantity),
      0
    ) >= 10
  ) {
    fail(
      "Bulk customized payments require the verified downpayment workflow."
    );
  }


  /* CONTACT VALIDATION */

  const phone =
    String(body.customer_phone || "").trim();

  if (!/^09[0-9]{9}$/.test(phone)) {

    fail(
      "Please enter a valid contact number.",
      400
    );
  }

  const requestedTotal =
    cents(
      body.total_amount,
      "Checkout total",
      false
    );

  const requestedAddress =
    String(body.shipping_address || "").trim();

  if (!requestedAddress) {

    fail(
      "Shipping address is required.",
      400
    );
  }


  /* =====================================================
     06. ONE APPROVED DESIGN PER COD CHECKOUT

     All variants of that design must be included.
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


  /* Stable identifier for repeated checkout attempts. */

  const requestId = reviewId;


  /* =====================================================
     07. CUSTOMER-OWNED APPROVED DESIGN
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

    fail("Approved design not found.", 404);
  }


  /* VERIFY CRYPTOGRAPHIC APPROVAL */

  if (

    row.design_data?.source !== "studio-v2" ||

    row.revision !== version ||

    !verifyApproval(row, env)

  ) {

    fail(
      "The selected design is no longer approved."
    );
  }


  /* =====================================================
     08. DUPLICATE ORDER PROTECTION

     If the first request succeeded but the response
     was interrupted, return the existing matching
     order instead of deducting stock again.
  ===================================================== */

  if (row.order_id) {
    if (bulkPrepare && !bulkCommit) fail("This design already has an order. Check My Orders.");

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

      ["cancelled", "canceled"].includes(String(existing.status || "").toLowerCase()) ||

      cents(existing.total_amount) !== requestedTotal ||

      existing.customer_phone !== phone ||

      existing.shipping_address !== requestedAddress ||

      itemSignature(existing.inventory_items) !==
        signature

    ) {

      fail(
        "This approved design already belongs to an order. Check My Orders."
      );
    }

    return bulkCommit ? verifiedBulkResult(supabase, customerId, existing, totalQuantity, requestedTotal) : safeOrder(existing);
  }


  /* =====================================================
     09. REVALIDATE APPROVED PRICE AND VARIANTS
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
     10. LOAD CUSTOMER SHIPPING ADDRESS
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


  /* Exact address snapshot for database locking. */

  const expectedAddress = {

    house_street: customer.house_street ?? null,

    barangay: customer.barangay ?? null,

    city: customer.city ?? null,

    province: customer.province ?? null,

    region: customer.region ?? null

  };


  /* =====================================================
     11. VERIFIED SHIPPING QUOTE

     Use the same address snapshot that will be
     compared under database locks during commit.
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

  if (shipping.total_weight_grams > (bulkPrepare ? 33000 : 3000)) {

    fail(
      "This order requires another shipping quotation."
    );
  }


  /* =====================================================
     12. VERIFY COD PAYMENT POLICY
  ===================================================== */

  const plan = paymentPlan({

    items: verifiedItems,

    deliveryFee: shipping.delivery_fee,

    paymentMethod

  });

  if (plan.bulk !== bulkPrepare) {

    fail(
      "Bulk customized orders require online downpayment."
    );
  }

  if (

    cents(plan.total_approved_amount) !==
      requestedTotal

  ) {

    fail(
      "The approved price or shipping fee changed. Refresh checkout."
    );
  }


  /* =====================================================
     13. PREPARE TRUSTED ORDER ITEMS

     Keep references and print specifications.
     Do not copy private artwork paths, full production
     snapshots or approval signatures into public-facing
     order records.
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

    product_id: item.product_id,

    model_id: item.model_id,

    title: item.title,

    size: item.size,

    color: item.color,

    quantity: item.quantity,

    price: item.price,

    final_price: item.price,

    print_specifications:
      item.print_specifications,

    approved_snapshot_sha256:
      row.design_data.production.sha256

  }));


  /* =====================================================
     14. SERVER-VERIFIED ORDER PAYLOAD
  ===================================================== */

  const subtotal =
    orderItems.reduce(

      (sum, item) =>

        sum +
        cents(item.price) * item.quantity,

      0

    ) / 100;

  const payload = {

    user_id: customerId,

    customer_name:
      customer.full_name || customer.username,

    customer_email: customer.email,

    customer_phone: phone,

    shipping_address: shipping.address,

    payment_method: paymentMethod,

    subtotal,

    delivery_fee: shipping.delivery_fee,

    total_amount: plan.total_approved_amount,

    total_weight_grams:
      shipping.total_weight_grams,

    shipping_region: shipping.region,

    items: orderItems

  };


  /* =====================================================
     15. ATOMIC DATABASE COMMIT

     - Locked approval
     - Locked product price and stock
     - Locked printing rates
     - Locked customer address
     - Order creation
     - Inventory deduction
     - Approved design binding
     - Duplicate-order protection
  ===================================================== */

  // Review-only: return monetary values, never the private commit arguments.
  if (bulkPrepare && !bulkCommit) {
    return {
      quantity: totalQuantity, subtotal_minor: cents(subtotal),
      shipping_minor: cents(shipping.delivery_fee), total_minor: cents(plan.total_approved_amount),
      downpayment_minor: cents(plan.required_downpayment), initial_due_minor: cents(plan.amount_due_now),
      balance_due_minor: cents(plan.balance_after_initial_payment),
      payment_enabled: false, actual_payments_enabled: false
    };
  }

  const {

    data: order,

    error: commitError

  } = await supabase.rpc(

    bulkCommit ? "jcn_studio_v2_commit_bulk_v1" : paymentMethod === "COD"
      ? "jcn_studio_v2_commit_cod_v2"
      : "jcn_studio_v2_commit_paypal_v1",

    {

      p_customer_id: customerId,

      p_review_id: reviewId,

      p_version: version,

      p_request_id: requestId,

      p_expected_design: row.design_data,

      p_expected_address: expectedAddress,

      p_payload: payload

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

  return bulkCommit ? verifiedBulkResult(supabase, customerId, order, totalQuantity, requestedTotal) : safeOrder(order);
}


/* =========================================================
   16. EXPORT
========================================================= */

async function createStudioCODOrder(options) {
  return createStudioOrder(options, "COD");
}

async function createStudioPayPalOrder(options) {
  return createStudioOrder(options, "PayPal");
}

async function prepareStudioBulkOrder(options) {
  return createStudioOrder(options, "PayPal", true);
}

// Internal mutation candidate. Never mount this function against the current main database.
async function verifiedBulkResult(supabase, customerId, order, quantity, expectedMinor) {
  const result = safeOrder(order);
  if (cents(result.total_amount) !== expectedMinor) fail("Bulk order confirmation requires reconciliation.", 503);
  const {data, error} = await supabase.rpc("jcn_studio_v2_bulk_read_v1", {p_customer_id:customerId,p_order_id:result.id});
  if (error || !data || data.customer_id !== customerId || data.order_id !== result.id || data.reservation_active !== true || data.cancelled === true || data.refunded === true || typeof data.reconciliation_required !== "boolean") fail("Bulk order confirmation requires reconciliation.", 503);
  const {planSummary} = require("./jcn-studio-v2-bulk-payment");
  const summary = planSummary(data);
  if (summary.quantity !== quantity || summary.total_minor !== expectedMinor) fail("Bulk ledger mismatch. Check My Orders.", 503);
  return {...result, bulk_payment:{...summary,reconciliation_required:data.reconciliation_required===true,payment_enabled:false,actual_payments_enabled:false}};
}
async function commitStudioBulkOrder(options) {
  require("./jcn-studio-v2-bulk-local-gate").assertLocalBulkMutation(options);
  return createStudioOrder(options, "PayPal", true, true);
}
module.exports = {
  createStudioCODOrder,
  createStudioPayPalOrder,
  prepareStudioBulkOrder,
  commitStudioBulkOrder
};
