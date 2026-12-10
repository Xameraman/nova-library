/* NOVA Library — website script (no frameworks).
 * Data comes from one place: GET /api/library  ->  { packs, combos, requires }.
 * Everything below only READS that data and draws it. */
(() => {
  'use strict';

  // ───────────── small helpers ─────────────
  const $ = (s, root = document) => root.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeUrl = u => { try { const x = new URL(String(u)); return x.protocol === 'https:' ? x.href : ''; } catch { return ''; } };
  const icon = (name, cls = '') => `<svg class="i ${cls}" aria-hidden="true"><use href="#${name}"/></svg>`;
  const store = {
    get(key, fallback) { try { const v = JSON.parse(localStorage.getItem(key)); return v == null ? fallback : v; } catch { return fallback; } },
    set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or blocked: ignore */ } },
    remove(key) { try { localStorage.removeItem(key); } catch { /* storage blocked: ignore */ } }
  };
  const PAGE = 24, CPAGE = 9;                 // cards per page in the library / combos
  const VIEW_DEDUPE_MS = 24 * 60 * 60 * 1000; // one confirmed view per browser + pack per 24 hours
  const ROLE_LABEL = { required: 'Required', recommended: 'Recommended', optional: 'Optional' };

  function loadViewedAt() {
    const now = Date.now();
    const cutoff = now - VIEW_DEDUPE_MS;
    const saved = store.get('nova_viewed_at_v2', null);
    const result = {};
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      for (const [id, value] of Object.entries(saved)) {
        const at = Number(value);
        if (/^\d+$/.test(id) && Number.isFinite(at) && at > cutoff && at <= now) result[id] = at;
      }
    } else {
      // Migrate the old permanent ID list conservatively: treat previously viewed packs
      // as viewed at upgrade time for 24 hours, then allow them to count again.
      const legacy = store.get('nova_viewed', []);
      if (Array.isArray(legacy)) for (const id of legacy) {
        const key = String(id);
        if (/^\d+$/.test(key)) result[key] = now;
      }
    }
    store.set('nova_viewed_at_v2', result);
    return result;
  }

  const S = {
    packs: [], combos: [], byId: new Map(), req: {},
    categories: [], types: [],
    browse: 'all', type: 'all', q: '', sort: 'newest', page: 1, cpage: 1, showcasePage: 1, showAllCats: false,
    sortChosen: false, fuzzy: false, openCombo: null, autoCombos: false,
    favs: new Set(store.get('nova_favs', [])), viewedAt: loadViewedAt(), viewPending: new Set(), reported: new Set(store.get('nova_reported2', []))
  };
  const BASE_TITLE = document.title;
  const packUrl = p => NovaSlug.packPath(p);
  const comboUrl = c => NovaSlug.comboPath(c);

  // ───────────── loading ─────────────
  async function loadLibrary() {
    try {
      const r = await fetch('/api/library', { headers: { Accept: 'application/json' } });
      const d = await r.json();
      if (!r.ok || !d || d.ok !== true || !Array.isArray(d.packs)) throw new Error('bad library');
      store.set('nova_lib', d);
      return { data: d, stale: false };
    } catch (err) {
      const cached = store.get('nova_lib', null);
      if (cached && Array.isArray(cached.packs)) return { data: cached, stale: true };
      throw err;
    }
  }
  async function loadLists() {
    try { const r = await fetch('/categories.json'); const j = await r.json(); return { categories: j.categories || [], types: j.types || [] }; }
    catch { return { categories: [], types: [] }; }
  }

  function ingest(data) {
    S.packs = data.packs.map(p => ({ ...p, id: Number(p.id), views: Number(p.views) || 0 }));
    S.byId = new Map(S.packs.map(p => [p.id, p]));
    S.req = {};
    for (const [id, list] of Object.entries(data.requires || {})) S.req[Number(id)] = list.map(Number).filter(x => S.byId.has(x));
    S.combos = (data.combos || []).map(c => ({ ...c, id: Number(c.id), items: (c.items || []).filter(it => S.byId.has(Number(it.pack_id))).map(it => ({ pack_id: Number(it.pack_id), role: it.role || '' })) })).filter(c => c.items.length);
    S.updated = S.packs.reduce((m, p) => (String(p.last_updated || p.date_added) > m ? String(p.last_updated || p.date_added) : m), '');
  }

  // ───────────── derived data ─────────────
  const typeList = p => String(p.type || '').split(',').map(s => s.trim()).filter(Boolean);
  const catLabel = v => (S.categories.find(c => c.value === v) || {}).label || v || 'Others';
  const hasSupport = p => Boolean(safeUrl(p.support_link));
  const isNew = p => { const t = Date.parse(p.date_added); return Number.isFinite(t) && Date.now() - t < 14 * 86400000; };
  const needs = p => S.req[p.id] || [];
  const HOSTS = [[/mcpedl\.com$/, 'MCPEDL'], [/curseforge\.com$/, 'CurseForge'], [/modrinth\.com$/, 'Modrinth'], [/mediafire\.com$/, 'MediaFire'], [/mega\.(nz|io)$/, 'MEGA'],
    [/(drive|docs)\.google\.com$/, 'Google Drive'], [/dropbox\.com$/, 'Dropbox'], [/github\.com$/, 'GitHub'], [/proton\.me$/, 'Proton Drive']];
  const hostName = url => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
  const hostLabel = url => { const h = hostName(url); for (const [re, label] of HOSTS) if (re.test(h)) return label; return h.slice(0, 28); };
  const atName = n => (String(n).startsWith('@') ? String(n) : '@' + n);

  function categoryOrder() {
    const present = new Map();
    S.packs.forEach(p => present.set(p.category || 'Others', (present.get(p.category || 'Others') || 0) + 1));
    const ordered = S.categories.map(c => c.value).filter(v => present.has(v));
    [...present.keys()].filter(v => !ordered.includes(v)).sort().forEach(v => ordered.push(v));
    return ordered.map(v => ({ value: v, count: present.get(v) }));
  }
  function typeOrder() {
    const present = new Set(); S.packs.forEach(p => typeList(p).forEach(t => present.add(t)));
    const ordered = S.types.filter(t => present.has(t));
    [...present].filter(t => !ordered.includes(t)).sort().forEach(t => ordered.push(t));
    return ordered;
  }

  function visiblePacks() {
    let list = S.packs;
    if (S.browse === 'packmakers') list = list.filter(hasSupport);
    else if (S.browse === 'favorites') list = list.filter(p => S.favs.has(p.id));
    else if (S.browse.startsWith('cat:')) { const v = S.browse.slice(4); list = list.filter(p => (p.category || 'Others') === v); }
    if (S.type !== 'all') list = list.filter(p => typeList(p).includes(S.type));
    const q = S.q.trim(); S.fuzzy = false;
    if (q) { const r = NovaSearch.search(list, q); list = r.packs; S.fuzzy = r.fuzzy; }     // same ranking as the Discord bot
    if (q && !S.sortChosen) return list;                                                    // typing a search sorts by best match until you pick a sort yourself
    const by = {
      newest: (a, b) => String(b.date_added).localeCompare(String(a.date_added)) || b.id - a.id,
      oldest: (a, b) => String(a.date_added).localeCompare(String(b.date_added)) || a.id - b.id,
      views: (a, b) => b.views - a.views || b.id - a.id,
      az: (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    }[S.sort];
    return [...list].sort(by);
  }
  function visibleCombos() {
    const q = S.q.trim();
    if (!q) return S.combos;
    return S.combos.filter(c => NovaSearch.matchText([c.title, c.creator, c.note, ...c.items.map(it => (S.byId.get(it.pack_id) || {}).name)].join(' '), q));
  }
  // Showcase is a curated view of existing combos that have a valid YouTube video.
  // It reuses Combo/ComboItems data; there is no additional database or API request.
  function visibleShowcases() {
    const q = S.q.trim();
    return S.combos.filter(c => ytId(c.video_link) && (!q || NovaSearch.matchText([
      c.title, c.creator, c.note, c.description,
      ...c.items.map(it => (S.byId.get(it.pack_id) || {}).name)
    ].join(' '), q)));
  }
  function syncSortSelect() {
    const sel = $('#sort'), opt = sel.querySelector('option[value="relevance"]');
    const rel = Boolean(S.q.trim()) && !S.sortChosen;
    opt.hidden = !S.q.trim(); sel.value = rel ? 'relevance' : S.sort;
  }

  // ───────────── pieces of HTML ─────────────
  const glyphFor = p => { const t = typeList(p)[0]; return t === 'World' ? 'globe' : t === 'Skins' ? 'user' : 'cube'; };
  const fallbackHtml = p => `<div class="fb">${icon(glyphFor(p))}<em>No preview submitted<br>by the creator</em></div>`;
  /** A creator-provided image, or the clearly-different "no preview" tile when there is none (or it fails to load). */
  function previewHtml(p, { eager = false } = {}) {
    const src = safeUrl(p.image);
    if (!src) return fallbackHtml(p);
    return `<img src="${esc(src)}" alt="" ${eager ? '' : 'loading="lazy"'} decoding="async" referrerpolicy="no-referrer" data-fb="${esc(glyphFor(p))}">`;
  }
  document.addEventListener('error', e => {
    const img = e.target;
    if (!img || img.tagName !== 'IMG' || !img.dataset.fb) return;
    const holder = document.createElement('div');
    holder.className = 'fb';
    holder.innerHTML = `${icon(img.dataset.fb)}<em>No preview submitted<br>by the creator</em>`;
    img.replaceWith(holder);
  }, true);

  /** Cover + extra pictures: a strip of small pictures that switch the big one. Pictures are never cropped; each can fail on its own. */
  function galleryStrip(cover, gallery, name) {
    const all = [cover, ...(gallery || [])].map(safeUrl).filter(Boolean);
    if (all.length < 2) return '';
    return `<div class="gal" role="group" aria-label="Pictures of ${esc(name)}">${all.map((u, n) => `<button type="button" class="gt" data-act="gal" data-src="${esc(u)}" aria-label="Show picture ${n + 1} of ${all.length}" aria-pressed="${n === 0}"><img src="${esc(u)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></button>`).join('')}</div>`;
  }
  function showGalleryPicture(btn) {
    const root = btn.closest('.gal').previousElementSibling;                  // the big picture box right before the strip
    if (!root) return;
    let img = root.querySelector('img');
    if (!img) { root.querySelector('.fb')?.remove(); img = document.createElement('img'); img.alt = ''; img.decoding = 'async'; img.referrerPolicy = 'no-referrer'; img.dataset.fb = 'cube'; root.prepend(img); }
    img.src = btn.dataset.src;
    btn.closest('.gal').querySelectorAll('.gt').forEach(x => x.setAttribute('aria-pressed', String(x === btn)));
  }
  const bookmarkBtn = id => `<button class="bm" type="button" data-act="fav" data-id="${id}" aria-pressed="${S.favs.has(id)}" aria-label="Save to favorites">${icon('bookmark')}</button>`;

  function badgesHtml(p) {
    const b = [];
    if (hasSupport(p)) b.push('<div class="bd gold">Featured</div>');
    if (isNew(p)) b.push('<div class="bd new">New</div>');
    if (safeUrl(p.video_link)) b.push(`<div class="bd">${icon('play', 'f')} Video</div>`);
    return b.length ? `<div class="badges">${b.join('')}</div>` : '';
  }

  function cardHtml(p) {
    const n = needs(p).length;
    return `<article class="card" data-id="${p.id}">
      <div class="thumb shade" data-act="open" data-id="${p.id}">${previewHtml(p)}${badgesHtml(p)}${bookmarkBtn(p.id)}</div>
      <div class="cbody">
        <button class="ctitle" type="button" data-act="open" data-id="${p.id}">${esc(p.name)}</button>
        <div class="tags">${typeList(p).map(t => `<span class="tag t">${esc(t)}</span>`).join('')}<span class="tag">${esc(catLabel(p.category))}</span></div>
        <p class="desc">${esc(p.description)}</p>
        ${n ? `<div class="req">${icon('layers')}Requires ${n} other pack${n > 1 ? 's' : ''}</div>` : ''}
        <div class="meta"><span>${icon('user')}${esc(p.credits)}</span><span title="Views">${icon('eye')}<b data-views="${p.id}" style="font-weight:500">${p.views}</b></span></div>
        <div class="foot"><button class="dl" type="button" data-act="open" data-id="${p.id}">${icon('download')}Download</button><button class="sq" type="button" data-act="share" data-id="${p.id}" aria-label="Copy link to this pack">${icon('link')}</button></div>
      </div></article>`;
  }

  // ───────────── videos: YouTube plays on the page ─────────────
  function ytId(url) {
    try {
      const x = new URL(String(url)); const h = x.hostname.replace(/^(www|m|music)\./, ''); let id = '';
      if (h === 'youtu.be') id = x.pathname.slice(1).split('/')[0];
      else if (h === 'youtube.com' || h === 'youtube-nocookie.com') {
        if (x.pathname === '/watch') id = x.searchParams.get('v') || '';
        else { const m = x.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/?]+)/); if (m) id = m[1]; }
      }
      return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : '';
    } catch { return ''; }
  }
  const playerHtml = (id, title) => `<iframe src="https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0&playsinline=1" title="${esc(title)}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
  const thumbBtn = (id, title) => `<button class="vplay" type="button" data-act="play" aria-label="Play video: ${esc(title)}"><img src="https://i.ytimg.com/vi/${id}/hqdefault.jpg" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"><span class="pbtn">${icon('play', 'f')}</span></button>`;
  /** A video you can play right here. The player only loads when someone presses play. */
  function videoBox(url, title) {
    const id = ytId(url); if (!id) return '';
    return `<div class="vidbox"><div class="vid" data-yt="${id}" data-title="${esc(title)}">${thumbBtn(id, title)}</div><a class="vlink" href="${esc(safeUrl(url))}" target="_blank" rel="noopener noreferrer">${icon('ext')}Not playing? Open on YouTube</a></div>`;
  }
  function stopVideos() { document.querySelectorAll('.vid iframe').forEach(f => { const v = f.closest('.vid'); v.innerHTML = thumbBtn(v.dataset.yt, v.dataset.title); }); }
  function playVideo(btn) { const v = btn.closest('.vid'); stopVideos(); v.innerHTML = playerHtml(v.dataset.yt, v.dataset.title); }

  function videoEntries() {
    const all = [];
    S.combos.forEach(c => { const id = ytId(c.video_link); if (id) all.push({ kind: 'combo', id: c.id, yt: id, title: c.title, creator: c.creator }); });
    [...S.packs].sort((a, b) => String(b.date_added).localeCompare(String(a.date_added)) || b.id - a.id)
      .forEach(p => { const id = ytId(p.video_link); if (id) all.push({ kind: 'pack', id: p.id, yt: id, title: p.name, creator: p.credits }); });
    const seenVid = new Set(), seenCreator = new Set(), first = [], rest = [];
    all.filter(e => !seenVid.has(e.yt) && seenVid.add(e.yt)).forEach(e => { const k = String(e.creator).toLowerCase().trim(); if (!seenCreator.has(k)) { seenCreator.add(k); first.push(e); } else rest.push(e); });
    return [...first, ...rest].slice(0, 12);      // one video per creator first, then more from the same creators
  }
  function renderVideos() {
    const sec = $('#videos'), list = videoEntries();
    if (!list.length) { sec.dataset.empty = 'true'; sec.hidden = true; return; }
    sec.dataset.empty = 'false';
    sec.hidden = false;
    $('#vtrack').innerHTML = list.map(e => `<article class="vcard"><div class="vid" data-yt="${e.yt}" data-title="${esc(e.title)}">${thumbBtn(e.yt, e.title)}</div>
      <div class="vb"><span class="vkind">${e.kind === 'combo' ? 'Combo' : 'Pack'}</span><div class="vt">${esc(e.title)}</div><div class="vc">by ${esc(e.creator)}</div>
      <button class="vopen" type="button" data-act="${e.kind === 'combo' ? 'opencombo' : 'open'}" data-id="${e.id}">View ${e.kind === 'combo' ? 'combo' : 'pack'} ${icon('arrow')}</button></div></article>`).join('');
  }

  // ───────────── rendering ─────────────
  function renderStats() {
    const cats = new Set(S.packs.map(p => p.category || 'Others')).size;
    const types = typeOrder().length;
    const upd = S.updated ? new Date(S.updated + 'T00:00:00') : null;
    const updTxt = upd && !isNaN(upd) ? upd.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
    const stats = [
      ['PACK LIBRARY', S.packs.length, 'Verified listings', 'cube'],
      ['COMBOS', S.combos.length, 'Curated collections', 'layers'],
      ['CATEGORIES', cats, 'Browse by interest', 'grid-icon'],
      ['PACK TYPES', types, updTxt ? `Updated ${updTxt}` : 'Organized resources', 'shield']
    ];
    $('#stats').innerHTML = stats.map(([label, value, note, glyph]) => `<div class="stat-card"><span class="stat-icon">${icon(glyph)}</span><span class="stat-copy"><small>${label}</small><b>${Number(value).toLocaleString('en-US')}</b><em>${esc(note)}</em></span></div>`).join('');
  }

  function chip(label, pressed, attrs, cls = '') { return `<button type="button" class="chip ${cls}" aria-pressed="${pressed}" ${attrs}>${label}</button>`; }
  function renderFilters() {
    const cats = categoryOrder();
    const shown = S.showAllCats ? cats : cats.slice(0, 7);
    let html = chip('All', S.browse === 'all', 'data-browse="all"');
    html += chip(`${icon('layers')}Combos${S.combos.length ? ` · ${S.combos.length}` : ''}`, S.browse === 'combos', 'data-browse="combos"', 'is-combo');
    html += chip('NOVA Packmakers', S.browse === 'packmakers', 'data-browse="packmakers"');
    html += shown.map(c => chip(esc(catLabel(c.value)), S.browse === 'cat:' + c.value, `data-browse="cat:${esc(c.value)}"`)).join('');
    if (cats.length > shown.length) html += chip(`+ ${cats.length - shown.length} more`, false, 'data-act="morecats"');
    else if (S.showAllCats && cats.length > 7) html += chip('Show less', false, 'data-act="morecats"');
    $('#browse').innerHTML = html;
    $('#types').innerHTML = chip('All types', S.type === 'all', 'data-type="all"') + typeOrder().map(t => chip(esc(t), S.type === t, `data-type="${esc(t)}"`)).join('');
    $('#favBtn').setAttribute('aria-pressed', String(S.browse === 'favorites'));
    $('#typeRow').hidden = S.browse === 'combos' || S.browse === 'showcase';
    $('#filters').hidden = S.browse === 'showcase';
    document.querySelectorAll('#primaryNav [data-browse]').forEach(link => {
      const active = link.dataset.browse === S.browse || (link.dataset.browse === 'all' && !['combos', 'showcase'].includes(S.browse));
      link.classList.toggle('active', active);
      if (active) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
    });
  }

  function stateBox(html) { $('#stateBox').innerHTML = html || ''; }

  // ───────────── numbered pages (the library is never loaded into the page all at once) ─────────────
  const pageCount = (n, size) => Math.max(1, Math.ceil(n / size));
  /** 1 … 4 5 [6] 7 8 … 25  — always the first, the last and the neighbours of the current page. */
  function pageNumbers(page, pages) {
    const keep = new Set([1, pages, page, page - 1, page + 1, page - 2, page + 2].filter(n => n >= 1 && n <= pages));
    const out = []; let prev = 0;
    for (const n of [...keep].sort((x, y) => x - y)) { if (n - prev > 1) out.push(n - prev === 2 ? prev + 1 : '…'); out.push(n); prev = n; }
    return out;
  }
  function renderPager(sel, page, pages, which) {
    const nav = $(sel);
    if (pages <= 1) { nav.hidden = true; nav.innerHTML = ''; return; }
    const b = (n, text, aria, { cur = false, off = false } = {}) => `<button type="button" class="pg${cur ? ' cur' : ''}" data-act="page" data-which="${which}" data-page="${n}"${cur ? ' aria-current="page"' : ''}${off ? ' disabled' : ''} aria-label="${aria}">${text}</button>`;
    nav.innerHTML = b(page - 1, '‹ Prev', 'Previous page', { off: page <= 1 })
      + pageNumbers(page, pages).map(n => n === '…' ? '<span class="pg gap" aria-hidden="true">…</span>' : b(n, n, n === page ? `Page ${n}, current page` : `Page ${n}`, { cur: n === page })).join('')
      + b(page + 1, 'Next ›', 'Next page', { off: page >= pages })
      + `<span class="pginfo">Page ${page} of ${pages}</span>`;
    nav.hidden = false;
  }
  function pageFromUrl() { const n = Number(new URLSearchParams(location.search).get('page')); return Number.isInteger(n) && n >= 1 ? n : 1; }
  function syncPageUrl() {
    if (NovaSlug.parsePath(location.pathname)) return;                      // a pack/combo detail keeps its own address
    const u = new URL(location.href);
    const page = S.browse === 'combos' ? S.cpage : S.browse === 'showcase' ? S.showcasePage : S.page;
    if (page > 1) u.searchParams.set('page', page); else u.searchParams.delete('page');
    if (u.href !== location.href) history.replaceState(history.state, '', u.pathname + u.search + u.hash);
  }

  function renderLibrary() {
    const list = visiblePacks();
    const pages = pageCount(list.length, PAGE);
    if (S.page > pages) S.page = pages;                       // a filter made the list shorter: never show an empty page
    $('#grid').innerHTML = list.slice((S.page - 1) * PAGE, S.page * PAGE).map(cardHtml).join('');
    renderPager('#pager', S.page, pages, 'lib');
    syncPageUrl();
    if (!list.length) {
      const fav = S.browse === 'favorites';
      stateBox(`<div class="note-box"><h3>${fav ? 'No favorites yet' : 'No packs match'}</h3><p>${fav ? 'Tap the bookmark on any pack to save it here.' : 'Try a different word, or clear the filters.'}</p><button class="btn-ghost" type="button" data-act="clear">Clear filters</button></div>`);
    } else stateBox(S.fuzzy ? `<div class="note-box slim">No exact match for “${esc(S.q.trim())}”. Showing the closest names.</div>` : '');
  }

  function miniThumb(p) { return `<div>${previewHtml(p)}</div>`; }
  function renderCombos() {
    const list = visibleCombos();
    if (!list.length) {
      $('#cgrid').innerHTML = ''; $('#cpanel').hidden = true; $('#cpager').hidden = true;
      stateBox(`<div class="note-box"><h3>${S.combos.length ? 'No combos match' : 'No combos yet'}</h3><p>${S.combos.length ? 'Try a different search.' : 'Combos are hand-picked sets of packs that work well together. They will show up here.'}</p></div>`);
      return;
    }
    stateBox('');
    const cpages = pageCount(list.length, CPAGE);
    if (S.cpage > cpages) S.cpage = cpages;
    const pageList = list.slice((S.cpage - 1) * CPAGE, S.cpage * CPAGE);
    renderPager('#cpager', S.cpage, cpages, 'combos'); syncPageUrl();
    if (!pageList.some(c => c.id === S.openCombo)) S.openCombo = pageList[0].id;
    $('#cgrid').innerHTML = pageList.map(c => {
      const packs = c.items.map(it => S.byId.get(it.pack_id)).filter(Boolean);
      const cover = safeUrl(c.image);
      return `<button type="button" class="combo" data-act="combo" data-id="${c.id}" aria-current="${c.id === S.openCombo}">
        <div class="thumb shade">${cover ? `<img src="${esc(cover)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-fb="layers">` : `<div class="fb">${icon('layers')}<em>No cover image</em></div>`}<div class="badges"><div class="bd gold">Combo</div></div></div>
        <div class="cmb"><div class="ctitle">${esc(c.title)}</div><div class="by">Showcase by <b>${esc(c.creator)}</b></div>
          <div class="row2"><div class="stack">${packs.slice(0, 4).map(miniThumb).join('')}${packs.length > 4 ? `<div class="more">+${packs.length - 4}</div>` : ''}</div><span class="cnt">${packs.length} PACK${packs.length > 1 ? 'S' : ''}</span><span class="open">${c.id === S.openCombo ? 'Viewing' : 'Open combo'} ${icon('arrow')}</span></div></div></button>`;
    }).join('');
    renderComboPanel(pageList.find(c => c.id === S.openCombo));
  }

  function renderComboPanel(c, target = '#cpanel') {
    const panel = $(target);
    if (!panel) return;
    panel.classList.toggle('showcase-detail', target === '#showcasePanel');
    if (!c) { panel.hidden = true; panel.innerHTML = ''; return; }
    const cover = safeUrl(c.image), creatorLink = safeUrl(c.creator_link), video = safeUrl(c.video_link);
    const rows = c.items.map((it, i) => {
      const p = S.byId.get(it.pack_id); if (!p) return '';
      const link = safeUrl(p.link), n = needs(p).length;
      return `<div class="it"><div class="n">${String(i + 1).padStart(2, '0')}</div><div class="t" data-act="open" data-id="${p.id}">${previewHtml(p)}</div>
        <div><button class="nm" type="button" data-act="open" data-id="${p.id}">${esc(p.name)}</button><div class="cr">Packmaker ${esc(p.credits)}</div></div>
        <div class="rq">${it.role ? `<span class="${it.role === 'required' ? 'r' : ''}">${ROLE_LABEL[it.role] || ''}</span>` : ''}${n ? `<span class="r">Requires ${n}</span>` : ''}</div>
        ${link ? `<button class="dls" type="button" data-act="open" data-id="${p.id}">${icon('download')}Download</button>` : `<span></span>`}</div>`;
    }).join('');
    panel.innerHTML = `<div class="ph"><div class="thumb">${cover ? `<img src="${esc(cover)}" alt="" decoding="async" referrerpolicy="no-referrer" data-fb="layers">` : `<div class="fb">${icon('layers')}<em>No cover image</em></div>`}</div>${galleryStrip(c.image, c.gallery, c.title)}
      <div class="info"><div class="tags"><span class="cnt">COMBO</span><span class="tag">${c.items.length} pack${c.items.length > 1 ? 's' : ''}</span></div>
      <h2 class="mtitle">${esc(c.title)}</h2>
      <div class="by">Showcase by <b>${esc(c.creator)}</b> · each pack keeps its own packmaker credit</div>
      ${c.created_by ? `<div class="by">Added to NOVA by <b>${esc(atName(c.created_by))}</b></div>` : ''}
      ${(c.description || c.note) ? `<p class="desc" style="display:block;-webkit-line-clamp:unset">${esc(c.description || c.note)}</p>` : ''}
      <div class="acts">${video && !ytId(video) ? `<a class="btn-ghost" href="${esc(video)}" target="_blank" rel="noopener noreferrer">${icon('play', 'f')}Watch showcase</a>` : ''}${creatorLink ? `<a class="btn-ghost" href="${esc(creatorLink)}" target="_blank" rel="noopener noreferrer">${icon('ext')}${esc(c.creator)}</a>` : ''}<button class="btn-ghost" type="button" data-act="sharecombo" data-id="${c.id}">${icon('link')}Copy link</button><button class="btn-ghost" type="button" data-act="reportcombo" data-id="${c.id}">${icon('flag')}Report a problem</button></div></div></div>
      ${ytId(video) ? `<div class="pvid">${videoBox(video, c.title + ' showcase')}</div>` : ''}
      <div class="items">${rows}</div>
      <div class="pnote">${icon('layers')}Each pack downloads separately from its own page. There is no combined ZIP.</div>`;
    panel.hidden = false;
  }

  function showcaseCardHtml(c) {
    const videoId = ytId(c.video_link);
    const packs = c.items.map(it => S.byId.get(it.pack_id)).filter(Boolean);
    const poster = videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : safeUrl(c.image);
    return `<article class="showcase-card">
      <button class="showcase-poster" type="button" data-act="openshowcase" data-id="${c.id}" aria-label="View ${esc(c.title)} showcase">
        ${poster ? `<img src="${esc(poster)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-fb="play">` : `<div class="fb">${icon('play')}<em>Video preview unavailable</em></div>`}
        <span class="showcase-play-icon">${icon('play', 'f')}</span>
        <span class="showcase-pack-count">${packs.length} PACK${packs.length === 1 ? '' : 'S'}</span>
      </button>
      <div class="showcase-card-body">
        <div class="showcase-card-kicker">CREATOR SHOWCASE</div>
        <h3><button class="showcase-title" type="button" data-act="openshowcase" data-id="${c.id}">${esc(c.title)}</button></h3>
        <div class="showcase-creator">${icon('user')}<span>${esc(c.creator || 'Community creator')}</span></div>
        ${c.description || c.note ? `<p class="showcase-description">${esc(c.description || c.note)}</p>` : ''}
        <div class="showcase-card-bottom"><div class="showcase-pack-stack">${packs.slice(0, 4).map(miniThumb).join('')}${packs.length > 4 ? `<span class="more">+${packs.length - 4}</span>` : ''}</div><button class="showcase-open" type="button" data-act="openshowcase" data-id="${c.id}">View packs ${icon('arrow')}</button></div>
      </div>
    </article>`;
  }

  function renderShowcase() {
    const list = visibleShowcases();
    const pageSize = 6;
    const pages = pageCount(list.length, pageSize);
    if (S.showcasePage > pages) S.showcasePage = pages;
    const pageList = list.slice((S.showcasePage - 1) * pageSize, S.showcasePage * pageSize);
    $('#showcaseTotal').textContent = list.length.toLocaleString('en-US');
    $('#showcaseGrid').innerHTML = pageList.map(showcaseCardHtml).join('');
    renderPager('#showcasePager', S.showcasePage, pages, 'showcase');
    syncPageUrl();
    if (!list.length) {
      $('#showcasePanel').hidden = true;
      stateBox(`<div class="note-box"><h3>No video showcases yet</h3><p>${S.combos.length ? 'No combos with a valid YouTube video match this search.' : 'Creator videos and their featured packs will appear here when a NOVA combo includes a YouTube link.'}</p><button class="btn-ghost" type="button" data-act="clear">Clear search</button></div>`);
      return;
    }
    stateBox('');
    if (!pageList.some(c => c.id === S.openCombo)) S.openCombo = pageList[0].id;
    renderComboPanel(pageList.find(c => c.id === S.openCombo), '#showcasePanel');
  }

  function renderView() {
    const combos = S.browse === 'combos';
    const showcase = S.browse === 'showcase';
    $('#libraryView').hidden = combos || showcase;
    $('#combosView').hidden = !combos;
    $('#showcaseView').hidden = !showcase;
    $('#videos').hidden = showcase || $('#videos').dataset.empty === 'true';
    syncSortSelect();
    if (showcase) renderShowcase();
    else if (combos) renderCombos();
    else renderLibrary();
  }
  function renderAll() { renderStats(); renderFilters(); renderView(); }

  // ───────────── pack detail ─────────────
  let lastFocus = null;
  function creditsHtml(p) {
    const rows = [`<div class="cred"><dt>Pack creator</dt><dd>${esc(p.credits)}</dd></div>`];
    if (p.added_by) rows.push(`<div class="cred"><dt>Shared on NOVA by</dt><dd>${esc(atName(p.added_by))}</dd></div>`);
    if (safeUrl(p.image)) rows.push(`<div class="cred ic"><dt>Image credit</dt><dd>${p.image_credit ? esc(p.image_credit) : '<span class="none">Not provided</span>'}</dd></div>`);
    return `<dl class="credits">${rows.join('')}</dl>`;
  }
  function modalHtml(p) {
    const reqs = needs(p).map(id => S.byId.get(id)).filter(Boolean);
    const link = safeUrl(p.link), arch = safeUrl(p.archive_link), support = safeUrl(p.support_link), video = safeUrl(p.video_link);
    const host = link ? hostLabel(link) : '', domain = link ? hostName(link) : '';
    const extras = (arch || support || (video && !ytId(video)))
      ? `<div class="sec2">${arch ? `<a class="arch" href="${esc(arch)}" target="_blank" rel="noopener noreferrer">${icon('ext')}Download archive copy</a>` : ''}${support ? `<a class="arch" href="${esc(support)}" target="_blank" rel="noopener noreferrer">${icon('user')}Support the creator</a>` : ''}${video && !ytId(video) ? `<a class="arch" href="${esc(video)}" target="_blank" rel="noopener noreferrer">${icon('play', 'f')}Watch video</a>` : ''}</div>` : '';
    const tools = `<div class="sub"><button class="lk" type="button" data-act="copylink" data-id="${p.id}">${icon('link')}<span>Copy link</span></button>${link ? `<button class="lk" type="button" data-act="check" data-id="${p.id}">${icon('check')}<span>Check link availability</span></button>` : ''}<button class="lk" type="button" data-act="report" data-id="${p.id}">${icon('flag')}<span>Report a problem</span></button></div>
      <div class="lcres" id="lcres" role="status" aria-live="polite" hidden></div>`;
    const dlArea = link
      ? `<a class="dlbig" href="${esc(link)}" target="_blank" rel="noopener noreferrer" data-act="dl" data-id="${p.id}">${icon('download')}Download from ${esc(host)}<span class="host">${esc(domain)}</span></a>
         <p class="hint">Opens ${esc(host)} in a new tab. Nothing leaves NOVA until you press the button.</p>${extras}${tools}`
      : `<div class="note-box" style="margin:0;padding:18px">This pack has no working download link right now.</div>${extras}${tools}`;
    const step = reqs.length
      ? `<div class="step"><div class="sh"><span class="sn">1</span>Install these packs first<small>Required</small></div>
          ${reqs.map(r => `<button class="rp" type="button" data-act="openreq" data-id="${r.id}"><span class="rt">${previewHtml(r)}</span><span><div class="rn">${esc(r.name)}</div><div class="rc">by ${esc(r.credits)}</div></span><span class="go">View pack ${icon('arrow')}</span></button>`).join('')}</div>
         <div class="step"><div class="sh"><span class="sn c">2</span>Download ${esc(p.name)}</div>${dlArea}</div>`
      : `<div class="step"><div class="ok">${icon('check')}No other packs required</div>${dlArea}</div>`;
    return `<div class="thumb shade">${previewHtml(p, { eager: true })}${badgesHtml(p)}${bookmarkBtn(p.id)}</div>${galleryStrip(p.image, p.gallery, p.name)}
      <button class="xbtn" type="button" data-act="close" aria-label="Close">${icon('x')}</button>
      <div class="mb"><h2 class="mtitle">${esc(p.name)}</h2>
        <div class="tags">${typeList(p).map(t => `<span class="tag t">${esc(t)}</span>`).join('')}<span class="tag">${esc(catLabel(p.category))}</span></div>
        ${creditsHtml(p)}
        <div class="by">${icon('eye')}<span data-views="${p.id}">${p.views}</span> views</div>
        <p class="desc">${esc(p.description)}</p>
        ${videoBox(video, p.name)}
        <div class="get"><div class="gh"><span>GET THIS PACK</span><span class="mono">${reqs.length ? `${reqs.length} REQUIRED` : 'STANDALONE'}</span></div>${step}</div>
      </div>`;
  }

  function showPack(id) {
    const p = S.byId.get(id);
    if (!p) { closeModal(true); return; }
    const modal = $('#modal'), back = $('#backdrop');
    if (back.hidden) lastFocus = document.activeElement;
    modal.innerHTML = modalHtml(p);
    back.hidden = false; document.body.style.overflow = 'hidden';
    back.scrollTop = 0;
    document.title = `${p.name} — NOVA Library`;
    $('.xbtn', modal).focus({ preventScroll: true });
    recordView(p.id);
  }
  function closeModal(silent) {
    const back = $('#backdrop');
    if (back.hidden) return;
    back.hidden = true; document.body.style.overflow = '';
    $('#modal').innerHTML = '';                                    // also stops a video that is playing
    document.title = BASE_TITLE;
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus({ preventScroll: true }); } catch { /* element gone */ } }
    if (!silent && NovaSlug.parsePath(location.pathname)) history.replaceState(null, '', '/');
  }
  function goPack(id) { const p = S.byId.get(id); if (!p) return; history.pushState({ nova: 1 }, '', packUrl(p)); route(); }
  function goCombo(id) { const c = S.combos.find(x => x.id === id); if (!c) return; history.pushState({ nova: 1 }, '', comboUrl(c)); route(); }
  function requestClose() { if (history.state && history.state.nova) history.back(); else closeModal(); }
  function toRoot() { if (location.pathname !== '/' || /^#(pack|combo)-/.test(location.hash)) history.replaceState(null, '', '/'); S.autoCombos = false; }

  /** One place decides what the address means: /pack/name-12, /combo/name-3, or the old #pack-12 / #combo-3 forms. */
  function route() {
    const target = NovaSlug.parsePath(location.pathname) || NovaSlug.parseHash(location.hash);
    if (!target) {
      const path = location.pathname.replace(/\/+$/, '') || '/';
      if (path === '/showcase') {
        S.browse = 'showcase'; S.showcasePage = pageFromUrl(); S.openCombo = null; renderAll(); return;
      }
      if (path === '/' && location.hash === '#combos') {
        S.browse = 'combos'; S.cpage = pageFromUrl(); renderAll(); return;
      }
      if (path === '/' && (S.browse === 'showcase' || S.browse === 'combos')) {
        S.browse = 'all'; S.page = pageFromUrl(); renderAll(); return;
      }
    }
    if (target) {
      const item = target.kind === 'pack' ? S.byId.get(target.id) : S.combos.find(c => c.id === target.id);
      if (!item) { closeModal(true); history.replaceState(null, '', '/'); toast('That link points to something that is no longer in the library.'); return; }
      const want = target.kind === 'pack' ? packUrl(item) : comboUrl(item);
      if (location.pathname !== want || location.hash) history.replaceState(history.state, '', want);     // old links become readable ones
      if (target.kind === 'pack') showPack(target.id);
      else { closeModal(true); S.browse = 'combos'; S.autoCombos = true; S.openCombo = item.id; renderAll(); const el = $('#cpanel'); if (el && !el.hidden) el.scrollIntoView({ block: 'start' }); }
      return;
    }
    closeModal(true);
    if (location.hash === '#combos' && S.browse !== 'combos') { S.browse = 'combos'; renderAll(); }
    else if (S.autoCombos && S.browse === 'combos' && !location.hash) { S.browse = 'all'; S.autoCombos = false; renderAll(); }
  }

  // ───────────── actions ─────────────
  let toastTimer;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 3200); }

  async function recordView(id) {
    const p = S.byId.get(id);
    const key = String(id);
    if (!p) return;

    // Web Locks serializes same-origin tabs for this pack. The storage re-check
    // inside the lock also covers tabs that loaded the page before another tab
    // successfully counted the view. Browsers without Web Locks retain the
    // existing per-tab guard and still re-check persisted state before posting.
    const record = async () => {
      if (S.viewPending.has(key)) return;
      const persisted = store.get('nova_viewed_at_v2', {});
      const storedAt = persisted && typeof persisted === 'object' && !Array.isArray(persisted)
        ? Number(persisted[key] || 0) : 0;
      const last = Math.max(Number(S.viewedAt[key] || 0), Number.isFinite(storedAt) ? storedAt : 0);
      if (last && Date.now() - last < VIEW_DEDUPE_MS && last <= Date.now()) {
        S.viewedAt[key] = last;
        return;
      }

      S.viewPending.add(key);
      const requestId = (window.crypto && typeof window.crypto.randomUUID === 'function')
        ? window.crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

      try {
        let confirmed = null;
        // The API itself retries briefly using the same idempotency key. This one
        // client retry covers a transient Vercel/network interruption without double-counting.
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const response = await fetch('/api/view', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
              body: JSON.stringify({ id, request_id: requestId }),
              keepalive: true
            });
            const data = await response.json().catch(() => null);
            if (response.ok && data && data.ok === true && data.counted === true && Number.isSafeInteger(Number(data.views))) {
              confirmed = data;
              break;
            }
            if (!(data && data.retryable === true) || attempt === 1) break;
          } catch {
            if (attempt === 1) break;
          }
          await new Promise(resolve => setTimeout(resolve, 1800));
        }

        // A failed/unconfirmed request is NOT remembered locally and does NOT
        // optimistically increase the display. Reopening the pack can retry it.
        if (!confirmed) return;

        const now = Date.now();
        const latest = store.get('nova_viewed_at_v2', {});
        const merged = {};
        // Merge timestamps by maximum so one tab cannot overwrite another tab's
        // newer confirmation with a stale copy loaded earlier.
        for (const source of [latest, S.viewedAt]) {
          if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
          for (const [packId, at] of Object.entries(source)) {
            const stamp = Number(at);
            if (/^\d+$/.test(packId) && Number.isFinite(stamp) && (!merged[packId] || stamp > merged[packId])) merged[packId] = stamp;
          }
        }
        merged[key] = now;
        for (const [packId, at] of Object.entries(merged)) {
          const stamp = Number(at);
          if (!/^\d+$/.test(packId) || !Number.isFinite(stamp) || stamp > now || now - stamp >= VIEW_DEDUPE_MS) delete merged[packId];
        }
        S.viewedAt = merged;
        store.set('nova_viewed_at_v2', merged);

        p.views = Number(confirmed.views);
        document.querySelectorAll(`[data-views="${id}"]`).forEach(el => { el.textContent = p.views; });
      } finally {
        S.viewPending.delete(key);
      }
    };

    if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
      // Modern browsers provide an origin-wide lock, so two tabs cannot both
      // pass the 24-hour check and increment the same pack at the same time.
      await navigator.locks.request(`nova-pack-view-${key}`, { mode: 'exclusive' }, record);
      return;
    }

    // Fallback for browsers without Web Locks: a short localStorage lease
    // prevents ordinary cross-tab races. A crashed tab's lease expires quickly.
    const leaseKey = `nova_view_pending_v2_${key}`;
    const token = (window.crypto && typeof window.crypto.randomUUID === 'function')
      ? window.crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const leaseNow = Date.now();
    const previousLease = store.get(leaseKey, null);
    if (previousLease && Number.isFinite(Number(previousLease.at)) && leaseNow - Number(previousLease.at) < 30000) return;
    store.set(leaseKey, { token, at: leaseNow });
    const acquired = store.get(leaseKey, null);
    if (acquired && acquired.token !== token) return;
    // If localStorage is blocked, do not disable counting; proceed without the
    // fallback lease and retain the per-tab guard.
    try {
      await record();
    } finally {
      const latestLease = store.get(leaseKey, null);
      if (latestLease && latestLease.token === token) store.remove(leaseKey);
    }
  }

  function toggleFav(id) {
    if (S.favs.has(id)) S.favs.delete(id); else S.favs.add(id);
    store.set('nova_favs', [...S.favs]);
    document.querySelectorAll(`.bm[data-id="${id}"]`).forEach(b => b.setAttribute('aria-pressed', String(S.favs.has(id))));
    if (S.browse === 'favorites') renderView();
  }

  async function copyText(text, okMsg) {
    try { await navigator.clipboard.writeText(text); toast(okMsg); }
    catch { toast('Could not copy — long-press the address bar instead.'); }
  }

  // ----- check link availability (a hint only) -----
  const LINK_NOTE = 'A link check is only a hint. Staff still review every report.';
  async function runLinkCheck(btn, id) {
    const box = $('#lcres'); if (!box) return;
    const label = btn.querySelector('span'); btn.disabled = true; label.textContent = 'Checking…';
    let d;
    try { const r = await fetch('/api/check-link?id=' + id, { headers: { Accept: 'application/json' } }); d = await r.json(); if (!r.ok) d = { ok: false, error: d && d.error, message: d && d.message }; }
    catch { d = { ok: false }; }
    btn.disabled = false; label.textContent = 'Check link availability';
    const reportBtn = `<button class="lk" type="button" data-act="report" data-id="${id}" data-cat="Broken Link">${icon('flag')}<span>Report a broken link</span></button>`;
    let cls, html;
    const why = d && d.reason ? ` ${esc(d.reason)}` : '';
    if (d && d.ok && d.result === 'available') { cls = 'good'; html = `<b>Available.</b>${why} That is a good sign, but it does not mean the file is safe or that the download will work.`; }
    else if (d && d.ok && d.result === 'unavailable') { cls = 'bad'; html = `<b>Unavailable.</b>${why} If it fails for you too, please send a Broken Link report. ${reportBtn}`; }
    else if (d && d.ok) { cls = 'warn'; html = `<b>Unable to verify.</b>${why || ' The host may block automated checks or did not answer.'} That does not prove the link is broken. Try opening it yourself; if it does not work, please send a Broken Link report. ${reportBtn}`; }
    else if (d && d.error === 'rate_limited') { cls = 'warn'; html = esc(d.message || 'Please wait a moment before checking again.'); }
    else { cls = 'warn'; html = 'The check could not run just now. Please try again in a moment.'; }
    box.className = 'lcres ' + cls; box.innerHTML = `${html}<div class="fine">${LINK_NOTE}</div>`; box.hidden = false;
  }

  // ----- report a problem -----
  const REPORT_CATS = [
    ['Broken Link', 'The download link does not work or goes to the wrong place.'],
    ['Inappropriate Content', 'Offensive or otherwise unsuitable content.'],
    ['Malware / Suspicious Redirect', 'The link or download looks unsafe, or sends you somewhere unexpected.'],
    ['Forced Redirect', 'You are forced through ads, surveys or extra pages before you can download.'],
    ['Incorrect Information', 'The name, description, category or requirements are wrong.'],
    ['Missing Creator Credits', 'The pack or picture creator is not credited, or credited wrongly.'],
    ['Copyright / Attribution Concern', 'This looks like someone else\'s work shared without permission.'],
    ['Duplicate Item', 'This pack is already in NOVA under another entry.'],
    ['Other', 'Something else NOVA staff should look at.']
  ];
  let reportCtx = null, reportFocus = null;
  function clientToken() {
    let t = store.get('nova_client', '');
    if (!/^[a-f0-9]{24,64}$/.test(String(t))) { const a = new Uint8Array(12); crypto.getRandomValues(a); t = [...a].map(x => x.toString(16).padStart(2, '0')).join(''); store.set('nova_client', t); }
    return t;
  }
  function openReport(kind, id, preset) {
    const item = kind === 'combo' ? S.combos.find(c => c.id === id) : S.byId.get(id); if (!item) return;
    if (S.reported.has(`${kind}:${id}`)) { toast('You already reported this. Staff will review it.'); return; }
    reportCtx = { kind, id }; reportFocus = document.activeElement;
    const name = kind === 'combo' ? item.title : item.name;
    $('#rmodal').innerHTML = `<form id="rform" novalidate><button class="xbtn" type="button" data-act="closereport" aria-label="Close">${icon('x')}</button>
      <div class="mb"><h2 class="mtitle" style="font-size:21px">Report a problem</h2><div class="by">${esc(name)}</div>
      <fieldset class="rcats"><legend>What is wrong?</legend>${REPORT_CATS.map(([v, h], i) => `<label class="rcat"><input type="radio" name="category" value="${esc(v)}" ${(preset ? v === preset : i === 0) ? 'checked' : ''}><span><b>${esc(v)}</b><small>${esc(h)}</small></span></label>`).join('')}</fieldset>
      <label class="fld">Describe the problem <span class="muted" id="dneed"></span><textarea name="details" maxlength="600" rows="4" placeholder="What happened? What did you expect to happen?"></textarea></label>
      <label class="fld">Links or other details <span class="muted">(optional)</span><input name="links" type="text" maxlength="500" autocomplete="off" placeholder="A working link, or the page where it goes wrong"></label>
      <input class="hp" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">
      <p class="fine">Reports go to NOVA staff, who review them. Nothing is removed automatically. Please only report real problems: repeated or false reports are limited.</p>
      <div class="rerr" id="rerr" role="alert" hidden></div>
      <div class="racts"><button class="btn-ghost" type="button" data-act="closereport">Cancel</button><button class="btn-solid" type="submit" id="rsend">Send report</button></div></div></form>`;
    syncDetailsHint();
    $('#rbackdrop').hidden = false; document.body.style.overflow = 'hidden';
    const first = $('#rform input[type=radio]:checked'); if (first) first.focus({ preventScroll: true });
  }
  function syncDetailsHint() {
    const f = $('#rform'); if (!f) return;
    const need = f.category.value !== 'Broken Link';
    $('#dneed').textContent = need ? '(required)' : '(optional for broken links)';
  }
  function closeReport() {
    if ($('#rbackdrop').hidden) return;
    $('#rbackdrop').hidden = true; $('#rmodal').innerHTML = ''; reportCtx = null;
    if ($('#backdrop').hidden) document.body.style.overflow = '';
    if (reportFocus && reportFocus.focus) { try { reportFocus.focus({ preventScroll: true }); } catch { /* element gone */ } }
  }
  async function submitReport(form) {
    const err = $('#rerr'), send = $('#rsend');
    const category = form.category.value, details = form.details.value.trim(), links = form.links.value.trim();
    const fail = msg => { err.textContent = msg; err.hidden = false; };
    err.hidden = true;
    if (category !== 'Broken Link' && details.length < 10) { fail('Please describe the problem in a short sentence so staff can check it.'); form.details.focus(); return; }
    send.disabled = true; send.textContent = 'Sending…';
    let r, d;
    try {
      r = await fetch('/api/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target: reportCtx.kind, id: reportCtx.id, category, details, links, client: clientToken(), website: form.website.value }) });
      d = await r.json();
    } catch { d = { ok: false }; }
    const done = msg => { $('#rmodal').innerHTML = `<button class="xbtn" type="button" data-act="closereport" aria-label="Close">${icon('x')}</button><div class="mb"><div class="ok">${icon('check')}${esc(msg)}</div><div class="racts"><button class="btn-solid" type="button" data-act="closereport">Close</button></div></div>`; };
    if (d && d.ok) { S.reported.add(`${reportCtx.kind}:${reportCtx.id}`); store.set('nova_reported2', [...S.reported]); done(`Thank you. Your report was sent to NOVA staff${d.report_id ? ` (report #${d.report_id})` : ''}. Nothing is removed until they have looked at it.`); return; }
    if (d && d.error === 'duplicate') { S.reported.add(`${reportCtx.kind}:${reportCtx.id}`); store.set('nova_reported2', [...S.reported]); done(d.message || 'You already reported this. Staff will review it.'); return; }
    send.disabled = false; send.textContent = 'Send report';
    fail((d && d.message) || 'Could not send the report. Please try again later.');
  }

  function clearFilters() { S.browse = 'all'; S.type = 'all'; S.q = ''; S.sort = 'newest'; S.sortChosen = false; $('#q').value = ''; S.page = 1; S.cpage = 1; toRoot(); renderAll(); }

  // ───────────── events ─────────────
  document.addEventListener('click', e => {
    const t = e.target.closest('[data-act],[data-browse],[data-type]');
    if (!t) {
      if (e.target === $('#rbackdrop')) { closeReport(); return; }
      if (e.target === $('#backdrop')) { requestClose(); return; }
      const card = e.target.closest('.card');                               // the whole card opens the pack, except its own buttons and links
      if (card && !e.target.closest('a,button,input,select,textarea,label') && !String(window.getSelection()).length) goPack(Number(card.dataset.id));
      return;
    }
    if (t.dataset.browse) {
      e.preventDefault();
      S.browse = t.dataset.browse; S.page = 1; S.cpage = 1; S.showcasePage = 1; S.openCombo = null;
      S.autoCombos = false;
      const nextUrl = S.browse === 'showcase' ? '/showcase' : S.browse === 'combos' ? '/#combos' : '/';
      if (location.pathname + location.hash !== nextUrl) history.pushState({ novaBrowse: S.browse }, '', nextUrl);
      renderAll();
      $('#primaryNav').classList.remove('is-open'); $('#navToggle').setAttribute('aria-expanded', 'false');
      return;
    }
    if (t.dataset.type) { S.type = t.dataset.type; S.page = 1; S.cpage = 1; renderAll(); return; }
    const id = Number(t.dataset.id);
    switch (t.dataset.act) {
      case 'open': case 'openreq': goPack(id); break;                       // Download on a card opens the details; the real download button lives there
      case 'opencombo': goCombo(id); break;
      case 'openshowcase': {
        S.openCombo = id;
        renderShowcase();
        const panel = $('#showcasePanel');
        if (panel && !panel.hidden) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
        break;
      }
      case 'focussearch': $('#q').focus({ preventScroll: true }); $('#q').scrollIntoView({ behavior: 'smooth', block: 'center' }); break;
      case 'fav': e.stopPropagation(); toggleFav(id); break;
      case 'dl': recordView(id); break;                                       // the link itself opens in a new tab
      case 'share': case 'copylink': { const p = S.byId.get(id); if (p) copyText(location.origin + packUrl(p), 'Link copied'); break; }
      case 'sharecombo': { const c = S.combos.find(x => x.id === id); if (c) copyText(location.origin + comboUrl(c), 'Link copied'); break; }
      case 'check': runLinkCheck(t, id); break;
      case 'report': openReport('pack', id, t.dataset.cat); break;
      case 'reportcombo': openReport('combo', id); break;
      case 'closereport': closeReport(); break;
      case 'play': playVideo(t); break;
      case 'vprev': case 'vnext': { const tr = $('#vtrack'); tr.scrollBy({ left: (t.dataset.act === 'vnext' ? 1 : -1) * tr.clientWidth * 0.85, behavior: 'smooth' }); break; }
      case 'close': requestClose(); break;
      case 'combo': { const c = S.combos.find(x => x.id === id); S.openCombo = id; if (c) history.replaceState(null, '', comboUrl(c)); renderCombos(); $('#cpanel').scrollIntoView({ behavior: 'smooth', block: 'start' }); break; }
      case 'morecats': S.showAllCats = !S.showAllCats; renderFilters(); break;
      case 'clear': clearFilters(); break;
      case 'page': {
        const n = Number(t.dataset.page);
        if (t.dataset.which === 'combos') S.cpage = n;
        else if (t.dataset.which === 'showcase') S.showcasePage = n;
        else S.page = n;
        renderView();
        const top = $(t.dataset.which === 'combos' ? '#combosView' : t.dataset.which === 'showcase' ? '#showcaseView' : '#libraryView');
        if (top) top.scrollIntoView({ block: 'start' });
        break;
      }
      case 'gal': showGalleryPicture(t); break;
      default: break;
    }
  });
  document.addEventListener('submit', e => { if (e.target && e.target.id === 'rform') { e.preventDefault(); submitReport(e.target); } });
  document.addEventListener('change', e => { if (e.target && e.target.name === 'category') syncDetailsHint(); });
  $('#sort').addEventListener('change', e => { if (e.target.value === 'relevance') { S.sortChosen = false; } else { S.sort = e.target.value; S.sortChosen = true; } S.page = 1; renderView(); });
  $('#favBtn').addEventListener('click', () => { S.browse = S.browse === 'favorites' ? 'all' : 'favorites'; S.page = 1; S.cpage = 1; toRoot(); renderAll(); });
  let debounce;
  $('#q').addEventListener('input', e => { clearTimeout(debounce); debounce = setTimeout(() => { S.q = e.target.value; S.page = 1; S.cpage = 1; renderView(); }, 120); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if (!$('#rbackdrop').hidden) { closeReport(); return; }
      if (!$('#backdrop').hidden) { requestClose(); return; }
    }
    if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '') && $('#backdrop').hidden && $('#rbackdrop').hidden) { e.preventDefault(); $('#q').focus(); }
  });
  window.addEventListener('popstate', route);
  window.addEventListener('hashchange', route);
  const closeChatBtn = $('#nova-close-chat');
  if (closeChatBtn) closeChatBtn.addEventListener('click', () => { if (window.closeChat) window.closeChat(); });
  const navToggle = $('#navToggle'), primaryNav = $('#primaryNav');
  if (navToggle && primaryNav) {
    navToggle.addEventListener('click', () => {
      const open = !primaryNav.classList.contains('is-open');
      primaryNav.classList.toggle('is-open', open);
      navToggle.setAttribute('aria-expanded', String(open));
      navToggle.setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
    });
    primaryNav.querySelectorAll('a:not([data-browse])').forEach(link => link.addEventListener('click', () => {
      primaryNav.classList.remove('is-open'); navToggle.setAttribute('aria-expanded', 'false'); navToggle.setAttribute('aria-label', 'Open navigation');
    }));
    document.addEventListener('click', e => {
      if (!primaryNav.contains(e.target) && !navToggle.contains(e.target)) {
        primaryNav.classList.remove('is-open'); navToggle.setAttribute('aria-expanded', 'false'); navToggle.setAttribute('aria-label', 'Open navigation');
      }
    });
  }

  // ───────────── start ─────────────
  async function start() {
    $('#grid').innerHTML = '<div class="skel"></div>'.repeat(6);
    stateBox('');
    const [lists, lib] = await Promise.all([loadLists(), loadLibrary().catch(() => null)]);
    S.categories = lists.categories; S.types = lists.types;
    if (!lib) {
      $('#grid').innerHTML = ''; $('#stats').innerHTML = '';
      stateBox('<div class="note-box"><h3>The library could not be loaded</h3><p>Please check your connection and try again.</p><button class="btn-ghost" type="button" id="retry">Try again</button></div>');
      const retry = $('#retry'); if (retry) retry.addEventListener('click', start);
      return;
    }
    $('#banner').hidden = !lib.stale;
    ingest(lib.data);
    const q0 = new URLSearchParams(location.search).get('q'); if (q0) { S.q = q0.slice(0, 100); $('#q').value = S.q; }               // the 404 page's search box
    if (location.pathname.replace(/\/+$/, '') === '/showcase') { S.browse = 'showcase'; S.showcasePage = pageFromUrl(); }
    else if (location.hash === '#combos') { S.browse = 'combos'; S.cpage = pageFromUrl(); }
    else S.page = pageFromUrl();
    renderAll();
    renderVideos();
    route();
  }
  start();
})();
