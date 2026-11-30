/* Eigene Bildschirmtastatur nach Vorbild der deutschen iPhone-Tastatur (QWERTZ).
   Keine Wortvorschläge, keine Autokorrektur, kein Diktieren, kein Einfügen.
   Nutzung: OSK.attach(inputOderTextarea, { mode: 'gap' | 'writing' }) */
(() => {
  'use strict';
  const PAGES = {
    abc: [
      ['q', 'w', 'e', 'r', 't', 'z', 'u', 'i', 'o', 'p', 'ü'],
      ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', 'ö', 'ä'],
      ['#shift', 'y', 'x', 'c', 'v', 'b', 'n', 'm', '#back'],
      ['#123', '#space', '#enter']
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
  function keepVisible() {
    if (!target || !kb) return;
    const r = target.getBoundingClientRect(), top = kb.getBoundingClientRect().top;
    if (r.bottom > top - 8 && target.tagName !== 'TEXTAREA') window.scrollBy(0, r.bottom - top + 24);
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
  function render() {
    if (!kb) return;
    const title = document.createElement('div');
    title.className = 'osk-title';
    title.textContent = 'Prüfungs-Tastatur';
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
    let active = null, startX = 0, trackpad = false, holdT = null, repT = null, acc = 0;
    kb.addEventListener('pointerdown', e => {
      const b = e.target.closest('.osk-key'); if (!b) return;
      active = b; b.classList.add('down'); startX = e.clientX; trackpad = false; acc = 0;
      try { kb.setPointerCapture(e.pointerId); } catch (x) { }
      const k = b.dataset.k;
      if (k === '#back') {
        backspace();
        holdT = setTimeout(() => { repT = setInterval(backspace, 70); }, 450);
      } else if (k === '#space') {
        holdT = setTimeout(() => { trackpad = true; b.classList.add('track'); }, 350);
      }
    });
    kb.addEventListener('pointermove', e => {
      if (!active || !trackpad) return;
      acc += e.clientX - startX; startX = e.clientX;
      while (Math.abs(acc) >= 10) { moveCaret(acc > 0 ? 1 : -1); acc -= acc > 0 ? 10 : -10; }
    });
    const end = e => {
      clearTimeout(holdT); clearInterval(repT);
      if (!active) return;
      const b = active, k = b.dataset.k; active = null;
      b.classList.remove('down', 'track');
      if (e.type === 'pointercancel') return;
      press(k, trackpad);
      trackpad = false;
    };
    kb.addEventListener('pointerup', end);
    kb.addEventListener('pointercancel', end);
  }

  function press(k, wasTrackpad) {
    if (k === '#back') return; // schon beim Drücken gelöscht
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
    if (page === 'abc' && shift) ch = k.toUpperCase();
    insert(ch);
    if (page === 'abc' && shift === 1) { shift = 0; render(); }
    if (page !== 'abc' && ch === "'") { page = 'abc'; render(); } // wie am iPhone: nach Apostroph zurück zu Buchstaben
  }

  function nextField() {
    const list = [...fields].filter(f => document.body.contains(f) && f.dataset.oskMode === 'gap');
    list.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1);
    const i = list.indexOf(target);
    if (i >= 0 && i < list.length - 1) { list[i + 1].focus(); list[i + 1].scrollIntoView({ block: 'center' }); }
    else if (target) target.blur();
  }

  // ---------- Anzeigen / Verstecken ----------
  function show(el) {
    if (!kb) build();
    target = el; mode = el.dataset.oskMode || 'gap';
    page = 'abc'; shift = 0; render();
    kb.classList.remove('hidden');
    document.body.classList.add('osk-open');
    setTimeout(() => {
      const r = el.getBoundingClientRect(), top = kb.getBoundingClientRect().top;
      if (r.bottom > top - 8 || r.top < 60) el.scrollIntoView({ block: el.tagName === 'TEXTAREA' ? 'start' : 'center' });
    }, 30);
  }
  function hide() {
    target = null;
    if (kb) kb.classList.add('hidden');
    document.body.classList.remove('osk-open');
  }

  function attach(el, opts) {
    if (!isTouch()) return false;
    el.dataset.oskMode = (opts && opts.mode) || 'gap';
    el.setAttribute('inputmode', 'none');     // System-Tastatur unterdrücken
    el.setAttribute('virtualkeyboardpolicy', 'manual');
    fields.add(el);
    el.addEventListener('focus', () => show(el));
    el.addEventListener('blur', () => setTimeout(() => { if (!fields.has(document.activeElement)) hide(); }, 60));
    return true;
  }

  window.OSK = { attach, isTouch, hide };
})();
