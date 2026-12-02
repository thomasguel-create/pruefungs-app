/* Eigene Bildschirmtastatur nach Vorbild der deutschen iPhone-Tastatur (QWERTZ).
   Keine Wortvorschläge, keine Autokorrektur, kein Diktieren, kein Einfügen.
   Nutzung: OSK.attach(inputOderTextarea, { mode: 'gap' | 'writing' }) */
(() => {
  'use strict';
  const PAGES = {
    // wie die deutsche iPhone-Tastatur im Hochformat (Umlaute dort nur per langem Drücken – im Englischen nicht nötig)
    abc: [
      ['q', 'w', 'e', 'r', 't', 'z', 'u', 'i', 'o', 'p'],
      ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
      ['#shift', 'y', 'x', 'c', 'v', 'b', 'n', 'm', '#back'],
      ['#123', "'", '#space', '.', '#enter']
    ],
    num: [
      ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
      ['-', '/', ':', ';', '(', ')', '€', '&', '@', '"'],
      ['#sym', '.', ',', '?', '!', "'", '#back'],
      ['#abc', '#space', '#enter']
    ],
    sym: [
      ['[', ']', '{', '}', '#', '%', '^', '*', '+', '='],
      ['_', '\\', '|', '~', '<', '>', '$', '£', '¥', '•'],
      ['#123', '.', ',', '?', '!', "'", '#back'],
      ['#abc', '#space', '#enter']
    ]
  };

  // Umlaute wie am iPhone: Taste gedrückt halten
  const VARIANTS = { a: 'ä', o: 'ö', u: 'ü', s: 'ß' };
  const LONG_MS = 400;
  let kb = null, target = null, mode = 'gap', page = 'abc', shift = 0; // shift: 0 aus, 1 einmal, 2 Feststelltaste
  let lastShiftTap = 0;
  const fields = new Set();

  function isTouch() {
    return (window.matchMedia && matchMedia('(pointer: coarse)').matches) || ('ontouchstart' in window && navigator.maxTouchPoints > 0);
  }
  function locked() { return document.body.classList.contains('locked'); }

  // ---------- Text bearbeiten ----------
  function fire(el) { el.dispatchEvent(new Event('input', { bubbles: true })); }
  function insert(text) {
    if (!target || locked()) return;
    const el = target, s = el.selectionStart ?? el.value.length, e = el.selectionEnd ?? s;
    const max = el.maxLength > 0 ? el.maxLength : Infinity;
    if (el.value.length - (e - s) + text.length > max) return;
    el.setRangeText(text, s, e, 'end');
    fire(el); keepVisible();
  }
  function backspace() {
    if (!target || locked()) return;
    const el = target, s = el.selectionStart ?? 0, e = el.selectionEnd ?? s;
    if (s !== e) el.setRangeText('', s, e, 'end');
    else if (s > 0) {
      // Emoji/Surrogat-Paare sauber löschen
      const cut = /[\uDC00-\uDFFF]/.test(el.value[s - 1]) && s > 1 ? 2 : 1;
      el.setRangeText('', s - cut, s, 'end');
    } else return;
    fire(el);
  }
  function moveCaret(d) {
    if (!target) return;
    const el = target, p = Math.max(0, Math.min(el.value.length, (el.selectionStart ?? 0) + d));
    el.setSelectionRange(p, p);
  }
  function kbTop() { return kb && !kb.classList.contains('hidden') ? kb.getBoundingClientRect().top : window.innerHeight; }
  // Feld (und möglichst die ganze Aufgabe darüber) oberhalb der Tastatur zeigen
  function reveal(el) {
    if (!el || !kb) return;
    document.body.style.setProperty('--oskh', Math.ceil(kb.getBoundingClientRect().height + 40) + 'px');
    const top = kbTop(), r = el.getBoundingClientRect();
    const box = (el.closest && el.closest('.item')) || el, br = box.getBoundingClientRect();
    if (el.tagName === 'TEXTAREA') {
      el.style.maxHeight = Math.max(120, top - 110) + 'px';   // Textfeld passt über die Tastatur
      const rr = el.getBoundingClientRect();
      if (rr.top < 50 || rr.bottom > top - 10) window.scrollBy(0, rr.top - 60);
      return;
    }
    let dy = 0;
    if (r.bottom > top - 12) dy = r.bottom - top + 24;            // Feld unter der Tastatur → hochschieben
    if (br.top - dy < 50 && br.height < top - 80) dy = br.top - 50; // Aufgabentext oben nicht abschneiden
    else if (r.top - dy < 50) dy = r.top - 60;
    if (Math.abs(dy) > 2) window.scrollBy(0, dy);
  }
  function keepVisible() {
    if (!target || !kb) return;
    if (target.tagName === 'TEXTAREA') {
      if (target.selectionEnd === target.value.length) target.scrollTop = target.scrollHeight; // beim Schreiben am Ende mitlaufen
      return;
    }
    const r = target.getBoundingClientRect(), top = kbTop();
    if (r.bottom > top - 8) window.scrollBy(0, r.bottom - top + 24);
  }

  // ---------- Tastatur aufbauen ----------
  function label(k) {
    if (k === '#shift') return shift === 2 ? '⇪' : '⇧';
    if (k === '#back') return '⌫';
    if (k === '#123') return '123';
    if (k === '#abc') return 'ABC';
    if (k === '#sym') return '#+=';
    if (k === '#space') return 'Leerzeichen';
    if (k === '#enter') return mode === 'writing' ? '⏎' : 'weiter';
    return shift && page === 'abc' ? k.toUpperCase() : k;
  }
  let renderedPage = null;
  function render() {
    if (!kb) return;
    if (renderedPage === page) { // nur Beschriftung anpassen (z. B. Umschalttaste) – schneller als neu bauen
      kb.querySelectorAll('.osk-key').forEach(b => {
        const k = b.dataset.k, l = label(k);
        if (b.textContent !== l) b.textContent = l;
        if (b.dataset.l !== undefined) b.dataset.l = l;
        if (k === '#shift') b.classList.toggle('on', !!shift);
      });
      return;
    }
    renderedPage = page;
    kb.dataset.page = page;
    const title = document.createElement('div');
    title.className = 'osk-title';
    title.textContent = 'Prüfungs-Tastatur';
    const hideBtn = document.createElement('div');
    hideBtn.className = 'osk-hide';
    hideBtn.textContent = 'ausblenden ▾';
    title.append(hideBtn);
    kb.replaceChildren(title);
    PAGES[page].forEach((row, ri) => {
      const r = document.createElement('div');
      r.className = 'osk-row osk-r' + ri;
      for (const k of row) {
        const b = document.createElement('div');
        b.className = 'osk-key' + (k[0] === '#' && k.length > 1 ? ' osk-fn osk-' + k.slice(1) : '');
        if (k === '#shift' && shift) b.classList.add('on');
        b.textContent = label(k);
        b.dataset.k = k;
        if (k[0] !== '#' || k.length === 1) b.dataset.l = label(k); // Vorschau über der Taste
        r.append(b);
      }
      kb.append(r);
    });
  }

  function build() {
    kb = document.createElement('div');
    kb.className = 'osk hidden';
    kb.setAttribute('aria-hidden', 'true');
    document.body.append(kb);
    // Fokus im Textfeld behalten
    ['mousedown', 'touchstart', 'pointerdown'].forEach(t => kb.addEventListener(t, e => e.preventDefault(), { passive: false }));
    // Jeder Finger wird einzeln verfolgt (schnelles Tippen mit zwei Daumen).
    // Zeichen werden sofort beim Antippen geschrieben; nur die Leertaste wartet aufs Loslassen
    // (gedrückt halten = Cursor verschieben).
    const touches = new Map();
    // Noch gedrückte Leertaste bzw. Umlaut-Taste zuerst schreiben, wenn schon der nächste Finger kommt
    function flushSpaces(exceptId) {
      for (const [id, t] of touches) {
        if (id === exceptId || t.done) continue;
        if (t.k === '#space' && !t.trackpad) { clearTimeout(t.holdT); t.done = true; press('#space', false); }
        else if (t.deferred) { clearTimeout(t.holdT); t.done = true; press(t.long ? VARIANTS[t.k] : t.k, false); }
      }
    }
    // Keine toten Stellen: jede Berührung zählt für die nächstgelegene Taste (wie am iPhone)
    function keyAt(x, y) {
      let best = null, bd = Infinity;
      for (const b of kb.querySelectorAll('.osk-key')) {
        const r = b.getBoundingClientRect();
        const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
        const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
        const d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = b; if (d === 0) break; }
      }
      return bd <= 40 * 40 ? best : null;
    }
    kb.addEventListener('pointerdown', e => {
      if (e.target.closest && e.target.closest('.osk-hide')) { const t = target; hide(); if (t) t.blur(); return; }
      if (e.target.closest && e.target.closest('.osk-title')) return;
      const b = keyAt(e.clientX, e.clientY); if (!b) return;
      const k = b.dataset.k;
      flushSpaces(e.pointerId); // noch gedrückte Leertaste zuerst schreiben
      const t = { b, k, x: e.clientX, acc: 0, trackpad: false, done: false, holdT: null, repT: null };
      touches.set(e.pointerId, t);
      b.classList.add('down');
      try { kb.setPointerCapture(e.pointerId); } catch (x) { }
      if (k === '#back') {
        backspace(); t.done = true;
        t.holdT = setTimeout(() => { t.repT = setInterval(backspace, 70); }, 450);
      } else if (k === '#space') {
        t.x0 = e.clientX;
        t.holdT = setTimeout(() => { if (!t.done) t.holdReady = true; }, 350);
      } else if (page === 'abc' && VARIANTS[k]) {
        // a/o/u/s: erst beim Loslassen schreiben; lange gedrückt = Umlaut
        t.deferred = true;
        t.holdT = setTimeout(() => {
          if (t.done) return;
          t.long = true;
          const v = VARIANTS[k];
          b.dataset.l = shift && v !== 'ß' ? v.toUpperCase() : v; // Vorschau zeigt den Umlaut
        }, LONG_MS);
      } else {
        press(k, false); t.done = true;
      }
    });
    kb.addEventListener('pointermove', e => {
      const t = touches.get(e.pointerId);
      if (!t) return;
      if (t.k === '#space' && t.holdReady && !t.trackpad && Math.abs(e.clientX - t.x0) > 12) { t.trackpad = true; t.x = e.clientX; t.b.classList.add('track'); }
      if (!t.trackpad) return;
      t.acc += e.clientX - t.x; t.x = e.clientX;
      while (Math.abs(t.acc) >= 10) { moveCaret(t.acc > 0 ? 1 : -1); t.acc -= t.acc > 0 ? 10 : -10; }
    });
    const end = e => {
      const t = touches.get(e.pointerId); if (!t) return;
      touches.delete(e.pointerId);
      clearTimeout(t.holdT); clearInterval(t.repT);
      t.b.classList.remove('down', 'track');
      if (e.type === 'pointercancel') return;
      if (t.k === '#space' && !t.trackpad && !t.done) press('#space', false);
      if (t.deferred && !t.done) { t.done = true; press(t.long ? VARIANTS[t.k] : t.k, false); }
      if (t.deferred && t.b.dataset.l !== undefined) t.b.dataset.l = label(t.k);
    };
    kb.addEventListener('pointerup', end);
    kb.addEventListener('pointercancel', end);
  }

  function press(k, wasTrackpad) {
    if (k === '#back') return; // wird direkt beim Drücken gelöscht
    if (k === '#shift') {
      const now = Date.now();
      if (shift === 2) shift = 0;
      else if (shift === 1 && now - lastShiftTap < 350) shift = 2;
      else shift = shift ? 0 : 1;
      lastShiftTap = now; render(); return;
    }
    if (k === '#123') { page = 'num'; render(); return; }
    if (k === '#abc') { page = 'abc'; render(); return; }
    if (k === '#sym') { page = 'sym'; render(); return; }
    if (k === '#space') {
      if (wasTrackpad) return;
      insert(' ');
      if (page !== 'abc') { page = 'abc'; render(); }
      return;
    }
    if (k === '#enter') {
      if (mode === 'writing') { insert('\n'); return; }
      nextField(); return;
    }
    // normales Zeichen
    let ch = k;
    if (page === 'abc' && shift && ch !== 'ß') ch = k.toUpperCase();
    insert(ch);
    if (page === 'abc' && shift === 1) { shift = 0; render(); }
    if (page !== 'abc' && ch === "'") { page = 'abc'; render(); } // wie am iPhone: nach Apostroph zurück zu Buchstaben
  }

  function nextField() {
    const list = [...fields].filter(f => document.body.contains(f) && f.dataset.oskMode === 'gap');
    list.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1);
    const i = list.indexOf(target);
    if (i >= 0 && i < list.length - 1) { list[i + 1].focus(); }
    else if (target) target.blur();
  }

  // ---------- Anzeigen / Verstecken ----------
  function show(el) {
    if (!kb) build();
    target = el; mode = el.dataset.oskMode || 'gap';
    page = el.dataset.oskPage || 'abc'; shift = 0; render();
    kb.classList.remove('hidden');
    document.body.classList.add('osk-open');
    requestAnimationFrame(() => setTimeout(() => reveal(el), 20));
  }
  function hide() {
    if (target && target.tagName === 'TEXTAREA') target.style.maxHeight = '';
    target = null;
    if (kb) kb.classList.add('hidden');
    document.body.classList.remove('osk-open');
  }

  function attach(el, opts) {
    if (!isTouch()) return false;
    el.dataset.oskMode = (opts && opts.mode) || 'gap';
    if (opts && opts.page) el.dataset.oskPage = opts.page; // z. B. 'num' für Zeilenangaben
    el.setAttribute('inputmode', 'none');     // System-Tastatur unterdrücken
    el.setAttribute('virtualkeyboardpolicy', 'manual');
    fields.add(el);
    el.addEventListener('focus', () => show(el));
    el.addEventListener('pointerdown', () => { if (document.activeElement === el && kb && kb.classList.contains('hidden')) show(el); });
    el.addEventListener('blur', () => setTimeout(() => { if (!fields.has(document.activeElement)) hide(); }, 60));
    return true;
  }

  window.OSK = { attach, isTouch, hide };
})();
