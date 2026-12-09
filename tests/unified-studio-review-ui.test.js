
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { PNG } = require('pngjs');

const drafts = require('../customer/js/jcn-studio-v2-draft-store');
const snapshots = require('../customer/js/jcn-studio-v2-design-snapshot');
const payloads = require('../customer/js/jcn-studio-v2-review-payload');
const dtf = require('../customer/js/jcn-studio-v2-dtf');

const {
  validateStudioSnapshot
} = require('../backend/services/jcn-studio-v2-snapshot-validator');

const C = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const P = '05b19409-2c8c-421a-8446-6019ff531023';
const D = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function setup({ failure = false, dirty = false } = {}) {
  const bytes = PNG.sync.write(
    new PNG({ width: 2, height: 2 })
  );

  const events = {};
  const requests = [];

  // Mock browser DOM element.
  class Element {
    constructor(tag) {
      this.tag = tag;
      this.tagName = String(tag).toUpperCase();

      this.listeners = {};
      this.children = [];

      this.style = {
        cssText: '',
        display: '',
        visibility: ''
      };

      this.dataset = {};
      this.attributes = {};

      this.textContent = '';
      this.className = 'review-button';

      this.disabled = false;
      this.hidden = false;

      this.parentNode = null;
      this.after = null;
    }

    setAttribute(name, value) {
      this.attributes[name] = String(value);
    }

    getAttribute(name) {
      return this.attributes[name] ?? null;
    }

    removeAttribute(name) {
      delete this.attributes[name];
    }

    append(...nodes) {
      for (const node of nodes) {
        if (node && typeof node === 'object') {
          node.parentNode = this;
        }

        this.children.push(node);
      }
    }

    appendChild(node) {
      this.append(node);
      return node;
    }

    prepend(...nodes) {
      for (const node of nodes) node.parentNode = this;
      this.children.unshift(...nodes);
    }

    replaceChildren(...nodes) {
      for (const node of this.children) node.parentNode = null;
      this.children = [];
      this.append(...nodes);
    }

    addEventListener(name, handler) {
      this.listeners[name] = handler;
    }

    removeEventListener(name) {
      delete this.listeners[name];
    }

    insertAdjacentElement(_where, node) {
      node.parentNode = this.parentNode;
      this.after = node;

      return node;
    }

    getContext() {
      return {
        canvas: this
      };
    }

    toBlob(callback) {
      callback(
        new Blob([bytes], {
          type: 'image/png'
        })
      );
    }
  }

  const anchor = new Element('button');
  const mount = new Element('div');
  const body = new Element('body');
  body.dataset.jcnFocusStep = 'review';
  const created = [];

  const design = drafts.designSnapshot({
    format: 1,
    productId: P,
    modelId: 'jcn-classic-regular-tee-v1',
    garmentName: 'Tee',
    step: 'review',

    variants: [
      {
        size: 'M',
        color: 'White',
        quantity: 10
      }
    ],

    layers: {
      front: [
        {
          id: 1,
          side: 'front',
          kind: 'text',
          name: 'JCN',
          text: 'JCN',
          font: 'Arial',
          color: '#000000',
          x: 50,
          y: 50,
          scale: 100,
          rotate: 0,
          opacity: 100,
          hidden: false,
          locked: false
        }
      ],

      back: []
    },

    history: {
      undo: [],
      redo: []
    },

    printing: {
      version: dtf.version,
      front: 'a4',
      back: null
    }
  });

  const saved = {
    record: {
      id: D,
      revision: 1
    },

    reviewRevision: 1,
    design,
    assets: new Map()
  };

  const current = structuredClone(design);

  if (dirty) {
    current.layers.front[0].text = 'Changed';
  }

  const window = {
    JCNStudioDraftBridge: {
      readForReview: async () => saved,

      capture: () => ({
        design: current
      })
    },

    JCNStudioDrafts: drafts,
    JCNStudioV2DesignSnapshot: snapshots,
    JCNStudioV2ReviewPayload: payloads,
    JCNStudioDTF: dtf,

    JCNStudioArtwork: {
      resolution: 1024,

      paint() {}
    },

    addEventListener(name, handler) {
      events[name] = handler;
    }
  };

  const document = {
    body,
    hidden: false,
    getElementById(id) {
      return ({jcnV2QuoteReviewButton:anchor, jcnStudioReviewMount:mount})[id] ||
        created.find(node => node.id === id) || null;
    },

    querySelector() { return null; },
    addEventListener() {},

    createElement(tag) {
      const node = new Element(tag);
      created.push(node);
      return node;
    },

    fonts: {
      ready: Promise.resolve()
    }
  };

  const context = {
    window,
    document,

    location: {
      hostname: 'localhost',
      port: '5000'
    },

    localStorage: {
      getItem: () => 'synthetic'
    },

    Blob,
    Map,
    JSON,
    MutationObserver: class { observe() {} },
    // Keep automatic refresh queued so these tests isolate explicit submission.
    queueMicrotask() {},

    FileReader: class {
      readAsDataURL(blob) {
        blob.arrayBuffer().then(buffer => {
          this.result =
            'data:image/png;base64,' +
            Buffer.from(buffer).toString('base64');

          if (typeof this.onload === 'function') {
            this.onload();
          }
        });
      }
    },

    fetch: async (url, options = {}) => {
      const body = options.body
        ? JSON.parse(options.body)
        : null;

      requests.push({
        url,
        body
      });

      if (failure) {
        return {
          ok: false,

          json: async () => ({
            success: false,
            message:
              'Review unavailable; no submission confirmed.'
          })
        };
      }

      if (body) {
        validateStudioSnapshot({
          snapshot: body.snapshot,
          reviewPayload: body.review,
          customerId: C
        });
      }

      return {
        ok: true,

        json: async () => ({
          success: true,

          review: {
            id: 'confirmed-review',

            draft: {
              id: D,
              revision: 1
            },

            status: 'Pending Review',
            approved: false,
            checkout_ready: false,

            checkout_message:
              'Awaiting verified checkout integration.'
          }
        })
      };
    }
  };

  vm.runInNewContext(
    fs.readFileSync(
      require.resolve(
        '../customer/js/jcn-studio-v2-review-workflow'
      ),
      'utf8'
    ),
    context
  );

  assert.ok(
    mount.children[0],
    'Review workflow did not mount its UI section.'
  );

  assert.ok(
    Array.isArray(mount.children[0].children),
    'Review section is missing child elements.'
  );

  assert.ok(
    mount.children[0].children.length >= 3,
    'Review section is missing required controls.'
  );

  const submit = document.getElementById('jcnSendDesignerTopBtn');
  const status = created.find(node => node.className === 'jcn-review-status');

  assert.ok(
    submit.listeners.click,
    'Review submit click handler is missing.'
  );

  return {
    submit,
    status,
    section: mount.children[0],
    cart: created.find(node => node.className === 'jcn-review-cart primary-btn'),
    requests,
    events
  };
}

test(
  'review UI maps saved DTF aliases and text layers into a valid server snapshot with both proofs',
  async () => {
    const ui = setup();

    await ui.submit.listeners.click();

    assert.equal(ui.requests.length, 1);

    assert.equal(
      ui.requests[0].body.snapshot.design.printing.front,
      'a4_8_2x11_6'
    );

    assert.deepEqual(
      ui.requests[0].body.assets.map(asset => asset.id),
      ['proof-front', 'proof-back']
    );

    assert.match(
      ui.status.textContent,
      /design has been submitted to the Graphic Designer/
    );
    assert.equal(ui.section.dataset.reviewState, 'pending');
    assert.equal(ui.cart.disabled, true);

    assert.equal(
      typeof ui.events['jcn:studio-draft-change'],
      'function'
    );

    ui.events['jcn:studio-draft-change']();

    assert.match(
      ui.status.textContent,
      /new review/
    );
  }
);

test(
  'unsaved edits prevent submission before any request',
  async () => {
    const ui = setup({
      dirty: true
    });

    await ui.submit.listeners.click();

    assert.equal(ui.requests.length, 0);

    assert.match(
      ui.status.textContent,
      /unsaved changes/
    );
  }
);

test(
  'failed review response never shows a confirmation',
  async () => {
    const ui = setup({
      failure: true
    });

    await ui.submit.listeners.click();

    assert.equal(ui.requests.length, 1);

    assert.match(
      ui.status.textContent,
      /no submission confirmed/
    );

    assert.doesNotMatch(
      ui.status.textContent,
      /Pending Review|design has been submitted/
    );

    assert.equal(
      ui.submit.disabled,
      false
    );
  }
);
