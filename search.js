/* NOVA search — ONE ranking used by the Discord bot and the website.
 * (bot/lib/search.js and website/search.js are the same file; tests/parity.test.js checks that they stay identical.)
 *
 * Rules, in plain words:
 *  - Every word you type must be found in the pack (name, creator, type, category or description). No word is ignored,
 *    except filler such as "pack", "best", "minecraft" (only when other words are present).
 *  - A word matches a WHOLE word or the START of a word ("dragon" finds "Dragons", "ice" never finds "device").
 *  - Name matches rank above creator matches, above type/category, above description-only matches.
 *  - If nothing matches, a gentle typo check runs (name/creator/type/category only) and the answer says it was approximate.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NovaSearch = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const FILLER = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'for', 'to', 'in', 'on', 'with', 'pack', 'packs', 'best', 'good', 'new', 'free', 'download',
    'minecraft', 'bedrock', 'mcpe', 'pe', 'please', 'show', 'me', 'find', 'search', 'looking', 'want', 'i', 'some']);

  /** lower-case, no accents, only letters/digits separated by single spaces */
  function norm(s) {
    let t = String(s == null ? '' : s).toLowerCase();
    try { t = t.normalize('NFKD').replace(/[\u0300-\u036f]/g, ''); } catch (e) { /* very old engines: keep as is */ }
    return t.replace(/[^a-z0-9]+/g, ' ').trim();
  }
  const words = s => { const n = norm(s); return n ? n.split(' ') : []; };

  function queryTokens(query) {
    const all = words(query);
    const meaningful = all.filter(w => !FILLER.has(w));
    const tokens = meaningful.length ? meaningful : all;
    return [...new Set(tokens)].slice(0, 8);
  }

  // Singular forms of a typed plural: textures -> texture, skins -> skin, zombies -> zombie / zombie, boxes -> box, batteries -> battery.
  // A singular form only counts when it equals a whole word (never as a prefix), so "bus" or "glass" are not mangled into noise.
  function singulars(t) {
    const v = [];
    if (t.length > 3) {
      if (/ies$/.test(t)) { v.push(t.slice(0, -3) + 'y', t.slice(0, -1)); }
      else if (/(ses|xes|zes|ches|shes)$/.test(t)) v.push(t.slice(0, -2));
      if (/s$/.test(t) && !/ss$/.test(t)) v.push(t.slice(0, -1));
    }
    return v;
  }

  // How well does ONE query token match ONE list of words?  0 = no, 2 = start of a word, 3 = whole word.
  function tokenIn(token, list) {
    let best = 0;
    for (const w of list) {
      if (w === token) return 3;
      if (token.length >= 2 && w.startsWith(token)) best = 2;
    }
    for (const alt of singulars(token)) if (list.indexOf(alt) !== -1) return 3;     // "swords" finds "Sword"
    return best;
  }

  // Compound spellings of a name: "Anti-Lag" is also findable as "antilag", "Blade X" as "bladex".
  function compounds(text) {
    const lower = String(text == null ? '' : text).toLowerCase();
    const out = [];
    for (const m of lower.match(/[a-z0-9]+(?:-[a-z0-9]+)+/g) || []) out.push(m.replace(/-/g, ''));
    const w = words(text);
    for (let i = 0; i + 1 < w.length; i++) out.push(w[i] + w[i + 1]);
    return out;
  }

  // Edit distance with one swap allowed (Damerau, restricted). Small inputs only.
  function distance(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    const d = [];
    for (let i = 0; i <= a.length; i++) { d[i] = [i]; }
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
    return d[a.length][b.length];
  }
  function fuzzyIn(token, list) {
    if (token.length < 4) return false;
    const max = token.length >= 8 ? 2 : 1;
    return list.some(w => w.length >= 3 && distance(token, w.slice(0, token.length + max), max) <= max);
  }

  const FIELD_WEIGHT = { name: 10, credits: 6, tags: 4, description: 1.5 };

  function prepare(p) {
    if (p._ns) return p._ns;
    const ns = {
      name: words(p.name).concat(compounds(p.name)), credits: words(p.credits), tags: words([p.type, p.category].join(' ')), description: words(p.description),
      nameText: norm(p.name), creditsText: norm(p.credits)
    };
    try { Object.defineProperty(p, '_ns', { value: ns, enumerable: false, configurable: true }); } catch (e) { /* frozen object: recompute each time */ }
    return ns;
  }

  function scorePack(p, tokens, phrase, fuzzy, only) {
    const f = prepare(p);
    const fields = only ? only : ['name', 'credits', 'tags', 'description'];
    let score = 0;
    for (const t of tokens) {
      let best = 0;
      for (const field of fields) {
        const m = tokenIn(t, f[field]);
        if (m) best = Math.max(best, FIELD_WEIGHT[field] * (m === 3 ? 1 : 0.7));
        else if (fuzzy && field !== 'description' && fuzzyIn(t, f[field])) best = Math.max(best, FIELD_WEIGHT[field] * 0.35);
      }
      if (!best) return 0;                                 // a word that matches nowhere = not a result
      score += best;
    }
    if (fields.indexOf('name') !== -1 && phrase) {
      if (f.nameText === phrase) score += 60;
      else if (f.nameText.startsWith(phrase + ' ')) score += 25;
      else if ((' ' + f.nameText + ' ').indexOf(' ' + phrase + ' ') !== -1) score += 15;
    }
    if (fields.indexOf('credits') !== -1 && phrase && f.creditsText === phrase) score += 20;
    return score;
  }

  /**
   * search(packs, query, { limit, fields })  ->  { packs: [...ranked], fuzzy: boolean, tokens: [...] }
   * fields (optional): restrict matching, e.g. ['credits'] for a creator search.
   */
  function search(packs, query, opts) {
    opts = opts || {};
    const limit = opts.limit || 0;
    const tokens = queryTokens(query);
    const raw = String(query == null ? '' : query).trim();
    if (!tokens.length) return { packs: limit ? packs.slice(0, limit) : packs.slice(), fuzzy: false, tokens: [] };
    const phrase = words(raw).join(' ');
    const idMatch = raw.match(/^#?(\d{1,9})$/);
    const run = fuzzy => {
      const out = [];
      for (const p of packs) {
        let s = scorePack(p, tokens, phrase, fuzzy, opts.fields);
        if (idMatch && Number(p.id) === Number(idMatch[1])) s = Math.max(s, 0) + 1000;
        if (s > 0) out.push([s, p]);
      }
      out.sort((a, b) => b[0] - a[0] || String(b[1].date_added || '').localeCompare(String(a[1].date_added || '')) || Number(b[1].id) - Number(a[1].id));
      return out.map(x => x[1]);
    };
    let found = run(false), fuzzy = false;
    if (!found.length) { found = run(true); fuzzy = found.length > 0; }
    return { packs: limit ? found.slice(0, limit) : found, fuzzy, tokens };
  }

  /** Does free text (e.g. a combo's title + pack names) contain every word typed? Same word rules as search(). */
  function matchText(text, query) {
    const tokens = queryTokens(query);
    if (!tokens.length) return true;
    const list = words(text);
    return tokens.every(t => tokenIn(t, list) > 0);
  }

  return { search, matchText, queryTokens, norm };
});
