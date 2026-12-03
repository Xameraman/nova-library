/* NOVA assistant chat widget.
 * Carried over unchanged from the previous site (it talks to the existing AI backend through the /api/nova/* rewrites and
 * /api/verify-turnstile). Only two things were changed: the launcher no longer swaps an emoji (CSS handles it), and pack views
 * are no longer sent through the AI backend (the site now uses /api/view). Markup + styles for it live in index.html / style.css. */
// ========== AI CHAT WIDGET ==========
(function() {
  const API_BASE = '/api/nova';
  const SESSION_URL = API_BASE + '/session';
  const API_URL = API_BASE + '/chat';
  const STATUS_URL = API_BASE + '/status';
  const SOURCE = 'INDEX.txt';

  let csrfToken = '';
  // Safe default: while the session is loading, require verification so the
  // chat cannot be sent before the security state is known. The server remains authoritative.
  let captchaRequired = true;
  let captchaVerified = false;
  let turnstileWidgetId = null;
  const TURNSTILE_SITE_KEY = '0x4AAAAAADQ644b2jjSd7BsB';
  let captchaToken = null;
  let verificationProof = null;
  let sessionPromise = null;
  let sessionReady = false;
  let sessionExpiresAt = 0;
  let sessionDataCache = null;

  async function ensureWebSession(force = false) {
    const nowMs = Date.now();
    if (!force && sessionReady && sessionDataCache && nowMs < sessionExpiresAt - 30000) {
      return sessionDataCache;
    }
    if (sessionPromise && !force) return sessionPromise;

    sessionPromise = (async () => {
      const res = await fetch(SESSION_URL, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.csrf_token) throw new Error(`Web session failed (${res.status})`);

      csrfToken = String(data.csrf_token);
      captchaRequired = Boolean(data.turnstile_required);
      const serverVerified = Boolean(data.captcha_verified);
      // If a fresh Turnstile token exists, keep the local verified state until
      // that one-time token is submitted. Otherwise trust the server's state.
      captchaVerified = !captchaRequired || serverVerified || Boolean(verificationProof);
      if (serverVerified) { captchaToken = null; verificationProof = null; }

      sessionDataCache = data;
      sessionReady = true;
      sessionExpiresAt = Date.now() + Math.max(60000, Number(data.expires_in || 3600) * 1000);
      updateCaptchaState();
      return data;
    })().catch(err => {
      sessionReady = false;
      sessionDataCache = null;
      sessionExpiresAt = 0;
      if (footer && isOpen) footer.textContent = '⚠️ NOVA connection unavailable. Verification can still load.';
      throw err;
    }).finally(() => { sessionPromise = null; });
    return sessionPromise;
  }
  function markSessionVerified() {
    captchaVerified = true;
    if (sessionDataCache) sessionDataCache.captcha_verified = true;
  }
  function webHeaders() {
    const headers = { 'Content-Type': 'application/json' };
    if (csrfToken) headers['X-NOVA-CSRF'] = csrfToken;
    return headers;
  }

  function renderTurnstileIfNeeded() {
    const mount = document.getElementById('nova-turnstile');
    if (!captchaRequired || captchaVerified || turnstileWidgetId !== null || !mount) return;
    if (!window.turnstile || typeof window.turnstile.render !== 'function') return;
    try {
      turnstileWidgetId = window.turnstile.render(mount, {
        sitekey: TURNSTILE_SITE_KEY,
        action: 'nova_chat',
        theme: 'dark',
        size: 'flexible',
        callback: window.onCaptchaSuccess,
        'expired-callback': window.onCaptchaExpired,
        'error-callback': window.onCaptchaError
      });
    } catch (e) {
      console.error('[NOVA Turnstile]', e);
    }
  }
  window.onTurnstileLoaded = renderTurnstileIfNeeded;

  // ── WR2: the ONLY code that may focus #nova-input ─────────────────────────
  // focusChatInput(reason) replaces the two raw input.focus() calls (after the
  // Turnstile proof exchange and after every reply/error). The decision is a
  // pure function of four facts, so it can be unit tested: it focuses ONLY
  // when the chat panel is open, the input is not disabled, the page is
  // visible, and no other editable element or control holds focus (the active
  // element is the body, the chat input itself, or part of the chat UI).
  // Otherwise it does nothing and never queues a retry (CF-1..CF-6).
  const chatFocusDecision = ({ isOpen, inputDisabled, pageVisible, activeIsForeign }) =>
    isOpen && !inputDisabled && pageVisible && !activeIsForeign;
  const chatUiOwnsFocus = el => {
    if (!el || el === document.body) return true;
    if (panel && (panel === el || panel.contains(el))) return true;
    return !!(btn && (btn === el || (btn.contains && btn.contains(el))));
  };
  window.novaChatFocusDecision = chatFocusDecision;   // exposed for the static checks/tests
  function focusChatInput(reason) {
    if (!input) return;
    const active = document.activeElement;
    const tag = active && active.tagName;
    const activeIsForeign = !!(active && (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'A' || active.isContentEditable) && !chatUiOwnsFocus(active));
    const decide = chatFocusDecision({
      isOpen,
      inputDisabled: input.disabled === true,
      pageVisible: document.visibilityState === 'visible',
      activeIsForeign
    });
    if (decide) input.focus();
  }

  window.onCaptchaSuccess = async function(cfToken) {
    captchaToken = cfToken;
    // The raw Cloudflare token isn't sent to the backend directly anymore --
    // it's exchanged here for a short-lived signed proof via the Vercel
    // bridge function, which is the thing that actually talks to Cloudflare
    // (this Space's own connection to Cloudflare was unreliable).
    try {
      const res = await fetch('/api/verify-turnstile', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: cfToken, csrf_token: csrfToken || '' })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.proof) throw new Error('bridge_exchange_failed');
      verificationProof = data.proof;
      captchaVerified = true;
      updateCaptchaState();
      focusChatInput('turnstile-success');
    } catch (e) {
      console.error('[NOVA Turnstile] proof exchange failed', e);
      captchaToken = null;
      verificationProof = null;
      captchaVerified = false;
      updateCaptchaState();
      if (footer) footer.textContent = '⚠️ Verification could not be completed. Please try again.';
      resetTurnstileWidget();
    }
  };
  window.onCaptchaExpired = async function() {
    // The rendered widget's own token expired (Cloudflare's short client-side
    // clock, ~5 min) -- that does NOT mean the backend needs re-verification:
    // the server trusts an already-verified session for a full hour
    // (NOVA_WEB_TURNSTILE_TTL). Re-check with the server before yanking an
    // already-verified visitor back into the challenge mid-conversation.
    captchaToken = null;
    verificationProof = null;
    try {
      const session = await ensureWebSession(true);
      captchaVerified = !captchaRequired || Boolean(session && session.captcha_verified);
    } catch (e) {
      captchaVerified = false;
    }
    updateCaptchaState();
    if (!captchaVerified) resetTurnstileWidget();
  };
  window.onCaptchaError = async function() {
    captchaToken = null;
    verificationProof = null;
    try {
      const session = await ensureWebSession(true);
      captchaVerified = !captchaRequired || Boolean(session && session.captcha_verified);
    } catch (e) {
      captchaVerified = false;
    }
    updateCaptchaState();
    if (!captchaVerified && footer) footer.textContent = '⚠️ Human verification could not load. Please try again.';
  };

  // Resets the rendered Cloudflare Turnstile widget so the user can verify
  // again (after an expired token or a failed/rejected verification). This was previously called but never defined,
  // which threw a ReferenceError and left the chat stuck with no way to
  // re-trigger verification without a full page reload.
  function resetTurnstileWidget() {
    if (turnstileWidgetId !== null && window.turnstile && typeof window.turnstile.reset === 'function') {
      try { window.turnstile.reset(turnstileWidgetId); } catch (e) { console.error('[NOVA Turnstile] reset failed', e); }
    }
    updateCaptchaState();
  }

  const BAD_WORDS = ["fuck","f*ck","fck","fuk","fuq","fvck","shit","sh1t","sh*t","sht","bitch","b*tch","btch","biatch","bastard","cunt","c*nt","dick","d*ck","cock","c*ck","pussy","p*ssy","piss","p*ss","whore","wh*re","slut","sl*t","retard","retarded","i will kill","i'll kill","gonna kill","i hate you","hate you","shut up","stfu","go die","kys","kill yourself","you suck","sucks ass","useless bot","stupid bot","dumb bot","garbage bot","trash bot","worst bot","useless ai","stupid ai","dumb ai","this is trash","this is garbage","you're trash","you're garbage","you're useless","you're stupid","you're dumb","you're an idiot","you are trash","you are garbage","you are useless","you are stupid","you are dumb","you are an idiot","nsfw","porn","pornography","xxx","nude","naked","hentai","lewd","explicit","erotic","onlyfans","fetish","gore","self harm","self-harm","suicide method","how to kill","how to make bomb"];
  const MULTI_WORD_BAD = BAD_WORDS.filter(w => w.includes(" "));
  const SINGLE_BAD = BAD_WORDS.filter(w => !w.includes(" "));
  function isBadMessage(text) { const l = text.toLowerCase(); for (const p of MULTI_WORD_BAD) if (l.includes(p)) return true; const t = new Set(l.match(/[a-z0-9*]+/g) || []); const c = new Set(l.replace(/\s+/g, '').match(/[a-z0-9*]+/g) || []); for (const w of SINGLE_BAD) if (t.has(w) || c.has(w)) return true; return false; }

  const REPEAT_WINDOW = 5, REPEAT_LOCK_AT = 3, SHORT_LOCK_AT = 2, REPEAT_TIME_WIN = 60000;
  let msgHistory = [], shortWarnShown = false;
  function normMsg(t) { return t.toLowerCase().trim().replace(/\s+/g, ' '); }
  function simil(a, b) { if (!a || !b) return 0; const L = Math.max(a.length, b.length), S = Math.min(a.length, b.length); if (!L) return 1; let m = 0; for (let i = 0; i < S; i++) if (a[i] === b[i]) m++; return m / L; }
  function checkRepetitive(text) { const n = normMsg(text), now = Date.now(); msgHistory = msgHistory.filter(e => now - e.t <= REPEAT_TIME_WIN); if (n.length <= 2) { const sc = msgHistory.filter(e => e.m === n).length; if (sc >= SHORT_LOCK_AT) return { lock: true, reason: 'short' }; if (!shortWarnShown) { shortWarnShown = true; return { lock: false, warn: true }; } } const ec = msgHistory.filter(e => e.m === n).length; if (ec >= REPEAT_LOCK_AT - 1) return { lock: true, reason: 'exact' }; const sc = msgHistory.filter(e => simil(n, e.m) >= 0.85 && n !== e.m).length; if (sc >= 2) return { lock: true, reason: 'similar' }; msgHistory.push({ m: n, t: Date.now() }); if (msgHistory.length > REPEAT_WINDOW) msgHistory = msgHistory.slice(-REPEAT_WINDOW); return { lock: false }; }

  let history = [], isOpen = false, isLoading = false, chatLocked = false, countdownInt = null;
  const btn = document.getElementById('nova-widget-btn'), panel = document.getElementById('nova-widget-panel'), msgs = document.getElementById('nova-messages'), input = document.getElementById('nova-input'), sendBtn = document.getElementById('nova-send'), footer = document.getElementById('nova-footer-note');

  function updateCaptchaState() {
    const cw = document.getElementById('nova-captcha-wrap'), ir = document.getElementById('nova-input-row');
    if (!captchaRequired || captchaVerified) {
      if (cw) cw.style.display = 'none';
      if (ir) ir.style.display = 'flex';
      if (footer) footer.textContent = 'NOVA AI • Powered by NOVA Official';
    } else {
      if (cw) cw.style.display = 'block';
      if (ir) ir.style.display = 'none';
      if (footer) footer.textContent = '🔒 Verify to start chatting';
      requestAnimationFrame(renderTurnstileIfNeeded);
    }
  }
  let slowBanner = null;
  function showSlowBanner(s) { if (slowBanner) return; slowBanner = document.createElement('div'); slowBanner.style.cssText = 'background:rgba(251,191,36,0.12);border-bottom:1px solid rgba(251,191,36,0.3);color:#fbbf24;font-size:11px;font-weight:700;text-align:center;padding:6px 10px;flex-shrink:0;'; slowBanner.textContent = `🛡️ High load detected — slow mode active (${s}s)`; panel.insertBefore(slowBanner, msgs); }
  function hideSlowBanner() { if (slowBanner) { slowBanner.remove(); slowBanner = null; } }

  function startCountdown(s) { clearInterval(countdownInt); let r = s; function tick() { if (r <= 0) { clearInterval(countdownInt); checkStatusOnLoad(); return; } const m = Math.floor(r / 60), sec = r % 60; if (footer) footer.textContent = m > 0 ? `⏳ Locked ${m}m ${sec}s` : `⏳ Locked ${sec}s`; r--; } tick(); countdownInt = setInterval(tick, 1000); }
  function lockChat(msg, unlockIn) { clearInterval(countdownInt); chatLocked = true; input.disabled = true; sendBtn.disabled = true; input.placeholder = '⛔ Locked. Wait for timer.'; addMessage('bot', msg); if (unlockIn > 0) startCountdown(unlockIn); else if (footer) footer.textContent = '⚠️ Locked · Refresh to unlock'; }
  function unlockChat() { clearInterval(countdownInt); chatLocked = false; input.disabled = false; sendBtn.disabled = false; input.placeholder = 'Ask me anything...'; hideSlowBanner(); if (footer) footer.textContent = 'NOVA AI • Powered by NOVA Official'; addMessage('bot', '✅ Lock lifted! You can send messages again. Please keep it respectful. 😊'); }

  async function checkStatusOnLoad(opened = false) {
    try {
      const session = await ensureWebSession(false);
      if (typeof session.turnstile_required === 'boolean') captchaRequired = session.turnstile_required;
      if (typeof session.captcha_verified === 'boolean') {
        captchaVerified = !captchaRequired || session.captcha_verified || Boolean(verificationProof);
        if (session.captcha_verified) { captchaToken = null; verificationProof = null; }
      }
      updateCaptchaState();
      const res = await fetch(STATUS_URL, { credentials: 'include', cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (data.slow_mode && data.slow_until > 0) showSlowBanner(data.slow_until); else hideSlowBanner();
      if (data.locked && data.unlock_in > 0) {
        chatLocked = true; input.disabled = true; sendBtn.disabled = true; input.placeholder = '⛔ Locked. Wait for timer.'; startCountdown(data.unlock_in);
        if (isOpen && opened) addMessage('bot', `⛔ You are still locked — ${data.unlock_in}s remaining. Refreshing won't bypass this.`);
      } else if (chatLocked && !data.locked) unlockChat();
    } catch (e) {
      if (isOpen && footer) footer.textContent = '⚠️ NOVA connection unavailable. Verification can still load.';
      if (isOpen) { updateCaptchaState(); renderTurnstileIfNeeded(); }
    }
  }

  updateCaptchaState();
  ensureWebSession(false).then(() => { updateCaptchaState(); renderTurnstileIfNeeded(); }).catch(() => { updateCaptchaState(); renderTurnstileIfNeeded(); });

  btn.addEventListener('click', async () => {
    isOpen = !isOpen; panel.classList.toggle('nova-open', isOpen); btn.classList.toggle('is-open', isOpen);
    if (isOpen) {
      scrollToBottom();
      updateCaptchaState();
      const hadChattedBefore = history.length > 0;
      try { await ensureWebSession(false); } catch {}
      updateCaptchaState();
      checkStatusOnLoad(true);
      // If someone who already successfully sent a message this session is
      // suddenly being asked to verify again, that's not the normal
      // first-time flow -- it means something about the session desynced.
      // A full page refresh reliably clears it (confirmed), so say so
      // directly instead of leaving them stuck on a widget that shouldn't
      // be there.
      if (hadChattedBefore && captchaRequired && !captchaVerified) {
        // The widget's own token can desync from the server's longer verified
        // window (NOVA_WEB_TURNSTILE_TTL). Force a fresh server check first --
        // this is what was previously only happening on a full page reload.
        try {
          const session = await ensureWebSession(true);
          captchaVerified = !captchaRequired || Boolean(session && session.captcha_verified);
          updateCaptchaState();
        } catch (e) { /* fall through to the message below */ }
        if (captchaRequired && !captchaVerified) {
          addMessage('bot', "👋 Looks like your verification needs a refresh. Please reload the page — you won't lose this conversation.");
        }
      }
    }
  });
  input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 80) + 'px'; });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); } });
  sendBtn.addEventListener('click', sendMessage);

  async function sendMessage() {
    if (chatLocked) return;
    if (captchaRequired && !captchaVerified) { updateCaptchaState(); return; }
    const text = input.value.trim();
    if (!text || isLoading) return;
    if (text.length > 600) { lockChat('⛔ <strong>Chat locked</strong> — message too long. Keep under 600 chars.', 15); return; }
    if (isBadMessage(text)) { lockChat('⛔ <strong>Chat locked</strong> — swearing, NSFW, and rude behavior are not allowed.', 15); return; }
    const rep = checkRepetitive(text);
    if (rep.warn) { addMessage('bot', '💡 Please ask a proper question! Very short messages may be limited. 😊'); input.value = ''; input.style.height = 'auto'; return; }
    if (rep.lock) { lockChat(rep.reason === 'short' ? '⛔ <strong>Chat locked</strong> — please type real questions.' : '⛔ <strong>Chat locked</strong> — stop repeating the same message.', 15); return; }

    addMessage('user', text); history.push({ role: 'user', content: text }); input.value = ''; input.style.height = 'auto';
    const typing = addTyping(); setLoading(true);
    try {
      await ensureWebSession(false);
      const idem = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + '-' + Math.random().toString(36).slice(2);
      let headers = webHeaders(); headers['X-Idempotency-Key'] = idem;
      let res = await fetch(API_URL, { method: 'POST', credentials: 'include', headers, body: JSON.stringify({ message: text, history: history.slice(0, -1), source: SOURCE, verification_proof: verificationProof || '' }) });
      let data = await res.json().catch(() => ({}));
      const detail = String(data.detail || '');
      if (!res.ok && (res.status === 401 || (res.status === 403 && /csrf|session/i.test(detail)))) {
        await ensureWebSession(true);
        headers = webHeaders(); headers['X-Idempotency-Key'] = idem;
        res = await fetch(API_URL, { method: 'POST', credentials: 'include', headers, body: JSON.stringify({ message: text, history: history.slice(0, -1), source: SOURCE, verification_proof: verificationProof || '' }) });
        data = await res.json().catch(() => ({}));
      }
      if (!res.ok) {
        const msg = String(data.detail || '');
        if (res.status === 400 && /verification required|verification expired/i.test(msg)) { captchaRequired = true; captchaVerified = false; if (sessionDataCache) sessionDataCache.captcha_verified = false; captchaToken = null; verificationProof = null; resetTurnstileWidget(); throw new Error('Verification required'); }
        if (res.status === 403 && /verification failed|invalid verification/i.test(msg)) { captchaRequired = true; captchaVerified = false; if (sessionDataCache) sessionDataCache.captcha_verified = false; captchaToken = null; verificationProof = null; resetTurnstileWidget(); addMessage('bot', '⛔ Human verification failed. Please verify again.'); setLoading(false); return; }
        if (res.status === 503 && /verification service|verification.*configured/i.test(msg)) { captchaRequired = true; captchaVerified = false; if (sessionDataCache) sessionDataCache.captcha_verified = false; captchaToken = null; verificationProof = null; resetTurnstileWidget(); addMessage('bot', '⚠️ The verification service is temporarily unavailable. Please try again in a moment.'); setLoading(false); return; }
        throw new Error(`HTTP ${res.status}`);
      }
      if (data.locked) { typing.remove(); lockChat(data.response || '⛔ You have been locked. Please wait.', data.unlock_in || 15); setLoading(false); return; }
      if (data.slow_mode) { typing.remove(); showSlowBanner(data.unlock_in || 60); addMessage('bot', data.response || '🛡️ NOVA is under high load. Please wait.'); setLoading(false); return; }
      if (data.spam) { typing.remove(); lockChat(data.response || '⛔ Chat locked. Refresh to unlock.', 0); setLoading(false); return; }
      if (data.rate_limited) { typing.remove(); addMessage('bot', data.response || '⏳ Please wait a moment before sending another message.'); setLoading(false); return; }
      const reply = data.response || 'Sorry, no response. Please try again.';
      history.push({ role: 'assistant', content: reply }); typing.remove(); addMessage('bot', reply);
      // The server accepted the proof and now holds this session as verified. The cached
      // session snapshot predates that (captcha_verified:false); left as-is it made the next
      // close/reopen re-show the verification embed. Sync it before dropping the proof.
      markSessionVerified();
      captchaToken = null;
      verificationProof = null;
      updateCaptchaState();
    } catch (err) { typing.remove(); addMessage('bot', err.message === 'Verification required' ? '🔒 Please complete the human verification to continue.' : '⚠️ Something went wrong. Please try again in a moment.'); console.error('[NOVA Widget]', err); }
    finally { setLoading(false); focusChatInput('reply-finished'); }   // WR2: guarded — never steals focus from another field or a closed chat
  }

  function repairMojibake(value) {
    const text = String(value ?? '');
    // Repair common UTF-8 bytes decoded as Latin-1/Windows-1252.
    if (!/[\u00C3\u00C2\u00E2\u00F0]/.test(text) || typeof TextDecoder === 'undefined') return text;
    const cp1252 = { '€':0x80,'‚':0x82,'ƒ':0x83,'„':0x84,'…':0x85,'†':0x86,'‡':0x87,'ˆ':0x88,'‰':0x89,'Š':0x8A,'‹':0x8B,'Œ':0x8C,'Ž':0x8E,'‘':0x91,'’':0x92,'“':0x93,'”':0x94,'•':0x95,'–':0x96,'—':0x97,'˜':0x98,'™':0x99,'š':0x9A,'›':0x9B,'œ':0x9C,'ž':0x9E,'Ÿ':0x9F };
    try {
      const codes = [];
      for (const ch of text) { const code = ch.charCodeAt(0); const b = code <= 0xFF ? code : cp1252[ch]; if (b === undefined) return text; codes.push(b); }
      const repaired = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(codes));
      return repaired.includes('�') ? text : repaired;
    } catch { return text; }
  }
  function addMessage(role, text) { const div = document.createElement('div'); div.className = `nova-msg ${role}`; const safeText = repairMojibake(text); div.innerHTML = safeText.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>').replace(/\*(.*?)\*/g, '<em>$1</em>').replace(/`(.*?)`/g, '<code>$1</code>').replace(/\n/g, '<br>'); msgs.appendChild(div); scrollToBottom(); return div; }
  function addTyping() { const div = document.createElement('div'); div.className = 'nova-typing'; div.innerHTML = '<div class="nova-dot"></div><div class="nova-dot"></div><div class="nova-dot"></div>'; msgs.appendChild(div); scrollToBottom(); return div; }
  function scrollToBottom() { msgs.scrollTop = msgs.scrollHeight; }
  function setLoading(s) { isLoading = s; input.disabled = s; sendBtn.disabled = s; }
  window.closeChat = function() { isOpen = false; panel.classList.remove('nova-open'); btn.classList.remove('is-open'); };

  const novaUpdateOverlayState = () => {
    const openOverlay = document.querySelector('.overlay.open');
    if (btn) btn.style.display = openOverlay ? 'none' : '';
    if (openOverlay && isOpen) window.closeChat();
  };
  const novaOverlayObserver = new MutationObserver(novaUpdateOverlayState);
  document.querySelectorAll('.overlay').forEach(el => novaOverlayObserver.observe(el, { attributes: true, attributeFilter: ['class'] }));
  novaUpdateOverlayState();

  // Resolves the server's verdict {ok, recorded, deduped, view_count}, or null when the request did not succeed
  // (network error, HTTP error, unreadable reply). Callers must treat null as "NOT counted".
  
})();
