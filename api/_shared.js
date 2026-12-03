// Helpers shared by the functions in this folder (the leading underscore keeps Vercel from exposing this file as a URL).
const crypto = require('crypto');

const DEFAULT_IMAGE = 'https://i.ibb.co/cK60Sp0h/b41e6534d3e9.png';       // the official NOVA profile picture

function readBody(req) {
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  return body && typeof body === 'object' ? body : {};
}
function clientIp(req) { return String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown'; }
/** One-way fingerprint so we can rate-limit a visitor without storing their address. */
function fingerprint(secret, value) { return crypto.createHmac('sha256', String(secret || 'nova')).update(String(value)).digest('hex').slice(0, 24); }

// The library, cached in memory for 60 s per server instance; if Apps Script is down the last good copy is used.
let cache = { at: 0, data: null };
async function getLibrary() {
  const base = process.env.NOVA_SCRIPT_URL;
  if (!base) throw new Error('not_configured');
  if (cache.data && Date.now() - cache.at < 60000) return cache.data;
  try {
    const r = await fetch(base + (base.includes('?') ? '&' : '?') + 'action=library', { redirect: 'follow', signal: AbortSignal.timeout(15000) });
    const data = JSON.parse(await r.text());
    if (!data || data.ok !== true || !Array.isArray(data.packs)) throw new Error('bad payload');
    cache = { at: Date.now(), data };
    return data;
  } catch (err) {
    if (cache.data) return cache.data;
    throw err;
  }
}
const resetLibraryCache = () => { cache = { at: 0, data: null }; };

/** Calls the Apps Script as the website (secret stays on the server). */
async function callScript(action, payload) {
  const url = process.env.NOVA_SCRIPT_URL, secret = process.env.NOVA_SECRET;
  if (!url || !secret) throw new Error('not_configured');
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ secret, action, ...payload }), redirect: 'follow', signal: AbortSignal.timeout(20000) });
  return JSON.parse(await r.text());
}

module.exports = { DEFAULT_IMAGE, readBody, clientIp, fingerprint, getLibrary, resetLibraryCache, callScript };
