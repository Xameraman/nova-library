// GET /api/library — the whole library (packs, combos, required packs) for the website.
// Reads the Apps Script web app and lets Vercel's edge cache the answer for 60 s. If Apps Script is slow or down,
// visitors keep getting the last good copy for up to a day, so the site stays up.
//
// Environment variable (Vercel project settings):  NOVA_SCRIPT_URL  = the Apps Script web-app URL (ends in /exec)

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') { res.status(405).json({ ok: false, error: 'method_not_allowed' }); return; }
  const base = process.env.NOVA_SCRIPT_URL;
  if (!base) { res.setHeader('Cache-Control', 'no-store'); res.status(500).json({ ok: false, error: 'not_configured' }); return; }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(base + (base.includes('?') ? '&' : '?') + 'action=library', { redirect: 'follow', signal: ctl.signal });
    const data = JSON.parse(await r.text());
    if (!data || data.ok !== true || !Array.isArray(data.packs)) throw new Error('bad payload');
    res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=86400');
    res.status(200).json(data);
  } catch (err) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({ ok: false, error: 'unavailable' });
  } finally {
    clearTimeout(timer);
  }
};
