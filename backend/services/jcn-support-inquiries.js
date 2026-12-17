"use strict";

// Smart Support only: read-only, deterministic replies from verified data.
// The runtime supplies the customer identity from its claimed conversation.
const availability = require('../../shared/js/jcn-variant-availability');
const pricing = require('./jcn-chatbot-recommendations');
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const clean = value => String(value ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').trim().slice(0, 160);
const norm = value => clean(value).toLowerCase().replace(/[\u2010-\u2015]/g, '-');
const list = value => { try { const v = typeof value === 'string' ? JSON.parse(value) : value; return Array.isArray(v) ? v : []; } catch { return []; } };
const quantity = value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const answer = (category, reply) => ({success: true, mode: 'verified_support', category, reply});

function humanRequest(value) {
  const m = norm(value);
  if (/\b(?:no|not|don't|do not|ayaw|huwag)(?:\s+\w+){0,3}\s+(?:staff|human|agent|tao|cashier)\b/.test(m)) return false;
  return /^(?:human|staff|agent|tao)(?: please| po)?[.!?]?$/.test(m) ||
    /\b(?:staff|human|agent|cashier|tao|inventory staff|graphic designer)\b/.test(m) &&
    /\b(?:talk|speak|chat|connect|transfer|request|need|want|help|assistance|kausap|makakausap|kausapin|makipag-usap|makipagusap|usap)\b/.test(m);
}

function garment(m) {
  if (/\bhoodies?\b/.test(m)) return 'Hoodie';
  if (/\b(?:sweatshirts?|crewnecks?)\b/.test(m)) return 'Sweatshirt';
  if (/\bpolos?\b/.test(m)) return 'Polo Shirt';
  if (/\b(?:t-?shirts?|tees?|shirts?)\b/.test(m)) return 'T-Shirt';
  return null;
}
const orderTopic = m => /\b(?:orders?|track(?:ing)?|parcel|shipment|nasaan|paid|payment status|nagbayad|binayaran)\b/.test(m);
const designTopic = m => /\b(?:generate|draw|create|make|edit|resize|remove|gumawa|gawan|palitan|lagyan)\b/.test(m) && /\b(?:design|logo|artwork|shirt|hoodie|color|kulay)\b/.test(m);

function context(message, history = []) {
  const m = norm(message);
  let category = garment(m);
  let size = m.match(/(?<![a-z'])(3xl|2xl|xxxl|xxl|xl|xs|small|medium|large|s|m|l)(?![a-z'])/i)?.[1];
  const sizeAliases = {small: 'S', medium: 'M', large: 'L', '2xl': 'XXL', '3xl': 'XXXL'};
  size = size ? sizeAliases[size] || size.toUpperCase() : null;
  let color = m.match(/\b(black|white|navy(?: blue)?|red|blue|green|yellow|pink|gray|grey|beige|maroon|itim|puti|pula|asul)\b/)?.[1] || null;
  color = ({itim: 'black', puti: 'white', pula: 'red', asul: 'blue', grey: 'gray'})[color] || color;
  // Only customer utterances carry context. Reset at a different topic.
  for (const row of history.slice(-10).reverse()) {
    if (!['customer', 'user'].includes(row.senderType || row.role)) continue;
    const previous = norm(row.content);
    if (orderTopic(previous) || humanRequest(previous) || designTopic(previous)) break;
    const g = garment(previous);
    if (category && g && category !== g) break;
    const prior = context(previous);
    if (!garment(m)) { size ||= prior.size; color ||= prior.color; }
    if (g) { category ||= g; break; }
  }
  return {m, category, size, color};
}

async function read(query, signal) {
  const timeout = AbortSignal.timeout(5000);
  const result = await query.abortSignal(signal ? AbortSignal.any([signal, timeout]) : timeout);
  if (result.error || !Array.isArray(result.data)) throw new Error('Data unavailable');
  return result.data;
}

function stockSizeKey(value) {
  const key = norm(value);
  return ({xxl: '2xl', xxxl: '3xl'})[key] || key;
}

function stockLine(product, request) {
  const sizes = list(product.sizes);
  const colors = list(product.colors).filter(c => typeof c === 'string');
  if (request.color && !colors.some(c => norm(c) === request.color)) {
    return `${clean(product.title)}: ${request.color} is not a listed color. Its stock cannot be confirmed.`;
  }
  if (!sizes.length || sizes.some(s => !s || !clean(s.size) || !quantity(s.qty)) ||
      new Set(sizes.map(s => stockSizeKey(s.size))).size !== sizes.length ||
      !quantity(product.quantity) || sizes.reduce((n, s) => n + s.qty, 0) !== product.quantity) {
    return `${clean(product.title)}: stock requires verification; no quantity confirmed.`;
  }
  const selected = request.size ? sizes.filter(s => stockSizeKey(s.size) === stockSizeKey(request.size)) : sizes;
  if (!selected.length) return `${clean(product.title)}: size ${request.size} is not listed.`;
  if (product.inventory_mode === 'variant') {
    if (!availability.validMatrix(product)) return `${clean(product.title)}: exact color-size stock requires reconciliation; no quantity confirmed.`;
    const rows = product.variant_stock.filter(r => selected.some(s => s.size === r.size) && (!request.color || norm(r.color) === request.color));
    return `${clean(product.title)} — exact color-size stock: ` + rows.slice(0, 12).map(r => `${clean(r.color)} / ${clean(r.size)}: ${r.quantity}`).join('; ') + (rows.length > 12 ? '; more combinations in Shop Products' : '');
  }
  return `${clean(product.title)} — shared-size stock: ` + selected.slice(0, 12).map(s => `${clean(s.size)}: ${s.qty}`).join('; ') +
    '. These quantities are shared across listed colors; an exact color-size quantity is not recorded.';
}

async function catalogReply({message, history, supabase, signal}) {
  const request = context(message, history);
  const intent = require('./jcn-support-price-help').intent(message);
  const price = Boolean(intent) || /\b(?:price|prices|cost|magkano|presyo|budget|quote|estimate|how much)\b/.test(request.m) || /\b\d+\s*(?:pcs?|pieces?|piraso)\b/.test(request.m);
  const stock = /\b(?:stock|available|availability|meron|may|sizes?|colors?|kulay|sukat|natitira|left)\b/.test(request.m) || request.size || request.color;
  if (!price && !stock && !request.category) return null;
  if (!request.category) return answer('stock', 'Which garment would you like me to check: T-Shirt, Polo Shirt, Hoodie, or Sweatshirt? Include the size and color if known.');
  const rows = await read(supabase.from('products').select('id,title,category,price,sale_percent,sale_end,sizes,colors,quantity')
    .eq('category', request.category).order('id').limit(201), signal);
  // Never report catalog-wide absence based on a truncated scan.
  if (!rows.length) return answer('stock', `No ${request.category} products could be verified in the catalog.`);
  const named = rows.filter(p => clean(p.title).length > 2 && request.m.includes(norm(p.title)));
  const candidates = (named.length ? named : rows).filter(p => {
    if (intent?.budget == null) return true;
    const amount = pricing.price(p);
    return Number.isFinite(amount) && amount >= 0 &&
      (intent.exclusive ? amount < intent.budget : amount <= intent.budget);
  });

  if (!candidates.length) {
    return answer('pricing',
      'No matching price was verified among the checked products within your requested budget.');
  }

  const products = candidates.slice(0, 6);
  const lines = [];
  if (stock || !price) {
    const active = await read(supabase.rpc('jcn_active_variant_catalog_v1'), signal);
    const byId = new Map();
    for (const row of active) {
      if (!row?.product_id || row.inventory_mode !== 'variant' || byId.has(row.product_id)) throw new Error('Invalid stock');
      byId.set(row.product_id, row);
    }
    for (const p of products) {
      const v = byId.get(p.id);
      lines.push(stockLine(v ? {...p, ...v.snapshot, inventory_mode: 'variant', variant_stock: v.variant_stock} : p, request));
    }
    lines.push('Stock was checked for this reply and is not reserved. Availability can change before checkout.');
  }
  if (price) {
    // Reuse validated catalog budget intent.
    const qty = request.m.match(/\b(\d+)\s*(?:pcs?|pieces?|piraso)\b/);
    const count = qty ? Number(qty[1]) : 1;
    if (!Number.isSafeInteger(count) || count < 1 || count > 1000) return answer('pricing', 'Please choose a quantity from 1 to 1000 for a catalog subtotal.');
    for (const p of products) {
      const amount = p.price === null || p.price === '' || !Number.isFinite(Number(p.price)) || Number(p.price) < 0 ? NaN : pricing.price(p);
      if (!Number.isFinite(amount) || amount < 0) { lines.push(`${clean(p.title)}: price could not be verified.`); continue; }
      if (intent?.budget != null && (intent.exclusive ? amount >= intent.budget : amount > intent.budget)) continue;
      lines.push(`${clean(p.title)}: PHP ${amount.toFixed(2)} each` + (count > 1 ? `; ${count} pieces: PHP ${(Math.round(amount * 100) * count / 100).toFixed(2)}` : ''));
    }
    if (!lines.length) lines.push('No matching price was verified among the checked products.');
    lines.push('Catalog garment prices only. Printing, bulk discounts and delivery are confirmed separately at checkout.');
  }
  if (candidates.length > products.length && !named.length) lines.push('Showing up to six products. Give the product name to narrow the inquiry.');
  return answer(price ? 'pricing' : 'stock', lines.join('\n'));
}

async function orderReply({message, history = [], customerId, supabase, signal}) {
  const m = norm(message);
  const previous = history.filter(r => ['user', 'customer'].includes(r.role || r.senderType)).at(-1)?.content || '';
  if (!orderTopic(m) && !(UUID.test(m)) && !(/\b(?:payment|tracking|status|bayad)\b/.test(m) && orderTopic(norm(previous)))) return null;
  if (!UUID.test(String(customerId)) || String(customerId).match(UUID)?.[0] !== customerId) throw new Error('Identity unavailable');
  let id = m.match(UUID)?.[0];
  let orderNumber = message.match(/\bJCN-[A-Z0-9-]+\b/i)?.[0]?.toUpperCase() ||
    message.match(/\b(?:order|reference)(?:\s+(?:id|number|no\.?))?\s*[:#]\s*([A-Z0-9-]{1,80})\b/i)?.[1];
  if (!id && !orderNumber && /\b(?:that|its|it|same|payment|tracking|status|bayad)\b/.test(m)) {
    id = previous.match(UUID)?.[0];
    orderNumber = previous.match(/\bJCN-[A-Z0-9-]+\b/i)?.[0]?.toUpperCase();
  }
  let query = supabase.from('orders').select('id,order_number,status,payment_status,payment_method,total_amount,tracking_number,courier,tracking_status,tracking_updated_at,created_at')
    .eq('user_id', customerId);
  if (id) query = query.eq('id', id);
  else if (orderNumber) query = query.eq('order_number', orderNumber);
  const rows = await read(query.order('created_at', {ascending: false}).limit(3), signal);
  if (!rows.length) return answer('order', 'No matching order was found in your account. Check the order reference in My Orders.');
  const lines = rows.map(row => {
    const parts = [`Order ${clean(row.order_number || row.id)}`, `Status: ${clean(row.status) || 'not recorded'}`, `Payment: ${clean(row.payment_status) || 'not recorded'} (${clean(row.payment_method) || 'method not recorded'})`];
    if (row.total_amount !== null && row.total_amount !== '' && Number.isFinite(Number(row.total_amount)) && Number(row.total_amount) >= 0) parts.push(`Recorded total: PHP ${Number(row.total_amount).toFixed(2)}`);
    parts.push(row.tracking_number ? `Tracking: ${clean(row.tracking_number)}; courier: ${clean(row.courier) || 'not recorded'}; last recorded status: ${clean(row.tracking_status) || 'not recorded'}` : 'No tracking number recorded yet.');
    if (row.tracking_updated_at && Number.isFinite(Date.parse(row.tracking_updated_at))) parts.push(`Tracking last updated: ${new Date(row.tracking_updated_at).toISOString()}`);
    return parts.join('\n');
  });
  if (!id && !orderNumber) lines.unshift('Your latest recorded orders (up to three):');
  lines.push('These are current account records, not a live courier update or a new payment confirmation. Open My Orders for full details.');
  return answer('order', lines.join('\n\n'));
}

// JCN NATURAL LANGUAGE INQUIRY - BEGIN

function normalizeInquiryMessage(value) {

  return String(value ?? "")
    .replace(/\b(?:magkno|mgkano|magknao|mag\s+kano)\b/gi, "magkano")
    .replace(/^(?:(?:hi|hello|hey)\s+)?hm\b/i, "how much")
    .replace(/\b(?:customze|custmize|costumize)\b/gi, "customize")
    .replace(/\s+/g, " ")
    .trim();

}

function customizationInquiry(message) {

  const m = norm(normalizeInquiryMessage(message));

  // Keep order and payment inquiries separate.

  if (
    orderTopic(m) ||
    humanRequest(m) ||
    /\b(?:refund|cancel|paypal|cod|payment|bayad)\b/.test(m)
  ) {
    return null;
  }

  const priceAsk =
    /\b(?:magkano|presyo|price|pricing|cost|budget|quote|estimate|how much)\b/.test(m);

  const customAsk =
    /\b(?:custom|customize|customized|customizing|customization|customise|customised|customisation|print|printing|magpaprint|magpapagawa|magpagawa|ipagawa|ipaprint|pagawa)\b/.test(m);

  const serviceAsk =
    /\b(?:pwede|puwede|gusto|paano|can|want|how)\b/.test(m);

  if (!customAsk || (!priceAsk && !serviceAsk)) {
    return null;
  }

  const taglish =
    /\b(?:magkano|presyo|po|pwede|puwede|gusto|paano|damit|magpaprint|magpagawa|magpapagawa|ipagawa|pagawa)\b/.test(m);

  const selectedGarment = garment(m);

  const reply = taglish
    ? [
        "Hello po! Depende ang customization price sa napiling damit at printing requirements.",
        "",
        "Para makapagbigay ng estimate, kailangan natin ang:",
        "",
        "1. Uri ng damit",
        "2. Quantity o bilang ng pieces",
        "3. Print size",
        "4. Print placement (front o back)",
        "",
        selectedGarment
          ? "Napili ninyo: " + selectedGarment + ". Ilang pieces po ang kailangan ninyo?"
          : "Anong klaseng damit po ang gusto ninyo: T-Shirt, Polo Shirt, Hoodie, o Sweatshirt?",
        "",
        "Ang final price ay makikita sa Customization at Checkout."
      ].join("\n")
    : [
        "Hello! Customization prices depend on your selected garment and printing requirements.",
        "",
        "For an estimate, please provide:",
        "",
        "1. Garment type",
        "2. Quantity",
        "3. Print size",
        "4. Print placement (front or back)",
        "",
        selectedGarment
          ? "Selected garment: " + selectedGarment + ". How many pieces do you need?"
          : "Which garment would you like: T-Shirt, Polo Shirt, Hoodie, or Sweatshirt?",
        "",
        "Final pricing is confirmed in Customization and Checkout."
      ].join("\n");

  return answer(priceAsk ? "pricing" : "general", reply);
}

// JCN NATURAL LANGUAGE INQUIRY - END

function createSupportInquiryHandler({supabase}) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const message = req.body?.message;
    if (typeof message !== 'string' || !message.trim() || message.length > 600) return res.status(400).json({success: false, message: 'Enter 1 to 600 characters.'});
    const input = {message, history: Array.isArray(req.body.history) ? req.body.history.slice(-10) : [], customerId: req.customer?.id, supabase, signal: req.signal};
    try {
      if (humanRequest(message)) return res.json(answer('general', 'Staff assistance is routed automatically. A connection is confirmed when the conversation shows a human agent.'));
      const customReply = customizationInquiry(message);

      if (customReply) return res.json(customReply);

      if (designTopic(norm(message))) return res.json(answer('general', 'Please open Customization to create or edit a design. Smart Support handles product, stock, payment, order inquiries and staff assistance.'));
      const reply =
        await orderReply(input) ||
        await catalogReply({
          ...input,
          message: normalizeInquiryMessage(message)
        });
      if (reply) return res.json(reply);
      if (/\b(?:payment|paypal|cod|bayad)\b/.test(norm(message))) return res.json(answer('payment', 'Checkout shows the available payment methods. To check a payment already made, ask for your order payment status or provide its order reference. Do not send passwords, OTPs or card details here.'));
      return res.json(answer('general', 'I can check current garment stock and catalog prices, your order/payment/tracking records, or connect you with available customer service staff automatically. What would you like to check?'));
    } catch {
      return res.json(answer('general', 'I cannot verify those records right now. Please try again, check Shop Products or My Orders, or try again when customer support is available.'));
    }
  };
}

module.exports = {createSupportInquiryHandler, humanRequest, context, stockLine, catalogReply, orderReply};
