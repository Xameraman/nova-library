'use strict';
// Link checker used by /check-links (bot) and "Check link availability" (website: website/api/_linkcheck.js is an identical copy, a test keeps them equal).
//
// Three results, never more:
//   available    the page answered AND looks like a real content page
//   unavailable  the host itself says the thing is gone (HTTP 404/410, a "not found" page served with HTTP 200, a redirect to the front page, a provider API that says so)
//   unable       we cannot tell: anti-bot protection, login walls, JavaScript-only pages, timeouts, host errors, hosts that cannot be checked from a server
//
// HTTP 200 alone never means "available". A site that answers 403/429/503, shows a "Just a moment" / captcha page, or hides the content behind
// JavaScript is "unable", NEVER "unavailable": being blocked is not the same as being broken. Nothing here changes or removes any data.
const dns = require('dns').promises;
const net = require('net');

const MAX_REDIRECTS = 8, TIMEOUT_MS = 9000, BODY_BYTES = 200 * 1024;
const UA = 'Mozilla/5.0 (compatible; NOVA-LinkCheck/2.0; +https://nova-library-mu.vercel.app/help)';
const LABEL = { available: 'Available', unavailable: 'Unavailable', unable: 'Unable to verify' };

// Phrases of "not found" pages that are served with HTTP 200. Checked against the page <title> and the first <h1> (strong) and the visible text (weak, needs two hits).
const NOT_FOUND_TITLE = /\b(404|not found|page not found|no longer available|does(?: ?n[o']t| not) exist|has been (?:removed|deleted)|nothing (?:was )?found)\b/i;
const NOT_FOUND_TEXT = [/page (?:can.?t|cannot|could ?n.?t|could not) be found/i, /(?:that|this) page (?:does ?n.?t|does not|is ?n.?t|is not) (?:exist|available)/i, /404/, /not found/i, /has been removed/i, /has been deleted/i,
  /no longer available/i, /the (?:requested )?(?:file|page|project|resource) (?:you (?:requested|were looking for) )?(?:was|is|has been)? ?(?:not found|removed|deleted)/i, /the key you provided for file download was invalid/i, /invalid or deleted file/i, /file (?:was|has been) (?:removed|deleted)/i];
const CHALLENGE = [/just a moment/i, /attention required/i, /cf-browser-verification|cf_chl_|challenge-platform/i, /checking your browser/i, /verify you are (?:a )?human/i, /captcha/i, /ddos-guard/i, /sucuri/i, /access denied/i, /enable javascript and cookies/i, /are you a robot/i];

// Provider-specific knowledge. `api` asks the provider's own public API (more reliable than reading a web page).
const PROVIDERS = [
  { name: 'MCPEDL', host: /(^|\.)mcpedl\.com$/, notFound: [/oops!? that page can.?t be found/i, /page not found/i, /nothing (?:was )?found/i] },
  { name: 'MediaFire', host: /(^|\.)mediafire\.com$/, notFound: [/the key you provided for file download was invalid/i, /invalid or deleted file/i, /file (?:belongs to|has been) (?:a )?(?:suspended|removed|deleted)/i] },
  { name: 'Modrinth', host: /(^|\.)modrinth\.com$/, api: u => { const m = u.pathname.match(/^\/(?:mod|plugin|datapack|resourcepack|modpack|shader)\/([^/]+)/); return m ? `https://api.modrinth.com/v2/project/${encodeURIComponent(m[1])}` : null; } },
  { name: 'CurseForge', host: /(^|\.)curseforge\.com$/, protected: true },
  { name: 'MEGA', host: /(^|\.)mega\.(nz|io)$/, unverifiable: 'MEGA links are opened by JavaScript and cannot be checked from a server' },
  { name: 'Google Drive', host: /(^|\.)(drive|docs)\.google\.com$/, unverifiable: 'Google Drive links cannot be checked reliably from a server' },
  { name: 'Dropbox', host: /(^|\.)dropbox\.com$/, unverifiable: 'Dropbox share pages are opened by JavaScript and cannot be checked reliably' }
];
const providerOf = host => PROVIDERS.find(p => p.host.test(host)) || null;

const privateV4 = ip => { const p = ip.split('.').map(Number); return p[0] === 10 || p[0] === 127 || p[0] === 0 || (p[0] === 169 && p[1] === 254) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127) || p[0] >= 224; };
const privateIp = ip => net.isIPv4(ip) ? privateV4(ip) : net.isIPv6(ip) ? (/^::ffff:/i.test(ip) ? privateV4(ip.replace(/^::ffff:/i, '')) : /^(::1?$|f[cd]|fe[89ab])/i.test(ip)) : true;

function createChecker({ fetchImpl, lookup } = {}) {
  const doFetch = (...a) => (fetchImpl || globalThis.fetch)(...a);
  const doLookup = host => (lookup || (h => dns.lookup(h, { all: true })))(host);

  async function publicHost(host) {
    if (!host || host === 'localhost' || /\.(local|internal|localhost|lan|home)$/i.test(host) || net.isIP(host.replace(/^\[|\]$/g, ''))) return false;
    try { const list = await doLookup(host); return list.length > 0 && list.every(a => !privateIp(a.address)); } catch { return false; }
  }

  async function readBody(res, limit = BODY_BYTES) {
    if (!res.body || !res.body.getReader) { try { return Buffer.from(await res.arrayBuffer()).subarray(0, limit).toString('utf8'); } catch { return ''; } }
    const reader = res.body.getReader(); const parts = []; let got = 0;
    try { while (got < limit) { const { done, value } = await reader.read(); if (done) break; parts.push(Buffer.from(value)); got += value.length; } } catch { /* partial is fine */ } finally { try { await reader.cancel(); } catch { /* closed */ } }
    return Buffer.concat(parts).toString('utf8');
  }
  const closeBody = async res => { try { if (res.body && res.body.cancel) await res.body.cancel(); } catch { /* closed */ } };

  const done = (status, reason, extra = {}) => ({ status, label: LABEL[status], reason, checked_at: new Date().toISOString(), ...extra });

  /** Follows redirects by hand so every hop can be checked and recorded. */
  async function follow(url, headers = {}) {
    const chain = []; let current = url;
    for (let n = 0; n <= MAX_REDIRECTS; n++) {
      let u; try { u = new URL(current); } catch { return { error: 'invalid address', chain }; }
      if (u.protocol !== 'https:') return { error: n === 0 ? 'not an https link' : 'a redirect leaves https', chain };
      if (!(await publicHost(u.hostname))) return { error: 'private or unknown address', chain };
      let res;
      try { res = await doFetch(current, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'Accept-Language': 'en', ...headers } }); }
      catch { return { timeout: true, error: 'the host did not answer in time', chain }; }
      chain.push({ url: current, status: res.status });
      const loc = res.headers && res.headers.get ? res.headers.get('location') : null;
      if (res.status >= 300 && res.status < 400 && loc) { await closeBody(res); try { current = new URL(loc, current).href; } catch { return { error: 'invalid redirect', chain }; } continue; }
      return { res, url: current, chain };
    }
    return { error: `more than ${MAX_REDIRECTS} redirects`, chain };
  }

  const titleOf = html => { const m = String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i); return m ? m[1].replace(/\s+/g, ' ').trim() : ''; };
  const h1Of = html => { const m = String(html).match(/<h1[^>]*>([\s\S]*?)<\/h1>/i); return m ? m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : ''; };
  const textOf = html => String(html).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

  async function check(input) {
    let u; try { u = new URL(String(input).trim()); } catch { return done('unable', 'The link is not a valid address.'); }
    const host = u.hostname.toLowerCase(), prov = providerOf(host);
    const base = { host, provider: prov ? prov.name : null };
    if (prov && prov.unverifiable) return done('unable', prov.unverifiable + '.', base);

    // 1) providers with a trustworthy public API
    if (prov && prov.api) {
      const api = prov.api(u);
      if (api) {
        const a = await follow(api, { Accept: 'application/json' });
        if (a.res) { const s = a.res.status; await closeBody(a.res); if (s === 404 || s === 410) return done('unavailable', `${prov.name} says this project does not exist (HTTP ${s}).`, { ...base, http: s, final_url: u.href }); if (s === 200) return done('available', `${prov.name} confirms the project exists.`, { ...base, http: s, final_url: u.href }); }
      }
    }

    // 2) the page itself
    const f = await follow(u.href);
    const redirects = Math.max(0, (f.chain || []).length - 1);
    if (f.error) return done('unable', f.timeout ? 'The host did not answer in time (try again later).' : `Could not be checked (${f.error}).`, { ...base, redirects, chain: f.chain });
    const { res } = f, http = res.status, final = new URL(f.url);
    const meta = { ...base, http, redirects, final_url: f.url, chain: f.chain };
    const server = String(res.headers.get('server') || ''), mitigated = Boolean(res.headers.get('cf-mitigated'));

    if (http === 404 || http === 410) { await closeBody(res); return done('unavailable', `The host says the page does not exist (HTTP ${http}).`, meta); }
    if (mitigated || [401, 403, 429, 503, 520, 521, 522, 523, 524].includes(http)) {
      const body = await readBody(res, 20000);
      const why = mitigated || CHALLENGE.some(r => r.test(body)) || /cloudflare|ddos|sucuri/i.test(server) ? 'The site is protected against automated checks' : http === 429 ? 'The site is limiting requests' : http >= 500 ? `The host reported an error (HTTP ${http})` : `The site refused the check (HTTP ${http})`;
      return done('unable', `${why}. This does not mean the link is broken.`, meta);
    }
    if (http >= 500) { await closeBody(res); return done('unable', `The host reported an error (HTTP ${http}). Try again later.`, meta); }
    if (http < 200 || http >= 300) { await closeBody(res); return done('unable', `Unexpected answer (HTTP ${http}).`, meta); }

    // redirected to the site's front page: the original page is gone
    const origDepth = u.pathname.replace(/\/+$/, '').split('/').filter(Boolean).length;
    if (origDepth >= 1 && final.hostname === u.hostname && (final.pathname === '/' || final.pathname === '') && redirects > 0) { await closeBody(res); return done('unavailable', 'The link redirects to the front page of the site, so the original page no longer exists.', meta); }
    if (/\/(404|not-?found|error|page-not-found)(\/|\.|$)/i.test(final.pathname) && redirects > 0) { await closeBody(res); return done('unavailable', 'The link redirects to the site\'s "not found" page.', meta); }

    const type = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (type && !/html|xml/.test(type)) { await closeBody(res); return done('available', `The host serves a file directly (${type || 'file'}).`, { ...meta, content_type: type }); }

    const html = await readBody(res);
    const title = titleOf(html), h1 = h1Of(html), text = textOf(html);
    if (CHALLENGE.some(r => r.test(title) || r.test(text.slice(0, 600)))) return done('unable', 'The site showed an anti-bot check instead of the page. This does not mean the link is broken.', meta);
    // "Not found" pages served with HTTP 200 are short and say so in their title or heading. A long, normal page whose title merely contains such a word is NOT flagged.
    const lead = text.slice(0, 1200);
    const provHits = prov && prov.notFound ? prov.notFound.filter(r => r.test(title) || r.test(h1) || r.test(lead)).length : 0;
    const weakHits = NOT_FOUND_TEXT.filter(r => r.test(text.slice(0, 3000))).length;
    const strongTitle = NOT_FOUND_TITLE.test(title) || NOT_FOUND_TITLE.test(h1);
    const short = text.length < 2500;
    if (provHits > 0 || (strongTitle && weakHits >= 1 && short) || (weakHits >= 3 && short)) {
      return done('unavailable', `The page loads (HTTP 200) but says the content is missing${title ? ` ("${title.slice(0, 80)}")` : ''}.`, { ...meta, soft_404: true, title });
    }
    if (text.length < 200 && /<div[^>]+id=["'](?:root|app|__next)["']|enable javascript|<noscript/i.test(html)) return done('unable', 'The page is built by JavaScript, so a server cannot see whether the content exists.', meta);
    if (!title || text.length < 80) return done('unable', 'The page answered but has too little content to tell whether it is the right page.', meta);
    return done('available', 'The page loaded and looks like a normal content page. (This is a hint only, not a safety check.)', { ...meta, title });
  }
  return { check };
}

let defaultChecker = createChecker();
const _configure = opts => { defaultChecker = createChecker(opts); };      // tests only
module.exports = { createChecker, checkLink: u => defaultChecker.check(u), LABEL, providerOf, _configure };
