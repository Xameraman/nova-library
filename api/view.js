// POST /api/view  { id }  — counts one view of a pack. Best effort: the page never waits for it or shows errors.
// Environment variables: NOVA_SCRIPT_URL, NOVA_SECRET (same value as the Apps Script property of the same name).

const hits = new Map();           // per-IP counter in this server instance (best-effort flood limit)
function tooMany(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter(t => now - t < 60000);
  list.push(now); hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > 40;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.status(405).json({ ok: false }); return; }
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (tooMany(ip)) { res.status(429).json({ ok: false }); return; }
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  const id = Number(body && body.id);
  if (!Number.isInteger(id) || id < 1 || id > 1e9) { res.status(400).json({ ok: false }); return; }
  const url = process.env.NOVA_SCRIPT_URL, secret = process.env.NOVA_SECRET;
  if (!url || !secret) { res.status(200).json({ ok: false }); return; }
  try {
    await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ secret, action: 'view', id }), redirect: 'follow', signal: AbortSignal.timeout(15000) });
    res.status(200).json({ ok: true });
  } catch { res.status(200).json({ ok: false }); }
};
