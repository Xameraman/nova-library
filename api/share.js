// GET /pack/<slug>-<id>  and  /combo/<slug>-<id>  (vercel.json rewrites them here).
// Serves the normal page (index.html) with the right title, description and preview image in the head, because Discord,
// WhatsApp, X and search engines read those tags WITHOUT running the page's JavaScript. People get the usual site.
// If the page file cannot be read, a tiny page forwards them to the old-style link instead, so a share link never breaks.
const fs = require('fs');
const path = require('path');
const NovaSlug = require('../slug');
const { getLibrary, DEFAULT_IMAGE } = require('./_shared');

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };
const httpsOnly = u => { try { return new URL(u).protocol === 'https:' ? String(u) : ''; } catch { return ''; } };

function template() {
  for (const p of [path.join(__dirname, '..', 'index.html'), path.join(process.cwd(), 'index.html'), path.join(process.cwd(), 'website', 'index.html')]) {
    try { return fs.readFileSync(p, 'utf8'); } catch { /* try the next place */ }
  }
  return null;
}
const siteBase = req => {
  if (process.env.SITE_URL) return process.env.SITE_URL.replace(/\/$/, '');
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return /^[a-z0-9.-]+(:\d+)?$/i.test(host) ? 'https://' + host : 'https://nova-library-mu.vercel.app';
};

function metaFor(kind, item, base) {
  const isCombo = kind === 'combo';
  const name = isCombo ? item.title : item.name;
  const who = isCombo ? `Showcase by ${item.creator}` : `by ${item.credits}`;
  const title = `${name} — NOVA Library`;
  const desc = clip(`${isCombo ? 'Combo' : 'Pack'} ${who}. ${isCombo ? (item.note || `${(item.items || []).length} packs that work well together.`) : item.description}`, 200);
  const image = httpsOnly(item.image) || DEFAULT_IMAGE;
  const url = base + (isCombo ? NovaSlug.comboPath(item) : NovaSlug.packPath(item));
  return { title, desc, image, url, hasImage: image !== DEFAULT_IMAGE, name };
}

function inject(html, m) {
  const tags = [
    `<link rel="canonical" href="${esc(m.url)}">`,
    '<meta property="og:site_name" content="NOVA Library">', '<meta property="og:type" content="website">',
    `<meta property="og:title" content="${esc(m.title)}">`, `<meta property="og:description" content="${esc(m.desc)}">`,
    `<meta property="og:url" content="${esc(m.url)}">`, `<meta property="og:image" content="${esc(m.image)}">`, `<meta property="og:image:alt" content="${esc(m.name)}">`,
    `<meta name="twitter:card" content="${m.hasImage ? 'summary_large_image' : 'summary'}">`,
    `<meta name="twitter:title" content="${esc(m.title)}">`, `<meta name="twitter:description" content="${esc(m.desc)}">`, `<meta name="twitter:image" content="${esc(m.image)}">`
  ].join('\n');
  return html
    .replace(/<meta (?:property="og:[^"]*"|name="twitter:[^"]*")[^>]*>\s*/gi, '')          // the page's generic tags make way for this item's
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${esc(m.title)}</title>`)
    .replace(/<meta name="description"[^>]*>/i, `<meta name="description" content="${esc(m.desc)}">`)
    .replace('</head>', tags + '\n</head>');
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.status(405).end(); return; }
  const q = req.query || {};
  const kind = q.kind === 'combo' ? 'combo' : 'pack';
  const parsed = NovaSlug.parsePath(`/${kind}/${String(q.slug || '').slice(0, 200)}`);
  const html = template();
  const base = siteBase(req);
  const old = parsed ? `/#${parsed.kind}-${parsed.id}` : '/';
  const shell = () => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>NOVA Library</title><meta http-equiv="refresh" content="0;url=${old}"></head><body><script>location.replace(${JSON.stringify(old)})</script><a href="${old}">Open NOVA Library</a></body></html>`;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  let item = null;
  if (parsed) {
    try { const lib = await getLibrary(); item = (parsed.kind === 'combo' ? lib.combos || [] : lib.packs || []).find(x => x.id === parsed.id) || null; }
    catch { item = null; }
  }
  if (!item) {                                               // unknown or unreachable: still serve the site (it shows its own message)
    res.setHeader('Cache-Control', 'no-store');
    res.status(404).send(html || shell());
    return;
  }
  res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=86400');
  res.status(200).send(html ? inject(html, metaFor(parsed.kind, item, base)) : shell());
};
