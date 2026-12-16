/**
 * Vercel Serverless API Router for BillPay (/api/*)
 * Zero-Firebase persistent backend supporting:
 * 1. Upstash Redis / Vercel KV (UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN or KV_REST_API_*)
 * 2. Private GitHub Gist (GITHUB_TOKEN + GITHUB_GIST_ID)
 */

const REDIS_KEY = 'billspay:db:v1';
const GIST_FILENAME = 'billpay-db.json';

function findPrefixedPair(urlSuffix, tokenSuffix) {
  for (const k of Object.keys(process.env)) {
    if (k.endsWith(urlSuffix) && process.env[k]) {
      const prefix = k.slice(0, k.length - urlSuffix.length);
      const tok = process.env[prefix + tokenSuffix];
      if (tok) return { url: process.env[k], token: tok };
    }
  }
  return null;
}

function getStorageBackend() {
  const directUrl = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
  const directTok = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
  if (directUrl && directTok) {
    return { type: 'redis', url: directUrl.replace(/\/+$/, ''), token: directTok };
  }
  const prefixed = findPrefixedPair('_UPSTASH_REDIS_REST_URL', '_UPSTASH_REDIS_REST_TOKEN')
    || findPrefixedPair('_KV_REST_API_URL', '_KV_REST_API_TOKEN');
  if (prefixed) {
    return { type: 'redis', url: prefixed.url.replace(/\/+$/, ''), token: prefixed.token };
  }
  const ghToken = process.env.GITHUB_TOKEN || '';
  const ghGistId = process.env.GITHUB_GIST_ID || '';
  if (ghToken && ghGistId) {
    return { type: 'gist', token: ghToken, gistId: ghGistId };
  }
  return null;
}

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
    [y, m, d] = startDate.slice(0, 10).split('-').map(Number);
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

  data.drafts = data.drafts || {};
  for (const k of ['lz', 'ksc', 'sg']) {
    data.drafts[k] = Array.isArray(data.drafts[k])
      ? data.drafts[k].filter(d => d && (now - d.at) < WEEK && !isDocExpired(d, retention))
      : [];
  }

  data.bills = data.bills || {};
  for (const no in data.bills) {
    if (isDocExpired(data.bills[no], retention)) delete data.bills[no];
  }

  data.counters = data.counters || { lz: {}, ksc: {}, sg: {} };
  const activeCounts = { lz: {}, ksc: {}, sg: {} };
  const prefixes = { lz: 'LZ', ksc: 'KSC', sg: 'SG' };

  for (const no in data.bills) {
    const b = data.bills[no];
    if (!b) continue;
    const k = b.key || (no.includes('KSC') ? 'ksc' : no.includes('SG') ? 'sg' : 'lz');
    const yearMatch = no.match(/^(\d{4})/);
    const y = b.year || (b.f && b.f.date ? b.f.date.slice(0, 4) : '') || (yearMatch ? yearMatch[1] : String(currentYear));
    const re = new RegExp('^' + y + prefixes[k] + '(\\d+)$', 'i');
    const m = no.match(re);
    if (m) {
      const n = +m[1];
      if (!activeCounts[k][y] || n > activeCounts[k][y]) activeCounts[k][y] = n;
    }
  }

  for (const k of ['lz', 'ksc', 'sg']) {
    data.counters[k] = data.counters[k] || {};
    for (const y in data.counters[k]) {
      if (Number(y) < currentYear && !activeCounts[k][y]) delete data.counters[k][y];
    }
    if (!skipCounterRecompute) {
      for (const y in activeCounts[k]) {
        const nextC = activeCounts[k][y] + 1;
        if (!data.counters[k][y]) data.counters[k][y] = nextC;
      }
    }
  }
  return data;
}

async function kvCmd(backend, commandParts) {
  const res = await fetch(backend.url, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + backend.token,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(commandParts)
  });
  if (!res.ok) throw new Error('KV error ' + res.status);
  return res.json();
}

async function loadData(backend) {
  if (backend.type === 'redis') {
    const out = await kvCmd(backend, ['GET', REDIS_KEY]);
    if (!out || !out.result) return cleanupData(getEmptyData());
    const parsed = typeof out.result === 'string' ? JSON.parse(out.result) : out.result;
    return cleanupData(parsed);
  }
  const r = await fetch('https://api.github.com/gists/' + backend.gistId, {
    headers: {
      Authorization: 'Bearer ' + backend.token,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    }
  });
  if (!r.ok) throw new Error('GitHub Gist error ' + r.status);
  const g = await r.json();
  const fileObj = g && g.files && (g.files[GIST_FILENAME] || Object.values(g.files)[0]);
  if (!fileObj || !fileObj.content) return cleanupData(getEmptyData());
  return cleanupData(JSON.parse(fileObj.content));
}

async function saveData(backend, data, skipCounterRecompute = false) {
  const clean = cleanupData(data, skipCounterRecompute);
  const jsonStr = JSON.stringify(clean);
  if (backend.type === 'redis') {
    await kvCmd(backend, ['SET', REDIS_KEY, jsonStr]);
  } else {
    const r = await fetch('https://api.github.com/gists/' + backend.gistId, {
      method: 'PATCH',
      headers: {
        Authorization: 'Bearer ' + backend.token,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28'
      },
      body: JSON.stringify({ files: { [GIST_FILENAME]: { content: jsonStr } } })
    });
    if (!r.ok) throw new Error('GitHub Gist save error ' + r.status);
  }
  return clean;
}

function getBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body.trim()) {
    try { return JSON.parse(req.body); } catch (e) { return {}; }
  }
  return {};
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const backend = getStorageBackend();
  if (!backend) {
    return res.status(503).json({ ok: false, unconfigured: true, error: 'Remote storage not configured on Vercel' });
  }

  const action = String((req.query && req.query.action) || '').toLowerCase();
  const body = getBody(req);

  try {
    if (action === 'status' && req.method === 'GET') {
      return res.status(200).json({ ok: true, online: true, storage: backend.type, timestamp: Date.now() });
    }

    if (action === 'data' && req.method === 'GET') {
      const data = await loadData(backend);
      return res.status(200).json({ ok: true, data });
    }

    if (action === 'save-bill' && req.method === 'POST') {
      const { no, key, f, isDraft } = body;
      if (!no || !key) return res.status(400).json({ ok: false, error: 'Missing bill no or key' });
      const data = await loadData(backend);
      const year = body.year || (f && f.date ? f.date.slice(0, 4) : '') || (no.match(/^(\d{4})/) || [])[1] || String(new Date().getFullYear());
      const retention = (data.settings && data.settings.retentionYears) || 1;
      const billDate = (f && f.date) ? f.date : new Date().toISOString();
      const expiresAt = body.expiresAt !== undefined ? body.expiresAt : computeExpiresAt(billDate, retention);
      data.bills[no] = {
        id: no, no, key, year, updatedAt: Date.now(),
        isDraft: !!isDraft,
        isCounted: body.isCounted !== undefined ? !!body.isCounted : !isDraft,
        retentionYears: retention, expiresAt, f
      };
      const m = no.match(new RegExp('^' + year + '[A-Z]+(\\d+)$', 'i'));
      if (m) {
        const nextN = (+m[1]) + 1;
        data.counters[key] = data.counters[key] || {};
        if (nextN > (data.counters[key][year] || 0)) data.counters[key][year] = nextN;
      }
      const clean = await saveData(backend, data);
      return res.status(200).json({ ok: true, counters: clean.counters, bills: clean.bills });
    }

    if (action === 'save-draft' && req.method === 'POST') {
      const { key, draft } = body;
      if (!key || !draft || !draft.id) return res.status(400).json({ ok: false, error: 'Invalid draft payload' });
      const data = await loadData(backend);
      data.drafts[key] = data.drafts[key] || [];
      const idx = data.drafts[key].findIndex(d => d.id === draft.id);
      if (idx !== -1) data.drafts[key][idx] = draft;
      else data.drafts[key].push(draft);
      await saveData(backend, data);
      return res.status(200).json({ ok: true });
    }

    if (action === 'delete-draft' && req.method === 'POST') {
      const { key, id, no } = body;
      const data = await loadData(backend);
      if (data.drafts && data.drafts[key]) {
        data.drafts[key] = data.drafts[key].filter(d => d.id !== id);
      }
      if (no && data.bills) {
        const targetUp = String(no).toUpperCase();
        for (const kNo of Object.keys(data.bills)) {
          if (String(kNo).toUpperCase() === targetUp) delete data.bills[kNo];
        }
      }
      const clean = await saveData(backend, data, true);
      return res.status(200).json({ ok: true, counters: clean.counters });
    }

    if (action === 'delete-bill' && req.method === 'POST') {
      const { no } = body;
      const data = await loadData(backend);
      const targetUp = no ? String(no).toUpperCase() : '';
      if (targetUp && data.bills) {
        for (const kNo of Object.keys(data.bills)) {
          if (String(kNo).toUpperCase() === targetUp) delete data.bills[kNo];
        }
      }
      if (targetUp && data.drafts) {
        for (const k of ['lz', 'ksc', 'sg']) {
          if (data.drafts[k]) data.drafts[k] = data.drafts[k].filter(d => String(d.no || '').toUpperCase() !== targetUp && String(d.id || '').toUpperCase() !== targetUp);
        }
      }
      const delKey = no && (no.includes('KSC') ? 'ksc' : no.includes('SG') ? 'sg' : 'lz');
      const delYr = (no && (no.match(/^(\d{4})/) || [])[1]) || String(new Date().getFullYear());
      if (delKey) {
        const prefix = delKey === 'ksc' ? 'KSC' : delKey === 'sg' ? 'SG' : 'LZ';
        const re = new RegExp('^' + delYr + prefix + '(\\d+)$', 'i');
        let maxN = 0;
        for (const bNo in (data.bills || {})) {
          const m = bNo.match(re);
          if (m && +m[1] > maxN) maxN = +m[1];
        }
        data.counters[delKey] = data.counters[delKey] || {};
        data.counters[delKey][delYr] = maxN + 1;
      }
      const clean = await saveData(backend, data, true);
      return res.status(200).json({ ok: true, counters: clean.counters });
    }

    if (action === 'save-biz' && req.method === 'POST') {
      const { key, biz } = body;
      const data = await loadData(backend);
      if (key && biz) {
        data.biz = data.biz || {};
        data.biz[key] = biz;
        await saveData(backend, data);
      }
      return res.status(200).json({ ok: true });
    }

    if (action === 'count-bill' && req.method === 'POST') {
      const { key, year, nextCounter } = body;
      const data = await loadData(backend);
      if (key && year && typeof nextCounter === 'number') {
        data.counters[key] = data.counters[key] || {};
        if (nextCounter > (data.counters[key][year] || 0)) data.counters[key][year] = nextCounter;
        await saveData(backend, data);
      }
      return res.status(200).json({ ok: true, counters: data.counters });
    }

    if (action === 'save-settings' && req.method === 'POST') {
      const data = await loadData(backend);
      data.settings = Object.assign({}, data.settings || {}, body);
      if (body.retentionYears) {
        const ret = body.retentionYears;
        for (const no in (data.bills || {})) {
          const b = data.bills[no];
          if (!b) continue;
          const bDate = (b.f && b.f.date) ? b.f.date : new Date(b.updatedAt || Date.now()).toISOString();
          b.retentionYears = ret;
          b.expiresAt = computeExpiresAt(bDate, ret);
        }
      }
      await saveData(backend, data);
      return res.status(200).json({ ok: true, settings: data.settings });
    }

    if (action === 'sweep-expired' && req.method === 'POST') {
      const data = await loadData(backend);
      const retention = (data.settings && data.settings.retentionYears) || 1;
      let purged = 0;
      for (const no in (data.bills || {})) {
        if (isDocExpired(data.bills[no], retention)) { delete data.bills[no]; purged++; }
      }
      for (const k of ['lz', 'ksc', 'sg']) {
        if (Array.isArray(data.drafts[k])) {
          const before = data.drafts[k].length;
          data.drafts[k] = data.drafts[k].filter(d => !isDocExpired(d, retention));
          purged += before - data.drafts[k].length;
        }
      }
      await saveData(backend, data, true);
      return res.status(200).json({ ok: true, purged });
    }

    if (action === 'reset-counters' && req.method === 'POST') {
      const data = await loadData(backend);
      const currentYear = String(new Date().getFullYear());
      data.counters = { lz: { [currentYear]: 1 }, ksc: { [currentYear]: 1 }, sg: { [currentYear]: 1 } };
      await saveData(backend, data, true);
      return res.status(200).json({ ok: true });
    }

    if (action === 'reset-all' && req.method === 'POST') {
      const data = getEmptyData();
      const currentYear = String(new Date().getFullYear());
      data.counters = { lz: { [currentYear]: 1 }, ksc: { [currentYear]: 1 }, sg: { [currentYear]: 1 } };
      await saveData(backend, data, true);
      return res.status(200).json({ ok: true });
    }

    return res.status(404).json({ ok: false, error: 'Unknown API action' });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }
};
