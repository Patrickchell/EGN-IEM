// HTTP static + REST + WebSocket front end for the phones.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Store } from './store.js';
import { QuClient } from './qu-client.js';
import { Engine } from './engine.js';
import { DB } from './levels.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

export async function startServer({
  port = Number(process.env.PORT) || 8080,
  dataDir = process.env.DATA_DIR || path.join(ROOT, '..', 'data'),
  publicDir = path.join(ROOT, '..', 'public'),
  quHost = process.env.QU_HOST, quPort = process.env.QU_PORT ? Number(process.env.QU_PORT) : undefined,
  adminPin = process.env.ADMIN_PIN || '',
} = {}) {
  const overrides = {};
  if (quHost) overrides.host = quHost;
  if (quPort) overrides.port = quPort;
  const store = new Store(dataDir);
  const client = new QuClient();
  const engine = new Engine({ store, client, overrides });
  client.host = engine.cfg.host; client.port = engine.cfg.port;

  const json = (res, code, obj) => {
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(obj));
  };
  const body = (req) => new Promise((resolve, reject) => {
    let s = '';
    req.on('data', (c) => { s += c; if (s.length > 65536) { reject(new Error('too big')); req.destroy(); } });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(e); } });
  });
  const pinOk = (req) => !adminPin || req.headers['x-admin-pin'] === adminPin;
  const cfg = () => ({ ...engine.publicConfig(), pinRequired: !!adminPin });

  async function api(req, res, url) {
    const m = /^\/api\/layout\/(\d+)$/.exec(url.pathname);
    try {
      if (m) {
        const mix = Number(m[1]);
        if (mix < 1 || mix > 10) return json(res, 404, { error: 'no such mix' });
        if (req.method === 'GET') return json(res, 200, engine.getLayout(mix));
        if (req.method === 'PUT') return json(res, 200, engine.saveLayout(mix, await body(req)));
      } else if (url.pathname === '/api/config') {
        if (req.method === 'GET') return json(res, 200, cfg());
        if (req.method === 'PUT') {
          if (!pinOk(req)) return json(res, 403, { error: 'PIN required' });
          engine.updateConfig(await body(req));
          return json(res, 200, cfg());
        }
      } else if (url.pathname === '/api/admin/init-buses' && req.method === 'POST') {
        if (!pinOk(req)) return json(res, 403, { error: 'PIN required' });
        return engine.initBuses() ? json(res, 200, { ok: true }) : json(res, 409, { error: 'Mixer not connected' });
      } else if (url.pathname === '/api/health') return json(res, 200, { ok: true, ...engine.status() });
      json(res, 404, { error: 'not found' });
    } catch (e) { json(res, 400, { error: String(e.message || e) }); }
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) return api(req, res, url);
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.join(publicDir, path.normalize(rel));
    if (!file.startsWith(publicDir)) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
      res.end(data);
    });
  });

  const wss = new WebSocketServer({ server, path: '/ws' });
  const send = (ws, o) => ws.readyState === 1 && ws.send(JSON.stringify(o));
  const all = (o) => wss.clients.forEach((ws) => send(ws, o));
  const hello = () => ({ t: 'hello', taper: DB.map((d) => (d === -Infinity ? null : d)), ceilIdx: engine.ceilIdx,
    unityIdx: 0x62, config: cfg() });

  wss.on('connection', (ws) => {
    send(ws, hello());
    send(ws, { t: 'status', ...engine.status() });
    send(ws, { t: 'catalogue', list: engine.catalogue() });
    send(ws, { t: 'mixNames', names: engine.mixNames() });
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      const mix = Number(m.mix);
      if (!(mix >= 1 && mix <= 10)) return;
      if (m.t === 'sub') {
        ws.mix = mix;
        send(ws, { t: 'gains', mix, gains: engine.gainsFor(mix) });
        send(ws, { t: 'layout', mix, layout: engine.getLayout(mix) });
      } else if (m.t === 'set' && Array.isArray(m.chs)) {
        const chs = m.chs.map(Number).filter((c) => Number.isInteger(c) && c >= 0 && c < 128).slice(0, 8);
        engine.setGain(mix, chs, { idx: Number.isFinite(m.idx) ? m.idx : undefined,
          mute: typeof m.mute === 'boolean' ? m.mute : undefined });
      }
    });
  });

  engine.on('gain', (g) => wss.clients.forEach((ws) => ws.mix === g.mix && send(ws, { t: 'gain', ...g })));
  engine.on('status', () => all({ t: 'status', ...engine.status() }));
  engine.on('catalogue', () => all({ t: 'catalogue', list: engine.catalogue() }));
  engine.on('mixNames', () => all({ t: 'mixNames', names: engine.mixNames() }));
  engine.on('config', () => all({ t: 'config', config: cfg(), ceilIdx: engine.ceilIdx }));
  engine.on('layout', (mix) => wss.clients.forEach((ws) => ws.mix === mix && send(ws, { t: 'layout', mix, layout: engine.getLayout(mix) })));
  // After a resync, push the freshest gains to everyone.
  engine.on('synced', () => wss.clients.forEach((ws) => ws.mix && send(ws, { t: 'gains', mix: ws.mix, gains: engine.gainsFor(ws.mix) })));

  await new Promise((r) => server.listen(port, r));
  client.start();
  return {
    port: server.address().port, engine, server,
    close: () => new Promise((r) => { engine.close(); wss.clients.forEach((c) => c.terminate()); server.close(() => r()); }),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = await startServer();
  console.log(`EGN IEM listening on http://0.0.0.0:${app.port}  (mixer: ${app.engine.cfg.host || 'not set - open Settings'})`);
}
