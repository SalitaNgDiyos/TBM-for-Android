// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//
// The Dig tab: the dictionary entry of the selected Source word (with live verse
// references) above three reference Bible panels. Loaded after app.js and tools.js.
'use strict';

const dig = { num: null, shownNum: null, ref: null, sel: [null, null, null], tab: 0, titles: {}, pickFor: 0, chips: [], word: '', cmts: [], cmtTab: 0 };
const DIG_MAX_CMTS = 7;
const REF_RE = /((?:[1-4]\s?)?[A-Za-z][A-Za-z]{1,11})\.?\s+(\d{1,3}):(\d{1,3})(?:[-–](\d{1,3}))?/g;

function digLoadSel() {
  try {
    const l = JSON.parse(localStorage.getItem('tbm.digSel') || 'null');
    if (Array.isArray(l) && l.length === 3) dig.sel = l;
  } catch (_) {}
}
function digLoadTab() { try { const t = parseInt(localStorage.getItem('tbm.digTab'), 10); if (t >= 0 && t <= 2) dig.tab = t; } catch (_) {} }
function digSaveSel() { try { localStorage.setItem('tbm.digSel', JSON.stringify(dig.sel)); } catch (_) {} }
function digRecent() { try { return JSON.parse(localStorage.getItem('tbm.digFiles') || '[]'); } catch (_) { return []; } }
function digRememberFile(f) {
  const l = digRecent().filter(x => x.path !== f.path);
  l.unshift(f);
  try { localStorage.setItem('tbm.digFiles', JSON.stringify(l.slice(0, 12))); } catch (_) {}
}

// The Source word whose dictionary entry is shown: the one selected for linking,
// else the one tapped.
function digWordSyn() {
  let i = -1;
  if (state.sel && state.sel.size) i = [...state.sel][0];
  else if (state.focus && state.focus.side === 'src') i = state.focus.idx;
  const s = state.srcSyn[i];
  return s && isWord(s) ? s : null;
}

// ---- dictionary entry with live verse references ----
function digLinkRefs(box) {
  const books = state.project ? state.project.books : [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    const t = n.nodeValue;
    REF_RE.lastIndex = 0;
    let m, last = 0, frag = null;
    while ((m = REF_RE.exec(t)) !== null) {
      const key = m[1].toLowerCase().replace(/[\s.]/g, '');
      const book = window.TbmLookup.findBook(key, books);
      if (!book) continue;
      frag = frag || document.createDocumentFragment();
      if (m.index > last) frag.appendChild(document.createTextNode(t.slice(last, m.index)));
      const a = document.createElement('a');
      a.className = 'vref';
      a.textContent = m[0];
      a.dataset.book = book; a.dataset.chap = m[2]; a.dataset.v = m[3]; a.dataset.vend = m[4] || m[3];
      a.dataset.label = m[0];
      frag.appendChild(a);
      last = m.index + m[0].length;
    }
    if (frag) {
      if (last < t.length) frag.appendChild(document.createTextNode(t.slice(last)));
      n.parentNode.replaceChild(frag, n);
    }
  }
}

// A tapped verse reference (in the entry or in a commentary) shows in the Bibles and the commentaries.
function digRefClick(e) {
  const a = e.target.closest('a.vref');
  if (!a) return;
  document.querySelectorAll('#tabDig a.vref.cur').forEach(x => x.classList.remove('cur'));
  a.classList.add('cur');
  dig.ref = { book: Number(a.dataset.book), chap: Number(a.dataset.chap), v: Number(a.dataset.v), vend: Number(a.dataset.vend), label: a.dataset.label };
  guarded(digRenderBibles);
  if (e.currentTarget.id !== 'cmtBody') guarded(digRenderCmts);
}
$('digEntry').addEventListener('click', digRefClick);

// ---- the entry folds away (remembered on the phone) ----
function digSetFold(folded, save) {
  const card = document.querySelector('.dig-dict');
  card.classList.toggle('folded', folded);
  $('tabDig').classList.toggle('entry-folded', folded);
  $('btnDigFold').setAttribute('aria-expanded', String(!folded));
  $('digFoldArrow').innerHTML = folded ? '&#9656;' : '&#9662;';
  if (save) { try { localStorage.setItem('tbm.digFolded', folded ? '1' : '0'); } catch (_) {} }
}
$('btnDigFold').onclick = () => digSetFold(!document.querySelector('.dig-dict').classList.contains('folded'), true);
try { digSetFold(localStorage.getItem('tbm.digFolded') === '1', false); } catch (_) {}

async function digShowEntry() {
  const syn = digWordSyn();
  const box = $('digEntry');
  if (syn) {
    const nums = strongsOf(syn);
    dig.chips = nums;
    dig.word = stripTags(syn.raw).trim();
    if (!nums.length) {
      dig.num = null; dig.shownNum = null; $('digChips').innerHTML = '';
      $('digTitle').textContent = dig.word || 'Dictionary';
      box.innerHTML = '<span class="muted">This word has no Strong\'s number.</span>';
      return;
    }
    if (!nums.includes(dig.num)) dig.num = nums[0];
  } else if (!dig.num) {
    $('digChips').innerHTML = '';
    return;
  }
  // chips (several Strong's numbers on one word)
  const chips = $('digChips');
  chips.innerHTML = '';
  if (dig.chips.length > 1) {
    for (const n of dig.chips) {
      const b = document.createElement('button');
      b.className = 'small-btn' + (n === dig.num ? ' on' : '');
      b.textContent = n;
      b.onclick = () => { dig.num = n; guarded(digShowEntry); };
      chips.appendChild(b);
    }
  }
  if (dig.shownNum === dig.num && box.querySelector('.dpara')) return;
  $('digTitle').textContent = `${dig.num}${dig.word ? ' · ' + dig.word : ''}`;
  try {
    const paras = await invoke('lexicon_entry', { number: dig.num });
    renderParas(box, paras);
    digLinkRefs(box);
    dig.shownNum = dig.num;
    box.scrollTop = 0;
  } catch (e) {
    dig.shownNum = null;
    box.textContent = String(e);
  }
}

// ---- the three reference Bibles, in tabs ----
function digBuildPanels() {
  const host = $('digBibles');
  if (host.children.length) return;
  const card = document.createElement('div');
  card.className = 'card dig-bible';
  card.innerHTML = '<div class="dig-sec">Bibles</div><div class="atags" id="digTabs"></div>' +
    '<div class="card-head"><span class="label" id="digLabel">Bible 1</span><button class="small-btn" id="digSel">Select Bible</button></div>' +
    '<div class="dig-body word-flow" id="digBody"></div>';
  host.appendChild(card);
  $('digSel').onclick = () => digOpenPick(dig.tab);
}

function digDrawTabs() {
  const box = $('digTabs');
  box.innerHTML = '';
  for (let i = 0; i < 3; i++) {
    const b = document.createElement('button');
    b.className = 'atag' + (i === dig.tab ? ' on' : '') + (dig.sel[i] ? '' : ' empty');
    b.textContent = dig.sel[i] ? digNameOf(dig.sel[i]) : `Bible ${i + 1}`;
    b.onclick = () => { dig.tab = i; try { localStorage.setItem('tbm.digTab', String(i)); } catch (_) {} guarded(digRenderBibles); };
    box.appendChild(b);
  }
}

function digProjectName(scope) {
  const t = titles(), v = state.verse;
  if (scope === 'source') return named('Source', t.source);
  if (scope === 'work') return named(v && v.work2_enabled ? `Work Text ${v.active_work}` : 'Work Text', t.work);
  if (scope === 'ref1') return named(v ? otherWorkLabel(v) : 'Reference 1', t.ref1);
  return named('Reference 2', t.ref2);
}

function digSourceOf(sel) {
  if (!sel) return null;
  return sel.kind === 'project' ? 'project:' + sel.scope : sel.path;
}
function digNameOf(sel) {
  if (!sel) return '';
  return sel.kind === 'project' ? digProjectName(sel.scope) : sel.title || sel.name || 'Bible';
}

// The chapter of the tapped reference in the open tab, the verse in the middle.
async function digRenderBibles() {
  digBuildPanels();
  digDrawTabs();
  const i = dig.tab, sel = dig.sel[i], body = $('digBody');
  $('digLabel').textContent = sel ? digNameOf(sel) : `Bible ${i + 1}`;
  $('digSel').textContent = sel ? 'Change' : 'Select Bible';
  if (!sel) { body.innerHTML = '<span class="muted">Select a Bible for this tab.</span>'; return; }
  if (!dig.ref) { body.innerHTML = '<span class="muted">Tap a verse reference in the dictionary entry.</span>'; return; }
  const r = dig.ref;
  let verses;
  try { verses = await invoke('dig_chapter', { source: digSourceOf(sel), book: r.book, chapter: r.chap }); }
  catch (e) { body.textContent = String(e); return; }
  if (dig.ref !== r || dig.tab !== i) return; // another reference or tab meanwhile
  body.innerHTML = '';
  if (!verses.length) { body.innerHTML = `<span class="muted">${esc(r.label)} is not in this Bible.</span>`; return; }
  const head = document.createElement('div');
  head.className = 'dig-ref';
  head.textContent = r.label;
  body.appendChild(head);
  let first = null, last = null;
  // Marks from the Rust side: E000 paragraph, E001 new line, E010-17 indent, E020-27 first-line indent,
  // E030-43 text styles (on/off pairs: Jesus' words, added words, OT quotation, underline, b i u s sup sub),
  // E044-46 heading (level 1-3) start, E047 heading end.
  const STYLES = ['fr', 'fi', 'fo', 'fu', 'b', 'i', 'u', 's', 'sup', 'sub'];
  let para = null, pInd = 0, pFirst = 0;
  const style = el => { el.style.paddingLeft = (pInd * 18) + 'px'; el.style.textIndent = (pFirst * 18) + 'px'; };
  for (const [label, text] of verses) {
    const n = parseInt(label, 10);
    const hit = n >= r.v && n <= r.vend;
    let piece = null, lead = true, head = null;
    const fx = new Set(); // styles open in this verse
    const startPiece = () => {
      if (!para) { para = document.createElement('div'); para.className = 'dpar'; style(para); body.appendChild(para); }
      piece = document.createElement('span');
      piece.className = 'dv' + (hit ? ' hit' : '');
      if (lead) { const sup = document.createElement('sup'); sup.textContent = label; piece.appendChild(sup); piece.appendChild(document.createTextNode(' ')); lead = false; }
      para.appendChild(piece);
      if (hit) { if (!first) first = piece; last = piece; }
    };
    const put = (host, t) => {
      if (!fx.size) { host.appendChild(document.createTextNode(t)); return; }
      const sp = document.createElement('span');
      sp.className = [...fx].map(k => 'fx-' + k).join(' ');
      sp.textContent = t;
      host.appendChild(sp);
    };
    for (const m of text.matchAll(/([-])|([^-]+)/g)) {
      if (m[1]) {
        const c = m[1].charCodeAt(0);
        if (c === 0xE000 || c === 0xE001) { para = null; piece = null; pInd = 0; pFirst = 0; }
        else if (c >= 0xE010 && c <= 0xE017) { pInd = c - 0xE010; if (para && !para.textContent.trim()) style(para); else if (para) { para = null; piece = null; } }
        else if (c >= 0xE020 && c <= 0xE027) { pFirst = c - 0xE020; if (para && !para.textContent.trim()) style(para); else if (para) { para = null; piece = null; } }
        else if (c >= 0xE030 && c <= 0xE043) { const k = STYLES[(c - 0xE030) >> 1]; if ((c - 0xE030) % 2 === 0) fx.add(k); else fx.delete(k); }
        else if (c >= 0xE044 && c <= 0xE046) {
          head = document.createElement('div');
          head.className = 'dhead h' + (c - 0xE043);
          body.appendChild(head);
          para = null; piece = null;
        } else if (c === 0xE047) { head = null; para = null; piece = null; }
      } else if (head) {
        put(head, m[2]);
      } else {
        let t = m[2];
        if (!piece) { t = t.replace(/^\s+/, ''); if (!t) continue; startPiece(); }
        put(piece, t);
      }
    }
    if (piece) piece.appendChild(document.createTextNode(' '));
  }
  if (first) {
    const br = body.getBoundingClientRect(), fr = first.getBoundingClientRect(), lr = last.getBoundingClientRect();
    const mid = (fr.top + lr.bottom) / 2 - br.top + body.scrollTop;
    body.scrollTop = Math.max(0, mid - body.clientHeight / 2);
  }
}

// ---- Select Bible ----
function digOpenPick(i) {
  dig.pickFor = i;
  $('digPickTitle').textContent = `Select Bible for tab ${i + 1}`;
  const list = $('digPickList');
  list.innerHTML = '';
  const add = (label, fn, cur) => {
    const b = document.createElement('button');
    b.className = 'small-btn full' + (cur ? ' on' : '');
    b.textContent = label;
    b.onclick = () => guarded(async () => { await fn(); });
    list.appendChild(b);
  };
  const cur = dig.sel[i];
  const set = sel => { dig.sel[i] = sel; digSaveSel(); $('digPickModal').classList.add('hidden'); return digRenderBibles(); };
  const v = state.verse;
  const scopes = ['source', 'work'];
  if (v && (v.work2_enabled || v.ref1)) scopes.push('ref1');
  scopes.push('ref2');
  for (const s of scopes) add('Project: ' + digProjectName(s), () => set({ kind: 'project', scope: s }), cur && cur.kind === 'project' && cur.scope === s);
  for (const f of digRecent()) add('File: ' + (f.title || f.name), () => set({ kind: 'file', path: f.path, title: f.title, name: f.name }), cur && cur.kind === 'file' && cur.path === f.path);
  add('Choose a Bible file from the phone…', async () => {
    const files = await pickBibleFiles();
    if (!files.length) return;
    toast('Reading ' + (files.length === 1 ? files[0][0] : files.length + ' files') + '…', 30000);
    try {
      const info = await invoke('dig_open', { files });
      const entry = { kind: 'file', path: info.path, title: info.title, name: files[0][0] };
      digRememberFile({ path: info.path, title: info.title, name: files[0][0] });
      $('toast').classList.add('hidden');
      await set(entry);
    } finally { $('toast').classList.add('hidden'); }
  });
  if (cur) add('Clear this panel', () => set(null));
  $('digPickModal').classList.remove('hidden');
}
$('btnCloseDigPick').onclick = () => $('digPickModal').classList.add('hidden');

// Opening the tab: the entry follows the selected Source word.
window.digShow = async function () {
  digLoadSel();
  digLoadTab();
  digBuildPanels();
  await digShowEntry();
  await digRenderBibles();
  digLoadCmts();
  await digRenderCmts();
};

// ---- theWord commentaries, in up to seven tabs under the Bibles ----
function digLoadCmts() {
  try {
    const l = JSON.parse(localStorage.getItem('tbm.digCmts') || '[]');
    if (Array.isArray(l)) dig.cmts = l.filter(x => x && x.path).slice(0, DIG_MAX_CMTS);
    const t = parseInt(localStorage.getItem('tbm.digCmtTab'), 10);
    dig.cmtTab = t >= 0 && t < dig.cmts.length ? t : 0;
  } catch (_) {}
}
function digSaveCmts() {
  try {
    localStorage.setItem('tbm.digCmts', JSON.stringify(dig.cmts));
    localStorage.setItem('tbm.digCmtTab', String(dig.cmtTab));
  } catch (_) {}
}

function digBuildCmts() {
  const host = $('digCmts');
  if (host.children.length) return;
  const card = document.createElement('div');
  card.className = 'card dig-cmt';
  card.innerHTML = '<div class="dig-sec">Commentaries</div><div class="atags cmt" id="cmtTabs"></div>' +
    '<div class="card-head"><span class="label" id="cmtLabel">Commentary</span><button class="small-btn" id="cmtRemove">Remove</button></div>' +
    '<div class="dig-cmt-body details-body" id="cmtBody"></div>' +
    '<div class="cmt-grip" id="cmtGrip" title="Drag to resize the commentary"><span></span></div>';
  host.appendChild(card);
  digSetupCmtResize();
  $('cmtBody').addEventListener('click', digRefClick);
  $('cmtRemove').onclick = () => {
    if (!dig.cmts.length) return;
    dig.cmts.splice(dig.cmtTab, 1);
    dig.cmtTab = Math.max(0, Math.min(dig.cmtTab, dig.cmts.length - 1));
    digSaveCmts();
    guarded(digRenderCmts);
  };
}

// The commentary panel is resized by dragging the bar under it; the height is remembered.
function digSetupCmtResize() {
  const body = $('cmtBody'), grip = $('cmtGrip');
  const lim = h => Math.round(Math.min(window.innerHeight * 0.85, Math.max(90, h)));
  try { const h = parseFloat(localStorage.getItem('tbm.cmtH')); if (h > 0) body.style.height = lim(h) + 'px'; } catch (_) {}
  let y0 = 0, h0 = 0, on = false;
  grip.addEventListener('pointerdown', e => {
    on = true; y0 = e.clientY; h0 = body.getBoundingClientRect().height;
    try { grip.setPointerCapture(e.pointerId); } catch (_) {}
    e.preventDefault();
  });
  grip.addEventListener('pointermove', e => { if (on) body.style.height = lim(h0 + e.clientY - y0) + 'px'; });
  const end = () => {
    if (!on) return;
    on = false;
    try { localStorage.setItem('tbm.cmtH', String(Math.round(body.getBoundingClientRect().height))); } catch (_) {}
  };
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
  grip.addEventListener('dblclick', () => { body.style.height = ''; try { localStorage.removeItem('tbm.cmtH'); } catch (_) {} });
}

function digCmtName(c) { return c.abbrev || c.title || c.name || 'Commentary'; }

function digDrawCmtTabs() {
  const box = $('cmtTabs');
  box.innerHTML = '';
  dig.cmts.forEach((c, i) => {
    const b = document.createElement('button');
    b.className = 'atag' + (i === dig.cmtTab ? ' on' : '');
    b.textContent = digCmtName(c);
    b.onclick = () => { dig.cmtTab = i; digSaveCmts(); guarded(digRenderCmts); };
    box.appendChild(b);
  });
  if (dig.cmts.length < DIG_MAX_CMTS) {
    const add = document.createElement('button');
    add.className = 'atag add';
    add.textContent = '+ Add';
    add.onclick = () => guarded(digAddCmt);
    box.appendChild(add);
  }
}

async function digAddCmt() {
  const files = await pickBibleFiles();
  if (!files.length) return;
  const [name, from] = files[0];
  toast('Reading ' + name + '…', 30000);
  try {
    const info = await invoke('cmt_open', { name, from });
    dig.cmts.push({ path: info.path, title: info.title, abbrev: info.abbrev, name });
    dig.cmtTab = dig.cmts.length - 1;
    digSaveCmts();
    toast('Added ' + (info.title || name));
  } catch (e) {
    toast(String(e), 6000);
    return;
  }
  await digRenderCmts();
}

// The verse the commentaries follow: the reference tapped in Dig, else the verse open on the Link tab.
function digCmtVerse() {
  if (dig.ref) return dig.ref;
  if (!state.verse) return null;
  const [b, c, v] = state.verse.pare_id.split(',').map(x => parseInt(x, 10));
  return { book: b, chap: c, v, vend: v, label: `${state.verse.book_name} ${state.verse.chapter_label}:${state.verse.label}` };
}

async function digRenderCmts() {
  digBuildCmts();
  digDrawCmtTabs();
  const body = $('cmtBody');
  const c = dig.cmts[dig.cmtTab];
  $('cmtRemove').classList.toggle('hidden', !c);
  if (!c) {
    $('cmtLabel').textContent = 'Commentary';
    body.innerHTML = '<span class="muted">Tap "+ Add" to choose a theWord commentary (.cmt.twm) from the phone. Up to seven can be kept here.</span>';
    return;
  }
  $('cmtLabel').textContent = c.title || digCmtName(c);
  const r = digCmtVerse();
  if (!r) { body.innerHTML = '<span class="muted">Open a verse first.</span>'; return; }
  const tab = dig.cmtTab;
  let entries;
  try { entries = await invoke('cmt_entries', { path: c.path, book: r.book, chapter: r.chap, verse: r.v, verseEnd: r.vend }); }
  catch (e) { body.textContent = String(e); return; }
  if (tab !== dig.cmtTab) return;
  body.innerHTML = '';
  if (!entries.length) { body.innerHTML = `<span class="muted">${esc(digCmtName(c))} has nothing on ${esc(r.label)}.</span>`; return; }
  for (const en of entries) {
    const box = document.createElement('div');
    box.className = 'cmt-entry ' + en.level;
    const h = document.createElement('div');
    h.className = 'cmt-ref';
    h.textContent = en.label;
    const t = document.createElement('div');
    renderParas(t, en.paras);
    box.append(h, t);
    body.appendChild(box);
  }
  digLinkRefs(body);
  body.scrollTop = 0;
}
