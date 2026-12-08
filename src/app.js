// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
const invoke = (cmd, args = {}) => window.__TAURI__.core.invoke(cmd, args);
const Tok = window.TbmTokenizer;

const state = {
  project: null,
  verse: null,
  chapterVerses: [],
  curBook: 1,
  curChap: 1,
  srcSyn: [],
  dstSyn: [],
  thirdSyn: [],
  pairs: [],
  pairs2: [],
  editing: false,
  // Association mode (off whenever a project is opened)
  linkMode: false,
  sel: new Set(),   // Source words chosen to link
  mark: new Set(),  // Work Text words marked for them
  phrase: false,    // a phrase was started with tap-and-hold
  done: false,      // every Source word of the verse is linked
  // Reading mode: the tapped word and the words linked to it
  focus: null,      // { side: 'src' | 'dst', idx }
  thirdChoice: 'ref1',
  detailsSeq: 0,
};

const $ = id => document.getElementById(id);
let pinching = false; // two fingers are zooming: no taps, holds or swipes meanwhile

function toast(msg, ms) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), ms || Math.max(2800, String(msg).length * 60));
}

// Runs an action and shows any error instead of failing silently.
async function guarded(fn) {
  try {
    return await fn();
  } catch (err) {
    toast('Error: ' + err, 6000);
    return undefined;
  }
}

// ---- dictionary entries laid out like the PC (paragraphs, indents, fonts, colours) ----

// The entries use dark colours (maroon, navy): lift them on the Night theme.
function themeColor(hex) {
  if (!hex || !isDarkTheme()) return hex || '';
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return hex;
  const [r, g, b] = [m[1], m[2], m[3]].map(x => parseInt(x, 16) / 255);
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  let h = 0;
  const l = (mx + mn) / 2;
  const d = mx - mn;
  const sat = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (d !== 0) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
  }
  return `hsl(${Math.round(h * 60 + 360) % 360}, ${Math.round(sat * 100)}%, ${Math.max(l, 0.72) * 100}%)`;
}

// 1 twip = 1/20 pt; the body text is 10 pt, so 200 twips = 1 em.
function renderParas(box, paras) {
  box.textContent = '';
  for (const p of paras || []) {
    const div = document.createElement('div');
    div.className = 'dpara';
    div.style.marginLeft = Math.max(p.li, 0) / 200 + 'em';
    div.style.textIndent = p.fi / 200 + 'em';
    div.style.marginTop = p.sb / 200 + 'em';
    div.style.marginBottom = p.sa / 200 + 'em';
    if (!p.runs.length) div.style.minHeight = '0.6em';
    for (const r of p.runs) {
      const sp = document.createElement('span');
      sp.textContent = r.t;
      if (r.b) sp.style.fontWeight = '700';
      if (r.i) sp.style.fontStyle = 'italic';
      if (r.u) sp.style.textDecoration = 'underline';
      if (r.sup) { sp.style.verticalAlign = 'super'; sp.style.fontSize = '0.75em'; }
      else if (r.sz !== 20) sp.style.fontSize = r.sz / 20 + 'em';
      if (r.font === 1) sp.className = 'dgk';
      else if (r.font === 2) sp.className = 'dhb';
      if (r.color) sp.style.color = themeColor(r.color);
      div.appendChild(sp);
    }
    box.appendChild(div);
  }
}

function stripTags(raw) {
  return (raw || '').replace(/<[^>]*>/g, '');
}

// ---- word data -------------------------------------------------------------

const isWord = s => s && s.kind === 'word';

function strongsOf(s) {
  const out = [];
  const re = /<W([GH])(\d+)[a-z]*>/gi;
  let m;
  while ((m = re.exec(s.raw)) !== null) out.push(m[1].toUpperCase() + Number(m[2]));
  return out;
}

function morphsOf(s) {
  const out = [];
  const re = /<WT([^ >]+)(?:\s+l="([^"]*)")?/g;
  let m;
  while ((m = re.exec(s.raw)) !== null) out.push({ code: m[1], lemma: m[2] || '' });
  return out;
}

function linkedSets(pairs) {
  const sa = new Set();
  const sb = new Set();
  for (const p of pairs) {
    p.a.forEach(i => sa.add(i));
    p.b.forEach(i => sb.add(i));
  }
  return { sa, sb };
}

function dstLinkedTo(srcIdxs, pairs = state.pairs) {
  const out = new Set();
  for (const p of pairs) if (p.a.some(i => srcIdxs.has(i))) p.b.forEach(j => out.add(j));
  return out;
}

function srcLinkedTo(dstIdx, pairs = state.pairs) {
  const out = new Set();
  for (const p of pairs) if (p.b.includes(dstIdx)) p.a.forEach(i => out.add(i));
  return out;
}

// ---- drawing a verse with its paragraphs, as the desktop lays it out --------
// <CM> spaced paragraph, <CI> tight paragraph, <CL> new line, <PF n> first-line
// indent, <PI n> left indent (<PI0>/<Pi> reset), <TS>…<Ts> heading.

// Translator's notes: <RF>…<Rf> blocks show as a small raised number; tap it to read the note.
const isNote = v => /^<\s*RF(\s[^>]*)?\s*>/i.test(v);
function noteText(raw) {
  return stripTags(raw.replace(/^<\s*RF[^>]*>/i, '').replace(/<\s*Rf\s*>\s*$/i, '')).replace(/\s+/g, ' ').trim();
}
const noteLetter = n => { let t = '', k = n; while (k > 0) { k--; t = String.fromCharCode(97 + (k % 26)) + t; k = Math.floor(k / 26); } return t; };
function noteMarker(raw, n) {
  const m = document.createElement('sup');
  m.className = 'fnote';
  m.textContent = noteLetter(n);
  m.addEventListener('click', e => {
    e.stopPropagation();
    $('noteTitle').textContent = 'Translator\'s note ' + noteLetter(n);
    $('noteBody').textContent = noteText(raw) || '(empty note)';
    $('noteModal').classList.remove('hidden');
  });
  return m;
}
$('btnCloseNote').onclick = () => $('noteModal').classList.add('hidden');

function renderVerse(container, syntagms, classOf, onTap, onHold) {
  let noteNo = 0;
  container.innerHTML = '';
  let para = null;
  const newPara = cls => {
    para = document.createElement('div');
    para.className = 'vpara' + (cls ? ' ' + cls : '');
    container.appendChild(para);
  };
  newPara('');
  syntagms.forEach((s, idx) => {
    if (s.kind === 'meta' || s.kind === 'tag') {
      const v = s.text;
      let m;
      if (isNote(v)) para.appendChild(noteMarker(v, ++noteNo));
      else if (v === '<CM>') newPara('p-spaced');
      else if (v === '<CI>') newPara('p-tight');
      else if (v === '<CL>') para.appendChild(document.createElement('br'));
      else if ((m = /^<PF(\d?)>$/.exec(v))) para.style.textIndent = (m[1] === '' ? 1 : Number(m[1])) * 1.5 + 'em';
      else if ((m = /^<PI(\d?)>$/.exec(v))) para.style.paddingLeft = (m[1] === '' ? 1 : Number(m[1])) * 1.5 + 'em';
      else if (v === '<Pi>') para.style.paddingLeft = '0';
      else if (v.startsWith('<TS')) {
        const h = document.createElement('div');
        h.className = 'vhead';
        h.textContent = stripTags(v).trim();
        container.insertBefore(h, para.childNodes.length ? null : para);
        if (para.childNodes.length) newPara('');
      }
      return;
    }
    if (s.kind === 'space') {
      para.appendChild(document.createTextNode(' '));
      return;
    }
    const sp = document.createElement('span');
    sp.className = (s.kind === 'word' ? 'tok' : 'punct') + (classOf ? classOf(idx, s) : '');
    sp.textContent = s.text;
    if (s.kind === 'word' && onTap) attachTap(sp, idx, onTap, onHold);
    para.appendChild(sp);
  });
}

// Tap, and tap-and-hold (450 ms) when a hold handler is given.
function attachTap(el, idx, onTap, onHold) {
  let timer = null;
  let held = false;
  el.addEventListener('pointerdown', () => {
    held = false;
    if (!onHold) return;
    timer = setTimeout(() => { if (pinching) return; held = true; guarded(() => onHold(idx)); }, 450);
  });
  const cancel = () => { clearTimeout(timer); timer = null; };
  el.addEventListener('pointerup', cancel);
  el.addEventListener('pointerleave', cancel);
  el.addEventListener('pointercancel', cancel);
  el.addEventListener('contextmenu', e => e.preventDefault());
  el.addEventListener('click', () => {
    if (held) { held = false; return; }
    if (pinching || swipe.suppressUntil > Date.now()) return;
    guarded(() => onTap(idx));
  });
}

// ---- the verse screen --------------------------------------------------------

function render() {
  const { sa, sb } = linkedSets(state.pairs);
  let srcHi = new Set();
  let dstHi = new Set();
  let thirdHi = new Set();
  if (state.linkMode) {
    thirdHi = dstLinkedTo(state.sel, state.pairs2);
  } else if (state.focus) {
    if (state.focus.side === 'src') {
      dstHi = dstLinkedTo(new Set([state.focus.idx]));
      thirdHi = dstLinkedTo(new Set([state.focus.idx]), state.pairs2);
    } else {
      srcHi = srcLinkedTo(state.focus.idx);
      thirdHi = dstLinkedTo(srcHi, state.pairs2);
    }
  }
  const focusSrc = !state.linkMode && state.focus && state.focus.side === 'src' ? state.focus.idx : -1;
  const focusDst = !state.linkMode && state.focus && state.focus.side === 'dst' ? state.focus.idx : -1;

  renderVerse($('sourceWords'), state.srcSyn, (idx, s) =>
    (sa.has(idx) ? ' linked' : '') +
    (strongsOf(s).length ? ' strong' : '') +
    (state.linkMode && state.sel.has(idx) ? ' selected' : '') +
    (idx === focusSrc ? ' selected' : '') +
    (srcHi.has(idx) ? ' paired-hi' : ''),
  onTapSource, null);

  renderVerse($('workWords'), state.dstSyn, (idx, s) =>
    (sb.has(idx) ? ' linked' : (isWord(s) ? ' unlinked' : '')) +
    (state.linkMode && state.mark.has(idx) ? ' marked' : '') +
    (idx === focusDst ? ' selected' : '') +
    (dstHi.has(idx) ? ' paired-hi' : ''),
  onTapWork, null);

  const work2 = state.verse && state.verse.work2_enabled && state.thirdChoice === 'ref1';
  renderVerse($('thirdBody'), state.thirdSyn, idx => ' plain' + (work2 && thirdHi.has(idx) ? ' paired-hi' : ''), null, null);

  // Strong's count and linked words, as the desktop's count
  const words = state.srcSyn.filter(isWord);
  const strongs = words.reduce((n, s) => n + strongsOf(s).length, 0);
  const linkedWords = state.srcSyn.reduce((n, s, i) => n + (isWord(s) && sa.has(i) ? 1 : 0), 0);
  $('strongCount').textContent = `${strongs} Strong's · ${linkedWords}/${words.length} linked`;

  // Association bar
  // visibility only, so the screen never shifts under the finger
  $('btnConfirm').classList.toggle('invisible', !state.linkMode);
  $('btnUnlink').classList.toggle('invisible', !(state.linkMode && dstLinkedTo(state.sel).size));
  $('btnConfirm').disabled = !state.sel.size;
  $('linkState').textContent = !state.linkMode
    ? 'Tap a word to see its links'
    : state.done
      ? 'All Source words linked'
      : state.sel.size > 1
        ? 'Tap more Source words or the Work Text words, then Confirm'
        : state.sel.size ? 'Tap the Work Text words, then Confirm' : 'Tap a Source word';
}

function selectionForDetails() {
  if (state.linkMode) return [...state.sel].sort((a, b) => a - b);
  if (!state.focus) return [];
  if (state.focus.side === 'src') return [state.focus.idx];
  return [...srcLinkedTo(state.focus.idx)].sort((a, b) => a - b);
}

async function showDetails() {
  const idxs = selectionForDetails();
  const box = $('detailsBody');
  const seq = ++state.detailsSeq;
  if (!idxs.length) {
    box.innerHTML = '';
    const m = document.createElement('span');
    m.className = 'muted';
    m.textContent = !state.linkMode && state.focus && state.focus.side === 'dst'
      ? 'This Work Text word is not linked to a Source word.'
      : 'Tap a word.';
    box.appendChild(m);
    return;
  }
  const words = idxs.map(i => state.srcSyn[i]).filter(Boolean);
  const strongs = [...new Set(words.flatMap(strongsOf))];
  const morphs = [...new Set(words.flatMap(s => morphsOf(s).map(m => m.code)))];
  const d = await invoke('word_details', { strongs, morphs });
  if (seq !== state.detailsSeq) return; // a newer tap came in
  const lex = new Map(d.lexicon.map(e => [e.number, e]));
  const mor = new Map(d.morph.map(e => [e.code, e]));
  box.innerHTML = '';
  for (const s of words) {
    const row = document.createElement('div');
    row.className = 'dword';
    const g = document.createElement('div');
    g.innerHTML = '';
    const gw = document.createElement('span');
    gw.className = 'dgreek';
    gw.textContent = s.text;
    g.appendChild(gw);
    const lemmas = [...new Set(morphsOf(s).map(m => m.lemma).filter(Boolean))];
    if (lemmas.length) {
      const l = document.createElement('span');
      l.className = 'dlemma';
      l.textContent = lemmas.join(', ');
      g.appendChild(l);
    }
    row.appendChild(g);
    for (const n of strongsOf(s)) {
      const e = lex.get(n);
      const div = document.createElement('div');
      div.className = 'dlex';
      const num = document.createElement('span');
      num.className = 'dnum';
      num.textContent = n;
      div.appendChild(num);
      if (!d.lexicon_ready) {
        div.appendChild(document.createTextNode('Choose the TGBEL dictionary in More > Dictionaries.'));
      } else if (!e || !e.found) {
        div.appendChild(document.createTextNode('not in the dictionary'));
      } else {
        div.appendChild(document.createTextNode(e.headword + ' '));
        if (e.part_of_speech) {
          const pos = document.createElement('span');
          pos.className = 'dpos';
          pos.textContent = e.part_of_speech;
          div.appendChild(pos);
        }
        const sh = document.createElement('div');
        sh.className = 'dshort';
        if (e.short_paras && e.short_paras.length) renderParas(sh, e.short_paras);
        else sh.textContent = e.short;
        div.appendChild(sh);
        div.onclick = () => guarded(() => openEntry(n, e.headword));
      }
      row.appendChild(div);
    }
    for (const m of morphsOf(s)) {
      const div = document.createElement('div');
      div.className = 'dmorph';
      const c = document.createElement('code');
      c.textContent = m.code;
      div.appendChild(c);
      const e = mor.get(m.code);
      if (d.morph_ready && e && e.found) div.appendChild(document.createTextNode(e.lines.join(' · ')));
      row.appendChild(div);
    }
    box.appendChild(row);
  }
}

async function openEntry(number, headword) {
  const paras = await invoke('lexicon_entry', { number });
  $('entryTitle').textContent = `${number} ${headword || ''}`;
  renderParas($('entryBody'), paras);
  $('entryModal').classList.remove('hidden');
  $('entryBody').scrollTop = 0;
}
$('btnCloseEntry').onclick = () => $('entryModal').classList.add('hidden');

function refresh() {
  render();
  guarded(showDetails);
}

// ---- association -------------------------------------------------------------

// The next Source word with no link, in reading order after `after`
// (then from the start of the verse), as the desktop selects it.
function autoSelect(after) {
  const { sa } = linkedSets(state.pairs);
  const free = i => isWord(state.srcSyn[i]) && !sa.has(i);
  let next = -1;
  for (let i = after + 1; i < state.srcSyn.length; i++) if (free(i)) { next = i; break; }
  if (next < 0) for (let i = 0; i <= after && i < state.srcSyn.length; i++) if (free(i)) { next = i; break; }
  state.phrase = false;
  state.mark = new Set();
  state.sel = new Set(next >= 0 ? [next] : []);
  state.done = next < 0;
}

async function onTapSource(idx) {
  if (!state.linkMode) {
    state.focus = { side: 'src', idx };
    refresh();
    return;
  }
  state.done = false;
  // One tap per word: tapping adds a Source word to the selection, tapping it again removes it.
  if (state.sel.has(idx)) {
    state.sel.delete(idx);
    // Work Text marks that only this word was linked to go with it.
    const keep = dstLinkedTo(state.sel);
    dstLinkedTo(new Set([idx])).forEach(j => { if (!keep.has(j)) state.mark.delete(j); });
  } else {
    state.sel.add(idx);
    dstLinkedTo(new Set([idx])).forEach(j => state.mark.add(j));
  }
  if (!state.sel.size) state.mark = new Set();
  refresh();
}

async function onTapWork(idx) {
  if (!state.linkMode) {
    state.focus = { side: 'dst', idx };
    refresh();
    return;
  }
  if (!state.sel.size) {
    toast('Choose a Source word first');
    return;
  }
  if (state.mark.has(idx)) state.mark.delete(idx);
  else state.mark.add(idx);
  render();
}

// The desktop's status rule (SyncStatusAndTreeNodes) when links change.
function statusAfterLinks() {
  const sts = state.project.statuses || [];
  if (!sts.length) return null;
  const first = sts[0].id;
  const associating = sts.length > 1 ? sts[1].id : first;
  const last = sts[sts.length - 1].id;
  const cur = state.verse.status;
  const { sa, sb } = linkedSets(state.pairs);
  const count = (syn, set) => syn.reduce((acc, s, i) => {
    if (isWord(s)) { acc.tot++; if (set.has(i)) acc.n++; }
    return acc;
  }, { n: 0, tot: 0 });
  const src = count(state.srcSyn, sa);
  const dst = count(state.dstSyn, sb);
  let target = cur;
  if (src.n === 0 && dst.n === 0) target = first;
  else if ((src.tot > 0 && src.n === src.tot) || (dst.tot > 0 && dst.n === dst.tot)) {
    if (cur === first || cur === associating) target = last;
  } else if (cur === first || cur === last) target = associating;
  return target !== cur ? target : null;
}

async function commitPairs() {
  const xml = Tok.serializePairs(state.pairs);
  const newStatus = statusAfterLinks();
  await invoke('save_verse_pairs', { pareId: state.verse.pare_id, pairs: xml, status: newStatus });
  state.verse.pairs = xml;
  if (newStatus !== null) updateStatusDots(newStatus);
}

async function confirmLink() {
  if (!state.linkMode || !state.sel.size) return;
  const a = [...state.sel].sort((x, y) => x - y);
  const b = [...state.mark].sort((x, y) => x - y);
  if (b.length) {
    // A word belongs to one link only: links sharing a chosen word are replaced.
    state.pairs = state.pairs.filter(p => !p.a.some(i => a.includes(i)) && !p.b.some(j => b.includes(j)));
    state.pairs.push({ a, b });
    await commitPairs();
  } else if (!dstLinkedTo(state.sel).size) {
    toast('Skipped: no Work Text word marked');
  }
  autoSelect(a[a.length - 1]);
  refresh();
}

async function unlinkSelection() {
  if (!state.sel.size) return;
  const before = state.pairs.length;
  state.pairs = state.pairs.filter(p => !p.a.some(i => state.sel.has(i)));
  if (state.pairs.length !== before) {
    await commitPairs();
    toast('Unlinked');
  }
  state.mark = new Set();
  state.done = false;
  refresh();
}

$('btnConfirm').onclick = () => guarded(confirmLink);
$('btnUnlink').onclick = () => guarded(unlinkSelection);
$('btnClearSel').onclick = () => {
  state.sel = new Set();
  state.mark = new Set();
  state.phrase = false;
  state.focus = null;
  refresh();
};

$('chkLinkMode').onchange = () => {
  state.linkMode = $('chkLinkMode').checked;
  state.focus = null;
  if (state.linkMode && state.verse) autoSelect(-1);
  else { state.sel = new Set(); state.mark = new Set(); state.phrase = false; state.done = false; }
  refresh();
};

// ---- statuses ----------------------------------------------------------------

function renderStatusDots() {
  const box = $('statusDots');
  box.innerHTML = '';
  for (const s of (state.project && state.project.statuses) || []) {
    const d = document.createElement('button');
    d.className = 'dot';
    d.dataset.status = s.id;
    d.style.background = s.color;
    d.title = s.caption;
    d.setAttribute('aria-label', s.caption);
    d.onclick = () => guarded(async () => {
      if (!state.verse) return;
      await invoke('set_verse_status', { pareId: state.verse.pare_id, status: s.id });
      updateStatusDots(s.id);
    });
    box.appendChild(d);
  }
}

function updateStatusDots(st) {
  state.verse.status = st;
  document.querySelectorAll('#statusDots .dot').forEach(d => {
    d.classList.toggle('active', Number(d.dataset.status) === st);
  });
  const def = ((state.project && state.project.statuses) || []).find(s => s.id === st);
  $('statusName').textContent = def ? def.caption : '';
  $('navSep').classList.toggle('hidden', !def);
}

// ---- verse loading -----------------------------------------------------------

function otherWorkLabel(v) {
  return v.work2_enabled ? `Work Text ${v.active_work === 2 ? 1 : 2}` : 'Reference 1';
}

// "Work Text - AMB OT": the panel name with the Bible's short title, as the desktop names its texts.
const named = (base, title) => (title && title.trim() ? `${base} - ${title.trim()}` : base);
function titles() {
  return (state.project && state.project.titles) || {};
}
function refLabel(v, which) {
  const t = titles();
  return which === 'ref2' ? named('Reference 2', t.ref2) : named(otherWorkLabel(v), t.ref1);
}

function fillThirdPanel(v) {
  const sel = $('thirdSelect');
  const opts = [['ref1', refLabel(v, 'ref1')], ['ref2', refLabel(v, 'ref2')]];
  sel.innerHTML = '';
  for (const [val, label] of opts) {
    const o = document.createElement('option');
    o.value = val;
    o.textContent = label;
    sel.appendChild(o);
  }
  sel.value = state.thirdChoice;
  state.thirdSyn = Tok.parseVerse(state.thirdChoice === 'ref2' ? v.ref2 : v.ref1, v.tokenizer_version);
}
$('thirdSelect').onchange = () => {
  state.thirdChoice = $('thirdSelect').value;
  if (state.verse) fillThirdPanel(state.verse);
  render();
};

async function loadVerse(pareId) {
  const v = await invoke('get_verse', { pareId });
  state.verse = v;
  const [b, c] = pareId.split(',').map(Number);
  state.curBook = b;
  state.curChap = c;
  $('navMain').textContent = `${v.book_name} ${v.chapter_label}:${v.label}`;
  $('navProj').textContent = state.project ? state.project.name : '';
  $('dockVerse').textContent = 'Verse ' + v.label;
  const t = titles();
  const workName = named(v.work2_enabled ? `Work Text ${v.active_work}` : 'Work Text', t.work);
  $('workLabel').textContent = workName;
  $('srcLabel').textContent = named('Source', t.source);
  $('ref1Label').textContent = refLabel(v, 'ref1');
  $('ref2Label').textContent = refLabel(v, 'ref2');
  $('optWork').textContent = workName;
  $('optSource').textContent = named('Source', t.source);
  $('optRef1').textContent = refLabel(v, 'ref1');
  $('optRef2').textContent = refLabel(v, 'ref2');

  state.srcSyn = Tok.parseVerse(v.source, v.tokenizer_version);
  state.dstSyn = Tok.parseVerse(v.work_text, v.tokenizer_version);
  state.pairs = Tok.parsePairs(v.pairs);
  state.pairs2 = Tok.parsePairs(v.pairs2);
  fillThirdPanel(v);
  state.focus = null;
  if (state.linkMode) autoSelect(-1);
  else { state.sel = new Set(); state.mark = new Set(); state.phrase = false; state.done = false; }
  refresh();
  updateStatusDots(v.status);

  $('ref1Body').textContent = stripTags(v.ref1) || '(empty)';
  $('ref2Body').textContent = stripTags(v.ref2) || '(empty)';
  $('txtComments').value = v.comments || '';
  if (state.editing) $('txtWorkEdit').value = v.work_text;

  await loadChapterList();
  await refreshChapterView();
}

async function loadChapterList() {
  state.chapterVerses = await invoke('list_chapter_verses', { bookId: state.curBook, chapter: state.curChap });
}

// Scrolls the Chapter list so the active verse sits in the middle of the screen.
function centerActiveVerse() {
  const area = $('mainArea');
  const act = $('chapterLines').querySelector('.cverse.active, .chap-line.active');
  if (!act) return;
  const go = () => {
    const a = area.getBoundingClientRect(), r = act.getBoundingClientRect();
    area.scrollTop += (r.top + r.height / 2) - (a.top + a.height / 2);
  };
  go();
  requestAnimationFrame(go);
}

// The chapter as running paragraphs (the verse's own <CM>/<CI>/<TS> layout), with small verse numbers.
function renderChapterFlow(container, lines) {
  const ver = state.verse && state.verse.tokenizer_version;
  let para = null, vspan = null, noteNo = 0;
  const newPara = cls => {
    para = document.createElement('div');
    para.className = 'vpara' + (cls ? ' ' + cls : '');
    container.appendChild(para);
    vspan = null;
  };
  newPara('');
  for (const line of lines) {
    const active = !!(state.verse && line.pare_id === state.verse.pare_id);
    const go = () => guarded(async () => { switchTab('work'); await loadVerse(line.pare_id); });
    let started = false;
    vspan = null;
    const ensure = () => {
      if (!vspan) {
        vspan = document.createElement('span');
        vspan.className = 'cverse' + (active ? ' active' : '');
        vspan.onclick = go;
        para.appendChild(vspan);
      }
      return vspan;
    };
    const begin = () => {
      if (started) return;
      started = true;
      const n = document.createElement('span');
      n.className = 'cnum';
      n.textContent = line.label;
      ensure().appendChild(n);
    };
    for (const s of Tok.parseVerse(line.text || '', ver)) {
      if (s.kind === 'meta' || s.kind === 'tag') {
        const v = s.text;
        let m;
        if (isNote(v)) { begin(); ensure().appendChild(noteMarker(v, ++noteNo)); }
        else if (v === '<CM>') newPara('p-spaced');
        else if (v === '<CI>') newPara('p-tight');
        else if (v === '<CL>') para.appendChild(document.createElement('br'));
        else if ((m = /^<PF(\d?)>$/.exec(v))) para.style.textIndent = (m[1] === '' ? 1 : Number(m[1])) * 1.5 + 'em';
        else if ((m = /^<PI(\d?)>$/.exec(v))) para.style.paddingLeft = (m[1] === '' ? 1 : Number(m[1])) * 1.5 + 'em';
        else if (v === '<Pi>') para.style.paddingLeft = '0';
        else if (v.startsWith('<TS')) {
          const h = document.createElement('div');
          h.className = 'vhead';
          h.textContent = stripTags(v).trim();
          container.insertBefore(h, para.childNodes.length ? null : para);
          if (para.childNodes.length) newPara('');
        }
        continue;
      }
      if (s.kind === 'space') { (vspan || para).appendChild(document.createTextNode(' ')); continue; }
      begin();
      ensure().appendChild(document.createTextNode(s.text));
    }
    if (!started) { begin(); const e = document.createElement('span'); e.className = 'muted'; e.textContent = ' (empty)'; ensure().appendChild(e); }
    para.appendChild(document.createTextNode(' '));
  }
}

async function refreshChapterView() {
  if ($('tabChapter').classList.contains('hidden')) return;
  const panel = $('chapPanelSelect').value;
  const lines = await invoke('get_chapter_view', {
    bookId: state.curBook,
    chapter: state.curChap,
    panel: panel === 'interlinear' ? 'work' : panel,
  });
  const container = $('chapterLines');
  container.innerHTML = '';
  if (panel !== 'interlinear') {
    container.className = 'card chap-flow';
    renderChapterFlow(container, lines);
    centerActiveVerse();
    return;
  }
  container.className = 'chapter-lines';
  for (const line of lines) {
    const div = document.createElement('div');
    div.className = 'chap-line' + (state.verse && line.pare_id === state.verse.pare_id ? ' active' : '');
    if (panel === 'interlinear') {
      const src = document.createElement('div');
      src.className = 'chap-src';
      src.textContent = stripTags(line.source);
      div.appendChild(src);
    }
    const spanV = document.createElement('span');
    spanV.className = 'chap-v';
    spanV.textContent = line.label;
    div.appendChild(spanV);
    div.appendChild(document.createTextNode(stripTags(line.text) || '(empty)'));
    div.onclick = () => guarded(async () => {
      switchTab('work');
      await loadVerse(line.pare_id);
    });
    container.appendChild(div);
  }
  centerActiveVerse();
}

function switchTab(name) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
  ['Work', 'Refs', 'Chapter', 'Notes'].forEach(p => {
    $('tab' + p).classList.toggle('hidden', p.toLowerCase() !== name);
  });
  $('dock').classList.toggle('hidden', name !== 'work' || !state.project);
  if (name === 'chapter') guarded(refreshChapterView);
}

async function onProjectLoaded(summary) {
  state.project = summary;
  state.editing = false;
  state.linkMode = false; // association is always off when a project opens
  $('chkLinkMode').checked = false;
  $('editBox').classList.add('hidden');
  $('workWords').classList.remove('hidden');
  $('emptyState').classList.add('hidden');
  renderStatusDots();
  switchTab('work');
  await loadVerse(summary.initial_ref);
  toast(summary.backup_note ? summary.backup_note : `Opened ${summary.name}`, summary.backup_note ? 9000 : 0);
}

// ---- swipe between verses ------------------------------------------------------

const swipe = { x: 0, y: 0, t: 0, active: false, suppressUntil: 0 };
$('mainArea').addEventListener('pointerdown', e => {
  if (!state.verse || state.editing || $('tabWork').classList.contains('hidden')) return;
  if (e.target.closest('textarea, select, input, button')) return;
  swipe.active = true;
  swipe.x = e.clientX;
  swipe.y = e.clientY;
  swipe.t = Date.now();
});
$('mainArea').addEventListener('pointerup', e => {
  if (!swipe.active) return;
  swipe.active = false;
  const dx = e.clientX - swipe.x;
  const dy = e.clientY - swipe.y;
  if (Math.abs(dx) > 70 && Math.abs(dx) > 1.8 * Math.abs(dy) && Date.now() - swipe.t < 900) {
    swipe.suppressUntil = Date.now() + 350;
    guarded(() => stepVerse(dx < 0 ? 1 : -1)); // right to left = next verse
  }
});
$('mainArea').addEventListener('pointercancel', () => { swipe.active = false; });

// ---- pinch to zoom ---------------------------------------------------------------
// Two fingers on a verse panel change the Bible text size; on the dictionary
// panel or an open entry they change the dictionary text size. Each is
// remembered on this phone. Ctrl + mouse wheel (or a trackpad pinch) does the same.

const ZOOMS = {
  bible: { key: 'tbm.zoom.bible', css: '--bible-fs', def: 17, min: 11, max: 42, cur: 17 },
  dict: { key: 'tbm.zoom.dict', css: '--dict-fs', def: 14, min: 10, max: 34, cur: 14 },
  edit: { key: 'tbm.zoom.edit', css: '--edit-fs', def: 17, min: 10, max: 40, cur: 17 },
};

function applyZoom(z) {
  document.documentElement.style.setProperty(z.css, z.cur.toFixed(1) + 'px');
}

function loadZooms() {
  for (const z of Object.values(ZOOMS)) {
    let v = NaN;
    try { v = parseFloat(localStorage.getItem(z.key)); } catch (_) {}
    z.cur = v >= z.min && v <= z.max ? v : z.def;
    applyZoom(z);
  }
}

function saveZoom(z) {
  try { localStorage.setItem(z.key, String(z.cur)); } catch (_) {}
}

function zoomAt(x, y) {
  const el = document.elementFromPoint(x, y);
  if (!el) return null;
  if (el.closest('#detailsBody, #entryBody')) return ZOOMS.dict;
  if (el.closest('#editBox')) return ZOOMS.edit;
  if (el.closest('#entryModal')) return null;
  if (el.closest('#mainArea') && !el.closest('#tabNotes')) return ZOOMS.bible;
  return null;
}

const pinch = { z: null, d0: 0, base: 0 };
const fingerGap = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);

document.addEventListener('touchstart', e => {
  if (e.touches.length !== 2) return;
  const t = e.touches;
  const z = zoomAt((t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2);
  if (!z) return;
  pinch.z = z;
  pinch.d0 = Math.max(fingerGap(t), 1);
  pinch.base = z.cur;
  pinching = true;
  swipe.active = false;
}, { passive: true });

document.addEventListener('touchmove', e => {
  if (!pinch.z || e.touches.length !== 2) return;
  if (e.cancelable) e.preventDefault();
  const z = pinch.z;
  z.cur = Math.min(z.max, Math.max(z.min, pinch.base * fingerGap(e.touches) / pinch.d0));
  applyZoom(z);
}, { passive: false });

function endPinch(e) {
  if (!pinch.z || e.touches.length >= 2) return;
  saveZoom(pinch.z);
  pinch.z = null;
  swipe.active = false;
  swipe.suppressUntil = Date.now() + 400;
  setTimeout(() => { pinching = false; }, 400);
}
document.addEventListener('touchend', endPinch, { passive: true });
document.addEventListener('touchcancel', endPinch, { passive: true });

document.addEventListener('wheel', e => {
  if (!e.ctrlKey) return;
  const z = zoomAt(e.clientX, e.clientY);
  if (!z) return;
  e.preventDefault();
  z.cur = Math.min(z.max, Math.max(z.min, z.cur * (e.deltaY < 0 ? 1.06 : 1 / 1.06)));
  applyZoom(z);
  clearTimeout(z.saveT);
  z.saveT = setTimeout(() => saveZoom(z), 400);
}, { passive: false });

loadZooms();

// ---- opening projects ----------------------------------------------------------

// Android: the native picker copies the chosen file straight into app storage
// (a large project never passes through the web view's memory).
window.__tbmPicked = (path, name) => guarded(async () => {
  if (!path) return;
  toast('Opening ' + name + '...');
  const summary = await invoke('open_project_file', { sourcePath: path, displayName: name, removeSource: true });
  await onProjectLoaded(summary);
});
window.__tbmPickFailed = msg => toast('Open failed: ' + msg, 6000);

function openFilePicker() {
  if (window.TbmFiles && window.TbmFiles.pickProject) {
    window.TbmFiles.pickProject();
    return;
  }
  $('fileInput').value = '';
  $('fileInput').click();
}

// Fallback without the Android picker (small files only).
$('fileInput').onchange = e => guarded(async () => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const parts = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)));
  }
  const summary = await invoke('import_project_bytes', { fileName: file.name, bytesB64: btoa(parts.join('')) });
  await onProjectLoaded(summary);
});

$('btnOpen').onclick = () => { $('moreModal').classList.add('hidden'); openFilePicker(); };
$('btnOpenHero').onclick = openFilePicker;

document.querySelectorAll('.tab').forEach(t => {
  t.onclick = () => {
    if (!state.project) return;
    switchTab(t.dataset.tab);
  };
});

// ---- editing -------------------------------------------------------------------

$('btnEditToggle').onclick = () => {
  if (!state.verse) return;
  state.editing = !state.editing;
  $('editBox').classList.toggle('hidden', !state.editing);
  $('workWords').classList.toggle('hidden', state.editing);
  if (state.editing) {
    $('txtWorkEdit').value = state.verse.work_text;
    $('txtWorkEdit').focus();
  }
};

$('btnCancelEdit').onclick = () => {
  state.editing = false;
  $('editBox').classList.add('hidden');
  $('workWords').classList.remove('hidden');
};

$('btnSaveEdit').onclick = () => guarded(async () => {
  if (!state.verse) return;
  const text = $('txtWorkEdit').value;
  const v = state.verse;
  let pairs = null;
  if (text !== v.work_text) {
    // Keep each link on the same word after the edit.
    const remapped = Tok.remapAfterEdit(state.dstSyn, Tok.parseVerse(text, v.tokenizer_version), state.pairs);
    pairs = Tok.serializePairs(remapped);
    const lost = state.pairs.length - remapped.length;
    if (lost > 0) toast(`${lost} link(s) removed: their words were deleted`, 5000);
  }
  await invoke('save_verse_text', { pareId: v.pare_id, workText: text, pairs });
  state.editing = false;
  $('editBox').classList.add('hidden');
  $('workWords').classList.remove('hidden');
  await loadVerse(v.pare_id);
  toast('Saved Work Text');
});

// ---- navigation ----------------------------------------------------------------

$('btnPrevVerse').onclick = () => guarded(() => stepVerse(-1));
$('btnNextVerse').onclick = () => guarded(() => stepVerse(1));

async function stepVerse(delta) {
  if (!state.verse || !state.chapterVerses.length) return;
  const idx = state.chapterVerses.findIndex(v => v.pare_id === state.verse.pare_id);
  const next = state.chapterVerses[idx + delta];
  if (next) {
    await loadVerse(next.pare_id);
    return;
  }
  // Move on to the next or previous chapter of the book.
  const bk = state.project.books.find(x => x.book_id === state.curBook);
  if (!bk) return;
  const ci = bk.chapters.findIndex(c => c.number === state.curChap) + delta;
  if (ci < 0 || ci >= bk.chapters.length) return;
  const verses = await invoke('list_chapter_verses', { bookId: state.curBook, chapter: bk.chapters[ci].number });
  const target = delta > 0 ? verses[0] : verses[verses.length - 1];
  if (target) await loadVerse(target.pare_id);
}

$('btnSaveComments').onclick = () => guarded(async () => {
  if (!state.verse) return;
  await invoke('save_verse_comments', { pareId: state.verse.pare_id, comments: $('txtComments').value });
  state.verse.comments = $('txtComments').value;
  toast('Comments saved');
});

$('chapPanelSelect').onchange = () => guarded(refreshChapterView);

$('btnNav').onclick = () => {
  if (!state.project) return;
  const sb = $('selBook');
  sb.innerHTML = '';
  for (const b of state.project.books) {
    const opt = document.createElement('option');
    opt.value = b.book_id;
    opt.textContent = b.name;
    if (b.book_id === state.curBook) opt.selected = true;
    sb.appendChild(opt);
  }
  guarded(fillChapters);
  $('navModal').classList.remove('hidden');
};

async function fillChapters() {
  const bId = Number($('selBook').value);
  const bk = state.project.books.find(x => x.book_id === bId);
  const sc = $('selChapter');
  sc.innerHTML = '';
  for (const c of (bk ? bk.chapters : [])) {
    const opt = document.createElement('option');
    opt.value = c.number;
    opt.textContent = c.label === 'Prologue' ? 'Prologue' : `Ch ${c.label}`;
    if (bId === state.curBook && c.number === state.curChap) opt.selected = true;
    sc.appendChild(opt);
  }
  await fillVerseGrid();
}

async function fillVerseGrid() {
  const bId = Number($('selBook').value);
  const cId = Number($('selChapter').value);
  const verses = await invoke('list_chapter_verses', { bookId: bId, chapter: cId });
  const grid = $('verseGrid');
  grid.innerHTML = '';
  const colours = new Map(((state.project && state.project.statuses) || []).map(s => [s.id, s.color]));
  for (const v of verses) {
    const btn = document.createElement('button');
    btn.className = 'v-btn';
    btn.style.borderLeft = `4px solid ${colours.get(v.status) || 'transparent'}`;
    btn.textContent = v.label;
    btn.onclick = () => guarded(async () => {
      $('navModal').classList.add('hidden');
      await loadVerse(v.pare_id);
    });
    grid.appendChild(btn);
  }
}

$('selBook').onchange = () => guarded(fillChapters);
$('selChapter').onchange = () => guarded(fillVerseGrid);
$('btnCloseNav').onclick = () => $('navModal').classList.add('hidden');

const THEMES = [
  { id: 'night', name: 'Night', dark: true, bar: '#111318', c: ['#111318', '#1b1f27', '#4c8dff', '#e8ecf2'] },
  { id: 'sepia', name: 'Sepia', dark: false, bar: '#f4ecd8', c: ['#f4ecd8', '#fbf6e8', '#8a4e2c', '#2d241e'] },
  { id: 'oled', name: 'Midnight Black', dark: true, bar: '#000000', c: ['#000000', '#0b0b0d', '#3ddc97', '#ececf0'] },
  { id: 'forest', name: 'Forest', dark: true, bar: '#0f1a14', c: ['#0f1a14', '#16241c', '#7fd18b', '#e3efe6'] },
  { id: 'dusk', name: 'Dusk', dark: true, bar: '#181427', c: ['#181427', '#221c36', '#b799ff', '#ebe7f7'] },
  { id: 'paper', name: 'Paper', dark: false, bar: '#f3f4f6', c: ['#f3f4f6', '#ffffff', '#2563eb', '#1f2430'] },
  { id: 'sky', name: 'Sky', dark: false, bar: '#e8f3fb', c: ['#e8f3fb', '#f7fbfe', '#0b7cc0', '#16324a'] },
];
function isDarkTheme() {
  const t = THEMES.find(x => x.id === document.documentElement.getAttribute('data-theme'));
  return !t || t.dark;
}
function applyTheme(id, save) {
  const t = THEMES.find(x => x.id === id) || THEMES[0];
  document.documentElement.setAttribute('data-theme', t.id);
  if (window.TbmBars) window.TbmBars.set(t.bar, !t.dark);
  if (save) { try { localStorage.setItem('tbm.theme', t.id); } catch (_) {} }
  for (const el of document.querySelectorAll('.theme-card')) el.classList.toggle('active', el.dataset.id === t.id);
  if (state.verse) guarded(showDetails);
}
(function initThemes() {
  const grid = $('themeGrid');
  for (const t of THEMES) {
    const b = document.createElement('button');
    b.className = 'theme-card';
    b.dataset.id = t.id;
    b.innerHTML = '<div class="sw">' + t.c.map(c => '<i style="background:' + c + '"></i>').join('') + '</div>' + t.name;
    b.onclick = () => applyTheme(t.id, true);
    grid.appendChild(b);
  }
  let saved = null;
  try { saved = localStorage.getItem('tbm.theme'); } catch (_) {}
  applyTheme(saved || 'night', false);
})();
$('btnTheme').onclick = () => { $('moreModal').classList.add('hidden'); $('themeModal').classList.remove('hidden'); };
$('btnCloseTheme').onclick = () => $('themeModal').classList.add('hidden');

// ---- dictionaries ----------------------------------------------------------------

function showDictStates(list) {
  for (const d of list) {
    const el = $(d.kind === 'lexicon' ? 'dictLexicon' : 'dictMorph');
    const what = d.kind === 'lexicon' ? 'TGBEL dictionary' : 'Morph codes';
    el.textContent = d.ready
      ? `${what}: ${d.abbrev || d.title} (${d.entries} entries)`
      : d.source ? `${what}: ${d.name} (cannot be opened; choose it again)` : `${what}: not chosen`;
  }
}

// Reopens the dictionaries chosen earlier (read in place on Android).
async function initDictionaries() {
  let list = await invoke('dictionary_settings');
  for (const d of list) {
    if (!d.ready && d.source.startsWith('content:') && window.TbmFiles && window.TbmFiles.openDictionary) {
      const path = window.TbmFiles.openDictionary(d.kind, d.source);
      if (path) {
        try { await invoke('activate_dictionary', { kind: d.kind, path }); } catch (_) {}
      }
    }
  }
  list = await invoke('dictionary_settings');
  showDictStates(list);
}

window.__tbmDictPicked = (kind, path, name, uri) => guarded(async () => {
  toast('Opening ' + name + '...', 20000);
  await invoke('choose_dictionary', { kind, path, name, source: uri || '' });
  showDictStates(await invoke('dictionary_settings'));
  toast(name + ' ready');
  if (state.verse) await showDetails();
});

function pickDictionary(kind) {
  if (window.TbmFiles && window.TbmFiles.pickDictionary) window.TbmFiles.pickDictionary(kind);
  else toast('Choosing a dictionary needs the Android app');
}
$('btnPickLexicon').onclick = () => pickDictionary('lexicon');
$('btnPickMorph').onclick = () => pickDictionary('morph');

// ---- export and GitHub ---------------------------------------------------------

$('btnMenu').onclick = () => guarded(async () => {
  if (state.project) {
    const cfg = (await invoke('get_github_config')) || {};
    $('ghRepo').value = cfg.repo_url || '';
    $('ghBranch').value = cfg.branch || '';
    $('ghFolder').value = cfg.folder || '';
    $('ghToken').value = cfg.token || '';
  }
  const sw = $('btnSwitchWork');
  const w2 = !!(state.project && state.project.work2_enabled);
  sw.classList.toggle('hidden', !w2);
  if (w2) sw.textContent = state.project.active_work === 2 ? 'Switch to Work Text 1' : 'Switch to Work Text 2';
  showDictStates((await invoke('dictionary_settings')) || []);
  $('moreModal').classList.remove('hidden');
});
$('btnCloseMore').onclick = () => $('moreModal').classList.add('hidden');

function saveToDevice(path, name, label) {
  if (window.TbmFiles) {
    window.__tbmSaved = res => toast(label + ': ' + res);
    window.TbmFiles.saveAs(path, name);
  } else {
    toast('Prepared ' + label + ' at ' + path);
  }
}

$('btnExportProject').onclick = () => guarded(async () => {
  const [path, name] = await invoke('prepare_export_project');
  saveToDevice(path, name, 'Project copy');
});

$('btnExportUsfm').onclick = () => guarded(async () => {
  const [path, name] = await invoke('export_usfm_book', { bookId: state.curBook });
  saveToDevice(path, name, 'USFM');
});

async function saveGitHubSettings() {
  await invoke('save_github_config', {
    cfg: {
      repo_url: $('ghRepo').value,
      branch: $('ghBranch').value,
      folder: $('ghFolder').value,
      token: $('ghToken').value,
    },
  });
}

$('btnSaveGh').onclick = () => guarded(async () => {
  await saveGitHubSettings();
  toast('GitHub settings saved');
});

$('btnCommitGh').onclick = () => guarded(async () => {
  await saveGitHubSettings();
  toast('Committing to GitHub...', 60000);
  const msg = await invoke('github_commit_book', { bookId: state.curBook });
  toast(msg, 6000);
});

// ---- retractable Word details ----
(function () {
  const card = document.querySelector('.card.details');
  const set = (folded, save) => {
    card.classList.toggle('folded', folded);
    $('btnDetailsFold').setAttribute('aria-expanded', String(!folded));
    $('foldArrow').innerHTML = folded ? '&#9656;' : '&#9662;';
    if (save) { try { localStorage.setItem('tbm.details.folded', folded ? '1' : '0'); } catch (_) {} }
  };
  let f = false;
  try { f = localStorage.getItem('tbm.details.folded') === '1'; } catch (_) {}
  set(f, false);
  $('btnDetailsFold').onclick = () => set(!card.classList.contains('folded'), true);
})();

// ---- Switch to Work Text 1 or 2 (desktop: Work Text 2 menu) ----
$('btnSwitchWork').onclick = () => guarded(async () => {
  if (!state.project || !state.project.work2_enabled) return;
  if (state.editing) { toast('Save or cancel the Work Text edit first'); return; }
  $('moreModal').classList.add('hidden');
  toast('Switching Work Text…', 20000);
  const summary = await invoke('switch_work_text', { pareId: state.verse ? state.verse.pare_id : '' });
  await onProjectLoaded(summary);
  toast('Now working on Work Text ' + summary.active_work, 3500);
});

// ---- About ----
async function appVersion() {
  try { return await window.__TAURI__.app.getVersion(); } catch (_) { return ''; }
}
$('btnAbout').onclick = async () => {
  $('moreModal').classList.add('hidden');
  const v = await appVersion();
  $('aboutVersion').textContent = v ? 'Version ' + v : 'Version';
  $('aboutModal').classList.remove('hidden');
};
$('btnCloseAbout').onclick = () => $('aboutModal').classList.add('hidden');
$('btnCopyRepo').onclick = async () => {
  try { await navigator.clipboard.writeText($('aboutRepo').textContent.trim()); toast('Link copied'); }
  catch (_) { toast($('aboutRepo').textContent.trim(), 6000); }
};

// ---- Publish to GitHub ----
let publishBusy = false;
function pubLog(line) {
  const el = $('pubLog');
  el.textContent += (el.textContent ? '\n' : '') + line;
  el.scrollTop = el.scrollHeight;
}
function pubNames() {
  const base = $('pubBase').value.trim() || 'module';
  const ext = state.pubScope === 'OT' ? '.ot' : state.pubScope === 'NT' ? '.nt' : '.ont';
  $('pubTheWordName').textContent = base + ext;
  $('pubUsfmName').textContent = base + '.usfm.zip';
}
$('pubBase').oninput = pubNames;
$('btnPublish').onclick = () => guarded(async () => {
  if (!state.project) { toast('Open a project first'); return; }
  const cfg = await invoke('get_publish_settings');
  state.pubScope = cfg.scope;
  $('pubRepo').textContent = cfg.repo_url ? cfg.repo_url.replace('https://github.com/', '') + (cfg.has_token ? '' : '  (token missing)') : 'not set: fill in Menu \u2192 GitHub and Save Settings';
  $('pubTheWord').checked = cfg.theword;
  $('pubUsfm').checked = cfg.usfm_zip;
  $('pubBase').value = cfg.base_filename;
  $('pubTag').value = cfg.release_tag;
  $('pubUpdate').checked = cfg.update_release;
  $('pubLog').textContent = '';
  pubNames();
  $('moreModal').classList.add('hidden');
  $('publishModal').classList.remove('hidden');
});
$('btnClosePublish').onclick = () => {
  if (publishBusy) { toast('Publishing is still running. Please wait.'); return; }
  $('publishModal').classList.add('hidden');
};
$('btnDoPublish').onclick = async () => {
  if (publishBusy) return;
  publishBusy = true;
  const btn = $('btnDoPublish');
  btn.disabled = true;
  $('pubLog').textContent = '';
  let unlisten = null;
  try {
    if (window.__TAURI__.event && window.__TAURI__.event.listen) {
      unlisten = await window.__TAURI__.event.listen('publish-progress', e => pubLog(String(e.payload)));
    }
    await saveGitHubSettings();
    const cfg = await invoke('get_publish_settings');
    cfg.theword = $('pubTheWord').checked;
    cfg.usfm_zip = $('pubUsfm').checked;
    cfg.base_filename = $('pubBase').value;
    cfg.release_tag = $('pubTag').value;
    cfg.update_release = $('pubUpdate').checked;
    const res = await invoke('publish_github', { settings: cfg, notes: $('pubNotes').value });
    pubLog('Done. Release ' + res.tag + ': ' + res.release_url);
    pubLog('Files: ' + res.files.join(', '));
    (res.warnings || []).forEach(w => pubLog('Warning: ' + w));
    toast('Published to release ' + res.tag, 5000);
  } catch (e) {
    pubLog('Failed: ' + e);
  } finally {
    if (unlisten) unlisten();
    publishBusy = false;
    btn.disabled = false;
  }
};

// ---- app updates ----
let pendingUpdate = null;
function plainNotes(md) {
  return (md || '').replace(/^#+\s*/gm, '').replace(/\*\*/g, '').replace(/^- /gm, '\u2022 ').trim();
}
async function checkUpdate(manual) {
  let info;
  try {
    info = await invoke('check_for_update');
  } catch (e) {
    if (manual) toast('Could not check for updates: ' + e, 5000);
    return;
  }
  if (!info) return;
  $('updVersion').textContent = 'Version: ' + info.current;
  if (!info.newer) {
    if (manual) toast('You have the latest version (' + info.current + ').', 3500);
    return;
  }
  pendingUpdate = info;
  const mb = info.size ? ' (' + (info.size / 1048576).toFixed(0) + ' MB)' : '';
  $('updTitle').textContent = 'Version ' + info.latest + ' is available' + mb;
  $('updNotes').textContent = 'You have ' + info.current + '.\n\n' + plainNotes(info.notes);
  $('updStatus').textContent = '';
  $('btnInstallUpdate').disabled = false;
  $('updateModal').classList.remove('hidden');
}
$('btnCheckUpdate').onclick = () => { $('moreModal').classList.add('hidden'); checkUpdate(true); };
$('btnCloseUpdate').onclick = () => $('updateModal').classList.add('hidden');
$('btnInstallUpdate').onclick = async () => {
  if (!pendingUpdate) return;
  const btn = $('btnInstallUpdate');
  btn.disabled = true;
  $('updStatus').textContent = 'Downloading… please keep the app open.';
  try {
    const path = await invoke('download_update', { url: pendingUpdate.asset_url, name: pendingUpdate.asset_name });
    if (!(window.TbmFiles && window.TbmFiles.installUpdate)) {
      $('updStatus').textContent = 'Downloaded, but this device cannot start the installer.';
      return;
    }
    const r = window.TbmFiles.installUpdate(path);
    if (r === 'ok') {
      $('updStatus').textContent = 'Android will now ask you to confirm the install.';
    } else if (r === 'needs-permission') {
      $('updStatus').textContent = 'Allow "Install unknown apps" for TBM on the screen that opened, come back, then tap Download and install again.';
      btn.disabled = false;
    } else {
      $('updStatus').textContent = r;
      btn.disabled = false;
    }
  } catch (e) {
    $('updStatus').textContent = String(e);
    btn.disabled = false;
  }
};

(async function init() {
  guarded(initDictionaries);
  setTimeout(() => checkUpdate(false), 1500);
  try {
    const recent = await invoke('list_recent_projects');
    const box = $('recentList');
    for (const p of recent) {
      const btn = document.createElement('button');
      btn.className = 'small-btn';
      btn.textContent = 'Resume: ' + p.split(/[\\/]/).pop();
      btn.onclick = () => guarded(async () => {
        const s = await invoke('open_project_file', { sourcePath: p });
        await onProjectLoaded(s);
      });
      box.appendChild(btn);
    }
  } catch (_) {}
})();
