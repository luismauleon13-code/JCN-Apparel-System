'use strict';

const {createDesignerReadModel} = require('./jcn-studio-v2-designer-read-model');
const text = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : '';
const amount = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;

// Enrichments come from the authenticated route, never client URLs or row fields.
function safeDesignerResponse(row, {quote = null, proofs = []} = {}) {
  const review = createDesignerReadModel(row);
  let safeQuote = null;
  if (quote?.currency === 'PHP' && quote.product_id === review.garment.productId &&
      ['subtotal','unit_price','garment_unit_price','print_unit_price'].every(key => amount(quote[key])) &&
      quote.total_quantity === review.garment.totalQuantity) {
    safeQuote = {
      currency: 'PHP', product_id: review.garment.productId,
      product_title: text(quote.product_title, 200),
      total_quantity: quote.total_quantity,
      garment_unit_price: quote.garment_unit_price,
      print_unit_price: quote.print_unit_price,
      unit_price: quote.unit_price, subtotal: quote.subtotal,
      status: 'estimate_only', purchasable: false, checkout_ready: false
    };
  }
  const safeProofs = [];
  const seen = new Set();
  for (const proof of Array.isArray(proofs) ? proofs : []) {
    if (!['front','back'].includes(proof?.side) || seen.has(proof.side) || typeof proof.url !== 'string') continue;
    let url;
    try { url = new URL(proof.url); } catch { continue; }
    // Origin and exact object validation are enforced in the signing route.
    if (url.protocol !== 'https:' || url.username || url.password) continue;
    seen.add(proof.side);
    safeProofs.push({side:proof.side,url:proof.url});
  }
  return {
    id: review.requestId,
    customer_name: text(row.customer_name, 200),
    apparel_type: text(row.apparel_type, 80),
    apparel_size: text(row.apparel_size, 80),
    apparel_color: text(row.apparel_color, 80),
    status: text(row.status, 40),
    revision: Number.isSafeInteger(row.revision) && row.revision >= 0 ? row.revision : null,
    design_notes: text(row.design_notes, 1000),
    designer_notes: text(row.designer_notes, 2000),
    assigned_designer: text(row.assigned_designer, 200),
    created_at: typeof row.created_at === 'string' ? row.created_at : null,
    design_data: {source:'studio-v2',review_decision:review.reviewDecision},
    studio_review: {
      source: review.source, model_id: review.modelId,
      variants: review.garment.variants, prints: review.printing,
      quote: safeQuote, proofs: safeProofs,
      garment: review.garment, printing: review.printing, draft: review.draft,
      artwork: {count:review.artwork.count,private:true,previewReady:safeProofs.length > 0},
      editableSnapshotAvailable: false, productionApproved: false, checkoutAuthorized: false
    }
  };
}

module.exports = {safeDesignerResponse};
