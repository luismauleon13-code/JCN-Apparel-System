// Isolated synthetic Studio fixture. No environment, provider client or server.js is loaded.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const mode = process.argv[2] || 'fixture';
if (!['static', 'fixture'].includes(mode)) throw new Error('Choose static or fixture.');
const root = fs.realpathSync(path.resolve(__dirname, '../public'));
const host = '127.0.0.1';
const port = Number(process.argv[3] || 5082);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Choose a local port from 1024 to 65535.');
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
  require('../backend/routes/jcn-studio-catalog')({app, supabase, env});
  require('../backend/routes/jcn-studio-selection-preview')({app, supabase, env});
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
