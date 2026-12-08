import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, 'dist');
const CLOUD_DB_FILE = path.resolve(__dirname, '.cloud-db.json');
const PORT = Number(process.env.PORT || 5173);
const LIVE_LOCATION_TTL_MS = 15 * 60 * 1000;
const liveLocationsStore = new Map();

function pruneExpiredLiveLocations() {
  const now = Date.now();
  for (const [key, entry] of liveLocationsStore.entries()) {
    const ts = Date.parse(entry.updatedAt || '');
    if (!Number.isFinite(ts) || now - ts > LIVE_LOCATION_TTL_MS) {
      liveLocationsStore.delete(key);
    }
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.kml': 'application/vnd.google-earth.kml+xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  // Endpoint de ubicaciones en vivo de conductores (/api/live-locations)
  if (url.pathname === '/api/live-locations') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    pruneExpiredLiveLocations();

    if (req.method === 'GET') {
      const congId = url.searchParams.get('congregationId') || 'main';
      const slotId = url.searchParams.get('slotId');
      const terrRaw = url.searchParams.get('territoryIds') || '';
      const terrSet = new Set(
        terrRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      );
      const hasScope = Boolean(slotId || terrSet.size > 0);
      const list = Array.from(liveLocationsStore.values()).filter((entry) => {
        if ((entry.congregationId || 'main') !== congId) return false;
        if (!hasScope) return true;
        return (
          (slotId && entry.slotId === slotId) ||
          (entry.territoryId && terrSet.has(entry.territoryId))
        );
      });
      res.statusCode = 200;
      res.end(JSON.stringify(list));
      return;
    }

    if (req.method === 'POST') {
      const MAX_BODY_BYTES = 64 * 1024;
      let body = '';
      let tooLarge = false;
      req.on('error', () => {
        if (!res.headersSent) {
          res.statusCode = 400;
          res.end(JSON.stringify({ ok: false }));
        }
      });
      req.on('data', (chunk) => {
        if (tooLarge) return;
        body += chunk;
        if (Buffer.byteLength(body, 'utf-8') > MAX_BODY_BYTES) {
          tooLarge = true;
          res.statusCode = 413;
          res.end(JSON.stringify({ ok: false, error: 'Payload too large' }));
          req.destroy();
        }
      });
      req.on('end', () => {
        if (tooLarge) return;
        try {
          const parsed = JSON.parse(body);
          if (
            !parsed ||
            typeof parsed.conductorId !== 'string' ||
            !Number.isFinite(parsed.lat) ||
            !Number.isFinite(parsed.lng)
          ) {
            res.statusCode = 400;
            res.end(JSON.stringify({ ok: false }));
            return;
          }
          const congregationId = String(parsed.congregationId || 'main').trim() || 'main';
          const id =
            typeof parsed.id === 'string' && parsed.id
              ? parsed.id
              : `${congregationId}:${parsed.conductorId}`;
          const record = {
            id,
            congregationId,
            conductorId: parsed.conductorId,
            conductorName: String(parsed.conductorName || 'Conductor'),
            lat: parsed.lat,
            lng: parsed.lng,
            accuracy: typeof parsed.accuracy === 'number' ? parsed.accuracy : null,
            heading: typeof parsed.heading === 'number' ? parsed.heading : null,
            slotId: parsed.slotId ? String(parsed.slotId) : null,
            territoryId: parsed.territoryId ? String(parsed.territoryId) : null,
            territoryName: parsed.territoryName ? String(parsed.territoryName) : null,
            updatedAt: new Date().toISOString(),
          };
          liveLocationsStore.set(id, record);
          res.statusCode = 200;
          res.end(JSON.stringify({ ok: true }));
        } catch {
          res.statusCode = 400;
          res.end(JSON.stringify({ ok: false }));
        }
      });
      return;
    }

    if (req.method === 'DELETE') {
      const id = url.searchParams.get('id');
      if (id) {
        liveLocationsStore.delete(id);
      }
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    res.statusCode = 405;
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }

  // Endpoint de lectura restringida para publicadores (/api/publisher-state)
  if (url.pathname === '/api/publisher-state' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    if (!fs.existsSync(CLOUD_DB_FILE)) {
      res.statusCode = 200;
      res.end('null');
      return;
    }
    try {
      const fullDb = JSON.parse(fs.readFileSync(CLOUD_DB_FILE, 'utf-8'));
      const slotId = url.searchParams.get('grupo') || url.searchParams.get('salida');
      const terrId = url.searchParams.get('territorio');
      const slot = slotId
        ? (fullDb.schedule || []).find((s) => s.id === slotId)
        : undefined;
      const allowedIds = new Set(
        slot?.territoryIds || (terrId ? [terrId] : [])
      );
      const scoped = {
        ...fullDb,
        adminPin: '',
        conductors: [],
        s13History: [],
        pushNotifications: [],
        customLocations: [],
        schedule: slot ? [slot] : [],
        territories: (fullDb.territories || []).filter((t) => allowedIds.has(t.id)),
        blocks: (fullDb.blocks || []).filter((b) => allowedIds.has(b.territoryId)),
        housePoints: (fullDb.housePoints || []).filter((h) => allowedIds.has(h.territoryId)),
      };
      res.statusCode = 200;
      res.end(JSON.stringify(scoped));
    } catch {
      res.statusCode = 200;
      res.end('null');
    }
    return;
  }

  // Endpoint de sincronización en la nube (/api/cloud-state)
  if (url.pathname === '/api/cloud-state') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');

    if (req.method === 'GET') {
      if (fs.existsSync(CLOUD_DB_FILE)) {
        try {
          res.statusCode = 200;
          res.end(fs.readFileSync(CLOUD_DB_FILE, 'utf-8'));
          return;
        } catch {
          res.statusCode = 200;
          res.end('null');
          return;
        }
      }
      res.statusCode = 200;
      res.end('null');
      return;
    }

    if (req.method === 'POST') {
      const MAX_BODY_BYTES = 10 * 1024 * 1024;
      let body = '';
      let tooLarge = false;
      req.on('error', () => {
        if (!res.headersSent) {
          res.statusCode = 400;
          res.end(JSON.stringify({ ok: false }));
        }
      });
      req.on('data', (chunk) => {
        if (tooLarge) return;
        body += chunk;
        if (Buffer.byteLength(body, 'utf-8') > MAX_BODY_BYTES) {
          tooLarge = true;
          res.statusCode = 413;
          res.end(JSON.stringify({ ok: false, error: 'Payload too large' }));
          req.destroy();
        }
      });
      req.on('end', () => {
        if (tooLarge) return;
        try {
          JSON.parse(body);
          const tmpFile = `${CLOUD_DB_FILE}.tmp`;
          fs.writeFileSync(tmpFile, body, 'utf-8');
          fs.renameSync(tmpFile, CLOUD_DB_FILE);
          res.statusCode = 200;
          res.end(JSON.stringify({ ok: true }));
        } catch {
          res.statusCode = 400;
          res.end(JSON.stringify({ ok: false }));
        }
      });
      return;
    }

    res.statusCode = 405;
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }

  // Servir archivos estáticos de dist/
  let decodedPathname = '/';
  try {
    decodedPathname = decodeURIComponent(url.pathname);
  } catch {
    res.statusCode = 400;
    res.end('Bad request');
    return;
  }

  const relativePath = decodedPathname.replace(/^\/+/, '');
  const requestedPath = path.resolve(DIST_DIR, relativePath);
  if (
    requestedPath !== DIST_DIR &&
    !requestedPath.startsWith(DIST_DIR + path.sep)
  ) {
    res.statusCode = 403;
    res.end('Forbidden');
    return;
  }

  let filePath = requestedPath;
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, 'index.html');
  }

  if (fs.existsSync(filePath)) {
    const ext = path.extname(filePath).toLowerCase();
    res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
    fs.createReadStream(filePath).pipe(res);
  } else {
    res.statusCode = 404;
    res.end('Ejecute "npm run build" antes de iniciar el servidor de producción.');
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`✅ Servidor en vivo iniciado en http://localhost:${PORT}`);
});
