// GET /api/check-link?id=7 — "Check link availability". The server asks the download host whether the page answers.
// It only ever contacts the link already stored for that pack (never an address supplied by the visitor).
// Result: ok (the host answered normally) · gone (the host says "not found") · unknown (blocked, slow, or an error — cannot tell).
// This is a hint, NOT a safety check, and "unknown"/"gone" do not prove a link is permanently broken: staff still investigate reports.
const { clientIp, getLibrary } = require('./_shared');

const recent = new Map();      // per visitor: 10 checks a minute (best effort per server instance)
const results = new Map();     // per pack: remember the answer for 10 minutes so the host is not hammered
function tooMany(ip) {
  const now = Date.now(); const list = (recent.get(ip) || []).filter(t => now - t < 60000);
  list.push(now); recent.set(ip, list); if (recent.size > 5000) recent.clear();
  return list.length > 10;
}
function allowedHost(host) {
  if (!host || host === 'localhost' || /\.(local|internal|localhost|lan)$/i.test(host)) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':') || /^\[/.test(host)) return false;      // no raw IP addresses
  return true;
}
const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; NOVA-LinkCheck/1.0)', Accept: '*/*' };

async function probe(url) {
  const attempt = async (method, headers = {}) => {
    const r = await fetch(url, { method, redirect: 'follow', signal: AbortSignal.timeout(8000), headers: { ...UA, ...headers } });
    return { status: r.status, challenge: Boolean(r.headers && r.headers.get && r.headers.get('cf-mitigated')) };
  };
  try {
    let r = await attempt('HEAD');
    if ([400, 403, 405, 501].includes(r.status)) r = await attempt('GET', { Range: 'bytes=0-0' });   // many hosts refuse HEAD
    return r;
  } catch { return { status: null, challenge: false }; }
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') { res.status(405).json({ ok: false }); return; }
  const id = Number((req.query && req.query.id) || new URL(req.url, 'http://x').searchParams.get('id'));
  if (!Number.isInteger(id) || id < 1 || id > 1e9) { res.status(400).json({ ok: false, error: 'bad_id' }); return; }
  if (tooMany(clientIp(req))) { res.status(429).json({ ok: false, error: 'rate_limited', message: 'Please wait a moment before checking again.' }); return; }
  const hit = results.get(id);
  if (hit && Date.now() - hit.at < 600000) { res.status(200).json({ ...hit.body, cached: true }); return; }
  let pack;
  try { pack = ((await getLibrary()).packs || []).find(p => p.id === id); } catch { res.status(502).json({ ok: false, error: 'unavailable' }); return; }
  if (!pack) { res.status(404).json({ ok: false, error: 'not_found' }); return; }
  let u; try { u = new URL(pack.link); } catch { u = null; }
  if (!u || u.protocol !== 'https:' || !allowedHost(u.hostname)) { res.status(200).json({ ok: true, result: 'unknown', status: null, host: u ? u.hostname : '' }); return; }
  const r = await probe(u.href);
  const result = r.status !== null && !r.challenge && r.status >= 200 && r.status < 400 ? 'ok' : (r.status === 404 || r.status === 410) ? 'gone' : 'unknown';
  const body = { ok: true, result, status: r.status, host: u.hostname, checked_at: new Date().toISOString() };
  results.set(id, { at: Date.now(), body }); if (results.size > 2000) results.clear();
  res.status(200).json(body);
};
