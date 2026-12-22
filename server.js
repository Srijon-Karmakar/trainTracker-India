import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApiError, createApi } from './lib/api.js';
import { demoFetch } from './lib/demo.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const key = process.env.RAILRADAR_API_KEY?.trim();
const seconds = (name, fallback) => Math.max(10, Number(process.env[name]) || fallback) * 1000;

const api = createApi(key
  ? { key, cacheDir: path.join(root, '.cache'), liveTtl: seconds('LIVE_TTL_SECONDS', 120), mapTtl: seconds('MAP_TTL_SECONDS', 900) }
  : { key: 'demo', demo: true, fetchImpl: demoFetch, liveTtl: 10_000, mapTtl: 60_000 });

const MOUNTS = [
  ['/vendor/maplibre/', path.join(root, 'node_modules/maplibre-gl/dist')],
  ['/vendor/font/', path.join(root, 'node_modules/@fontsource-variable/anek-latin')],
  ['/', path.join(root, 'public')],
];
const PAGES = { '/': '/index.html', '/developer': '/developer.html', '/developer/': '/developer.html' };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function handleApi(url, res) {
  try {
    if (url.pathname === '/api/info') return json(res, 200, api.info());
    if (url.pathname === '/api/map') return json(res, 200, { ...await api.map(), ...api.info() });
    if (url.pathname === '/api/search') return json(res, 200, await api.search((url.searchParams.get('q') ?? '').slice(0, 100)));
    const match = url.pathname.match(/^\/api\/trains\/([^/]+)$/);
    if (match) {
      const number = decodeURIComponent(match[1]).trim().toUpperCase();
      if (!/^[0-9A-Z _-]{1,20}$/.test(number)) throw new ApiError(400, 'BAD_NUMBER', 'That is not a valid train number.');
      return json(res, 200, { ...await api.train(number), ...api.info() });
    }
    json(res, 404, { code: 'NOT_FOUND', message: 'Not found.' });
  } catch (e) {
    if (e instanceof ApiError) return json(res, e.status, { code: e.code, message: e.message });
    if (e instanceof URIError) return json(res, 400, { code: 'BAD_NUMBER', message: 'That is not a valid train number.' });
    console.error(e);
    json(res, 500, { code: 'SERVER', message: 'Something went wrong on the server.' });
  }
}

async function handleStatic(url, res) {
  try {
    const pathname = decodeURIComponent(PAGES[url.pathname] ?? url.pathname);
    const [prefix, dir] = MOUNTS.find(([p]) => pathname.startsWith(p));
    const target = path.resolve(dir, pathname.slice(prefix.length));
    if (!target.startsWith(dir + path.sep)) throw new Error('outside mount');
    const body = await readFile(target);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(target)] ?? 'application/octet-stream', 'Cache-Control': prefix === '/' ? 'no-cache' : 'max-age=86400' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
  }
}

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '127.0.0.1';
http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { return res.writeHead(400).end(); }
  if (req.method !== 'GET') return res.writeHead(405).end();
  return url.pathname.startsWith('/api/') ? handleApi(url, res) : handleStatic(url, res);
}).listen(port, host, () => {
  console.log(`Train tracker: http://localhost:${port}  (${key ? 'RailRadar data' : 'DEMO mode: set RAILRADAR_API_KEY in .env for real trains'})`);
});
