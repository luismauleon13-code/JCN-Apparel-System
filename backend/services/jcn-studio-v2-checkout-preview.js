
"use strict";

const {
  buildApprovedItems
} = require("./jcn-studio-v2-approved-items");

const {
  isCustomized,
  cents,
  paymentPlan,
  OrderPolicyError
} = require("./unified-order-policy");

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const reject = (message, status = 409) => {
  throw new OrderPolicyError(message, status);
};


/* =========================================================
   VERIFIED UNIFIED CHECKOUT PREVIEW
========================================================= */

async function buildCheckoutPreview({
  supabase,
  customerId,
  items,
  calculateVerifiedOrder,
  createShippingQuote,
  env = process.env
}) {

  /* CUSTOMER VALIDATION */

  if (!UUID.test(String(customerId || ""))) {
    reject(
      "Customer authentication required.",
      401
    );
  }

  if (
    !Array.isArray(items) ||
    !items.length ||
    items.length > 200
  ) {
    reject("Select valid checkout items.", 400);
  }


  /* SEPARATE REGULAR AND CUSTOMIZED PRODUCTS */

  const regular = [];

  const groups = new Map();

  for (const item of items) {

    if (
      !item ||
      typeof item !== "object" ||
      Array.isArray(item)
    ) {
      reject("Invalid checkout item.", 400);
    }

    if (!isCustomized(item)) {

      regular.push(item);

      continue;
    }

    const id =
      item.approved_design_id;

    const version =
      Number(item.approved_design_version);

    if (
      item.source !== "studio-v2" ||
      item.is_customized !== true ||
      !UUID.test(String(id || "")) ||
      item.custom_design_request_id !== id ||
      !Number.isSafeInteger(version) ||
      version < 1
    ) {

      reject(
        "A valid approved design reference is required."
      );
    }

    if (!groups.has(id)) {

      groups.set(id, {
        version,
        items: []
      });
    }

    const group = groups.get(id);

    if (group.version !== version) {

      reject("Conflicting design versions.");
    }

    group.items.push(item);
  }

  if (!groups.size) {

    reject(
      "No Studio V2 design selected.",
      400
    );
  }

  const verified = [];


  /* =====================================================
     VERIFY APPROVED CUSTOMIZED DESIGNS
  ===================================================== */

  for (const [id, group] of groups) {

    const { data: row, error } =
      await supabase

        .from("graphic_design_requests")

        .select("*")

        .eq("id", id)

        .eq("user_id", customerId)

        .maybeSingle();

    if (error) {

      reject(
        "Design verification unavailable.",
        503
      );
    }

    if (
      !row ||
      row.id !== id ||
      row.user_id !== customerId
    ) {

      reject("Design not found.", 404);
    }

    if (row.order_id) {

      reject(
        "This design is already linked to an order."
      );
    }


    /* REVALIDATE APPROVAL AND CURRENT PRICE */

    const expected = await buildApprovedItems({

      row,

      customerId,

      version: group.version,

      snapshotHash:
        row.design_data?.production?.sha256,

      supabase,

      env

    });


    /* ALL APPROVED VARIANTS MUST BE INCLUDED */

    if (
      !Array.isArray(expected) ||
      expected.length !== group.items.length
    ) {

      reject(
        "Select all variants of the approved design together."
      );
    }

    const seen = new Set();

    for (const item of group.items) {

      const match = expected.find(
        v => v.cartKey === item.cartKey
      );

      if (
        !match ||
        seen.has(item.cartKey) ||
        match.product_id !== item.product_id ||
        match.size !== item.size ||
        match.color !== item.color ||
        match.quantity !== Number(item.quantity)
      ) {

        reject(
          "Cart does not match the approved design."
        );
      }

      seen.add(item.cartKey);
    }

    verified.push(...expected);
  }


  /* =====================================================
     VERIFY REGULAR PRODUCTS

     Reuse the existing regular order-pricing service.
  ===================================================== */

  if (regular.length) {

    const result =
      await calculateVerifiedOrder({

        customerId,

        items: regular

      });

    verified.push(...result.items);
  }


  /* =====================================================
     COMBINED SHIPPING AND STOCK VALIDATION
  ===================================================== */

  const shipping =
    await createShippingQuote({

      supabase,

      customerId,

      items: verified

    });


  /* =====================================================
     SERVER-VERIFIED SUBTOTAL
  ===================================================== */

  const subtotal = verified.reduce(

    (sum, item) =>

      sum +

      cents(
        item.price,
        "Verified price",
        false
      ) * item.quantity,

    0

  );

  if (!Number.isSafeInteger(subtotal)) {

    reject("Invalid order subtotal.", 400);
  }


  /* =====================================================
     PAYMENT POLICY

     1-9 CUSTOM PIECES:
     COD or full PayPal payment.

     10 OR MORE CUSTOM PIECES:
     Online downpayment required.
  ===================================================== */

  const paypal = paymentPlan({

    items: verified,

    deliveryFee: shipping.delivery_fee,

    paymentMethod: "PayPal"

  });

  const cod = paypal.bulk

    ? null

    : paymentPlan({

        items: verified,

        deliveryFee: shipping.delivery_fee,

        paymentMethod: "COD"

      });


  /* =====================================================
     SAFE RESPONSE

     Never expose private production snapshots,
     artwork paths or approval signatures.
  ===================================================== */

  const safeItems = verified.map(item => ({

    product_id: item.product_id,

    title: item.title,

    size: item.size,

    color: item.color,

    quantity: item.quantity,

    price: item.price,

    ...(
      item.source === "studio-v2"

        ? {

            source: "studio-v2",

            is_customized: true,

            approved_design_id:
              item.approved_design_id,

            approved_design_version:
              item.approved_design_version,

            prints:
              item.print_specifications.map(p => ({

                zone: p.zone,

                format: p.format

              }))

          }

        : {}
    )

  }));


  /* =====================================================
     RETURN VERIFIED CHECKOUT PREVIEW
  ===================================================== */

  return {

    items: safeItems,

    subtotal: subtotal / 100,

    total_amount:
      paypal.total_approved_amount,

    shipping,

    bulk: paypal.bulk,

    payment_options: {

      COD: cod,

      PayPal: paypal

    },

    checkout_ready: false

  };
}

module.exports = {
  buildCheckoutPreview
};
