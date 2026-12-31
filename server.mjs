import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorkerHandler, getSecurityHeaders } from './worker/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT) || 8787;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

const worker = createWorkerHandler();
const localKvStore = new Map();
const localKv = {
  async get(key) {
    return localKvStore.has(key) ? localKvStore.get(key) : null;
  },
  async put(key, val) {
    localKvStore.set(key, String(val));
  },
  async delete(key) {
    localKvStore.delete(key);
  },
};

async function serveStatic(pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const resolved = path.resolve(PUBLIC_DIR, `.${rel}`);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    return new Response('Forbidden', { status: 403 });
  }
  try {
    const stat = await fs.stat(resolved);
    const target = stat.isDirectory() ? path.join(resolved, 'index.html') : resolved;
    const ext = path.extname(target).toLowerCase();
    const content = await fs.readFile(target);
    const cacheControl =
      ext === '.woff2' || ext === '.svg'
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=300';
    return new Response(content, {
      status: 200,
      headers: {
        ...getSecurityHeaders(MIME_TYPES[ext] || 'application/octet-stream'),
        'Cache-Control': cacheControl,
      },
    });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const origin = `http://${req.headers.host || `localhost:${PORT}`}`;
    const url = new URL(req.url || '/', origin);

    let body = undefined;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      body = Buffer.concat(chunks);
    }

    const webReq = new Request(url.toString(), {
      method: req.method,
      headers: req.headers,
      body,
    });

    const env = {
      APP_ENV: process.env.APP_ENV || 'development',
      BOARD_CACHE_TTL_SECONDS: process.env.BOARD_CACHE_TTL_SECONDS || '300',
      LIST_PROVIDER: process.env.LIST_PROVIDER || 'auto',
      PUCKPULSE_OFFLINE_DEMO: process.env.PUCKPULSE_OFFLINE_DEMO || '0',
      TIMS_FEED_URL: process.env.TIMS_FEED_URL || '',
      TIMS_AUTH_HEADER: process.env.TIMS_AUTH_HEADER || '',
      TIMS_COOKIE: process.env.TIMS_COOKIE || '',
      TIMS_REQUEST_METHOD: process.env.TIMS_REQUEST_METHOD || 'GET',
      TIMS_REQUEST_BODY: process.env.TIMS_REQUEST_BODY || '',
      TIMS_EXTRA_HEADERS_JSON: process.env.TIMS_EXTRA_HEADERS_JSON || '',
      PUCKPULSE_KV: localKv,
      ASSETS: {
        fetch: (r) => serveStatic(new URL(r.url).pathname),
      },
    };

    const webRes = await worker.fetch(webReq, env, null);
    res.writeHead(webRes.status, Object.fromEntries(webRes.headers.entries()));
    const buf = Buffer.from(await webRes.arrayBuffer());
    res.end(buf);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Internal server error' }));
    console.error(err);
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`PuckPulse local server running at http://127.0.0.1:${PORT}`);
});
