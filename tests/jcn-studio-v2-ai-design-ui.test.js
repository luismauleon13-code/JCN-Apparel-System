'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { PNG } = require('pngjs');
const chat = require('../customer/js/jcn-chat-design');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const panelSource = read('customer/js/jcn-studio-v2-ai-design.js');
const png = PNG.sync.write({ width: 1, height: 1, data: Buffer.from([20, 70, 200, 255]) });
const result = { mimeType: 'image/png', base64: png.toString('base64') };
const garment = {
  productId: 'shirt-1', modelId: 'shirt-v1', revision: 0,
  category: 'T-Shirt', color: 'Black', colorHex: '#161616',
  size: 'M', variants: [{size:'M', color:'Black', quantity:1}]
};

class Element {
  constructor() {
    this.children = [];
    this.dataset = {};
    this.handlers = new Map();
    this.style = { setProperty() {}, removeProperty() {} };
  }
  addEventListener(name, handler) { this.handlers.set(name, handler); }
  fire(name) { return this.handlers.get(name)?.({ preventDefault() {} }); }
  replaceChildren(...children) {
    this.children = children;
    this.value = children[0]?.value ?? '';
  }
  append(...children) { this.children.push(...children); }
  setAttribute() {}
  getAttribute() { return null; }
  removeAttribute(name) { delete this[name]; }
}

async function panel(capabilities, reply) {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const dialog = get('jcnAIConfirm');
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  const form = get('jcnAIForm');
  const fire = form.fire.bind(form);
  form.fire = name => {
    const response = fire(name);
    if (name === 'submit' && dialog.open) return get('jcnAIProceed').fire('click');
    return response;
  };
  if (capabilities.paid && !capabilities.credits) capabilities.credits = { limit:3, remaining:3 };
  get('jcnAIStyle').value = 'vintage';
  get('jcnAIPrompt').value = '';
  const classes = new Set();
  get('jcnAIAssistantTool').parentElement = { classList: { add: name => classes.add(name), remove: name => classes.delete(name) } };
  let context = garment;
  const imports = [];
  const revoked = [];
  let url = 0;
  const requests = [];
  const window = new Element();
  let step = 'design';
  let signedIn = true;
  window.JCNStudio3DBridge = { step: () => step };
  window.JCNStudioPhase1State = { canContinue: () => step === 'design' };
  window.JCNStudioDesign = { side: () => 'front' };
  window.JCNStudioAIDesign = {
    artworkContext: () => context,
    async applyArtwork(input) {
      imports.push(input);
      return { side: input.placement };
    }
  };
  vm.runInNewContext(panelSource, {
    window, crypto, localStorage: { getItem: () => signedIn ? 'customer-token' : null }, Blob, Uint8Array, atob, AbortController, AbortSignal,
    document: { getElementById: get, createElement: () => new Element(), createTextNode: text => text },
    URL: { createObjectURL: () => 'blob:generated-' + ++url, revokeObjectURL: value => revoked.push(value) },
    Option: class { constructor(text, value) { this.text = text; this.value = String(value); } },
    fetch: async (url, options) => {
      assert.equal(options.headers.Authorization, 'Bearer customer-token');
      if (url.endsWith('/status')) return { ok: true, json: async () => capabilities };
      assert.ok(url.endsWith('/generate'));
      assert.equal(options.headers['X-JCN-Confirm'], 'one-credit');
      requests.push({ body: JSON.parse(options.body), signal: options.signal });
      return reply();
    }
  });
  await new Promise(resolve => setImmediate(resolve));
  return {
    get, classes, imports, revoked, requests,
    select(next) { context = next; window.fire('jcn:studio3d-selection'); },
    navigate(next) {
      step = next;
      context = next === 'design' ? garment : null;
      window.fire('jcn:studio3d-selection');
    },
    signOut() { signedIn = false; },
    side(side) { window.handlers.get('jcn:studio3d-edit-side')({ detail: { side } }); }
  };
}

function enterPrompt(get) {
  get('jcnAIPrompt').value = 'Guhit ng alon para sa surf club';
  get('jcnAIPlacement').value = 'back';
  get('jcnAIForm').fire('input');
}

test('The assistant rail stays hidden by default and shows a disabled generation control without a provider', async () => {
  const disabled = await panel({ enabled: false, available: false });
  assert.equal(disabled.get('jcnAIAssistantTool').hidden, true);
  assert.equal(disabled.classes.has('jcn-ai-enabled'), false);
  const { get, classes, requests } = await panel({ enabled: true, available: false });
  assert.equal(get('jcnAIAssistantTool').hidden, false);
  assert.equal(classes.has('jcn-ai-enabled'), true);
  enterPrompt(get);
  await get('jcnAIForm').fire('submit');
  assert.equal(requests.length, 0);
  assert.equal(get('jcnAIGenerate').disabled, true);
  assert.equal(get('jcnAIStatus').textContent, 'Image generation is currently unavailable.');
});

test('The assistant uses garment-specific inks and applies a selected original variation on the requested side', async () => {
  const alternate = PNG.sync.write({ width: 1, height: 1, data: Buffer.from([190, 160, 25, 255]) });
  const { get, imports, revoked, requests, select } = await panel({ enabled: true, available: true, paid: true },
    () => ({ ok: true, json: async () => ({ results: [result, { ...result, base64: alternate.toString('base64') }] }) }));
  enterPrompt(get);
  assert.equal(get('jcnAIApply').disabled, true);
  const generation = get('jcnAIForm').fire('submit');
  assert.match(get('jcnAIStatus').textContent, /Generating/);
  assert.equal(get('jcnAIGenerate').disabled, true);
  await generation;
  assert.deepEqual(requests[0].body, {
    prompt: 'Guhit ng alon para sa surf club',
    style: 'vintage', placement: 'back', garment: { category: 'T-Shirt', color: 'Black' },
    palette: ['#FCF1D6', '#BFE4DA', '#F3CC65'],
    selection: { productId: garment.productId, modelId: garment.modelId, size: garment.size, variants: garment.variants }
  });
  assert.equal(get('jcnAIVariationLabel').hidden, false);
  assert.equal(get('jcnAIPreview').hidden, false);
  get('jcnAIVariation').value = '1';
  get('jcnAIVariation').fire('change');
  assert.deepEqual(revoked, ['blob:generated-1']);
  await get('jcnAIApply').fire('click');
  assert.equal(imports[0].placement, 'back');
  assert.equal(imports[0].context, garment);
  assert.deepEqual(Buffer.from(await imports[0].blob.arrayBuffer()), alternate);
  assert.equal(get('jcnAIApply').disabled, true);
  select({ ...garment, color: 'White', colorHex: '#FFFFFF' });
  assert.equal(get('jcnAIPreview').hidden, true);
  assert.match(get('jcnAIPaletteLabel').textContent, /White/);
  assert.equal(get('jcnAIPalette').children[0].children[1], '#191611');
});

test('The assistant handles empty, invalid, failed, and stale responses', async () => {
  let complete;
  let response = { ok: true, json: async () => ({ results: [] }) };
  const { get, select, requests } = await panel({ enabled: true, available: true, paid: true }, () => response);
  enterPrompt(get);
  await get('jcnAIForm').fire('submit');
  assert.match(get('jcnAIStatus').textContent, /No designs/);
  response = { ok: true, json: async () => ({ results: [{ ...result, base64: 'AAA=' }] }) };
  await get('jcnAIForm').fire('submit');
  assert.equal(get('jcnAIStatus').dataset.error, 'true');
  response = { ok: false, status: 504, json: async () => ({ code: 'timeout' }) };
  await get('jcnAIForm').fire('submit');
  assert.match(get('jcnAIStatus').textContent, /timed out/);
  response = new Promise(resolve => { complete = resolve; });
  const stale = get('jcnAIForm').fire('submit');
  select(null);
  assert.equal(requests.at(-1).signal.aborted, true);
  complete({ ok: true, json: async () => ({ results: [result] }) });
  await stale;
  assert.equal(get('jcnAIPreview').hidden, true);
  assert.equal(get('jcnAIApply').disabled, true);
});

test('One prompt survives apparel navigation and paid activation stays independent of provider availability', async () => {
  const app = await panel({ enabled: true, available: true, paid: false });
  app.navigate('shirt');
  enterPrompt(app.get);
  const form = app.get('jcnAIForm');
  assert.equal(app.get('jcnAIStart').hidden, false);
  assert.equal(app.get('jcnAIStartForm').children.at(-1), form);
  assert.equal(app.get('jcnAIGenerate').textContent, 'Choose Size & Color');
  app.navigate('design');
  assert.equal(app.get('jcnAIDockForm').children.at(-1), form);
  assert.equal(app.get('jcnAIPrompt').value, 'Guhit ng alon para sa surf club');
  assert.equal(app.get('jcnAIPlacement').value, 'back');
  assert.equal(app.get('jcnAIGenerate').disabled, true);
  await form.fire('submit');
  assert.equal(app.requests.length, 0);
});

test('Submitting twice, switching print sides and signing out cannot import stale images', async () => {
  let reply;
  const app = await panel({ enabled: true, available: true, paid: true },
    () => new Promise(resolve => { reply = () => resolve({ ok: true, json: async () => ({ results: [result] }) }); }));
  enterPrompt(app.get);
  const form = app.get('jcnAIForm');
  const first = form.fire('submit');
  await form.fire('submit');
  assert.equal(app.requests.length, 1);
  app.side('front');
  assert.equal(app.requests[0].signal.aborted, true);
  reply();
  await first;
  assert.equal(app.get('jcnAIApply').disabled, true);
  const second = form.fire('submit');
  app.signOut();
  reply();
  await second;
  assert.equal(app.get('jcnAIPrompt').value, '');
  assert.equal(app.get('jcnAIPreview').hidden, true);
  assert.equal(app.imports.length, 0);
});

test('Studio imports through its image-layer pipeline with original assets and undo/redo', async () => {
  const base = read('customer/js/jcn-studio-v2-phase1-base.js');
  const tools = read('customer/js/jcn-studio-v2-tools.js');
  const state = { step: 'design', nextId: 1, color: 'Black', layers: { front: [], back: [] } };
  const product = { id: garment.productId, category: garment.category, model: { id: garment.modelId } };
  const undoStack = [];
  const redoStack = [];
  const artImages = new Map();
  const revoked = [];
  let side = 'front';
  let width = 1;
  let height = 1;
  let decode = async () => {};
  const sandbox = {
    state, artImages, undoStack, redoStack, checkedLayers: new Set(), adjustment: null, designRevision: 0, activeTransform: null,
    currentProduct: () => product, activeSide: () => side, activeList: () => state.layers[side],
    selectEditSide: target => { side = target; }, setInspectorExpanded() {}, renderLayers() {}, showToast() {},
    captureHistory: () => undoStack.push(JSON.stringify(state.layers)),
    document: { querySelector: () => null }, $: () => ({ value: 'Arial' }), Blob,
    URL: { createObjectURL: () => 'blob:asset', revokeObjectURL: url => revoked.push(url) },
    Image: class { naturalWidth = width; naturalHeight = height; decode() { return decode(); } },
    window: {
      JCNChatDesign: chat,
      JCNStudioPhase1State: { canContinue: () => true, snapshot: () => garment, swatch: () => garment.colorHex },
      JCNStudioDrafts: { newId: () => 'asset-1' }
    }
  };
  const excerpt = (source, start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  vm.runInNewContext([
    excerpt(base, '  function addLayer(', '  function addText('),
    excerpt(base, '  async function prepareArtwork(', '  let uploadRevision='),
    excerpt(base, '  function undo()', '  const measurementFields='),
    excerpt(tools, '  async function prepareImage(', '  const textFields='),
    'window.JCNStudioPro = {prepareImage, newTextAppearance: () => ({})}; globalThis.undo = undo; globalThis.redo = redo;'
  ].join('\n'), sandbox);
  const editor = sandbox.window.JCNStudioAIDesign;
  const blob = new Blob([png], { type: 'image/png' });
  const input = { blob, context: editor.artworkContext(), placement: 'back' };
  await assert.rejects(editor.applyArtwork({ ...input, placement: 'sleeve' }), /valid generated design/);
  await assert.rejects(editor.applyArtwork({ ...input, blob: new Blob(['not an image'], { type: 'image/png' }) }), /valid PNG/);
  await assert.rejects(editor.applyArtwork({ ...input, blob: new Blob([new Uint8Array(3_000_001)], { type: 'image/png' }) }), /up to 3 MB/);
  width = 5000;
  height = 4000;
  await assert.rejects(editor.applyArtwork(input), /up to 16 megapixels/);
  assert.equal(state.layers.back.length, 0);
  assert.deepEqual(revoked, ['blob:asset']);
  width = height = 1;
  const applied = await editor.applyArtwork(input);
  assert.equal(applied.side, 'back');
  assert.equal(state.layers.front.length, 0);
  const layer = state.layers.back[0];
  assert.equal(layer.assetId, applied.assetId);
  assert.equal(artImages.get(layer.id).blob, blob);
  assert.deepEqual([layer.x, layer.y, layer.scale, layer.rotate, layer.opacity], [50, 50, 100, 0, 100]);
  sandbox.undo();
  assert.equal(state.layers.back.length, 0);
  sandbox.redo();
  assert.equal(state.layers.back[0].assetId, layer.assetId);
  decode = async () => { sandbox.designRevision++; };
  await assert.rejects(editor.applyArtwork(input), /garment selection changed/);
  assert.equal(state.layers.back.length, 1);
  assert.deepEqual(revoked, ['blob:asset', 'blob:asset']);
  const text = editor.apply({ placement: 'front', text: 'Surf Club', title: 'Sun', description: 'Type concept' });
  assert.equal(text.success, true);
  assert.equal(state.layers.front[0].kind, 'text');
});

test('Studio AI entry point and dependencies match their public copies', () => {
  for (const file of [
    'html/jcn-customize-v2-phase1.html', 'js/jcn-studio-v2-phase1-base.js', 'js/jcn-studio-v2-phase1.js',
    'js/jcn-studio-v2-ai-design.js', 'css/jcn-studio-v2-ai-design.css', 'css/jcn-studio-v2-selection.css',
    'js/jcn-studio-v2-guidance.js', 'js/jcn-studio-v2-focus-layout.js', 'js/jcn-studio-v2-3d-viewer.js',
    'js/jcn-studio-v2-dtf-editor.js'
  ]) {
    assert.equal(read('customer/' + file), read('public/customer/' + file), file);
  }
});
