'use strict';

// Phase 1A: validate a submission request; this DOES NOT store or approve it.
// Persistence, artwork ownership checks, and designer permissions must be
// enforced by the authenticated route before enabling real submissions.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SIZES = new Set(['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL']);
const ZONES = new Set(['front', 'back', 'left_sleeve', 'right_sleeve']);
const FORMATS = new Set([
  'pocket_3x3', 'pocket_3_5x3_5', 'across_chest_4x12',
  'smaller_than_a4_8_2x6', 'a4_8_2x11_6', 'side_print_4x15',
  'a3_11_6x16_5', 'a2_16x20'
]);
const FORBIDDEN = new Set([
  'status', 'approved', 'approval', 'approved_by', 'designer_id',
  'price', 'total', 'subtotal', 'total_amount', 'unit_price',
  'payment_status', 'checkout_ready', 'purchasable', 'user_id',
  'customer_id', 'customer_email', 'customer_name'
]);

class ReviewContractError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ReviewContractError';
    this.statusCode = 400;
  }
}

function invalid(message) { throw new ReviewContractError(message); }
function text(value, max) {
  return typeof value === 'string' && value.trim().length <= max
    ? value.trim() : '';
}

function validateReviewRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('Invalid design submission.');
  for (const key of Object.keys(input)) {
    if (FORBIDDEN.has(key)) invalid(`Client cannot set ${key}.`);
  }
  if (input.source !== 'studio-v2') invalid('Studio V2 design required.');
  if (!UUID.test(input.product_id || '')) invalid('Invalid garment ID.');
  if (!Array.isArray(input.variants) || !input.variants.length || input.variants.length > 100) {
    invalid('Select at least one valid size and color.');
  }
  const variants = [];
  const seenVariants = new Set();
  let totalQuantity = 0;
  for (const item of input.variants) {
    const size = text(item?.size, 4).toUpperCase();
    const color = text(item?.color, 64);
    const quantity = item?.quantity;
    if (!SIZES.has(size) || !color || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000) {
      invalid('Invalid size, color, or quantity.');
    }
    const key = `${size}\0${color.toLowerCase()}`;
    if (seenVariants.has(key)) invalid('Duplicate garment variant.');
    seenVariants.add(key);
    totalQuantity += quantity;
    if (totalQuantity > 1000) invalid('Quantity exceeds submission limit.');
    variants.push({size, color, quantity});
  }
  if (!Array.isArray(input.prints) || !input.prints.length || input.prints.length > 4) {
    invalid('At least one print zone is required.');
  }
  const seenZones = new Set();
  const prints = input.prints.map(item => {
    const zone = text(item?.zone, 24);
    const format = text(item?.format, 48);
    if (!ZONES.has(zone) || !FORMATS.has(format)) invalid('Invalid print zone or format.');
    if (seenZones.has(zone)) invalid('Duplicate print zone.');
    seenZones.add(zone);
    return {zone, format};
  });
  const draft = input.local_draft;
  if (!draft || !UUID.test(draft.id || '') || !Number.isSafeInteger(draft.revision) || draft.revision < 1) {
    invalid('Save the design before submitting it for review.');
  }
  const note = input.customer_note === undefined ? '' : text(input.customer_note, 1000);
  if (input.customer_note !== undefined && typeof input.customer_note !== 'string') {
    invalid('Invalid customer note.');
  }
  // The server must recompute eligibility, pricing, stock and proof ownership.
  // No client status, amount or approval data are returned.
  return Object.freeze({
    source: 'studio-v2',
    product_id: input.product_id.toLowerCase(),
    local_draft: {id: draft.id.toLowerCase(), revision: draft.revision},
    variants, prints, customer_note: note, total_quantity: totalQuantity
  });
}

module.exports = {validateReviewRequest, ReviewContractError};
