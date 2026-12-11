
'use strict';

// =========================================================
// JCN APPAREL — STUDIO V2 REVIEW WORKFLOW
//
// Customer review submission
// Designer approval status
// Approved design cart preview
//
// IMPORTANT:
// - No order creation
// - No stock deduction
// - No payment capture
// - Shared checkout remains disabled for Studio V2
// =========================================================

const { createHash } = require('node:crypto');

const {
  createStudioV2ReviewWiring,
  checkStagingEnvironment
} = require('../services/jcn-studio-v2-review-wiring');

const {
  validateReviewRequest
} = require('../services/jcn-studio-v2-review-contract');

const {
  validateStudioSnapshot
} = require('../services/jcn-studio-v2-snapshot-validator');

const {
  makeQuote,
  validateDatabaseProduct
} = require('../services/jcn-studio-v2-pricing');

const {
  productionDigest,
  verifyApproval
} = require('../services/jcn-studio-v2-approval');

const {
  buildApprovedItems
} = require('../services/jcn-studio-v2-approved-items');

const garments = require(
  '../../customer/js/jcn-studio-v2-garments'
);

// =========================================================
// CONSTANTS
// =========================================================

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const MAX_REVIEW_ASSETS = 8;

const MAX_REVIEW_BYTES = 7 * 1024 * 1024;

// =========================================================
// ERROR HELPER
// =========================================================

function fail(message, status = 400) {
  return Object.assign(
    new Error(message),
    { status }
  );
}

// =========================================================
// REVIEW STATUS
// =========================================================

function reviewState(row) {
  if (!row) {
    return 'Draft';
  }

  if (
    row.design_data?.review_decision === 'Rejected'
  ) {
    return 'Rejected';
  }

  const states = {
    Submitted: 'Pending Review',
    'In Review': 'Pending Review',
    'Revision Requested': 'Revision Required',
    Finalized: 'Approved'
  };

  return states[row.status] || 'Pending Review';
}

// =========================================================
// PUBLIC CUSTOMER REVIEW RESPONSE
// =========================================================

function publicReview(row, env = process.env) {
  const data = row.design_data || {};

  // Finalized alone is not approval proof.
  const approved = verifyApproval(row, env);

  const approval = approved
    ? data.studio_approval
    : null;

  // Do not expose the approval signature or internal
  // production snapshot in customer API responses.
  const safeApproval = approval
    ? {
        version: approval.version,
        approved_at: approval.approved_at,
        currency: approval.currency,
        garment_unit_price:
          approval.garment_unit_price,
        print_unit_price:
          approval.print_unit_price,
        design_charge:
          approval.design_charge,
        unit_price:
          approval.unit_price,
        subtotal:
          approval.subtotal,
        total_quantity:
          approval.total_quantity
      }
    : null;

  const status =
    row.status === 'Finalized' && !approved
      ? 'Pending Review'
      : reviewState(row);

  return {
    id: row.id,

    draft: data.local_draft || null,

    status,

    designer_notes:
      row.designer_notes || '',

    revision: row.revision,

    approved,

    approval: safeApproval,

    // Must stay false until a verified shared
    // order transaction is available.
    checkout_ready: false,

    checkout_message: approved
      ? 'Your design is approved. Shared checkout ' +
        'integration is not yet enabled.'
      : 'Purchasing will be available after ' +
        'designer approval and shared checkout ' +
        'verification are completed.'
  };
}

// =========================================================
// SAFE APPROVED CART DISPLAY ITEM
// =========================================================

function sanitizeApprovedCartItem(item) {
  return {
    cartKey: item.cartKey,

    source: 'studio-v2',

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

    // Display only. The backend must recompute
    // the authoritative price during checkout.
    price: item.price
  };
}

// =========================================================
// REGISTER STUDIO V2 ROUTES
// =========================================================

module.exports = function registerStudioWorkflow({
  app,
  supabase,
  verifyCustomerToken,
  notificationService,
  env = process.env,
  wiringFactory = createStudioV2ReviewWiring,
  approvedItemsBuilder = buildApprovedItems
}) {
  // =====================================================
  // SHARED API ERROR HANDLING
  // =====================================================

  function respondError(res, error) {
    const rawStatus =
      error?.status || error?.statusCode;

    const status =
      Number.isInteger(rawStatus) &&
      rawStatus >= 400 &&
      rawStatus <= 599
        ? rawStatus
        : 503;

    if (status >= 500) {
      console.error(
        'JCN STUDIO V2 WORKFLOW:',
        error?.message
      );
    }

    return res.status(status).json({
      success: false,

      message: rawStatus
        ? error.message
        : 'Studio review is unavailable. ' +
          'Please refresh the review status.'
    });
  }

  // =====================================================
  // GET CUSTOMER REVIEW STATUS
  //
  // GET /api/customer/studio-v2/reviews
  // =====================================================

  app.get(
    '/api/customer/studio-v2/reviews',

    verifyCustomerToken,

    async (req, res) => {
      res.set('Cache-Control', 'no-store');

      try {
        const customerId = String(
          req.customer?.id || ''
        );

        const draftId = String(
          req.query?.draft_id || ''
        );

        if (!UUID.test(customerId)) {
          throw fail(
            'Customer authentication is required.',
            401
          );
        }

        const reviewId = String(req.query?.review_id || '');

        if (reviewId) {
          if (!UUID.test(reviewId) || draftId) {
            throw fail('Invalid review reference.', 400);
          }

          const { data: row, error } = await supabase
            .from('graphic_design_requests')
            .select('*')
            .eq('id', reviewId)
            .eq('user_id', customerId)
            .maybeSingle();

          if (error) {
            throw fail('Design could not be retrieved.', 503);
          }

          if (!row || row.design_data?.source !== 'studio-v2') {
            throw fail('Design not found.', 404);
          }

          return res.json({
            success: true,
            review: publicReview(row, env)
          });
        }

        if (!UUID.test(draftId)) {
          throw fail(
            'A valid draft ID is required.',
            400
          );
        }

        const { data, error } = await supabase
          .from('graphic_design_requests')
          .select('*')
          .eq('user_id', customerId)
          .contains('design_data', {
            source: 'studio-v2',

            local_draft: {
              id: draftId
            }
          })
          .order('created_at', {
            ascending: false
          })
          .limit(20);

        if (error) {
          throw fail(
            'Review status could not be retrieved.',
            503
          );
        }

        return res.json({
          success: true,

          reviews: (data || []).map(row =>
            publicReview(row, env)
          )
        });

      } catch (error) {
        return respondError(res, error);
      }
    }
  );

  // =====================================================
  // GET APPROVED DESIGN CART PREVIEW
  //
  // GET /api/customer/studio-v2/reviews/
  //     :reviewId/cart-preview?version=N
  //
  // READ-ONLY
  // No payment / inventory / order creation.
  // =====================================================

  app.get(
    '/api/customer/studio-v2/reviews/:reviewId/cart-preview',

    verifyCustomerToken,

    async (req, res) => {
      res.set('Cache-Control', 'no-store');

      try {
        const customerId = String(
          req.customer?.id || ''
        );

        const reviewId = String(
          req.params?.reviewId || ''
        );

        const versionText = String(
          req.query?.version ?? ''
        );

        // -----------------------------------------------
        // AUTHENTICATION AND INPUT VALIDATION
        // -----------------------------------------------

        if (!UUID.test(customerId)) {
          throw fail(
            'Customer authentication is required.',
            401
          );
        }

        if (!UUID.test(reviewId)) {
          throw fail(
            'Invalid design review ID.',
            400
          );
        }

        if (
          !/^[1-9][0-9]*$/.test(versionText)
        ) {
          throw fail(
            'A valid approved revision is required.',
            400
          );
        }

        const version = Number(versionText);

        if (!Number.isSafeInteger(version)) {
          throw fail(
            'Invalid approved revision.',
            400
          );
        }

        // -----------------------------------------------
        // READ CUSTOMER-OWNED REVIEW
        // -----------------------------------------------

        const { data: row, error } = await supabase
          .from('graphic_design_requests')
          .select('*')
          .eq('id', reviewId)
          .eq('user_id', customerId)
          .maybeSingle();

        if (error) {
          throw fail(
            'Approved design could not be retrieved.',
            503
          );
        }

        if (!row) {
          throw fail(
            'Design not found.',
            404
          );
        }

        // -----------------------------------------------
        // VERIFY PRODUCTION SNAPSHOT
        // -----------------------------------------------

        if (
          row.design_data?.source !== 'studio-v2'
        ) {
          throw fail(
            'This design is not a Studio V2 review.',
            409
          );
        }

        if (
          !row.design_data?.production?.sha256
        ) {
          throw fail(
            'The design has no verified ' +
              'production snapshot.',
            409
          );
        }

        // -----------------------------------------------
        // VERIFY APPROVAL AND CURRENT PRICING
        //
        // buildApprovedItems already verifies:
        // - Customer ownership
        // - Approval signature
        // - Approved revision
        // - Production snapshot hash
        // - Server-calculated price
        // -----------------------------------------------

        const approvedItems =
  await approvedItemsBuilder({
    row,
    customerId,
    version,
    snapshotHash: row.design_data.production.sha256,
    supabase,
    env
  });

        if (
          !Array.isArray(approvedItems) ||
          !approvedItems.length
        ) {
          throw fail(
            'No approved garment variants were found.',
            409
          );
        }

        // -----------------------------------------------
        // RESPONSE ALLOWLIST
        //
        // Never send:
        // - Full production snapshot
        // - Private artwork paths
        // - Approval signature
        // - Internal review metadata
        // -----------------------------------------------

        const safeItems = approvedItems.map(
          sanitizeApprovedCartItem
        );

        return res.status(200).json({
          success: true,

          review_id: row.id,

          version: row.revision,

          status: 'Approved',

          items: safeItems,

          // Approval alone does not authorize checkout.
          checkout_ready: false,

          checkout_message:
            'Your design is approved. ' +
            'Purchasing will become available after ' +
            'shared checkout and payment verification.'
        });

      } catch (error) {
        return respondError(res, error);
      }
    }
  );

  // =====================================================
  // SUBMIT DESIGN TO GRAPHIC DESIGNER
  //
  // POST /api/customer/studio-v2/reviews
  //
  // Staging-only until workflow is fully verified.
  // =====================================================

  app.post(
    '/api/customer/studio-v2/reviews',

    verifyCustomerToken,

    async (req, res) => {
      res.set('Cache-Control', 'no-store');

      try {

        // ---------------------------------------------
        // WORKFLOW FEATURE FLAG
        // ---------------------------------------------

        if (
          env.JCN_STUDIO_V2_WORKFLOW_ENABLED !==
          'true'
        ) {
          throw fail(
            'Designer review is not enabled yet. ' +
            'Your saved draft has been kept.',
            503
          );
        }

        // Never disable this staging guard
        // simply to activate production.
        checkStagingEnvironment(env);

        // ---------------------------------------------
        // REVIEW INPUT VALIDATION
        // ---------------------------------------------

        const bodyBytes = Buffer.byteLength(JSON.stringify(req.body ?? {}), 'utf8');
        const limit = env.VERCEL ? 4 * 1024 * 1024 : MAX_REVIEW_BYTES;
        if (bodyBytes > limit) {
          throw fail('Design upload is too large. Reduce artwork size and retry.', 413);
        }

        const selection = validateReviewRequest(
          req.body?.review
        );

        const validated = validateStudioSnapshot({
          customerId: req.customer.id,

          snapshot: req.body?.snapshot,

          reviewPayload: req.body?.review
        });

        // ---------------------------------------------
        // GARMENT MODEL VALIDATION
        // ---------------------------------------------

        const databaseMode = String(env.JCN_STUDIO_V2_DB_CONFIG_ENABLED || '')
          .trim().toLowerCase() === 'true';

        let model;

        if (databaseMode) {

          const { data: product, error } = await supabase
            .from('products')
            .select('id,category')
            .eq('id', selection.product_id)
            .maybeSingle();

          if (error) {
            throw fail(
              'Garment verification unavailable.',
              503
            );
          }

          if (
            !product ||
            String(product.id) !== selection.product_id ||
            !garments.canonicalCategory(product.category)
          ) {
            throw fail(
              'This garment is unavailable for Studio V2 review.',
              409
            );
          }

          model = await validateDatabaseProduct({
            supabase,
            product
          });

        } else {

          const assignments = garments.readProductAssignments(
            env.JCN_STUDIO_GARMENT_MODELS
          );

          model = garments.forProduct(
            assignments,
            selection.product_id,
            'T-Shirt'
          );
        }

        if (
          !model ||
          req.body?.snapshot?.garment?.modelId !==
            model.id
        ) {
          throw fail(
            'Garment model assignment changed. ' +
            'Select the garment again.',
            409
          );
        }

        // ---------------------------------------------
        // CURRENTLY VERIFIED PRINT ZONES
        // ---------------------------------------------

        if (
          selection.prints.some(print =>
            !['front', 'back'].includes(print.zone)
          )
        ) {
          throw fail(
            'Sleeve production proofs require ' +
            'a verified sleeve renderer.',
            409
          );
        }

        // ---------------------------------------------
        // ARTWORK / PROOF VALIDATION
        // ---------------------------------------------

        const files = req.body?.assets;

        const references =
          validated.snapshot.artwork;

        if (
          !Array.isArray(files) ||
          files.length !== references.length + 2 ||
          files.length > MAX_REVIEW_ASSETS
        ) {
          throw fail(
            'Submit original artwork and both ' +
            'front/back proofs (up to six image assets).'
          );
        }

        const accepted = files.map(
          (file, index) => {

            const role =
              index < references.length
                ? references[index].assetId
                : index === references.length
                  ? 'proof-front'
                  : 'proof-back';

            if (
              file?.id !== role ||
              typeof file.data !== 'string' ||
              !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(
                file.data
              )
            ) {
              throw fail(
                'Invalid PNG artwork or proof order.'
              );
            }

            const bytes = Buffer.from(
              file.data.split(',')[1],
              'base64'
            );

            if (
              index < references.length &&
              (
                references[index].mimeType !==
                  'image/png' ||
                references[index].byteLength !==
                  bytes.length
              )
            ) {
              throw fail(
                'Snapshot artwork does not match ' +
                'its upload.'
              );
            }

            return { bytes };
          }
        );

        // ---------------------------------------------
        // SERVER-VERIFIED QUOTE
        // ---------------------------------------------

        const quote = await makeQuote({
          supabase,

          env,

          input: selection
        });

        // ---------------------------------------------
        // IMMUTABLE PRODUCTION SNAPSHOT
        // ---------------------------------------------

        const production = {
          schema_version: 1,

          model_id: model.id,

          snapshot: validated.snapshot,

          assets: accepted.map(
            (asset, index) => ({
              id: files[index].id,

              sha256: createHash('sha256')
                .update(asset.bytes)
                .digest('hex')
            })
          )
        };

        production.sha256 =
          productionDigest(production);

        // ---------------------------------------------
        // STAGING ARTWORK AND REVIEW PERSISTENCE
        // ---------------------------------------------

        const services = wiringFactory({
          supabase,

          env
        });

        await services.uploadArtwork({
          customerId: req.customer.id,

          draftId: selection.local_draft.id,

          revision:
            selection.local_draft.revision,

          assets: accepted
        });

        const result =
          await services.repository.createSubmission({
            customerId: req.customer.id,

            selection,

            production
          });

        // ---------------------------------------------
        // CONFIRM PERSISTED SUBMISSION
        // ---------------------------------------------

        const { data: row, error } = await supabase
          .from('graphic_design_requests')
          .select('*')
          .eq('id', result.id)
          .eq('user_id', req.customer.id)
          .maybeSingle();

        if (error || !row) {
          throw fail(
            'Submission saved; confirmation could ' +
            'not be retrieved. Refresh review status ' +
            'before retrying.',
            503
          );
        }

        // ---------------------------------------------
        // CUSTOMER AND DESIGNER NOTIFICATIONS
        // ---------------------------------------------


if (
  env.JCN_STUDIO_V2_REVIEW_ENV !== 'main-local' &&
  notificationService?.safely
) {


          await notificationService.safely(
            async () => {

              const event = {
                category: 'design',

                eventType:
                  'studio_review_submitted',

                title: 'Design submitted',

                message:
                  'Your Studio V2 design is ' +
                  'pending designer review.',

                referenceId: row.id,

                referenceType:
                  'graphic_design_request',

                version: String(
                  selection.local_draft.revision
                ),

                actionUrl:
                  '/customer/html/' +
                  'jcn-customize-v2-phase1.html',

                sendEmail: true
              };

              await notificationService.notifyCustomer(
                req.customer.id,
                event
              );

              await notificationService.notifyStaffByRole(
                'graphic_designer',
                {
                  ...event,

                  title:
                    'Studio V2 review requested',

                  actionUrl:
                    '/graphic-designer/html/' +
                    'designer-dashboard.html'
                }
              );
            }
          );
        }

        // ---------------------------------------------
        // SUCCESS RESPONSE
        // ---------------------------------------------

        return res.status(201).json({
          success: true,

          review: publicReview(row, env),

          quote
        });

      } catch (error) {
        return respondError(res, error);
      }
    }
  );
};

// =========================================================
// EXPORT REVIEW HELPERS FOR EXISTING TESTS
// =========================================================

module.exports.publicReview = publicReview;
