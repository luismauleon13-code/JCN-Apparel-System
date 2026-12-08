// Studio V2 — quote-only pricing. No approval, cart, order, upload or database writes.
// CommonJS, Node.js 18+.
const FORMATS = Object.freeze([
  'pocket_3x3',
  'pocket_3_5x3_5',
  'across_chest_4x12',
  'smaller_than_a4_8_2x6',
  'a4_8_2x11_6',
  'side_print_4x15',
  'a3_11_6x16_5',
  'a2_16x20'
]);
const ZONES = new Set(['front', 'back', 'left_sleeve', 'right_sleeve']);
const SIZES = new Set(['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class QuoteError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'QuoteError';
    this.status = status;
  }
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch { return []; }
  }
  return [];
}

function toCents(value, label, allowZero = false) {
  const n = Number(value);
  if (value === null || value === undefined || value === '' ||
      !Number.isFinite(n) || n < 0 || (!allowZero && n === 0) ||
      !Number.isSafeInteger(Math.round(n * 100)) ||
      Math.abs(n * 100 - Math.round(n * 100)) > 0.000001) {
    throw new QuoteError(`${label} must be a valid amount in PHP with at most two decimal places.`, 503);
  }
  return Math.round(n * 100);
}

function loadConfig(env) {
  const ids = String(env.JCN_STUDIO_V2_PRODUCT_IDS || '')
    .split(',').map(s => s.trim()).filter(Boolean);
  if (!ids.length || ids.some(id => !UUID.test(id))) {
    throw new QuoteError('Studio V2 product allowlist is not configured.', 503);
  }
  let raw;
  try { raw = JSON.parse(env.JCN_STUDIO_V2_PRINT_RATES_JSON || ''); }
  catch { throw new QuoteError('Studio V2 print rates JSON is not configured.', 503); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
      Object.keys(raw).length !== FORMATS.length ||
      Object.keys(raw).some(key => !FORMATS.includes(key))) {
    throw new QuoteError('Studio V2 print rates must specify exactly the approved DTF formats.', 503);
  }
  const ratesCents = Object.fromEntries(
    FORMATS.map(format => [format, toCents(raw[format], `Print rate ${format}`, true)])
  );
  return { ids: new Set(ids), ratesCents };
}

function validateInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new QuoteError('Invalid customization request.');
  }
  const productId = String(input.product_id || '');
  if (!UUID.test(productId)) throw new QuoteError('Invalid product ID.');
  if (!Array.isArray(input.variants) || input.variants.length < 1 || input.variants.length > 30) {
    throw new QuoteError('Choose between 1 and 30 size/color variants.');
  }
  const seenVariants = new Set();
  let totalQuantity = 0;
  const variants = input.variants.map(row => {
    if (!row || typeof row !== 'object') throw new QuoteError('Invalid variant.');
    const size = String(row.size || '').trim();
    const color = String(row.color || '').trim();
    const quantity = Number(row.quantity);
    if (!SIZES.has(size) || !color || color.length > 50 ||
        !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 30) {
      throw new QuoteError('Invalid size, color or quantity.');
    }
    const key = `${size}\u0000${color.toLowerCase()}`;
    if (seenVariants.has(key)) throw new QuoteError('Combine duplicate size/color variants.');
    seenVariants.add(key);
    totalQuantity += quantity;
    return { size, color, quantity };
  });
  if (totalQuantity > 30) throw new QuoteError('Maximum combined quantity is 30 for a quote.');
  if (!Array.isArray(input.prints) || input.prints.length < 1 || input.prints.length > 4) {
    throw new QuoteError('Choose 1 to 4 print zones.');
  }
  const seenZones = new Set();
  const prints = input.prints.map(row => {
    const zone = String(row?.zone || '').trim().toLowerCase();
    const format = String(row?.format || '').trim();
    if (!ZONES.has(zone) || !FORMATS.includes(format)) {
      throw new QuoteError('Unsupported print zone or DTF format.');
    }
    if (seenZones.has(zone)) throw new QuoteError('Only one print selection per zone is supported by this quote.');
    seenZones.add(zone);
    return { zone, format };
  });
  return { productId, variants, prints, totalQuantity };
}

function activeSale(p, now) {
  const percent = Number(p.sale_percent || 0);
  if (!Number.isFinite(percent) || percent <= 0 || percent >= 100) return 0;
  if (!p.sale_end) return percent;
  const raw = String(p.sale_end).trim();
  const cutoff = /^\d{4}-\d{2}-\d{2}$/.test(raw)
    ? Date.parse(`${raw}T23:59:59.999+08:00`)
    : Date.parse(raw);
  return Number.isFinite(cutoff) && cutoff >= now.getTime() ? percent : 0;
}

async function makeQuote({ supabase, env = process.env, input, now = new Date() }) {
  const config = loadConfig(env);
  const req = validateInput(input);
  if (!config.ids.has(req.productId)) throw new QuoteError('This product is not approved for Studio V2 quotes.', 403);
  if (!supabase || typeof supabase.from !== 'function') throw new QuoteError('Product lookup is unavailable.', 503);
  const { data: p, error } = await supabase.from('products')
    .select('id,title,category,price,sale_percent,sale_end,sizes,colors')
    .eq('id', req.productId).maybeSingle();
  if (error) throw new QuoteError('Unable to verify product details.', 503);
  if (!p || String(p.id) !== req.productId) throw new QuoteError('Product is no longer available.', 409);
  if (!/^(t-shirt|tshirt|tee)$/i.test(String(p.category || '').trim())) {
    throw new QuoteError('Only verified T-shirts can be quoted in this phase.', 409);
  }
  const colors = asArray(p.colors).map(s => String(s));
  const sizes = asArray(p.sizes);
  const neededBySize = new Map();
  const verified = req.variants.map(v => {
    const actualColor = colors.find(c => c.toLowerCase() === v.color.toLowerCase());
    if (!actualColor) throw new QuoteError('A selected product color is unavailable.', 409);
    neededBySize.set(v.size, (neededBySize.get(v.size) || 0) + v.quantity);
    return { ...v, color: actualColor };
  });
  for (const [size, required] of neededBySize) {
    const stockRow = sizes.find(s => s && s.size === size);
    const available = Number(stockRow?.qty);
    if (!Number.isSafeInteger(available) || available < required) {
      throw new QuoteError(`Insufficient stock for size ${size}.`, 409);
    }
  }
  const baseCents = toCents(p.price, 'Product price');
  const discount = activeSale(p, now);
  const garmentCents = Math.round(baseCents * (100 - discount) / 100);
  const printCents = req.prints.reduce((sum, p) => sum + config.ratesCents[p.format], 0);
  const unitCents = garmentCents + printCents;
  const subtotalCents = unitCents * req.totalQuantity;
  if (!Number.isSafeInteger(subtotalCents) || subtotalCents <= 0) {
    throw new QuoteError('Invalid calculated quote.', 503);
  }
  return {
    success: true,
    version: 1,
    source: 'studio-v2',
    status: 'estimate_only',
    purchasable: false,
    checkout_ready: false,
    approval_verified: false,
    product_id: p.id,
    product_title: p.title,
    currency: 'PHP',
    prints: req.prints,
    variants: verified.map(v => ({ ...v, unit_price: unitCents / 100,
      subtotal: (unitCents * v.quantity) / 100 })),
    total_quantity: req.totalQuantity,
    garment_unit_price: garmentCents / 100,
    print_unit_price: printCents / 100,
    unit_price: unitCents / 100,
    subtotal: subtotalCents / 100,
    shipping_included: false,
    blockers: [
      'Draft ownership, design revision and production artwork are not verified.',
      'Placement safety and proof approval are not verified.',
      'A dedicated server-approved Studio V2 cart/order workflow is not enabled.'
    ]
  };
}

module.exports = { makeQuote, validateInput, loadConfig, QuoteError, FORMATS };
