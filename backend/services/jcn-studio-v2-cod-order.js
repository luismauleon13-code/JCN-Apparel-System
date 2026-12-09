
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

function verifyEnvironment(supabase, env, customerId, localRequest = false) {
  let configuredOrigin, clientOrigin;
  try {
    configuredOrigin = new URL(env.SUPABASE_URL).origin;
    clientOrigin = new URL(supabase.supabaseUrl).origin;
  } catch {
    fail("Checkout database configuration unavailable.", 503);
  }

  if (
    env.NODE_ENV !== "development" ||
    env.VERCEL ||
    env.VERCEL_ENV ||
    env.VERCEL_TARGET_ENV ||
    env.JCN_STUDIO_V2_COD_ENABLED !== "true" ||
    env.JCN_STUDIO_V2_DB_CONFIG_ENABLED !== "true" ||
    configuredOrigin !== clientOrigin
  ) {
    fail("Customized COD checkout is not enabled in this environment.", 503);
  }

  if (configuredOrigin === STAGING_ORIGIN) return;

  const MAIN_ORIGIN = "https://wxnhqntrydzzwzwrqghk.supabase.co";
  const allowed = String(env.JCN_STUDIO_V2_COD_TEST_CUSTOMER_ID || "").trim();
  if (
    configuredOrigin !== MAIN_ORIGIN ||
    env.JCN_STUDIO_V2_REVIEW_ENV !== "normal-local" ||
    env.JCN_STUDIO_V2_NORMAL_LOCAL_ENABLED !== "true" ||
    env.JCN_STUDIO_V2_MAIN_SUPABASE_URL !== MAIN_ORIGIN ||
    env.JCN_STUDIO_V2_MAIN_LOCAL_COD_ENABLED !== "true" ||
    env.JCN_STAGING_LOCAL_ONLY === "true" ||
    localRequest !== true ||
    !UUID.test(allowed) ||
    allowed !== customerId
  ) {
    fail("Customized COD checkout is restricted to the authorized local test customer.", 503);
  }
}


/* =========================================================
   03. EXACT VARIANT SIGNATURE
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

async function createStudioCODOrder({

  supabase,

  customerId,

  body,

  env = process.env,

  localRequest = false

}) {

  verifyEnvironment(supabase, env, customerId, localRequest);


  /* CUSTOMER AUTHENTICATION */

  if (!UUID.test(String(customerId || ""))) {

    fail(
      "Customer authentication required.",
      401
    );
  }


  /* PAYMENT VALIDATION */

  if (body?.payment_method !== "COD") {

    fail(
      "Only Cash on Delivery is supported.",
      400
    );
  }

  const items = body.items;

  const signature =
    itemSignature(items);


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

      existing.payment_method !== "COD" ||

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

    return safeOrder(existing);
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

  if (shipping.total_weight_grams > 3000) {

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

    paymentMethod: "COD"

  });

  if (plan.bulk) {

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

    payment_method: "COD",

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

  const {

    data: order,

    error: commitError

  } = await supabase.rpc(

    "jcn_studio_v2_commit_cod_v2",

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
      "STUDIO COD COMMIT ERROR:",
      commitError.code
    );

    fail(
      "Order creation could not be confirmed. Check My Orders before retrying."
    );
  }

  return safeOrder(order);
}


/* =========================================================
   16. EXPORT
========================================================= */

module.exports = {

  createStudioCODOrder

};
