/* Lehrer-Ansicht der Prüfungs-App */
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
    const q = v => { const s = v == null ? '' : String(v); return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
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
      h('span', { class: 'brand', text: 'Prüfungen' }),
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
          else if (it.type === 'tf') { if (typeof it.solution !== 'boolean') problems.push(it.id + ': Lösung true/false fehlt'); sol = it.solution ? 'True' : 'False'; auto += pts; }
          else if (it.type === 'writing') { sol = '(Lehrkraft bewertet)'; writing += pts; }
          else problems.push(it.id + ': unbekannter Typ ' + it.type);
          return h('tr', null, h('td', { text: n + '.' }), h('td', { text: it.id }), h('td', { text: it.type }),
            h('td', null, it.prompt || '', it.options ? h('div', { class: 'small muted', text: it.options.map((o, i) => String.fromCharCode(97 + i) + ') ' + o).join('   ') }) : null),
            h('td', { class: 'sol', text: sol }), h('td', { text: pts }));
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
    poll = setInterval(async () => { if (tab === 'live') { await refreshExam(); await loadAttempts(); renderLive(); } }, 4000);
  }
  function stopPoll() { clearInterval(poll); poll = null; }
  async function refreshExam() {
    const { data, error } = await sb.from('exams').select('*').eq('id', cur.id).single();
    online = !error; if (data) cur = data;
  }
  async function loadAttempts() {
    const { data, error } = await sb.from('attempts').select('*').eq('exam_id', cur.id).order('label');
    online = !error;
    if (data) attempts = data;
    const ids = attempts.map(a => a.id);
    if (ids.length) {
      const o = await sb.from('orphan_drafts').select('*').in('attempt_id', ids).order('received_at');
      orphans = o.data || [];
    } else orphans = [];
  }

  const el = {};
  function renderExam() {
    const tabs = h('div', { class: 'tabs' },
      h('button', { class: tab === 'live' ? 'active' : '', onclick: () => { tab = 'live'; renderExam(); } }, 'Durchführung'),
      h('button', { class: tab === 'eval' ? 'active' : '', onclick: async () => { tab = 'eval'; await loadAttempts(); renderExam(); } }, 'Auswertung'));
    el.body = h('div');
    app.replaceChildren(topbar(), h('div', { class: 'wrap wide' },
      h('div', { class: 'row' }, h('h1', { text: cur.title }), h('span', { class: 'muted', text: cur.class_label || '' })),
      tabs, el.body));
    if (tab === 'live') renderLiveFrame(); else renderEval();
  }

  // ----- Durchführung -----
  function renderLiveFrame() {
    el.settings = h('div', { class: 'card' });
    el.flow = h('div', { class: 'card' });
    el.codes = h('div', { class: 'card' });
    el.table = h('div', { class: 'card' });
    el.body.replaceChildren(el.flow, el.settings, el.codes, el.table);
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
      h('p', { class: 'small' }, 'Link für Schüler: ', h('a', { href: STUDENT_URL, target: '_blank', text: STUDENT_URL })));

    // Einstellungen (nur vor dem Start änderbar)
    if (!el.settings.dataset.built || el.settings.dataset.status !== st) {
      el.settings.dataset.built = '1'; el.settings.dataset.status = st;
      const editable = st === 'draft' || st === 'open';
      const s = cur.settings || {};
      const dur = h('input', { type: 'number', min: '1', max: '600', value: cur.duration_minutes, disabled: !editable });
      const leave = h('select', { disabled: !editable },
        h('option', { value: 'warn', text: 'Hinweis an Schüler + bei dir hervorheben (Standard)' }),
        h('option', { value: 'strict', text: 'Streng: ab dem 2. Verlassen automatisch sperren' }));
      leave.value = s.leave_mode || 'warn';
      const wr = h('select', { disabled: !editable },
        h('option', { value: 'digital', text: 'Writing digital' }), h('option', { value: 'paper', text: 'Writing auf Papier' }));
      wr.value = s.writing_mode || 'digital';
      const aids = h('input', { type: 'text', value: s.aids || '', placeholder: 'z. B. keine / Wörterbuch', disabled: !editable, style: 'width:260px' });
      const kbGap = h('input', { type: 'checkbox', disabled: !editable }); kbGap.checked = s.keyboard_gaps !== false;
      const kbWr = h('input', { type: 'checkbox', disabled: !editable }); kbWr.checked = !!s.keyboard_writing;
      const saveBtn = h('button', { class: 'small', disabled: !editable, onclick: async () => {
        const settings = Object.assign({}, cur.settings, { leave_mode: leave.value, writing_mode: wr.value, aids: aids.value.trim(),
          keyboard_gaps: kbGap.checked, keyboard_writing: kbWr.checked });
        const { error } = await sb.from('exams').update({ duration_minutes: Number(dur.value), settings }).eq('id', cur.id);
        if (error) return alert('Fehler: ' + error.message);
        await refreshExam(); el.settings.dataset.built = ''; renderLive();
      } }, 'Einstellungen speichern');
      el.settings.replaceChildren(h('h3', { text: 'Einstellungen' + (editable ? '' : ' (nach dem Start gesperrt)') }),
        h('div', { class: 'row' }, h('span', { text: 'Bearbeitungszeit (Min.)' }), dur),
        h('div', { class: 'row', style: 'margin-top:6px' }, h('span', { text: 'Verlassen' }), leave),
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
          h('button', { class: 'secondary small', disabled: !attempts.length, onclick: printCodes }, 'Codezettel drucken')));
    }

    // Live-Tabelle
    const rows = attempts.map(a => {
      const s = liveStatus(a);
      const orph = orphans.filter(o => o.attempt_id === a.id);
      const acts = h('div', { class: 'row' },
        h('button', { class: 'secondary small', onclick: () => showLog(a) }, 'Protokoll'),
        (a.status === 'active' || a.status === 'paused') ? h('button', { class: 'secondary small', onclick: () => togglePause(a) }, a.status === 'paused' ? 'Freigeben' : 'Pausieren') : null,
        a.status !== 'submitted' ? h('button', { class: 'secondary small', onclick: () => addTime(a) }, '+ Zeit') : null,
        a.status !== 'submitted' && a.status !== 'new' ? h('button', { class: 'secondary small', onclick: () => switchDevice(a) }, 'Gerät wechseln') : null,
        orph.length ? h('button', { class: 'small danger', onclick: () => showOrphans(a, orph) }, 'Fassung altes Gerät') : null);
      return h('tr', { class: a.leave_count >= 2 && a.status !== 'submitted' ? 'alert' : '' },
        h('td', { text: a.label }), h('td', { style: 'font-family:monospace', text: a.code }),
        h('td', null, h('span', { class: 'pill ' + s.c, text: s.t }), a.late ? h('div', { class: 'small wrong', text: 'nach Zeitende eingegangen' }) : null),
        h('td', { text: a.leave_count }),
        h('td', { class: 'small', text: a.answers_saved_at ? fmtT(a.answers_saved_at) : '–' }),
        h('td', { class: 'small', text: a.extra_minutes ? '+' + a.extra_minutes + ' Min.' : '' }),
        h('td', null, acts));
    });
    const sum = {
      abgegeben: attempts.filter(a => a.status === 'submitted').length,
      schreibt: attempts.filter(a => a.status === 'active').length,
      auffaellig: attempts.filter(a => a.leave_count > 0).length
    };
    el.table.replaceChildren(
      h('div', { class: 'row' }, h('h3', { text: 'Live' }), h('span', { class: 'spacer' }),
        h('span', { class: 'small muted', text: sum.schreibt + ' schreiben · ' + sum.abgegeben + ' abgegeben · ' + sum.auffaellig + ' mit Verlassen · aktualisiert ' + fmtT(new Date().toISOString()) })),
      attempts.length ? h('div', { class: 'scroll' }, h('table', null,
        h('tr', null, ['Nr', 'Code', 'Status', 'Verlassen', 'zuletzt gespeichert', 'Zeit', ''].map(t => h('th', { text: t }))), rows))
        : h('p', { class: 'muted', text: 'Noch keine Codes erzeugt.' }));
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
  async function togglePause(a) {
    const pausing = a.status !== 'paused';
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
    reload: 'Seite neu geladen (kurz, nicht gezählt)'
  };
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
      const extra = Object.entries(d).filter(([k]) => k !== 'kurz').map(([, v]) => v).join(', ');
      const dur = e.duration_ms == null ? '' : e.duration_ms < 1000 ? (e.duration_ms / 1000).toFixed(1).replace('.', ',') + ' s' : Math.round(e.duration_ms / 1000) + ' s';
      rows.push([label, fmtT(t), dur, extra]);
    }
    if (a.submitted_at) rows.push(['abgegeben', fmtT(a.submitted_at), '', a.late ? 'nach Zeitende (Gerätezeit ' + fmtT(a.late_client_time) + ')' : '']);
    modal('Protokoll Nr. ' + a.label,
      h('p', { class: 'small muted', text: 'Uhrzeiten vom Schülergerät, Reihenfolge nach Eingang beim Server.' }),
      h('table', null, h('tr', null, ['Ereignis', 'Uhrzeit', 'Dauer', 'Details'].map(t => h('th', { text: t }))),
        rows.map(r => h('tr', { class: r[0] === 'Seite verlassen' ? 'alert' : '' }, r.map(c => h('td', { text: c }))))));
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
        attempts.map(a => h('tr', null, h('td', { text: a.label }), h('td', { style: 'font-family:monospace', text: a.code }), h('td', { text: '______________________________' })))));
    const slips = h('div', { class: 'slips' }, attempts.map(a => h('div', { class: 'slip' },
      h('div', { class: 'small', text: title + ' · Nr. ' + a.label }),
      h('div', { class: 'c', text: a.code }),
      h('div', { class: 'small', text: STUDENT_URL }))));
    printHtml([list, slips]);
  }

  // ----- Auswertung -----
  function answerText(it, v) {
    if (v === undefined || v === null || v === '') return '–';
    if (it.type === 'mc') return (typeof v === 'number' ? String.fromCharCode(97 + v) + ') ' + ((it.options || [])[v] || '') : String(v));
    if (it.type === 'tf') return v === true ? 'True' : v === false ? 'False' : String(v);
    return String(v);
  }
  function solutionText(it) {
    const k = cur.answer_key[it.id] || {};
    if (it.type === 'gap') return (k.solutions || []).join(' | ');
    if (it.type === 'mc') return String.fromCharCode(97 + k.solution) + ') ' + ((it.options || [])[k.solution] || '');
    if (it.type === 'tf') return k.solution ? 'True' : 'False';
    return '';
  }
  function totals(a) {
    const items = allItems(cur);
    let max = 0, got = Number(a.auto_total || 0);
    for (const it of items) max += Number((cur.answer_key[it.id] || {}).points || it.points || 1);
    for (const it of items.filter(i => i.type === 'writing')) got += Number((a.manual_scores || {})[it.id] || 0);
    return { got, max };
  }

  function renderEval() {
    const items = allItems(cur);
    const writing = items.filter(i => i.type === 'writing');
    const sub = attempts.filter(a => a.status === 'submitted');
    const autoMax = items.filter(i => i.type !== 'writing').reduce((s, it) => s + Number((cur.answer_key[it.id] || {}).points || 1), 0);

    // Ergebnistabelle
    const rows = attempts.filter(a => a.status !== 'new').map(a => {
      const t = totals(a);
      const wInputs = writing.map(it => {
        const inp = h('input', { type: 'number', min: '0', max: String((cur.answer_key[it.id] || {}).points || 0), step: '0.5', value: (a.manual_scores || {})[it.id] ?? '' });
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
      return h('tr', null, h('td', { text: a.label }),
        h('td', { class: 'small', text: a.status === 'submitted' ? 'abgegeben ' + fmtHM(a.submitted_at) + (a.late ? ' (nach Zeitende)' : '') : 'nicht abgegeben' }),
        h('td', { text: a.leave_count }),
        h('td', { text: a.auto_total != null ? a.auto_total + ' / ' + autoMax : '–' }),
        ...wInputs, h('td', null, fb), h('td', null, h('strong', { text: t.got + ' / ' + t.max })),
        h('td', null, h('button', { class: 'secondary small', onclick: () => printReturn([a]) }, 'Rückgabe drucken')));
    });

    // Nachbewertung der Lücken
    const gapCards = items.filter(i => i.type === 'gap').map(it => {
      const k = cur.answer_key[it.id] || {}; const cs = !!k.case_sensitive;
      const groups = new Map();
      for (const a of sub) {
        const raw = (a.answers || {})[it.id]; const key = norm(raw, cs);
        if (!groups.has(key)) groups.set(key, { raw: raw == null ? '' : String(raw).trim(), n: 0 });
        groups.get(key).n++;
      }
      const sols = (k.solutions || []).map(s => norm(s, cs));
      const list = [...groups.entries()].sort((x, y) => y[1].n - x[1].n).map(([key, g]) => {
        const ok = key !== '' && sols.includes(key);
        return h('tr', null, h('td', { class: ok ? 'sol' : (key === '' ? 'muted' : 'wrong'), text: key === '' ? '(leer)' : g.raw }),
          h('td', { text: g.n + '×' }),
          h('td', null, ok ? '✓ richtig' : key === '' ? '' : h('button', { class: 'secondary small', onclick: () => acceptAnswer(it, g.raw) }, 'als richtig anerkennen')));
      });
      return h('details', { class: 'card' }, h('summary', null, h('strong', { text: it.n + '. ' }), it.prompt || it.id, h('span', { class: 'muted small', text: '  Lösung: ' + (k.solutions || []).join(' | ') })),
        h('table', null, list));
    });

    el.body.replaceChildren(
      h('div', { class: 'card' }, h('div', { class: 'row' },
        h('button', { class: 'small', onclick: async () => { const { error } = await sb.rpc('teacher_regrade', { p_exam: cur.id }); if (error) return alert(error.message); await loadAttempts(); renderEval(); } }, 'Neu berechnen'),
        h('button', { class: 'secondary small', onclick: exportResults }, 'Ergebnisse (CSV)'),
        h('button', { class: 'secondary small', onclick: exportLog }, 'Protokoll (CSV)'),
        writing.length ? h('button', { class: 'secondary small', onclick: exportWriting }, 'Writing-Texte (TXT)') : null,
        h('button', { class: 'secondary small', disabled: !sub.length, onclick: () => printReturn(sub) }, 'Alle Rückgabe-Fassungen drucken'),
        h('span', { class: 'spacer' }),
        h('button', { class: 'danger small', onclick: deleteExam }, 'Prüfungsdaten löschen'))),
      h('div', { class: 'card scroll' }, h('h3', { text: 'Ergebnisse (' + sub.length + ' abgegeben)' }),
        h('table', null, h('tr', null, ['Nr', 'Abgabe', 'Verlassen', 'Auto-Punkte', ...writing.map(w => 'Writing ' + w.n + '. (/' + ((cur.answer_key[w.id] || {}).points || '') + ')'), 'Feedback', 'Gesamt', ''].map(t => h('th', { text: t }))), rows)),
      h('h2', { text: 'Lücken nachbewerten' }),
      h('p', { class: 'small muted', text: 'Alle abgegebenen Antworten pro Lücke. Eine zusätzliche Antwort anerkennen → alle Arbeiten werden neu berechnet. Der Originalwortlaut der Schüler bleibt erhalten.' }),
      ...gapCards);
  }

  async function acceptAnswer(it, raw) {
    if (!confirm('„' + raw + '“ für Aufgabe ' + it.n + ' als richtig anerkennen und alle Arbeiten neu berechnen?')) return;
    const key = JSON.parse(JSON.stringify(cur.answer_key));
    key[it.id].solutions = (key[it.id].solutions || []).concat([raw]);
    const { error } = await sb.from('exams').update({ answer_key: key }).eq('id', cur.id);
    if (error) return alert('Fehler: ' + error.message);
    const r = await sb.rpc('teacher_regrade', { p_exam: cur.id });
    if (r.error) return alert('Fehler: ' + r.error.message);
    await refreshExam(); await loadAttempts(); renderEval();
  }

  function exportResults() {
    const items = allItems(cur);
    const head = ['Nr', 'Code', 'Status', 'Abgabe', 'nach Zeitende', 'Verlassen', ...items.map(it => it.n + '. ' + it.id + ' (/' + ((cur.answer_key[it.id] || {}).points || 1) + ')'), 'Auto-Punkte', 'Gesamt', 'Max', 'Feedback'];
    const rows = attempts.map(a => {
      const t = totals(a);
      return [a.label, a.code, a.status, a.submitted_at ? fmtD(a.submitted_at) : '', a.late ? 'ja' : '', a.leave_count,
        ...items.map(it => it.type === 'writing' ? ((a.manual_scores || {})[it.id] ?? '') : ((a.auto_scores || {})[it.id] ?? '')),
        a.auto_total ?? '', t.got, t.max, a.feedback || ''];
    });
    download('Noten ' + fileSafe(cur.title) + ' ' + fileSafe(cur.class_label) + '.csv', csv([head, ...rows]), 'text/csv;charset=utf-8');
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
        const k = cur.answer_key[it.id] || {}; const max = k.points || 1;
        if (it.type === 'writing') {
          return h('tr', null, h('td', { text: it.n + '.' }), h('td', { colspan: '3' }, h('div', { text: it.prompt || '' }),
            h('div', { style: 'white-space:pre-wrap;margin-top:6px', text: (a.answers || {})[it.id] || '(auf Papier / leer)' })),
            h('td', { text: ((a.manual_scores || {})[it.id] ?? '–') + ' / ' + max }));
        }
        const p = (a.auto_scores || {})[it.id];
        return h('tr', null, h('td', { text: it.n + '.' }), h('td', { text: it.prompt || '' }),
          h('td', { class: p > 0 ? 'sol' : 'wrong', text: answerText(it, (a.answers || {})[it.id]) }),
          h('td', { text: p > 0 ? '' : solutionText(it) }), h('td', { text: (p ?? 0) + ' / ' + max }));
      });
      return h('div', { class: i < list.length - 1 ? 'pagebreak' : '' },
        h('h2', { text: cur.title + (cur.class_label ? ' · ' + cur.class_label : '') }),
        h('p', { text: 'Nr. ' + a.label + '    Name: ______________________________' }),
        h('p', { class: 'small', text: 'Abgegeben: ' + fmtD(a.submitted_at) }),
        h('table', null, h('tr', null, ['Nr', 'Aufgabe', 'Deine Antwort', 'Richtig wäre', 'Punkte'].map(x => h('th', { text: x }))), rows),
        h('p', null, h('strong', { text: 'Gesamt: ' + t.got + ' / ' + t.max + ' Punkte' })),
        a.feedback ? h('div', null, h('strong', { text: 'Feedback: ' }), h('div', { style: 'white-space:pre-wrap', text: a.feedback })) : null);
    });
    printHtml(pages);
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
