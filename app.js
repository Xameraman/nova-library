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
    set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or blocked: ignore */ } }
  };
  const PAGE = 60;
  const ROLE_LABEL = { required: 'Required', recommended: 'Recommended', optional: 'Optional' };

  const S = {
    packs: [], combos: [], byId: new Map(), req: {},
    categories: [], types: [],
    browse: 'all', type: 'all', q: '', sort: 'newest', limit: PAGE, showAllCats: false,
    openCombo: null, favs: new Set(store.get('nova_favs', [])), viewed: new Set(store.get('nova_viewed', [])), reported: new Set(store.get('nova_reported', []))
  };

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
  const hostLabel = url => {
    try { const h = new URL(url).hostname.replace(/^www\./, ''); if (/mcpedl\.com$/.test(h)) return 'MCPEDL'; if (/curseforge\.com$/.test(h)) return 'CURSEFORGE'; return h.toUpperCase().slice(0, 22); } catch { return ''; }
  };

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

  const haystack = p => [p.name, p.credits, p.description, catLabel(p.category), p.type].join(' ').toLowerCase();
  const matchesQuery = (text, q) => q.split(/\s+/).filter(Boolean).every(w => text.includes(w));

  function visiblePacks() {
    let list = S.packs;
    if (S.browse === 'packmakers') list = list.filter(hasSupport);
    else if (S.browse === 'favorites') list = list.filter(p => S.favs.has(p.id));
    else if (S.browse.startsWith('cat:')) { const v = S.browse.slice(4); list = list.filter(p => (p.category || 'Others') === v); }
    if (S.type !== 'all') list = list.filter(p => typeList(p).includes(S.type));
    const q = S.q.trim().toLowerCase();
    if (q) list = list.filter(p => matchesQuery(haystack(p), q));
    const by = {
      newest: (a, b) => String(b.date_added).localeCompare(String(a.date_added)) || b.id - a.id,
      oldest: (a, b) => String(a.date_added).localeCompare(String(b.date_added)) || a.id - b.id,
      views: (a, b) => b.views - a.views || b.id - a.id,
      az: (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    }[S.sort];
    return [...list].sort(by);
  }
  function visibleCombos() {
    const q = S.q.trim().toLowerCase();
    if (!q) return S.combos;
    return S.combos.filter(c => matchesQuery([c.title, c.creator, c.note, ...c.items.map(it => (S.byId.get(it.pack_id) || {}).name)].join(' ').toLowerCase(), q));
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
    const link = safeUrl(p.link);
    const download = n || !link
      ? `<button class="dl" type="button" data-act="open" data-id="${p.id}" data-get="1">${icon('download')}Download</button>`
      : `<a class="dl" href="${esc(link)}" target="_blank" rel="noopener noreferrer" data-act="dl" data-id="${p.id}">${icon('download')}Download</a>`;
    return `<article class="card" data-id="${p.id}">
      <div class="thumb shade" data-act="open" data-id="${p.id}">${previewHtml(p)}${badgesHtml(p)}${bookmarkBtn(p.id)}</div>
      <div class="cbody">
        <button class="ctitle" type="button" data-act="open" data-id="${p.id}">${esc(p.name)}</button>
        <div class="tags">${typeList(p).map(t => `<span class="tag t">${esc(t)}</span>`).join('')}<span class="tag">${esc(catLabel(p.category))}</span></div>
        <p class="desc">${esc(p.description)}</p>
        ${n ? `<div class="req">${icon('layers')}Requires ${n} other pack${n > 1 ? 's' : ''}</div>` : ''}
        <div class="meta"><span>${icon('user')}${esc(p.credits)}</span><span title="Views">${icon('eye')}<b data-views="${p.id}" style="font-weight:500">${p.views}</b></span></div>
        <div class="foot">${download}<button class="sq" type="button" data-act="share" data-id="${p.id}" aria-label="Copy link to this pack">${icon('link')}</button></div>
      </div></article>`;
  }

  // ───────────── rendering ─────────────
  function renderStats() {
    const cats = new Set(S.packs.map(p => p.category || 'Others')).size;
    const types = typeOrder().length;
    const upd = S.updated ? new Date(S.updated + 'T00:00:00') : null;
    const updTxt = upd && !isNaN(upd) ? upd.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
    $('#stats').innerHTML = `<span><b>${S.packs.length}</b> packs</span>${S.combos.length ? `<span><b>${S.combos.length}</b> combo${S.combos.length > 1 ? 's' : ''}</span>` : ''}<span><b>${cats}</b> categories</span><span><b>${types}</b> types</span>${updTxt ? `<span>Updated <b>${esc(updTxt)}</b></span>` : ''}`;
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
    $('#typeRow').hidden = S.browse === 'combos';
  }

  function stateBox(html) { $('#stateBox').innerHTML = html || ''; }

  function renderLibrary() {
    const list = visiblePacks();
    const shownList = list.slice(0, S.limit);
    $('#grid').innerHTML = shownList.map(cardHtml).join('');
    $('#more').hidden = list.length <= S.limit;
    $('#moreBtn').textContent = `Show more (${list.length - S.limit} left)`;
    if (!list.length) {
      const fav = S.browse === 'favorites';
      stateBox(`<div class="note-box"><h3>${fav ? 'No favorites yet' : 'No packs match'}</h3><p>${fav ? 'Tap the bookmark on any pack to save it here.' : 'Try a different word, or clear the filters.'}</p><button class="btn-ghost" type="button" data-act="clear">Clear filters</button></div>`);
    } else stateBox('');
  }

  function miniThumb(p) { return `<div>${previewHtml(p)}</div>`; }
  function renderCombos() {
    const list = visibleCombos();
    if (!list.length) {
      $('#cgrid').innerHTML = ''; $('#cpanel').hidden = true;
      stateBox(`<div class="note-box"><h3>${S.combos.length ? 'No combos match' : 'No combos yet'}</h3><p>${S.combos.length ? 'Try a different search.' : 'Combos are hand-picked sets of packs that work well together. They will show up here.'}</p></div>`);
      return;
    }
    stateBox('');
    if (!list.some(c => c.id === S.openCombo)) S.openCombo = list[0].id;
    $('#cgrid').innerHTML = list.map(c => {
      const packs = c.items.map(it => S.byId.get(it.pack_id)).filter(Boolean);
      const cover = safeUrl(c.image);
      return `<button type="button" class="combo" data-act="combo" data-id="${c.id}" aria-current="${c.id === S.openCombo}">
        <div class="thumb shade">${cover ? `<img src="${esc(cover)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-fb="layers">` : `<div class="fb">${icon('layers')}<em>No cover image</em></div>`}<div class="badges"><div class="bd gold">Combo</div></div></div>
        <div class="cmb"><div class="ctitle">${esc(c.title)}</div><div class="by">Showcase by <b>${esc(c.creator)}</b></div>
          <div class="row2"><div class="stack">${packs.slice(0, 4).map(miniThumb).join('')}${packs.length > 4 ? `<div class="more">+${packs.length - 4}</div>` : ''}</div><span class="cnt">${packs.length} PACK${packs.length > 1 ? 'S' : ''}</span><span class="open">${c.id === S.openCombo ? 'Viewing' : 'Open combo'} ${icon('arrow')}</span></div></div></button>`;
    }).join('');
    renderComboPanel(list.find(c => c.id === S.openCombo));
  }

  function renderComboPanel(c) {
    const panel = $('#cpanel');
    if (!c) { panel.hidden = true; return; }
    const cover = safeUrl(c.image), creatorLink = safeUrl(c.creator_link), video = safeUrl(c.video_link);
    const rows = c.items.map((it, i) => {
      const p = S.byId.get(it.pack_id); if (!p) return '';
      const link = safeUrl(p.link), n = needs(p).length;
      return `<div class="it"><div class="n">${String(i + 1).padStart(2, '0')}</div><div class="t" data-act="open" data-id="${p.id}">${previewHtml(p)}</div>
        <div><button class="nm" type="button" data-act="open" data-id="${p.id}">${esc(p.name)}</button><div class="cr">Packmaker ${esc(p.credits)}</div></div>
        <div class="rq">${it.role ? `<span class="${it.role === 'required' ? 'r' : ''}">${ROLE_LABEL[it.role] || ''}</span>` : ''}${n ? `<span class="r">Requires ${n}</span>` : ''}</div>
        ${link ? `<a class="dls" href="${esc(link)}" target="_blank" rel="noopener noreferrer" data-act="dl" data-id="${p.id}">${icon('download')}Download</a>` : `<span></span>`}</div>`;
    }).join('');
    panel.innerHTML = `<div class="ph"><div class="thumb">${cover ? `<img src="${esc(cover)}" alt="" decoding="async" referrerpolicy="no-referrer" data-fb="layers">` : `<div class="fb">${icon('layers')}<em>No cover image</em></div>`}</div>
      <div class="info"><div class="tags"><span class="cnt">COMBO</span><span class="tag">${c.items.length} pack${c.items.length > 1 ? 's' : ''}</span></div>
      <h2 class="mtitle">${esc(c.title)}</h2>
      <div class="by">Showcase by <b>${esc(c.creator)}</b> · each pack keeps its own packmaker credit</div>
      ${c.note ? `<p class="desc" style="display:block;-webkit-line-clamp:unset">${esc(c.note)}</p>` : ''}
      <div class="acts">${video ? `<a class="btn-ghost" href="${esc(video)}" target="_blank" rel="noopener noreferrer">${icon('play', 'f')}Watch showcase</a>` : ''}${creatorLink ? `<a class="btn-ghost" href="${esc(creatorLink)}" target="_blank" rel="noopener noreferrer">${icon('ext')}${esc(c.creator)}</a>` : ''}<button class="btn-ghost" type="button" data-act="sharecombo" data-id="${c.id}">${icon('link')}Copy link</button></div></div></div>
      <div class="items">${rows}</div>
      <div class="pnote">${icon('layers')}Each pack downloads separately from its own page. There is no combined ZIP.</div>`;
    panel.hidden = false;
  }

  function renderView() {
    const combos = S.browse === 'combos';
    $('#libraryView').hidden = combos; $('#combosView').hidden = !combos;
    if (combos) renderCombos(); else renderLibrary();
  }
  function renderAll() { renderStats(); renderFilters(); renderView(); }

  // ───────────── pack detail ─────────────
  let lastFocus = null;
  function modalHtml(p) {
    const reqs = needs(p).map(id => S.byId.get(id)).filter(Boolean);
    const link = safeUrl(p.link), arch = safeUrl(p.archive_link), support = safeUrl(p.support_link), video = safeUrl(p.video_link);
    const host = link ? hostLabel(link) : '';
    const dlArea = link
      ? `<a class="dlbig" href="${esc(link)}" target="_blank" rel="noopener noreferrer" data-act="dl" data-id="${p.id}">${icon('download')}Download<span class="host">${esc(host)}</span></a>
         ${(arch || support || video) ? `<div class="sec2">${arch ? `<a class="arch" href="${esc(arch)}" target="_blank" rel="noopener noreferrer">${icon('ext')}Download archive copy</a>` : ''}${support ? `<a class="arch" href="${esc(support)}" target="_blank" rel="noopener noreferrer">${icon('user')}Support the creator</a>` : ''}${video ? `<a class="arch" href="${esc(video)}" target="_blank" rel="noopener noreferrer">${icon('play', 'f')}Watch video</a>` : ''}</div>` : ''}
         <div class="sub"><span class="lk">${icon('ext')}Opens ${esc(host.toLowerCase())} in a new tab</span><button class="lk" type="button" data-act="report" data-id="${p.id}">${icon('flag')}<span>Report broken link</span></button></div>`
      : `<div class="note-box" style="margin:0;padding:18px">This pack has no working download link right now.</div>`;
    const step = reqs.length
      ? `<div class="step"><div class="sh"><span class="sn">1</span>Install these packs first<small>Required</small></div>
          ${reqs.map(r => `<button class="rp" type="button" data-act="openreq" data-id="${r.id}"><span class="rt">${previewHtml(r)}</span><span><div class="rn">${esc(r.name)}</div><div class="rc">by ${esc(r.credits)}</div></span><span class="go">View pack ${icon('arrow')}</span></button>`).join('')}</div>
         <div class="step"><div class="sh"><span class="sn c">2</span>Download ${esc(p.name)}</div>${dlArea}</div>`
      : `<div class="step"><div class="ok">${icon('check')}No other packs required</div>${dlArea}</div>`;
    return `<div class="thumb shade">${previewHtml(p, { eager: true })}${badgesHtml(p)}${bookmarkBtn(p.id)}</div>
      <button class="xbtn" type="button" data-act="close" aria-label="Close">${icon('x')}</button>
      <div class="mb"><h2 class="mtitle">${esc(p.name)}</h2>
        <div class="tags">${typeList(p).map(t => `<span class="tag t">${esc(t)}</span>`).join('')}<span class="tag">${esc(catLabel(p.category))}</span></div>
        <div class="by">${icon('user')}Creator <b>${esc(p.credits)}</b> · ${icon('eye')}<span data-views="${p.id}">${p.views}</span> views</div>
        <p class="desc">${esc(p.description)}</p>
        ${p.image && p.image_credit ? `<div class="credit-line">Image: ${esc(p.image_credit)}</div>` : ''}
        <div class="get"><div class="gh"><span>GET THIS PACK</span><span class="mono">${reqs.length ? `${reqs.length} REQUIRED` : 'STANDALONE'}</span></div>${step}</div>
      </div>`;
  }

  function showPack(id, { getPanel = false } = {}) {
    const p = S.byId.get(id);
    if (!p) { closeModal(true); return; }
    const modal = $('#modal'), back = $('#backdrop');
    if (back.hidden) lastFocus = document.activeElement;
    modal.innerHTML = modalHtml(p);
    back.hidden = false; document.body.style.overflow = 'hidden';
    back.scrollTop = 0;
    $('.xbtn', modal).focus({ preventScroll: true });
    if (getPanel) $('.get', modal).scrollIntoView({ block: 'center' });
    recordView(p.id);
  }
  function closeModal(silent) {
    const back = $('#backdrop');
    if (back.hidden) return;
    back.hidden = true; document.body.style.overflow = '';
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus({ preventScroll: true }); } catch { /* element gone */ } }
    if (!silent && /^#pack-/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search);
  }
  function goPack(id, opts) { history.pushState({ nova: 1, get: opts && opts.getPanel ? 1 : 0 }, '', '#pack-' + id); route(); }
  function requestClose() { if (history.state && history.state.nova) history.back(); else closeModal(); }

  function route() {
    const h = location.hash;
    let m;
    if ((m = h.match(/^#pack-(\d+)$/))) {
      if (S.byId.has(Number(m[1]))) showPack(Number(m[1]), { getPanel: Boolean(history.state && history.state.get) }); else closeModal(true);
    } else {
      closeModal(true);
      if ((m = h.match(/^#combo-(\d+)$/))) { S.browse = 'combos'; S.openCombo = Number(m[1]); renderAll(); const el = $('#cpanel'); if (el && !el.hidden) el.scrollIntoView({ block: 'start' }); }
      else if (h === '#combos' && S.browse !== 'combos') { S.browse = 'combos'; renderAll(); }
    }
  }

  // ───────────── actions ─────────────
  let toastTimer;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2600); }

  function recordView(id) {
    const p = S.byId.get(id); if (!p || S.viewed.has(id)) return;
    S.viewed.add(id); store.set('nova_viewed', [...S.viewed]);
    p.views += 1;
    document.querySelectorAll(`[data-views="${id}"]`).forEach(el => { el.textContent = p.views; });
    try { fetch('/api/view', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }), keepalive: true }).catch(() => {}); } catch { /* counting is best effort */ }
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

  let armed = null;
  async function reportBroken(btn, id) {
    if (S.reported.has(id)) { toast('You already reported this pack. Thank you!'); return; }
    if (armed !== btn) {
      armed = btn; btn.querySelector('span').textContent = 'Tap again to confirm';
      setTimeout(() => { if (armed === btn) { armed = null; const s = btn.querySelector('span'); if (s) s.textContent = 'Report broken link'; } }, 4000);
      return;
    }
    armed = null;
    try {
      const r = await fetch('/api/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
      const d = await r.json();
      if (!r.ok || !d.ok) throw new Error('report failed');
      S.reported.add(id); store.set('nova_reported', [...S.reported]);
      btn.querySelector('span').textContent = 'Reported — thank you';
      toast('Thanks! Staff have been notified.');
    } catch { btn.querySelector('span').textContent = 'Report broken link'; toast('Could not send the report. Please try again later.'); }
  }

  function clearFilters() { S.browse = 'all'; S.type = 'all'; S.q = ''; $('#q').value = ''; S.limit = PAGE; renderAll(); }

  // ───────────── events ─────────────
  document.addEventListener('click', e => {
    const t = e.target.closest('[data-act],[data-browse],[data-type]');
    if (!t) { if (e.target === $('#backdrop')) requestClose(); return; }
    if (t.dataset.browse) { S.browse = t.dataset.browse; S.limit = PAGE; if (S.browse === 'combos') history.replaceState(null, '', '#combos'); else if (/^#combo/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search); renderAll(); return; }
    if (t.dataset.type) { S.type = t.dataset.type; S.limit = PAGE; renderAll(); return; }
    const id = Number(t.dataset.id);
    switch (t.dataset.act) {
      case 'open': case 'openreq': goPack(id, { getPanel: Boolean(t.dataset.get) }); break;
      case 'fav': e.stopPropagation(); toggleFav(id); break;
      case 'dl': recordView(id); break;                          // the link itself opens in a new tab
      case 'share': copyText(`${location.origin}/#pack-${id}`, 'Link copied'); break;
      case 'sharecombo': copyText(`${location.origin}/#combo-${id}`, 'Link copied'); break;
      case 'report': reportBroken(t, id); break;
      case 'close': requestClose(); break;
      case 'combo': S.openCombo = id; history.replaceState(null, '', '#combo-' + id); renderCombos(); $('#cpanel').scrollIntoView({ behavior: 'smooth', block: 'start' }); break;
      case 'morecats': S.showAllCats = !S.showAllCats; renderFilters(); break;
      case 'clear': clearFilters(); break;
      default: break;
    }
  });
  $('#moreBtn').addEventListener('click', () => { S.limit += PAGE; renderLibrary(); });
  $('#sort').addEventListener('change', e => { S.sort = e.target.value; renderView(); });
  $('#favBtn').addEventListener('click', () => { S.browse = S.browse === 'favorites' ? 'all' : 'favorites'; S.limit = PAGE; renderAll(); });
  let debounce;
  $('#q').addEventListener('input', e => { clearTimeout(debounce); debounce = setTimeout(() => { S.q = e.target.value; S.limit = PAGE; renderView(); }, 120); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !$('#backdrop').hidden) { requestClose(); return; }
    if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '') && $('#backdrop').hidden) { e.preventDefault(); $('#q').focus(); }
  });
  window.addEventListener('popstate', route);
  window.addEventListener('hashchange', route);
  const closeChatBtn = $('#nova-close-chat');
  if (closeChatBtn) closeChatBtn.addEventListener('click', () => { if (window.closeChat) window.closeChat(); });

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
    renderAll();
    route();
  }
  start();
})();
