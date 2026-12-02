/* Schülerseite von ExamHawk
   Ablauf: Code → Gerätecheck → Regeln → Prüfung → Abgabe bestätigt */
(() => {
  'use strict';
  const CFG = window.APP_CONFIG;
  const LS_KEY = 'pruefung_v1';
  const app = document.getElementById('app');

  // ---------- Zustand ----------
  // S.token, S.payload (Aufgaben, Einstellungen, Zeiten), S.answers, S.rev (lokaler Stand),
  // S.serverRev (bestätigter Stand), S.pending (noch nicht gemeldete Ereignisse),
  // S.leaves, S.deviceChecked, S.phase, S.submitting, S.submitted
  const QS = new URLSearchParams(location.search);
  const PREVIEW = QS.has('vorschau');   // Vorschau aus der Lehrer-Ansicht: nichts wird gespeichert oder gesendet
  let S = load() || {};
  let clockOffset = 0;            // Serverzeit minus Gerätezeit
  let lastSyncOk = navigator.onLine;
  let syncing = false, syncAgain = false, syncTimer = null;
  let heartbeat = null, ticker = null, retryTimer = null, waitPoll = null;
  let away = false, awayStart = 0, blurStart = 0, lastBigInput = 0;
  let unloading = false;          // Seite wird neu geladen/geschlossen (kein App-Wechsel)
  let listenersOn = false;

  function load() {
    if (PREVIEW) {
      try {
        const p = JSON.parse(localStorage.getItem('pruefung_vorschau'));
        if (!p) return null;
        return { token: 'vorschau', payload: p, answers: {}, rev: 0, serverRev: 0, pending: [], leaves: 0, phase: 'exam', deviceChecked: true };
      } catch (e) { return null; }
    }
    try { return JSON.parse(localStorage.getItem(LS_KEY)); } catch (e) { return null; }
  }
  // Auf dem Gerät speichern: höchstens alle 300 ms (schnelles Tippen bleibt flüssig),
  // sofort beim Verlassen der Seite und bei wichtigen Schritten (saveNow)
  let saveT = null;
  function saveNow() { clearTimeout(saveT); saveT = null; if (PREVIEW) return; try { localStorage.setItem(LS_KEY, JSON.stringify(S)); } catch (e) { /* Speicher voll/gesperrt */ } }
  function save() { if (!saveT) saveT = setTimeout(saveNow, 300); }
  window.addEventListener('pagehide', saveNow);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveNow(); });
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
  }
  function nowIso() { return new Date().toISOString(); }
  function mkEvent(type, extra) {
    const e = { id: uuid(), type, t: nowIso() };
    if (extra && extra.ms != null) e.ms = Math.round(extra.ms);
    if (extra && extra.d) e.d = extra.d;
    return e;
  }
  function pushEvent(type, extra) { S.pending = S.pending || []; const e = mkEvent(type, extra); S.pending.push(e); save(); return e; }

  // ---------- Server ----------
  async function rpc(fn, body, opts) {
    if (PREVIEW) throw new Error('Vorschau');
    const res = await fetch(CFG.SUPABASE_URL + '/rest/v1/rpc/' + fn, {
      method: 'POST', cache: 'no-store', keepalive: !!(opts && opts.keepalive),
      headers: { 'apikey': CFG.SUPABASE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  const ERR = {
    code_invalid: 'Diesen Code gibt es nicht. Bitte genau abtippen.',
    exam_not_open: 'Die Prüfung ist noch nicht freigeschaltet. Warte kurz und tippe dann nochmal auf „Weiter“.',
    exam_closed: 'Diese Prüfung ist schon beendet.',
    already_submitted: 'Mit diesem Code wurde schon abgegeben.',
    code_used: 'Dieser Code wird schon auf einem anderen Gerät benutzt. Melde dich bei deiner Lehrkraft.',
    replaced: 'Dieser Zugang wurde von deiner Lehrkraft beendet (Gerätewechsel). Melde dich bei deiner Lehrkraft.',
    token_invalid: 'Dein Zugang ist nicht mehr gültig. Melde dich bei deiner Lehrkraft.',
    exam_not_running: 'Die Prüfung wurde noch nicht gestartet.',
    not_admitted: 'Deine Lehrkraft hat dich noch nicht freigegeben. Zeig ihr dein Kennwort.',
    too_many: 'Zu viele falsche Codes in kurzer Zeit. Warte eine Minute und versuch es dann nochmal.',
    device_not_allowed: 'Mit diesem Gerät oder Browser kannst du an dieser Prüfung nicht teilnehmen. Nimm dein Handy oder Tablet oder melde dich bei deiner Lehrkraft.'
  };

  // Gerät beschreiben (für die Lehreransicht und die Einstellung „Erlaubte Geräte“)
  function deviceInfo() {
    const ua = navigator.userAgent, tp = navigator.maxTouchPoints || 0;
    const coarse = !!(window.matchMedia && matchMedia('(pointer: coarse)').matches);
    let typ = 'unbekannt';
    if (/iPhone|iPod/.test(ua)) typ = 'iPhone';
    else if (/iPad/.test(ua) || (/Macintosh/.test(ua) && tp > 0)) typ = 'iPad';
    else if (/Android/.test(ua)) typ = /Mobile/.test(ua) ? 'Android-Handy' : 'Android-Tablet';
    else if (/CrOS/.test(ua)) typ = 'Chromebook';
    else if (/Windows/.test(ua)) typ = 'Windows-PC';
    else if (/Macintosh/.test(ua)) typ = 'Mac';
    else if (/Linux/.test(ua)) typ = 'Linux-PC';
    const browser = /EdgA?|Edg\//.test(ua) ? 'Edge' : /CriOS|Chrome/.test(ua) ? 'Chrome' : /FxiOS|Firefox/.test(ua) ? 'Firefox' : /Safari/.test(ua) ? 'Safari' : 'anderer';
    const touch = tp > 0 && coarse;
    return { typ, browser, touch, mobile: touch && ['iPhone', 'iPad', 'Android-Handy', 'Android-Tablet'].includes(typ),
      auto: navigator.webdriver === true, w: window.screen.width, h: window.screen.height };
  }

  // ---------- DOM-Helfer ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'text') el.textContent = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
    return el;
  }
  function versionTag() { return h('p', { class: 'small muted center', text: 'Version ' + (CFG.VERSION || '?') }); }
  function screen(...kids) { app.replaceChildren(h('div', { class: 'wrap' }, ...kids, versionTag())); window.scrollTo(0, 0); }
  function toast(msg) {
    const t = h('div', { class: 'toast', text: msg }); document.body.append(t); setTimeout(() => t.remove(), 3500);
  }
  function fmtTime(iso) { const d = new Date(iso); return d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }); }
  const NOHELP = { autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false',
    'data-gramm': 'false', 'data-gramm_editor': 'false', 'data-enable-grammarly': 'false' };

  // ---------- Start ----------
  async function init() {
    if (PREVIEW) {
      if (!S.payload) return screen(h('div', { class: 'card' }, h('h1', { text: 'Vorschau' }), h('p', { text: 'Keine Vorschau gefunden. Bitte aus der Lehrer-Ansicht öffnen.' })));
      S.payload.deadline = new Date(Date.now() + (S.payload.duration_minutes || 45) * 60000).toISOString();
      lastSyncOk = true;
      return enterExam();
    }
    if (S.submitted) return renderSubmitted();
    if (!S.token) return renderCode();
    try {
      const p = await rpc('student_resume', { p_token: S.token });
      await handlePayload(p);
    } catch (e) {
      // offline: mit gespeichertem Stand weitermachen
      if (S.payload && (S.phase === 'exam')) { lastSyncOk = false; enterExam(); }
      else renderCode('Keine Verbindung zum Server. Prüfe dein WLAN und lade die Seite neu.');
    }
  }

  async function handlePayload(p) {
    if (p.error) return fatal(p.error);
    clockOffset = Date.parse(p.server_now) - Date.now();
    const answers = p.answers || {};
    S.payload = p; delete S.payload.answers;
    if ((p.rev || 0) >= (S.rev || 0)) { S.answers = answers; S.rev = p.rev || 0; }
    S.serverRev = p.rev || 0;
    S.leaves = p.leave_count || 0;
    S.pending = S.pending || [];
    save();
    if (p.attempt_status === 'submitted') { markSubmitted(p.submitted_at); return; }
    if (p.attempt_status === 'joined') { return S.deviceChecked ? renderRules() : renderCheck(); }
    enterExam();
  }

  async function fatal(code) {
    // Bei Gerätewechsel: lokalen Entwurf noch als separate Fassung an die Lehrkraft schicken
    if (code === 'replaced' && S.token && S.answers && Object.keys(S.answers).length) {
      try { await rpc('student_sync', { p_token: S.token, p_answers: S.answers, p_rev: S.rev || 0, p_events: [], p_client_now: nowIso(), p_visible: true }); } catch (e) { }
    }
    stopAll();
    S = {}; saveNow();
    document.body.classList.remove('locked', 'noselect');
    screen(h('div', { class: 'card' },
      h('h1', { text: 'Zugang beendet' }),
      h('p', { class: 'msg err', text: ERR[code] || 'Fehler: ' + code }),
      h('button', { class: 'secondary', onclick: () => renderCode() }, 'Neuen Code eingeben')));
  }

  // ---------- 1. Code ----------
  function renderCode(msg) {
    S.phase = 'code'; save();
    const inp = h('input', Object.assign({ type: 'text', class: 'code-input', maxlength: '6', inputmode: 'text', placeholder: 'CODE' }, NOHELP));
    const err = h('div', { class: 'msg err' + (msg ? '' : ' hidden'), text: msg || '' });
    const btn = h('button', { class: 'big' }, 'Weiter');
    async function go() {
      const code = inp.value.trim().toUpperCase();
      if (code.length !== 6) { err.textContent = 'Der Code hat 6 Zeichen.'; err.classList.remove('hidden'); return; }
      btn.disabled = true; btn.textContent = 'Prüfe …';
      try {
        const p = await rpc('student_join', { p_code: code, p_device: deviceInfo() });
        if (p.error) { err.textContent = ERR[p.error] || p.error; err.classList.remove('hidden'); btn.disabled = false; btn.textContent = 'Weiter'; return; }
        S = { token: p.token, answers: {}, rev: 0, serverRev: 0, pending: [], leaves: 0 };
        delete p.token;
        await handlePayload(p);
      } catch (e) {
        err.textContent = 'Keine Verbindung zum Server. Prüfe dein WLAN.'; err.classList.remove('hidden');
        btn.disabled = false; btn.textContent = 'Weiter';
      }
    }
    btn.addEventListener('click', go);
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
    screen(h('div', { class: 'card' },
      h('div', { class: 'brandline', text: 'ExamHawk 🦅' }),
      h('h1', { text: 'Prüfung' }),
      h('p', { text: 'Gib den Code von deinem Codezettel ein.' }),
      inp, err, h('div', { style: 'height:12px' }), btn));
    const pre = (QS.get('c') || '').trim().toUpperCase();
    if (/^[A-Z0-9]{6}$/.test(pre)) inp.value = pre;
    setTimeout(() => inp.focus(), 50);
  }

  // ---------- 2. Gerätecheck ----------
  function renderCheck() {
    S.phase = 'check'; save();
    const boxes = [];
    function item(text, detail) {
      const cb = h('input', { type: 'checkbox' }); boxes.push(cb);
      cb.addEventListener('change', upd);
      return h('label', { class: 'check' }, cb, h('span', null, h('strong', { text }), detail ? h('div', { class: 'small muted' }, detail) : null));
    }
    const btn = h('button', { class: 'big', disabled: true }, 'Weiter');
    function upd() { btn.disabled = !boxes.every(b => b.checked); }
    btn.addEventListener('click', () => { S.deviceChecked = true; save(); renderRules(); });
    screen(h('div', { class: 'card' },
      h('h1', { text: 'Bevor es losgeht' }),
      h('p', { class: 'muted', text: 'Nachrichten-Banner kann die Seite nicht verhindern. Deshalb:' }),
      item('„Nicht stören“ ist eingeschaltet',
        h('div', null,
          h('div', { text: 'iPhone: Von oben rechts nach unten wischen → Fokus → „Nicht stören“.' }),
          h('div', { text: 'Android: Von oben nach unten wischen → „Bitte nicht stören“ antippen.' }))),
      item('Alle anderen Apps und Tabs sind geschlossen'),
      item('Akku mindestens 30 % oder Ladekabel dabei'),
      h('div', { style: 'height:8px' }), btn));
  }

  // ---------- 3. Regeln ----------
  function renderRules(msg) {
    S.phase = 'rules'; save();
    const p = S.payload, st = p.settings || {};
    const cb = h('input', { type: 'checkbox' });
    const btn = h('button', { class: 'big', disabled: true }, 'Prüfung beginnen');
    const wait = h('p', { class: 'msg warn' });
    const err = h('div', { class: 'msg err' + (msg ? '' : ' hidden'), text: msg || '' });
    const admitBox = h('div', { class: 'admit' });
    function upd() {
      const running = S.payload.exam_status === 'running';
      const ok = S.payload.admitted !== false;
      admitBox.replaceChildren(...(ok ? [h('div', { class: 'admit-ok', text: '✓ Von deiner Lehrkraft freigegeben' })]
        : [h('div', { class: 'admit-label', text: 'Dein Kennwort' }), h('div', { class: 'admit-code', text: S.payload.confirm || '–' }),
           h('div', { class: 'admit-hint', text: 'Zeig dieses Kennwort deiner Lehrkraft, wenn sie an deinen Platz kommt. Erst danach kannst du beginnen.' })]));
      admitBox.classList.toggle('done', ok);
      wait.textContent = !ok ? 'Warte auf die Freigabe durch deine Lehrkraft …' : running ? 'Die Prüfung läuft. Du kannst beginnen.' : 'Warte, bis deine Lehrkraft die Prüfung startet …';
      wait.className = 'msg ' + (running && ok ? 'ok' : 'warn');
      btn.disabled = !(cb.checked && running && ok);
    }
    cb.addEventListener('change', upd);
    btn.addEventListener('click', async () => {
      requestFs(); // muss direkt im Klick passieren
      btn.disabled = true; btn.textContent = 'Startet …';
      try {
        const r = await rpc('student_begin', { p_token: S.token });
        if (r.error === 'exam_not_running') { S.payload.exam_status = 'open'; btn.textContent = 'Prüfung beginnen'; upd(); return; }
        if (r.error === 'not_admitted') { S.payload.admitted = false; btn.textContent = 'Prüfung beginnen'; upd(); return; }
        if (r.error) return fatal(r.error);
        clearInterval(waitPoll); waitPoll = null;
        await handlePayload(r);
      } catch (e) {
        err.textContent = 'Keine Verbindung. Bitte nochmal versuchen.'; err.classList.remove('hidden');
        btn.textContent = 'Prüfung beginnen'; upd();
      }
    });
    const rules = [
      'Bleib die ganze Zeit auf dieser Seite.',
      'Wenn du die Seite verlässt (andere App, anderer Tab, Startbildschirm), wird das mit Uhrzeit gespeichert und deiner Lehrkraft angezeigt.',
      st.leave_mode === 'strict'
        ? 'Ab dem 2. Verlassen wird deine Prüfung gesperrt, bis deine Lehrkraft dich wieder freigibt. Deine Antworten bleiben erhalten.'
        : 'Ab dem 2. Verlassen wird deine Lehrkraft besonders darauf hingewiesen.',
      'Kopieren und Einfügen sind gesperrt.',
      'Deine Antworten werden automatisch gespeichert. Oben siehst du, ob sie auf dem Server sind.',
      'Abgegeben ist erst, wenn „Abgabe bestätigt“ erscheint.'
    ];
    if (st.writing_mode === 'paper') rules.push('Den Writing-Teil schreibst du auf Papier.');
    if (st.aids) rules.push('Erlaubte Hilfsmittel: ' + st.aids);
    screen(h('div', { class: 'card' },
      h('h1', { text: p.title }),
      h('p', { class: 'muted', text: (p.class_label ? p.class_label + ' · ' : '') + 'Nr. ' + p.label + ' · ' + p.duration_minutes + ' Minuten' }),
      admitBox,
      h('h2', { text: 'Regeln' }),
      h('ul', null, rules.map(r => h('li', { text: r }))),
      h('label', { class: 'check' }, cb, h('span', { text: 'Ich habe die Regeln gelesen.' })),
      wait, err, btn));
    upd();
    clearInterval(waitPoll);
    waitPoll = setInterval(async () => {
      if (S.phase !== 'rules') { clearInterval(waitPoll); return; }
      try {
        const r = await rpc('student_sync', { p_token: S.token, p_answers: null, p_rev: S.rev || 0, p_events: [], p_client_now: nowIso(), p_visible: true });
        if (r.error) { clearInterval(waitPoll); return fatal(r.error); }
        S.payload.exam_status = r.exam_status; S.payload.deadline = r.deadline;
        if (r.admitted && (!S.payload.admitted || !S.payload.content)) {
          // freigegeben → jetzt erst die Aufgaben holen
          const full = await rpc('student_resume', { p_token: S.token });
          if (!full.error) { const ans = S.answers; Object.assign(S.payload, full); delete S.payload.answers; S.answers = ans; }
        }
        save(); upd();
      } catch (e) { }
    }, 3000);
  }

  // ---------- Vollbild ----------
  // iPhone/iPad: Vollbild fliegt beim Antippen eines Feldes raus → dort kein Vollbild (Fehlalarme), stattdessen Fenstergröße prüfen
  const APPLE_TOUCH = /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 0);
  function fsSupported() { const d = document.documentElement; return !APPLE_TOUCH && !!(d.requestFullscreen || d.webkitRequestFullscreen); }
  function inFs() { return !!(document.fullscreenElement || document.webkitFullscreenElement); }
  function requestFs() {
    if (APPLE_TOUCH) return;
    const d = document.documentElement;
    try {
      if (d.requestFullscreen) d.requestFullscreen().catch(() => { });
      else if (d.webkitRequestFullscreen) d.webkitRequestFullscreen();
    } catch (e) { }
  }

  // ---------- 4. Prüfung ----------
  const ui = {};
  function enterExam() {
    S.phase = 'exam'; save();
    document.body.classList.add('noselect');
    renderExam();
    addListeners();
    clearInterval(heartbeat); heartbeat = setInterval(() => doSync(), 10000);
    clearInterval(ticker); ticker = setInterval(tick, 1000); tick();
    applyStatus(S.payload.attempt_status);
    // Seite war neu geladen oder geschlossen: kurz = nur protokollieren, lang = zählt als Verlassen
    if (S.unloadAt) {
      const ms = Date.now() - S.unloadAt;
      delete S.unloadAt;
      if (ms > 15000) {
        pushEvent('leave', { d: { art: 'Seite war geschlossen' } });
        pushEvent('return', { ms });
        if (!S.submitting) showLeaveWarning();
      } else pushEvent('reload', { ms });
      save();
    }
    if (S.submitting) submit();
    else scheduleSync(0);
  }

  function renderExam() {
    const p = S.payload, st = p.settings || {};
    ui.timer = h('span', { class: 'timer' }, '--:--');
    ui.status = h('span', { class: 'pill muted' }, '…');
    const head = h('div', { class: 'examhead' },
      h('span', { class: 'title', text: p.title + ' · Nr. ' + p.label }), ui.timer, ui.status);
    const body = h('div', { class: 'wrap' });
    let n = 0;
    for (const part of (p.content.parts || [])) {
      const sec = h('div', { class: 'part' });
      if (part.title) sec.append(h('h2', { text: part.title }));
      if (part.instructions) sec.append(h('p', { class: 'muted', text: part.instructions }));
      if (part.text) sec.append(readingText(part));
      for (const it of (part.items || [])) { n++; sec.append(renderItem(it, n, st)); }
      body.append(sec);
    }
    ui.submitBtn = h('button', { class: 'big', onclick: confirmSubmit }, 'Abgeben');
    body.append(h('div', { class: 'card' }, ui.submitBtn), versionTag());
    ui.fsbar = h('div', { class: 'fsbar hidden' },
      h('button', { onclick: requestFs }, 'Zurück in den Vollbildmodus'));
    app.replaceChildren(head, body, ui.fsbar);
    updateStatus();
  }

  function readingText(part) {
    const box = h('div', { class: 'reading' });
    const lines = String(part.text).split('\n');
    if (part.line_numbers) {
      lines.forEach((ln, i) => {
        const no = (i + 1) % 5 === 0 ? String(i + 1) : '';
        box.append(h('div', { class: 'ln' }, h('span', { class: 'no', text: no }), h('span', { text: ln || ' ' })));
      });
    } else lines.forEach(ln => box.append(h('p', { text: ln })));
    return box;
  }

  function renderItem(it, n, st) {
    const wrap = h('div', { class: 'item' });
    const num = h('span', { class: 'num', text: n + '.' });
    const totalPts = (it.points == null ? 1 : Number(it.points)) + Number(it.line_points || 0);
    const pts = totalPts > 0 ? h('span', { class: 'pts', text: ' (' + totalPts + ' P.)' }) : null;
    const A = S.answers || {};
    if (it.type === 'gap') {
      const inp = h('input', Object.assign({ type: 'text', class: 'gap', 'aria-label': 'Lücke ' + n }, NOHELP));
      inp.value = A[it.id] || '';
      inp.addEventListener('input', () => setAnswer(it.id, inp.value));
      if (st.keyboard_gaps !== false && window.OSK) OSK.attach(inp, { mode: 'gap' });
      const parts = String(it.prompt || '').split(/_{3,}/);
      const line = h('div', null, num);
      if (parts.length > 1) { line.append(parts[0], inp, parts.slice(1).join('___')); }
      else { line.append(it.prompt || '', h('br'), inp); }
      line.append(pts);
      wrap.append(line);
    } else if (it.type === 'mc') {
      wrap.append(h('div', null, num, it.prompt || '', pts));
      const opts = h('div', { class: 'opts' });
      (it.options || []).forEach((o, i) => {
        const r = h('input', { type: 'radio', name: 'mc_' + it.id });
        const lab = h('label', { class: 'opt' + (A[it.id] === i ? ' sel' : '') }, r, h('span', { text: String.fromCharCode(97 + i) + ')  ' + o }));
        r.checked = A[it.id] === i;
        r.addEventListener('change', () => {
          setAnswer(it.id, i);
          opts.querySelectorAll('.opt').forEach(x => x.classList.remove('sel')); lab.classList.add('sel');
        });
        opts.append(lab);
      });
      wrap.append(opts);
    } else if (it.type === 'tf') {
      wrap.append(h('div', null, num, it.prompt || '', pts));
      const bT = h('button', { type: 'button' }, 'True'), bF = h('button', { type: 'button' }, 'False');
      const sync = () => { bT.classList.toggle('sel', S.answers[it.id] === true); bF.classList.toggle('sel', S.answers[it.id] === false); };
      bT.addEventListener('click', () => { setAnswer(it.id, true); sync(); });
      bF.addEventListener('click', () => { setAnswer(it.id, false); sync(); });
      wrap.append(h('div', { class: 'tf' }, bT, bF)); sync();
      if (Number(it.line_points || 0) > 0) {
        const lk = it.id + '__line';
        const li = h('input', Object.assign({ type: 'text', class: 'gap line', 'aria-label': 'Zeile(n) zu ' + n, placeholder: 'z. B. 12-13' }, NOHELP));
        li.value = A[lk] || '';
        li.addEventListener('input', () => setAnswer(lk, li.value));
        if (st.keyboard_gaps !== false && window.OSK) OSK.attach(li, { mode: 'gap', page: 'num' });
        wrap.append(h('div', { class: 'lineq' }, h('span', { text: 'Line(s): ' }), li));
      }
    } else if (it.type === 'writing') {
      wrap.append(h('div', { style: 'white-space:pre-line' }, num, it.prompt || '', pts));
      if (st.writing_mode === 'paper') {
        wrap.append(h('p', { class: 'paper-note', text: 'Diesen Teil schreibst du auf Papier.' }));
      } else {
        const ta = h('textarea', Object.assign({ rows: '14' }, NOHELP));
        ta.value = A[it.id] || '';
        const wc = h('div', { class: 'wc' });
        const limits = (it.min_words || it.max_words) ? ' (Vorgabe: ' + (it.min_words || '') + '–' + (it.max_words || '') + ')' : '';
        const count = () => { const w = ta.value.trim() ? ta.value.trim().split(/\s+/).length : 0; wc.textContent = w + ' Wörter' + limits; };
        ta.addEventListener('input', () => { setAnswer(it.id, ta.value); count(); });
        count();
        if (st.keyboard_writing && window.OSK) OSK.attach(ta, { mode: 'writing' });
        wrap.append(ta, wc);
      }
    }
    return wrap;
  }

  function setAnswer(id, val) {
    if (document.body.classList.contains('locked')) return;
    S.answers = S.answers || {};
    S.answers[id] = val;
    S.rev = (S.rev || 0) + 1;
    save(); updateStatus(); scheduleSync(1500);
  }

  // ---------- Speichern / Abgleich ----------
  function scheduleSync(ms) { clearTimeout(syncTimer); syncTimer = setTimeout(doSync, ms); }

  async function doSync() {
    if (PREVIEW) return;
    if (!S.token || S.submitted || S.phase !== 'exam') return;
    if (syncing) { syncAgain = true; return; }
    syncing = true;
    const events = (S.pending || []).slice(0, 250);
    const rev = S.rev || 0;
    const answers = rev > (S.serverRev || 0) ? S.answers : null;
    try {
      const r = await rpc('student_sync', {
        p_token: S.token, p_answers: answers, p_rev: rev, p_events: events,
        p_client_now: nowIso(), p_visible: document.visibilityState === 'visible'
      });
      if (r.error) { syncing = false; return fatal(r.error); }
      lastSyncOk = true;
      ackEvents(events);
      S.serverRev = Math.max(S.serverRev || 0, r.rev || 0);
      S.leaves = r.leave_count;
      S.payload.deadline = r.deadline; S.payload.exam_status = r.exam_status; S.payload.attempt_status = r.attempt_status;
      clockOffset = Date.parse(r.server_now) - Date.now();
      save();
      applyStatus(r.attempt_status);
      if (r.attempt_status === 'submitted') { markSubmitted(r.submitted_at); }
      else if (r.exam_status === 'closed' && !S.submitting) { timeUp('Deine Lehrkraft hat die Prüfung beendet.'); }
    } catch (e) {
      lastSyncOk = false;
    } finally {
      syncing = false; updateStatus();
      if (syncAgain) { syncAgain = false; scheduleSync(300); }
    }
  }
  function ackEvents(events) {
    const sent = new Set(events.map(e => e.id));
    S.pending = (S.pending || []).filter(e => !sent.has(e.id));
  }

  function updateStatus() {
    if (!ui.status) return;
    if (PREVIEW) { ui.status.textContent = 'Vorschau – nichts wird gespeichert'; ui.status.className = 'pill warn'; return; }
    let t, c;
    if (S.submitting) { t = 'Wird abgegeben …'; c = 'warn'; }
    else if ((S.serverRev || 0) >= (S.rev || 0) && lastSyncOk) { t = '✓ Auf dem Server gespeichert'; c = 'ok'; }
    else if (!lastSyncOk || !navigator.onLine) { t = 'Offline – nur auf diesem Gerät gespeichert'; c = 'warn'; }
    else { t = 'Wird gespeichert …'; c = 'muted'; }
    ui.status.textContent = t; ui.status.className = 'pill ' + c;
  }

  function applyStatus(st) {
    const paused = st === 'paused';
    let ov = document.getElementById('pauseov');
    if (paused && !ov) {
      ov = h('div', { class: 'overlay', id: 'pauseov' }, h('div', { class: 'modal center' },
        h('h2', { text: 'Prüfung pausiert' }),
        h('p', { text: 'Warte, bis deine Lehrkraft dich wieder freigibt. Deine Antworten bleiben erhalten.' })));
      document.body.append(ov);
      document.body.classList.add('locked');
      clearInterval(heartbeat); heartbeat = setInterval(() => doSync(), 3000);
    } else if (!paused && ov) {
      ov.remove();
      if (!S.submitting) document.body.classList.remove('locked');
      clearInterval(heartbeat); heartbeat = setInterval(() => doSync(), 10000);
    }
  }

  // ---------- Zeit ----------
  function tick() {
    if (!ui.timer || !S.payload) return;
    const dl = S.payload.deadline ? Date.parse(S.payload.deadline) : null;
    if (!dl) { ui.timer.textContent = '--:--'; return; }
    const left = dl - (Date.now() + clockOffset);
    const s = Math.max(0, Math.floor(left / 1000));
    ui.timer.textContent = String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
    ui.timer.classList.toggle('low', s < 300);
    if (left <= 0 && !S.submitting && !S.submitted) timeUp('Die Zeit ist abgelaufen.');
  }

  function timeUp(reason) {
    if (S.submitting || S.submitted) return;
    S.submitting = true; saveNow();
    document.body.classList.add('locked');
    showSubmitOverlay(reason + ' Deine Antworten werden jetzt abgegeben.');
    submit();
  }

  // ---------- Abgabe ----------
  function countOpen() {
    let open = 0;
    for (const part of (S.payload.content.parts || [])) for (const it of (part.items || [])) {
      if (it.type === 'writing' && (S.payload.settings || {}).writing_mode === 'paper') continue;
      const empty = v => v === undefined || v === null || (typeof v === 'string' && !v.trim());
      if (empty((S.answers || {})[it.id])) open++;
      else if (it.type === 'tf' && Number(it.line_points || 0) > 0 && empty((S.answers || {})[it.id + '__line'])) open++;
    }
    return open;
  }

  function confirmSubmit() {
    const open = countOpen();
    const ov = h('div', { class: 'overlay' }, h('div', { class: 'modal' },
      h('h2', { text: 'Wirklich abgeben?' }),
      open ? h('p', { class: 'msg warn', text: open + (open === 1 ? ' Aufgabe ist' : ' Aufgaben sind') + ' noch leer.' })
           : h('p', { class: 'msg ok', text: 'Alle Aufgaben sind bearbeitet.' }),
      h('p', { text: 'Nach der Abgabe kannst du nichts mehr ändern.' }),
      h('div', { class: 'row' },
        h('button', { class: 'secondary', onclick: () => ov.remove() }, 'Zurück'),
        h('span', { class: 'spacer' }),
        h('button', { onclick: () => { ov.remove(); S.submitting = true; saveNow(); document.body.classList.add('locked'); showSubmitOverlay('Deine Antworten werden gesendet …'); submit(); } }, 'Endgültig abgeben'))));
    document.body.append(ov);
  }

  function showSubmitOverlay(text) {
    let ov = document.getElementById('subov');
    if (!ov) {
      ov = h('div', { class: 'overlay', id: 'subov' }, h('div', { class: 'modal center' },
        h('h2', { text: 'Abgabe' }), h('p', { id: 'subtext' }), h('p', { class: 'small muted', text: 'Seite nicht schließen.' })));
      document.body.append(ov);
    }
    document.getElementById('subtext').textContent = text;
  }

  async function submit() {
    if (PREVIEW) {
      stopAll(); document.body.classList.remove('locked', 'noselect');
      document.querySelectorAll('.overlay').forEach(o => o.remove());
      return screen(h('div', { class: 'card center' }, h('h1', { text: 'Vorschau beendet' }),
        h('p', { text: 'In der echten Prüfung wäre jetzt abgegeben. In der Vorschau wurde nichts gespeichert.' }),
        h('button', { class: 'secondary', onclick: () => location.reload() }, 'Vorschau neu starten')));
    }
    clearTimeout(retryTimer);
    updateStatus();
    showSubmitOverlay(document.getElementById('subtext') ? document.getElementById('subtext').textContent : 'Deine Antworten werden gesendet …');
    const events = (S.pending || []).slice(0, 250);
    try {
      const r = await rpc('student_submit', { p_token: S.token, p_answers: S.answers || {}, p_rev: S.rev || 0, p_events: events, p_client_now: nowIso() });
      if (r.error) return fatal(r.error);
      if (r.submitted) markSubmitted(r.submitted_at);
    } catch (e) {
      lastSyncOk = false; updateStatus();
      showSubmitOverlay('Noch nicht abgegeben – keine Verbindung. Wird automatisch erneut versucht …');
      retryTimer = setTimeout(submit, 5000);
    }
  }

  function markSubmitted(at) {
    const title = S.payload ? S.payload.title : '', label = S.payload ? S.payload.label : '';
    stopAll();
    S = { submitted: true, submittedAt: at, title, label }; // Entwurf wird gelöscht
    saveNow();
    renderSubmitted();
  }

  function renderSubmitted() {
    document.body.classList.remove('locked', 'noselect');
    document.querySelectorAll('.overlay').forEach(o => o.remove());
    try { if (inFs()) (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch (e) { }
    screen(h('div', { class: 'card center' },
      h('h1', { text: '✓ Abgabe bestätigt' }),
      h('p', { text: (S.title || '') + (S.label ? ' · Nr. ' + S.label : '') }),
      h('p', { text: 'Abgegeben um ' + (S.submittedAt ? fmtTime(S.submittedAt) : '') + ' Uhr.' }),
      h('p', { class: 'muted', text: 'Du kannst die Seite jetzt schließen.' }),
      h('div', { style: 'height:20px' }),
      h('button', { class: 'secondary small', onclick: () => { S = {}; save(); renderCode(); } }, 'Neuen Code eingeben')));
  }

  function stopAll() {
    if (window.OSK) OSK.hide();
    clearInterval(heartbeat); clearInterval(ticker); clearInterval(waitPoll);
    clearTimeout(syncTimer); clearTimeout(retryTimer);
    heartbeat = ticker = waitPoll = syncTimer = retryTimer = null;
    ui.status = ui.timer = null;
  }

  // ---------- Verlassen erkennen ----------
  // ≥ 25 Zeichen in sehr gleichmäßigem Takt, schneller als ~16 Zeichen/s → kein Mensch
  const typed = []; let lastFast = 0;
  function checkTyping(now, n) {
    for (let i = 0; i < Math.min(n, 5); i++) typed.push(now);
    while (typed.length > 25) typed.shift();
    if (typed.length < 25 || now - lastFast < 60000) return;
    const gaps = typed.slice(1).map((x, i) => x - typed[i]);
    const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const sd = Math.sqrt(gaps.reduce((a, g) => a + (g - avg) * (g - avg), 0) / gaps.length);
    if (avg < 60 && sd < 25) {
      lastFast = now;
      pushEvent('fast_typing', { d: { zeichen_pro_s: Math.round(1000 / Math.max(avg, 1)) } });
      scheduleSync(0);
    }
  }
  function examActive() { return S.phase === 'exam' && !!S.token && !S.submitted; }

  // Verlassen beginnt: Seite im Hintergrund (App-/Tab-Wechsel) oder Fokus mind. 2 s weg
  // (Kontrollzentrum, Mitteilungen, anderes Fenster am Laptop)
  const BLUR_LIMIT = 2000, SHORT_LIMIT = 600;
  let blurTimer = null, awayKind = null;
  const BLUR_ART = 'Fokus weg (Kontrollzentrum, Mitteilungen oder anderes Fenster)';

  // Was ändert sich in der ersten Minute nach einer Rückkehr? (Hinweis für die Lehrkraft)
  let watch = null;
  function finishWatch() {
    if (!watch) return;
    const w = watch; watch = null; clearTimeout(w.timer);
    const now = S.answers || {};
    const keys = new Set([...Object.keys(now), ...Object.keys(w.before)]);
    const changed = [...keys].filter(k => JSON.stringify(now[k] ?? null) !== JSON.stringify(w.before[k] ?? null));
    if (changed.length) pushEvent('after_return', { d: { weg_s: Math.round(w.weg / 1000), nach_s: Math.round((Date.now() - w.start) / 1000), felder: changed.slice(0, 40) } });
  }
  function startWatch(ms) {
    finishWatch();
    watch = { start: Date.now(), weg: ms, before: JSON.parse(JSON.stringify(S.answers || {})), timer: null };
    watch.timer = setTimeout(() => { finishWatch(); scheduleSync(0); }, 60000);
  }

  function startAway(kind, startTs, detail) {
    finishWatch();
    away = true; awayStart = startTs; awayKind = kind; blurStart = 0;
    const ev = pushEvent('leave', detail ? { d: detail } : null);
    ev.t = new Date(startTs).toISOString(); saveNow();
    // sofort (klein, ohne Antworten) melden, damit die Lehrkraft es live sieht
    rpc('student_sync', { p_token: S.token, p_answers: null, p_rev: S.rev || 0, p_events: [ev], p_client_now: nowIso(), p_visible: false }, { keepalive: true })
      .then(r => { if (r && !r.error) { ackEvents([ev]); S.leaves = r.leave_count; save(); } })
      .catch(() => { });
  }

  function endAway() {
    if (!away) return;
    away = false; awayKind = null; blurStart = 0;
    const ms = Date.now() - awayStart;
    if (ms < SHORT_LIMIT) {
      pushEvent('return', { ms, d: { kurz: true } }); // sehr kurz (z. B. Bildschirm-Flackern) → zählt nicht
    } else {
      pushEvent('return', { ms });
      if (examActive()) { startWatch(ms); showLeaveWarning(); }
    }
    scheduleSync(0);
  }

  function onHidden() {
    if (!examActive()) return;
    if (unloading) { if (!S.unloadAt) { S.unloadAt = Date.now(); saveNow(); } return; }
    clearTimeout(blurTimer);
    if (away) return; // schon unterwegs (z. B. erst Kontrollzentrum, dann App-Wechsel)
    startAway('hidden', Date.now());
  }

  function onVisible() {
    if (!document.hasFocus || document.hasFocus()) { shieldBlur = false; updateShield(); }
    if (document.hasFocus && !document.hasFocus() && awayKind === 'blur') return; // Fokus noch weg
    endAway();
  }

  // ---------- Sichtschutz: Aufgaben sofort verdecken, wenn die Prüfung nicht voll im Vordergrund ist ----------
  let shieldEl = null, shieldSmall = false, shieldBlur = false;
  function updateShield() {
    const on = examActive() && (shieldSmall || shieldBlur);
    document.body.classList.toggle('shielded', on);
    if (!on) { if (shieldEl) shieldEl.classList.add('hidden'); return; }
    if (!shieldEl) {
      shieldEl = h('div', { class: 'shield hidden' }, h('div', { class: 'shield-box' },
        h('div', { class: 'shield-icon', text: '🦅' }), h('h2'), h('p')));
      shieldEl.addEventListener('pointerdown', () => { try { window.focus(); } catch (e) { } });
      document.body.append(shieldEl);
    }
    shieldEl.querySelector('h2').textContent = shieldSmall ? 'Splitscreen erkannt' : 'Die Prüfung ist nicht mehr im Vordergrund';
    shieldEl.querySelector('p').textContent = shieldSmall
      ? 'Zieh die Prüfung wieder auf volle Bildschirmgröße und schließ das andere Fenster. Deine Lehrkraft wurde informiert.'
      : 'Tippe hier, um weiterzuschreiben. Wenn du die Prüfung verlässt, wird deine Lehrkraft informiert.';
    shieldEl.classList.remove('hidden');
  }

  function onBlur() {
    shieldBlur = true; updateShield();
    if (!examActive() || away) return;
    blurStart = Date.now();
    clearTimeout(blurTimer);
    blurTimer = setTimeout(() => {
      if (blurStart && !away && examActive() && !(document.hasFocus && document.hasFocus())) startAway('blur', blurStart, { art: BLUR_ART });
    }, BLUR_LIMIT);
  }

  function onFocus() {
    shieldBlur = false; updateShield();
    clearTimeout(blurTimer);
    if (away && document.visibilityState === 'visible') { endAway(); return; }
    if (blurStart && !away && examActive()) {
      const ms = Date.now() - blurStart;
      if (ms >= BLUR_LIMIT) { startAway('blur', blurStart, { art: BLUR_ART }); endAway(); return; } // Timer war eingefroren
      if (ms > 1000) pushEvent('blur', { ms });
    }
    blurStart = 0;
  }

  function showLeaveWarning() {
    const pend = (S.pending || []).filter(e => e.type === 'leave').length
               - (S.pending || []).filter(e => e.type === 'return' && e.d && e.d.kurz).length;
    const n = Math.max(1, (S.leaves || 0) + pend);
    const strict = ((S.payload && S.payload.settings) || {}).leave_mode === 'strict';
    let extra = '';
    if (n === 1) extra = strict ? 'Beim nächsten Mal wird deine Prüfung gesperrt.' : 'Bleib ab jetzt auf dieser Seite.';
    else extra = strict ? 'Deine Prüfung wird gesperrt, bis deine Lehrkraft dich freigibt.' : 'Deine Lehrkraft wurde darauf hingewiesen.';
    document.querySelectorAll('.overlay.leave').forEach(o => o.remove());
    const ov = h('div', { class: 'overlay leave' }, h('div', { class: 'modal' },
      h('h2', { text: 'Du hast die Prüfung verlassen (' + n + '. Mal)' }),
      h('p', { text: 'Das wurde mit Uhrzeit gespeichert und deiner Lehrkraft angezeigt.' }),
      h('p', { class: 'msg warn', text: extra }),
      h('button', { class: 'big', onclick: () => { ov.remove(); if (fsSupported() && !inFs()) requestFs(); } }, 'Verstanden – weiter')));
    document.body.append(ov);
  }

  function addListeners() {
    if (listenersOn) return; listenersOn = true;
    document.addEventListener('visibilitychange', () => { document.visibilityState === 'hidden' ? onHidden() : onVisible(); });
    window.addEventListener('pagehide', onHidden);
    window.addEventListener('pageshow', () => { if (document.visibilityState === 'visible') onVisible(); });

    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);

    const onFs = () => {
      if (!examActive() || !ui.fsbar) return;
      if (inFs()) ui.fsbar.classList.add('hidden');
      else if (fsSupported()) { pushEvent('fullscreen_exit'); scheduleSync(0); ui.fsbar.classList.remove('hidden'); }
    };
    document.addEventListener('fullscreenchange', onFs);
    document.addEventListener('webkitfullscreenchange', onFs);

    const block = (type) => (e) => {
      if (!examActive()) return;
      e.preventDefault();
      pushEvent(type);
      toast('Kopieren und Einfügen sind in der Prüfung gesperrt.');
    };
    document.addEventListener('paste', block('paste'), true);
    document.addEventListener('drop', block('paste'), true);
    document.addEventListener('copy', block('copy'), true);
    document.addEventListener('cut', block('copy'), true);
    document.addEventListener('contextmenu', e => { if (examActive()) e.preventDefault(); });

    document.addEventListener('beforeinput', e => {
      if (!examActive()) return;
      const t = e.inputType || '';
      if (t === 'insertFromPaste' || t === 'insertFromDrop' || t === 'insertFromYank' || t === 'insertFromPasteAsQuotation') {
        e.preventDefault(); pushEvent('paste'); toast('Einfügen ist in der Prüfung gesperrt.'); return;
      }
      const now = Date.now();
      if (t === 'insertText' && e.data) checkTyping(now, e.data.length);
      if (now - lastBigInput < 5000) return;
      if (t === 'insertReplacementText') { lastBigInput = now; pushEvent('big_input', { d: { art: 'Wort ersetzt (Autokorrektur/Vorschlag)' } }); }
      else if (t === 'insertText' && e.data && e.data.length >= 12) { lastBigInput = now; pushEvent('big_input', { d: { art: 'viel Text auf einmal', zeichen: e.data.length } }); }
    }, true);

    window.addEventListener('beforeunload', e => {
      if (!examActive()) return;
      unloading = true; setTimeout(() => { unloading = false; }, 1500); // "Auf Seite bleiben" gewählt → zurücksetzen
      e.preventDefault(); e.returnValue = '';
    });
    // Fenster deutlich verkleinert (Split View, Slide Over, Fenster nebeneinander) – wird protokolliert, zählt nicht als Verlassen
    const dims = () => { const w = window.innerWidth, h = window.innerHeight; return [Math.max(w, h), Math.min(w, h), w, h]; };
    let base = dims(), shrunk = false, rzT = null;
    const touchDev = (navigator.maxTouchPoints || 0) > 0;
    const scrMax = Math.max(window.screen.width || 0, window.screen.height || 0);
    const isSmall = d => d[0] < base[0] * 0.8 || d[1] < base[1] * 0.6 || (touchDev && scrMax > 0 && d[0] < scrMax * 0.7);
    if (isSmall(base) && touchDev) { shieldSmall = true; updateShield(); pushEvent('resize', { d: { von: window.screen.width + '×' + window.screen.height + ' (Bildschirm)', auf: base[2] + '×' + base[3] } }); }
    window.addEventListener('resize', () => {
      const d0 = dims();
      shieldSmall = isSmall(d0) && !(d0[0] >= base[0] && d0[1] >= base[1] && !(touchDev && d0[0] < scrMax * 0.7));
      updateShield();
      clearTimeout(rzT);
      rzT = setTimeout(() => {
        if (!examActive()) return;
        const d = dims();
        if (d[0] >= base[0] && d[1] >= base[1]) { base = d; shrunk = false; return; }   // größer geworden: neue Basis
        // Splitscreen macht das Fenster schmaler; nur niedriger (Adressleiste, Symbolleiste) zählt erst ab 40 %
        const small = isSmall(d);
        if (small && !shrunk) {
          shrunk = true;
          pushEvent('resize', { d: { von: base[2] + '×' + base[3], auf: d[2] + '×' + d[3] } });
          scheduleSync(0);
        } else if (!small && d[0] >= base[0] * 0.95 && d[1] >= base[1] * 0.8) shrunk = false;
      }, 800);
    });
    window.addEventListener('online', () => { if (examActive()) { pushEvent('online'); scheduleSync(0); } });
    window.addEventListener('offline', () => { if (examActive()) { pushEvent('offline'); lastSyncOk = false; updateStatus(); } });
  }

  init();
})();
