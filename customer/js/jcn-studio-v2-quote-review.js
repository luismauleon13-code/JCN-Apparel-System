/* JCN Personal Fit Studio V2 — server quotation review (non-purchasable).
   Do not use this estimate as a cart price or order authorization. */
(() => {
  'use strict';

  const SUPPORTED = Object.freeze([
    { key: 'pocket_3x3', width: 3, height: 3 },
    { key: 'pocket_3_5x3_5', width: 3.5, height: 3.5 },
    { key: 'across_chest_4x12', width: 4, height: 12 },
    { key: 'smaller_than_a4_8_2x6', width: 8.2, height: 6 },
    { key: 'a4_8_2x11_6', width: 8.2, height: 11.6 },
    { key: 'side_print_4x15', width: 4, height: 15 },
    { key: 'a3_11_6x16_5', width: 11.6, height: 16.5 },
    { key: 'a2_16x20', width: 16, height: 20 }
  ]);

  function formatKey(selection, dtf) {
    if (typeof selection !== 'string' || !selection) return null;
    const direct = SUPPORTED.find(row => row.key === selection);
    if (direct) return direct.key;
    const selected = dtf?.find?.(selection) ||
      dtf?.formats?.find?.(row => row.id === selection);
    if (!selected) throw new Error(`Unknown DTF format: ${selection}`);
    const width = Number(selected.widthIn);
    const height = Number(selected.heightIn);
    const matched = SUPPORTED.find(row =>
      Math.abs(row.width - width) < 0.02 && Math.abs(row.height - height) < 0.02
    );
    if (!matched) throw new Error('Selected DTF dimensions are not supported by the server quote.');
    return matched.key;
  }

  function makePayload(review, dtf) {
    if (review?.purchasable !== false || review?.source !== 'studio-v2') {
      throw new Error('A saved Studio V2 design is required.');
    }
    if (!review.localDraft?.id || !Number.isInteger(review.localDraft.revision)) {
      throw new Error('Save the design before requesting a quotation.');
    }
    if (!review.productId || !Array.isArray(review.variants) || !review.variants.length) {
      throw new Error('Select a T-shirt and at least one size/color quantity.');
    }
    const printing = review.printing;
    if (!printing || typeof printing !== 'object') {
      throw new Error('DTF print selection is unavailable in the saved design.');
    }
    const prints = [];
    for (const [field, zone] of [
      ['front', 'front'], ['back', 'back'],
      ['left_sleeve', 'left_sleeve'], ['right_sleeve', 'right_sleeve']
    ]) {
      const raw = printing[field];
      if (raw === null || raw === undefined || raw === '' || raw === 'none') continue;
      prints.push({ zone, format: formatKey(raw, dtf) });
    }
    if (!prints.length) {
      throw new Error('Choose a DTF print format for the artwork before requesting a quote.');
    }
    return {
      product_id: review.productId,
      variants: review.variants.map(({ size, color, quantity }) => ({ size, color, quantity })),
      prints
    };
  }

  const api = Object.freeze({ formatKey, makePayload });
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  window.JCNStudioV2QuoteReview = api;

  const original = document.getElementById('reviewButton');
  if (!original || document.getElementById('jcnV2QuoteReviewButton')) return;

  const button = document.createElement('button');
  button.id = 'jcnV2QuoteReviewButton';
  button.type = 'button';
  button.className = original.className;
  button.textContent = 'Review Server Quote';
  button.title = 'Request a non-purchasable estimate for your saved design';
  original.insertAdjacentElement('afterend', button);

  const status = document.createElement('p');
  status.id = 'jcnV2QuoteReviewStatus';
  status.setAttribute('role', 'status');
  button.insertAdjacentElement('afterend', status);

  const dialog = document.createElement('dialog');
  dialog.id = 'jcnV2QuoteReviewDialog';
  dialog.setAttribute('aria-label', 'Studio V2 server quotation');
  dialog.style.cssText = 'max-width:min(560px,94vw);width:100%;max-height:85vh;overflow:auto;border-radius:14px;padding:22px;background:#181818;color:#fff;border:1px solid #d4ad48;';
  const heading = document.createElement('h2');
  heading.textContent = 'Studio V2 — Server Quotation';
  const details = document.createElement('div');
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = 'Back to Studio';
  close.addEventListener('click', () => dialog.close());
  dialog.append(heading, details, close);
  document.body.append(dialog);

  function line(label, value) {
    const p = document.createElement('p');
    const strong = document.createElement('strong');
    strong.textContent = `${label}: `;
    p.append(strong, document.createTextNode(String(value)));
    return p;
  }
  const money = value => new Intl.NumberFormat('en-PH', {
    style: 'currency', currency: 'PHP'
  }).format(Number(value));
  function showQuote(quote) {
    details.replaceChildren();
    details.append(
      line('Product', quote.product_title),
      line('Quantity', quote.total_quantity),
      line('Garment per unit', money(quote.garment_unit_price)),
      line('DTF prints per unit', money(quote.print_unit_price)),
      line('Additional design charge', money(0)),
      line('Unit estimate', money(quote.unit_price)),
      line('Subtotal (before shipping)', money(quote.subtotal))
    );
    for (const variant of quote.variants || []) {
      details.append(line(`${variant.size} / ${variant.color} × ${variant.quantity}`,
        money(variant.subtotal)));
    }
    for (const print of quote.prints || []) details.append(line('Print placement', `${print.zone} / ${print.format}`));
    if (quote.total_quantity >= 10) {
      details.append(line('Bulk downpayment preview', money(Math.ceil(quote.subtotal * 100 / 2) / 100)),
        line('Payment policy', '50% of approved customized items; regular items and shipping paid in full. COD unavailable. Final amount requires designer approval.'));
    }
    details.append(line('Status', 'Estimate only — NOT APPROVED FOR CHECKOUT'));
    for (const blocker of quote.blockers || []) details.append(line('Required before cart', blocker));
    if (typeof dialog.showModal === 'function') dialog.showModal();
  }

  button.addEventListener('click', async () => {
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = 'Reading saved design and requesting verified estimate…';
    try {
      const token = localStorage.getItem('customerToken');
      if (!token) throw new Error('Sign in as a customer before requesting a quotation.');
      const bridge = window.JCNStudioDraftBridge;
      if (typeof bridge?.readForReview !== 'function') {
        throw new Error('Saved-design review bridge is unavailable.');
      }
      const saved = await bridge.readForReview();
      const contract = window.JCNStudioCartContract;
      if (typeof contract?.prepare !== 'function') {
        throw new Error('Studio V2 cart review contract is unavailable.');
      }
      const review = contract.prepare(saved);
      const payload = makePayload(review, window.JCNStudioDTF);
      const localAPI = ['localhost', '127.0.0.1'].includes(location.hostname) &&
        location.port === '5500' ? (window.location.origin + "") : '';
      const response = await fetch(`${localAPI}/api/customer/studio-v2/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
        cache: 'no-store'
      });
      const quote = await response.json().catch(() => ({}));
      if (!response.ok || !quote.success) {
        throw new Error(quote.message || `Quote request failed (HTTP ${response.status}).`);
      }
      if (quote.source !== 'studio-v2' || quote.purchasable !== false ||
          quote.checkout_ready !== false || quote.status !== 'estimate_only') {
        throw new Error('Unexpected server quote status; checkout remains blocked.');
      }
      status.textContent = 'Server estimate ready. This is not a cart or order confirmation.';
      showQuote(quote);
    } catch (error) {
      status.textContent = `Quotation unavailable: ${error.message}`;
    } finally {
      button.disabled = false;
    }
  });
})();
