// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//
// Go to verse (Ctrl+G), Find & Replace (Ctrl+F / Ctrl+H) and the Project change
// log, ported from the desktop Bible Maker. Loaded after app.js and lookup.js.
'use strict';

const closeMenu = () => $('moreModal').classList.add('hidden');
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ============================ Go to verse ============================
function gotoParse() {
  return window.TbmLookup.parse($('gotoInput').value, state.project ? state.project.books : [], state.curBook, state.curChap);
}

function openGoto() {
  if (!state.project) { toast('Open a project first'); return; }
  closeMenu();
  $('navModal').classList.add('hidden');
  $('gotoInput').value = '';
  $('gotoPreview').textContent = '';
  $('gotoModal').classList.remove('hidden');
  setTimeout(() => $('gotoInput').focus(), 50);
}

function gotoPreview() {
  const r = gotoParse();
  const el = $('gotoPreview');
  if (r.status === 'ok') {
    const bk = state.project.books.find(b => b.book_id === r.book);
    el.textContent = `${bk ? bk.name : r.book} ${r.chapter}:${r.verse}${r.suffix || ''}`;
  } else if (r.status === 'unknownBook') el.textContent = 'Book not recognised';
  else if (r.status === 'bookNotInProject') el.textContent = 'That book is not in this project';
  else if (r.status === 'noSuchChapter') el.textContent = 'No such chapter in this project';
  else el.textContent = '';
}

async function gotoRef(book, chapter, verse, suffix) {
  const verses = await invoke('list_chapter_verses', { bookId: book, chapter });
  if (!verses.length) { toast('No such chapter'); return false; }
  let t = verses.find(v => String(v.verse) === String(verse) && (!suffix || String(v.label).toLowerCase() === String(verse) + suffix));
  if (!t) t = verses.find(v => String(v.verse) === String(verse));
  if (!t) {
    // Past the end of the chapter: the last verse; before it: the first.
    t = Number(verse) > Number(verses[verses.length - 1].verse) ? verses[verses.length - 1] : verses[0];
    toast('Verse ' + verse + ' not in this chapter; went to ' + t.label);
  }
  await loadVerse(t.pare_id);
  switchTab('work');
  return true;
}

async function gotoGo() {
  const r = gotoParse();
  if (r.status !== 'ok') { gotoPreview(); return; }
  if (await gotoRef(r.book, r.chapter, r.verse, r.suffix)) $('gotoModal').classList.add('hidden');
}

$('btnGoto').onclick = openGoto;
$('btnNavType').onclick = openGoto;
$('btnCloseGoto').onclick = () => $('gotoModal').classList.add('hidden');
$('gotoInput').oninput = gotoPreview;
$('gotoInput').onkeydown = e => { if (e.key === 'Enter') guarded(gotoGo); };
$('btnGotoGo').onclick = () => guarded(gotoGo);

// ============================ Find & Replace ============================
const fnd = {
  tab: 'find', results: [], idx: -1, total: 0, verses: 0,
  undo: [], redo: [], histFind: [], histRepl: [], lastOpts: null,
};
const SCOPES = [
  ['work', 'Work Text'], ['source', 'Source'], ['ref1', 'Reference 1'], ['ref2', 'Reference 2'],
  ['comments', 'Comments'], ['all', 'All texts'], ['unassoc_work', 'Unassociated words, Work Text'], ['unassoc_source', 'Unassociated words, Source'],
];

function loadHist() {
  try { fnd.histFind = JSON.parse(localStorage.getItem('tbm.findHist') || '[]'); fnd.histRepl = JSON.parse(localStorage.getItem('tbm.replHist') || '[]'); } catch (_) {}
  $('findHist').innerHTML = fnd.histFind.map(h => `<option value="${esc(h)}">`).join('');
  $('replHist').innerHTML = fnd.histRepl.map(h => `<option value="${esc(h)}">`).join('');
}
function pushHist(key, arr, val) {
  if (!val) return;
  const i = arr.indexOf(val); if (i >= 0) arr.splice(i, 1);
  arr.unshift(val); arr.length = Math.min(arr.length, 20);
  try { localStorage.setItem(key, JSON.stringify(arr)); } catch (_) {}
}

function fillScopes() {
  const sel = $('findScope');
  if (sel.options.length) return;
  for (const [v, l] of SCOPES) { const o = document.createElement('option'); o.value = v; o.textContent = l; sel.appendChild(o); }
}

function setFindTab(t) {
  fnd.tab = t;
  $('tabFindBtn').classList.toggle('on', t === 'find');
  $('tabReplaceBtn').classList.toggle('on', t === 'replace');
  $('replaceRow').classList.toggle('hidden', t !== 'replace');
  $('replaceActions').classList.toggle('hidden', t !== 'replace');
  $('fKeepRow').classList.toggle('hidden', t !== 'replace');
}

function openFind(tab) {
  if (!state.project) { toast('Open a project first'); return; }
  closeMenu();
  fillScopes(); loadHist();
  setFindTab(tab || fnd.tab);
  $('findModal').classList.remove('hidden');
  $('findPill').classList.add('hidden');
  syncModeUi();
  setTimeout(() => $('findWhat').focus(), 50);
}

function syncModeUi() { $('fDotRow').classList.toggle('hidden', $('findMode').value !== 'regex'); }

function findOpts() {
  return {
    find: $('findWhat').value, replace: $('findRepl').value, mode: $('findMode').value,
    matchCase: $('fMatchCase').checked, exactWords: $('fWhole').checked, dotNewline: $('fDot').checked,
    scope: $('findScope').value, range: $('findRange').value,
    current: state.verse ? state.verse.pare_id : '',
  };
}

const plain = (t, raw) => raw ? t : String(t).replace(/<[^>]*>/g, '');

function renderResults() {
  const box = $('findResults');
  const raw = $('fRaw').checked;
  const repl = fnd.tab === 'replace';
  $('findCount').textContent = fnd.total
    ? `${fnd.total} match${fnd.total === 1 ? '' : 'es'} in ${fnd.verses} verse${fnd.verses === 1 ? '' : 's'}` + (fnd.results.length < fnd.verses ? ` (first ${fnd.results.length} shown)` : '')
    : (fnd.searched ? 'No matches' : '');
  box.innerHTML = '';
  fnd.results.forEach((m, i) => {
    const d = document.createElement('div');
    d.className = 'find-hit' + (i === fnd.idx ? ' cur' : '');
    const mark = (txt) => esc(plain(txt, raw));
    d.innerHTML = `<div class="find-ref">${esc(m.label)} <span class="muted">×${m.count}</span></div><div class="find-txt">${mark(m.original)}</div>` +
      (repl ? `<div class="find-txt find-new">${mark(m.replaced)}</div>` : '');
    d.onclick = () => guarded(() => openHit(i));
    box.appendChild(d);
  });
}

async function runScan(compute) {
  const o = findOpts();
  if (!o.find) { toast('Type what to find'); return false; }
  const r = await invoke('find_scan', { opts: o, compute: !!compute });
  fnd.results = r.shown; fnd.total = r.total; fnd.verses = r.verses; fnd.searched = true; fnd.lastOpts = o;
  if (fnd.idx >= fnd.results.length) fnd.idx = -1;
  pushHist('tbm.findHist', fnd.histFind, o.find);
  if (o.replace) pushHist('tbm.replHist', fnd.histRepl, o.replace);
  return true;
}

async function openHit(i) {
  const m = fnd.results[i]; if (!m) return;
  fnd.idx = i;
  await loadVerse(m.pare_id);
  switchTab('work');
  updatePill();
  renderResults();
  $('findModal').classList.add('hidden');
  $('findPill').classList.remove('hidden');
}

function updatePill() {
  const n = fnd.results.length;
  $('pillText').textContent = n ? `${fnd.idx + 1} / ${n}  ·  ${fnd.total} matches` : 'Find';
}

async function findStep(dir) {
  if (!(await runScan(false))) return;
  const n = fnd.results.length;
  if (!n) { renderResults(); toast('No matches'); return; }
  // Start from the verse the phone is on.
  const here = state.verse ? state.verse.pare_id : '';
  const at = fnd.results.findIndex(m => m.pare_id === here);
  let i;
  if (fnd.idx >= 0 && fnd.results[fnd.idx] && fnd.results[fnd.idx].pare_id === here) i = fnd.idx + dir;
  else if (at >= 0) i = at + dir;
  else {
    // First hit after (or before) the current verse in project order.
    const key = id => id.split(',').map(Number).reduce((a, x) => a * 1000 + x, 0);
    const hk = key(here || '0,0,0');
    if (dir > 0) { i = fnd.results.findIndex(m => key(m.pare_id) > hk); if (i < 0) i = $('fWrap').checked ? 0 : -1; }
    else { let j = -1; fnd.results.forEach((m, k) => { if (key(m.pare_id) < hk) j = k; }); i = j < 0 ? ($('fWrap').checked ? n - 1 : -1) : j; }
  }
  if (i >= n) i = $('fWrap').checked ? 0 : -1;
  if (i < 0 && dir < 0 && $('fWrap').checked) i = n - 1;
  if (i < 0 || i >= n) { renderResults(); toast('No more matches'); return; }
  await openHit(i);
}

async function findAll() {
  if (!(await runScan(fnd.tab === 'replace'))) return;
  fnd.idx = -1; renderResults();
}

// ---- replace ----
async function replaceAll() {
  const o = findOpts();
  if (!o.find) { toast('Type what to find'); return; }
  if (state.editing || state.editing2) { toast('Save or cancel the Work Text edit first'); return; }
  if (!(await runScan(true))) return;
  if (!fnd.total) { renderResults(); toast('Nothing to replace'); return; }
  const go = await ask('Replace all', `Replace ${fnd.total} match${fnd.total === 1 ? '' : 'es'} in ${fnd.verses} verse${fnd.verses === 1 ? '' : 's'}? A copy of the project is saved first, and you can Undo.`, [['no', 'Cancel'], ['yes', 'Replace all', true]]);
  if (go !== 'yes') return;
  const done = await invoke('find_replace', { opts: o, keep: $('fKeep').checked, only: null });
  fnd.undo.push({ scope: done.slot, changes: done.changes, keep: $('fKeep').checked, what: o.find });
  fnd.redo = [];
  toast(`Replaced ${done.total} in ${done.changed} verse${done.changed === 1 ? '' : 's'}`);
  await afterChange();
  fnd.results = []; fnd.total = 0; fnd.verses = 0; renderResults();
}

async function replaceOne() {
  const o = findOpts();
  if (!o.find) { toast('Type what to find'); return; }
  if (state.editing || state.editing2) { toast('Save or cancel the Work Text edit first'); return; }
  if (!state.verse) return;
  const here = state.verse.pare_id;
  const done = await invoke('find_replace', { opts: { ...o, range: 'all' }, keep: $('fKeep').checked, only: here });
  if (!done.changed) { toast('No match in this verse; finding the next one'); await findStep(1); return; }
  fnd.undo.push({ scope: done.slot, changes: done.changes, keep: $('fKeep').checked, what: o.find });
  fnd.redo = [];
  await afterChange();
  await findStep(1);
}

async function afterChange() {
  if (state.verse) await loadVerse(state.verse.pare_id);
  updateUndoButtons();
}

function updateUndoButtons() {
  $('btnFindUndo').disabled = !fnd.undo.length;
  $('btnFindRedo').disabled = !fnd.redo.length;
}

async function doUndo() {
  const e = fnd.undo.pop(); if (!e) return;
  await invoke('find_restore', { scope: e.scope, items: e.changes.map(c => [c.pare_id, c.before]), keep: e.keep, what: e.what });
  fnd.redo.push(e); toast('Undone'); await afterChange();
}
async function doRedo() {
  const e = fnd.redo.pop(); if (!e) return;
  await invoke('find_restore', { scope: e.scope, items: e.changes.map(c => [c.pare_id, c.after]), keep: e.keep, what: e.what });
  fnd.undo.push(e); toast('Redone'); await afterChange();
}

$('btnFind').onclick = () => openFind('find');
$('btnCloseFind').onclick = () => { $('findModal').classList.add('hidden'); if (fnd.results.length) { updatePill(); $('findPill').classList.remove('hidden'); } };
$('tabFindBtn').onclick = () => setFindTab('find');
$('tabReplaceBtn').onclick = () => setFindTab('replace');
$('findMode').onchange = syncModeUi;
$('btnFindSwap').onclick = () => { const a = $('findWhat').value; $('findWhat').value = $('findRepl').value; $('findRepl').value = a; };
$('btnFindNext').onclick = () => guarded(() => findStep(1));
$('btnFindPrev').onclick = () => guarded(() => findStep(-1));
$('btnFindAll').onclick = () => guarded(findAll);
$('btnReplaceAll').onclick = () => guarded(replaceAll);
$('btnReplaceOne').onclick = () => guarded(replaceOne);
$('btnFindUndo').onclick = () => guarded(doUndo);
$('btnFindRedo').onclick = () => guarded(doRedo);
$('fRaw').onchange = renderResults;
$('findWhat').onkeydown = e => { if (e.key === 'Enter') guarded(() => findStep(1)); };
$('pillNext').onclick = () => guarded(async () => {
  if (fnd.results.length && fnd.idx + 1 < fnd.results.length) await openHit(fnd.idx + 1);
  else if (fnd.results.length && $('fWrap').checked) await openHit(0);
  else toast('No more matches');
});
$('pillPrev').onclick = () => guarded(async () => {
  if (fnd.results.length && fnd.idx > 0) await openHit(fnd.idx - 1);
  else if (fnd.results.length && $('fWrap').checked) await openHit(fnd.results.length - 1);
  else toast('No more matches');
});
$('pillText').onclick = () => { $('findModal').classList.remove('hidden'); $('findPill').classList.add('hidden'); };
$('pillClose').onclick = () => $('findPill').classList.add('hidden');
updateUndoButtons();

// ============================ Project change log ============================
const clog = { all: [], shown: 200, sel: null, detailAll: false };

async function openLog() {
  if (!state.project) { toast('Open a project first'); return; }
  closeMenu();
  $('logModal').classList.remove('hidden');
  await refreshLog();
}

async function refreshLog() {
  clog.all = await invoke('change_log_list');
  const cats = [...new Set(clog.all.map(e => e.category))].sort();
  const sel = $('logCategory'), keep = sel.value;
  sel.innerHTML = '<option value="">All categories</option>' + cats.map(c => `<option>${esc(c)}</option>`).join('');
  sel.value = cats.includes(keep) ? keep : '';
  renderLog();
}

function logFiltered() {
  const q = $('logSearch').value.trim().toLowerCase(), c = $('logCategory').value;
  return clog.all.filter(e => (!c || e.category === c) && (!q || (e.summary + ' ' + e.details + ' ' + e.category).toLowerCase().includes(q)));
}

function renderLog() {
  const rows = logFiltered();
  $('logCount').textContent = `${rows.length} of ${clog.all.length} entr${clog.all.length === 1 ? 'y' : 'ies'}`;
  const box = $('logList'); box.innerHTML = '';
  for (const e of rows) {
    const d = document.createElement('div');
    d.className = 'log-row' + (clog.sel && clog.sel.id === e.id ? ' cur' : '');
    d.innerHTML = `<div class="log-when">${esc(e.changed_at)} · <b>${esc(e.category)}</b></div><div>${esc(e.summary)}</div>`;
    d.onclick = () => { clog.sel = e; clog.shown = 100; clog.detailAll = false; renderLog(); renderLogDetails(); };
    box.appendChild(d);
  }
  if (!rows.length) box.innerHTML = '<div class="muted">Nothing logged yet.</div>';
}

// ---- word-level diff of a Before / After text (port of the desktop's ComputeChangeLogDiff) ----
function diffAppend(spans, t, changed) {
  if (!t) return;
  const last = spans[spans.length - 1];
  if (last && last.c === changed) last.t += t; else spans.push({ t, c: changed });
}

function diffTokens(str) {
  const out = [];
  const isWord = c => c > ' ' && !'<>="\'/\\'.includes(c);
  const a = Array.from(str);
  let i = 0;
  while (i < a.length) {
    const ch = a[i];
    let j = i;
    if (ch === '<') {
      j++;
      while (j < a.length && a[j] !== '>' && a[j] !== '\n') j++;
      if (j < a.length && a[j] === '>') j++;
    } else if (ch === ' ' || ch === '\t') {
      while (j < a.length && (a[j] === ' ' || a[j] === '\t')) j++;
    } else if (isWord(ch)) {
      while (j < a.length && isWord(a[j])) j++;
    } else j++;
    out.push(a.slice(i, j).join(''));
    i = j;
  }
  return out;
}

// Longest-common-subsequence walk over two arrays; calls same(x) for equal items, del(x) / add(x) otherwise.
function lcsWalk(A, B, same, del, add) {
  const cols = B.length + 1, dp = new Int32Array((A.length + 1) * cols);
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--)
    dp[i * cols + j] = A[i] === B[j] ? dp[(i + 1) * cols + j + 1] + 1 : Math.max(dp[(i + 1) * cols + j], dp[i * cols + j + 1]);
  let i = 0, j = 0;
  while (i < A.length && j < B.length) {
    if (A[i] === B[j]) { same(A[i]); i++; j++; }
    else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) del(A[i++]);
    else add(B[j++]);
  }
  while (i < A.length) del(A[i++]);
  while (j < B.length) add(B[j++]);
}

function diffChars(a, b, oldS, newS) {
  const A = Array.from(a), B = Array.from(b);
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
  diffAppend(oldS, A.slice(0, pre).join(''), false); diffAppend(newS, B.slice(0, pre).join(''), false);
  const ma = A.slice(pre, A.length - suf), mb = B.slice(pre, B.length - suf);
  if (!ma.length || !mb.length || (ma.length + 1) * (mb.length + 1) > 200000) {
    diffAppend(oldS, ma.join(''), true); diffAppend(newS, mb.join(''), true);
  } else {
    lcsWalk(ma, mb, c => { diffAppend(oldS, c, false); diffAppend(newS, c, false); }, c => diffAppend(oldS, c, true), c => diffAppend(newS, c, true));
  }
  diffAppend(oldS, A.slice(A.length - suf).join(''), false); diffAppend(newS, B.slice(B.length - suf).join(''), false);
}

function computeLogDiff(aText, bText) {
  const A = Array.from(aText.replace(/\r\n?/g, '\n')), B = Array.from(bText.replace(/\r\n?/g, '\n'));
  const oldS = [], newS = [];
  if (A.join('') === B.join('')) { diffAppend(oldS, A.join(''), false); diffAppend(newS, B.join(''), false); return [oldS, newS]; }
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
  diffAppend(oldS, A.slice(0, pre).join(''), false); diffAppend(newS, B.slice(0, pre).join(''), false);
  const ma = A.slice(pre, A.length - suf).join(''), mb = B.slice(pre, B.length - suf).join('');
  if (ma || mb) {
    const ta = diffTokens(ma), tb = diffTokens(mb);
    if (ta.length && tb.length && (ta.length + 1) * (tb.length + 1) <= 200000) {
      let ha = '', hb = '';
      const flush = () => { if (ha || hb) { diffChars(ha, hb, oldS, newS); ha = ''; hb = ''; } };
      lcsWalk(ta, tb, t => { flush(); diffAppend(oldS, t, false); diffAppend(newS, t, false); }, t => { ha += t; }, t => { hb += t; });
      flush();
    } else diffChars(ma, mb, oldS, newS);
  }
  diffAppend(oldS, A.slice(A.length - suf).join(''), false); diffAppend(newS, B.slice(B.length - suf).join(''), false);
  return [oldS, newS];
}

// A headed line of a text edit: "- Genesis 15:7 (Work text):", "(Source text)", "(Comments)", module properties.
function isTextEditHeader(h) {
  return /\([^)]*text[^)]*\)\s*:?\s*$/i.test(h) || /\(comments\)|module properties/i.test(h);
}

function diffSideEl(spans, added) {
  const frag = document.createDocumentFragment();
  const sign = added ? '  + ' : '  - ';
  let line = null;
  const newLine = () => { line = document.createElement('div'); line.className = 'dl'; const g = document.createElement('span'); g.className = added ? 'dsign-add' : 'dsign-del'; g.textContent = sign; line.appendChild(g); frag.appendChild(line); };
  if (!spans.length) { newLine(); const m = document.createElement('span'); m.className = 'muted'; m.textContent = '(empty)'; line.appendChild(m); return frag; }
  for (const sp of spans) {
    const parts = sp.t.split('\n');
    parts.forEach((seg, k) => {
      if (k > 0) line = null;
      if (!line) newLine();
      if (!seg && !(sp.c && k < parts.length - 1)) return;
      const el = document.createElement('span');
      el.textContent = seg || ' ';
      if (sp.c) el.className = added ? 'dhi-add' : 'dhi-del';
      line.appendChild(el);
    });
  }
  return frag;
}

function renderLogDetails() {
  const e = clog.sel, box = $('logDetails'), more = $('logMore');
  more.classList.add('hidden');
  if (!e) { box.innerHTML = '<span class="muted">Tap an entry.</span>'; return; }
  box.innerHTML = '';
  const addLine = (txt, cls) => { const d = document.createElement('div'); if (cls) d.className = cls; d.textContent = txt || ' '; box.appendChild(d); };
  const meta = (k, v) => { const d = document.createElement('div'); const b = document.createElement('b'); b.className = 'muted'; b.textContent = k; d.appendChild(b); d.appendChild(document.createTextNode(v)); box.appendChild(d); };
  meta('Date & Time: ', e.changed_at); meta('Category:    ', e.category); meta('Description: ', e.summary);
  const details = String(e.details || '').trim() ? String(e.details).replace(/\r\n?/g, '\n').split('\n') : null;
  if (!details) return;
  addLine('');
  const limit = clog.detailAll ? Infinity : clog.shown;
  let shown = 0, hidden = 0, header = '', i = 0;
  const lead = s => s.length - s.replace(/^ +/, '').length;
  while (i < details.length) {
    const line = details[i], tl = line.replace(/^\s+/, '');
    if (shown >= limit && line.trim() && line.endsWith(':') && isTextEditHeader(line)) {
      for (let k = i; k < details.length; k++) if (details[k].trim() && details[k].endsWith(':') && isTextEditHeader(details[k])) hidden++;
      break;
    }
    if (tl.startsWith('Before:') && isTextEditHeader(header)) {
      const ind = lead(line);
      let before = tl.slice(7).replace(/^\s+/, ''), afterIdx = -1;
      for (let j = i + 1; j < details.length; j++) {
        if (lead(details[j]) === ind && details[j].replace(/^\s+/, '').startsWith('After:')) { afterIdx = j; break; }
        if (lead(details[j]) < ind && details[j].trim()) break;
      }
      if (afterIdx >= 0) {
        for (let k = i + 1; k < afterIdx; k++) before += '\n' + details[k];
        let after = details[afterIdx].replace(/^\s+/, '').slice(6).replace(/^\s+/, '');
        let end = afterIdx;
        for (let k = afterIdx + 1; k < details.length; k++) {
          const t = details[k], tt = t.replace(/^\s+/, '');
          if (!tt || lead(t) < ind || (lead(t) === ind && (tt.startsWith('Before:') || tt.startsWith('After:')))) break;
          after += '\n' + t; end = k;
        }
        const [o, n] = computeLogDiff(before === '(empty)' ? '' : before, after === '(empty)' ? '' : after);
        box.appendChild(diffSideEl(o, false)); box.appendChild(diffSideEl(n, true));
        shown++; i = end + 1; continue;
      }
    }
    if (line.trim() && line.endsWith(':')) { header = line; const d = document.createElement('div'); const b = document.createElement('b'); b.textContent = line; d.appendChild(b); box.appendChild(d); }
    else addLine(line);
    i++;
  }
  if (hidden > 0) {
    $('logMoreText').textContent = `${hidden} more text change${hidden === 1 ? '' : 's'} not shown yet `;
    more.classList.remove('hidden');
  }
}

$('btnChangeLog').onclick = () => guarded(openLog);
$('btnCloseLog').onclick = () => $('logModal').classList.add('hidden');
$('btnLogRefresh').onclick = () => guarded(refreshLog);
$('logSearch').oninput = renderLog;
$('logCategory').onchange = renderLog;
$('btnLogMore').onclick = () => { clog.shown += 200; renderLogDetails(); };
$('btnLogAll').onclick = () => { clog.detailAll = true; renderLogDetails(); };
$('btnLogNote').onclick = () => guarded(async () => {
  const text = await askText('Add note to the change log', '');
  if (text && text.trim()) { await invoke('change_log_add_note', { text: text.trim() }); await refreshLog(); toast('Note added'); }
});
$('btnLogCopy').onclick = () => guarded(async () => {
  const rows = clog.sel ? [clog.sel] : logFiltered();
  const txt = rows.map(e => `${e.changed_at}  [${e.category}]  ${e.summary}\n${e.details || ''}`).join('\n\n');
  try { await navigator.clipboard.writeText(txt); toast('Copied ' + rows.length + ' entr' + (rows.length === 1 ? 'y' : 'ies')); }
  catch (_) { toast('Could not copy'); }
});
$('btnLogExport').onclick = () => guarded(async () => {
  const pick = await ask('Export change log', clog.sel ? 'Export the selected entry, or the whole log?' : 'Export the whole log as…', [
    ['no', 'Cancel'], ...(clog.sel ? [['one', 'Selected entry']] : []), ['txt', 'Text report'], ['csv', 'CSV (all)', true],
  ]);
  if (pick === 'no') return;
  const ids = pick === 'one' ? [clog.sel.id] : [];
  const fmt = pick === 'csv' ? 'csv' : 'txt';
  const [path, name] = await invoke('change_log_export', { ids, format: fmt });
  saveToDevice(path, name, 'Change log');
});

// A small text box in the page (the web view has no prompt()).
function askText(title, initial) {
  return new Promise(resolve => {
    $('askTitle').textContent = title;
    $('askText').innerHTML = '';
    const ta = document.createElement('textarea');
    ta.rows = 4; ta.value = initial || ''; ta.style.width = '100%';
    $('askText').appendChild(ta);
    const box = $('askButtons'); box.innerHTML = '';
    const mk = (label, primary, val) => {
      const b = document.createElement('button'); b.className = primary ? 'primary-btn small' : 'small-btn'; b.textContent = label;
      b.onclick = () => { $('askModal').classList.add('hidden'); $('askText').textContent = ''; resolve(val ? ta.value : null); };
      box.appendChild(b);
    };
    mk('Cancel', false, false); mk('Add', true, true);
    $('askModal').classList.remove('hidden');
    setTimeout(() => ta.focus(), 50);
  });
}

// ============================ keys: Ctrl+F, Ctrl+H, Ctrl+G ============================
document.addEventListener('keydown', e => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'f') { e.preventDefault(); openFind('find'); }
  else if (k === 'h') { e.preventDefault(); openFind('replace'); }
  else if (k === 'g') { e.preventDefault(); openGoto(); }
});
