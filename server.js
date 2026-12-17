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

function computeExpiresAt(startDate, retentionYears) {
  if (retentionYears === 'never' || retentionYears === 0 || retentionYears === '0') return null;
  const numYears = Number(retentionYears) || 1;
  let y, m, d;
  if (typeof startDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(startDate)) {
    const parts = startDate.slice(0, 10).split('-').map(Number);
    [y, m, d] = parts;
  } else {
    const parsed = startDate ? new Date(startDate) : new Date();
    const dt = isNaN(parsed.getTime()) ? new Date() : parsed;
    y = dt.getUTCFullYear();
    m = dt.getUTCMonth() + 1;
    d = dt.getUTCDate();
  }
  const expDate = new Date(Date.UTC(y + numYears, m - 1, d));
  expDate.setUTCDate(expDate.getUTCDate() + 1);
  expDate.setUTCHours(23, 59, 59, 999);
  return expDate.toISOString();
}

function isDocExpired(doc, defaultRetention) {
  if (!doc) return false;
  if (doc.expiresAt) {
    const expTime = new Date(doc.expiresAt).getTime();
    if (!isNaN(expTime)) return Date.now() >= expTime;
  }
  if (defaultRetention === 'never') return false;
  if (doc.f && doc.f.date) {
    const fallbackExp = computeExpiresAt(doc.f.date, doc.retentionYears || defaultRetention || 1);
    if (fallbackExp) return Date.now() >= new Date(fallbackExp).getTime();
  }
  return false;
}

function cleanupData(data, skipCounterRecompute = false) {
  if (!data || typeof data !== 'object') data = getEmptyData();
  const now = Date.now();
  const currentYear = new Date().getFullYear();
  const WEEK = 7 * 864e5;
  const retention = (data.settings && data.settings.retentionYears) || 1;

  // 1. Delete drafts older than 7 days or past expiration
  data.drafts = data.drafts || {};
  for (const k of ['lz', 'ksc', 'sg']) {
    if (Array.isArray(data.drafts[k])) {
      data.drafts[k] = data.drafts[k].filter(d => d && (now - d.at) < WEEK && !isDocExpired(d, retention));
    } else {
      data.drafts[k] = [];
    }
  }

  // 2. Delete bills only when expired according to retention settings (expiresAt)
  data.bills = data.bills || {};
  for (const no in data.bills) {
    const b = data.bills[no];
    if (!b) { delete data.bills[no]; continue; }
    if (isDocExpired(b, retention)) {
      delete data.bills[no];
    }
  }

  // 3. Clean prior year counters only if no non-expired bills exist for that year
  data.counters = data.counters || {};
  for (const k in data.counters) {
    for (const y in data.counters[k]) {
      if (Number(y) < currentYear) {
        const hasBillsInYear = Object.values(data.bills).some(b => b && b.key === k && String(b.year || (b.f && b.f.date ? b.f.date.slice(0, 4) : '')) === String(y));
        if (!hasBillsInYear) {
          delete data.counters[k][y];
        }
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
    req.on('error', () => resolve({}));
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
  let reqPath = urlParts[0];
  try {
    reqPath = decodeURI(urlParts[0]);
  } catch (e) {}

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
      const retention = (data.settings && data.settings.retentionYears) || 1;
      const billDate = (f && f.date) ? f.date : new Date().toISOString();
      const expiresAt = payload.expiresAt !== undefined ? payload.expiresAt : computeExpiresAt(billDate, retention);
      data.bills[no] = {
        id: no,
        no: no,
        key: key,
        year: year,
        updatedAt: Date.now(),
        isDraft: !!isDraft,
        isCounted: payload.isCounted !== undefined ? !!payload.isCounted : !isDraft,
        retentionYears: retention,
        expiresAt: expiresAt,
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
      const targetUpper = no ? String(no).toUpperCase() : '';
      if (key && data.drafts[key]) {
        data.drafts[key] = (data.drafts[key] || []).filter(d => d.id !== id && (!targetUpper || String(d.no || '').toUpperCase() !== targetUpper));
      } else {
        for (const k of ['lz', 'ksc', 'sg']) {
          if (Array.isArray(data.drafts[k])) {
            data.drafts[k] = data.drafts[k].filter(d => d.id !== id && (!targetUpper || String(d.no || '').toUpperCase() !== targetUpper));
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
      const targetUpper = String(no).toUpperCase();
      let removed = null;
      for (const bKey of Object.keys(data.bills)) {
        if (String(bKey).toUpperCase() === targetUpper) {
          removed = data.bills[bKey];
          delete data.bills[bKey];
        }
      }
      // Also remove matching draft if any
      for (const k of ['lz', 'ksc', 'sg']) {
        if (Array.isArray(data.drafts[k])) {
          data.drafts[k] = data.drafts[k].filter(d => d.id !== no && String(d.no || '').toUpperCase() !== targetUpper);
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
      if (payload && payload.retentionYears !== undefined) {
        for (const no in (data.bills || {})) {
          const b = data.bills[no];
          if (!b) continue;
          const bDate = (b.f && b.f.date) ? b.f.date : new Date(b.updatedAt || Date.now()).toISOString();
          b.retentionYears = payload.retentionYears;
          b.expiresAt = computeExpiresAt(bDate, payload.retentionYears);
        }
      }
      saveData(data, true);
      sendJson(res, 200, { ok: true, settings: data.settings });
      return;
    }

    if (reqPath === '/api/sweep-expired' && req.method === 'POST') {
      let rawData = getEmptyData();
      try {
        if (fs.existsSync(DB_FILE)) {
          const raw = fs.readFileSync(DB_FILE, 'utf8');
          if (raw && raw.trim()) rawData = JSON.parse(raw);
        }
      } catch (e) {}
      const beforeBills = Object.keys(rawData.bills || {}).length;
      const beforeDrafts = ['lz', 'ksc', 'sg'].reduce((s, k) => s + ((rawData.drafts && rawData.drafts[k] && rawData.drafts[k].length) || 0), 0);
      saveData(rawData, true);
      const after = loadData();
      const afterBills = Object.keys(after.bills || {}).length;
      const afterDrafts = ['lz', 'ksc', 'sg'].reduce((s, k) => s + ((after.drafts && after.drafts[k] && after.drafts[k].length) || 0), 0);
      sendJson(res, 200, { ok: true, purged: Math.max(0, (beforeBills - afterBills) + (beforeDrafts - afterDrafts)) });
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
