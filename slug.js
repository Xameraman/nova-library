/* Readable NOVA links:  /pack/dragon-armor-24   /combo/best-pvp-set-3
 * The number at the end is the real ID, so a link stays unique and keeps working even if the pack is renamed.
 * Old links (#pack-24, #combo-3) are still understood. Used by the page (app.js) and the server (api/share.js). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NovaSlug = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function slug(text, fallback) {
    let t = String(text == null ? '' : text).toLowerCase();
    try { t = t.normalize('NFKD').replace(/[\u0300-\u036f]/g, ''); } catch (e) { /* old engine */ }
    t = t.replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
    return t || fallback || 'item';
  }
  const packPath = p => `/pack/${slug(p.name, 'pack')}-${p.id}`;
  const comboPath = c => `/combo/${slug(c.title, 'combo')}-${c.id}`;

  /** "/pack/dragon-armor-24" -> { kind: 'pack', id: 24 }   (also "/pack/24"); anything else -> null */
  function parsePath(pathname) {
    let p = String(pathname || '');
    try { p = decodeURIComponent(p); } catch (e) { /* keep raw */ }
    const m = /^\/(pack|combo)\/(?:[^/]*-)?(\d{1,9})\/?$/.exec(p);
    return m ? { kind: m[1], id: Number(m[2]) } : null;
  }
  /** "#pack-24" -> { kind: 'pack', id: 24 } (old style links) */
  function parseHash(hash) {
    const m = /^#(pack|combo)-(\d{1,9})$/.exec(String(hash || ''));
    return m ? { kind: m[1], id: Number(m[2]) } : null;
  }
  return { slug, packPath, comboPath, parsePath, parseHash };
});
