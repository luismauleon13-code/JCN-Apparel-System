const assert = require('node:assert/strict');
const test = require('node:test');
const artwork = require('../customer/js/jcn-studio-v2-artwork.js');

function createCanvas(width, metrics) {
  const calls = [];
  const canvas = { width, height: width };
  const context = { canvas, measureText: () => metrics };
  for (const name of ['save', 'restore', 'translate', 'scale', 'rotate', 'fillText', 'strokeText', 'drawImage', 'setLineDash', 'strokeRect']) {
    context[name] = (...args) => calls.push([name, ...args]);
  }
  canvas.getContext = () => context;
  return { canvas, context, calls };
}

test('editor and garment use the same glyph origin and width cap', () => {
  const metrics = {
    width: 625,
    actualBoundingBoxLeft: 3,
    actualBoundingBoxRight: 621,
    actualBoundingBoxAscent: 34,
    actualBoundingBoxDescent: 8
  };
  const editor = createCanvas(0, metrics);
  const garment = createCanvas(artwork.resolution, metrics);
  const layer = { kind: 'text', text: 'Long centered wordmark', x: 28, y: 61, scale: 150, rotate: -30 };
  const widthPercent = artwork.paintTextSprite(editor.canvas, layer);
  artwork.paint(garment.context, layer);

  assert.ok(widthPercent < 91);
  assert.ok(widthPercent > 89);
  const stamps = (calls) => calls.filter(([name]) => name === 'fillText' || name === 'strokeText');
  assert.deepEqual(stamps(garment.calls), stamps(editor.calls));
  assert.deepEqual(garment.calls.find(([name]) => name === 'translate'), ['translate', 286.72, 624.64]);
  assert.deepEqual(garment.calls.find(([name]) => name === 'rotate'), ['rotate', -Math.PI / 6]);
  assert.deepEqual(garment.calls.find(([name, x]) => name === 'scale' && x === 1.5), ['scale', 1.5, 1.5]);
  assert.deepEqual(garment.calls.filter(([name]) => name === 'scale').at(-1), editor.calls.filter(([name]) => name === 'scale').at(-1));
});

test('portrait and landscape images fit the normalized image square', () => {
  for (const [width, height] of [[300, 100], [100, 300]]) {
    const { context, calls } = createCanvas(artwork.resolution);
    const image = { naturalWidth: width, naturalHeight: height };
    artwork.paint(context, { kind: 'image', x: 75, y: 25, scale: 80, opacity: 35 }, image);
    const [, , x, y, w, h] = calls.find(([name]) => name === 'drawImage');
    assert.ok(Math.abs(w / h - width / height) < Number.EPSILON);
    assert.ok(Math.abs(Math.max(w, h) * 100 / 512 - artwork.imageWidth) < 1e-10);
    assert.equal(x, -w / 2);
    assert.equal(y, -h / 2);
    assert.equal(context.globalAlpha, 0.35);
  }
});

test('layer geometry is shared and bounded for 2D and 3D', () => {
  assert.deepEqual(artwork.transform({ x: -1, y: 101, scale: '125', rotate: 180, opacity: 0 }), {
    x: 0, y: 100, scale: 1.25, rotation: 180, opacity: 0
  });
  assert.deepEqual(artwork.transform({ x: NaN, scale: Infinity }), {
    x: 50, y: 50, scale: 1, rotation: 0, opacity: 1
  });
});

test('surface hit tests honor paint order, rotation, opacity, and actual image proportions', () => {
  const { context } = createCanvas(artwork.resolution);
  const image = { naturalWidth: 300, naturalHeight: 100 };
  const under = { kind: 'image', x: 50, y: 50, scale: 200 };
  const top = { kind: 'image', x: 50, y: 50, scale: 100, rotate: 90, locked: true };
  const hidden = { ...top, hidden: true };
  const transparent = { ...top, opacity: 0 };
  const layers = [under, top, hidden, transparent].map(layer => ({ layer, image }));
  assert.deepEqual(artwork.hitLayers(context, layers, { x: 50, y: 59 }), [top, under]);
  assert.deepEqual(artwork.hitLayers(context, layers, { x: 50, y: 61 }), [top]);
  assert.deepEqual(artwork.hitLayers(context, layers, { x: 61, y: 50 }), [under]);
  assert.deepEqual(artwork.hitLayers(context, [{ layer: top, image }], { x: 56, y: 50 }), []);
  assert.deepEqual(artwork.hitLayers(context, [{ layer: top, image }], { x: 56, y: 50 }, 2), [top]);
  assert.deepEqual(artwork.hitLayers(context, layers, { x: 90, y: 90 }), []);
});

test('the selection outline uses the same centered, rotated footprint as the painted layer', () => {
  const { context, calls } = createCanvas(artwork.resolution);
  const image = { width: 300, height: 100 };
  artwork.paintSelection(context, { kind: 'image', x: 25, y: 75, scale: 200, rotate: 90 }, image);
  assert.deepEqual(calls.find(([name]) => name === 'translate'), ['translate', 256, 768]);
  assert.deepEqual(calls.find(([name]) => name === 'rotate'), ['rotate', Math.PI / 2]);
  const [, x, y, width, height] = calls.find(([name]) => name === 'strokeRect');
  assert.equal(x, -width / 2);
  assert.equal(y, -height / 2);
  assert.equal(width, 310);
  assert.ok(Math.abs(height - (296 / 3 + 14)) < 1e-10);
});

test('print-area warnings follow the rendered scale and rotation and ignore hidden artwork', () => {
  const { context } = createCanvas(artwork.resolution);
  const image = { width: 300, height: 100 };
  const layer = { kind: 'image', x: 50, y: 90, scale: 100 };
  const outside = changes => artwork.crossesPrintArea(artwork.footprint(context, { ...layer, ...changes }, image));
  assert.equal(outside({}), false);
  assert.equal(outside({ rotate: 90 }), true);
  assert.equal(outside({ rotate: 90, hidden: true }), false);
  assert.equal(outside({ scale: 220, x: 20, y: 50 }), true);
  assert.equal(outside({ scale: 220, x: 20, y: 50, opacity: 0 }), false);
});

test('handle values resize proportionally and keep rotation continuous through the angle seam', () => {
  const unitVector = degrees => ({ x: Math.cos(degrees * Math.PI / 180), y: Math.sin(degrees * Math.PI / 180) });
  assert.equal(artwork.handleValue('scale', 120, { x: 2, y: 0 }, { x: 3, y: 0 }), 180);
  assert.equal(artwork.handleValue('rotate', 0, { x: 1, y: 0 }, { x: 0, y: 1 }), 90);
  assert.ok(Math.abs(artwork.handleValue('rotate', 5, unitVector(179), unitVector(-179)) - 7) < 1e-9);
  assert.equal(artwork.handleValue('rotate', 170, { x: 1, y: 0 }, { x: 0, y: 1 }), -100);
});
