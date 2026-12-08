# JCN Studio V2 local browser test plan

## Current integration acceptance — 8 December 2026

Use the source-owned launcher from the repository root:

```powershell
node scripts/studio-browser-fixture.js fixture
```

Default URL: `http://127.0.0.1:5082/customer/html/jcn-customize-v2-phase1.html`.
If another listener owns that port, leave it intact and use `node scripts/studio-browser-fixture.js fixture 5083`, with port 5083 in the URL. Stop only your fixture with Ctrl+C. The launcher has no real database, customer session, commerce, email or payment routes.

The latest run passed **116/116 automated tests** and the build. HTTP-only checks passed on the new launcher at 5083; that listener was stopped. **Browser interactions were not executed:** this session exposed no Chrome or in-app browser. The checklists below are pending acceptance, not pass claims.

1. At 1440 × 900 and 390 × 844, select both synthetic garments, add size/color/quantity variants, validate, and try a size-stock overage across colors.
2. Before adding variants, hover/focus/tap Validate and Continue wrappers. Confirm a compact reason appears, stays in the viewport, disappears with Escape/scroll, and does not intercept clicks after validation enables the action. Check disabled Save without a garment and held Add to Cart on Review. No permanent guide should appear.
3. Complete Front → Side captures: 800 ms stabilization followed by a three-second countdown per view. Turning in place and brief instability retain Front; multiple people, major framing changes or sustained tracking loss require Front again. Test denial, cancel, retake and camera release.
4. After an ordinary camera scan, expect **Size recommendation unavailable** inside **Review your scan**, explaining missing physical calibration/circumference. Manual sizing must remain optional. Do not inject synthetic evidence and describe it as a real measurement. Verified-evidence sizing and picker application are covered by synthetic controller tests; a real provider is not connected.
5. Optionally use manual flat width/chest input. Confirm the estimate uses the selected synthetic chart, and Use Recommended Size reloads the chart and checks live stock before updating the picker. Product/stock/chart changes must not apply a stale result.
6. Add text and a disposable PNG/JPEG on Front and Back. Change DTF formats with one selected layer: only that layer changes. Expect **draft-guide** wording, not verified inches. Check position, rotation, preserved proportions, bounds, shared 2D/3D placement, undo and redo. Select a group and cancel/accept its resize confirmation; unrelated layers must stay fixed. Scale-limit errors must be explicit.
7. Save Draft and confirm **Design saved successfully. Saved on this device.** Reload the same origin, open My Designs, and Continue Editing. Compare product/variants, fit preference, print settings, images, transforms, visibility and front/back layers. Confirm renewed stock/pricing validation. Save a garment-only selection and verify it appears in My Designs.
8. In a disposable browser profile, exercise unavailable IndexedDB/quota failure and verify an error with no success toast. Automated tests simulate quota and controller recovery; real browser storage failure remains a separate check. Do not clear the user's regular browser data.
9. Review must show the actual variants/artwork while Add to Cart remains disabled with its pricing/approval explanation. No cart, order, payment, asset upload or email request may be made.
10. Inspect Console and Network, verify local resources and MediaPipe assets, and record whether pinned external Three.js modules and WebGL load. Test keyboard focus, mobile scrolling, long text, dialog controls and light preview-surface contrast.

See [the integration report](JCN-STUDIO-V2-INTEGRATION-REPORT.md) for the file audit, data contracts and production blockers. The original standalone launcher description below remains useful for static mode; the script above is the maintained launcher.

**Ready for local static smoke and fixture-backed browser testing.** The isolated integration is on `feature/manual-studio-v2-integration` (current local working tree). Browser interactions remain to be tested.

| Item | Location |
| --- | --- |
| Isolated workspace | `C:\Users\user\OneDrive\Desktop\JCN Clothing system\JCN-Apparel-System` |
| Canonical entry | `customer/html/jcn-customize-v2-phase1.html` |
| Generated entry | `public/customer/html/jcn-customize-v2-phase1.html` |
| Desktop and mobile emulation | `http://127.0.0.1:5082/customer/html/jcn-customize-v2-phase1.html` |
| Classic Regular fixture | `http://127.0.0.1:5082/customer/html/jcn-customize-v2-phase1.html?product=05b19409-2c8c-421a-8446-6019ff531023` |
| Oversized fixture | `http://127.0.0.1:5082/customer/html/jcn-customize-v2-phase1.html?product=b084ab59-9caf-49d5-ae3d-26f391464337` |

The canonical and generated entries match. Serve the generated `public` assets on `127.0.0.1:5082`. Port 5500 activates the editor's split-origin development rule and sends catalog and selection requests to port 5000. This plan uses one origin for both assets and mocks. Chrome and Edge are available on the workstation.

## Browser modes

| Mode | What to verify |
| --- | --- |
| Static | Studio shell, desktop/mobile layout, local CSS and JS, catalog-unavailable feedback, disabled stage progression, and the empty guest My Designs dialog. Garment selection is required to open BodyFit or proceed to Design. |
| Fixture | Catalog and variant selection, stock validation, Design and Review, 2D artwork, guest IndexedDB save and recovery, DTF placement guides, and BodyFit camera/manual UI. The fixtures supply synthetic garment widths in inches for manual chart comparison. They provide no calibrated camera circumference or verified print-zone measurements, so automatic camera sizing and physical DTF output remain unavailable. |
| Fixture with WebGL and the pinned Three.js modules | Split View, actual garment and avatar rendering, shared front/back artwork state, and direct 3D manipulation. Both garment GLBs, the avatar, outline images, and the MediaPipe JavaScript/WASM/pose model are present locally. |

The integrated page imports Three.js `0.169.0` from `cdn.jsdelivr.net`. The catalog and selection fixture needs no internet connection. A fully disconnected browser needs those exact modules available through a verified cache or local browser interception to exercise 3D. Otherwise record 3D as **NOT TESTED** and continue with Full 2D. To test WebGL fallback specifically, allow the modules to load and use a browser context with WebGL unavailable. A missing CDN module exercises a different failure path.

## Loopback launcher

Run this in PowerShell with a fresh browser profile. Use `static` first, stop with `Ctrl+C`, then set the mode to `fixture` and rerun. Leave this terminal open while testing. If the port is occupied, identify the listener before opening the URL. Use the same hostname and port to retain test drafts between runs.

The browser fixture uses the existing in-memory mock method from the catalog and selection tests with the two registry-approved model bindings. The launcher loads no `.env`, provider client, or `server.js`. It serves only the Studio entry and its asset directories with two optional mock API routes. Other app pages and APIs return 404. External fetches and form submissions are blocked by the fixture response policy. The pinned CDN module imports remain available when the browser has access. No login, payment, order, cloud draft, or production export handler is exposed.

```powershell
Set-Location -LiteralPath 'C:\Users\user\OneDrive\Desktop\JCN Clothing system\JCN-Apparel-System'
$studioBrowserMode = 'static' # Change to 'fixture' to load the two synthetic garments.
@'
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const mode = process.argv[2];
if (!['static', 'fixture'].includes(mode)) throw new Error('Choose static or fixture.');
const root = fs.realpathSync('public');
const host = '127.0.0.1';
const port = 5082;
const origin = `http://${host}:${port}`;
const entry = '/customer/html/jcn-customize-v2-phase1.html';
const routes = new Map();
const mime = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.glb': 'model/gltf-binary',
  '.wasm': 'application/wasm', '.task': 'application/octet-stream'
};

if (mode === 'fixture') {
  const models = [
    ['05b19409-2c8c-421a-8446-6019ff531023', 'jcn-classic-regular-tee-v1', 'Classic Regular', 299],
    ['b084ab59-9caf-49d5-ae3d-26f391464337', 'jcn-oversized-tee-v1', 'Oversized', 399]
  ];
  const products = models.map(([id, , cut, price]) => ({
    id, title: `Fixture ${cut}`, price, category: 'T-Shirt', is_customizable: true,

sizes: [
  {
    size: 'S',
    qty: 2,
    width: 19,
    length: 27,
    sleeve: 8
  },
  {
    size: 'M',
    qty: 3,
    width: 21,
    length: 28,
    sleeve: 8.5
  }
],
colors: ['Black', 'White']

  }));
  const app = {
    get: (url, handler) => routes.set(`GET ${url}`, handler),
    post: (url, handler) => routes.set(`POST ${url}`, handler)
  };
  const supabase = {from(table) {
    if (table !== 'products') throw new Error('Only fixture products are available.');
    return {select: () => ({
      limit: async () => ({data: products}),
      eq: (_field, id) => ({maybeSingle: async () => ({data: products.find(row => row.id === id) ?? null})})
    })};
  }};
  const env = {JCN_STUDIO_GARMENT_MODELS: models.map(([id, model]) => `${id}=${model}`).join(',')};
  require('./backend/routes/jcn-studio-catalog')({app, supabase, env});
  require('./backend/routes/jcn-studio-selection-preview')({app, supabase, env});
}

function json(res, status, body) {
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(body));
}

http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "connect-src 'self' blob:; form-action 'none'");
  if (req.headers.host !== `${host}:${port}`) return json(res, 403, {success:false});
  try {
    const url = new URL(req.url, origin);
    const pathname = decodeURIComponent(url.pathname);
    const handler = routes.get(`${req.method} ${pathname}`);
    if (handler) {
      let text = '';
      if (req.method === 'POST') {
        req.setEncoding('utf8');
        for await (const chunk of req) {
          text += chunk;
          if (text.length > 16384) return json(res, 413, {success:false});
        }
      }
      return await handler({body: text ? JSON.parse(text) : undefined}, {
        status(code) { res.statusCode = code; return this; },
        set(name, value) { res.setHeader(name, value); return this; },
        json(body) { json(res, res.statusCode, body); }
      });
    }
    const asset = pathname === '/' ? entry : pathname;
    if (!['GET','HEAD'].includes(req.method) ||
        !(asset === entry || asset === '/logo.png' || /^\/customer\/(?:assets|css|js)\//.test(asset))) {
      return json(res, 404, {success:false, message:'Unavailable in this local Studio mode.'});
    }
    const file = fs.realpathSync(path.resolve(root, '.' + asset));
    const relative = path.relative(root, file);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !fs.statSync(file).isFile()) {
      return json(res, 404, {success:false});
    }
    res.writeHead(200, {'Content-Type':mime[path.extname(file)] ?? 'application/octet-stream'});
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  } catch (error) {
    if (!res.headersSent) json(res, error instanceof SyntaxError ? 400 : 404, {success:false});
    else res.destroy();
  }
}).listen(port, host, () => console.log(`Studio ${mode}: ${origin}${entry}`));
'@ | node - $studioBrowserMode
```

Fixture API checks are `GET http://127.0.0.1:5082/api/customer/studio/catalog` and `POST http://127.0.0.1:5082/api/customer/studio/selection-preview`. The POST accepts `product_id` and `variants` containing `size`, `color`, and `quantity`. One Classic Regular size S in Black is valid. A combined three size S pieces across Black and White exceeds fixture stock. The response must retain `stock_reserved:false` and `checkout_ready:false` on success. Displayed amounts are fixture data only. The parent `scripts/start-studio.js` connects to staging, and its design-review launcher injects additional workflows from a different workspace. Use the isolated launcher above for this test plan.

[Catalog mock](../tests/jcn-studio-v2-garments.test.js) · [Selection and stock mock](../tests/jcn-studio-selection-preview.test.js) · [UI regression fixture](../tests/jcn-studio-v2-phase1-ui.test.js)

## Desktop and mobile checklist

1. **Static smoke.** Open the main URL in a clean Chrome or Edge profile. Check the shell, sizing step, expected catalog error, and locked progression. In Network, confirm local HTML/CSS/JS load and no application requests leave loopback. The pinned Three.js CDN imports are the known resource exception.
2. **Garments and sizes.** Start fixture mode. Open each product URL, add a size/color variant, and click **Validate Garment Selection**. Check a valid shared-stock total, the over-stock case, and variant edits invalidating prior validation. **Continue to Design** should become available after successful validation.
3. **Desktop at 1440 × 900.** Check Split View, Full 2D, Full 3D, and On avatar. With a disposable image and text, move, resize, and rotate artwork on the front and back. Check layer order, print guides, undo/redo, and shared placement across views. Confirm Review keeps checkout and production export held and shows quotation/calibration limits.
4. **Mobile emulation at 390 × 844 and landscape.** Use the same fixture URL in DevTools device mode. Switch between 2D editor, 3D garment, and Avatar preview. Check drag handles, touch selection, scrolling, and panel overlap. Emulation covers layout and pointer events. Real-phone camera and touch hardware remain separate checks.
5. **BodyFit and drafts.** With a fixture garment selected, test camera denial and manual sizing. On the desktop, verify camera capture requires **Start Scan**, uses head-to-hip front and side steps, waits three seconds after a stable pose, and releases the camera when canceled or closed. Save a guest design, reload on the same origin, and reopen it from **My Designs**. Use a dedicated browser profile and disposable artwork for all storage checks.

Loopback provides the secure browser context needed for local camera permission. This plan keeps the listener on the workstation. The direct URL on a phone points to the phone's own loopback. Physical-device access and independent measurement accuracy remain unverified. No missing required local Studio assets were found in preparation.

## Preparation verification

- **Static launcher PASS.** The Studio entry returned HTTP 200. The BodyFit WASM returned HTTP 200 with `application/wasm`. Catalog and the JCN login page returned HTTP 404 in static mode.
- **Fixture launcher PASS.** Catalog HTTP 200 returned both expected model assignments. Valid selection returned HTTP 200 with stock reservation and checkout held. The shared-stock overage returned HTTP 409. The application session route returned HTTP 404.
- **Browser interaction NOT TESTED.** The launcher checks used local HTTP only and both temporary listeners were stopped. Desktop, emulated mobile, camera, WebGL, and browser storage interactions remain the test checklist above.
