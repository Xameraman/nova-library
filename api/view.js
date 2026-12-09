// POST /api/view { id, request_id? } — confirmed, retry-safe pack view counter.
// Environment variables: NOVA_SCRIPT_URL and NOVA_SECRET.
// The Apps Script endpoint uses the same request_id replay cache as other writes,
// but receives a short (300 ms) script-lock window so website traffic never queues staff writes.
const crypto = require('crypto');

const hits = new Map(); // per-IP, per-Vercel-instance flood limit (best effort)
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function tooMany(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter(t => now - t < 60000);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > 40;
}

function jsonResponse(res, status, body) {
  res.status(status).json(body);
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { jsonResponse(res, 405, { ok: false, counted: false, error: 'method_not_allowed' }); return; }

  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (tooMany(ip)) { jsonResponse(res, 429, { ok: false, counted: false, error: 'rate_limited', retryable: false }); return; }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  const id = Number(body && body.id);
  if (!Number.isInteger(id) || id < 1 || id > 1e9) {
    jsonResponse(res, 400, { ok: false, counted: false, error: 'bad_id' });
    return;
  }

  const url = process.env.NOVA_SCRIPT_URL;
  const secret = process.env.NOVA_SECRET;
  if (!url || !secret) {
    console.error('[NOVA view] not counted: NOVA_SCRIPT_URL or NOVA_SECRET is missing.');
    jsonResponse(res, 503, { ok: false, counted: false, error: 'not_configured', retryable: false });
    return;
  }

  // Reuse the same id across retries. If Apps Script committed the increment but its
  // response was delayed/lost, run_() returns the cached first result instead of adding twice.
  const clientRequestId = String(body && body.request_id || '').trim();
  const requestId = /^[A-Za-z0-9:_-]{8,56}$/.test(clientRequestId)
    ? 'webview:' + clientRequestId
    : 'webview:' + crypto.randomUUID();

  const startedAt = Date.now();
  const waits = [0, 200, 500];
  let lastError = 'unreachable';
  let lastMessage = '';

  for (let attempt = 0; attempt < waits.length; attempt++) {
    if (waits[attempt]) await delay(waits[attempt]);
    try {
      const upstream = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ secret, action: 'view', id, request_id: requestId }),
        redirect: 'follow',
        signal: AbortSignal.timeout(1800)
      });

      const raw = await upstream.text();
      let data;
      try { data = JSON.parse(raw); } catch { data = null; }

      if (data && data.ok === true && data.counted === true && Number.isSafeInteger(Number(data.views)) && Number(data.views) >= 1) {
        jsonResponse(res, 200, {
          ok: true,
          counted: true,
          views: Number(data.views),
          replayed: Boolean(data.replayed)
        });
        return;
      }

      const error = data && typeof data.error === 'string' ? data.error : '';
      if (error === 'busy' || data && data.retryable === true) {
        lastError = error || 'busy';
        lastMessage = data.message || 'The database is busy.';
        continue;
      }
      if (error === 'not_found') {
        jsonResponse(res, 404, { ok: false, counted: false, error: 'not_found' });
        return;
      }
      if (!upstream.ok || !data || data.ok !== true || data.counted !== true) {
        lastError = error || (data && data.counted === false ? 'not_counted' : 'bad_response');
        lastMessage = data && data.message ? String(data.message).slice(0, 180) : `Unexpected database reply (HTTP ${upstream.status}).`;
        // Only retry transient upstream/server failures. Schema/configuration errors need repair, not repetition.
        if (upstream.status >= 500 || !data) continue;
        console.warn('[NOVA view] not counted.', { pack_id: id, reason: lastError, attempts: attempt + 1, latency_ms: Date.now() - startedAt });
        jsonResponse(res, 502, { ok: false, counted: false, error: lastError, message: lastMessage, retryable: false });
        return;
      }
    } catch (error) {
      lastError = error && error.name === 'TimeoutError' ? 'timeout' : 'unreachable';
      lastMessage = 'The database did not answer in time.';
    }
  }

  console.warn('[NOVA view] count was not confirmed.', {
    pack_id: id,
    reason: lastError,
    attempts: waits.length,
    latency_ms: Date.now() - startedAt
  });
  jsonResponse(res, 503, {
    ok: false,
    counted: false,
    error: lastError,
    message: lastMessage || 'The database is busy or unavailable. The browser may retry later.',
    retryable: true
  });
};
