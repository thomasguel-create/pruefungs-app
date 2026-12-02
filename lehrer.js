/* Lehrer-Ansicht von ExamHawk */
(() => {
  'use strict';
  const CFG = window.APP_CONFIG;
  const sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_KEY);
  const app = document.getElementById('app');
  const STUDENT_URL = new URL('./', location.href).href;

  let cur = null;          // aktuelle Prüfung
  let attempts = [];       // Versuche der aktuellen Prüfung
  let orphans = [];        // Fassungen von alten Geräten
  let tab = 'live';
  let poll = null;
  let online = true;

  // ---------- Helfer ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'text') el.textContent = v;
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
    return el;
  }
  const fmtT = iso => iso ? new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
  const fmtHM = iso => iso ? new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : '';
  const fmtD = iso => iso ? new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  function ago(iso) {
    if (!iso) return '';
    const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
    return s < 60 ? s + ' s' : Math.floor(s / 60) + ' min ' + (s % 60) + ' s';
  }
  function modal(title, ...content) {
    const ov = h('div', { class: 'overlay', onclick: e => { if (e.target === ov) ov.remove(); } },
      h('div', { class: 'modal wide' }, h('div', { class: 'row' }, h('h2', { text: title }), h('span', { class: 'spacer' }),
        h('button', { class: 'secondary small', onclick: () => ov.remove() }, 'Schließen')), ...content));
    document.body.append(ov);
    return ov;
  }
  function norm(t, cs) {
    let x = String(t == null ? '' : t).replace(/[’‘´`]/g, "'").trim().replace(/\s+/g, ' ').replace(/[.!,;:]+$/, '');
    return cs ? x : x.toLowerCase();
  }
  function allItems(exam) {
    const out = []; let n = 0;
    for (const p of (exam.content.parts || [])) for (const it of (p.items || [])) { n++; out.push(Object.assign({ n, part: p }, it)); }
    return out;
  }
  function errMsg(e) { return (e && (e.message || e.error_description)) || String(e); }
  function download(name, text, type) {
    const blob = new Blob([text], { type: type || 'text/plain;charset=utf-8' });
    const a = h('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  function csv(rows) {
    // Schutz vor Formeln in Excel: Schülertexte, die mit = + - @ beginnen, als Text kennzeichnen
    const q = v => { let s = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+([.,]\d+)?$/.test(s)) s = "'" + s; return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    return '﻿' + rows.map(r => r.map(q).join(';')).join('\r\n');
  }
  function printHtml(nodes) {
    const p = document.getElementById('print');
    p.replaceChildren(...nodes);
    document.body.classList.add('printing');
    const done = () => { document.body.classList.remove('printing'); p.replaceChildren(); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    setTimeout(() => window.print(), 100);
  }
  function rc(node, ...kids) { node.replaceChildren(...kids.flat().filter(k => k != null && k !== false)); }
  function fileSafe(s) { return String(s || '').replace(/[\/\\:*?"<>|]/g, '').trim(); }

  // ---------- Login ----------
  async function init() {
    const { data } = await sb.auth.getSession();
    if (data.session) showExams(); else showLogin();
  }

  function showLogin(msg, ok) {
    stopPoll();
    const email = h('input', { type: 'email', placeholder: 'E-Mail', autocomplete: 'username', style: 'width:100%' });
    const pw = h('input', { type: 'password', placeholder: 'Passwort', autocomplete: 'current-password', style: 'width:100%' });
    const info = h('div', { class: 'msg ' + (ok ? 'ok' : 'err') + (msg ? '' : ' hidden'), text: msg || '' });
    const show = (m, good) => { info.textContent = m; info.className = 'msg ' + (good ? 'ok' : 'err'); };
    async function login() {
      const { error } = await sb.auth.signInWithPassword({ email: email.value.trim(), password: pw.value });
      if (error) return show(error.message.includes('Email not confirmed') ? 'E-Mail-Adresse noch nicht bestätigt.' : 'Anmeldung fehlgeschlagen: ' + error.message);
      showExams();
    }
    async function signup() {
      if (pw.value.length < 10) return show('Bitte ein Passwort mit mindestens 10 Zeichen wählen.');
      const { data, error } = await sb.auth.signUp({ email: email.value.trim(), password: pw.value, options: { emailRedirectTo: location.href } });
      if (error) return show(/Registrierung geschlossen|Database error/.test(error.message) ? 'Es gibt schon ein Lehrer-Konto. Bitte anmelden.' : 'Fehler: ' + error.message);
      if (data.session) return showExams();
      show('Konto angelegt. Du bekommst eine Bestätigungs-Mail – Link anklicken, dann hier anmelden. (Zeigt die Seite nach dem Klick einen Fehler, ist das Konto trotzdem bestätigt.)', true);
    }
    pw.addEventListener('keydown', e => { if (e.key === 'Enter') login(); });
    app.replaceChildren(h('div', { class: 'wrap' }, h('div', { class: 'card' },
      h('h1', { text: 'Lehrer-Ansicht' }),
      email, h('div', { style: 'height:8px' }), pw, info, h('div', { style: 'height:10px' }),
      h('div', { class: 'row' }, h('button', { onclick: login }, 'Anmelden'), h('span', { class: 'spacer' }),
        h('button', { class: 'secondary small', onclick: signup }, 'Konto anlegen (nur beim ersten Mal)')))));
  }

  function topbar(...right) {
    return h('div', { class: 'topbar' },
      h('span', { class: 'brand', text: 'ExamHawk 🦅' }),
      h('button', { class: 'secondary small', onclick: showExams }, 'Übersicht'),
      h('span', { class: 'spacer' }), ...right,
      h('button', { class: 'secondary small', onclick: async () => { await sb.auth.signOut(); showLogin(); } }, 'Abmelden'));
  }

  // ---------- Übersicht ----------
  const STATUS = { draft: 'Entwurf', open: 'freigeschaltet', running: 'läuft', closed: 'beendet' };
  async function showExams() {
    stopPoll(); cur = null;
    const list = h('div', { class: 'examlist' }, h('p', { class: 'muted', text: 'Lädt …' }));
    app.replaceChildren(topbar(), h('div', { class: 'wrap wide' },
      h('div', { class: 'row' }, h('h1', { text: 'Meine Prüfungen' }), h('span', { class: 'spacer' }),
        h('button', { onclick: showImport }, 'Neue Prüfung importieren')),
      list));
    const { data, error } = await sb.from('exams').select('id,title,class_label,status,created_at,duration_minutes').order('created_at', { ascending: false });
    if (error) { list.replaceChildren(h('p', { class: 'msg err', text: 'Fehler: ' + error.message })); return; }
    if (!data.length) { list.replaceChildren(h('p', { class: 'muted', text: 'Noch keine Prüfung. Importiere eine Testdatei.' })); return; }
    list.replaceChildren(...data.map(e => h('div', { class: 'card', onclick: () => openExam(e.id) },
      h('div', { class: 'row' }, h('strong', { text: e.title }), h('span', { class: 'muted', text: e.class_label || '' }),
        h('span', { class: 'spacer' }), h('span', { class: 'pill ' + (e.status === 'running' ? 'ok' : 'muted'), text: STATUS[e.status] })),
      h('div', { class: 'small muted', text: 'angelegt ' + fmtD(e.created_at) + ' · ' + e.duration_minutes + ' Min.' }))));
  }

  // ---------- Import mit Vorschau ----------
  function showImport() {
    stopPoll();
    const ta = h('textarea', { rows: '12', placeholder: 'Inhalt der Testdatei (JSON) hier einfügen …', style: 'font-family:monospace;font-size:.85rem' });
    const file = h('input', { type: 'file', accept: '.json,application/json' });
    file.addEventListener('change', async () => { if (file.files[0]) ta.value = await file.files[0].text(); });
    const out = h('div');
    function preview() {
      let j;
      try { j = JSON.parse(ta.value); } catch (e) { out.replaceChildren(h('p', { class: 'msg err', text: 'Kein gültiges JSON: ' + e.message })); return; }
      const problems = [];
      if (!j.title) problems.push('Titel fehlt');
      if (!Array.isArray(j.parts) || !j.parts.length) problems.push('Keine Teile (parts)');
      const ids = new Set(); let auto = 0, writing = 0, n = 0;
      const parts = (j.parts || []).map(p => {
        const rows = (p.items || []).map(it => {
          n++;
          if (!it.id) problems.push('Aufgabe ' + n + ': id fehlt');
          if (ids.has(it.id)) problems.push('ID doppelt: ' + it.id); ids.add(it.id);
          const pts = it.points == null ? 1 : Number(it.points);
          let sol = '';
          if (it.type === 'gap') { if (!Array.isArray(it.solutions) || !it.solutions.length) problems.push(it.id + ': Lösungen fehlen'); sol = (it.solutions || []).join('  |  '); auto += pts; }
          else if (it.type === 'mc') { if (!Array.isArray(it.options) || typeof it.solution !== 'number' || it.solution < 0 || it.solution >= it.options.length) problems.push(it.id + ': Optionen/Lösung prüfen'); sol = String.fromCharCode(97 + it.solution) + ') ' + ((it.options || [])[it.solution] || '?'); auto += pts; }
          else if (it.type === 'tf') {
            if (typeof it.solution !== 'boolean') problems.push(it.id + ': Lösung true/false fehlt');
            const lp = Number(it.line_points || 0);
            if (lp > 0 && (!Array.isArray(it.lines) || !it.lines.length)) problems.push(it.id + ': Zeilenlösung fehlt');
            sol = (it.solution ? 'True' : 'False') + (lp > 0 ? '  ·  Zeile: ' + (it.lines || []).join(' | ') + ' (+' + lp + ' P.)' : '');
            auto += pts + lp;
          }
          else if (it.type === 'writing') { sol = '(Lehrkraft bewertet)'; writing += pts; }
          else problems.push(it.id + ': unbekannter Typ ' + it.type);
          return h('tr', null, h('td', { text: n + '.' }), h('td', { text: it.id }), h('td', { text: it.type }),
            h('td', null, it.prompt || '', it.options ? h('div', { class: 'small muted', text: it.options.map((o, i) => String.fromCharCode(97 + i) + ') ' + o).join('   ') }) : null),
            h('td', { class: 'sol', text: sol }), h('td', { text: pts + Number(it.line_points || 0) }));
        });
        return h('div', null, h('h3', { text: p.title || '(ohne Titel)' }),
          p.text ? h('details', null, h('summary', { text: 'Lesetext anzeigen' }), h('pre', { style: 'white-space:pre-wrap', text: p.text })) : null,
          h('div', { class: 'scroll' }, h('table', null, h('tr', null, ['Nr', 'ID', 'Typ', 'Aufgabe', 'Lösung', 'P.'].map(t => h('th', { text: t }))), rows)));
      });
      const save = h('button', { disabled: problems.length > 0 }, 'Prüfung speichern');
      const msg = h('div');
      save.addEventListener('click', async () => {
        save.disabled = true;
        const { data, error } = await sb.rpc('teacher_import', { p_json: j });
        if (error) { msg.replaceChildren(h('p', { class: 'msg err', text: 'Fehler: ' + error.message })); save.disabled = false; return; }
        openExam(data);
      });
      out.replaceChildren(h('div', { class: 'card' },
        h('h2', { text: j.title || '' }),
        h('p', { text: (j.class_label || '') + ' · ' + (j.duration_minutes || 45) + ' Minuten · ' + n + ' Aufgaben' }),
        h('p', null, h('strong', { text: 'Punkte: ' + (auto + writing) }), ' (automatisch: ' + auto + ', Writing: ' + writing + ')'),
        problems.length ? h('div', { class: 'msg err' }, h('strong', { text: 'Bitte korrigieren:' }), h('ul', null, problems.map(p => h('li', { text: p })))) : h('p', { class: 'msg ok', text: 'Datei ist in Ordnung.' }),
        ...parts, h('div', { style: 'height:12px' }), save, msg));
    }
    app.replaceChildren(topbar(), h('div', { class: 'wrap wide' },
      h('h1', { text: 'Prüfung importieren' }),
      h('div', { class: 'card' }, h('p', null, 'Testdatei auswählen ', file), ta, h('div', { style: 'height:8px' }), h('button', { onclick: preview }, 'Vorschau')),
      out));
  }

  // ---------- Prüfung ----------
  async function openExam(id) {
    stopPoll(); tab = 'live';
    const { data, error } = await sb.from('exams').select('*').eq('id', id).single();
    if (error) { alert('Fehler: ' + error.message); return showExams(); }
    cur = data;
    await loadAttempts();
    renderExam();
    poll = setInterval(async () => { if (tab === 'live') { await refreshExam(); await loadAttempts(); renderLive(); } }, 3000);
  }
  function stopPoll() { clearInterval(poll); poll = null; }
  async function refreshExam() {
    const { data, error } = await sb.from('exams').select('*').eq('id', cur.id).single();
    online = !error; if (data) cur = data;
  }
  // Auffälligkeiten, die nicht als Verlassen zählen, aber auf der Kachel sichtbar sein sollen
  const SUSP = ['fullscreen_exit', 'resize', 'paste', 'copy', 'big_input'];
  // Rote Alarme: deutet auf KI-Agent, Skript oder fremdes Gerät
  const ALARM = ['automation', 'code_reuse', 'device_blocked', 'fast_typing'];
  let susp = {}, alarm = {}, dev = {}; const prevSusp = {};
  const devText = d => d ? (d.typ || '?') + (d.browser ? ' · ' + d.browser : '') + (d.auto ? ' · automatisiert' : '') : '';
  async function loadAttempts() {
    const { data, error } = await sb.from('attempts').select('*').eq('exam_id', cur.id).order('label');
    online = !error;
    if (data) attempts = data;
    const ids = attempts.map(a => a.id);
    if (ids.length) {
      const o = await sb.from('orphan_drafts').select('*').in('attempt_id', ids).order('received_at');
      orphans = o.data || [];
      const ev = await sb.from('events').select('attempt_id,type,detail').in('attempt_id', ids).in('type', [...SUSP, ...ALARM, 'device']).order('server_time');
      susp = {}; alarm = {}; dev = {};
      for (const e of (ev.data || [])) {
        if (e.type === 'device') dev[e.attempt_id] = e.detail;
        else if (ALARM.includes(e.type)) (alarm[e.attempt_id] = alarm[e.attempt_id] || []).push(e);
        else if (SUSP.includes(e.type)) (susp[e.attempt_id] = susp[e.attempt_id] || []).push(e.type);
      }
    } else { orphans = []; susp = {}; alarm = {}; dev = {}; }
  }

  const el = {};
  function renderExam() {
    const tabs = h('div', { class: 'tabs' },
      h('button', { class: tab === 'live' ? 'active' : '', onclick: () => { tab = 'live'; renderExam(); } }, 'Durchführung'),
      h('button', { class: tab === 'items' ? 'active' : '', onclick: () => { tab = 'items'; renderExam(); } }, 'Aufgaben und Lösungen'),
      h('button', { class: tab === 'eval' ? 'active' : '', onclick: async () => { tab = 'eval'; await loadAttempts(); renderExam(); } }, 'Auswertung'));
    el.body = h('div');
    app.replaceChildren(topbar(), h('div', { class: 'wrap wide' },
      h('div', { class: 'row' }, h('h1', { text: cur.title }), h('span', { class: 'muted', text: cur.class_label || '' }),
        h('span', { class: 'spacer' }), h('button', { class: 'secondary small', onclick: openPreview }, 'Schüleransicht testen')),
      tabs, el.body));
    if (tab === 'live') renderLiveFrame(); else if (tab === 'items') renderItems(); else renderEval();
  }

  // ----- Vorschau -----
  // Öffnet die echte Schülerseite mit dieser Prüfung; dort wird nichts gespeichert oder gesendet.
  function openPreview() {
    const payload = { label: 'Vorschau', attempt_status: 'active', exam_status: 'running', title: cur.title, class_label: cur.class_label,
      duration_minutes: cur.duration_minutes, settings: cur.settings, content: cur.content, rev: 0, leave_count: 0,
      started_at: new Date().toISOString(), server_now: new Date().toISOString() };
    try { localStorage.setItem('pruefung_vorschau', JSON.stringify(payload)); } catch (e) { return alert('Vorschau nicht möglich: ' + e.message); }
    window.open(STUDENT_URL + 'index.html?vorschau=1', '_blank');
  }
  function renderItems() {
    const items = allItems(cur);
    const total = items.reduce((x, i) => x + itemMax(i), 0);
    const parts = (cur.content.parts || []).map(p => h('div', { class: 'card' },
      h('h3', { text: p.title || '' }),
      p.instructions ? h('p', { class: 'muted', text: p.instructions }) : null,
      p.text ? h('details', null, h('summary', { text: 'Lesetext anzeigen' }),
        h('div', { class: 'reading' }, String(p.text).split('\n').map((ln, i) => h('div', { class: 'ln' },
          h('span', { class: 'no', text: p.line_numbers && (i + 1) % 5 === 0 ? String(i + 1) : '' }), h('span', { text: ln || '\u00a0' }))))) : null,
      h('table', null, h('tr', null, ['Nr', 'Aufgabe', 'Lösung', 'P.'].map(t => h('th', { text: t }))),
        items.filter(it => it.part === p).map(it => h('tr', null,
          h('td', { text: it.n + '.' }),
          h('td', null, it.prompt || '', it.options ? h('div', { class: 'small muted', text: it.options.map((o, i) => String.fromCharCode(97 + i) + ') ' + o).join('   ') }) : null),
          h('td', { class: 'sol', text: it.type === 'writing' ? (itemMax(it) ? '(Lehrkraft bewertet)' : '(ohne Punkte)') : (itemMax(it) || it.type !== 'mc' ? solutionText(it) : '(Umfrage, ohne Punkte)') }),
          h('td', { text: itemMax(it) || '–' })))) ));
    rc(el.body,
      h('div', { class: 'card row' }, h('strong', { text: items.length + ' Aufgaben · ' + total + ' Punkte · ' + cur.duration_minutes + ' Minuten' }),
        h('span', { class: 'spacer' }), h('button', { class: 'small', onclick: openPreview }, 'Schüleransicht testen')),
      parts);
  }

  // ----- Durchführung -----
  function renderLiveFrame() {
    el.settings = h('div', { class: 'card' });
    el.flow = h('div', { class: 'card' });
    el.codes = h('div', { class: 'card' });
    el.table = h('div', { class: 'card' });
    el.body.replaceChildren(el.flow, el.table, el.codes, el.settings);
    renderLive();
  }

  function renderLive() {
    if (!cur || tab !== 'live' || !el.flow) return;
    // Ablauf
    const st = cur.status;
    const sys = h('span', { class: 'pill ' + (online ? 'ok' : 'bad'), text: online ? 'System bereit ✓' : 'Keine Verbindung zum Server' });
    let action = null, info = '';
    if (st === 'draft') { action = h('button', { onclick: () => setStatus('open') }, 'Freischalten (Schüler können sich anmelden)'); info = 'Schüler können sich noch nicht anmelden.'; }
    else if (st === 'open') { action = h('button', { onclick: () => { if (confirm('Prüfung jetzt starten? Die Zeit läuft ab sofort.')) setStatus('running'); } }, 'Prüfung starten'); info = 'Schüler können sich anmelden und warten auf den Start.'; }
    else if (st === 'running') {
      const end = new Date(Date.parse(cur.started_at) + cur.duration_minutes * 60000).toISOString();
      action = h('button', { class: 'danger', onclick: () => { if (confirm('Prüfung für alle beenden? Offene Arbeiten werden automatisch abgegeben.')) setStatus('closed'); } }, 'Prüfung beenden');
      info = 'Läuft seit ' + fmtHM(cur.started_at) + ' Uhr · reguläres Ende ' + fmtHM(end) + ' Uhr (Zeitverlängerungen pro Schüler kommen dazu).';
    } else info = 'Beendet' + (cur.closed_at ? ' um ' + fmtHM(cur.closed_at) + ' Uhr' : '') + '.';
    el.flow.replaceChildren(h('div', { class: 'row' }, h('strong', { text: 'Status: ' + STATUS[st] }), sys, h('span', { class: 'spacer' }), action),
      h('p', { class: 'muted small', text: info }),
      st !== 'draft' || attempts.length ? h('div', { class: 'row' }, h('span', { class: 'spacer' }), h('button', { class: 'secondary small', onclick: resetExam }, 'Prüfung zurücksetzen …')) : null,
      h('p', { class: 'small' }, 'Link für Schüler: ', h('a', { href: STUDENT_URL, target: '_blank', text: STUDENT_URL })));

    // Einstellungen (nur vor dem Start änderbar)
    if (!el.settings.dataset.built || el.settings.dataset.status !== st) {
      el.settings.dataset.built = '1'; el.settings.dataset.status = st;
      const editable = st === 'draft' || st === 'open';
      const s = cur.settings || {};
      const dur = h('input', { type: 'number', min: '1', max: '600', value: cur.duration_minutes, disabled: !editable });
      const leave = h('select', { disabled: !editable },
        h('option', { value: 'warn', text: 'Hinweis an Schüler + bei dir hervorheben (Standard)' }),
        h('option', { value: 'strict', text: 'Streng: sperren ab 2. Verlassen, bei Splitscreen oder Alarm' }));
      leave.value = s.leave_mode || 'warn';
      const devs = h('select', { disabled: !editable },
        h('option', { value: 'all', text: 'Alle Geräte (auch Laptop)' }),
        h('option', { value: 'mobile', text: 'Nur Handy und Tablet (schützt vor KI-Agenten am PC)' }));
      devs.value = s.devices || 'all';
      const adm = h('select', { disabled: !editable },
        h('option', { value: 'on', text: 'An: Kennwort am Platz prüfen, dann freigeben (empfohlen)' }),
        h('option', { value: 'off', text: 'Aus: Aufgaben sofort nach dem Code (nur für Übungen)' }));
      adm.value = s.admit || 'on';
      const apo = h('select', { disabled: !editable },
        h('option', { value: 'on', text: 'halbe Punkte (z. B. „doesnt“)' }),
        h('option', { value: 'off', text: 'keine Punkte' }));
      apo.value = s.apostrophe_half || 'on';
      const wr = h('select', { disabled: !editable },
        h('option', { value: 'digital', text: 'Writing digital' }), h('option', { value: 'paper', text: 'Writing auf Papier' }));
      wr.value = s.writing_mode || 'digital';
      const aids = h('input', { type: 'text', value: s.aids || '', placeholder: 'z. B. keine / Wörterbuch', disabled: !editable, style: 'width:260px' });
      const kbGap = h('input', { type: 'checkbox', disabled: !editable }); kbGap.checked = s.keyboard_gaps !== false;
      const kbWr = h('input', { type: 'checkbox', disabled: !editable }); kbWr.checked = !!s.keyboard_writing;
      const saveBtn = h('button', { class: 'small', disabled: !editable, onclick: async () => {
        const settings = Object.assign({}, cur.settings, { admit: adm.value, apostrophe_half: apo.value, devices: devs.value, leave_mode: leave.value, writing_mode: wr.value, aids: aids.value.trim(),
          keyboard_gaps: kbGap.checked, keyboard_writing: kbWr.checked });
        const { error } = await sb.from('exams').update({ duration_minutes: Number(dur.value), settings }).eq('id', cur.id);
        if (error) return alert('Fehler: ' + error.message);
        await refreshExam(); el.settings.dataset.built = ''; renderLive();
      } }, 'Einstellungen speichern');
      el.settings.replaceChildren(h('h3', { text: 'Einstellungen' + (editable ? '' : ' (nach dem Start gesperrt)') }),
        h('div', { class: 'row' }, h('span', { text: 'Bearbeitungszeit (Min.)' }), dur),
        h('div', { class: 'row', style: 'margin-top:6px' }, h('span', { text: 'Verlassen' }), leave),
        h('div', { class: 'row', style: 'margin-top:6px' }, h('span', { text: 'Startfreigabe' }), adm),
        h('div', { class: 'row', style: 'margin-top:6px' }, h('span', { text: 'Erlaubte Geräte' }), devs),
        h('div', { class: 'row', style: 'margin-top:6px' }, h('span', { text: 'Nur Apostroph fehlt' }), apo),
        h('div', { class: 'row', style: 'margin-top:6px' }, h('span', { text: 'Writing' }), wr),
        h('div', { class: 'row', style: 'margin-top:6px' }, h('span', { text: 'Erlaubte Hilfsmittel' }), aids),
        h('div', { class: 'row', style: 'margin-top:6px' }, h('span', { text: 'Eigene Tastatur (Handy/Tablet):' }),
          h('label', { class: 'row' }, kbGap, 'bei Lücken'), h('label', { class: 'row' }, kbWr, 'beim Writing')),
        h('div', { style: 'height:8px' }), saveBtn);
    }

    // Codes
    if (!el.codes.dataset.built || el.codes.dataset.n !== String(attempts.length)) {
      el.codes.dataset.built = '1'; el.codes.dataset.n = String(attempts.length);
      const num = h('input', { type: 'number', min: '1', max: '60', value: attempts.length ? '1' : '25' });
      el.codes.replaceChildren(h('h3', { text: 'Codes (' + attempts.length + ')' }),
        h('div', { class: 'row' }, num,
          h('button', { class: 'small', onclick: async () => {
            const { error } = await sb.rpc('teacher_create_attempts', { p_exam: cur.id, p_count: Number(num.value) });
            if (error) return alert('Fehler: ' + error.message);
            await loadAttempts(); el.codes.dataset.built = ''; renderLive();
          } }, attempts.length ? 'weitere Codes erzeugen' : 'Codes erzeugen'),
          h('span', { class: 'spacer' }),
          h('button', { class: 'small', onclick: pasteNames }, 'Namensliste einfügen'),
          h('button', { class: 'secondary small', disabled: !attempts.length, onclick: openBeamer }, 'Codes am Beamer zeigen'),
          h('button', { class: 'secondary small', disabled: !attempts.length, onclick: printCodes }, 'Codezettel drucken'),
          h('button', { class: 'secondary small', onclick: () => window.open(STUDENT_URL + 'rollen.html?n=' + (attempts.length || 24), '_blank') }, 'Rollenkarten drucken')));
    }

    renderTiles();
  }

  // ----- Kacheln (Sitzplan) -----
  // Namen und Sitzplan liegen nur in diesem Browser (localStorage), nie auf dem Server.
  const LS = {
    get(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } }
  };
  const names = () => LS.get('names_' + cur.id, {});
  const nameOf = a => names()[a.id] || '';
  function setName(a, v) { const n = names(); if (v) n[a.id] = v; else delete n[a.id]; LS.set('names_' + cur.id, n); }
  let editSeats = false, dragging = null;
  const prevLeave = {}, prevHidden = {}, flashUntil = {};
  let audioCtx = null;
  const soundOn = () => LS.get('sound', true);
  function beep() {
    if (!soundOn()) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = 'sine'; o.frequency.value = 880; o.connect(g); g.connect(audioCtx.destination);
      const t = audioCtx.currentTime;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.3, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
      o.start(t); o.stop(t + 0.4);
    } catch (e) { }
  }
  // Browser erlauben Ton erst nach einem Klick auf der Seite
  document.addEventListener('click', () => { if (soundOn() && !audioCtx) { try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { } } }, { once: true });

  function tileState(a) {
    if (a.status === 'submitted') return { c: 'blue', t: 'abgegeben ' + fmtHM(a.submitted_at) };
    if (a.status === 'new') return { c: 'gray', t: 'nicht angemeldet' };
    if (cur.status === 'closed') return { c: 'amber', t: 'Abgabe ausstehend' };
    const al = alarm[a.id] || [];
    if (a.status === 'paused') return { c: 'red', t: 'pausiert' + (a.paused_by === 'alarm' ? ' (Alarm)' : a.paused_by === 'auto' ? ' (2× verlassen)' : '') };
    if (a.visibility === 'hidden' && a.hidden_since) return { c: 'red blink', t: 'weg seit ' + ago(a.hidden_since) };
    if (al.length) return { c: 'red', t: '🚨 ' + (EV[al[al.length - 1].type] || 'Alarm') };
    const stale = a.last_seen && Date.now() - Date.parse(a.last_seen) > 30000;
    if (stale) return { c: 'amber', t: 'Verbindung unklar (' + ago(a.last_seen) + ')' };
    if (a.status === 'joined' && needAdmit() && !a.admitted) return { c: 'amber', t: 'wartet auf Freigabe', confirm: a.confirm_code };
    if (a.status === 'joined') return { c: 'gray', t: 'freigegeben, wartet auf Start' };
    if (a.leave_count > 0) return { c: 'amber', t: 'schreibt (war weg)' };
    const sl = susp[a.id] || [];
    if (sl.length) return { c: 'amber', t: 'schreibt (' + (EV[sl[sl.length - 1]] || 'auffällig') + ')' };
    return { c: 'green', t: 'schreibt' };
  }

  function seats() {
    const cols = LS.get('cols_' + cur.id, 6);
    const pos = LS.get('seat_' + cur.id, {});
    const used = new Set(Object.values(pos));
    let free = 0;
    for (const a of attempts) {
      if (pos[a.id] == null) { while (used.has(free)) free++; pos[a.id] = free; used.add(free); }
    }
    LS.set('seat_' + cur.id, pos);
    const max = Math.max(-1, ...Object.values(pos));
    let cells = Math.ceil((max + 1) / cols) * cols;
    if (editSeats) cells += cols; // eine freie Reihe zum Umsetzen
    return { cols, pos, cells: Math.max(cells, cols) };
  }

  function renderTiles() {
    renderBeamer();
    if (!el.table || dragging || tab !== 'live') return;
    // Ton und Aufblinken bei neuem Verlassen
    for (const a of attempts) {
      const hidden = a.visibility === 'hidden' && !!a.hidden_since && a.status !== 'submitted';
      if (prevLeave[a.id] != null && a.leave_count > prevLeave[a.id]) { flashUntil[a.id] = Date.now() + 8000; beep(); }
      else if (hidden && prevHidden[a.id] === false) beep();
      prevLeave[a.id] = a.leave_count; prevHidden[a.id] = hidden;
      const sn = (susp[a.id] || []).length + (alarm[a.id] || []).length * 100;
      if (prevSusp[a.id] != null && sn > prevSusp[a.id]) { flashUntil[a.id] = Date.now() + 8000; beep(); }
      prevSusp[a.id] = sn;
    }
    const { cols, pos, cells } = seats();
    const byCell = {};
    for (const a of attempts) byCell[pos[a.id]] = a;
    const grid = h('div', { class: 'tiles' + (editSeats ? ' edit' : ''), style: 'grid-template-columns: repeat(' + cols + ', minmax(0, 1fr))' });
    for (let i = 0; i < cells; i++) {
      const a = byCell[i];
      const cell = h('div', { class: 'cell', 'data-i': i });
      if (editSeats) {
        cell.addEventListener('dragover', e => { e.preventDefault(); cell.classList.add('over'); });
        cell.addEventListener('dragleave', () => cell.classList.remove('over'));
        cell.addEventListener('drop', e => {
          e.preventDefault(); cell.classList.remove('over');
          const id = dragging; dragging = null; if (!id) return;
          const p = LS.get('seat_' + cur.id, {});
          const from = p[id], other = Object.keys(p).find(k => p[k] === i);
          p[id] = i; if (other && other !== id) p[other] = from;
          LS.set('seat_' + cur.id, p); renderTiles();
        });
      }
      if (a) {
        const st = tileState(a);
        const flash = flashUntil[a.id] && flashUntil[a.id] > Date.now() && !st.c.includes('red');
        const orph = orphans.some(o => o.attempt_id === a.id);
        const tile = h('div', { class: 'tile ' + st.c + (flash ? ' flash' : ''), draggable: editSeats ? 'true' : null },
          a.leave_count ? h('span', { class: 'badge', text: a.leave_count }) : null,
          (susp[a.id] || []).length ? h('span', { class: 'sbadge', title: [...new Set(susp[a.id])].map(t => EV[t] || t).join(', '), text: '⚠ ' + susp[a.id].length }) : null,
          h('div', { class: 'tnr', text: 'Nr. ' + a.label + (orph ? ' · ⚠' : '') + (a.late ? ' · spät' : '') }),
          h('div', { class: 'tname', text: nameOf(a) || '—' }),
          dev[a.id] ? h('div', { class: 'tdev', text: devText(dev[a.id]) }) : null,
          st.confirm ? h('div', { class: 'tconfirm', text: st.confirm }) : null,
          h('div', { class: 'tst', text: st.t + (a.extra_minutes ? ' · +' + a.extra_minutes + ' Min.' : '') }));
        if (editSeats) {
          tile.addEventListener('dragstart', e => { dragging = a.id; e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', a.id); } catch (x) { } });
          tile.addEventListener('dragend', () => { setTimeout(() => { if (dragging) { dragging = null; renderTiles(); } }, 50); });
        } else tile.addEventListener('click', () => (a.status === 'joined' && needAdmit() && !a.admitted) ? admitDialog(a) : tileMenu(a));
        cell.append(tile);
      }
      grid.append(cell);
    }
    const sum = {
      schreibt: attempts.filter(a => a.status === 'active').length,
      weg: attempts.filter(a => a.visibility === 'hidden' && a.hidden_since && a.status !== 'submitted').length,
      mit: attempts.filter(a => a.leave_count > 0).length,
      ab: attempts.filter(a => a.status === 'submitted').length
    };
    const colsIn = h('input', { type: 'number', min: '2', max: '12', value: cols, style: 'width:60px' });
    colsIn.addEventListener('change', () => { LS.set('cols_' + cur.id, Math.max(2, Math.min(12, Number(colsIn.value) || 6))); renderTiles(); });
    rc(el.table,
      h('div', { class: 'row' },
        h('h3', { text: 'Live' }),
        h('span', { class: 'small muted', text: sum.schreibt + ' schreiben · ' + sum.weg + ' gerade weg · ' + sum.mit + ' mit Verlassen · ' + sum.ab + ' abgegeben · ' + fmtT(new Date().toISOString()) }),
        h('span', { class: 'spacer' }),
        h('button', { class: 'secondary small', onclick: () => { LS.set('sound', !soundOn()); if (soundOn()) beep(); renderTiles(); } }, soundOn() ? '🔔 Ton an' : '🔕 Ton aus'),
        h('button', { class: 'secondary small', onclick: editNames }, 'Namen eintragen'),
        h('button', { class: (editSeats ? '' : 'secondary ') + 'small', onclick: () => { editSeats = !editSeats; renderTiles(); } }, editSeats ? 'Sitzplan fertig' : 'Sitzplan anordnen')),
      editSeats ? h('div', { class: 'row small muted', style: 'margin:6px 0' }, 'Kacheln mit der Maus auf einen anderen Platz ziehen. Spalten: ', colsIn) : null,
      attempts.length ? grid : h('p', { class: 'muted', text: 'Noch keine Codes erzeugt.' }),
      h('p', { class: 'small muted', text: 'Rot blinkend: gerade nicht auf der Seite · Orange: war schon weg · Grün: schreibt · Blau: abgegeben · Zahl oben rechts: wie oft verlassen · ⚠ unten rechts: Auffälligkeit (Fenster verkleinert, Vollbild verlassen, Einfügen …; zählt nicht als Verlassen) · Orange mit Kennwort: wartet auf deine Freigabe am Platz (antippen) · 🚨 Rot: Alarm (KI-Agent/automatisierter Browser, Code auf weiterem Gerät, unmenschliches Tippen). Namen und Sitzplan bleiben nur in diesem Browser.' }));
  }

  // ----- Namensliste: Codes automatisch erzeugen und zuweisen -----
  function pasteNames() {
    const ta = h('textarea', { rows: '14', placeholder: 'Ein Name pro Zeile, z. B. aus der Klassenliste kopiert' });
    const sort = h('input', { type: 'checkbox' }); sort.checked = true;
    const info = h('div', { class: 'small muted' });
    const btn = h('button', null, 'Codes zuweisen');
    const parse = () => {
      const seen = new Set();
      let list = ta.value.split(/\r?\n|;|\t/).map(x => x.replace(/^\s*\d+[.)]?\s+/, '').trim()).filter(x => x && !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase()));
      if (sort.checked) list = list.sort((a, b) => a.localeCompare(b, 'de'));
      return list;
    };
    const upd = () => {
      const list = parse(), N = names();
      const free = attempts.filter(a => !N[a.id] && a.status === 'new').length;
      const neu = Math.max(0, list.length - free);
      info.textContent = list.length + ' Namen · ' + free + ' freie Codes vorhanden · ' + neu + ' neue Codes werden erzeugt';
    };
    ta.addEventListener('input', upd); sort.addEventListener('change', upd);
    const ov = modal('Namensliste einfügen',
      h('p', { class: 'small muted', text: 'Jeder Name bekommt einen eigenen Code. Fehlende Codes werden automatisch erzeugt. Die Namen bleiben nur in diesem Browser.' }),
      ta, h('label', { class: 'check' }, sort, h('span', { text: 'alphabetisch sortieren' })), info, h('div', { style: 'height:8px' }), btn);
    btn.addEventListener('click', async () => {
      const list = parse(); if (!list.length) return;
      btn.disabled = true; btn.textContent = 'Wird erzeugt …';
      let N = names();
      let free = attempts.filter(a => !N[a.id] && a.status === 'new').sort((x, y) => x.label.localeCompare(y.label));
      const need = list.length - free.length;
      if (need > 0) {
        const { error } = await sb.rpc('teacher_create_attempts', { p_exam: cur.id, p_count: need });
        if (error) { btn.disabled = false; btn.textContent = 'Codes zuweisen'; return alert('Fehler: ' + error.message); }
        await loadAttempts();
        N = names();
        free = attempts.filter(a => !N[a.id] && a.status === 'new').sort((x, y) => x.label.localeCompare(y.label));
      }
      list.forEach((n, i) => { if (free[i]) N[free[i].id] = n; });
      LS.set('names_' + cur.id, N);
      ov.remove();
      if (el.codes) el.codes.dataset.built = '';
      renderLive();
    });
    setTimeout(() => ta.focus(), 50);
    upd();
  }

  // ----- Codes am Beamer -----
  let beamer = null;
  function openBeamer() {
    beamer = h('div', { class: 'beamer' });
    document.body.append(beamer);
    document.addEventListener('keydown', escBeamer);
    renderBeamer();
  }
  function escBeamer(e) { if (e.key === 'Escape') closeBeamer(); }
  function closeBeamer() { if (beamer) beamer.remove(); beamer = null; document.removeEventListener('keydown', escBeamer); }
  function renderBeamer() {
    if (!beamer) return;
    const list = attempts.slice().sort((x, y) => {
      const a = nameOf(x), b = nameOf(y);
      if (a && b) return a.localeCompare(b, 'de'); if (a) return -1; if (b) return 1; return x.label.localeCompare(y.label);
    });
    const joined = attempts.filter(a => a.status !== 'new').length;
    const qr = h('div', { class: 'bqr' });
    try {
      const q = window.qrcode(0, 'M'); q.addData(STUDENT_URL); q.make();
      qr.innerHTML = q.createSvgTag({ cellSize: 8, margin: 2, scalable: true });
    } catch (e) { qr.textContent = ''; }
    rc(beamer,
      h('div', { class: 'row', style: 'align-items:flex-start;gap:24px' },
        qr,
        h('div', null,
          h('div', { style: 'font-size:1.3rem', text: '1. QR-Code scannen oder Adresse eingeben:' }),
          h('div', { class: 'blink-url', text: STUDENT_URL.replace(/^https?:\/\//, '') }),
          h('div', { style: 'font-size:1.3rem;margin-top:6px', text: '2. Deinen Code eingeben.' }),
          h('div', { class: 'muted', style: 'margin-top:6px', text: joined + ' von ' + attempts.length + ' angemeldet' })),
        h('span', { class: 'spacer' }),
        h('button', { class: 'secondary', onclick: closeBeamer }, 'Schließen (Esc)')),
      h('div', { class: 'bgrid' }, list.map(a => h('div', { class: 'bcard' + (a.status !== 'new' ? ' done' : '') },
        h('div', { class: 'bname', text: nameOf(a) || 'Nr. ' + a.label }),
        h('div', { class: 'bcode', text: a.code }),
        a.status !== 'new' ? h('div', { class: 'small', text: '✓ angemeldet' }) : null))));
  }

  const needAdmit = () => ((cur && cur.settings) || {}).admit !== 'off';
  function admitDialog(a) {
    let ov = null;
    const go = async () => {
      const { error } = await sb.from('attempts').update({ admitted: true }).eq('id', a.id);
      if (error) return alert('Fehler: ' + error.message);
      ov.remove(); await loadAttempts(); renderLive();
    };
    ov = modal('Nr. ' + a.label + (nameOf(a) ? ' – ' + nameOf(a) : '') + ' freigeben',
      h('p', { text: 'Vergleiche das Kennwort auf dem Gerät am Platz mit diesem hier:' }),
      h('div', { class: 'bigcode', text: a.confirm_code || '–' }),
      dev[a.id] ? h('p', { class: 'small center', text: 'Gerät: ' + devText(dev[a.id]) }) : null,
      h('p', { class: 'small muted', text: 'Erst nach der Freigabe bekommt das Gerät die Aufgaben. Stimmt das Kennwort nicht oder sitzt dort niemand, nicht freigeben.' }),
      h('div', { class: 'row', style: 'margin-top:10px' },
        h('button', { onclick: go }, 'Stimmt – freigeben'),
        h('button', { class: 'secondary', onclick: () => { ov.remove(); tileMenu(a); } }, 'Weitere Optionen'),
        h('button', { class: 'secondary', onclick: () => ov.remove() }, 'Abbrechen')));
  }
  function tileMenu(a) {
    const orph = orphans.filter(o => o.attempt_id === a.id);
    const nm = h('input', { type: 'text', value: nameOf(a), placeholder: 'Name', style: 'width:220px' });
    let ov = null;
    const close = () => ov && ov.remove();
    ov = modal('Nr. ' + a.label + (nameOf(a) ? ' – ' + nameOf(a) : '') + ' · Code ' + a.code,
      h('div', { class: 'row' }, nm, h('button', { class: 'small', onclick: () => { setName(a, nm.value.trim()); close(); renderTiles(); } }, 'Name speichern')),
      h('p', { class: 'small muted', text: 'Status: ' + tileState(a).t + ' · Verlassen: ' + a.leave_count + ' · zuletzt gespeichert: ' + (a.answers_saved_at ? fmtT(a.answers_saved_at) : '–') }),
      h('div', { class: 'row' },
        h('button', { class: 'secondary', onclick: () => { close(); showLog(a); } }, 'Protokoll'),
        (a.status === 'active' || a.status === 'paused') ? h('button', { class: 'secondary', onclick: () => { close(); togglePause(a); } }, a.status === 'paused' ? 'Freigeben' : 'Pausieren') : null,
        a.status !== 'submitted' ? h('button', { class: 'secondary', onclick: () => { close(); addTime(a); } }, '+ Zeit') : null,
        a.status !== 'submitted' && a.status !== 'new' ? h('button', { class: 'secondary', onclick: () => { close(); switchDevice(a); } }, 'Gerät wechseln') : null,
        orph.length ? h('button', { class: 'danger', onclick: () => { close(); showOrphans(a, orph); } }, 'Fassung altes Gerät') : null));
    setTimeout(() => nm.focus(), 50);
  }

  function editNames() {
    const inputs = attempts.map(a => { const i = h('input', { type: 'text', value: nameOf(a), style: 'width:220px' }); i.dataset.id = a.id; return [a, i]; });
    const ov = modal('Namen eintragen',
      h('p', { class: 'small muted', text: 'Die Namen werden nur in diesem Browser gespeichert, nicht auf dem Server. Sie erscheinen auf den Kacheln und auf deiner Codeliste.' }),
      h('table', null, h('tr', null, ['Nr', 'Code', 'Name'].map(t => h('th', { text: t }))),
        inputs.map(([a, i]) => h('tr', null, h('td', { text: a.label }), h('td', { style: 'font-family:monospace', text: a.code }), h('td', null, i)))),
      h('div', { style: 'height:10px' }),
      h('button', { onclick: () => { for (const [a, i] of inputs) setName(a, i.value.trim()); ov.remove(); renderTiles(); } }, 'Speichern'));
  }

  function liveStatus(a) {
    if (a.status === 'submitted') return { t: 'abgegeben ' + fmtHM(a.submitted_at), c: 'ok' };
    if (a.status === 'new') return { t: 'nicht angemeldet', c: 'muted' };
    if (cur.status === 'closed') return { t: 'Abgabe ausstehend', c: 'warn' };
    if (a.status === 'paused') return { t: 'pausiert', c: 'bad' };
    if (a.visibility === 'hidden' && a.hidden_since) return { t: 'nicht auf der Seite seit ' + ago(a.hidden_since), c: 'bad' };
    const stale = a.last_seen && Date.now() - Date.parse(a.last_seen) > 30000;
    if (stale) return { t: 'Verbindung unklar (letzte Meldung vor ' + ago(a.last_seen) + ')', c: 'warn' };
    if (a.status === 'joined') return { t: 'angemeldet, wartet', c: 'muted' };
    return { t: 'schreibt', c: 'ok' };
  }

  async function setStatus(st) {
    const upd = { status: st };
    if (st === 'running') upd.started_at = new Date().toISOString();
    if (st === 'closed') upd.closed_at = new Date().toISOString();
    if (st === 'running' && cur.started_at) delete upd.started_at;
    const { error } = await sb.from('exams').update(upd).eq('id', cur.id);
    if (error) return alert('Fehler: ' + error.message);
    await refreshExam(); renderLive();
  }
  async function togglePause(a, confirmed) {
    const pausing = a.status !== 'paused';
    if (!pausing && !confirmed) {
      const { data } = await sb.from('events').select('*').eq('attempt_id', a.id).order('server_time', { ascending: false }).limit(12);
      const rows = (data || []).filter(e => e.type !== 'device').reverse();
      let ov = null;
      ov = modal('Nr. ' + a.label + (nameOf(a) ? ' – ' + nameOf(a) : '') + ' freigeben?',
        h('p', { class: 'small muted', text: 'Das ist zuletzt passiert (Uhrzeiten vom Gerät):' }),
        rows.length ? h('table', null, rows.map(e => h('tr', { class: ALARM.includes(e.type) ? 'alert' : '' },
          h('td', { text: fmtT(e.client_time || e.server_time) }),
          h('td', { text: (e.type === 'return' && e.detail && e.detail.kurz ? 'zurückgekehrt (sehr kurz)' : (EV[e.type] || e.type)) + (e.duration_ms ? ' · ' + Math.round(e.duration_ms / 1000) + ' s' : '') }),
          h('td', { text: evExtra(e) })))) : h('p', { text: 'Keine Ereignisse.' }),
        dev[a.id] ? h('p', { class: 'small', text: 'Gerät: ' + devText(dev[a.id]) }) : null,
        h('div', { class: 'row', style: 'margin-top:10px' },
          h('button', { onclick: () => { ov.remove(); togglePause(a, true); } }, 'Freigeben'),
          h('button', { class: 'secondary', onclick: () => ov.remove() }, 'Gesperrt lassen')));
      return;
    }
    const { error } = await sb.from('attempts').update({ status: pausing ? 'paused' : 'active', paused_by: pausing ? 'teacher' : null }).eq('id', a.id);
    if (error) return alert('Fehler: ' + error.message);
    await loadAttempts(); renderLive();
  }
  async function addTime(a) {
    const m = prompt('Wie viele Minuten zusätzlich für Nr. ' + a.label + '? (aktuell +' + a.extra_minutes + ')', '5');
    if (m == null) return;
    const add = parseInt(m, 10); if (!add) return;
    const { error } = await sb.from('attempts').update({ extra_minutes: a.extra_minutes + add }).eq('id', a.id);
    if (error) return alert('Fehler: ' + error.message);
    await loadAttempts(); renderLive();
  }
  async function switchDevice(a) {
    if (!confirm('Gerät wechseln für Nr. ' + a.label + '?\nDer alte Zugang wird sofort beendet. Der Schüler macht auf dem neuen Gerät mit einem neuen Code beim letzten Serverstand weiter.')) return;
    const { data, error } = await sb.rpc('teacher_switch_device', { p_attempt: a.id });
    if (error) return alert('Fehler: ' + error.message);
    await loadAttempts(); el.codes.dataset.built = ''; renderLive();
    modal('Neuer Code für Nr. ' + a.label, h('div', { class: 'bigcode', text: data }),
      h('p', { class: 'center', text: 'Auf dem Ersatzgerät ' + STUDENT_URL + ' öffnen und diesen Code eingeben.' }));
  }

  const EV = {
    leave: 'Seite verlassen', return: 'zurückgekehrt', blur: 'kurz Fokus weg (nicht gezählt)', paste: 'Einfügen versucht',
    copy: 'Kopieren versucht', fullscreen_exit: 'Vollbild verlassen', big_input: 'auffällige Eingabe',
    offline: 'Verbindung weg', online: 'Verbindung wieder da', device_switch: 'Gerätewechsel durch Lehrkraft',
    reload: 'Seite neu geladen (kurz, nicht gezählt)', resize: 'Fenster verkleinert',
    device: 'Gerät', automation: 'automatisierter Browser (KI-Agent?) abgewiesen', code_reuse: 'Code auf weiterem Gerät versucht',
    device_blocked: 'nicht erlaubtes Gerät abgewiesen', fast_typing: 'unmenschlich schnelles Tippen', after_return: 'Änderungen nach Rückkehr (Hinweis)'
  };
  function evExtra(e) {
    const d = e.detail || {};
    if (e.type === 'device' || e.type === 'automation' || e.type === 'code_reuse' || e.type === 'device_blocked') return devText(d) + (d.w ? ' · ' + d.w + '×' + d.h : '');
    if (e.type === 'resize') return (d.von || '') + ' → ' + (d.auf || '');
    if (e.type === 'fast_typing') return (d.zeichen_pro_s || '?') + ' Zeichen/s';
    if (e.type === 'after_return') {
      const nr = {}; for (const it of allItems(cur)) nr[it.id] = it.n;
      const f = [...new Set((d.felder || []).map(k => nr[k.replace(/__line$/, '')] || k))];
      return 'nach ' + d.weg_s + ' s weg: in ' + d.nach_s + ' s ' + f.length + ' Aufgabe(n) geändert (Nr. ' + f.join(', ') + ')';
    }
    return Object.entries(d).filter(([k]) => k !== 'kurz').map(([, v]) => v).join(', ');
  }
  async function showLog(a) {
    const { data, error } = await sb.from('events').select('*').eq('attempt_id', a.id).order('server_time');
    if (error) return alert('Fehler: ' + error.message);
    const rows = [];
    if (a.joined_at) rows.push(['angemeldet', fmtT(a.joined_at), '', '']);
    if (a.started_at) rows.push(['Prüfung begonnen', fmtT(a.started_at), '', '']);
    for (const e of data) {
      const t = e.client_time || e.server_time;
      const d = e.detail || {};
      const label = e.type === 'return' && d.kurz ? 'zurückgekehrt (sehr kurz, nicht gezählt)' : (EV[e.type] || e.type);
      const extra = evExtra(e);
      const dur = e.duration_ms == null ? '' : e.duration_ms < 1000 ? (e.duration_ms / 1000).toFixed(1).replace('.', ',') + ' s' : Math.round(e.duration_ms / 1000) + ' s';
      rows.push([label, fmtT(t), dur, extra, ALARM.includes(e.type)]);
    }
    if (a.submitted_at) rows.push(['abgegeben', fmtT(a.submitted_at), '', a.late ? 'nach Zeitende (Gerätezeit ' + fmtT(a.late_client_time) + ')' : '']);
    modal('Protokoll Nr. ' + a.label,
      h('p', { class: 'small muted', text: 'Uhrzeiten vom Schülergerät, Reihenfolge nach Eingang beim Server.' }),
      h('table', null, h('tr', null, ['Ereignis', 'Uhrzeit', 'Dauer', 'Details'].map(t => h('th', { text: t }))),
        rows.map(r => h('tr', { class: r[0] === 'Seite verlassen' || r[4] ? 'alert' : '' }, r.slice(0, 4).map(c => h('td', { text: c }))))));
  }
  function showOrphans(a, list) {
    const items = allItems(cur);
    modal('Fassung vom alten Gerät – Nr. ' + a.label,
      h('p', { class: 'small muted', text: 'Diese Stände kamen vom alten Gerät nach dem Gerätewechsel. Sie werden nicht automatisch übernommen.' }),
      list.map(o => h('div', { class: 'card' }, h('strong', { text: 'eingegangen ' + fmtT(o.received_at) + ' (Stand ' + o.rev + ')' }),
        h('table', null, items.map(it => h('tr', null, h('td', { text: it.n + '.' }), h('td', { text: answerText(it, o.answers[it.id]) })))))));
  }

  function printCodes() {
    const title = cur.title + (cur.class_label ? ' · ' + cur.class_label : '');
    const list = h('div', { class: 'pagebreak' },
      h('h2', { text: 'Codeliste (nur für die Lehrkraft): ' + title }),
      h('table', null, h('tr', null, ['Nr', 'Code', 'Name'].map(t => h('th', { text: t }))),
        attempts.map(a => h('tr', null, h('td', { text: a.label }), h('td', { style: 'font-family:monospace', text: a.code }), h('td', { text: nameOf(a) || '______________________________' })))));
    const slips = h('div', { class: 'slips' }, attempts.map(a => h('div', { class: 'slip' },
      h('div', { class: 'small', text: title + ' · Nr. ' + a.label + (nameOf(a) ? ' · ' + nameOf(a) : '') }),
      h('div', { class: 'c', text: a.code }),
      h('div', { class: 'small', text: STUDENT_URL }))));
    printHtml([list, slips]);
  }

  // ----- Auswertung -----
  const lineKey = it => it.id + '__line';
  const itemMax = it => { const k = cur.answer_key[it.id] || {}; return Number(k.points == null ? 1 : k.points) + Number(k.line_points || 0); };
  function normLine(t) {
    return String(t == null ? '' : t).toLowerCase()
      .replace(/\s*(–|—|to|bis|,|\/|&|and|und)\s*/g, '-').replace(/[^0-9-]/g, '').replace(/-+/g, '-');
  }
  function lev(a, b) {
    if (Math.abs(a.length - b.length) > 2) return 9;
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1); // Buchstabendreher
    }
    return d[a.length][b.length];
  }
  function answerText(it, v, a) {
    let t;
    if (v === undefined || v === null || v === '') t = '–';
    else if (it.type === 'mc') t = (typeof v === 'number' ? String.fromCharCode(97 + v) + ') ' + ((it.options || [])[v] || '') : String(v));
    else if (it.type === 'tf') t = v === true ? 'True' : v === false ? 'False' : String(v);
    else t = String(v);
    if (it.type === 'tf' && Number(it.line_points || 0) > 0 && a) t += ' · Zeile ' + (((a.answers || {})[lineKey(it)]) || '–');
    return t;
  }
  function solutionText(it) {
    const k = cur.answer_key[it.id] || {};
    if (it.type === 'gap') return (k.solutions || []).join(' | ');
    if (it.type === 'mc') return String.fromCharCode(97 + k.solution) + ') ' + ((it.options || [])[k.solution] || '');
    if (it.type === 'tf') return (k.solution ? 'True' : 'False') + (Number(k.line_points || 0) > 0 ? ' · Zeile ' + (k.lines || []).join(' / ') : '');
    return '';
  }
  function totals(a) {
    const items = allItems(cur);
    let max = 0, got = Number(a.auto_total || 0);
    for (const it of items) max += itemMax(it);
    for (const it of items.filter(i => i.type === 'writing')) got += Number((a.manual_scores || {})[it.id] || 0);
    return { got, max };
  }

  async function setOverride(it, field, key, val) {
    const k = JSON.parse(JSON.stringify(cur.answer_key));
    k[it.id][field] = Object.assign({}, k[it.id][field] || {}, { [key]: val });
    const { error } = await sb.from('exams').update({ answer_key: k }).eq('id', cur.id);
    if (error) return alert('Fehler: ' + error.message);
    const r = await sb.rpc('teacher_regrade', { p_exam: cur.id });
    if (r.error) return alert('Fehler: ' + r.error.message);
    await refreshExam(); await loadAttempts(); renderEval();
  }

  // Gruppierte Antworten mit Knöpfen richtig / halb / falsch
  function reviewTable(it, field, groups, full, isCorrect, spellCheck) {
    const ov = (cur.answer_key[it.id] || {})[field] || {};
    const rows = [...groups.entries()].sort((x, y) => y[1].n - x[1].n).map(([key, g]) => {
      if (key === '') return h('tr', null, h('td', { class: 'muted', text: '(leer)' }), h('td', { text: g.n + '×' }), h('td'), h('td'));
      const auto = isCorrect(key) ? full : 0;
      const val = ov[key] != null ? Number(ov[key]) : auto;
      const label = val >= full ? 'richtig' : val > 0 ? 'halb' : 'falsch';
      const spell = val === 0 && spellCheck && spellCheck(key);
      const btn = (txt, v) => h('button', { class: 'small ' + (val === v ? '' : 'secondary'), onclick: () => setOverride(it, field, key, v) }, txt);
      return h('tr', { class: spell ? 'spell' : '' },
        h('td', { class: label === 'richtig' ? 'sol' : label === 'halb' ? '' : 'wrong', text: g.raw }),
        h('td', { text: g.n + '×' }),
        h('td', { class: 'small' }, label + ' (' + String(val).replace('.', ',') + ' P.)' + (ov[key] != null ? ' · von dir' : ''), spell ? h('div', { class: 'small', text: 'Rechtschreibfehler?' }) : null),
        h('td', null, h('div', { class: 'row' }, btn('richtig', full), btn('halb', full / 2), btn('falsch', 0))));
    });
    return h('table', null, h('tr', null, ['Antwort', 'Anzahl', 'Bewertung', ''].map(t => h('th', { text: t }))), rows);
  }

  function renderEval() {
    const items = allItems(cur);
    const writing = items.filter(i => i.type === 'writing' && itemMax(i) > 0);
    const sub = attempts.filter(a => a.status === 'submitted');
    const autoMax = items.filter(i => i.type !== 'writing').reduce((s, it) => s + itemMax(it), 0);
    const nm = a => { const n = (LS.get('names_' + cur.id, {}))[a.id]; return n ? a.label + ' ' + n : a.label; };

    // Ergebnistabelle
    const rows = attempts.filter(a => a.status !== 'new').map(a => {
      const t = totals(a);
      const wInputs = writing.map(it => {
        const inp = h('input', { type: 'number', min: '0', max: String(itemMax(it)), step: '0.5', value: (a.manual_scores || {})[it.id] ?? '' });
        inp.addEventListener('change', async () => {
          const ms = Object.assign({}, a.manual_scores || {}); if (inp.value === '') delete ms[it.id]; else ms[it.id] = Number(inp.value);
          const { error } = await sb.from('attempts').update({ manual_scores: ms }).eq('id', a.id);
          if (error) return alert('Fehler: ' + error.message);
          a.manual_scores = ms; renderEval();
        });
        return h('td', null, inp);
      });
      const fb = h('textarea', { rows: '2', value: a.feedback || '' });
      fb.addEventListener('change', async () => {
        const { error } = await sb.from('attempts').update({ feedback: fb.value }).eq('id', a.id);
        if (error) alert('Fehler: ' + error.message); else a.feedback = fb.value;
      });
      return h('tr', null, h('td', { text: nm(a) }),
        h('td', { class: 'small', text: a.status === 'submitted' ? 'abgegeben ' + fmtHM(a.submitted_at) + (a.late ? ' (nach Zeitende)' : '') : 'nicht abgegeben' }),
        h('td', { text: a.leave_count }),
        h('td', { text: a.auto_total != null ? String(a.auto_total).replace('.', ',') + ' / ' + autoMax : '–' }),
        ...wInputs, h('td', null, fb), h('td', null, h('strong', { text: String(t.got).replace('.', ',') + ' / ' + t.max })),
        h('td', null, h('button', { class: 'secondary small', onclick: () => printReturn([a]) }, 'Rückgabe drucken')));
    });

    // Nachbewertung: Lücken
    const gapCards = items.filter(i => i.type === 'gap').map(it => {
      const k = cur.answer_key[it.id] || {}; const cs = !!k.case_sensitive;
      const groups = new Map();
      for (const a of sub) {
        const raw = (a.answers || {})[it.id]; const key = norm(raw, cs);
        if (!groups.has(key)) groups.set(key, { raw: raw == null ? '' : String(raw).trim(), n: 0 });
        groups.get(key).n++;
      }
      const sols = (k.solutions || []).map(x => norm(x, cs));
      const spell = key => sols.some(x => x.length >= 3 && lev(key.toLowerCase(), x.toLowerCase()) <= (x.length >= 8 ? 2 : 1));
      const open = [...groups.keys()].some(key => key !== '' && !sols.includes(key) && (k.overrides || {})[key] == null);
      return h('details', { class: 'card', open: open && sub.length ? true : null },
        h('summary', null, h('strong', { text: it.n + '. ' }), it.prompt || it.id, h('span', { class: 'muted small', text: '  Lösung: ' + (k.solutions || []).join(' | ') })),
        reviewTable(it, 'overrides', groups, Number(k.points == null ? 1 : k.points), key => sols.includes(key), spell));
    });

    // Nachbewertung: Zeilenangaben (nur Schüler mit richtiger True/False-Entscheidung)
    const lineCards = items.filter(i => i.type === 'tf' && Number((cur.answer_key[i.id] || {}).line_points || 0) > 0).map(it => {
      const k = cur.answer_key[it.id];
      const groups = new Map();
      for (const a of sub) {
        if ((a.answers || {})[it.id] !== k.solution) continue;
        const raw = (a.answers || {})[lineKey(it)]; const key = normLine(raw);
        if (!groups.has(key)) groups.set(key, { raw: raw == null ? '' : String(raw).trim(), n: 0 });
        groups.get(key).n++;
      }
      const ok = (k.lines || []).map(normLine);
      return h('details', { class: 'card' },
        h('summary', null, h('strong', { text: it.n + '. ' }), it.prompt || it.id, h('span', { class: 'muted small', text: '  ' + (k.solution ? 'True' : 'False') + ', Zeile ' + (k.lines || []).join(' / ') })),
        groups.size ? reviewTable(it, 'line_overrides', groups, Number(k.line_points), key => ok.includes(key), null) : h('p', { class: 'small muted', text: 'Noch keine richtigen True/False-Antworten.' }));
    });

    // Antworten lesen (Writing, Reflexion, Auswahl ohne Punkte)
    const readCards = items.filter(i => i.type === 'writing' || (i.type === 'mc' && itemMax(i) === 0)).map(it => {
      if (it.type === 'mc') {
        const cnt = (it.options || []).map((o, i) => [o, sub.filter(a => (a.answers || {})[it.id] === i)]);
        return h('details', { class: 'card' }, h('summary', null, h('strong', { text: it.n + '. ' }), it.prompt || ''),
          cnt.map(([o, list]) => h('p', null, h('strong', { text: o + ': ' + list.length }), ' ', h('span', { class: 'small muted', text: list.map(nm).join(', ') }))));
      }
      return h('details', { class: 'card' }, h('summary', null, h('strong', { text: it.n + '. ' }), it.prompt || ''),
        sub.map(a => h('div', { style: 'margin:8px 0;padding-bottom:8px;border-bottom:1px solid #eee' },
          h('div', { class: 'small muted', text: 'Nr. ' + nm(a) }),
          h('div', { style: 'white-space:pre-wrap', text: (a.answers || {})[it.id] || '(leer)' }))));
    });

    rc(el.body,
      h('div', { class: 'card' }, h('div', { class: 'row' },
        h('button', { class: 'small', onclick: async () => { const { error } = await sb.rpc('teacher_regrade', { p_exam: cur.id }); if (error) return alert(error.message); await loadAttempts(); renderEval(); } }, 'Neu berechnen'),
        h('button', { class: 'secondary small', onclick: exportResults }, 'Ergebnisse (CSV)'),
        h('button', { class: 'secondary small', onclick: exportLog }, 'Protokoll (CSV)'),
        h('button', { class: 'small', onclick: exportForClaude }, 'Für Claude exportieren'),
        items.some(i => i.type === 'writing') ? h('button', { class: 'secondary small', onclick: exportWriting }, 'Texte (TXT)') : null,
        h('button', { class: 'secondary small', disabled: !sub.length, onclick: () => printReturn(sub) }, 'Alle Rückgabe-Fassungen drucken'),
        h('span', { class: 'spacer' }),
        h('button', { class: 'secondary small', onclick: resetExam }, 'Prüfung zurücksetzen …'),
        h('button', { class: 'danger small', onclick: deleteExam }, 'Prüfungsdaten löschen'))),
      h('div', { class: 'card scroll' }, h('h3', { text: 'Ergebnisse (' + sub.length + ' abgegeben)' }),
        h('table', null, h('tr', null, ['Nr', 'Abgabe', 'Verlassen', 'Auto-Punkte', ...writing.map(w => 'Writing ' + w.n + '. (/' + itemMax(w) + ')'), 'Feedback', 'Gesamt', ''].map(t => h('th', { text: t }))), rows)),
      gapCards.length ? h('h2', { text: 'Lücken nachbewerten' }) : null,
      gapCards.length ? h('p', { class: 'small muted', text: 'Alle abgegebenen Antworten pro Lücke. Gelb markiert: nur ein Buchstabe (bei langen Wörtern zwei) anders als die Lösung. Deine Entscheidung gilt für alle Schüler mit derselben Antwort; der Originalwortlaut bleibt erhalten.' }) : null,
      ...gapCards,
      lineCards.length ? h('h2', { text: 'Zeilenangaben nachbewerten' }) : null,
      ...lineCards,
      readCards.length ? h('h2', { text: 'Antworten lesen' }) : null,
      ...readCards);
  }

  function exportResults() {
    const items = allItems(cur);
    const names = LS.get('names_' + cur.id, {});
    const head = ['Nr', 'Name', 'Code', 'Status', 'Abgabe', 'nach Zeitende', 'Verlassen', ...items.map(it => it.n + '. ' + it.id + ' (/' + itemMax(it) + ')'), 'Auto-Punkte', 'Gesamt', 'Max', 'Feedback'];
    const rows = attempts.map(a => {
      const t = totals(a);
      return [a.label, names[a.id] || '', a.code, a.status, a.submitted_at ? fmtD(a.submitted_at) : '', a.late ? 'ja' : '', a.leave_count,
        ...items.map(it => it.type === 'writing' ? ((a.manual_scores || {})[it.id] ?? '') : ((a.auto_scores || {})[it.id] ?? '')),
        a.auto_total ?? '', t.got, t.max, a.feedback || ''];
    });
    download('Noten ' + fileSafe(cur.title) + ' ' + fileSafe(cur.class_label) + '.csv', csv([head, ...rows]), 'text/csv;charset=utf-8');
  }
  async function exportForClaude() {
    const withNames = confirm('Namen mit exportieren?\n\nOK = mit Namen, Abbrechen = nur Nummern (empfohlen, wenn du die Datei an Claude gibst).');
    const items = allItems(cur);
    const ids = attempts.map(a => a.id);
    const { data: evs, error } = ids.length ? await sb.from('events').select('*').in('attempt_id', ids).order('server_time') : { data: [] };
    if (error) return alert('Fehler: ' + error.message);
    const N = LS.get('names_' + cur.id, {});
    const who = a => 'Nr. ' + a.label + (withNames && N[a.id] ? ' (' + N[a.id] + ')' : '');
    const cell = v => String(v == null ? '' : v).replace(/\|/g, '/').replace(/\n+/g, ' ');
    const sec = ms => { const s = Math.round(ms / 1000); return s < 60 ? s + ' s' : Math.floor(s / 60) + ' min ' + (s % 60) + ' s'; };
    const choice = items.filter(i => i.type === 'mc' && itemMax(i) === 0);   // z. B. Gerät, Rolle
    const texts = items.filter(i => i.type === 'writing');
    const scored = items.filter(i => itemMax(i) > 0);
    const autoMax = scored.filter(i => i.type !== 'writing').reduce((x, i) => x + itemMax(i), 0);
    const stat = a => {
      const e = evs.filter(x => x.attempt_id === a.id);
      const ret = e.filter(x => x.type === 'return' && !(x.detail && x.detail.kurz));
      return {
        leaves: a.leave_count, away: ret.reduce((x, r) => x + (r.duration_ms || 0), 0),
        blur: e.filter(x => x.type === 'blur').length, paste: e.filter(x => x.type === 'paste' || x.type === 'copy').length,
        big: e.filter(x => x.type === 'big_input').length, reload: e.filter(x => x.type === 'reload').length,
        al: e.filter(x => ALARM.includes(x.type)).length, ar: e.filter(x => x.type === 'after_return').length, dv: (e.filter(x => x.type === 'device').pop() || {}).detail, fs: e.filter(x => x.type === 'fullscreen_exit').length, rs: e.filter(x => x.type === 'resize').length, off: e.filter(x => x.type === 'offline').length, sw: e.filter(x => x.type === 'device_switch').length, e
      };
    };
    let md = '# Auswertung: ' + cur.title + (cur.class_label ? ' (' + cur.class_label + ')' : '') + '\n\n';
    md += 'Exportiert am ' + fmtD(new Date().toISOString()) + ' · ' + attempts.length + ' Codes, ' + attempts.filter(a => a.status === 'submitted').length + ' abgegeben · Modus beim Verlassen: ' + ((cur.settings || {}).leave_mode || 'warn') + '\n\n';
    md += '## Aufgaben und Lösungen\n\n';
    for (const it of items) {
      const p = itemMax(it);
      md += '- **' + it.n + '. ' + it.id + '** (' + it.type + (p ? ', ' + p + ' P.' : ', ohne Punkte') + '): ' + cell(it.prompt) + (solutionText(it) ? ' → Lösung: ' + solutionText(it) : '') + '\n';
    }
    md += '\n## Übersicht pro Schüler\n\n';
    const head = ['Schüler', 'Gerät (erkannt)', ...choice.map(c => cell(c.prompt)), 'Status', 'Punkte (/' + autoMax + ')', 'Verlassen', 'Zeit weg gesamt', 'Fokus kurz weg', 'Kopieren/Einfügen versucht', 'auffällige Eingaben', 'Vollbild verlassen', 'Fenster verkleinert', 'offline', 'nach Rückkehr geändert', 'Alarme', 'neu geladen', 'Gerätewechsel'];
    md += '| ' + head.join(' | ') + ' |\n|' + head.map(() => '---').join('|') + '|\n';
    for (const a of attempts) {
      const t = stat(a);
      const row = [who(a), devText(t.dv) || '–', ...choice.map(c => { const v = (a.answers || {})[c.id]; return typeof v === 'number' ? (c.options || [])[v] : '–'; }),
        a.status === 'submitted' ? 'abgegeben ' + fmtHM(a.submitted_at) + (a.late ? ' (nach Zeitende)' : '') : a.status,
        a.auto_total == null ? '–' : String(a.auto_total).replace('.', ','), t.leaves, t.away ? sec(t.away) : '0', t.blur, t.paste, t.big, t.fs, t.rs, t.off, t.ar, t.al, t.reload, t.sw];
      md += '| ' + row.map(cell).join(' | ') + ' |\n';
    }
    md += '\n## Antworten pro Schüler (Punkte in Klammern)\n\n';
    for (const a of attempts.filter(x => x.status !== 'new')) {
      md += '### ' + who(a) + '\n\n';
      for (const it of scored.filter(i => i.type !== 'writing')) {
        const p = (a.auto_scores || {})[it.id];
        md += '- ' + it.n + '. ' + cell(answerText(it, (a.answers || {})[it.id], a)) + ' (' + (p == null ? '–' : String(p).replace('.', ',')) + '/' + itemMax(it) + ')\n';
      }
      const t = stat(a);
      const log = t.e.filter(x => ['leave', 'return', 'blur', 'paste', 'copy', 'big_input', 'reload', 'device_switch', 'fullscreen_exit', 'resize', 'offline', 'online', 'after_return', ...ALARM].includes(x.type))
        .map(x => fmtT(x.client_time || x.server_time) + ' ' + x.type + (x.duration_ms != null ? ' ' + sec(x.duration_ms) : '') + (x.detail && x.detail.art ? ' (' + x.detail.art + ')' : '') + (['resize', 'after_return', 'fast_typing', ...ALARM].includes(x.type) ? ' (' + evExtra(x) + ')' : '') + (x.detail && x.detail.kurz ? ' (sehr kurz)' : ''));
      if (log.length) md += '- Protokoll: ' + log.join('; ') + '\n';
      md += '\n';
    }
    if (texts.length) {
      md += '## Texte\n\n';
      for (const it of texts) {
        md += '### ' + it.n + '. ' + cell(it.prompt) + '\n\n';
        for (const a of attempts.filter(x => x.status !== 'new')) {
          const v = String((a.answers || {})[it.id] ?? '').trim();
          const role = choice.length ? choice.map(c => { const x = (a.answers || {})[c.id]; return typeof x === 'number' ? (c.options || [])[x] : null; }).filter(Boolean).join(', ') : '';
          md += '- **' + who(a) + (role ? ' – ' + role : '') + ':** ' + (v ? cell(v) : '(leer)') + '\n';
        }
        md += '\n';
      }
    }
    download('Auswertung ' + fileSafe(cur.title) + ' ' + fileSafe(cur.class_label) + '.md', md, 'text/markdown;charset=utf-8');
  }

  async function exportLog() {
    const ids = attempts.map(a => a.id);
    const { data, error } = await sb.from('events').select('*').in('attempt_id', ids).order('server_time');
    if (error) return alert('Fehler: ' + error.message);
    const lab = Object.fromEntries(attempts.map(a => [a.id, a.label]));
    const rows = data.map(e => [lab[e.attempt_id], EV[e.type] || e.type, fmtD(e.client_time || e.server_time) + ':' + new Date(e.client_time || e.server_time).getSeconds().toString().padStart(2, '0'),
      e.duration_ms != null ? Math.round(e.duration_ms / 1000) : '', e.detail ? JSON.stringify(e.detail) : '']);
    download('Protokoll ' + fileSafe(cur.title) + ' ' + fileSafe(cur.class_label) + '.csv', csv([['Nr', 'Ereignis', 'Zeit', 'Dauer (s)', 'Details'], ...rows]), 'text/csv;charset=utf-8');
  }
  function exportWriting() {
    const items = allItems(cur).filter(i => i.type === 'writing');
    let out = cur.title + (cur.class_label ? ' – ' + cur.class_label : '') + '\n\n';
    for (const it of items) {
      out += '##### Aufgabe ' + it.n + ': ' + (it.prompt || '') + '\n\n';
      for (const a of attempts.filter(x => x.status === 'submitted')) {
        const txt = (a.answers || {})[it.id] || '';
        const wc = txt.trim() ? txt.trim().split(/\s+/).length : 0;
        out += '=== Nr. ' + a.label + ' (' + wc + ' Wörter) ===\n' + (txt || '(leer)') + '\n\n';
      }
    }
    download('Text Writing ' + fileSafe(cur.title) + ' ' + fileSafe(cur.class_label) + '.txt', out);
  }

  function printReturn(list) {
    const items = allItems(cur);
    const pages = list.map((a, i) => {
      const t = totals(a);
      const rows = items.map(it => {
        const max = itemMax(it);
        if (it.type === 'writing' && max === 0) return null; // Reflexion ohne Punkte nicht auf die Rückgabe
        if (it.type === 'mc' && max === 0) return null;
        if (it.type === 'writing') {
          return h('tr', null, h('td', { text: it.n + '.' }), h('td', { colspan: '3' }, h('div', { text: it.prompt || '' }),
            h('div', { style: 'white-space:pre-wrap;margin-top:6px', text: (a.answers || {})[it.id] || '(auf Papier / leer)' })),
            h('td', { text: ((a.manual_scores || {})[it.id] ?? '–') + ' / ' + max }));
        }
        const p = Number((a.auto_scores || {})[it.id] || 0);
        return h('tr', null, h('td', { text: it.n + '.' }), h('td', { text: it.prompt || '' }),
          h('td', { class: p >= max ? 'sol' : 'wrong', text: answerText(it, (a.answers || {})[it.id], a) }),
          h('td', { text: p >= max ? '' : solutionText(it) }), h('td', { text: String(p).replace('.', ',') + ' / ' + max }));
      });
      return h('div', { class: i < list.length - 1 ? 'pagebreak' : '' },
        h('h2', { text: cur.title + (cur.class_label ? ' · ' + cur.class_label : '') }),
        h('p', { text: 'Nr. ' + a.label + '    Name: ' + ((LS.get('names_' + cur.id, {}))[a.id] || '______________________________') }),
        h('p', { class: 'small', text: 'Abgegeben: ' + fmtD(a.submitted_at) }),
        h('table', null, h('tr', null, ['Nr', 'Aufgabe', 'Deine Antwort', 'Richtig wäre', 'Punkte'].map(x => h('th', { text: x }))), rows),
        h('p', null, h('strong', { text: 'Gesamt: ' + String(t.got).replace('.', ',') + ' / ' + t.max + ' Punkte' })),
        a.feedback ? h('div', null, h('strong', { text: 'Feedback: ' }), h('div', { style: 'white-space:pre-wrap', text: a.feedback })) : null);
    });
    printHtml(pages);
  }

  // Für Tests und Wiederholungen: Aufgaben bleiben, Eingaben (und auf Wunsch Codes) werden gelöscht
  function resetExam() {
    let ov = null;
    const run = async keep => {
      if (!confirm(keep ? 'Alle Antworten, Punkte und Protokolle dieser Prüfung löschen? Die Codes und Namen bleiben.\nDas kann nicht rückgängig gemacht werden.'
                        : 'Alle Codes, Antworten, Punkte und Protokolle dieser Prüfung löschen?\nDas kann nicht rückgängig gemacht werden.')) return;
      const { error } = await sb.rpc('teacher_reset_exam', { p_exam: cur.id, p_keep_codes: keep });
      if (error) return alert('Fehler: ' + error.message);
      if (!keep) { LS.set('names_' + cur.id, {}); LS.set('seat_' + cur.id, {}); }
      ov.remove();
      await refreshExam(); await loadAttempts(); tab = 'live'; renderExam();
    };
    ov = modal('Prüfung zurücksetzen',
      h('p', { text: 'Die Aufgaben und Einstellungen bleiben erhalten, die Prüfung steht danach wieder auf „Entwurf“.' }),
      h('p', { class: 'small muted', text: 'Tipp: Ergebnisse vorher unter „Auswertung“ exportieren, falls du sie noch brauchst.' }),
      h('div', { class: 'row', style: 'margin-top:10px' },
        h('button', { onclick: () => run(true) }, 'Eingaben löschen, Codes behalten'),
        h('button', { class: 'danger', onclick: () => run(false) }, 'Alles löschen (auch Codes)'),
        h('button', { class: 'secondary', onclick: () => ov.remove() }, 'Abbrechen')));
  }

  async function deleteExam() {
    if (!confirm('Alle Daten dieser Prüfung endgültig löschen (Aufgaben, Codes, Antworten, Protokoll)?\nVorher exportieren! Das kann nicht rückgängig gemacht werden.')) return;
    if (prompt('Zur Sicherheit LÖSCHEN eintippen:') !== 'LÖSCHEN') return;
    const { error } = await sb.from('exams').delete().eq('id', cur.id);
    if (error) return alert('Fehler: ' + error.message);
    showExams();
  }

  init();
})();
