const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const BASE_DIR = __dirname;
const DB_FILE = path.join(BASE_DIR, 'db.json');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf'
};

function getEmptyData() {
  return {
    counters: { lz: {}, ksc: {}, sg: {} },
    bills: {},
    drafts: { lz: [], ksc: [], sg: [] },
    biz: {},
    settings: {}
  };
}

function cleanupData(data, skipCounterRecompute = false) {
  if (!data || typeof data !== 'object') data = getEmptyData();
  const now = Date.now();
  const currentYear = new Date().getFullYear();
  const startOfCurrentYear = new Date(currentYear, 0, 1).getTime();
  const WEEK = 7 * 864e5;

  // 1. Delete drafts older than 7 days
  data.drafts = data.drafts || {};
  for (const k of ['lz', 'ksc', 'sg']) {
    if (Array.isArray(data.drafts[k])) {
      data.drafts[k] = data.drafts[k].filter(d => (now - d.at) < WEEK);
    } else {
      data.drafts[k] = [];
    }
  }

  // 2. Delete bills from prior year when year completes
  data.bills = data.bills || {};
  for (const no in data.bills) {
    const b = data.bills[no];
    if (!b) continue;
    const bYear = Number(b.year || (b.f && b.f.date ? b.f.date.slice(0, 4) : 0));
    if (bYear && bYear < currentYear) {
      delete data.bills[no];
    }
  }

  // 3. Delete prior year counters
  data.counters = data.counters || {};
  for (const k in data.counters) {
    for (const y in data.counters[k]) {
      if (Number(y) < currentYear) {
        delete data.counters[k][y];
      }
    }
  }

  // 4. Fill missing counters from bills only when a counter is not yet initialized (preserve Reset Bill Count)
  if (!skipCounterRecompute) {
    for (const k of ['lz', 'ksc', 'sg']) {
      data.counters[k] = data.counters[k] || {};
      const maxPerYear = {};
      for (const no in (data.bills || {})) {
        const b = data.bills[no];
        if (!b || b.key !== k) continue;
        const y = b.year || (b.f && b.f.date ? b.f.date.slice(0, 4) : '') || String(currentYear);
        const m = String(no).match(/(\d+)$/);
        if (m) {
          const n = +m[1];
          if (n > (maxPerYear[y] || 0)) maxPerYear[y] = n;
        }
      }
      for (const y in maxPerYear) {
        if (!data.counters[k][y]) {
          data.counters[k][y] = maxPerYear[y] + 1;
        }
      }
    }
  }

  return data;
}

let writeQueue = Promise.resolve();
function withDbLock(fn) {
  const next = writeQueue.then(fn, fn);
  writeQueue = next.catch(() => {});
  return next;
}

function loadData() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const raw = fs.readFileSync(DB_FILE, 'utf8');
      if (!raw || !raw.trim()) return getEmptyData();
      const data = JSON.parse(raw);
      return cleanupData(data);
    }
  } catch (e) {
    console.error('Error loading db.json:', e);
  }
  return getEmptyData();
}

function saveData(data, skipCounterRecompute = false) {
  try {
    const clean = cleanupData(data, skipCounterRecompute);
    const tmpFile = DB_FILE + '.tmp.' + Date.now();
    fs.writeFileSync(tmpFile, JSON.stringify(clean, null, 2), 'utf8');
    try {
      fs.renameSync(tmpFile, DB_FILE);
    } catch(renErr) {
      fs.writeFileSync(DB_FILE, JSON.stringify(clean, null, 2), 'utf8');
      try { fs.unlinkSync(tmpFile); } catch(e){}
    }
    return true;
  } catch (e) {
    console.error('Error saving db.json:', e);
    try {
      fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2), 'utf8');
      return true;
    } catch(err2) {
      console.error('Fatal saving db.json:', err2);
      return false;
    }
  }
}

function parseJsonBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        resolve(JSON.parse(body || '{}'));
      } catch (e) {
        resolve({});
      }
    });
  });
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-cache, no-store, must-revalidate'
  });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    res.end();
    return;
  }

  const urlParts = req.url.split('?');
  const reqPath = decodeURI(urlParts[0]);

  // ================= API ENDPOINTS =================
  if (reqPath.startsWith('/api/')) {
    await withDbLock(async () => {
    if (reqPath === '/api/status' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, now: Date.now() });
      return;
    }

    if (reqPath === '/api/data' && req.method === 'GET') {
      const data = loadData();
      sendJson(res, 200, { ok: true, data });
      return;
    }

    if (reqPath === '/api/save-bill' && req.method === 'POST') {
      const payload = await parseJsonBody(req);
      const { no, key, f, isDraft } = payload;
      if (!no || !key) {
        sendJson(res, 400, { ok: false, error: 'Missing bill no or key' });
        return;
      }
      const data = loadData();
      data.bills = data.bills || {};
      const year = payload.year || (f && f.date ? f.date.slice(0, 4) : '') || (no ? (no.match(/^(\d{4})/) || [])[1] : '') || String(new Date().getFullYear());
      data.bills[no] = {
        id: no,
        no: no,
        key: key,
        year: year,
        updatedAt: Date.now(),
        isDraft: !!isDraft,
        isCounted: payload.isCounted !== undefined ? !!payload.isCounted : !isDraft,
        f: f
      };

      // Also ensure counter reflects this bill
      const m = no.match(new RegExp('^' + year + '[A-Z]+(\\d+)$', 'i'));
      if (m) {
        const nextN = (+m[1]) + 1;
        data.counters[key] = data.counters[key] || {};
        if (nextN > (data.counters[key][year] || 0)) {
          data.counters[key][year] = nextN;
        }
      }

      saveData(data);
      sendJson(res, 200, { ok: true, counters: data.counters, bills: data.bills });
      return;
    }

    if (reqPath === '/api/save-draft' && req.method === 'POST') {
      const payload = await parseJsonBody(req);
      const { key, draft } = payload;
      if (!key || !draft || !draft.id) {
        sendJson(res, 400, { ok: false, error: 'Invalid draft payload' });
        return;
      }
      const data = loadData();
      data.drafts[key] = data.drafts[key] || [];
      const idx = data.drafts[key].findIndex(d => d.id === draft.id);
      if (idx !== -1) {
        data.drafts[key][idx] = draft;
      } else {
        data.drafts[key].push(draft);
      }
      saveData(data);
      sendJson(res, 200, { ok: true, drafts: data.drafts[key] });
      return;
    }

    if (reqPath === '/api/delete-draft' && req.method === 'POST') {
      const payload = await parseJsonBody(req);
      const { key, id, no } = payload;
      const data = loadData();
      if (key && data.drafts[key]) {
        data.drafts[key] = (data.drafts[key] || []).filter(d => d.id !== id && (!no || d.no !== no));
      } else {
        for (const k of ['lz', 'ksc', 'sg']) {
          if (Array.isArray(data.drafts[k])) {
            data.drafts[k] = data.drafts[k].filter(d => d.id !== id && (!no || d.no !== no));
          }
        }
      }
      saveData(data);
      sendJson(res, 200, { ok: true, drafts: key ? data.drafts[key] : data.drafts });
      return;
    }

    if (reqPath === '/api/delete-bill' && req.method === 'POST') {
      const payload = await parseJsonBody(req);
      const { no } = payload;
      if (!no) {
        sendJson(res, 400, { ok: false, error: 'Missing bill number' });
        return;
      }
      const data = loadData();
      data.bills = data.bills || {};
      const removed = data.bills[no];
      if (removed) {
        delete data.bills[no];
      }
      // Also remove matching draft if any
      for (const k of ['lz', 'ksc', 'sg']) {
        if (Array.isArray(data.drafts[k])) {
          data.drafts[k] = data.drafts[k].filter(d => d.id !== no && d.no !== no);
        }
      }
      // Recompute counter for the affected business/year cleanly
      if (removed && removed.key) {
        const rk = removed.key;
        const ry = String(removed.year || (removed.f && removed.f.date ? removed.f.date.slice(0, 4) : '') || new Date().getFullYear());
        let maxN = 0;
        const re = new RegExp('^' + ry + '[A-Z]+(\\d+)$', 'i');
        for (const bNo in data.bills) {
          const b = data.bills[bNo];
          if (!b || b.key !== rk) continue;
          const m = String(bNo).match(re);
          if (m && +m[1] > maxN) maxN = +m[1];
        }
        data.counters[rk] = data.counters[rk] || {};
        data.counters[rk][ry] = maxN + 1;
      }
      saveData(data, true);
      sendJson(res, 200, { ok: true, bills: data.bills, counters: data.counters });
      return;
    }

    if (reqPath === '/api/save-biz' && req.method === 'POST') {
      const payload = await parseJsonBody(req);
      const { key, biz } = payload;
      const data = loadData();
      data.biz = data.biz || {};
      data.biz[key] = biz;
      saveData(data);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (reqPath === '/api/count-bill' && req.method === 'POST') {
      const payload = await parseJsonBody(req);
      const { key, year, no, nextCounter } = payload;
      const data = loadData();
      data.counters[key] = data.counters[key] || {};
      if (nextCounter && nextCounter > (data.counters[key][year] || 0)) {
        data.counters[key][year] = nextCounter;
      }
      saveData(data);
      sendJson(res, 200, { ok: true, counters: data.counters });
      return;
    }

    if (reqPath === '/api/save-settings' && req.method === 'POST') {
      const payload = await parseJsonBody(req);
      const data = loadData();
      data.settings = Object.assign({}, data.settings || {}, payload || {});
      saveData(data, true);
      sendJson(res, 200, { ok: true, settings: data.settings });
      return;
    }

    if (reqPath === '/api/reset-counters' && req.method === 'POST') {
      const currentYear = String(new Date().getFullYear());
      const data = loadData();
      data.counters = {
        lz: { [currentYear]: 1 },
        ksc: { [currentYear]: 1 },
        sg: { [currentYear]: 1 }
      };
      saveData(data, true);
      sendJson(res, 200, { ok: true, counters: data.counters });
      return;
    }

    if (reqPath === '/api/reset-all' && req.method === 'POST') {
      const currentYear = String(new Date().getFullYear());
      const data = loadData();
      data.bills = {};
      data.counters = {
        lz: { [currentYear]: 1 },
        ksc: { [currentYear]: 1 },
        sg: { [currentYear]: 1 }
      };
      data.drafts = { lz: [], ksc: [], sg: [] };
      saveData(data, true);
      sendJson(res, 200, { ok: true });
      return;
    }

    sendJson(res, 404, { ok: false, error: 'API route not found' });
    });
    return;
  }

  // ================= STATIC FILES =================
  let filePath = path.join(BASE_DIR, reqPath === '/' ? 'index.html' : path.normalize(reqPath).replace(/^(\.\.[\/\\])+/, ''));

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      const indexPath = path.join(BASE_DIR, 'index.html');
      fs.readFile(indexPath, (err2, data) => {
        if (err2) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('404 Not Found');
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache, no-store, must-revalidate'
        });
        res.end(data);
      });
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache, no-store, must-revalidate'
    });

    const stream = fs.createReadStream(filePath);
    stream.pipe(res);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Billing Server is running at http://localhost:${PORT}`);
  console.log(`Also accessible on local network on port ${PORT}`);
});
