// POST /api/report  { target: 'pack'|'combo', id, category, details, links, client, website }
// Records the report in the Google Sheet ("Reports" tab, status "open") where the visitor is rate-limited, then tells staff
// in Discord through a webhook. A report NEVER removes or hides anything; staff review it and decide.
// Environment variables: NOVA_SCRIPT_URL, NOVA_SECRET (same as the Apps Script property), REPORT_WEBHOOK_URL (staff reports channel),
// optional REPORT_PING_ROLE_ID (pinged only for Malware and Inappropriate Content), optional SITE_URL.
const { readBody, clientIp, fingerprint, callScript } = require('./_shared');
const NovaSlug = require('../slug');

const CATEGORIES = ['Broken Link', 'Inappropriate Content', 'Malware / Suspicious Redirect', 'Forced Redirect', 'Incorrect Information', 'Missing Creator Credits', 'Copyright / Attribution Concern', 'Duplicate Item', 'Other'];       // keep identical to REPORT_CATEGORIES in apps_script/Code.gs
const COLOR = { 'Broken Link': 0xF59E0B, 'Inappropriate Content': 0xE67E22, 'Malware / Suspicious Redirect': 0xE74C3C, 'Forced Redirect': 0xE74C3C, Other: 0x8E97A8 };
const PING = new Set(['Inappropriate Content', 'Malware / Suspicious Redirect']);
const FRIENDLY = { rate_limited: 429, busy: 429, duplicate: 200, details_needed: 400, bad_category: 400, not_found: 404 };

const block = text => '```\n' + String(text).replace(/`/g, "'").slice(0, 900) + '\n```';     // inside a code block Discord shows links as text, so staff do not click them by accident
const siteBase = req => {
  if (process.env.SITE_URL) return process.env.SITE_URL.replace(/\/$/, '');
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return /^[a-z0-9.-]+(:\d+)?$/i.test(host) ? 'https://' + host : 'https://nova-library-mu.vercel.app';
};

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.status(405).json({ ok: false }); return; }
  const b = readBody(req);
  if (b.website) { res.status(200).json({ ok: true }); return; }                     // hidden field only bots fill in: pretend it worked
  const target = b.target === 'combo' ? 'combo' : 'pack';
  const id = Number(b.id);
  if (!Number.isInteger(id) || id < 1 || id > 1e9) { res.status(400).json({ ok: false, error: 'bad_id', message: 'Unknown item.' }); return; }
  const category = String(b.category || '');
  if (!CATEGORIES.includes(category)) { res.status(400).json({ ok: false, error: 'bad_category', message: 'Please choose what is wrong.' }); return; }
  const details = String(b.details || '').replace(/\s+/g, ' ').trim().slice(0, 600);
  const links = String(b.links || '').replace(/\s+/g, ' ').trim().slice(0, 500);
  const secret = process.env.NOVA_SECRET;
  if (!secret || !process.env.NOVA_SCRIPT_URL) { res.status(500).json({ ok: false, error: 'not_configured', message: 'Reporting is not available right now.' }); return; }

  let r;
  try {
    const token = /^[a-z0-9]{16,64}$/i.test(String(b.client || '')) ? String(b.client) : '';
    r = await callScript('report_add', { target, id, category, details, links, reporter: fingerprint(secret, clientIp(req)), client: token ? fingerprint(secret, token) : '' });
  } catch { res.status(502).json({ ok: false, error: 'unavailable', message: 'Could not send the report. Please try again later.' }); return; }
  if (!r || !r.ok) {
    const code = (r && r.error) || 'unavailable';
    res.status(FRIENDLY[code] || 502).json({ ok: false, error: code, message: (r && r.message) || 'Could not send the report. Please try again later.' });
    return;
  }

  let notified = false;
  const hook = process.env.REPORT_WEBHOOK_URL;
  if (hook) {
    try {
      const url = siteBase(req) + (target === 'combo' ? NovaSlug.comboPath({ title: r.target_name, id: r.target_id }) : NovaSlug.packPath({ name: r.target_name, id: r.target_id }));
      const role = process.env.REPORT_PING_ROLE_ID;
      const ping = Boolean(role && PING.has(category));
      const fields = [{ name: target === 'combo' ? 'Combo' : 'Pack', value: `${String(r.target_name).slice(0, 200)} (#${r.target_id})\n${url}` }];
      if (details) fields.push({ name: 'What the visitor wrote', value: block(details) });
      if (links) fields.push({ name: 'Links / details they gave (not clickable on purpose)', value: block(links) });
      if (r.target_link) fields.push({ name: 'Download link on file', value: block(r.target_link) });
      const payload = {
        content: ping ? `<@&${role}> New website report that needs a look.` : 'New website report.',
        allowed_mentions: ping ? { roles: [role] } : { parse: [] },
        embeds: [{ title: `Report #${r.report_id} — ${category}`, color: COLOR[category], fields,
          footer: { text: `${r.open_for_item} open report${r.open_for_item === 1 ? '' : 's'} for this item · saved in the Reports sheet · nothing was removed` } }]
      };
      const w = await fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15000) });
      notified = w.ok;
    } catch { notified = false; }
  }
  res.status(200).json({ ok: true, report_id: r.report_id, notified });         // recorded either way; staff can read the Reports sheet
};
