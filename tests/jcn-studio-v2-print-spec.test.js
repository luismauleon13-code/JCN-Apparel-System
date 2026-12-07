const assert = require('node:assert/strict');
const test = require('node:test');
const { previewArtwork, specification } = require('../customer/js/jcn-studio-v2-print-spec');
const registry = require('../customer/js/jcn-studio-v2-garments');

const id = '05b19409-2c8c-421a-8446-6019ff531023';
const model = registry.resolve('jcn-classic-regular-tee-v1', 'T-Shirt', id);
const product = { id, model, name: 'Classic Regular', category: 'T-Shirt' };
const variant = { size: 'M', color: 'White', quantity: 2 };
const context = {
  save() {}, restore() {},
  measureText: () => ({ width: 100, actualBoundingBoxAscent: 28, actualBoundingBoxDescent: 4 })
};
const logo = { id: 1, name: 'Logo', kind: 'image', sourcePixels: { width: 300, height: 100 } };
// Fabricated values isolated to the calculation tests. The live measurement registry is empty.
const calibrated = {
  status: 'verified', source: 'Test-only measurement record',
  productId: id, modelId: model.id, chart: model.chart, side: 'front', sizes: ['M'], colors: ['White'],
  widthCm: 20, heightCm: 30, placement: { landmark: 'Test anchor', xCm: -10, yCm: 8 }, minDpi: 150
};

const specFor = ({ front = [logo], back = [], variants = [variant], records, garment = product } = {}) =>
  specification(garment, variants, previewArtwork(context, { front, back }), records);

test('an unmeasured chart lists actual image pixels without inventing placement, dimensions, or DPI', () => {
  const result = specFor();
  assert.equal(result.status, 'pending_measurements');
  assert.equal(result.productionReady, false);
  assert.deepEqual(result.garment, { id, name: product.name, category: product.category, modelId: model.id, chart: model.chart });
  const [front, back] = result.variants[0].zones;
  assert.equal(back.supported, true);
  assert.deepEqual(front.warnings, ['measurements_pending']);
  assert.equal(front.areaCm, null);
  assert.deepEqual(front.artwork[0], { id: 1, name: 'Logo', kind: 'image', sourcePixels: { width: 300, height: 100 },
    dimensionsCm: null, placementCm: null, artworkDpi: null, warnings: [] });
});

test('rotation triggers a side-specific production blocker and invisible layers are excluded', () => {
  const unrotated = { ...logo, y: 90 };
  const rotated = { ...unrotated, rotate: 90 };
  const result = specFor({ front: [unrotated], back: [rotated] });
  const [front, back] = result.variants[0].zones;
  assert.deepEqual(front.artwork[0].warnings, []);
  assert.deepEqual(back.artwork[0].warnings, ['outside_print_area']);
  assert.equal(result.status, 'blocked');
  assert.equal(result.productionReady, false);
  assert.equal(specFor({front: [{ ...rotated, hidden: true }], back: [{ ...rotated, opacity: 0 }]}).status, 'no_artwork');
});

test('the rotated axes of a verified rectangular chart determine physical dimensions and conservative DPI', () => {
  const result = specFor({ front: [{ ...logo, rotate: 90 }], records: [calibrated] });
  const zone = result.variants[0].zones[0];
  const item = zone.artwork[0];
  assert.deepEqual(zone.areaCm, { width: 20, height: 30 });
  assert.equal(zone.measurementSource, calibrated.source);
  assert.ok(Math.abs(item.dimensionsCm.width - 148 / 512 * 30) < 1e-10);
  assert.ok(Math.abs(item.dimensionsCm.height - 148 / 512 * 20 / 3) < 1e-10);
  assert.deepEqual(item.placementCm, { landmark: 'Test anchor', x: 0, y: 23 });
  assert.ok(Math.abs(item.artworkDpi.effective - 300 * 2.54 / item.dimensionsCm.width) < 1e-10);
  assert.deepEqual(item.warnings, ['below_minimum_dpi']);
  assert.equal(result.status, 'blocked');
  const higher = specFor({ front: [{ ...logo, sourcePixels: { width: 2400, height: 800 } }], records: [calibrated] });
  assert.equal(higher.status, 'pending_production_review');
  assert.equal(higher.productionReady, false);
});

test('calibration is scoped to one exact product, chart, side, size and color, with a single evidence record', () => {
  const mixed = specFor({ back: [logo], variants: [variant, { ...variant, size: 'L' }, { ...variant, color: 'Black' }],
    records: [calibrated] });
  assert.ok(mixed.variants[0].zones[0].areaCm);
  assert.equal(mixed.variants[0].zones[1].areaCm, null);
  assert.ok(mixed.variants.slice(1).every(entry => entry.zones.every(zone => !zone.areaCm)));
  for (const badRecord of [
    { ...calibrated, source: '' }, { ...calibrated, status: 'pending' }, { ...calibrated, widthCm: 0 },
    { ...calibrated, chart: 'another-chart' }, { ...calibrated, modelId: 'other-model' },
    { ...calibrated, productId: 'other-product' }, { ...calibrated, sizes: 'M' }
  ]) assert.equal(specFor({ records: [badRecord] }).variants[0].zones[0].areaCm, null);
  assert.equal(specFor({ records: [calibrated, calibrated] }).variants[0].zones[0].areaCm, null);
});

test('missing placement or process evidence holds production even when the print area is measured', () => {
  const records = [{ ...calibrated, minDpi: undefined }];
  const noMinimum = specFor({ records });
  assert.ok(noMinimum.variants[0].zones[0].artwork[0].artworkDpi);
  assert.equal(noMinimum.status, 'pending_requirements');
  const noPlacement = specFor({ records: [{ ...records[0], placement: null }] });
  assert.equal(noPlacement.variants[0].zones[0].artwork[0].placementCm, null);
  assert.equal(noPlacement.status, 'pending_measurements');
  assert.equal(noPlacement.productionReady, false);
});

test('a missing image or unassigned chart holds production and text is assessed without raster DPI', () => {
  const missing = specFor({ front: [{ ...logo, sourcePixels: undefined }] });
  assert.equal(missing.status, 'blocked');
  assert.deepEqual(missing.variants[0].zones[0].artwork[0].warnings, ['image_pixels_unavailable']);
  assert.equal(specFor({ garment: { ...product, model: null }, records: [calibrated] }).status, 'blocked');
  const text = specFor({ front: [{ id: 2, kind: 'text', text: 'Preview' }], records: [calibrated] });
  assert.equal(text.variants[0].zones[0].artwork[0].artworkDpi, null);
  assert.equal(text.status, 'pending_production_review');
});

test('an authored sleeve can use the same spec contract when the garment gains a sleeve print chart', () => {
  const withSleeve = { ...product, model: { ...model, printMaterials: { ...model.printMaterials, sleeveLeft: 'Fabric_Sleeve_Print' } } };
  const layers = previewArtwork(context, { front: [], back: [], sleeveLeft: [logo] });
  const result = specification(withSleeve, [variant], layers, [{ ...calibrated, side: 'sleeveLeft', minDpi: 40 }]);
  assert.equal(result.variants[0].zones[2].side, 'sleeveLeft');
  assert.ok(result.variants[0].zones[2].areaCm);
  assert.equal(result.variants[0].zones[0].areaCm, null);
});
