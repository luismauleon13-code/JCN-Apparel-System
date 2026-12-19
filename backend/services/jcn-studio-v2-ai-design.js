'use strict';

const { validPngBytes } = require('./jcn-studio-v2-png-validator');
const availability = require('../../shared/js/jcn-variant-availability');

const styles = new Set(['minimal', 'streetwear', 'vintage', 'illustration', 'typographic']);
const sides = new Set(['front', 'back']);
const hexColor = /^#[a-f\d]{6}$/i;
const maxArtworkBytes = 3_000_000;
const maxResults = 3;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

class ImageGenerationError extends Error {}

async function validSelection(input, garment, readCatalog) {
  if (typeof input?.productId !== 'string' || !uuid.test(input.productId) ||
      !Array.isArray(input.variants) || !input.variants.length || input.variants.length > 20 ||
      !input.variants.every(item => item && typeof item.size === 'string' && typeof item.color === 'string' &&
        Number.isSafeInteger(item.quantity) && item.quantity > 0)) return false;
  const { products } = await readCatalog();
  const product = products.find(row => row.id === input.productId);
  if (!product?.studio_model_id || product.studio_model_id !== input.modelId ||
      product.category !== garment.category) return false;
  const seen = new Set();
  let total = 0;
  let active = false;
  for (const [index, item] of input.variants.entries()) {
    const key = JSON.stringify([item.size, item.color.toLowerCase()]);
    if (seen.has(key) || item.quantity > availability.remaining(product, item.size, item.color, input.variants, index)) {
      return false;
    }
    seen.add(key);
    total += item.quantity;
    if (item.color === garment.color && item.size === input.size) active = true;
  }
  return active && total <= 30;
}

function boundedText(input, length) {
  if (typeof input !== 'string' || input.length > length) return null;
  const value = input.trim();
  return value && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)
    ? value : null;
}

function normalizeRequest(body) {
  const prompt = boundedText(body?.prompt, 600);
  const category = boundedText(body?.garment?.category, 80);
  const color = boundedText(body?.garment?.color, 80);
  const { style, placement, palette } = body ?? {};
  if (!prompt || !category || !color || !styles.has(style) || !sides.has(placement) ||
      !Array.isArray(palette) || palette.length !== 3 ||
      !palette.every(ink => typeof ink === 'string' && hexColor.test(ink))) {
    return null;
  }
  return { prompt, style, placement, garment: { category, color }, palette: palette.map(ink => ink.toLowerCase()) };
}

// Providers implement generate(request, { signal }) and return up to three original PNG Buffers.
// The combined byte budget keeps the JSON response small enough for the existing deployment.
function encodeResults(images) {
  if (!Array.isArray(images) || images.length > maxResults) {
    throw new Error('Invalid AI artwork response.');
  }
  const originals = Array.from(images);
  if (!originals.every(image => Buffer.isBuffer(image)) ||
      originals.reduce((bytes, image) => bytes + image.length, 0) > maxArtworkBytes ||
      !originals.every(validPngBytes)) {
    throw new Error('Invalid AI artwork response.');
  }
  return originals.map(image => ({ mimeType: 'image/png', base64: image.toString('base64') }));
}

module.exports = { normalizeRequest, encodeResults, ImageGenerationError, validSelection, uuid };
