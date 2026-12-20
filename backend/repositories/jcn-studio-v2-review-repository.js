
'use strict';

// =========================================================
// JCN STUDIO V2 — DESIGNER REVIEW REPOSITORY
// Phase 1C: Secure persistence preparation
//
// Uses the existing graphic_design_requests schema.
// No direct database INSERT until verified artwork and
// atomic duplicate-submission protection are connected.
// =========================================================

const { validateDatabaseProduct } = require('../services/jcn-studio-v2-pricing');
const garmentRegistry = require('../../customer/js/jcn-studio-v2-garments');

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const CATEGORIES = new Map([
  ['t shirt', 'T-Shirt'],
  ['tshirt', 'T-Shirt'],
  ['tee', 'T-Shirt']
]);

class SubmissionError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'SubmissionError';
    this.statusCode = statusCode;
  }
}

// =========================================================
// 01. NORMALIZATION HELPERS
// =========================================================

function categoryOf(value) {
  const key = String(value || '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .trim();

  return CATEGORIES.get(key) || '';
}

function asArray(value) {
  if (Array.isArray(value)) return value;

  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function allowlisted(env) {
  const configured = String(
    env.JCN_CUSTOM_PRODUCT_IDS ||
    env.JCN_CUSTOM_TSHIRT_PRODUCT_ID ||
    ''
  );

  return new Set(
    configured
      .split(',')
      .map(id => id.trim().toLowerCase())
      .filter(id => UUID.test(id))
  );
}

// =========================================================
// 02. REPOSITORY FACTORY
// =========================================================

function createJCNStudioV2ReviewRepository({
  supabase,
  env = process.env,
  verifyArtwork,
  persistOnce
}) {
  if (!supabase || typeof supabase.from !== 'function') {
    throw new TypeError(
      'A Supabase client is required.'
    );
  }

  return {
    // =====================================================
    // 03. CREATE DESIGNER REVIEW SUBMISSION
    // =====================================================

    async createSubmission({ customerId, selection, production }) {
      if (
        !UUID.test(customerId || '') ||
        !selection ||
        selection.source !== 'studio-v2' ||
        !UUID.test(selection.product_id || '') ||
        !UUID.test(selection.local_draft?.id || '') ||
        !Number.isSafeInteger(
          selection.local_draft?.revision
        ) ||
        selection.local_draft.revision < 1 ||
        !Array.isArray(selection.variants) ||
        !selection.variants.length ||
        !Array.isArray(selection.prints) ||
        !selection.prints.length
      ) {
        throw new SubmissionError(
          'Invalid authenticated design submission.'
        );
      }

      // Never accept a submission without secure
      // artwork verification and idempotent persistence.

      if (
        typeof verifyArtwork !== 'function' ||
        typeof persistOnce !== 'function'
      ) {
        throw new SubmissionError(
          'Secure artwork and idempotent persistence are not configured.',
          503
        );
      }

      // ===================================================
      // 04. VERIFY AUTHENTICATED CUSTOMER
      // ===================================================

      const {
        data: customer,
        error: customerError
      } = await supabase
        .from('customer_users')
        .select('id,full_name,email,status')
        .eq('id', customerId)
        .maybeSingle();

      if (customerError) {
        throw new SubmissionError(
          'Customer verification unavailable.',
          503
        );
      }

      if (
        !customer ||
        String(customer.status).toLowerCase() !==
          'active'
      ) {
        throw new SubmissionError(
          'Active customer account required.',
          403
        );
      }

      // ===================================================
      // 05. VERIFY REAL GARMENT
      // ===================================================

      const {
        data: rawProduct,
        error: productError
      } = await supabase
        .from('products')
        .select('*')
        .eq('id', selection.product_id)
        .maybeSingle();

      if (productError) {
        throw new SubmissionError(
          'Garment verification unavailable.',
          503
        );
      }

      const product = rawProduct && (await require('../services/jcn-variant-inventory')
        .enrichCatalog([rawProduct],supabase,env))[0];
      // Database mode never falls back to the environment allowlist.
      const databaseMode = String(env.JCN_STUDIO_V2_DB_CONFIG_ENABLED || '')
        .trim().toLowerCase() === 'true';

      const actualCategory = databaseMode
        ? garmentRegistry.canonicalCategory(product?.category)
        : categoryOf(product?.category);

      if (!product || !actualCategory) {
        throw new SubmissionError(
          'This garment is unavailable for Studio V2.',
          409
        );
      }

      if (databaseMode) {
        let model;

        try {
          model = await validateDatabaseProduct({
            supabase,
            product
          });
        } catch (error) {
          throw new SubmissionError(
            error.message || 'Garment verification unavailable.',
            error.status || 503
          );
        }

        if (
          !model ||
          production?.model_id !== model.id ||
          production?.snapshot?.garment?.productId !== selection.product_id
        ) {
          throw new SubmissionError(
            'Garment model assignment changed. Select the garment again.',
            409
          );
        }

      } else {

        const enabled = Object.prototype.hasOwnProperty.call(
          product,
          'is_customizable'
        )
          ? product.is_customizable === true
          : allowlisted(env).has(
              String(product.id).toLowerCase()
            );

        if (!enabled) {
          throw new SubmissionError(
            'This garment is not enabled for customization.',
            409
          );
        }
      }

      // ===================================================
      // 06. VALIDATE COLORS AND AGGREGATED SIZE STOCK
      // ===================================================

      const colors = new Set(
        asArray(product.colors).map(value =>
          String(value).trim().toLowerCase()
        )
      );

      const stock = new Map(
        asArray(product.sizes).map(entry => [
          String(entry?.size || '').toUpperCase(),
          Math.max(
            0,
            Math.floor(Number(entry?.qty) || 0)
          )
        ])
      );

      const perSize = new Map();
      const perVariant = new Map();
      let total = 0;

      for (const item of selection.variants) {
        if (
          !item ||
          !Number.isSafeInteger(item.quantity) ||
          item.quantity < 1 ||
          !colors.has(
            String(item.color || '')
              .trim()
              .toLowerCase()
          )
        ) {
          throw new SubmissionError(
            'Invalid variant or unavailable garment color.',
            409
          );
        }

        const size = String(
          item.size || ''
        ).toUpperCase();

        if (product.inventory_mode === 'variant') {
          const color = product.colors.find(c=>c.toLowerCase()===item.color.trim().toLowerCase());
          const key = JSON.stringify([size,color]);
          const count = (perVariant.get(key) || 0) + item.quantity;
          if (!color || count > require('../../shared/js/jcn-variant-availability').stock(product,size,color))
            throw new SubmissionError('Selected size and color stock has changed.',409);
          perVariant.set(key,count);
        }
        perSize.set(
          size,
          (perSize.get(size) || 0) + item.quantity
        );

        total += item.quantity;
      }

      if (
        total !== selection.total_quantity ||
        total < 1 ||
        total > (databaseMode ? 30 : 1000) ||
        [...perSize].some(
          ([size, quantity]) =>
            !stock.has(size) ||
            quantity > stock.get(size)
        )
      ) {
        throw new SubmissionError(
          'Selected garment quantity or stock has changed.',
          409
        );
      }

      // ===================================================
      // 07. VERIFY CUSTOMER ARTWORK
      // ===================================================
      // This must be implemented using trusted uploaded
      // bytes and private storage ownership checks.
      // A local browser draft ID is not proof of ownership.

      const proof = await verifyArtwork({
        customerId,
        selection
      });

      if (
        !proof ||
        proof.verified !== true ||
        proof.customerId !== customerId ||
        proof.draftId !== selection.local_draft.id ||
        proof.revision !==
          selection.local_draft.revision ||
        !Array.isArray(proof.paths) ||
        !proof.paths.length ||
        proof.paths.some(
          path =>
            typeof path !== 'string' ||
            !path.startsWith(`${customerId}/`)
        )
      ) {
        throw new SubmissionError(
          'Verified customer artwork is required.',
          409
        );
      }

      // ===================================================
      // 08. PREPARE EXISTING DATABASE SCHEMA PAYLOAD
      // ===================================================

      const payload = {
        user_id: customer.id,

        customer_name:
          customer.full_name || 'Customer',

        customer_email:
          customer.email || null,

        apparel_type: actualCategory,

        apparel_size:
          selection.variants[0].size,

        apparel_color:
          selection.variants[0].color,

        design_text: '',

        design_notes: String(
          selection.customer_note || ''
        ).slice(0, 1000),

        design_data: {
          source: 'studio-v2',

          workflow_version: 2,

          product_id: product.id,

          local_draft:
            selection.local_draft,

          variants:
            selection.variants,

          prints:
            selection.prints,

          total_quantity: total,

          artwork_paths: proof.paths,

          // Only the authenticated workflow supplies this server-normalized
          // snapshot and checksum manifest; never copy raw request metadata.
          ...(production ? {production} : {})
        },

        status: 'Submitted',

        revision: 0
      };

      // ===================================================
      // 09. ATOMIC PERSISTENCE
      // ===================================================
      // persistOnce must guarantee database-level
      // idempotency for customer + draft + revision.
      //
      // Do not implement this as SELECT then INSERT:
      // concurrent requests can create duplicates.
      //
      // This function will be connected after
      // staging database and storage verification.

      const record = await persistOnce({
        customerId,

        draftId:
          selection.local_draft.id,

        draftRevision:
          selection.local_draft.revision,

        payload
      });

      // ===================================================
      // 10. VERIFY PERSISTED RECORD
      // ===================================================

      if (
        !record ||
        !UUID.test(record.id || '') ||
        record.status !== 'Submitted' ||
        record.user_id !== customerId
      ) {
        throw new SubmissionError(
          'Submission persistence was not confirmed.',
          503
        );
      }

      return {
        id: record.id,
        status: 'Submitted'
      };
    }
  };
}

// =========================================================
// 11. EXPORT
// =========================================================

module.exports = {
  createJCNStudioV2ReviewRepository,
  SubmissionError
};
