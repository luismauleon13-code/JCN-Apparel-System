
/* ==========================================================
   JCN APPAREL PRINTING SERVICES
   GRAPHIC DESIGNER ROUTES
   WITH CENTRALIZED NOTIFICATION INTEGRATION
========================================================== */

const crypto = require("crypto");
const {prepareStudioReview, verifyApproval} = require('../services/jcn-studio-v2-approval');
const {checkStagingEnvironment} = require('../services/jcn-studio-v2-review-wiring');
const {makeQuote} = require('../services/jcn-studio-v2-pricing');
const {safeDesignerResponse} = require('../services/jcn-studio-v2-designer-response');

module.exports = function registerGraphicDesignerRoutes({
  app,
  supabase,
  verifyStaffToken,
  allowRoles,
  verifyCustomerToken,
  notificationService,
  env = process.env
}) {

  /* =====================================================
     01. VALIDATE REQUIRED SERVICES
  ===================================================== */

  if (
    typeof verifyStaffToken !== "function" ||
    typeof allowRoles !== "function" ||
    typeof verifyCustomerToken !== "function"
  ) {
    throw new Error(
      "Graphic Designer requires staff and customer authentication middleware."
    );
  }

  if (
    !notificationService ||
    typeof notificationService.notifyCustomer !== "function" ||
    typeof notificationService.notifyStaffByRole !== "function"
  ) {
    throw new Error(
      "Graphic Designer requires the notification service."
    );
  }


  /* =====================================================
     02. NOTIFICATION CONFIGURATION
  ===================================================== */

  const NOTIFICATION_URL =
    "/customer/html/customer-notifications.html";


  /* =====================================================
     03. CUSTOMER DESIGN NOTIFICATION
  ===================================================== */

  async function notifyDesignCustomer(
    row,
    eventType,
    title,
    message,
    status = "info"
  ) {

    if (env.JCN_STUDIO_V2_REVIEW_ENV === 'main-local') return;

    if (!row.user_id) return;

    return notificationService.safely(async () => {

      const result = await notificationService.notifyCustomer(

        row.user_id,

        {
          category: "design",

          eventType,

          title,

          message,

          status,

          referenceId: row.id,

          referenceType: "graphic_design_request",

          version: String(row.revision ?? 0),

          actionUrl: NOTIFICATION_URL,

          actionLabel: "View Notifications",

          sendEmail: true
        }
      );

      // Deliver the finalized design email immediately.
      // Existing event keys prevent duplicate notifications.
      if (
        eventType === "design_finalized" &&
        result?.notification?.id &&
        result?.emailQueued === true
      ) {
        try {
          const { data: queued, error: queueError } =
            await supabase
              .from("jcn_email_queue")
              .select("id, status")
              .eq(
                "notification_id",
                result.notification.id
              )
              .maybeSingle();

          if (queueError) throw queueError;

          if (queued?.status === "pending") {

            const delivery =
              await notificationService.processEmail(
                queued.id
              );

            console.log(
              "DESIGN APPROVAL EMAIL:",
              delivery?.sent === true
                ? "SENT"
                : "NOT SENT - CHECK QUEUE"
            );

          } else if (queued?.status === "sent") {

            console.log(
              "DESIGN APPROVAL EMAIL: ALREADY SENT"
            );
          }

        } catch (error) {

          console.error(
            "DESIGN APPROVAL EMAIL ERROR:",
            error.message
          );
        }
      }

      return result;
    });
  }


  /* =====================================================
     04. DESIGN SUBMITTED NOTIFICATION

     Recipients:
     - Customer
     - Active Graphic Designers
  ===================================================== */

  async function notifyDesignSubmitted(row) {

    if (env.JCN_STUDIO_V2_REVIEW_ENV === 'main-local') return;

    /* NOTIFY CUSTOMER */

    await notifyDesignCustomer(

      row,

      "design_submitted",

      "Design submitted",

      "Your customized apparel design has been submitted for review."
    );


    /* NOTIFY GRAPHIC DESIGNERS */

    await notificationService.safely(async () => {

      const results =
        await notificationService.notifyStaffByRole(

          "graphic_designer",

          {
            category: "design",

            eventType: "design_review_requested",

            title: "New design for review",

            message:
              "A customer has submitted a new customized apparel design for review.",

            referenceId: row.id,

            referenceType: "graphic_design_request",

            version: String(row.revision ?? 0),

            sendEmail: true
          }
        );

      if (
        results.some(
          result => !result.success
        )
      ) {

        console.error(
          "Some designer notifications failed for request:",
          row.id
        );
      }
    });
  }


  /* =====================================================
     05. DESIGN REVIEW NOTIFICATIONS
  ===================================================== */

  async function notifyDesignReview(previous, row) {

    if (row.design_data?.review_decision === 'Rejected' &&
        (previous.design_data?.review_decision !== 'Rejected' || previous.designer_notes !== row.designer_notes)) {
      return notifyDesignCustomer(row,'design_rejected','Design rejected',
        'Your design was rejected. Designer notes: ' + row.designer_notes,'warning');
    }


    /* ===============================================
       DESIGN UNDER REVIEW
    =============================================== */

    if (
      row.status === "In Review" &&
      previous.status !== row.status
    ) {

      await notifyDesignCustomer(

        row,

        "design_under_review",

        "Design under review",

        "Our graphic designer is reviewing your customized apparel design."
      );


    /* ===============================================
       REVISION REQUESTED
    =============================================== */

    } else if (

      row.status === "Revision Requested" &&

      (
        previous.status !== row.status ||

        previous.designer_notes !== row.designer_notes
      )

    ) {

      await notifyDesignCustomer(

        row,

        "design_revision_requested",

        "Design revision requested",

        "Our graphic designer has requested changes to your design. Instructions:\n" +
        row.designer_notes,

        "warning"
      );


    /* ===============================================
       DESIGN FINALIZED
    =============================================== */

    } else if (

      row.status === "Finalized" &&

      previous.status !== row.status

    ) {

      await notifyDesignCustomer(

        row,

        "design_finalized",

        "Design finalized",

        "Your customized apparel design has been finalized by our graphic designer. Check your JCN account for updates.",

        "success"
      );
    }
  }


  /* =====================================================
     06. DATABASE CONFIGURATION
  ===================================================== */

  const TABLE = "graphic_design_requests";

  const BUCKET = "jcn-design-previews";


  /* =====================================================
     07. ALLOWED DESIGN STATUSES
  ===================================================== */

  const STATUSES = [

    "Submitted",

    "In Review",

    "Revision Requested",

    "Finalized"
  ];


  
/* =====================================================
   08. GRAPHIC DESIGNER AND ADMIN AUTHORIZATION
===================================================== */

const staffAuth = [

  verifyStaffToken,

  allowRoles("graphic_designer", "admin")

];



  /* =====================================================
     09. UUID VALIDATION
  ===================================================== */

  function validUUID(id) {

    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(

      String(id || "")
    );
  }


  /* =====================================================
     10. ERROR RESPONSE
  ===================================================== */

  function fail(res, status, message) {

    return res.status(status).json({

      success: false,

      message
    });
  }


  /* =====================================================
     11. SERVER ERROR HANDLER
  ===================================================== */

  function serverError(res, error) {

    if (error.status || error.statusCode) return fail(res, error.status || error.statusCode, error.message);

    console.error(

      "DESIGNER ERROR:",

      error
    );

    return fail(

      res,

      500,

      "Graphic Designer request failed. Check server logs."
    );
  }


  /* =====================================================
     12. GENERATE SECURE SIGNED IMAGE URL
  ===================================================== */

  async function signedUrl(path) {

    if (!path) return null;

    const { data, error } = await supabase

      .storage

      .from(BUCKET)

      .createSignedUrl(path, 3600);

    if (error) throw error;

    return data.signedUrl;
  }


  /* =====================================================
     13. ATTACH SIGNED IMAGE URLS
  ===================================================== */

  async function withUrls(row) {

    if (!row) return null;

    if (row.design_data?.source === 'studio-v2') {
      // Validate identity and owner-scoped artwork paths before signing anything.
      safeDesignerResponse(row);
      const data = row.design_data;
      let quote = null;
      try { quote = await makeQuote({supabase,env,input:data}); } catch { /* Missing rates/stock never authorize a purchase. */ }
      const assets = data.production?.assets || [];
      const proofs = [];
      const seen = new Set();
      if (!Array.isArray(assets) || assets.length > 8 || (assets.length && assets.length !== data.artwork_paths.length)) {
        throw new Error('Invalid Studio proof manifest.');
      }
      for (let i = 0; i < assets.length; i++) {
        const path = data.artwork_paths?.[i];
        if (!['proof-front','proof-back'].includes(assets[i]?.id)) continue;
        if (seen.has(assets[i].id)) throw new Error('Duplicate Studio proof side.');
        seen.add(assets[i].id);
        const origin = new URL(env.SUPABASE_URL);
        if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
          throw new Error('Invalid private proof origin.');
        }
        const result = await supabase.storage.from(BUCKET).createSignedUrl(path, 300);
        if (result.error) throw new Error('Private proof signing unavailable.');
        const url = new URL(result.data?.signedUrl);
        if (url.origin !== origin.origin || url.username || url.password || url.hash ||
            decodeURIComponent(url.pathname) !== `/storage/v1/object/sign/${BUCKET}/${path}` ||
            !url.searchParams.get('token')) throw new Error('Invalid signed proof URL.');
        proofs.push({side:assets[i].id.slice(6),url:url.href});
      }
      return safeDesignerResponse(row, {quote,proofs});
    }

    return {

      ...row,

      studio_review: null,

      logo_url:

        await signedUrl(row.logo_path),

      customer_preview_url:

        await signedUrl(row.customer_preview_path),

      designer_preview_url:

        await signedUrl(row.designer_preview_path)
    };
  }


  /* =====================================================
     14. GET DESIGN REQUEST
  ===================================================== */

  async function getRequest(id) {

    const { data, error } = await supabase

      .from(TABLE)

      .select("*")

      .eq("id", id)

      .maybeSingle();

    if (error) throw error;

    return data;
  }


  /* =====================================================
     15. CUSTOMER: SUBMIT CUSTOMIZATION DESIGN
  ===================================================== */

  app.post(

    "/api/customer/design-requests",

    verifyCustomerToken,

    async (req, res) => {

      try {


        /* =============================================
           AUTHENTICATED CUSTOMER ACCOUNT
        ============================================= */

        const authUser =

          req.customer ||

          req.user ||

          req.auth;

        const userId =

          authUser?.id ||

          authUser?.user_id ||

          authUser?.sub;


        /* =============================================
           VALIDATE CUSTOMER ID
        ============================================= */

        if (!validUUID(userId)) {

          return fail(

            res,

            401,

            "Valid customer authentication required."
          );
        }


        /* =============================================
           GET CUSTOMIZATION DATA
        ============================================= */

        const {

          apparel_type,

          apparel_size,

          apparel_color,

          design_text,

          design_notes,

          design_data

        } = req.body;


        /* =============================================
           REQUIRED APPAREL INFORMATION
        ============================================= */

        if (

          ![
            apparel_type,
            apparel_size,
            apparel_color
          ].every(

            value =>

              typeof value === "string" &&

              value.trim()
          )

        ) {

          return fail(

            res,

            400,

            "Apparel, size and color are required."
          );
        }


        /* =============================================
           VALIDATE DESIGN DATA
        ============================================= */

        if (

          !design_data ||

          typeof design_data !== "object" ||

          Array.isArray(design_data)

        ) {

          return fail(

            res,

            400,

            "Valid customization design data is required."
          );
        }


        /* =============================================
           PREPARE DESIGN REQUEST

           Customer identity comes from the verified
           authenticated account.
        ============================================= */

        if (design_data.source === 'studio-v2' || design_data.production || design_data.studio_approval) {
          return fail(res, 409, 'Use Studio V2 to submit a verified design snapshot.');
        }

        const payload = {

          user_id: userId,

          customer_name:

            authUser.full_name ||

            authUser.username ||

            "Customer",

          customer_email:

            authUser.email || null,

          apparel_type:

            apparel_type.trim(),

          apparel_size:

            apparel_size.trim(),

          apparel_color:

            apparel_color.trim(),

          design_text:

            design_text || "",

          design_notes:

            design_notes || "",

          design_data,

          status: "Submitted"
        };


        /* =============================================
           SAVE DESIGN TO DATABASE
        ============================================= */

        const { data, error } = await supabase

          .from(TABLE)

          .insert(payload)

          .select("*")

          .single();

        if (error) throw error;


        /* =============================================
           AUTOMATIC NOTIFICATION

           Customer receives confirmation.
           Graphic Designer receives review request.
        ============================================= */

        await notifyDesignSubmitted(data);


        /* =============================================
           SUCCESS RESPONSE
        ============================================= */

        return res.status(201).json({

          success: true,

          message:

            "Design submitted for review.",

          request: data
        });

      } catch (error) {

        return serverError(res, error);
      }
    }
  );


  /* =====================================================
     CUSTOMER: APPROVED DESIGN CART ARTWORK

     - Customer-owned design only
     - Exact approved revision
     - Private signed artwork URLs
     - No payment or order creation
  ===================================================== */

  app.get(
    '/api/customer/studio-v2/reviews/:reviewId/cart-artwork',

    verifyCustomerToken,

    async (req, res) => {

      res.set('Cache-Control', 'no-store');

      try {

        const customerId =
          String(req.customer?.id || '');

        const reviewId =
          String(req.params.reviewId || '');

        const versionText =
          String(req.query.version || '');

        const version = Number(versionText);

        /* VERIFY CUSTOMER */

        if (!validUUID(customerId)) {

          return fail(
            res,
            401,
            'Customer authentication required.'
          );
        }

        /* VERIFY DESIGN REFERENCE */

        if (
          !validUUID(reviewId) ||
          !/^[1-9][0-9]*$/.test(versionText) ||
          !Number.isSafeInteger(version)
        ) {

          return fail(
            res,
            400,
            'Invalid design reference.'
          );
        }

        /* CUSTOMER OWNERSHIP */

        const { data: row, error } =
          await supabase
            .from(TABLE)
            .select('*')
            .eq('id', reviewId)
            .eq('user_id', customerId)
            .maybeSingle();

        if (error) {

          return fail(
            res,
            503,
            'Design verification unavailable.'
          );
        }

        if (
          !row ||
          row.user_id !== customerId ||
          row.id !== reviewId
        ) {

          return fail(
            res,
            404,
            'Design not found.'
          );
        }

        /* VERIFY EXACT APPROVED REVISION */

        if (
          row.design_data?.source !== 'studio-v2' ||
          row.revision !== version ||
          !verifyApproval(row, env)
        ) {

          return fail(
            res,
            409,
            'This exact design version is not approved.'
          );
        }

        /* REUSE EXISTING SECURE PROOF SIGNING */

        const detail = await withUrls(row);

        const studio = detail.studio_review;

        if (
          !studio ||
          !Array.isArray(studio.proofs) ||
          studio.proofs.length !== 2 ||
          !['front', 'back'].every(
            side => studio.proofs.some(
              p => p.side === side
            )
          )
        ) {

          return fail(
            res,
            503,
            'Submitted artwork unavailable.'
          );
        }

        /* SAFE CUSTOMER RESPONSE */

        return res.json({

          success: true,

          review_id: row.id,

          version: row.revision,

          status: 'Approved',

          category: detail.apparel_type,

          studio_review: {

            model_id: studio.model_id,

            garment: {
              productId: studio.garment.productId
            },

            variants: studio.variants,

            prints: studio.prints,

            proofs: studio.proofs

          },

          checkout_ready: false

        });

      } catch {

        return fail(
          res,
          503,
          'Submitted design preview unavailable.'
        );
      }
    }
  );



  // Staff production read-only view. Never accept a customer-supplied
  // review ID or sign artwork that is not bound to the selected order.
  app.get(
    '/api/staff/orders/:id/approved-design',
    verifyStaffToken,
    allowRoles('admin', 'cashier', 'inventory_staff'),
    async (req, res) => {
      res.set('Cache-Control', 'no-store');
      try {
        const id = String(req.params.id || '');
        if (!validUUID(id)) return fail(res, 400, 'Invalid order reference.');
        const {data: order, error} = await supabase.from('orders')
          .select('id,user_id,status,cashier_verified_at,inventory_items')
          .eq('id', id).maybeSingle();
        if (error) return fail(res, 503, 'Order verification unavailable.');
        if (!order || order.id !== id) return fail(res, 404, 'Order not found.');
        if (['cancelled','canceled'].includes(String(order.status).toLowerCase()))
          return fail(res, 409, 'Order is cancelled.');
        if (req.staff.role === 'inventory_staff' && !order.cashier_verified_at)
          return fail(res, 403, 'Cashier verification required.');
        const items = Array.isArray(order.inventory_items) ? order.inventory_items : [];
        const custom = items.filter(item => item?.source === 'studio-v2' && item.is_customized === true);
        if (!custom.length) return fail(res, 404, 'No approved Studio V2 design for this order.');
        const reviewId = custom[0].approved_design_id;
        if (!validUUID(reviewId)) return fail(res, 409, 'Invalid approved design reference.');
        const {data: row, error: reviewError} = await supabase.from(TABLE)
          .select('*').eq('id', reviewId).eq('order_id', id)
          .eq('user_id', order.user_id).maybeSingle();
        if (reviewError) return fail(res, 503, 'Design verification unavailable.');
        if (!row || row.order_id !== id || row.user_id !== order.user_id ||
            row.id !== reviewId || row.design_data?.source !== 'studio-v2' ||
            !verifyApproval(row, env))
          return fail(res, 409, 'Order design approval could not be verified.');
        const data = row.design_data;
        const approval = data.studio_approval;
        if (custom.some(item => item.approved_design_id !== row.id ||
            item.custom_design_request_id !== row.id ||
            item.approved_design_version !== row.revision ||
            item.approved_snapshot_sha256 !== data.production.sha256 ||
            item.product_id !== data.product_id ||
            item.model_id !== data.production.model_id ||
            Number(item.price) !== approval.unit_price))
          return fail(res, 409, 'Order design references changed.');
        const variantSet = values => JSON.stringify(values.map(item =>
          JSON.stringify([item.size,item.color,item.quantity])).sort());
        if (variantSet(custom) !== variantSet(data.variants))
          return fail(res, 409, 'Order variants do not match approval.');
        const detail = await withUrls(row);
        const studio = detail.studio_review;
        if (!studio || !Array.isArray(studio.proofs) || studio.proofs.length !== 2 ||
            !['front','back'].every(side => studio.proofs.some(proof => proof.side === side)))
          return fail(res, 503, 'Approved artwork unavailable.');
        return res.json({
          success: true, order_id: id, review_id: row.id, version: row.revision,
          status: 'Approved', model_id: studio.model_id,
          category: detail.apparel_type, garment: {productId: studio.garment.productId},
          variants: studio.variants, prints: studio.prints, proofs: studio.proofs,
          unit_price: approval.unit_price, subtotal: approval.subtotal,
          currency: 'PHP'
        });
      } catch {
        return fail(res, 503, 'Approved design preview unavailable.');
      }
    }
  );


  /* =====================================================
     16. DESIGNER: LIST DESIGN REQUESTS
  ===================================================== */

  app.get(

    "/api/graphic-designer/requests",

    ...staffAuth,

    async (req, res) => {
      res.set('Cache-Control', 'no-store');

      try {


        /* =============================================
           PAGINATION
        ============================================= */

        const page = Math.max(

          1,

          parseInt(req.query.page, 10) || 1
        );

        const limit = 15;

        const offset =

          (page - 1) * limit;


        /* =============================================
           STATUS FILTER
        ============================================= */

        const status = String(

          req.query.status || ""
        );

        if (

          status &&

          !STATUSES.includes(status)

        ) {

          return fail(

            res,

            400,

            "Invalid status filter."
          );
        }


        /* =============================================
           DATABASE QUERY
        ============================================= */

        let query = supabase

          .from(TABLE)

          .select("*", {

            count: "exact"

          })

          .order("created_at", {

            ascending: false

          });


        /* APPLY STATUS FILTER */

        if (status) {

          query = query.eq(

            "status",

            status
          );
        }


        /* GET REQUESTS */

        const { data, error, count } =

          await query.range(

            offset,

            offset + limit - 1
          );

        if (error) throw error;


        /* =============================================
           SUCCESS RESPONSE
        ============================================= */

        return res.json({

          success: true,

          requests: (data || []).map(row => row.design_data?.source === 'studio-v2' ? safeDesignerResponse(row) : row),

          total: count || 0,

          page,

          limit
        });

      } catch (error) {

        return serverError(res, error);
      }
    }
  );


  /* =====================================================
     17. DESIGNER: VIEW ONE DESIGN REQUEST
  ===================================================== */

  app.get(

    "/api/graphic-designer/requests/:id",

    ...staffAuth,

    async (req, res) => {
      res.set('Cache-Control', 'no-store');

      try {

        const { id } = req.params;


        /* VALIDATE REQUEST ID */

        if (!validUUID(id)) {

          return fail(

            res,

            400,

            "Invalid request ID."
          );
        }


        /* GET DESIGN */

        const row = await getRequest(id);

        if (!row) {

          return fail(

            res,

            404,

            "Design request not found."
          );
        }


        /* SUCCESS RESPONSE */

        return res.json({

          success: true,

          request:

            await withUrls(row)
        });

      } catch (error) {

        return serverError(res, error);
      }
    }
  );


  /* =====================================================
     18. DESIGNER: UPLOAD DESIGN PREVIEW
  ===================================================== */

  app.post(

    "/api/graphic-designer/requests/:id/preview",

    ...staffAuth,

    async (req, res) => {

      try {

        const { id } = req.params;


        /* =============================================
           VALIDATE DESIGN ID
        ============================================= */

        if (!validUUID(id)) {

          return fail(

            res,

            400,

            "Invalid request ID."
          );
        }


        /* =============================================
           GET EXISTING DESIGN REQUEST
        ============================================= */

        const row = await getRequest(id);

        if (!row) {

          return fail(

            res,

            404,

            "Design not found."
          );
        }


        /* =============================================
           PREVENT FINALIZED DESIGN MODIFICATION
        ============================================= */

        if (row.design_data?.source === 'studio-v2') {
          return fail(res, 409, 'Studio V2 uses the submitted front/back proofs. Request a customer revision to change artwork.');
        }

        if (row.status === "Finalized") {

          return fail(

            res,

            409,

            "Finalized designs cannot be modified."
          );
        }


        /* =============================================
           GET IMAGE DATA
        ============================================= */

        const imageData = String(

          req.body.image_data || ""
        );


        /* =============================================
           VALIDATE PNG DATA
        ============================================= */

        const match = imageData.match(

          /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/
        );

        if (!match) {

          return fail(

            res,

            400,

            "A PNG preview is required."
          );
        }


        /* =============================================
           CONVERT IMAGE TO BUFFER
        ============================================= */

        const buffer = Buffer.from(

          match[1],

          "base64"
        );


        /* =============================================
           VALIDATE IMAGE SIZE AND PNG SIGNATURE
           MAXIMUM: 5 MB
        ============================================= */

        if (

          buffer.length === 0 ||

          buffer.length > 5 * 1024 * 1024 ||

          buffer.subarray(0, 8).toString("hex") !==

            "89504e470d0a1a0a"

        ) {

          return fail(

            res,

            400,

            "Invalid or oversized PNG image."
          );
        }


        /* =============================================
           GENERATE UNIQUE STORAGE PATH
        ============================================= */

        const path =

          `${id}/designer-${crypto.randomUUID()}.png`;


        /* =============================================
           UPLOAD TO SUPABASE STORAGE
        ============================================= */

        const { error: uploadError } =

          await supabase

            .storage

            .from(BUCKET)

            .upload(path, buffer, {

              contentType: "image/png",

              upsert: false
            });

        if (uploadError) throw uploadError;


        /* =============================================
           SAVE IMAGE PATH TO DATABASE
        ============================================= */

        const { data, error } = await supabase

          .from(TABLE)

          .update({

            designer_preview_path: path,

            updated_at:

              new Date().toISOString()
          })

          .eq("id", id)

          .eq("revision", row.revision)

          .neq("status", "Finalized")

          .select("*")

          .maybeSingle();

        if (error) throw error;


        /* =============================================
           HANDLE REVISION CONFLICT
        ============================================= */

        if (!data) {

          await supabase

            .storage

            .from(BUCKET)

            .remove([path]);

          return fail(

            res,

            409,

            "Design changed. Refresh and try again."
          );
        }


        /* =============================================
           SUCCESS RESPONSE
        ============================================= */

        return res.json({

          success: true,

          message:

            "Preview uploaded.",

          request:

            await withUrls(data)
        });

      } catch (error) {

        return serverError(res, error);
      }
    }
  );


  /* =====================================================
     19. DESIGNER: REVIEW / REVISION / FINALIZE
  ===================================================== */

  app.patch(

    "/api/graphic-designer/requests/:id",

    ...staffAuth,

    async (req, res) => {

      try {

        const { id } = req.params;


        /* =============================================
           VALIDATE DESIGN REQUEST ID
        ============================================= */

        if (!validUUID(id)) {

          return fail(

            res,

            400,

            "Invalid request ID."
          );
        }


        /* =============================================
           GET EXISTING DESIGN REQUEST
        ============================================= */

        const row = await getRequest(id);

        if (!row) {

          return fail(

            res,

            404,

            "Design not found."
          );
        }


        /* =============================================
           PREVENT CHANGES TO FINALIZED DESIGN
        ============================================= */

        if (row.status === "Finalized") {

          return fail(

            res,

            409,

            "This design has already been finalized."
          );
        }


        /* =============================================
           GET DESIGN REVIEW DATA
        ============================================= */

        if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
          return fail(res, 400, 'Valid review payload is required.');
        }

        const rejected = row.design_data?.source === 'studio-v2' && req.body?.status === 'Rejected';
        if (rejected) req.body.status = 'Revision Requested';
        if (env.JCN_STUDIO_V2_REVIEW_ENV === 'main-local' &&
            row.design_data?.source !== 'studio-v2') {
          return fail(res, 403, 'Legacy design mutations are disabled in main-local testing.');
        }
        if (row.design_data?.source === 'studio-v2') {
          if (env.JCN_STUDIO_V2_WORKFLOW_ENABLED !== 'true') {
            return fail(res, 503, 'Studio V2 review workflow is disabled.');
          }
          checkStagingEnvironment(env);
        }

        const {

          status,

          revision,

          designer_notes,

          design_data

        } = req.body;


        /* =============================================
           VALIDATE DESIGN STATUS
        ============================================= */

        if (!STATUSES.includes(status)) {

          return fail(

            res,

            400,

            "Invalid design status."
          );
        }


        /* =============================================
           VALIDATE CURRENT REVISION
        ============================================= */

        if (

          !Number.isInteger(revision) ||

          revision !== row.revision

        ) {

          return fail(

            res,

            409,

            "Design was updated. Refresh first."
          );
        }


        /* =============================================
           VALIDATE DESIGN DATA
        ============================================= */

        if (

          !design_data ||

          typeof design_data !== "object" ||

          Array.isArray(design_data)

        ) {

          return fail(

            res,

            400,

            "Valid design data is required."
          );
        }


        /* =============================================
           REQUIRE REVISION INSTRUCTIONS
        ============================================= */

        if (

          status === "Revision Requested" &&

          !String(designer_notes || "").trim()

        ) {

          return fail(

            res,

            400,

            "Please provide revision instructions."
          );
        }


        /* =============================================
           REQUIRE DESIGNER PREVIEW BEFORE FINALIZING
        ============================================= */

        if (

          status === "Finalized" &&

          !row.designer_preview_path && row.design_data?.source !== 'studio-v2'

        ) {

          return fail(

            res,

            400,

            "Upload the designer preview before finalizing."
          );
        }


        /* =============================================
           GET AUTHENTICATED DESIGNER
        ============================================= */

        const staff =

          req.staff ||

          req.user ||

          req.auth ||

          {};

        const designer =

          staff.full_name ||

          staff.username ||

          staff.sub ||

          "Graphic Designer";


        /* =============================================
           PREPARE DESIGN REVIEW UPDATE
        ============================================= */

        const updates = {

          status,

          designer_notes:

            String(

              designer_notes || ""

            ).slice(0, 2000),

          design_data,

          assigned_designer:

            String(designer),

          revision:

            row.revision + 1,

          updated_at:

            new Date().toISOString(),

          finalized_at:

            status === "Finalized"

              ? new Date().toISOString()

              : null
        };


        /* =============================================
           UPDATE DESIGN REQUEST
        ============================================= */

        if (row.design_data?.source === 'studio-v2') {
          Object.assign(updates, await prepareStudioReview({supabase,row,staff,status,
            notes:designer_notes,rejected,expectedSubtotal:req.body.approved_quote_subtotal,env}));
        } else if (design_data?.source === 'studio-v2' || design_data?.production || design_data?.studio_approval) {
          return fail(res, 409, 'A legacy design cannot be converted into a verified Studio V2 approval.');
        }

        const { data, error } = await supabase

          .from(TABLE)

          .update(updates)

          .eq("id", id)

          .eq("revision", row.revision)

          .neq("status", "Finalized")

          .select("*")

          .maybeSingle();

        if (error) throw error;


        /* =============================================
           HANDLE CONCURRENT DESIGN UPDATE
        ============================================= */

        if (!data) {

          return fail(

            res,

            409,

            "Request changed. Refresh and try again."
          );
        }


        /* =============================================
           AUTOMATIC CUSTOMER NOTIFICATION

           Supported events:

           design_under_review
           design_revision_requested
           design_finalized

           Notification is created only after
           the successful database update.
        ============================================= */


        // Phase 3.33:
        // Prevent actual customer notification or email
        // during controlled main-local Studio V2 testing.
        if (
          env.JCN_STUDIO_V2_REVIEW_ENV !== 'main-local'
        ) {
          await notifyDesignReview(row, data);
        }



        /* =============================================
           SUCCESS RESPONSE
        ============================================= */

        return res.json({

          success: true,

          message:

            status === "Finalized"

              ? "Design finalized successfully."

              : "Design review saved successfully.",

          request:

            await withUrls(data)
        });

      } catch (error) {

        return serverError(res, error);
      }
    }
  );

};
