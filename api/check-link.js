// GET /api/check-link?id=7 — "Check link availability". The server asks the download host and reads the answer carefully.
// It only ever contacts the link already stored for that pack (never an address supplied by the visitor).
// Result: available · unavailable · unable (= "Unable to verify"). See _linkcheck.js for the rules (soft-404 pages, redirects, anti-bot protection).
// A hint, NOT a safety check, and "unable" never means the link is broken.
const { clientIp, getLibrary } = require('./_shared');
const { checkLink } = require('./_linkcheck');

const recent = new Map();      // per visitor: 10 checks a minute (best effort per server instance)
const results = new Map();     // per pack: remember the answer for 10 minutes so the host is not hammered
let inFlight = 0;
function tooMany(ip) {
  const now = Date.now(); const list = (recent.get(ip) || []).filter(t => now - t < 60000);
  list.push(now); recent.set(ip, list); if (recent.size > 5000) recent.clear();
  return list.length > 10;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') { res.status(405).json({ ok: false }); return; }
  const id = Number((req.query && req.query.id) || new URL(req.url, 'http://x').searchParams.get('id'));
  if (!Number.isInteger(id) || id < 1 || id > 1e9) { res.status(400).json({ ok: false, error: 'bad_id' }); return; }
  if (tooMany(clientIp(req))) { res.status(429).json({ ok: false, error: 'rate_limited', message: 'Please wait a moment before checking again.' }); return; }
  const hit = results.get(id);
  if (hit && Date.now() - hit.at < 600000) { res.status(200).json({ ...hit.body, cached: true }); return; }
  if (inFlight >= 4) { res.status(429).json({ ok: false, error: 'rate_limited', message: 'Many checks are running. Please try again in a moment.' }); return; }
  let pack;
  try { pack = ((await getLibrary()).packs || []).find(p => p.id === id); } catch { res.status(502).json({ ok: false, error: 'unavailable' }); return; }
  if (!pack) { res.status(404).json({ ok: false, error: 'not_found' }); return; }
  inFlight++;
  let r;
  try { r = await checkLink(pack.link); } catch { r = { status: 'unable', label: 'Unable to verify', reason: 'The check failed unexpectedly.' }; } finally { inFlight--; }
  const body = { ok: true, result: r.status, label: r.label, reason: r.reason, http: r.http || null, redirects: r.redirects || 0, host: r.host || '', provider: r.provider || null, soft_404: Boolean(r.soft_404), checked_at: r.checked_at };
  results.set(id, { at: Date.now(), body }); if (results.size > 2000) results.clear();
  res.status(200).json(body);
};
