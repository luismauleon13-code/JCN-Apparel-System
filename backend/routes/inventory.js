
const express = require("express");
const bulkLedger = require("../services/jcn-bulk-cashier-ledger");

const {
    staffPaymentEligible,
    regularPayPalSummary
} = require("../services/unified-order-policy");

/* ==========================================
   JCN APPAREL - INVENTORY ROUTES
========================================== */

module.exports = function createInventoryRouter({
  supabase,
  verifyStaffToken,
  getBulkWorkflowExecution,
  bulkLocalRequest
}) {

  if (
    !supabase ||
    typeof verifyStaffToken !== "function"
  ) {
    throw new Error(
      "Inventory routes require Supabase and authentication middleware."
    );
  }

  const router = express.Router();

  /* ==========================================
     CONSTANTS
  ========================================== */

  const allowedRoles = new Set([
    "inventory_staff",
    "admin"
  ]);

  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const normalize = value => {
    return String(value ?? "")
      .trim()
      .toLowerCase();
  };

  // The read API is scoped to authenticated staff and the selected order IDs.
  async function inventoryBulkMap(req, rows) {
    return bulkLedger.forOrders(supabase, req.inventoryStaff.id, rows);
  }
  function bulkInventoryState(order, bulk) {
    const full = bulk?.pricing_policy === 'bulk-one-peso-full-v1';
    const staged = bulk?.pricing_policy === 'bulk-one-peso-per-stage-v1';
    const initial = bulk?.valid === true && (full || staged) &&
      bulk.deposit_verified === true && bulk.refund_hold === false &&
      bulk.actual_refunded_amount === 0 &&
      (full ? order.payment_status === 'Paid' && bulk.actual_captured_amount === 1 && bulk.provider_remaining_amount === 0 :
       (order.payment_status === 'Partially Paid' && bulk.actual_captured_amount === 1 && bulk.provider_remaining_amount === 1 && !bulk.balance_verified) ||
       (order.payment_status === 'Paid' && bulk.actual_captured_amount === 2 && bulk.provider_remaining_amount === 0 && bulk.balance_verified === true));
    const complete = initial && order.payment_status === 'Paid' && bulk.provider_remaining_amount === 0;
    return {initial:Boolean(initial), complete:Boolean(complete)};
  }
  // Resolve only the saved verifier IDs from this authorized order page.
  async function inventoryVerifierMap(rows) {
    const ids = [...new Set(rows.filter(row => row.cashier_verified_at &&
      uuid.test(String(row.cashier_verified_by || "")))
      .map(row => String(row.cashier_verified_by).toLowerCase()))];
    const result = new Map();
    if (!ids.length) return result;
    try {
      const { data, error } = await supabase.from("admin_users")
        .select("id, full_name, username, role").in("id", ids);
      if (error) throw error;
      for (const account of data || []) {
        const id = String(account.id || "").toLowerCase();
        if (!ids.includes(id)) continue;
        const name = String(account.full_name || "").trim() ||
          String(account.username || "").trim() || null;
        const role = ({ cashier: "Cashier", admin: "Admin",
          inventory_staff: "Inventory Staff", graphic_designer: "Graphic Designer" })[normalize(account.role)] || null;
        result.set(id, { name, role });
      }
    } catch (error) {
      console.warn("INVENTORY VERIFIER LOOKUP FAILED", error.code || "lookup");
    }
    return result;
  }

  const invalid = message => {
    return Object.assign(
      new Error(message),
      { status: 400 }
    );
  };

  /* ==========================================
     ERROR HANDLER
  ========================================== */

  function failure(res, error) {

    if (error.status) {
      return res.status(error.status).json({
        success: false,
        message: error.message
      });
    }

    if (error.code === "P0001") {

      const conflict = /changed|transition/i.test(
        error.message
      );

      return res.status(
        conflict ? 409 : 400
      ).json({
        success: false,
        message: error.message
      });

    }

    console.error(
      "INVENTORY API ERROR:",
      error.code || "",
      error.message
    );

    let message =
      "Unable to load or update inventory. Refresh to check the latest status before retrying.";

    if (
      ["42501", "PGRST301"].includes(error.code)
    ) {

      message =
        "Inventory access is unavailable. Contact your administrator.";

    } else if (
      [
        "42P01",
        "42703",
        "42883",
        "PGRST202",
        "PGRST204",
        "PGRST205"
      ].includes(error.code)
    ) {

      message =
        "Inventory is temporarily unavailable. Contact your administrator.";

    }

    return res.status(500).json({
      success: false,
      message
    });

  }

  /* ==========================================
     ASYNC ROUTE HANDLER
  ========================================== */

  const handle = fn => {

    return async (req, res) => {

      try {
        await fn(req, res);
      } catch (error) {
        failure(res, error);
      }

    };

  };

  /* ==========================================
     PAGINATION
  ========================================== */

  function pagination(req) {

    const raw = req.query.page ?? "1";

    if (
      typeof raw !== "string" ||
      !/^[1-9][0-9]*$/.test(raw)
    ) {
      throw invalid("Invalid page number.");
    }

    const page = Number(raw);

    if (
      !Number.isSafeInteger(page) ||
      page > 1000000
    ) {
      throw invalid("Invalid page number.");
    }

    const limit = 25;

    return {
      page,
      limit,
      from: (page - 1) * limit,
      to: page * limit - 1
    };

  }

  /* ==========================================
     VALIDATE RECORD ID
  ========================================== */

  function recordId(value) {

    if (
      typeof value !== "string" ||
      !uuid.test(value)
    ) {
      throw invalid("Invalid record ID.");
    }

    return value;

  }

  /* ==========================================
     VALIDATE JSON BODY
  ========================================== */

  function objectBody(req) {

    if (
      !req.body ||
      typeof req.body !== "object" ||
      Array.isArray(req.body)
    ) {
      throw invalid("A JSON object is required.");
    }

    return req.body;

  }

  /* ==========================================
     DISABLE API CACHING
  ========================================== */

  router.use((req, res, next) => {

    res.set("Cache-Control", "no-store");

    next();

  });

  /* ==========================================
     VERIFY STAFF TOKEN
  ========================================== */

  router.use(verifyStaffToken);

  /* ==========================================
     VERIFY INVENTORY ROLE
  ========================================== */

  router.use(async (req, res, next) => {

    try {

      if (
        !req.staff ||
        !allowedRoles.has(
          normalize(req.staff.role)
        ) ||
        !uuid.test(
          String(req.staff.id || "")
        )
      ) {

        return res.status(403).json({
          success: false,
          message:
            "Inventory Staff or Admin access is required."
        });

      }

      const {
        data: account,
        error
      } = await supabase
        .from("admin_users")
        .select(
          "id,username,full_name,role,status"
        )
        .eq("id", req.staff.id)
        .maybeSingle();

      if (error) {
        throw error;
      }

      if (!account) {

        return res.status(401).json({
          success: false,
          message:
            "Account no longer exists. Please log in again."
        });

      }

      if (
        !allowedRoles.has(
          normalize(account.role)
        ) ||
        normalize(account.status) !== "active"
      ) {

        return res.status(403).json({
          success: false,
          message:
            "Your account is inactive or unauthorized."
        });

      }

      req.inventoryActor =
        `${account.full_name || account.username || "Staff"} (${account.id})`;

      req.inventoryStaff = account;

      next();

    } catch (error) {

      failure(res, error);

    }

  });

  /* ==========================================
     GET INVENTORY PRODUCTS
  ========================================== */

  router.get(
    "/products",

    handle(async (req, res) => {

      const p = pagination(req);

      const {
        data,
        error,
        count
      } = await supabase
        .from("products")
        .select(
          "id,title,category,sizes,quantity",
          { count: "exact" }
        )
        .order("title", {
          ascending: true
        })
        .order("id", {
          ascending: true
        })
        .range(p.from, p.to);

      if (error) {
        throw error;
      }

      return res.json({
        success: true,
        products: data || [],
        total: count ?? 0,
        page: p.page,
        limit: p.limit
      });

    })
  );

  /* ==========================================
     ADJUST PRODUCT STOCK
  ========================================== */

  router.post(
    "/products/:id/adjust",

    handle(async (req, res) => {

      const id = recordId(req.params.id);

      if (require("../services/jcn-variant-matrix").enabled()) {
        throw invalid("Use Adjust Stock for an approved size and color. Reconcile legacy stock first.");
      }
      const {
        size,
        mode,
        amount,
        expected,
        reason
      } = objectBody(req);

      if (
        typeof size !== "string" ||
        !size.trim() ||
        size.length > 100
      ) {
        throw invalid("Select a valid size.");
      }

      if (
        !["add", "remove", "set"].includes(mode)
      ) {
        throw invalid("Invalid stock movement.");
      }

      if (
        !Number.isInteger(amount) ||
        amount < 0 ||
        amount > 1000000 ||
        (
          mode !== "set" &&
          amount === 0
        )
      ) {

        throw invalid(
          "Quantity must be a valid whole number."
        );

      }

      if (
        !Number.isInteger(expected) ||
        expected < 0 ||
        expected > 2147483647
      ) {

        throw invalid(
          "Invalid current stock. Refresh the page."
        );

      }

      if (
        typeof reason !== "string" ||
        !reason.trim() ||
        reason.trim().length > 300
      ) {

        throw invalid(
          "Enter a reason of 1 to 300 characters."
        );

      }

      const {
        data,
        error
      } = await supabase.rpc(
        "jcn_inventory_adjust",
        {
          p_product_id: id,
          p_size: size,
          p_mode: mode,
          p_amount: amount,
          p_expected: expected,
          p_reason: reason.trim(),
          p_actor: req.inventoryActor
        }
      );

      if (error) {
        throw error;
      }

      return res.json({
        success: true,
        message: "Stock and history saved.",
        adjustment: data
      });

    })
  );

  /* ==========================================
     GET STOCK HISTORY
  ========================================== */

  router.get(
    "/history",

    handle(async (req, res) => {

      const p = pagination(req);

      const {
        data,
        error,
        count
      } = await supabase
        .from("inventory_stock_history")
        .select(
          "id,product_id,product,size,before_qty,change_qty,after_qty,reason,actor,created_at",
          { count: "exact" }
        )
        .order("created_at", {
          ascending: false
          })

        .order("id", {
          ascending: false
          })
        .range(p.from, p.to);

      if (error) {
        throw error;
      }

      return res.json({
        success: true,
        history: data || [],
        total: count ?? 0,
        page: p.page,
        limit: p.limit
      });

    })
  );

  /* =========================================================
   GET INVENTORY ORDERS

   FEATURES:
   - Newest orders first
   - For Preparation
   - Ready to Ship
   - With Tracking Number
   - Cashier verification
   - Payment validation
   - Order pagination
========================================================= */

router.get(
  "/orders",

  handle(async (req, res) => {

    const p = pagination(req);

    const {
      data,
      error,
      count
    } = await supabase

      .from("orders")

      .select(
        [
          "id",
          "order_number",
          "customer_name",
          "customer_phone",
          "shipping_address",
          "payment_method",
          "payment_status",
          "subtotal",
          "delivery_fee",
          "total_amount",
          "paypal_pricing_policy",
          "paypal_discount_minor",
          "paypal_payable_minor",
          "checkout_request_id",
          "paypal_started_at",
          "paypal_capture_started_at",
          "paypal_environment",
          "paypal_amount_minor",
          "paypal_order_id",
          "paypal_capture_id",
          "paypal_verified_at",
          "paypal_refund_id",
          "stock_reserved_at",
          "status",
          "tracking_number",
          "courier",
          "inventory_items",
          "inventory_preparation",
          "inventory_revision",
          "inventory_prepared_by",
          "inventory_prepared_at",
          "cashier_verified_at",
          "cashier_verified_by",
          "cashier_released_at",
          "created_at"
        ].join(","),

        {
          count: "exact"
        }
      )


      /* ========================================
         INCLUDE ACTIVE ORDERS
      ========================================= */

      .in("status", [
        "Pending",
        "Preparing",
        "Processing",
        "To Ship",
        "To Receive"
      ])


      /* ========================================
         CASHIER VERIFICATION REQUIRED
      ========================================= */

      .not(
        "cashier_verified_at",
        "is",
        null
      )


      /* ========================================
         EXCLUDE RELEASED ORDERS
      ========================================= */

      .is(
        "cashier_released_at",
        null
      )


      /* ========================================
         PAYMENT AND ORDER ELIGIBILITY

         COD: No advance payment required
         PayPal: Paid only
         To Receive: Must have tracking
      ========================================= */

      .or(
        "and(status.in.(Pending,Preparing,Processing,To Ship),or(payment_method.eq.COD,and(payment_method.eq.PayPal,payment_status.in.(Paid,Partially Paid)))),and(status.eq.To Receive,tracking_number.not.is.null,or(payment_method.eq.COD,and(payment_method.eq.PayPal,payment_status.ilike.Paid)))"
      )


      /* ========================================
         NEWEST ORDERS FIRST
      ========================================= */

      .order("created_at", {
        ascending: false,
        nullsFirst: false
      })


      /* ========================================
         STABLE SECONDARY SORTING
      ========================================= */

      .order("id", {
        ascending: true
      })


      /* ========================================
         PAGINATION
      ========================================= */

      .range(
        p.from,
        p.to
      );


    /* ==========================================
       HANDLE DATABASE ERROR
    ========================================== */

    if (error) {
      throw error;
    }


    /* ==========================================
       FORMAT INVENTORY ORDER DETAILS
    ========================================== */

    const verifiers = await inventoryVerifierMap(data || []);
    const bulkRows = await inventoryBulkMap(req, data || []);
    const orders = (data || []).map(order => {
      const verifier = order.cashier_verified_at
        ? verifiers.get(String(order.cashier_verified_by || "").toLowerCase())
        : null;


      /* ----------------------------------------
         PREPARATION STATUS
      ---------------------------------------- */

      const preparationStatus = String(
        order.inventory_preparation || "Queued"
      ).trim();

      const normalizedPreparation =
        normalize(preparationStatus);


      /* ----------------------------------------
         ORDER STATUS
      ---------------------------------------- */

      const orderStatus =
        normalize(order.status);


      /* ----------------------------------------
         PAYMENT INFORMATION
      ---------------------------------------- */

      const paymentMethod =
        normalize(order.payment_method);

      const paymentStatus =
        normalize(order.payment_status);


      /* ----------------------------------------
         CASHIER VERIFICATION
      ---------------------------------------- */

      const cashierVerified = Boolean(
        order.cashier_verified_at
      );

      const cashierReleased = Boolean(
        order.cashier_released_at
      );


      /* ----------------------------------------
         PAYMENT ELIGIBILITY
      ---------------------------------------- */

      const bulk = bulkLedger.project(order, bulkRows);
      const bulkState = bulk ? bulkInventoryState(order, bulk) : null;
      const bulkAllowed = bulk && typeof bulkLocalRequest === 'function' && bulkLocalRequest(req);
      const paymentEligible = bulk ? Boolean(bulkAllowed && bulkState.initial) : staffPaymentEligible(order);


      /* ========================================
         INVENTORY PREPARATION STATES
      ========================================= */

      const isQueued =
        normalizedPreparation === "queued";

      const isPreparing =
        normalizedPreparation === "preparing";

      const isReady = [
        "ready",
        "ready to ship",
        "prepared"
      ].includes(normalizedPreparation);


      /* ========================================
         CHECK EXISTING TRACKING NUMBER
      ========================================= */

      const trackingNumber = String(
        order.tracking_number ?? ""
      ).trim();

      const hasTracking = Boolean(
        trackingNumber
      );


      /* ========================================
         ORDER CATEGORY

         preparation:
           Queued or Preparing

         ready:
           Prepared without tracking

         tracking:
           With registered tracking number
      ========================================= */

      let category = "preparation";

      if (hasTracking) {

        category = "tracking";

      } else if (isReady) {

        category = "ready";

      }


      /* ========================================
         INVENTORY ITEMS
      ========================================= */

      let items = order.inventory_items;


      /* PARSE SAVED JSON ITEMS */

      if (typeof items === "string") {

        try {

          items = JSON.parse(items);

        } catch {

          items = [];

        }

      }


      /* VALIDATE ITEMS ARRAY */

      if (!Array.isArray(items)) {

        items = [];

      }


      const hasItems =

        items.length > 0 &&

        items.length <= 200;


      /* ========================================
         START PREPARATION ELIGIBILITY
      ========================================= */

      const canStartPreparation =

        cashierVerified &&

        !cashierReleased &&

        paymentEligible &&

        hasItems &&

        isQueued &&

        [
          "pending",
          "preparing",
          "processing"
        ].includes(orderStatus);


      /* ========================================
         MARK READY TO SHIP ELIGIBILITY
      ========================================= */

      const canMarkReady =

        cashierVerified &&

        !cashierReleased &&

        paymentEligible &&

        (!bulk || bulkState.complete) &&

        hasItems &&

        isPreparing &&

        [
          "preparing",
          "processing"
        ].includes(orderStatus);


      /* ========================================
         J&T TRACKING ELIGIBILITY
      ========================================= */

      const isReadyForTracking =

        isReady &&

        orderStatus !== "to receive" &&

        (!bulk || (bulkState.complete && require('../services/jcn-bulk-logistics.cjs').enabled())) &&

        cashierVerified &&

        paymentEligible &&

        !cashierReleased;


      /* ========================================
         CUSTOMER SHIPPING ADDRESS
      ========================================= */

      const shippingAddress = String(
        order.shipping_address ?? ""
      ).trim();


      /* ========================================
         RETURN FORMATTED ORDER
      ========================================= */

      return {

        ...order,

        order_number:
          order.order_number || String(order.id),

        shipping_address:
          shippingAddress || null,

        inventory_items:
          items,

        inventory_preparation:
          preparationStatus,

        cashier_verified:
          cashierVerified,

        cashier_verified_name: verifier?.name ?? null,
        cashier_verified_role: verifier?.role ?? null,

        regular_paypal: bulk ? null : regularPayPalSummary(order),
        bulk_payment: bulk ? {valid: bulk.valid, payment_option: bulk.payment_option,
          original_amount: bulk.original_amount, original_initial_amount: bulk.original_initial_amount,
          original_balance_amount: bulk.original_balance_amount, actual_captured_amount: bulk.actual_captured_amount,
          provider_remaining_amount: bulk.provider_remaining_amount, refund_hold: bulk.refund_hold,
          initial_verified: bulkState.initial, fully_verified: bulkState.complete} : null,

        staff_payment_eligible: paymentEligible,

        payment_eligible:
          paymentEligible,

        can_start_preparation:
          canStartPreparation,

        can_mark_ready:
          canMarkReady,

        is_ready_for_tracking:
          isReadyForTracking,

        has_tracking:
          hasTracking,

        category

      };

    });


    /* ==========================================
       RETURN INVENTORY ORDER LIST
    ========================================== */

    return res.json({

      success: true,

      orders,

      total: count ?? 0,

      page: p.page,

      limit: p.limit

    });

  })
);


/* ==========================================
   START / COMPLETE ORDER PREPARATION
========================================== */

router.patch(
  "/orders/:id/preparation",

  handle(async (req, res) => {

    const id = recordId(req.params.id);

    const {
      action,
      revision,
      checked
    } = objectBody(req);

    /* ----------------------------------
       VALIDATE ACTION
    ---------------------------------- */

    if (
      !["start", "ready"].includes(action)
    ) {

      throw invalid(
        "Invalid preparation action."
      );

    }

    /* ----------------------------------
       VALIDATE REVISION
    ---------------------------------- */

    if (
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision >= 2147483647
    ) {

      throw invalid(
        "Invalid order revision. Refresh this page."
      );

    }

    /* ----------------------------------
       VALIDATE CHECKLIST
    ---------------------------------- */

    if (

      !Array.isArray(checked) ||

      checked.length > 200 ||

      checked.some(
        index =>
          !Number.isInteger(index) ||
          index < 0 ||
          index >= 200
      ) ||

      new Set(checked).size !== checked.length

    ) {

      throw invalid(
        "Send a valid item checklist."
      );

    }

    /* ----------------------------------
       READY ACTION REQUIRES CHECKED ITEMS
    ---------------------------------- */

    if (
      action === "ready" &&
      checked.length === 0
    ) {

      throw invalid(
        "Check all ordered items before completing preparation."
      );

    }

    /* ==========================================
       GET CURRENT ORDER DETAILS
    ========================================== */

    const {
      data: order,
      error: orderError
    } = await supabase

      .from("orders")

      .select(
        [
          "id",
          "status",
          "payment_method",
          "payment_status",
          "subtotal",
          "delivery_fee",
          "total_amount",
          "paypal_pricing_policy",
          "paypal_discount_minor",
          "paypal_payable_minor",
          "checkout_request_id",
          "paypal_started_at",
          "paypal_capture_started_at",
          "paypal_environment",
          "paypal_amount_minor",
          "paypal_order_id",
          "paypal_capture_id",
          "paypal_verified_at",
          "paypal_refund_id",
          "stock_reserved_at",
          "cashier_verified_at",
          "cashier_released_at",
          "inventory_preparation",
          "inventory_revision",
          "inventory_items",
          "inventory_prepared_at"
        ].join(",")
      )

      .eq("id", id)

      .maybeSingle();

    if (orderError) {
      throw orderError;
    }

    if (!order) {

      throw invalid(
        "Order not found."
      );

    }

    /* ----------------------------------
       CASHIER VERIFICATION REQUIRED
    ---------------------------------- */

    if (!order.cashier_verified_at) {

      throw invalid(
        "This order must be verified by the cashier first."
      );

    }

    /* ----------------------------------
       BLOCK RELEASED ORDERS
    ---------------------------------- */

    if (order.cashier_released_at) {

      throw invalid(
        "This order has already been released."
      );

    }

    /* ----------------------------------
       NORMALIZE CURRENT STATUS
    ---------------------------------- */

    const orderStatus = String(
      order.status || ""
    ).trim().toLowerCase();

    const preparationStatus = String(
      order.inventory_preparation || "Queued"
    ).trim().toLowerCase();

    const paymentMethod = String(
      order.payment_method || ""
    ).trim().toLowerCase();

    const paymentStatus = String(
      order.payment_status || ""
    ).trim().toLowerCase();

    /* ----------------------------------
       PAYMENT ELIGIBILITY
    ---------------------------------- */

    const bulk = bulkLedger.project(order, await inventoryBulkMap(req,[order]));
    if (bulk) {
      const state = bulkInventoryState(order, bulk);
      if (typeof bulkLocalRequest !== 'function' || !bulkLocalRequest(req) || !state.initial || (action==='ready' && !state.complete)) {
        return res.status(409).json({success:false,message:'Verified bulk payment and authorized staff workflow are required. Refresh the order.'});
      }
      const service = typeof getBulkWorkflowExecution === 'function' ? getBulkWorkflowExecution() : null;
      if (service?.mode !== 'full' || typeof service.staff !== 'function') return res.status(503).json({success:false,message:'Bulk inventory workflow unavailable.'});
      if (action==='start' && checked.length!==0) throw invalid('Start requires an empty checklist.');
      try {
        const input={orderId:id,revision,...(action==='ready'?{checked}:{})};
        const actor={id:req.inventoryStaff.id,role:normalize(req.inventoryStaff.role),status:normalize(req.inventoryStaff.status)};
        const result=await service.staff(action,actor,input);
        return res.json({success:true,message:action==='ready'?'Order is ready for shipment.':'Order preparation started.',preparation:result.inventory_preparation});
      } catch { return res.status(409).json({success:false,message:'Bulk preparation outcome requires refresh. Do not repeat until the order is reloaded.'}); }
    }
    const paymentEligible = staffPaymentEligible(order);

    if (!paymentEligible) {

      throw invalid(
        "Payment confirmation is required."
      );

    }

    /* ----------------------------------
       VALIDATE CURRENT REVISION
    ---------------------------------- */

    if (
      revision !== order.inventory_revision
    ) {

      throw invalid(
        "Order changed. Please refresh this page."
      );

    }

    /* ----------------------------------
       GET SAVED INVENTORY ITEMS
    ---------------------------------- */

    let items = order.inventory_items;

    if (typeof items === "string") {

      try {
        items = JSON.parse(items);
      } catch {
        items = [];
      }

    }

    if (
      !Array.isArray(items) ||
      items.length === 0 ||
      items.length > 200
    ) {

      throw invalid(
        "Valid saved inventory items are required."
      );

    }

    /* ==========================================
       START PREPARATION VALIDATION
    ========================================== */

    if (action === "start") {

      if (
        ![
          "pending",
          "preparing",
          "processing"
        ].includes(orderStatus)
      ) {

        throw invalid(
          "This order cannot enter preparation."
        );

      }

      if (
        preparationStatus !== "queued" ||
        order.inventory_prepared_at
      ) {

        throw invalid(
          "This order is not queued for preparation."
        );

      }

    }

    /* ==========================================
       MARK READY VALIDATION
    ========================================== */

    if (action === "ready") {

      if (
        ![
          "preparing",
          "processing"
        ].includes(orderStatus)
      ) {

        throw invalid(
          "Start preparation before marking this order ready."
        );

      }

      if (
        preparationStatus !== "preparing" ||
        order.inventory_prepared_at
      ) {

        throw invalid(
          "This order is not currently being prepared."
        );

      }

      const checkedItems =
        new Set(checked);

      const allItemsChecked =

        checkedItems.size === items.length &&

        items.every(
          (_, index) =>
            checkedItems.has(index)
        );

      if (!allItemsChecked) {

        throw invalid(
          "All ordered items must be checked."
        );

      }

    }

    /* ==========================================
       SAVE PREPARATION USING SUPABASE RPC

       The RPC must enforce these validations
       and update both statuses atomically.
    ========================================== */

    const {
      data,
      error
    } = await supabase.rpc(

      "jcn_inventory_prepare",

      {

        p_order_id: id,

        p_action: action,

        p_revision: revision,

        p_checked: checked,

        p_actor: req.inventoryActor

      }

    );

    if (error) {
      throw error;
    }

    /* ----------------------------------
       RETURN SUCCESS
    ---------------------------------- */

    return res.json({

      success: true,

      message:

        action === "ready"

          ? "Order is ready for shipment."

          : "Order preparation started.",

      preparation:
        data?.preparation

    });

  })
);

  /* ==========================================
     UNKNOWN INVENTORY ENDPOINT
  ========================================== */

  router.use((req, res) => {

    return res.status(404).json({
      success: false,
      message: "Inventory endpoint not found."
    });

  });

  /* ==========================================
     EXPORT INVENTORY ROUTER
  ========================================== */

  return router;

};
