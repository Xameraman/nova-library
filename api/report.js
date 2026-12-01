// POST /api/report  { id }  — "Report broken link" button. Sends a message to the staff Discord channel through a webhook.
// Environment variables: NOVA_SCRIPT_URL (to check the pack exists), REPORT_WEBHOOK_URL (Discord webhook of the staff reports
// channel), optional REPORT_PING_ROLE_ID (role to ping).

const seen = new Map();           // best-effort limits per server instance: 3 reports / 10 min per visitor, one per pack
function limited(ip, id) {
  const now = Date.now();
  const list = (seen.get(ip) || []).filter(e => now - e.t < 600000);
  const blocked = list.length >= 3 || list.some(e => e.id === id);
  if (!blocked) list.push({ t: now, id });
  seen.set(ip, list);
  if (seen.size > 5000) seen.clear();
  return blocked;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.status(405).json({ ok: false }); return; }
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  const id = Number(body && body.id);
  if (!Number.isInteger(id) || id < 1) { res.status(400).json({ ok: false, error: 'bad_id' }); return; }
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (limited(ip, id)) { res.status(200).json({ ok: true }); return; }          // already reported: just say thanks
  const hook = process.env.REPORT_WEBHOOK_URL, base = process.env.NOVA_SCRIPT_URL;
  if (!hook || !base) { res.status(500).json({ ok: false, error: 'not_configured' }); return; }
  try {
    const lib = JSON.parse(await (await fetch(base + (base.includes('?') ? '&' : '?') + 'action=library', { redirect: 'follow', signal: AbortSignal.timeout(15000) })).text());
    const pack = (lib.packs || []).find(p => p.id === id);
    if (!pack) { res.status(404).json({ ok: false, error: 'not_found' }); return; }
    const role = process.env.REPORT_PING_ROLE_ID;
    const payload = {
      content: role ? `<@&${role}> A visitor reported a broken link on the website.` : 'A visitor reported a broken link on the website.',
      allowed_mentions: role ? { roles: [role] } : { parse: [] },
      embeds: [{ title: `Broken link — ${String(pack.name).slice(0, 200)} (#${pack.id})`, color: 0xE74C3C,
        fields: [{ name: 'Download link', value: String(pack.link).slice(0, 1000) }, { name: 'Credits', value: String(pack.credits).slice(0, 300), inline: true }], footer: { text: 'NOVA website report' } }]
    };
    const r = await fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('webhook ' + r.status);
    res.status(200).json({ ok: true });
  } catch (err) {
    res.status(502).json({ ok: false, error: 'unavailable' });
  }
};
