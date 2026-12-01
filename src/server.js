import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, cities } from './config.js';
import { openDb } from './db.js';
import { AlertEngine } from './alerts/engine.js';
import { Monitor } from './monitor.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };

export function createApp({ monitor, alerts, db }) {
  const sseClients = new Set();
  alerts.on('alert', (change) => {
    const msg = `event: alert\ndata: ${JSON.stringify(change)}\n\n`;
    for (const res of sseClients) res.write(msg);
  });

  const json = (res, status, body) => send(res, status, JSON.stringify(body), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });

  const readBody = (req) =>
    new Promise((resolve, reject) => {
      let data = '';
      req.on('data', (c) => {
        data += c;
        if (data.length > 1e5) reject(new Error('body too large'));
      });
      req.on('end', () => {
        try {
          resolve(data ? JSON.parse(data) : {});
        } catch (e) {
          reject(e);
        }
      });
    });

  const routes = {
    'GET /api/status': () => monitor.status(),
    'GET /api/stats': () => monitor.stats(),
    'GET /api/areas': () => monitor.areas(),
    'GET /api/fires': (q) => monitor.fires({ hours: Math.min(Number(q.get('hours') ?? 24), 24 * config.fireHistoryDays), filter: q.get('filter') ?? '' }),
    // Clusters are sorted by fire power; the map only needs the largest ones.
    'GET /api/clusters': (q) => ({ clusters: q.has('limit') ? monitor.clusters.slice(0, Math.max(0, Number(q.get('limit')) || 0)) : monitor.clusters }),
    'GET /api/grid': (q) => monitor.gridSnapshot(Math.max(-24, Math.min(Number(q.get('hours') ?? 0), 66))),
    'GET /api/locations': () => ({ locations: monitor.locationSummaries() }),
    'GET /api/predictions/ignition': () => monitor.ignition ?? { days: [] },
    'GET /api/predictions/smoke': () => ({ ...(monitor.smoke ?? { snapshots: [] }), cams: monitor.camsSmoke() }),
    'GET /api/alerts': () => ({ active: alerts.active(), recent: alerts.recent() }),
    'GET /api/point': (q) => {
      const lat = Number(q.get('lat'));
      const lon = Number(q.get('lon'));
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [400, { error: 'lat and lon are required' }];
      return monitor.point(lat, lon);
    },
    'GET /api/watchpoints': () => ({ watchpoints: db.prepare('SELECT * FROM watchpoints ORDER BY id').all() }),
    'POST /api/watchpoints': async (q, req) => {
      const { name, lat, lon, threshold = config.alerts.aqiThreshold } = await readBody(req);
      if (!name || !Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(threshold)) return [400, { error: 'name, lat, lon (and optional threshold) required' }];
      const { lastInsertRowid } = db
        .prepare('INSERT INTO watchpoints (name, lat, lon, threshold, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(String(name).slice(0, 80), lat, lon, Math.round(threshold), new Date().toISOString());
      // Fetch its air quality and evaluate right away, without blocking the response.
      monitor.refreshAirPoints().then(() => monitor.runModels()).then(() => monitor.evaluateAlerts());
      return [201, db.prepare('SELECT * FROM watchpoints WHERE id = ?').get(lastInsertRowid)];
    },
  };

  return async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/api/alerts/stream') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        res.write(`event: hello\ndata: {}\n\n`);
        sseClients.add(res);
        const ping = setInterval(() => res.write(': ping\n\n'), 25000);
        req.on('close', () => {
          clearInterval(ping);
          sseClients.delete(res);
        });
        return;
      }
      const wpDelete = url.pathname.match(/^\/api\/watchpoints\/(\d+)$/);
      if (req.method === 'DELETE' && wpDelete) {
        db.prepare('DELETE FROM watchpoints WHERE id = ?').run(Number(wpDelete[1]));
        return json(res, 204, {});
      }
      const route = routes[`${req.method} ${url.pathname}`];
      if (route) {
        const out = await route(url.searchParams, req);
        return Array.isArray(out) ? json(res, out[0], out[1]) : json(res, 200, out);
      }
      if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'not found' });
      return serveStatic(url.pathname, req, res);
    } catch (err) {
      console.error(err);
      return json(res, 500, { error: err.message });
    }
  };
}

/** Sends a body, gzipped when the client accepts it and it is worth it. */
function send(res, status, body, headers) {
  const accepts = /\bgzip\b/.test(res.req?.headers['accept-encoding'] ?? '');
  if (accepts && body.length > 1024) {
    res.writeHead(status, { ...headers, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
    return res.end(gzipSync(body));
  }
  res.writeHead(status, headers);
  res.end(body);
}

async function serveStatic(pathname, req, res) {
  const rel = normalize(pathname === '/' ? 'index.html' : pathname.slice(1));
  if (rel.startsWith('..')) {
    res.writeHead(403).end();
    return;
  }
  try {
    const body = await readFile(join(PUBLIC, rel));
    const headers = { 'Content-Type': MIME[extname(rel)] ?? 'application/octet-stream' };
    // The map geometry is large and only changes with a rebuild.
    if (rel.startsWith('geo/')) headers['Cache-Control'] = 'public, max-age=86400';
    send(res, 200, body, headers);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const db = openDb(config.dbPath);
  const alerts = new AlertEngine(db, { webhookUrl: config.alerts.webhookUrl });
  const monitor = new Monitor({ db, alerts });
  const server = createServer(createApp({ monitor, alerts, db }));
  server.listen(config.port, () => {
    console.log(`Queimadas monitor on http://localhost:${config.port} — tracking ${cities.length} cities`);
    monitor.start();
  });
  const shutdown = () => {
    monitor.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
