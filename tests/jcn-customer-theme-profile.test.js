'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { setImmediate: tick } = require('node:timers/promises');

function run(file, globals) {
  const source = fs.readFileSync(path.join(__dirname, '../customer/js', file), 'utf8');
  vm.runInNewContext(source, globals, { filename: file });
}

function storage(values) {
  return {
    getItem: key => values[key] ?? null,
    setItem: (key, value) => { values[key] = value; },
    removeItem: key => { delete values[key]; }
  };
}

test('Public login never imports the customer theme, including the recovery flow', () => {
  for (const file of ['customer/html/user-login.html', 'user-register.html']) {
    const html = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    assert.doesNotMatch(html, /customer-theme\.js|jcnCustomerTheme/);
    if (file.endsWith('user-login.html')) {
      assert.match(html, /<html[^>]+data-theme="dark"/);
      assert.match(html, /id="forgotPasswordBtn"/);
    }
  }
});

test('Only the current signed-in account can apply or change its own theme', () => {
  const values = { jcnCustomerTheme: 'light', 'jcnCustomerTheme:a': 'light', customerUser: '{"id":"a"}' };
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), {
    documentElement: { style: {}, setAttribute() {} }, querySelectorAll: () => []
  });
  run('customer-theme.js', { window, document, localStorage: storage(values), CustomEvent });
  const changed = key => window.dispatchEvent(Object.assign(new Event('storage'), { key }));
  assert.equal(window.JCNTheme.get(), 'dark');
  window.JCNTheme.set('light');
  assert.equal(window.JCNTheme.get(), 'dark');
  values.customerToken = 'test';
  changed('customerToken');
  assert.equal(window.JCNTheme.get(), 'light');
  values.customerUser = '{"id":"b"}';
  changed('customerUser');
  assert.equal(window.JCNTheme.get(), 'dark');
  window.JCNTheme.set('dark');
  assert.equal(values['jcnCustomerTheme:b'], 'dark');
  assert.equal(values['jcnCustomerTheme:a'], 'light');
  delete values.customerToken;
  changed('customerToken');
  assert.equal(window.JCNTheme.get(), 'dark');
});

async function profile() {
  const elements = new Map();
  const el = id => {
    if (!elements.has(id)) elements.set(id, Object.assign(new EventTarget(), {
      dataset: {}, focus() {}, removeAttribute() {}, click() { this.dispatchEvent(new Event('click')); },
      showModal() { this.open = true; }, close() { this.open = false; },
      videoWidth: 640, videoHeight: 480, play: async () => {},
      getContext: () => ({ drawImage() {} }), toBlob: cb => cb(new Blob(['mock'], { type:'image/jpeg' }))
    }));
    return elements.get(id);
  };
  const window = Object.assign(new EventTarget(), { isSecureContext:true });
  const document = Object.assign(new EventTarget(), { getElementById: el });
  const requests = [], streams = [], mediaDevices = {
    async getUserMedia(options) {
      assert.equal(options.audio, false);
      assert.equal(options.video.facingMode.ideal, 'user');
      const track = Object.assign(new EventTarget(), { stopped: false, stop() { this.stopped = true; } });
      streams.push(track);
      return { getTracks: () => [track], getVideoTracks: () => [track] };
    }
  };
  run('customer-profile-picture.js', {
    window, document, navigator: { mediaDevices }, location: { hostname:'test' }, URL, FormData,
    localStorage: storage({ customerUser:'{"id":"a"}', customerToken:'test' }),
    Swal: { fire: async () => ({}) }, clearTimeout() {}, setTimeout() {},
    fetch: async (url, options) => {
      assert.equal(url, '/api/customer/profile-picture');
      requests.push(options);
      return { ok:true, json:async () => ({ success:true, profile_picture_updated_at:'fixture' }) };
    }
  });
  await tick();
  return { el, streams, requests, mediaDevices, window };
}

test('Camera stops on capture, retakes locally and saves only after confirmation', async () => {
  const { el, streams, requests } = await profile();
  assert.equal(streams.length, 0);
  el('profileCameraBtn').click();
  await tick();
  el('cameraCapture').click();
  assert.equal(streams[0].stopped, true);
  el('cameraRetake').click();
  await tick();
  el('cameraCapture').click();
  assert.equal(streams[1].stopped, true);
  assert.deepEqual(requests.map(r => r.method), ['GET']);
  el('cameraUse').click();
  await tick();
  assert.deepEqual(requests.map(r => r.method), ['GET', 'POST']);
  assert.equal(requests[1].body.get('profile_picture').type, 'image/jpeg');
  assert.equal(el('profileCameraDialog').open, false);
});

test('Cancelling pending permission or leaving the page releases every camera track', async () => {
  const { el, mediaDevices, streams, window, requests } = await profile();
  const acquire = mediaDevices.getUserMedia;
  let grant;
  mediaDevices.getUserMedia = options => new Promise(resolve => { grant = () => resolve(acquire(options)); });
  el('profileCameraBtn').click();
  el('cameraCancel').click();
  grant();
  await tick();
  assert.equal(streams[0].stopped, true);
  mediaDevices.getUserMedia = acquire;
  el('profileCameraBtn').click();
  await tick();
  window.dispatchEvent(new Event('pagehide'));
  assert.equal(streams[1].stopped, true);
  assert.equal(el('profileLive').srcObject, null);
  assert.deepEqual(requests.map(r => r.method), ['GET']);
});
