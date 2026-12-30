// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Bro. Ed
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
  dst2Syn: [],      // the other Work Text, when both are on screen
  thirdSyn: [],
  pairs: [],
  pairs2: [],
  editing: false,
  editing2: false,
  // Both Work Texts on screen (Menu -> Work Texts shown: 2)
  dual: false,
  mark2: new Set(), // words of the other Work Text marked for the Source words
  // Association mode (off whenever a project is opened)
  linkMode: false,
  sel: new Set(),   // Source words chosen to link
  mark: new Set(),  // Work Text words marked for them
  autoMark: false,  // true while state.mark was auto-predicted (not tapped manually)
  autoMarkSource: '', // 'memory' | 'grammar' | 'next' | ''
  lastDstIdx: -1,   // last linked word index in active Work Text (reading-order hint)
  linkUndo: [],     // unlimited per-verse undo stack for Link mode Confirm actions
  phrase: false,    // a phrase was started with tap-and-hold
  done: false,      // every Source word of the verse is linked
  // Reading mode: the tapped word and the words linked to it
  focus: null,      // { side: 'src' | 'dst' | 'dst2', idx }
  thirdChoice: (function () { try { return localStorage.getItem('tbm.thirdChoice') || 'ref1'; } catch (_) { return 'ref1'; } })(),
  thirdSeq: 0,
  thirdExtMsg: '',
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

// theWord text-style tags, as the reader draws them: <FR> words of Jesus (red), <FI> added words (italic),
// <FO> Old Testament quotation, <FU> underline, <b> <i> <u> <s> <sup> <sub> and <font color=...>.
const FX_OPEN = { '<FR>': 'fr', '<FI>': 'fi', '<FO>': 'fo', '<FU>': 'fu', '<b>': 'b', '<i>': 'i', '<u>': 'u', '<s>': 's', '<sup>': 'sup', '<sub>': 'sub' };
const FX_CLOSE = { '<Fr>': 'fr', '<Fi>': 'fi', '<Fo>': 'fo', '<Fu>': 'fu', '</b>': 'b', '</i>': 'i', '</u>': 'u', '</s>': 's', '</sup>': 'sup', '</sub>': 'sub' };
const newFx = () => ({ set: new Set(), colors: [] });
// Opens or closes a style for a tag piece; true when the tag was a style tag.
function fxTag(v, fx) {
  let m;
  if (FX_OPEN[v]) { fx.set.add(FX_OPEN[v]); return true; }
  if (FX_CLOSE[v]) { fx.set.delete(FX_CLOSE[v]); return true; }
  if ((m = /^<font\s+color\s*=\s*"?([^">\s]+)"?\s*>$/i.exec(v))) {
    let c = m[1];
    if (/^[0-9a-f]{6}$/i.test(c)) c = '#' + c;
    fx.colors.push(window.CSS && CSS.supports('color', c) ? c : '');
    return true;
  }
  if (v === '</font>') { fx.colors.pop(); return true; }
  return false;
}
const fxOn = fx => fx.set.size > 0 || fx.colors.some(Boolean);
function fxStyle(el, fx) {
  fx.set.forEach(k => el.classList.add('fx-' + k));
  const c = [...fx.colors].reverse().find(Boolean);
  if (c) el.style.color = c;
}

function renderVerse(container, syntagms, classOf, onTap, onHold) {
  let noteNo = 0;
  const fx = newFx();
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
      if (fxTag(v, fx)) return;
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
      if (fxOn(fx)) {
        const gap = document.createElement('span');
        gap.textContent = ' ';
        fxStyle(gap, fx);
        para.appendChild(gap);
      } else para.appendChild(document.createTextNode(' '));
      return;
    }
    const sp = document.createElement('span');
    sp.className = (s.kind === 'word' ? 'tok' : 'punct') + (classOf ? classOf(idx, s) : '');
    sp.textContent = s.text;
    fxStyle(sp, fx);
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
  const two = linkedSets(state.pairs2);
  let srcHi = new Set();
  let dstHi = new Set();
  let dst2Hi = new Set();
  let thirdHi = new Set();
  if (state.linkMode) {
    thirdHi = dstLinkedTo(state.sel, state.pairs2);
  } else if (state.focus) {
    if (state.focus.side === 'src') {
      const one = new Set([state.focus.idx]);
      dstHi = dstLinkedTo(one);
      dst2Hi = thirdHi = dstLinkedTo(one, state.pairs2);
    } else if (state.focus.side === 'dst') {
      srcHi = srcLinkedTo(state.focus.idx);
      dst2Hi = thirdHi = dstLinkedTo(srcHi, state.pairs2);
    } else {
      srcHi = srcLinkedTo(state.focus.idx, state.pairs2);
      dstHi = dstLinkedTo(srcHi);
    }
  }
  const focusOf = side => (!state.linkMode && state.focus && state.focus.side === side ? state.focus.idx : -1);
  const focusSrc = focusOf('src');
  const srcLinked = state.dual ? new Set([...sa, ...two.sa]) : sa;

  renderVerse($('sourceWords'), state.srcSyn, (idx, s) =>
    (srcLinked.has(idx) ? ' linked' : '') +
    (strongsOf(s).length ? ' strong' : '') +
    (state.linkMode && state.sel.has(idx) ? ' selected' : '') +
    (idx === focusSrc ? ' selected' : '') +
    (srcHi.has(idx) ? ' paired-hi' : ''),
  onTapSource, idx => copyWord(state.srcSyn[idx] && state.srcSyn[idx].text));

  renderVerse($('workWords'), state.dstSyn, (idx, s) =>
    (sb.has(idx) ? ' linked' : (isWord(s) ? ' unlinked' : '')) +
    (state.linkMode && state.mark.has(idx) ? ' marked' : '') +
    (idx === focusOf('dst') ? ' selected' : '') +
    (dstHi.has(idx) ? ' paired-hi' : ''),
  onTapWork, idx => onHoldWork(idx, false));

  if (state.dual) {
    renderVerse($('work2Words'), state.dst2Syn, (idx, s) =>
      (two.sb.has(idx) ? ' linked' : (isWord(s) ? ' unlinked' : '')) +
      (state.linkMode && state.mark2.has(idx) ? ' marked' : '') +
      (idx === focusOf('dst2') ? ' selected' : '') +
      (dst2Hi.has(idx) ? ' paired-hi' : ''),
    onTapWork2, idx => onHoldWork(idx, true));
  }

  const work2 = !state.dual && state.verse && state.verse.work2_enabled && state.thirdChoice === 'ref1';
  if (state.thirdExtMsg) {
    $('thirdBody').innerHTML = '';
    const sp = document.createElement('span');
    sp.className = 'muted';
    sp.textContent = state.thirdExtMsg;
    $('thirdBody').appendChild(sp);
  } else {
    renderVerse($('thirdBody'), state.thirdSyn, idx => ' plain' + (work2 && thirdHi.has(idx) ? ' paired-hi' : ''), null, null);
  }

  // Strong's count and linked words, as the desktop's count
  const words = state.srcSyn.filter(isWord);
  const strongs = words.reduce((n, s) => n + strongsOf(s).length, 0);
  const linkedIn = set => state.srcSyn.reduce((n, s, i) => n + (isWord(s) && set.has(i) ? 1 : 0), 0);
  $('strongCount').textContent = state.dual
    ? `${strongs} Strong's · ${linkedIn(state.project.active_work === 1 ? sa : two.sa)}/${words.length} · ${linkedIn(state.project.active_work === 1 ? two.sa : sa)}/${words.length} linked`
    : `${strongs} Strong's · ${linkedIn(sa)}/${words.length} linked`;

  // Association bar
  // visibility only, so the screen never shifts under the finger
  // Link on: Confirm (plus Unlink when a selected Source word is linked).
  // Link off: Unlink only, and only while the word you tapped is linked.
  const canUnlink = state.linkMode
    ? !!(dstLinkedTo(state.sel).size || (state.dual && dstLinkedTo(state.sel, state.pairs2).size))
    : focusIsLinked();
  $('btnConfirm').classList.toggle('hidden', !state.linkMode);
  $('btnConfirm').classList.toggle('invisible', !state.linkMode);
  $('btnSkip').classList.toggle('hidden', !state.linkMode);
  $('btnScan').classList.toggle('hidden', !state.linkMode);
  const canUndo = state.linkMode && state.linkUndo.length > 0 && !state.editing;
  $('btnUndoLink').classList.toggle('hidden', !canUndo);
  $('btnUndoLink').disabled = !canUndo;
  $('btnUnlink').classList.toggle('hidden', !canUnlink);
  $('btnConfirm').disabled = !state.sel.size;
  $('btnSkip').disabled = !state.srcSyn.some(isWord) || state.editing;
  $('btnScan').disabled = !state.sel.size || state.editing;
  syncDockVisibility();
  const target = state.dual ? 'words of Work Text 1 or 2' : 'Work Text words';
  $('linkState').textContent = !state.linkMode
    ? 'Tap a word to see its links'
    : state.done
      ? 'All Source words linked'
      : state.sel.size > 1
        ? `Tap more Source words or the ${target}, then Confirm`
        : state.sel.size
          ? (state.autoMark && state.mark.size
            ? (state.autoMarkSource === 'memory'
              ? 'Suggested from memory — tap Confirm or adjust'
              : state.autoMarkSource === 'grammar'
                ? 'Suggested from Filipino rules — tap Confirm or adjust'
                : 'Next unlinked word selected — tap Confirm or adjust')
            : (state.dual ? `Tap the ${target}, then Confirm` : 'Tap the Work Text words, then Confirm (or hold one)'))
          : (state.mark.size || state.mark2.size)
            ? 'Now tap the Source word'
            : 'Tap a Source word, or a Work Text word first';
}

function selectionForDetails() {
  if (state.linkMode) return [...state.sel].sort((a, b) => a - b);
  if (!state.focus) return [];
  if (state.focus.side === 'src') return [state.focus.idx];
  const pairs = state.focus.side === 'dst2' ? state.pairs2 : state.pairs;
  return [...srcLinkedTo(state.focus.idx, pairs)].sort((a, b) => a - b);
}

async function showDetails() {
  const idxs = selectionForDetails();
  const box = $('detailsBody');
  const seq = ++state.detailsSeq;
  if (!idxs.length) {
    box.innerHTML = '';
    const m = document.createElement('span');
    m.className = 'muted';
    m.textContent = !state.linkMode && state.focus && state.focus.side !== 'src'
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
  if (window.memShow) guarded(window.memShow);
}

// ---- association -------------------------------------------------------------

// The next Source word with no link, in reading order after `after`
// (then from the start of the verse), as the desktop selects it.
function autoSelect(after) {
  const { sa } = linkedSets(state.pairs);
  const sa2 = linkedSets(state.pairs2).sa;
  const hasWords = syn => syn.some(isWord);
  // With both Work Texts on screen, a Source word is done when it is linked in each Work Text that has words.
  const free = i => isWord(state.srcSyn[i]) && (state.dual
    ? (hasWords(state.dstSyn) && !sa.has(i)) || (hasWords(state.dst2Syn) && !sa2.has(i))
    : !sa.has(i));
  let next = -1;
  for (let i = after + 1; i < state.srcSyn.length; i++) if (free(i)) { next = i; break; }
  if (next < 0) for (let i = 0; i <= after && i < state.srcSyn.length; i++) if (free(i)) { next = i; break; }
  state.phrase = false;
  state.sel = new Set(next >= 0 ? [next] : []);
  state.mark = dstLinkedTo(state.sel);
  state.mark2 = state.dual ? dstLinkedTo(state.sel, state.pairs2) : new Set();
  state.done = next < 0;
  state.autoSel = next >= 0;   // chosen by the app, not by a tap
  state.workFirst = false;
  state.autoMark = false;
  state.autoMarkSource = '';
  if (window.memResetAuto) window.memResetAuto();
}

async function onTapSource(idx) {
  if (!state.linkMode) {
    state.focus = { side: 'src', idx };
    refresh();
    return;
  }
  state.done = false;
  // Work Text words were tapped while the app's own choice was selected: the Source word you
  // tap now replaces that choice (Work Text first). Otherwise taps add to the selection.
  if (state.autoSel && state.workFirst) state.sel = new Set();
  if (state.autoMark) {
    // Keep auto-selected AWT highlights when adding another Source Text word
    // (multi-ST linking); only clear them when deselecting back to none.
    const addingSrc = state.sel.size >= 1 && !state.sel.has(idx);
    if (!addingSrc) {
      state.mark = new Set();
      if (window.memResetAuto) window.memResetAuto();
    }
    state.autoMark = false;
    state.autoMarkSource = '';
  }
  state.autoSel = false;
  state.workFirst = false;
  // One tap per word: tapping adds a Source word to the selection, tapping it again removes it.
  const one = new Set([idx]);
  if (state.sel.has(idx)) {
    state.sel.delete(idx);
    // Work Text marks that only this word was linked to go with it.
    const keep = dstLinkedTo(state.sel);
    dstLinkedTo(one).forEach(j => { if (!keep.has(j)) state.mark.delete(j); });
    const keep2 = dstLinkedTo(state.sel, state.pairs2);
    dstLinkedTo(one, state.pairs2).forEach(j => { if (!keep2.has(j)) state.mark2.delete(j); });
  } else {
    state.sel.add(idx);
    dstLinkedTo(one).forEach(j => state.mark.add(j));
    if (state.dual) dstLinkedTo(one, state.pairs2).forEach(j => state.mark2.add(j));
  }
  if (!state.sel.size) { state.mark = new Set(); state.mark2 = new Set(); }
  refresh();
}

// Tapping a Work Text word before any Source word of your own (Associate on) is allowed.
// The word the app selected stays selected; if you then tap a Source word, that word is used instead.
function startWorkFirst() {
  if (state.autoSel && !state.autoMark && state.mark.size === 0 && state.mark2.size === 0) {
    state.workFirst = true;
  }
}

async function onTapWork(idx) {
  if (!state.linkMode) {
    state.focus = { side: 'dst', idx };
    refresh();
    return;
  }
  if (state.autoMark) state.autoSel = false;
  startWorkFirst();
  state.autoMark = false;
  state.autoMarkSource = '';
  if (state.mark.has(idx)) state.mark.delete(idx);
  else state.mark.add(idx);
  refresh();
}

// A word of the other Work Text (both on screen): its own marks and links.
async function onTapWork2(idx) {
  if (!state.linkMode) {
    state.focus = { side: 'dst2', idx };
    refresh();
    return;
  }
  startWorkFirst();
  if (state.mark2.has(idx)) state.mark2.delete(idx);
  else state.mark2.add(idx);
  refresh();
}

// Tap and hold a Work Text word = add it to the marked words and Confirm
// (several Source and Work Text words may already be selected; works in either Work Text).
async function onHoldWork(idx, other) {
  if (!state.linkMode) {
    // Link off: holding a word copies it
    const syn = other ? state.dst2Syn : state.dstSyn;
    copyWord(syn[idx] && syn[idx].text);
    return;
  }
  startWorkFirst();
  if (!other) { state.autoMark = false; state.autoMarkSource = ''; }
  (other ? state.mark2 : state.mark).add(idx);
  if (!state.sel.size) {
    toast('Now tap the Source word');
    refresh();
    return;
  }
  if (navigator.vibrate) { try { navigator.vibrate(15); } catch (_) {} }
  await confirmLink();
}

// The desktop's status rule (SyncStatusAndTreeNodes) when links change.
function statusAfterLinks(other) {
  const sts = state.project.statuses || [];
  if (!sts.length) return null;
  const first = sts[0].id;
  const associating = sts.length > 1 ? sts[1].id : first;
  const last = sts[sts.length - 1].id;
  const cur = other ? state.verse.status2 : state.verse.status;
  const { sa, sb } = linkedSets(other ? state.pairs2 : state.pairs);
  const count = (syn, set) => syn.reduce((acc, s, i) => {
    if (isWord(s)) { acc.tot++; if (set.has(i)) acc.n++; }
    return acc;
  }, { n: 0, tot: 0 });
  const src = count(state.srcSyn, sa);
  const dst = count(other ? state.dst2Syn : state.dstSyn, sb);
  let target = cur;
  if (src.n === 0 && dst.n === 0) target = first;
  else if ((src.tot > 0 && src.n === src.tot) || (dst.tot > 0 && dst.n === dst.tot)) {
    if (cur === first || cur === associating) target = last;
  } else if (cur === first || cur === last) target = associating;
  return target !== cur ? target : null;
}

async function commitPairs(other) {
  const xml = Tok.serializePairs(other ? state.pairs2 : state.pairs);
  const newStatus = statusAfterLinks(other);
  await invoke('save_verse_pairs', { pareId: state.verse.pare_id, pairs: xml, status: newStatus, other: !!other });
  markTouched();
  if (other) state.verse.pairs2 = xml;
  else state.verse.pairs = xml;
  if (newStatus !== null) {
    if (other) updateStatus2(newStatus);
    else updateStatusDots(newStatus);
  }
}

const clonePairs = ps => (ps || []).map(p => ({ a: p.a.slice(), b: p.b.slice() }));

async function confirmLink() {
  if (!state.linkMode || !state.sel.size) return;
  const a = [...state.sel].sort((x, y) => x - y);
  const b = [...state.mark].sort((x, y) => x - y);
  const b2 = state.dual ? [...state.mark2].sort((x, y) => x - y) : [];
  if (b.length || b2.length) {
    state.linkUndo.push({
      pareId: state.verse ? state.verse.pare_id : '',
      pairs: b.length ? clonePairs(state.pairs) : null,
      pairs2: b2.length ? clonePairs(state.pairs2) : null,
      lastDstIdx: state.lastDstIdx,
      sel: a.slice(),
    });
  }
  // A word belongs to one link only: links sharing a chosen word are replaced.
  const relink = (pairs, bb) => pairs.filter(p => !p.a.some(i => a.includes(i)) && !p.b.some(j => bb.includes(j))).concat([{ a, b: bb }]);
  if (b.length) {
    state.pairs = relink(state.pairs, b);
    state.lastDstIdx = b[b.length - 1];
    await commitPairs(false);
  }
  if (b2.length) {
    state.pairs2 = relink(state.pairs2, b2);
    await commitPairs(true);
  }
  if (!b.length && !b2.length && !dstLinkedTo(state.sel).size && !(state.dual && dstLinkedTo(state.sel, state.pairs2).size)) {
    toast('Skipped: no Work Text word marked');
  }
  autoSelect(a[a.length - 1]);
  refresh();
}

async function undoLastLink() {
  if (!state.linkMode || !state.verse || !state.linkUndo.length) return;
  const entry = state.linkUndo.pop();
  if (!entry || entry.pareId !== state.verse.pare_id) {
    state.linkUndo = [];
    refresh();
    return;
  }
  if (entry.pairs !== null) {
    state.pairs = entry.pairs;
    await commitPairs(false);
  }
  if (entry.pairs2 !== null) {
    state.pairs2 = entry.pairs2;
    await commitPairs(true);
  }
  state.lastDstIdx = entry.lastDstIdx;
  state.sel = new Set(entry.sel);
  state.mark = dstLinkedTo(state.sel);
  state.mark2 = state.dual ? dstLinkedTo(state.sel, state.pairs2) : new Set();
  state.autoSel = false;
  state.workFirst = false;
  state.autoMark = false;
  state.autoMarkSource = '';
  state.done = false;
  if (window.memResetAuto) window.memResetAuto();
  refresh();
  const el = document.querySelector('#sourceWords .tok.selected');
  if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// Link off: is the tapped word (Source, Work Text or the other Work Text) part of a link?
function focusIsLinked() {
  const f = state.focus;
  if (!f || state.linkMode || !state.verse) return false;
  const has = (pairs, k) => (pairs || []).some(p => p[k].includes(f.idx));
  if (f.side === 'src') return has(state.pairs, 'a') || (state.dual && has(state.pairs2, 'a'));
  if (f.side === 'dst') return has(state.pairs, 'b');
  return !!state.dual && has(state.pairs2, 'b');
}

// Unlink for the tapped word while Link is off: removes the link(s) it belongs to.
async function unlinkFocus() {
  const f = state.focus;
  if (!f) return;
  const k = f.side === 'src' ? 'a' : 'b';
  let any = false;
  if (f.side !== 'dst2') {
    const before = state.pairs.length;
    state.pairs = state.pairs.filter(p => !p[k].includes(f.idx));
    if (state.pairs.length !== before) { await commitPairs(false); any = true; }
  }
  if (state.dual && f.side !== 'dst') {
    const before2 = state.pairs2.length;
    state.pairs2 = state.pairs2.filter(p => !p[k].includes(f.idx));
    if (state.pairs2.length !== before2) { await commitPairs(true); any = true; }
  }
  if (any) toast('Unlinked');
  refresh();
}

async function unlinkSelection() {
  if (!state.linkMode) return unlinkFocus();
  if (!state.sel.size) return;
  const before = state.pairs.length;
  state.pairs = state.pairs.filter(p => !p.a.some(i => state.sel.has(i)));
  let any = false;
  if (state.pairs.length !== before) {
    await commitPairs(false);
    any = true;
  }
  if (state.dual) {
    const before2 = state.pairs2.length;
    state.pairs2 = state.pairs2.filter(p => !p.a.some(i => state.sel.has(i)));
    if (state.pairs2.length !== before2) {
      await commitPairs(true);
      any = true;
    }
  }
  if (any) toast('Unlinked');
  state.mark = new Set();
  state.mark2 = new Set();
  state.autoMark = false;
  state.autoMarkSource = '';
  state.done = false;
  if (window.memSkipAuto) window.memSkipAuto();
  refresh();
}

function skipSourceWord(unlinkedOnly = false) {
  if (!state.linkMode || state.editing || !state.verse) return;
  const linkedSrc = unlinkedOnly ? linkedSets(state.pairs).sa : null;
  const srcWords = [];
  for (let i = 0; i < state.srcSyn.length; i++) {
    const s = state.srcSyn[i];
    if (!isWord(s)) continue;
    if (unlinkedOnly && (s.italic || linkedSrc.has(i))) continue;
    srcWords.push(i);
  }
  if (!srcWords.length) {
    if (unlinkedOnly) toast('No unlinked Source words left');
    return;
  }
  const cur = state.sel.size ? Math.max(...state.sel) : -1;
  let next = srcWords.find(i => i > cur);
  if (next === undefined) next = srcWords[0];
  state.phrase = false;
  state.done = false;
  state.sel = new Set([next]);
  state.mark = dstLinkedTo(state.sel);
  state.mark2 = state.dual ? dstLinkedTo(state.sel, state.pairs2) : new Set();
  state.autoSel = true;
  state.workFirst = false;
  state.autoMark = false;
  state.autoMarkSource = '';
  if (window.memResetAuto) window.memResetAuto();
  refresh();
  const el = document.querySelector('#sourceWords .tok.selected');
  if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

$('btnConfirm').onclick = () => guarded(confirmLink);
$('btnUndoLink').onclick = () => guarded(undoLastLink);
$('btnUnlink').onclick = () => guarded(unlinkSelection);
attachTap($('btnSkip'), 0, () => skipSourceWord(false), () => skipSourceWord(true));
attachTap($('btnScan'), 0,
  () => { if (window.memScanNext) window.memScanNext(); },
  () => { if (window.memScanNextUnlinked) window.memScanNextUnlinked(); }
);
$('btnClearSel').onclick = () => {
  state.sel = new Set();
  state.mark = new Set();
  state.mark2 = new Set();
  state.autoMark = false;
  state.autoMarkSource = '';
  state.phrase = false;
  state.focus = null;
  if (window.memResetAuto) window.memResetAuto();
  refresh();
};

$('chkLinkMode').onchange = () => {
  const f = state.focus;
  state.linkMode = $('chkLinkMode').checked;
  if (!state.linkMode) state.linkUndo = [];
  state.focus = null;
  state.autoMark = false; state.autoMarkSource = '';
  if (window.memResetAuto) window.memResetAuto();
  if (state.linkMode && state.verse && f) {
    // The word tapped before turning Associate on stays selected; no jump to the next word until Confirm.
    state.sel = new Set(); state.mark = new Set(); state.mark2 = new Set();
    state.phrase = false; state.done = false; state.autoSel = false;
    if (f.side === 'src') {
      state.sel.add(f.idx);
      state.mark = dstLinkedTo(state.sel);
      state.mark2 = state.dual ? dstLinkedTo(state.sel, state.pairs2) : new Set();
    } else if (f.side === 'dst') {
      state.sel = srcLinkedTo(f.idx, state.pairs);
      state.mark = state.sel.size ? dstLinkedTo(state.sel, state.pairs) : new Set([f.idx]);
      state.mark.add(f.idx);
      state.mark2 = state.dual && state.sel.size ? dstLinkedTo(state.sel, state.pairs2) : new Set();
    } else {
      state.sel = srcLinkedTo(f.idx, state.pairs2);
      state.mark = state.sel.size ? dstLinkedTo(state.sel, state.pairs) : new Set();
      state.mark2 = state.sel.size ? dstLinkedTo(state.sel, state.pairs2) : new Set([f.idx]);
      state.mark2.add(f.idx);
    }
  } else if (state.linkMode && state.verse) autoSelect(-1);
  else { state.sel = new Set(); state.mark = new Set(); state.mark2 = new Set(); state.phrase = false; state.done = false; }
  refresh();
};

// ---- statuses ----------------------------------------------------------------

// Status circles: the top bar's for the Work Text being worked on; with both
// Work Texts on screen each card has its own.
function fillDots(box, other) {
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
      await invoke('set_verse_status', { pareId: state.verse.pare_id, status: s.id, other });
      markTouched();
      if (other) updateStatus2(s.id);
      else updateStatusDots(s.id);
    });
    box.appendChild(d);
  }
}

function renderStatusDots() {
  fillDots($('statusDots'), false);
  fillDots($('workDots'), false);
  fillDots($('work2Dots'), true);
}

function updateStatus2(st) {
  if (state.verse) state.verse.status2 = st;
  document.querySelectorAll('#work2Dots .dot').forEach(d => {
    d.classList.toggle('active', Number(d.dataset.status) === st);
  });
}

function updateStatusDots(st) {
  state.verse.status = st;
  document.querySelectorAll('#statusDots .dot, #workDots .dot').forEach(d => {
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

const THIRD_EXTRAS_KEY = 'tbm.thirdExtras';
const THIRD_CHOICE_KEY = 'tbm.thirdChoice';
const THIRD_EXTRA_SLOTS = 2;

function loadThirdExtras() {
  try {
    const arr = JSON.parse(localStorage.getItem(THIRD_EXTRAS_KEY) || 'null');
    if (Array.isArray(arr)) {
      return [0, 1].map(i => (arr[i] && arr[i].path ? arr[i] : null));
    }
  } catch (_) {}
  return [null, null];
}
function saveThirdExtras(arr) {
  try { localStorage.setItem(THIRD_EXTRAS_KEY, JSON.stringify(arr.slice(0, THIRD_EXTRA_SLOTS))); } catch (_) {}
}
function recentExtBibles() {
  try { return JSON.parse(localStorage.getItem('tbm.digFiles') || '[]'); } catch (_) { return []; }
}
function rememberExtBible(f) {
  const list = recentExtBibles().filter(x => x && x.path !== f.path);
  list.unshift({ path: f.path, title: f.title, name: f.name });
  try { localStorage.setItem('tbm.digFiles', JSON.stringify(list.slice(0, 12))); } catch (_) {}
}
function extraBibleTitle(entry, idx) {
  const base = `Reference ${idx + 3}`;
  const t = entry && (entry.title || entry.name) ? String(entry.title || entry.name).trim() : '';
  return t ? `${base} - ${t}` : base;
}

function fillThirdPanel(v) {
  const sel = $('thirdSelect');
  const extras = loadThirdExtras();
  const opts = [];
  // With both Work Texts on screen the other one is not repeated here.
  if (!state.dual) opts.push(['ref1', refLabel(v, 'ref1')]);
  opts.push(['ref2', refLabel(v, 'ref2')]);
  for (let i = 0; i < THIRD_EXTRA_SLOTS; i += 1) {
    if (extras[i]) opts.push(['ext' + i, extraBibleTitle(extras[i], i)]);
  }
  if (!opts.some(([val]) => val === state.thirdChoice)) {
    state.thirdChoice = state.dual ? 'ref2' : 'ref1';
  }
  sel.innerHTML = '';
  for (const [val, label] of opts) {
    const o = document.createElement('option');
    o.value = val;
    o.textContent = label;
    sel.appendChild(o);
  }
  sel.value = state.thirdChoice;
  const filledCount = extras.filter(Boolean).length;
  $('btnThirdBibles').textContent = filledCount < THIRD_EXTRA_SLOTS ? '+ Bibles' : 'Bibles';

  state.thirdSeq += 1;
  const seq = state.thirdSeq;
  if (state.thirdChoice.startsWith('ext')) {
    const idx = Number(state.thirdChoice.slice(3));
    const entry = extras[idx];
    state.thirdSyn = [];
    state.thirdExtMsg = entry ? 'Loading\u2026' : '(not set)';
    if (entry) {
      invoke('dig_verse', { source: entry.path, pareId: v.pare_id }).then(text => {
        if (state.thirdSeq !== seq || !state.verse || state.verse.pare_id !== v.pare_id) return;
        const clean = (text || '').trim();
        state.thirdExtMsg = clean ? '' : '(not in this Bible)';
        state.thirdSyn = clean ? Tok.parseVerse(clean, v.tokenizer_version) : [];
        render();
      }).catch(err => {
        if (state.thirdSeq !== seq) return;
        state.thirdSyn = [];
        state.thirdExtMsg = String(err || 'Could not read Bible');
        render();
      });
    }
  } else {
    state.thirdExtMsg = '';
    state.thirdSyn = Tok.parseVerse(state.thirdChoice === 'ref2' ? v.ref2 : v.ref1, v.tokenizer_version);
  }
  placePanels(); // the third panel's place follows the reference it shows
}
$('thirdSelect').onchange = () => {
  state.thirdChoice = $('thirdSelect').value;
  try { localStorage.setItem(THIRD_CHOICE_KEY, state.thirdChoice); } catch (_) {}
  if (state.verse) fillThirdPanel(state.verse);
  render();
};

function renderThirdBiblesModal() {
  $('thirdBiblesPick').classList.add('hidden');
  $('thirdBiblesMain').classList.remove('hidden');
  $('thirdBiblesTitle').textContent = 'Extra Reference Bibles';
  const list = $('thirdSlotsList');
  list.innerHTML = '';
  const extras = loadThirdExtras();
  for (let i = 0; i < THIRD_EXTRA_SLOTS; i += 1) {
    const entry = extras[i];
    const row = document.createElement('div');
    row.className = 'third-slot';
    const info = document.createElement('div');
    info.className = 'third-slot-info';
    const lab = document.createElement('div');
    lab.className = 'edit-note';
    lab.textContent = `Reference ${i + 3}`;
    const title = document.createElement('div');
    title.className = 'third-slot-title';
    title.textContent = entry ? (entry.title || entry.name || 'Bible') : '(empty)';
    info.append(lab, title);

    const btns = document.createElement('div');
    btns.className = 'third-slot-btns';
    const pickBtn = document.createElement('button');
    pickBtn.className = 'small-btn';
    pickBtn.textContent = entry ? 'Change\u2026' : 'Add\u2026';
    pickBtn.onclick = () => openThirdSlotPicker(i);
    btns.appendChild(pickBtn);
    if (entry) {
      const rmBtn = document.createElement('button');
      rmBtn.className = 'small-btn danger';
      rmBtn.textContent = 'Remove';
      rmBtn.onclick = () => {
        const next = loadThirdExtras();
        next[i] = null;
        saveThirdExtras(next);
        if (state.thirdChoice === 'ext' + i) {
          state.thirdChoice = 'ref2';
          try { localStorage.setItem(THIRD_CHOICE_KEY, state.thirdChoice); } catch (_) {}
        }
        renderThirdBiblesModal();
        if (state.verse) { fillThirdPanel(state.verse); render(); }
      };
      btns.appendChild(rmBtn);
    }
    row.append(info, btns);
    list.appendChild(row);
  }
}

function setThirdExtraSlot(idx, entry) {
  const next = loadThirdExtras();
  next[idx] = entry;
  saveThirdExtras(next);
  state.thirdChoice = 'ext' + idx;
  try { localStorage.setItem(THIRD_CHOICE_KEY, state.thirdChoice); } catch (_) {}
  $('thirdBiblesModal').classList.add('hidden');
  if (state.verse) { fillThirdPanel(state.verse); render(); }
  toast(`Added ${entry.title || entry.name} to Reference ${idx + 3}`);
}

function openThirdSlotPicker(idx) {
  $('thirdBiblesMain').classList.add('hidden');
  $('thirdBiblesPick').classList.remove('hidden');
  $('thirdBiblesTitle').textContent = `Choose Reference ${idx + 3}`;
  $('thirdPickHead').textContent = 'Pick a recently opened Bible file or choose one from your phone:';
  const box = $('thirdPickList');
  box.innerHTML = '';
  const cur = loadThirdExtras()[idx];
  const recent = recentExtBibles();
  for (const f of recent) {
    if (!f || !f.path) continue;
    const b = document.createElement('button');
    b.className = 'small-btn full' + (cur && cur.path === f.path ? ' on' : '');
    b.textContent = 'File: ' + (f.title || f.name);
    b.onclick = () => guarded(async () => {
      try {
        const info = await invoke('dig_load', { path: f.path });
        const entry = { path: info.path, title: info.title, name: f.name || info.title };
        rememberExtBible(entry);
        setThirdExtraSlot(idx, entry);
      } catch (e) {
        toast('Could not open Bible: ' + e, 5000);
      }
    });
    box.appendChild(b);
  }
  const pickFile = document.createElement('button');
  pickFile.className = 'primary-btn small full';
  pickFile.textContent = 'Choose a Bible file from the phone\u2026';
  pickFile.onclick = () => guarded(async () => {
    const files = await pickBibleFiles();
    if (!files.length) return;
    toast('Reading ' + (files.length === 1 ? files[0][0] : files.length + ' files') + '\u2026', 30000);
    try {
      const info = await invoke('dig_open', { files });
      const entry = { path: info.path, title: info.title, name: files[0][0] };
      rememberExtBible(entry);
      $('toast').classList.add('hidden');
      setThirdExtraSlot(idx, entry);
    } finally {
      $('toast').classList.add('hidden');
    }
  });
  box.appendChild(pickFile);
}

$('btnThirdBibles').onclick = () => {
  if (!state.project) { toast('Open a project first'); return; }
  renderThirdBiblesModal();
  $('thirdBiblesModal').classList.remove('hidden');
};
$('btnCloseThirdBibles').onclick = () => $('thirdBiblesModal').classList.add('hidden');
$('btnThirdPickBack').onclick = () => renderThirdBiblesModal();

// A verse changed on this screen (text, links or status): when you leave it, a finished chapter gets its patch.
function markTouched() {
  if (state.verse) state.touchedVerse = state.verse.pare_id;
}

function chapterPatchOnLeave(pareId) {
  const t = state.touchedVerse;
  if (!t || t === pareId) return;
  state.touchedVerse = null;
  invoke('chapter_patch_commit', { pareId: t }).then(r => {
    if (r && /^Committed/.test(r)) toast('GitHub: ' + r);
  }).catch(() => toast('Chapter patch skipped (offline/error)', 3000));
}

async function loadVerse(pareId) {
  state.linkUndo = [];
  chapterPatchOnLeave(pareId);
  if (state.autoPending && state.autoPending !== pareId) {
    const left = state.autoPending;
    state.autoPending = null;
    autoCommitVerse(left);
  }
  const v = await invoke('get_verse', { pareId });
  state.verse = v;
  const [b, c] = pareId.split(',').map(Number);
  state.curBook = b;
  state.curChap = c;
  $('navMain').textContent = `${v.book_name} ${v.chapter_label}:${v.label}`;
  $('navProj').textContent = state.project ? state.project.name : '';
  const t = titles();
  const workName = named(v.work2_enabled ? `Work Text ${v.active_work}` : 'Work Text', t.work);
  $('workLabel').textContent = workName;
  $('srcLabel').textContent = named('Source', t.source);
  $('optWork').textContent = workName;
  $('optSource').textContent = named('Source', t.source);
  $('optRef1').textContent = refLabel(v, 'ref1');
  $('optRef2').textContent = refLabel(v, 'ref2');

  $('work2Label').textContent = named(`Work Text ${v.active_work === 2 ? 1 : 2}`, t.ref1);

  state.srcSyn = Tok.parseVerse(v.source, v.tokenizer_version);
  state.dstSyn = Tok.parseVerse(v.work_text, v.tokenizer_version);
  state.dst2Syn = v.work2_enabled ? Tok.parseVerse(v.ref1, v.tokenizer_version) : [];
  state.pairs = Tok.parsePairs(v.pairs);
  state.pairs2 = Tok.parsePairs(v.pairs2);
  fillThirdPanel(v);
  state.focus = null;
  state.lastDstIdx = -1;
  state.autoMark = false;
  state.autoMarkSource = '';
  if (window.memResetAuto) window.memResetAuto();
  if (state.linkMode) autoSelect(-1);
  else { state.sel = new Set(); state.mark = new Set(); state.mark2 = new Set(); state.phrase = false; state.done = false; }
  refresh();
  updateStatusDots(v.status);
  updateStatus2(v.status2 || 0);

  $('txtComments').value = v.comments || '';
  if (state.editing) { $('txtWorkEdit').value = v.work_text; editUndoOpen('a'); }
  if (state.editing2) { $('txtWork2Edit').value = v.ref1; editUndoOpen('b'); }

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
  let fx = newFx();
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
    fx = newFx();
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
        if (fxTag(v, fx)) continue;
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
      if (s.kind === 'space') {
        if (fxOn(fx)) {
          const gap = document.createElement('span');
          gap.textContent = ' ';
          fxStyle(gap, fx);
          (vspan || para).appendChild(gap);
        } else (vspan || para).appendChild(document.createTextNode(' '));
        continue;
      }
      begin();
      if (fxOn(fx)) {
        const w = document.createElement('span');
        w.textContent = s.text;
        fxStyle(w, fx);
        ensure().appendChild(w);
      } else ensure().appendChild(document.createTextNode(s.text));
    }
    if (!started) { begin(); const e = document.createElement('span'); e.className = 'muted'; e.textContent = ' (empty)'; ensure().appendChild(e); }
    para.appendChild(document.createTextNode(' '));
  }
}

async function refreshChapterView() {
  if ($('tabChapter').classList.contains('hidden')) return;
  const panel = $('chapPanelSelect').value;
  $('ilLayout').classList.toggle('hidden', panel !== 'interlinear');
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
  container.className = 'card chap-flow il-chapter';
  renderInterlinear(container, lines, $('ilLayout').value);
  centerActiveVerse();
}

// ---- Interlinear chapter ---------------------------------------------------
// The desktop's Interlinear / Intralinear chapter view: every Source word with the Work Text
// words linked to it. Stacked, the Source word sits over its Work Text words (blue); in the
// line, the Work Text words follow the Source word as small red text. Source words that
// follow each other in one link share one block; words with no link show nothing under them.
function ilUnits(line, ver) {
  const src = Tok.parseVerse(line.source || '', ver);
  const dst = Tok.parseVerse(line.text || '', ver);
  const pairs = Tok.parsePairs(line.pairs);
  const gap = (a, b) => { // is there a space between two token positions?
    for (let k = a + 1; k < b; k++) if (dst[k] && dst[k].kind === 'space') return true;
    return false;
  };
  const glossOf = b => {
    const ix = b.filter(i => dst[i] && (dst[i].kind === 'word' || dst[i].kind === 'punct')).sort((x, y) => x - y);
    let txt = '';
    ix.forEach((i, n) => { txt += (n && gap(ix[n - 1], i) ? ' ' : '') + dst[i].text; });
    const added = ix.length > 0 && ix.every(i => dst[i].italic);
    return { txt: txt.replace(/\s+-/g, '-'), added };
  };
  const linkable = s => s && (s.kind === 'word' || s.kind === 'punct');
  const groups = new Map(); // first Source token -> { end, gloss }
  const used = new Set();
  for (const p of pairs) {
    const a = p.a.filter(i => linkable(src[i])).sort((x, y) => x - y);
    if (!a.length) continue;
    const g = glossOf(p.b);
    if (!g.txt) continue;
    let start = a[0];
    for (let n = 1; n <= a.length; n++) {
      let joins = false;
      if (n < a.length) {
        joins = true;
        for (let k = a[n - 1] + 1; k < a[n]; k++) if (src[k].kind === 'word' || src[k].kind === 'punct') { joins = false; break; }
      }
      if (!joins) {
        if (!used.has(start)) { groups.set(start, { end: a[n - 1], g }); for (let k = start; k <= a[n - 1]; k++) used.add(k); }
        start = a[n];
      }
    }
  }
  const out = [];
  const join = (from, to) => {
    let s = '';
    for (let k = from; k <= to; k++) {
      const x = src[k];
      if (x.kind === 'word' || x.kind === 'punct') s += x.text;
      else if (x.kind === 'space' && s) s += ' ';
    }
    return s.trim();
  };
  for (let i = 0; i < src.length; i++) {
    const s = src[i];
    const g = groups.get(i);
    if (g) { out.push({ src: join(i, g.end), gloss: g.g.txt, added: g.g.added }); i = g.end; continue; }
    if (s.kind === 'word') out.push({ src: s.text, gloss: '', added: false });
    else if (s.kind === 'punct') {
      if (out.length) out[out.length - 1].src += s.text;
      else out.push({ src: s.text, gloss: '', added: false });
    }
  }
  return out;
}

function renderInterlinear(container, lines, layout) {
  const ver = state.verse && state.verse.tokenizer_version;
  for (const line of lines) {
    const row = document.createElement('div');
    row.className = 'il-verse' + (state.verse && line.pare_id === state.verse.pare_id ? ' active' : '');
    row.onclick = () => guarded(async () => { switchTab('work'); await loadVerse(line.pare_id); });
    const n = document.createElement('span');
    n.className = 'cnum il-num';
    n.textContent = line.label;
    row.appendChild(n);
    let units = [];
    try { units = ilUnits(line, ver); } catch (_) { units = []; }
    if (!units.length) {
      const e = document.createElement('span');
      e.className = 'muted';
      e.textContent = stripTags(line.source) ? stripTags(line.source) : '(empty)';
      row.appendChild(e);
    }
    for (const u of units) {
      if (layout === 'inline') {
        const w = document.createElement('span');
        w.className = 'il-w';
        w.appendChild(document.createTextNode(u.src));
        if (u.gloss) {
          const sp = document.createElement('sup');
          sp.className = 'il-s' + (u.added ? ' added' : '');
          sp.textContent = u.gloss;
          w.appendChild(sp);
        }
        row.appendChild(w);
        row.appendChild(document.createTextNode(' '));
      } else {
        const b = document.createElement('span');
        b.className = 'il-unit';
        const s = document.createElement('span');
        s.className = 'il-src';
        s.textContent = u.src;
        const g = document.createElement('span');
        g.className = 'il-gl' + (u.added ? ' added' : '');
        g.textContent = u.gloss || '\u00a0';
        b.appendChild(s);
        b.appendChild(g);
        row.appendChild(b);
      }
    }
    container.appendChild(row);
  }
}

function syncDockVisibility() {
  const onWork = !$('tabWork').classList.contains('hidden');
  const editing = !!(state.editing || state.editing2);
  $('dock').classList.toggle('hidden', !onWork || !state.project || editing);
}

function switchTab(name) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
  ['Work', 'Dig', 'Chapter', 'Notes'].forEach(p => {
    $('tab' + p).classList.toggle('hidden', p.toLowerCase() !== name);
  });
  syncDockVisibility();
  $('detailsDock').classList.toggle('hidden', !(detailsInDock() && name === 'work' && state.project));
  if (name === 'chapter') guarded(refreshChapterView);
  if (name === 'dig' && window.digShow) guarded(window.digShow);
}

// Menu -> Work Texts shown: 1 or 2 (kept on this phone).
function shownPref() {
  try { return localStorage.getItem('tbm.workShown') === '2' ? 2 : 1; } catch (_) { return 1; }
}

// ---- the Bible panels in the order the project keeps (as on the PC) --------------
// layout.panel_order lists the slots top to bottom: 0 Source, 1 Work Text 1,
// 2 Work Text 2 (or Reference 1), 3 Reference 2. The PC and the phone read the
// same value, so a layout made on one shows on the other.
const panelOrder = { list: [0, 1, 2, 3], rearrange: false, drag: null };

async function loadPanelOrder() {
  let raw = '0,1,2,3';
  try { raw = await invoke('get_panel_order'); } catch (_) {}
  const l = String(raw).split(',').map(Number);
  panelOrder.list = l.length === 4 && [0, 1, 2, 3].every(n => l.includes(n)) ? l : [0, 1, 2, 3];
}

// ---- where the word details sit (movable like a panel) ----
// "auto": under the Work Text, or in the bar at the bottom when both Work Texts
// are on screen. "dock": always the bottom bar. "top": above every panel.
// "after:N": under the panel of slot N.
const detailsPos = { v: 'auto' };
async function loadDetailsPos() {
  try { detailsPos.v = await invoke('get_details_pos'); } catch (_) { detailsPos.v = 'auto'; }
}
function detailsAfter() {
  const m = /^after:(\d)$/.exec(detailsPos.v);
  if (!m) return null;
  const hit = cardSlots().find(c => c[1] === Number(m[1]) && !c[0].classList.contains('hidden'));
  return hit ? hit[0] : null;
}
function detailsInDock() {
  if (detailsPos.v === 'dock') return true;
  if (detailsPos.v === 'top') return false;
  if (/^after:/.test(detailsPos.v) && detailsAfter()) return false;
  return state.dual;
}

// The slot each card on the Link tab stands for.
function cardSlots() {
  const p = state.project;
  const active2 = !!(p && p.work2_enabled && p.active_work === 2);
  const workSlot = active2 ? 2 : 1;
  const otherSlot = active2 ? 1 : 2;
  const third = state.dual || state.thirdChoice !== 'ref1' ? 3 : otherSlot;
  const cards = [[$('srcCard'), 0], [$('workCard'), workSlot], [$('thirdCard'), third]];
  if (state.dual) cards.push([$('work2Card'), otherSlot]);
  return cards;
}

// Puts the cards in the project's order; the word details follow the Work Text
// (or sit in the bar at the bottom when both Work Texts are on screen).
function placePanels() {
  const tab = $('tabWork');
  const pos = s => panelOrder.list.indexOf(s);
  const cards = cardSlots().sort((x, y) => pos(x[1]) - pos(y[1]));
  let anchor = $('rearrangeBar');
  for (const [el] of cards) {
    tab.insertBefore(el, anchor.nextSibling);
    anchor = el;
  }
  const details = $('detailsCard');
  const after = detailsAfter();
  if (detailsInDock()) $('detailsDock').appendChild(details);
  else if (detailsPos.v === 'top') tab.insertBefore(details, $('rearrangeBar').nextSibling);
  else tab.insertBefore(details, (after || $('workCard')).nextSibling);
  addGrips();
}

function addGrips() {
  const dc = $('detailsCard');
  if (!dc.querySelector(':scope > .grip')) {
    const g = document.createElement('span');
    g.className = 'grip details-grip';
    g.textContent = '≡';
    g.title = 'Drag under a panel, or to the bottom bar';
    g.addEventListener('pointerdown', detailsGripDown);
    dc.insertBefore(g, dc.firstChild);
  }
  for (const [el] of cardSlots()) {
    if (el.querySelector(':scope > .card-head > .grip')) continue;
    const head = el.querySelector(':scope > .card-head');
    if (!head) continue;
    const g = document.createElement('span');
    g.className = 'grip';
    g.textContent = '≡';
    g.title = 'Drag onto another panel to swap';
    g.addEventListener('pointerdown', gripDown);
    head.insertBefore(g, head.firstChild);
  }
}

function setRearrange(on) {
  panelOrder.rearrange = on;
  document.body.classList.toggle('rearranging', on);
  $('rearrangeBar').classList.toggle('hidden', !on);
  $('btnRearrange').textContent = on ? 'Done rearranging panels' : 'Rearrange Bible panels';
}

function gripDown(e) {
  if (!panelOrder.rearrange) return;
  const card = e.currentTarget.closest('.card');
  const hit = cardSlots().find(c => c[0] === card);
  if (!hit) return;
  e.preventDefault();
  panelOrder.drag = { slot: hit[1], moved: false, id: e.pointerId, el: e.currentTarget };
  e.currentTarget.setPointerCapture(e.pointerId);
  card.classList.add('dragging');
  window.addEventListener('pointermove', gripMove);
  window.addEventListener('pointerup', gripUp);
  window.addEventListener('pointercancel', gripUp);
}

// Like the PC: when the finger reaches another panel the two swap places at once.
function gripMove(e) {
  const d = panelOrder.drag;
  if (!d) return;
  const over = cardSlots().find(([el, s]) => {
    if (s === d.slot) return false;
    const r = el.getBoundingClientRect();
    return e.clientY >= r.top && e.clientY <= r.bottom;
  });
  if (!over) return;
  const l = panelOrder.list;
  const a = l.indexOf(d.slot), b = l.indexOf(over[1]);
  if (a < 0 || b < 0 || a === b) return;
  [l[a], l[b]] = [l[b], l[a]];
  d.moved = true;
  placePanels();
  const mine = cardSlots().find(c => c[1] === d.slot);
  if (mine) mine[0].classList.add('dragging');
}

function gripUp() {
  const d = panelOrder.drag;
  window.removeEventListener('pointermove', gripMove);
  window.removeEventListener('pointerup', gripUp);
  window.removeEventListener('pointercancel', gripUp);
  document.querySelectorAll('.card.dragging').forEach(c => c.classList.remove('dragging'));
  panelOrder.drag = null;
  if (d && d.moved) {
    guarded(async () => {
      await invoke('set_panel_order', { order: panelOrder.list.join(',') });
      toast('Bible panel layout saved to project.');
    });
  }
}

// Dragging the word details: drop it under any panel, or low on the screen to
// put it back in the bottom bar.
function detailsGripDown(e) {
  if (!panelOrder.rearrange) return;
  e.preventDefault();
  panelOrder.drag = { details: true, moved: false };
  e.currentTarget.setPointerCapture(e.pointerId);
  $('detailsCard').classList.add('dragging');
  window.addEventListener('pointermove', detailsGripMove);
  window.addEventListener('pointerup', detailsGripUp);
  window.addEventListener('pointercancel', detailsGripUp);
}

function detailsGripMove(e) {
  const d = panelOrder.drag;
  if (!d || !d.details) return;
  const low = e.clientY > window.innerHeight - 110;
  let want = detailsPos.v;
  const firstCard = cardSlots().map(c => c[0]).filter(el => !el.classList.contains('hidden')).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0];
  const topEdge = firstCard ? firstCard.getBoundingClientRect().top : 0;
  if (low) want = 'dock';
  else if (e.clientY < topEdge + 12 && detailsPos.v !== 'top' && $('detailsCard').getBoundingClientRect().top > topEdge) want = 'top';
  else {
    const over = cardSlots().find(([el]) => {
      if (el.classList.contains('hidden')) return false;
      const r = el.getBoundingClientRect();
      return e.clientY >= r.top && e.clientY <= r.bottom;
    });
    if (over) want = 'after:' + over[1];
  }
  if (want === detailsPos.v) return;
  detailsPos.v = want;
  d.moved = true;
  placePanels();
  applyDetailsVisibility();
  $('detailsCard').classList.add('dragging');
}

function applyDetailsVisibility() {
  $('detailsDock').classList.toggle('hidden', !(detailsInDock() && !$('tabWork').classList.contains('hidden')));
  const h = detailsInDock() ? $('detailsDock').getBoundingClientRect().height : 0;
  document.documentElement.style.setProperty('--dock-h', h + 'px');
}

function detailsGripUp() {
  const d = panelOrder.drag;
  window.removeEventListener('pointermove', detailsGripMove);
  window.removeEventListener('pointerup', detailsGripUp);
  window.removeEventListener('pointercancel', detailsGripUp);
  $('detailsCard').classList.remove('dragging');
  panelOrder.drag = null;
  if (d && d.moved) {
    guarded(async () => {
      await invoke('set_details_pos', { pos: detailsPos.v });
      toast('Word details position saved to project.');
    });
  }
}

// One Work Text, or both stacked (Work Text 1 above Work Text 2) with the
// word details in a bar at the bottom of the screen.
function applyLayout() {
  const p = state.project;
  state.dual = !!(p && p.work2_enabled && shownPref() === 2);
  document.body.classList.toggle('dual', state.dual);
  $('work2Card').classList.toggle('hidden', !state.dual);
  $('workDots').classList.toggle('hidden', !state.dual);
  $('statusDots').classList.toggle('hidden', state.dual);
  placePanels();
  $('detailsDock').classList.toggle('hidden', !(detailsInDock() && !$('tabWork').classList.contains('hidden')));
  if (!state.dual) { state.mark2 = new Set(); closeEdit2(); }
  requestAnimationFrame(() => {
    const h = detailsInDock() ? $('detailsDock').getBoundingClientRect().height : 0;
    document.documentElement.style.setProperty('--dock-h', h + 'px');
  });
}

async function onProjectLoaded(summary) {
  state.project = summary;
  state.autoPending = null;
  state.touchedVerse = null;
  editUndoReset();
  state.editing = false;
  state.editing2 = false;
  state.linkMode = false; // association is always off when a project opens
  $('chkLinkMode').checked = false;
  $('editBox').classList.add('hidden');
  $('workWords').classList.remove('hidden');
  $('editBox2').classList.add('hidden');
  $('work2Words').classList.remove('hidden');
  $('emptyState').classList.add('hidden');
  await loadPanelOrder();
  await loadDetailsPos();
  setRearrange(false);
  applyLayout();
  renderStatusDots();
  switchTab('work');
  if (window.memOnProject) await window.memOnProject();
  if (pendingCorrectionForLoad) {
    const corr = pendingCorrectionForLoad;
    pendingCorrectionForLoad = null;
    await openCorrectionInEditMode(corr);
    toast(`Opened ${summary.name} · ${corr.ref || `${corr.b}:${corr.c}:${corr.v}`} in Edit Mode`, 5000);
    return;
  }
  await loadVerse(summary.initial_ref);
  toast(summary.backup_note ? summary.backup_note : `Opened ${summary.name}`, summary.backup_note ? 9000 : 0);
}

// ---- swipe between verses ------------------------------------------------------

const swipe = { x: 0, y: 0, t: 0, active: false, suppressUntil: 0 };
$('mainArea').addEventListener('pointerdown', e => {
  if (!state.verse || state.editing || state.editing2 || $('tabWork').classList.contains('hidden')) return;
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
// Two fingers on a verse panel change the Bible text size; on a commentary, the commentary text size; on the dictionary
// panel or an open entry they change the dictionary text size; on Translation memory, the suggestion text size. Each is
// remembered on this phone. Ctrl + mouse wheel (or a trackpad pinch) does the same.

const ZOOMS = {
  bible: { key: 'tbm.zoom.bible', css: '--bible-fs', def: 17, min: 11, max: 42, cur: 17 },
  dict: { key: 'tbm.zoom.dict', css: '--dict-fs', def: 14, min: 10, max: 34, cur: 14 },
  cmt: { key: 'tbm.zoom.cmt', css: '--cmt-fs', def: 14, min: 9, max: 36, cur: 14 },
  edit: { key: 'tbm.zoom.edit', css: '--edit-fs', def: 17, min: 10, max: 40, cur: 17 },
  mem: { key: 'tbm.zoom.mem', css: '--mem-fs', def: 14, min: 10, max: 32, cur: 14 },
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
  if (el.closest('#cmtBody')) return ZOOMS.cmt;
  if (el.closest('#memBox')) return ZOOMS.mem;
  if (el.closest('#detailsBody, #entryBody, #digEntry')) return ZOOMS.dict;
  if (el.closest('#editBox, #editBox2')) return ZOOMS.edit;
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

// Android: opens directly in place when All files access resolves a local path,
// otherwise imports the cache copy into app storage.
window.__tbmPicked = (path, name, inPlace) => guarded(async () => {
  if (!path) return;
  toast('Opening ' + name + '...');
  const summary = await invoke('open_project_file', {
    sourcePath: path,
    displayName: name,
    removeSource: !inPlace,
    inPlace: !!inPlace,
  });
  await onProjectLoaded(summary);
  toast(inPlace ? 'Opened in place: ' + name : 'Opened copy in app storage: ' + name, 4000);
});
window.__tbmPickFailed = msg => toast('Open failed: ' + msg, 6000);

// A Bible text picked on the Open screen (a theWord module, USFM or a zip):
// not a project, so say what it is and offer a new project made with it.
function notProjectKind(name) {
  const n = name.toLowerCase();
  if (/\.(tbm|bib)\.zip$/.test(n) || /_(auto)?backup_/.test(n)) return 'backup';
  if (/\.(ont|ot|nt)$/.test(n)) return 'module';
  if (/\.(usfm|sfm)$/.test(n)) return 'usfm';
  return 'zip';
}
window.__tbmNotProject = (path, name) => guarded(async () => {
  const kind = notProjectKind(name);
  if (kind === 'backup') {
    await ask('This is a backup', `"${name}" is a project backup, not a project. Open the project, then Menu → Backup and restore → Other backup file… to restore it.`, [['ok', 'OK', true]]);
    return;
  }
  const what = kind === 'module' ? 'a theWord Bible module' : kind === 'usfm' ? 'a USFM Bible file' : 'a zip file (for example zipped USFM)';
  const where = state.project
    ? 'To load it into the open project, use Menu → Texts & books.'
    : 'To load it into a project, open the project first, then use Menu → Texts & books.';
  const r = await ask('Not a project file', `"${name}" is ${what}, not a project (.tbm or .bib). ${where} You can also start a new project with it as the Source text.`, [
    ['cancel', 'Close', false], ['new', 'New project with it', true],
  ]);
  if (r !== 'new') return;
  if (typeof npStartWith === 'function') npStartWith({ name, files: [[name, path]] });
});

async function openFilePicker() {
  if (window.TbmFiles && window.TbmFiles.pickProject) {
    if (
      window.TbmFiles.hasAllFilesAccess
      && !window.TbmFiles.hasAllFilesAccess()
      && !localStorage.getItem('tbm_all_files_skip')
    ) {
      const choice = await ask(
        'Open projects directly in place?',
        'Allow "All files access" so The Bible Maker edits your chosen .tbm / .bib file directly where it lives (e.g. Documents or Downloads), with no hidden copy.',
        [['skip', 'Copy to app storage', false], ['grant', 'Allow in Settings', true]],
      );
      if (choice === 'grant') {
        window.TbmFiles.requestAllFilesAccess();
        toast('Enable "All files access", then tap Open project again', 6000);
        return;
      }
      if (choice !== 'skip') return;
      localStorage.setItem('tbm_all_files_skip', '1');
    }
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
  syncDockVisibility();
  if (state.editing) {
    $('txtWorkEdit').value = state.verse.work_text;
    editUndoOpen('a');
    $('txtWorkEdit').focus();
  }
};

$('btnCancelEdit').onclick = () => {
  state.editing = false;
  $('editBox').classList.add('hidden');
  $('workWords').classList.remove('hidden');
  syncDockVisibility();
};

$('btnSaveEdit').onclick = () => guarded(async () => {
  if (!state.verse) return;
  editUndoRecord('a');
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
  await invoke('save_verse_text', { pareId: v.pare_id, workText: text, pairs, other: false });
  if (text !== v.work_text) { state.autoPending = v.pare_id; markTouched(); }
  state.editing = false;
  $('editBox').classList.add('hidden');
  $('workWords').classList.remove('hidden');
  await loadVerse(v.pare_id);
  if (activeCorrection) {
    completeCorrection(activeCorrection);
    activeCorrection = null;
    $('corrBanner').classList.add('hidden');
    toast('Saved Work Text & marked Timotheos correction done');
    setTimeout(() => checkTimotheosCorrections(true), 450);
  } else {
    toast('Saved Work Text');
  }
});

// The other Work Text, when both are on screen: its own edit box.
function closeEdit2() {
  state.editing2 = false;
  $('editBox2').classList.add('hidden');
  $('work2Words').classList.remove('hidden');
  syncDockVisibility();
}
$('btnEdit2Toggle').onclick = () => {
  if (!state.verse || !state.dual) return;
  state.editing2 = !state.editing2;
  $('editBox2').classList.toggle('hidden', !state.editing2);
  $('work2Words').classList.toggle('hidden', state.editing2);
  syncDockVisibility();
  if (state.editing2) {
    $('txtWork2Edit').value = state.verse.ref1;
    editUndoOpen('b');
    $('txtWork2Edit').focus();
  }
};
$('btnCancelEdit2').onclick = closeEdit2;
$('btnSaveEdit2').onclick = () => guarded(async () => {
  if (!state.verse) return;
  editUndoRecord('b');
  const text = $('txtWork2Edit').value;
  const v = state.verse;
  let pairs = null;
  if (text !== v.ref1) {
    const remapped = Tok.remapAfterEdit(state.dst2Syn, Tok.parseVerse(text, v.tokenizer_version), state.pairs2);
    pairs = Tok.serializePairs(remapped);
    const lost = state.pairs2.length - remapped.length;
    if (lost > 0) toast(`${lost} link(s) removed: their words were deleted`, 5000);
  }
  await invoke('save_verse_text', { pareId: v.pare_id, workText: text, pairs, other: true });
  closeEdit2();
  await loadVerse(v.pare_id);
  toast('Saved Work Text ' + (v.active_work === 2 ? 1 : 2));
});

// ---- navigation ----------------------------------------------------------------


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
try { if (localStorage.getItem('tbm.ilLayout') === 'inline') $('ilLayout').value = 'inline'; } catch (_) {}
$('ilLayout').onchange = () => {
  try { localStorage.setItem('tbm.ilLayout', $('ilLayout').value); } catch (_) {}
  guarded(refreshChapterView);
};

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

// GitHub settings, book commit and Publish: each Work Text has its own (desktop:
// the settings travel with the Work Text when it is switched).
function ghWork() {
  const p = state.project;
  return p && p.work2_enabled ? (state.ghWork || p.active_work) : 1;
}
const ghOther = () => !!(state.project && state.project.work2_enabled && ghWork() !== state.project.active_work);

async function loadGitHubSettings() {
  const cfg = (await invoke('get_github_config', { other: ghOther() })) || {};
  $('ghRepo').value = cfg.repo_url || '';
  $('ghBranch').value = cfg.branch || '';
  $('ghFolder').value = cfg.folder || '';
  $('ghToken').value = cfg.token || '';
  $('chkAutoCommit').checked = !!cfg.auto_commit;
  $('chkChapterPatch').checked = !!cfg.chapter_patch;
  $('ghPatchFolder').value = cfg.patch_folder && cfg.patch_folder !== 'patch' ? cfg.patch_folder : '';
  $('btnGhFor1').classList.toggle('on', ghWork() === 1);
  $('btnGhFor2').classList.toggle('on', ghWork() === 2);
}
$('btnGhFor1').onclick = () => guarded(async () => { state.ghWork = 1; await loadGitHubSettings(); });
$('btnGhFor2').onclick = () => guarded(async () => { state.ghWork = 2; await loadGitHubSettings(); });

function showShown() {
  $('btnShow1').classList.toggle('on', shownPref() === 1);
  $('btnShow2').classList.toggle('on', shownPref() === 2);
}
function setShown(n) {
  if (state.editing || state.editing2) { toast('Save or cancel the Work Text edit first'); return; }
  try { localStorage.setItem('tbm.workShown', String(n)); } catch (_) {}
  showShown();
  applyLayout();
  if (state.verse) guarded(() => loadVerse(state.verse.pare_id));
}
$('btnShow1').onclick = () => setShown(1);
$('btnShow2').onclick = () => setShown(2);

function pillStylePref() {
  try { return localStorage.getItem('tbm.pillStyle') === 'icons' ? 'icons' : 'labeled'; } catch (_) { return 'labeled'; }
}
function applyPillStyle(style, save = true) {
  const s = style === 'icons' ? 'icons' : 'labeled';
  document.documentElement.dataset.pill = s;
  if ($('btnPillLabeled')) $('btnPillLabeled').classList.toggle('on', s === 'labeled');
  if ($('btnPillIcons')) $('btnPillIcons').classList.toggle('on', s === 'icons');
  if (save) { try { localStorage.setItem('tbm.pillStyle', s); } catch (_) {} }
}
if ($('btnPillLabeled')) $('btnPillLabeled').onclick = () => applyPillStyle('labeled', true);
if ($('btnPillIcons')) $('btnPillIcons').onclick = () => applyPillStyle('icons', true);
applyPillStyle(pillStylePref(), false);

$('btnMenu').onclick = () => guarded(async () => {
  const w2 = !!(state.project && state.project.work2_enabled);
  if (state.project) {
    state.ghWork = 0;
    await loadGitHubSettings();
  }
  $('ghForRow').classList.toggle('hidden', !w2);
  $('shownRow').classList.toggle('hidden', !w2);
  $('btnTexts').classList.toggle('hidden', !state.project);
  $('btnCloseProject').classList.toggle('hidden', !state.project);
  $('btnProjectLocation').classList.toggle('hidden', !state.project);
  $('btnBackup').classList.toggle('hidden', !state.project);
  $('btnCompact').classList.toggle('hidden', !state.project);
  $('btnRebuildMem').classList.toggle('hidden', !state.project);
  showShown();
  const sw = $('btnSwitchWork');
  sw.classList.toggle('hidden', !w2);
  if (w2) sw.querySelector('.dtt').textContent = state.project.active_work === 2 ? 'Switch to Work Text 1' : 'Switch to Work Text 2';
  $('drawerProj').textContent = state.project ? state.project.name : 'No project open';
  $('drawerSub').textContent = state.project && state.verse
    ? $('navMain').textContent + (w2 ? ` \u00b7 Work Text ${state.project.active_work}` : '')
    : '';
  showDictStates((await invoke('dictionary_settings')) || []);
  $('moreModal').classList.remove('hidden');
});
$('btnCloseMore').onclick = () => $('moreModal').classList.add('hidden');
$('moreModal').addEventListener('click', e => { if (e.target === $('moreModal')) $('moreModal').classList.add('hidden'); });
$('btnDictionaries').onclick = () => { $('moreModal').classList.add('hidden'); $('dictModal').classList.remove('hidden'); };
$('btnCloseDict').onclick = () => $('dictModal').classList.add('hidden');
$('btnGithub').onclick = () => { $('moreModal').classList.add('hidden'); $('ghModal').classList.remove('hidden'); $('ghStatus').textContent = ''; };
$('btnCloseGh').onclick = () => $('ghModal').classList.add('hidden');
$('btnQuickCommit').onclick = () => {
  if (!state.project) { toast('Open a project first'); return; }
  $('moreModal').classList.add('hidden');
  $('btnCommitGh').click();
};

async function saveToDevice(path, name, label) {
  if (window.TbmFiles && window.TbmFiles.saveAsReplace) {
    const mode = await ask(
      'Save ' + label,
      `How would you like to save "${name}"?\n\n\u2022 Save as new file \u2014 pick a folder and name.\n\u2022 Replace existing file \u2014 pick an existing file to overwrite.`,
      [['cancel', 'Cancel', false], ['replace', 'Replace existing\u2026', false], ['new', 'Save as new\u2026', true]],
    );
    if (!mode || mode === 'cancel') return;
    window.__tbmSaved = res => toast(label + ': ' + res, 4500);
    if (mode === 'new') {
      window.TbmFiles.saveAs(path, name);
      return;
    }
    window.__tbmConfirmReplace = (targetName, targetPath) => guarded(async () => {
      if (targetPath && state.project && state.project.path === targetPath) {
        window.TbmFiles.confirmReplaceSave(false);
        toast('That is the currently open file \u2014 your edits are already saved there.', 5000);
        return;
      }
      const where = targetPath ? `\n(${targetPath})` : '';
      const yes = await ask(
        'Replace existing file?',
        `Overwrite "${targetName}"${where} with ${label} ("${name}")?\n\nThis cannot be undone.`,
        [['no', 'Cancel', false], ['yes', 'Replace', true]],
      );
      if (yes === 'yes') toast('Replacing ' + targetName + '\u2026', 60000);
      window.TbmFiles.confirmReplaceSave(yes === 'yes');
    });
    window.TbmFiles.saveAsReplace(path, name);
    return;
  }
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

function fmtBytes(n) {
  return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
}

async function copyTextCompat(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try { await navigator.clipboard.writeText(text); return true; } catch (_) {}
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (_) {}
  ta.remove();
  return ok;
}

$('btnProjectLocation').onclick = () => guarded(async () => {
  if (!state.project) { toast('Open a project first'); return; }
  $('moreModal').classList.add('hidden');
  const info = await invoke('project_file_info');
  $('locName').textContent = info.name;
  $('locSize').textContent = 'Size: ' + fmtBytes(info.size_bytes || 0);
  $('locPath').textContent = info.path;
  $('locFolder').textContent = info.folder;
  const needPerm = !!(window.TbmFiles && window.TbmFiles.hasAllFilesAccess && !window.TbmFiles.hasAllFilesAccess());
  if (!info.in_app_storage) {
    $('locNote').textContent = 'Editing this file directly in place. All changes are saved straight to this location.';
  } else if (needPerm) {
    $('locNote').textContent = 'Stored in the app\'s private folder because "All files access" is not allowed yet. Allow it below, then reopen your original file via Open project to edit it in place.';
  } else {
    $('locNote').textContent = 'Stored in the app\'s private folder (use Save a copy to export, or reopen a local file via Open project to edit it in place).';
  }
  $('btnLocGrantAccess').classList.toggle('hidden', !(info.in_app_storage && needPerm));
  $('locationModal').classList.remove('hidden');
});
$('btnLocGrantAccess').onclick = () => {
  localStorage.removeItem('tbm_all_files_skip');
  if (window.TbmFiles && window.TbmFiles.requestAllFilesAccess) {
    $('locationModal').classList.add('hidden');
    window.TbmFiles.requestAllFilesAccess();
    toast('Enable "All files access", then reopen your file via Open project', 6000);
  }
};
$('btnCloseLocation').onclick = () => $('locationModal').classList.add('hidden');
$('btnLocCopy').onclick = () => guarded(async () => {
  const p = $('locPath').textContent;
  if (!p) return;
  const ok = await copyTextCompat(p);
  toast(ok ? 'Path copied' : 'Long-press the path box to copy it');
});
$('btnLocSaveCopy').onclick = () => guarded(async () => {
  $('locationModal').classList.add('hidden');
  const [path, name] = await invoke('prepare_export_project');
  saveToDevice(path, name, 'Project copy');
});

$('btnExportUsfm').onclick = () => guarded(async () => {
  const [path, name] = await invoke('export_usfm_book', { bookId: state.curBook });
  saveToDevice(path, name, 'USFM');
});

// Auto-commit on verse change (the desktop's option): the switch is saved at once.
$('chkAutoCommit').onchange = () => guarded(async () => {
  const on = $('chkAutoCommit').checked;
  try {
    if (on) await saveGitHubSettings();
    await invoke('set_auto_commit', { on, other: ghOther() });
    toast(on ? 'Auto-commit on verse change: on' : 'Auto-commit on verse change: off');
  } catch (e) {
    $('chkAutoCommit').checked = !on;
    toast(String(e), 5000);
  }
});

// A verse whose Work Text was just saved is committed, alone, when you leave it.
function autoCommitVerse(pareId) {
  invoke('github_commit_verse', { pareId }).then(r => {
    if (r && /^Committed/.test(r)) toast('GitHub: ' + r);
  }).catch(() => toast('GitHub auto-commit skipped (offline/error)', 3000));
}

async function saveGitHubSettings() {
  await invoke('save_github_config', {
    cfg: {
      repo_url: $('ghRepo').value,
      branch: $('ghBranch').value,
      folder: $('ghFolder').value,
      token: $('ghToken').value,
      auto_commit: $('chkAutoCommit').checked,
      chapter_patch: $('chkChapterPatch').checked,
      patch_folder: $('ghPatchFolder').value,
    },
    other: ghOther(),
  });
}

$('btnSaveGh').onclick = () => guarded(async () => {
  await saveGitHubSettings();
  toast('GitHub settings saved');
});

$('btnCommitGh').onclick = () => guarded(async () => {
  await saveGitHubSettings();
  toast('Committing to GitHub...', 60000);
  const msg = await invoke('github_commit_book', { bookId: state.curBook, other: ghOther() });
  toast(msg, 6000);
});

async function checkGhStatus(quiet) {
  const out = $('ghStatus');
  if (!state.project) { out.textContent = 'Open a project first.'; return; }
  out.textContent = 'Checking GitHub…';
  try {
    const r = await invoke('github_status', { bookId: state.curBook, other: ghOther() });
    if (r.state === 'unconfigured') out.textContent = 'Set the repository and token above to check.';
    else if (r.state === 'match') out.textContent = `Book matches the repo (${r.path} on ${r.branch}).`;
    else if (r.state === 'missing') out.textContent = `Not on GitHub yet: ${r.path} does not exist on ${r.branch}. Commit the book to create it.`;
    else out.textContent = `${r.differ} verse${r.differ === 1 ? '' : 's'} differ from the repo; commit needed (${r.path} on ${r.branch}).`;
  } catch (e) {
    out.textContent = /reach|network|dns|connect|timed? ?out/i.test(String(e)) ? "Can't reach GitHub." : String(e);
  }
}
$('btnGhStatus').onclick = () => checkGhStatus();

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

// ---- Rearrange Bible panels (desktop: View -> Rearrange Bible panels) ----
$('btnRearrange').onclick = () => {
  if (!state.project) { toast('Open a project first'); return; }
  setRearrange(!panelOrder.rearrange);
  $('moreModal').classList.add('hidden');
  switchTab('work');
  if (panelOrder.rearrange) toast('Drag a grip ≡ onto another panel to swap them.', 4500);
};
$('btnRearrangeDone').onclick = () => setRearrange(false);

// ---- Switch to Work Text 1 or 2 (desktop: Work Text 2 menu) ----
$('btnSwitchWork').onclick = () => guarded(async () => {
  if (!state.project || !state.project.work2_enabled) return;
  if (state.editing || state.editing2) { toast('Save or cancel the Work Text edit first'); return; }
  $('moreModal').classList.add('hidden');
  toast('Switching Work Text…', 20000);
  const summary = await invoke('switch_work_text', { pareId: state.verse ? state.verse.pare_id : '' });
  await onProjectLoaded(summary);
  toast('Now working on Work Text ' + summary.active_work, 3500);
});

// ---- questions with buttons (the Android web view has no confirm()) ----
function ask(title, text, buttons) {
  return new Promise(resolve => {
    $('askTitle').textContent = title;
    $('askText').textContent = text;
    const box = $('askButtons');
    box.innerHTML = '';
    for (const [id, label, primary] of buttons) {
      const b = document.createElement('button');
      b.className = primary ? 'primary-btn small' : 'small-btn';
      b.textContent = label;
      b.onclick = () => { $('askModal').classList.add('hidden'); resolve(id); };
      box.appendChild(b);
    }
    $('askModal').classList.remove('hidden');
  });
}

// ---- Project settings -> Texts (the desktop's Texts tab) ----
const texts = { list: [], cur: 'source', kind: null, keep: false, cands: null, sel: new Set(), open: new Set(), summary: null };
const curText = () => texts.list.find(x => x.slot === texts.cur) || texts.list[0];

async function openTexts() {
  if (!state.project) return;
  if (state.editing || state.editing2) { toast('Save or cancel the Work Text edit first'); return; }
  $('moreModal').classList.add('hidden');
  texts.list = await invoke('texts_overview');
  showTextsMain();
  $('textsModal').classList.remove('hidden');
}
$('btnTexts').onclick = () => guarded(openTexts);
$('btnCloseTexts').onclick = () => { $('textsModal').classList.add('hidden'); };

function showTextsMain() {
  $('importPanel').classList.add('hidden');
  $('textsMain').classList.remove('hidden');
  texts.kind = null;
  const tabs = $('textTabs');
  tabs.innerHTML = '';
  for (const t of texts.list) {
    const b = document.createElement('button');
    b.className = 'small-btn' + (t.slot === texts.cur ? ' on' : '');
    b.textContent = t.label;
    b.onclick = () => { texts.cur = t.slot; showTextsMain(); };
    tabs.appendChild(b);
  }
  const t = curText();
  $('txtTextTitle').value = t.title || '';
  $('textStats').textContent = `${t.label}: ${t.filled} verses with text` + (t.has_links ? ' · has word links' : '');
  const v = state.verse;
  const raw = v ? ({ source: v.source, work: v.work_text, ref1: v.ref1, ref2: v.ref2 }[t.slot] || '') : '';
  $('textPreview').textContent = stripTags(raw).trim() || '(empty)';
  $('btnReplaceText').textContent = `Replace ${t.label} text…`;
  $('btnEditProps').textContent = `Edit ${t.label} properties…`;
  $('btnClearText').textContent = `Clear ${t.label} text`;
}

// After a change: the project, the verse and the Texts tab are shown again.
async function afterTextsChange(summary, msg) {
  state.project = summary;
  applyLayout();
  renderStatusDots();
  const here = state.verse ? state.verse.pare_id : summary.initial_ref;
  await loadVerse(here).catch(() => loadVerse(summary.initial_ref));
  texts.list = await invoke('texts_overview');
  showTextsMain();
  if (msg) toast(msg, 6000);
}

$('btnApplyTitle').onclick = () => guarded(async () => {
  const t = curText();
  const summary = await invoke('set_text_title', { slot: t.slot, title: $('txtTextTitle').value });
  await afterTextsChange(summary, 'Short title saved');
});

// ---- Project -> Edit Properties (desktop StripProperties / GetTextPropertiesText) ----
const PROP_FIELDS = [
  ['pfShortTitle', 'short.title'],
  ['pfTitle', 'title'],
  ['pfDesc', 'description'],
  ['pfSource', 'source'],
  ['pfAuthor', 'author'],
  ['pfPublisher', 'publisher'],
  ['pfPubDate', 'publish.date'],
  ['pfLang', 'lang'],
  ['pfId', 'id'],
  ['pfVerMaj', 'version.major'],
  ['pfVerMin', 'version.minor'],
  ['pfAbout', 'about'],
];

const propsState = { slot: 'work', raw: '', mode: 'fields', snap: {} };

function propKeyOfLine(line) {
  const trimmed = line.trimStart();
  const eq = trimmed.indexOf('=');
  if (eq <= 0) return null;
  const k = trimmed.slice(0, eq).trim().toLowerCase();
  if (!/^[a-z0-9._-]+$/.test(k)) return null;
  return { key: k, eq: line.indexOf('=') };
}

function skipMultilineProp(lines, startIdx) {
  let i = startIdx;
  let val = lines[i].slice(lines[i].indexOf('=') + 1).trimEnd();
  while (val.endsWith('\\') && i + 1 < lines.length) {
    i += 1;
    val = lines[i].trimEnd();
  }
  return i;
}

function readPropValue(raw, key) {
  const target = key.toLowerCase();
  const lines = (raw || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const info = propKeyOfLine(lines[i]);
    if (!info || info.key !== target) continue;
    let first = lines[i].slice(info.eq + 1);
    if (target !== 'about') return first.trim();
    const out = [];
    let cur = first.replace(/\r$/, '');
    while (cur.endsWith('\\') && i + 1 < lines.length) {
      out.push(cur.slice(0, -1));
      i += 1;
      cur = lines[i].replace(/\r$/, '');
    }
    out.push(cur);
    return out.join('\n');
  }
  return '';
}

function upsertPropInRaw(raw, key, value) {
  const target = key.toLowerCase();
  const lines = (raw || '') === '' ? [] : (raw || '').split(/\r?\n/);
  const cleanVal = target === 'about'
    ? String(value || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    : String(value || '').replace(/\r?\n/g, ' ').trim();
  const encodedLines = target === 'about'
    ? cleanVal.split('\n').map((ln, idx, arr) => (idx === 0 ? `about=${ln}` : ln) + (idx + 1 < arr.length ? '\\' : ''))
    : [`${key}=${cleanVal}`];

  const out = [];
  let replaced = false;
  for (let i = 0; i < lines.length; i += 1) {
    const info = propKeyOfLine(lines[i]);
    if (info && info.key === target) {
      if (!replaced) {
        out.push(...encodedLines);
        replaced = true;
      }
      if (target === 'about') i = skipMultilineProp(lines, i);
      continue;
    }
    out.push(lines[i]);
  }
  if (!replaced && cleanVal !== '') {
    let insertAt = out.length;
    if (target !== 'about') {
      const idx = out.findIndex(ln => {
        const info = propKeyOfLine(ln);
        return info && (info.key === 'about' || info.key === 'verse.rule');
      });
      if (idx >= 0) insertAt = idx;
    } else {
      const idx = out.findIndex(ln => {
        const info = propKeyOfLine(ln);
        return info && info.key === 'verse.rule';
      });
      if (idx >= 0) insertAt = idx;
    }
    out.splice(insertAt, 0, ...encodedLines);
  }
  return out.join('\n');
}

function fillPropFieldsFromRaw(raw) {
  const snap = {};
  for (const [id, key] of PROP_FIELDS) {
    const v = readPropValue(raw, key);
    $(id).value = v;
    snap[key] = v;
  }
  propsState.snap = snap;
}

function applyChangedFieldsToRaw(raw) {
  let out = raw;
  for (const [id, key] of PROP_FIELDS) {
    const next = key === 'about'
      ? $(id).value.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
      : $(id).value.trim();
    const prev = key === 'about'
      ? (propsState.snap[key] || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
      : (propsState.snap[key] || '').trim();
    if (next !== prev) out = upsertPropInRaw(out, key, next);
  }
  return out;
}

function setPropsMode(mode) {
  if (mode === propsState.mode) return;
  if (mode === 'raw') {
    const merged = applyChangedFieldsToRaw(propsState.raw);
    propsState.raw = merged;
    $('txtPropsRaw').value = merged;
    fillPropFieldsFromRaw(merged);
  } else {
    const edited = $('txtPropsRaw').value;
    propsState.raw = edited;
    fillPropFieldsFromRaw(edited);
  }
  propsState.mode = mode;
  $('tabPropsFields').classList.toggle('on', mode === 'fields');
  $('tabPropsRaw').classList.toggle('on', mode === 'raw');
  $('propsFieldsPane').classList.toggle('hidden', mode !== 'fields');
  $('propsRawPane').classList.toggle('hidden', mode !== 'raw');
}

async function openPropsModal(slot, label) {
  if (!state.project) { toast('Open a project first'); return; }
  if (state.editing || state.editing2) { toast('Save or cancel the Work Text edit first'); return; }
  const raw = await invoke('get_text_properties', { slot });
  propsState.slot = slot;
  propsState.raw = (raw || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  propsState.mode = 'fields';
  $('propsTitle').textContent = (label || 'Text') + ' — Properties';
  $('tabPropsFields').classList.add('on');
  $('tabPropsRaw').classList.remove('on');
  $('propsFieldsPane').classList.remove('hidden');
  $('propsRawPane').classList.add('hidden');
  fillPropFieldsFromRaw(propsState.raw);
  $('txtPropsRaw').value = propsState.raw;
  $('propsModal').classList.remove('hidden');
}

$('btnSrcProps').onclick = () => guarded(() => openPropsModal('source', $('srcLabel').textContent));
$('btnWorkProps').onclick = () => guarded(() => openPropsModal('work', $('workLabel').textContent));
$('btnWork2Props').onclick = () => guarded(() => openPropsModal('ref1', $('work2Label').textContent));
$('btnEditProps').onclick = () => guarded(() => {
  const t = curText();
  return openPropsModal(t.slot, t.label);
});
$('tabPropsFields').onclick = () => setPropsMode('fields');
$('tabPropsRaw').onclick = () => setPropsMode('raw');
$('btnCloseProps').onclick = $('btnCancelProps').onclick = () => $('propsModal').classList.add('hidden');
$('btnSaveProps').onclick = () => guarded(async () => {
  const finalRaw = propsState.mode === 'fields'
    ? applyChangedFieldsToRaw(propsState.raw)
    : $('txtPropsRaw').value;
  const summary = await invoke('set_text_properties', { slot: propsState.slot, properties: finalRaw });
  $('propsModal').classList.add('hidden');
  state.project = summary;
  applyLayout();
  renderStatusDots();
  const here = state.verse ? state.verse.pare_id : summary.initial_ref;
  await loadVerse(here).catch(() => loadVerse(summary.initial_ref));
  if (!$('textsModal').classList.contains('hidden')) {
    texts.list = await invoke('texts_overview');
    showTextsMain();
  }
  toast('Properties saved');
});

$('btnClearText').onclick = () => guarded(async () => {
  const t = curText();
  const msg = t.has_links
    ? `Clear the whole ${t.label} text? Its word links go too, and verse statuses go back to the first status. A copy of the project is kept on the phone first.`
    : `Clear the whole ${t.label} text? A copy of the project is kept on the phone first.`;
  if (await ask('Clear text', msg, [['no', 'Cancel'], ['yes', 'Clear', true]]) !== 'yes') return;
  toast('Clearing…', 20000);
  const summary = await invoke('clear_text', { slot: t.slot });
  await afterTextsChange(summary, `${t.label} text cleared`);
});

// Bible files: the Android picker copies them into the app's cache.
let biblePickResolve = null;
window.__tbmBiblePicked = json => {
  const r = biblePickResolve;
  biblePickResolve = null;
  let list = [];
  try { list = JSON.parse(json || '[]'); } catch (_) {}
  if (r) r(list.map(x => [x.name, x.path]));
};
function pickBibleFiles() {
  return new Promise((resolve, reject) => {
    if (window.TbmFiles && window.TbmFiles.pickBibleFiles) {
      biblePickResolve = resolve;
      window.TbmFiles.pickBibleFiles();
      return;
    }
    // without the Android picker (a desktop test): read the files here
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.multiple = true;
    inp.onchange = async () => {
      try {
        const out = [];
        for (const f of inp.files) {
          const bytes = new Uint8Array(await f.arrayBuffer());
          const parts = [];
          for (let i = 0; i < bytes.length; i += 0x8000) parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)));
          out.push([f.name, await invoke('stage_import_bytes', { fileName: f.name, bytesB64: btoa(parts.join('')) })]);
        }
        resolve(out);
      } catch (e) { reject(e); }
    };
    inp.click();
  });
}

// import_read, asking which folder to use when a zip has the same books in
// several folders (for example English/ and Greek/).
async function importRead(files) {
  try {
    return await invoke('import_read', { files, folder: null });
  } catch (e) {
    const m = String(e);
    if (!m.startsWith('ZIPFOLDERS:')) throw e;
    let dirs = [];
    try { dirs = JSON.parse(m.slice('ZIPFOLDERS:'.length)); } catch (_) {}
    $('toast').classList.add('hidden');
    const r = await ask('Which folder?', 'This zip has the same books in more than one folder. Which folder holds the text you want?',
      [...dirs.map((d, i) => ['d' + i, d || '(top of the zip)', i === 0]), ['cancel', 'Cancel', false]]);
    if (r === 'cancel') throw new Error('Nothing was loaded.');
    return await invoke('import_read', { files, folder: dirs[Number(r.slice(1))] });
  }
}

async function readBibleFiles() {
  const files = await pickBibleFiles();
  if (!files.length) return null;
  toast('Reading ' + (files.length === 1 ? files[0][0] : files.length + ' files') + '…', 30000);
  const summary = await importRead(files);
  $('toast').classList.add('hidden');
  return summary;
}

function bookList(summary) {
  const names = summary.books.map(b => `${b.name} (${b.verses})`);
  return names.length > 12 ? names.slice(0, 12).join(', ') + `, and ${names.length - 12} more` : names.join(', ');
}

function showImportPanel(head, info) {
  $('textsMain').classList.add('hidden');
  $('importPanel').classList.remove('hidden');
  $('importHead').textContent = head;
  $('importInfo').textContent = info;
  $('importWarn').classList.add('hidden');
  $('importRules').classList.add('hidden');
  $('importRules').innerHTML = '';
  $('importTreeTools').classList.add('hidden');
  $('importTree').innerHTML = '';
  texts.preview = null;
  $('importPreview').innerHTML = '';
  $('importPreview').classList.add('hidden');
  $('keepRow').classList.add('hidden');
}

$('btnReplaceText').onclick = () => guarded(async () => {
  const t = curText();
  const scope = await ask(`Replace ${t.label} text`,
    `Replace the whole ${t.label} text, or only chosen books, chapters or verses?`,
    [['cancel', 'Cancel'], ['part', 'Choose books…'], ['whole', 'Whole text', true]]);
  if (scope === 'cancel') return;
  if (scope === 'part') { await startBooks(false); return; }
  let keep = false;
  if (t.has_links) {
    const k = await ask('Choose another text',
      `The ${t.label} text has word links. Keep the links of the words that stay the same?\n\nYes: links stay on words that are unchanged; a word replaced by another word keeps its link.\nNo: all links of this text are removed.`,
      [['cancel', 'Cancel'], ['no', 'No'], ['yes', 'Yes', true]]);
    if (k === 'cancel') return;
    keep = k === 'yes';
  } else if (await ask('Choose another text', `Replace the whole ${t.label} text with a Bible file?`, [['cancel', 'Cancel'], ['yes', 'Choose file', true]]) !== 'yes') {
    return;
  }
  const sum = await readBibleFiles();
  if (!sum) return;
  texts.kind = 'whole';
  texts.keep = keep;
  texts.summary = sum;
  const lines = [`File: ${sum.file_name} (${sum.kind}, ${sum.verses} verses)`];
  if (sum.description) lines.push(sum.description);
  lines.push('Books: ' + bookList(sum));
  lines.push(sum.kind === 'theWord'
    ? 'The module is placed line by line in KJV verse order, as the PC does.'
    : 'Each verse goes to its own verse of the project; verses the file does not have become empty.');
  lines.push(keep ? 'Word links of unchanged words are kept.' : 'Word links of this text are removed.');
  showImportPanel(`Replace the whole ${t.label} text`, lines.join('\n'));
  if (sum.rules.length) {
    const box = $('importRules');
    box.innerHTML = '<p class="edit-note">Verse rules of the module (applied to each verse; the ones that only change how theWord shows the text are off):</p>';
    sum.rules.forEach((r, i) => {
      const row = document.createElement('label');
      row.className = 'rule-row';
      row.innerHTML = `<input type="checkbox" data-rule="${i}" ${r.on ? 'checked' : ''} /><span></span>`;
      row.querySelector('span').textContent = `${r.from}  →  ${r.to}`;
      box.appendChild(row);
    });
    box.classList.remove('hidden');
  }
  $('btnImportApply').textContent = 'Replace';
});

$('btnAddBooks').onclick = () => guarded(() => startBooks(true));

async function startBooks(add) {
  const t = curText();
  const sum = await readBibleFiles();
  if (!sum) return;
  texts.summary = sum;
  texts.kind = add ? 'add' : 'replace';
  const c = await invoke('import_candidates', { slot: t.slot, add });
  texts.cands = c;
  texts.open = new Set();
  texts.sel = new Set();
  if (!add) for (const b of c.books) for (const ch of b.chapters) for (const v of ch.verses) texts.sel.add(v.ref);
  const head = add ? `Add Bible books to the ${t.label} text` : `Replace books, chapters or verses of the ${t.label} text`;
  const hint = add
    ? `Tick the books (or chapters / verses) to add. Books the ${t.label} text already has are greyed out.`
    : 'Only verses whose text differs from the project are listed. Tick what to replace.';
  let info = c.info.concat([hint]).join('\n');
  if (c.no_place.length) info += '\n  ' + c.no_place.slice(0, 40).join(', ') + (c.no_place.length > 40 ? ', …' : '');
  showImportPanel(head, info);
  if (c.warning) {
    $('importWarn').textContent = c.warning;
    $('importWarn').classList.remove('hidden');
  }
  $('importTreeTools').classList.remove('hidden');
  $('keepRow').classList.toggle('hidden', add);
  $('chkKeep').checked = true;
  $('btnImportApply').textContent = add ? 'Add selected' : 'Replace selected';
  renderImportTree();
  onImportSelectionChanged(null);
}

const bookRefs = b => b.chapters.flatMap(ch => ch.verses.map(v => v.ref));
const chapRefs = ch => ch.verses.map(v => v.ref);
function setBox(box, refs) {
  const n = refs.filter(r => texts.sel.has(r)).length;
  box.checked = n > 0 && n === refs.length;
  box.indeterminate = n > 0 && n < refs.length;
}

function allImportVerseItems() {
  const out = [];
  if (!texts.cands) return out;
  for (const b of texts.cands.books) {
    if (b.in_project) continue;
    for (const ch of b.chapters) {
      for (const v of ch.verses) out.push({ b, ch, v });
    }
  }
  return out;
}

function findImportVerse(ref) {
  if (!texts.cands || !ref) return null;
  for (const b of texts.cands.books) {
    for (const ch of b.chapters) {
      for (const v of ch.verses) if (v.ref === ref) return { b, ch, v };
    }
  }
  return null;
}

function clearImportPreview() {
  texts.preview = null;
  $('importPreview').innerHTML = '';
  $('importPreview').classList.add('hidden');
  document.querySelectorAll('#importTree .it-verse.active').forEach(el => el.classList.remove('active'));
}

// Mirrors PC TFrmBookImport.SelectionChanged: checking a book, chapter or verse
// immediately shows its word/character diff preview; unchecking everything clears it.
function onImportSelectionChanged(preferredRefs) {
  if (!texts.cands) { clearImportPreview(); return; }
  const checkedItems = allImportVerseItems().filter(x => texts.sel.has(x.v.ref));
  if (!checkedItems.length) {
    clearImportPreview();
    return;
  }
  if (preferredRefs && preferredRefs.length) {
    for (const ref of preferredRefs) {
      if (texts.sel.has(ref)) {
        const hit = findImportVerse(ref);
        if (hit) { guarded(() => previewVerse(hit.b, hit.ch, hit.v)); return; }
      }
    }
  }
  if (texts.preview && texts.sel.has(texts.preview.v.ref)) {
    guarded(() => previewVerse(texts.preview.b, texts.preview.ch, texts.preview.v));
    return;
  }
  const first = checkedItems[0];
  guarded(() => previewVerse(first.b, first.ch, first.v));
}

function countDiffHunks(oldSpans, newSpans) {
  const oldC = oldSpans.filter(s => s.c && s.t).length;
  const newC = newSpans.filter(s => s.c && s.t).length;
  return Math.max(oldC, newC);
}

function renderImportTree() {
  const tree = $('importTree');
  tree.innerHTML = '';
  const activeRef = texts.preview ? texts.preview.v.ref : '';
  for (const b of texts.cands.books) {
    const refs = bookRefs(b);
    const row = document.createElement('div');
    row.className = 'it-row' + (b.in_project ? ' disabled' : '');
    const tog = document.createElement('button');
    tog.className = 'it-tog';
    const key = 'b' + b.book_id;
    tog.textContent = texts.open.has(key) ? '▾' : '▸';
    tog.onclick = () => { texts.open.has(key) ? texts.open.delete(key) : texts.open.add(key); renderImportTree(); };
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.disabled = b.in_project;
    setBox(box, refs);
    box.onchange = () => {
      refs.forEach(r => (box.checked ? texts.sel.add(r) : texts.sel.delete(r)));
      renderImportTree();
      onImportSelectionChanged(box.checked ? refs : null);
    };
    const name = document.createElement('span');
    name.className = 'it-name';
    name.textContent = b.name + (b.in_project ? '  (already in the project)' : '');
    name.onclick = () => {
      const targetRef = refs.find(r => texts.sel.has(r)) || refs[0];
      const hit = findImportVerse(targetRef);
      if (hit) guarded(() => previewVerse(hit.b, hit.ch, hit.v));
    };
    const cnt = document.createElement('span');
    cnt.className = 'it-count';
    cnt.textContent = refs.length + ' v.';
    row.append(tog, box, name, cnt);
    tree.appendChild(row);
    if (!texts.open.has(key)) continue;
    const kids = document.createElement('div');
    kids.className = 'it-kids';
    for (const ch of b.chapters) {
      const crefs = chapRefs(ch);
      const ck = key + 'c' + ch.chapter;
      const crow = document.createElement('div');
      crow.className = 'it-row' + (b.in_project ? ' disabled' : '');
      const ctog = document.createElement('button');
      ctog.className = 'it-tog';
      ctog.textContent = texts.open.has(ck) ? '▾' : '▸';
      ctog.onclick = () => { texts.open.has(ck) ? texts.open.delete(ck) : texts.open.add(ck); renderImportTree(); };
      const cbox = document.createElement('input');
      cbox.type = 'checkbox';
      cbox.disabled = b.in_project;
      setBox(cbox, crefs);
      cbox.onchange = () => {
        crefs.forEach(r => (cbox.checked ? texts.sel.add(r) : texts.sel.delete(r)));
        renderImportTree();
        onImportSelectionChanged(cbox.checked ? crefs : null);
      };
      const cname = document.createElement('span');
      cname.className = 'it-name';
      cname.textContent = ch.label === 'Prologue' ? 'Prologue' : 'Chapter ' + ch.label;
      cname.onclick = () => {
        const targetRef = crefs.find(r => texts.sel.has(r)) || crefs[0];
        const hit = findImportVerse(targetRef);
        if (hit) guarded(() => previewVerse(hit.b, hit.ch, hit.v));
      };
      const ccnt = document.createElement('span');
      ccnt.className = 'it-count';
      ccnt.textContent = crefs.length + ' v.';
      crow.append(ctog, cbox, cname, ccnt);
      kids.appendChild(crow);
      if (texts.open.has(ck)) {
        const grid = document.createElement('div');
        grid.className = 'it-verses';
        for (const v of ch.verses) {
          const cell = document.createElement('label');
          cell.className = 'it-verse' + (v.ref === activeRef ? ' active' : '');
          cell.dataset.ref = v.ref;
          const vb = document.createElement('input');
          vb.type = 'checkbox';
          vb.disabled = b.in_project;
          vb.checked = texts.sel.has(v.ref);
          vb.onchange = () => {
            vb.checked ? texts.sel.add(v.ref) : texts.sel.delete(v.ref);
            setBox(cbox, crefs);
            setBox(box, refs);
            onImportSelectionChanged(vb.checked ? [v.ref] : null);
          };
          const lab = document.createElement('span');
          lab.textContent = v.label;
          lab.onclick = e => { e.preventDefault(); guarded(() => previewVerse(b, ch, v)); };
          cell.append(vb, lab);
          grid.appendChild(cell);
        }
        kids.appendChild(grid);
      }
    }
    tree.appendChild(kids);
  }
}

async function previewVerse(b, ch, v) {
  texts.preview = { b, ch, v };
  document.querySelectorAll('#importTree .it-verse').forEach(el => {
    el.classList.toggle('active', el.dataset.ref === v.ref);
  });
  const c = await invoke('import_compare', { slot: curText().slot, pareId: v.ref });
  if (!texts.preview || texts.preview.v.ref !== v.ref) return;
  const box = $('importPreview');
  box.innerHTML = '';

  const projText = c.project || '';
  const fileText = c.file || '';
  const hasProj = projText.trim().length > 0;
  let oldSpans = null, newSpans = null, diffCount = 0;
  if (hasProj && typeof computeLogDiff === 'function') {
    [oldSpans, newSpans] = computeLogDiff(projText, fileText);
    diffCount = countDiffHunks(oldSpans, newSpans);
  }

  const headRow = document.createElement('div');
  headRow.className = 'import-preview-head';
  const title = document.createElement('span');
  let titleText = `${b.name} ${ch.label}:${v.label}`;
  if (!texts.sel.has(v.ref)) titleText += ' (not ticked)';
  if (diffCount === 1) titleText += ' \u2014 1 difference';
  else if (diffCount > 1) titleText += ` \u2014 ${diffCount} differences`;
  title.textContent = titleText;
  headRow.appendChild(title);

  const checkedItems = allImportVerseItems().filter(x => texts.sel.has(x.v.ref));
  const curIdx = checkedItems.findIndex(x => x.v.ref === v.ref);
  if (checkedItems.length > 1) {
    const nav = document.createElement('span');
    nav.className = 'import-preview-nav';
    if (curIdx >= 0) {
      const pos = document.createElement('span');
      pos.className = 'edit-note';
      pos.textContent = `${curIdx + 1}/${checkedItems.length}`;
      nav.appendChild(pos);
    }
    const prevBtn = document.createElement('button');
    prevBtn.className = 'small-btn';
    prevBtn.textContent = '\u2039';
    prevBtn.title = 'Previous checked verse';
    prevBtn.onclick = () => {
      const i = curIdx > 0 ? curIdx - 1 : checkedItems.length - 1;
      const it = checkedItems[i];
      guarded(() => previewVerse(it.b, it.ch, it.v));
    };
    const nextBtn = document.createElement('button');
    nextBtn.className = 'small-btn';
    nextBtn.textContent = '\u203a';
    nextBtn.title = 'Next checked verse';
    nextBtn.onclick = () => {
      const i = curIdx >= 0 && curIdx + 1 < checkedItems.length ? curIdx + 1 : 0;
      const it = checkedItems[i];
      guarded(() => previewVerse(it.b, it.ch, it.v));
    };
    nav.append(prevBtn, nextBtn);
    headRow.appendChild(nav);
  }
  box.appendChild(headRow);

  const p1 = document.createElement('b');
  p1.textContent = 'In the project';
  box.appendChild(p1);
  if (!hasProj) {
    const t1 = document.createElement('div');
    t1.className = 'muted';
    t1.textContent = '(not in the project yet)';
    box.appendChild(t1);
  } else if (oldSpans && typeof diffSideEl === 'function') {
    box.appendChild(diffSideEl(oldSpans, false));
  } else {
    const t1 = document.createElement('div');
    t1.textContent = projText;
    box.appendChild(t1);
  }

  const p2 = document.createElement('b');
  p2.textContent = 'In the file';
  box.appendChild(p2);
  if (hasProj && newSpans && typeof diffSideEl === 'function') {
    box.appendChild(diffSideEl(newSpans, true));
  } else {
    const t2 = document.createElement('div');
    t2.textContent = fileText || '(empty)';
    box.appendChild(t2);
  }
  box.classList.remove('hidden');
}

$('btnSelAll').onclick = () => {
  for (const b of texts.cands.books) if (!b.in_project) bookRefs(b).forEach(r => texts.sel.add(r));
  renderImportTree();
  onImportSelectionChanged(null);
};
$('btnSelNone').onclick = () => { texts.sel = new Set(); renderImportTree(); onImportSelectionChanged(null); };
$('btnImportCancel').onclick = () => showTextsMain();

$('btnImportApply').onclick = () => guarded(async () => {
  const t = curText();
  const kind = texts.kind;
  if (!kind) return;
  let refs = [];
  let wholeBible = false;
  let keep = texts.keep;
  let rules = [];
  if (kind === 'whole') {
    rules = [...document.querySelectorAll('#importRules input[data-rule]')].map(x => x.checked);
  } else {
    const allowed = new Set(texts.cands.books.filter(b => !b.in_project).flatMap(bookRefs));
    refs = [...texts.sel].filter(r => allowed.has(r));
    if (!refs.length) { toast('Nothing is selected.'); return; }
    keep = kind === 'replace' && $('chkKeep').checked;
    if (kind === 'add' && texts.cands.scope_change) {
      const outside = new Set(texts.cands.books.filter(b => b.outside_scope).map(b => b.book_id));
      if (refs.some(r => outside.has(Number(r.split(',')[0])))) {
        if (await ask('Change the project to the whole Bible?', texts.cands.scope_change + '\n\nContinue?', [['no', 'No'], ['yes', 'Yes', true]]) !== 'yes') return;
        wholeBible = true;
      }
    }
  }
  const btn = $('btnImportApply');
  const doApply = async () => {
    btn.disabled = true;
    toast('Applying…', 60000);
    try {
      const res = await invoke('import_apply', {
        slot: t.slot, kind, refs, keep, rules, wholeBible, pareId: state.verse ? state.verse.pare_id : '',
      });
      await afterTextsChange(res.summary, res.result.message + (res.result.added_rows ? ` (${res.result.added_rows} new verse rows)` : ''));
    } finally {
      btn.disabled = false;
    }
  };
  // Show what will change first (nothing is saved by the preview).
  btn.disabled = true;
  toast('Working out the changes…', 60000);
  let prev;
  try {
    prev = await invoke('import_preview', { slot: t.slot, kind, refs, keep, rules, wholeBible });
  } finally {
    btn.disabled = false;
  }
  $('toast').classList.add('hidden');
  showDiffPreview(prev, doApply);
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
  $('pubMySwordName').textContent = base + '.bbl.mybible';
  $('pubESwordName').textContent = base + '.bbli';
}
$('pubBase').oninput = pubNames;
$('btnPublish').onclick = () => guarded(async () => {
  if (!state.project) { toast('Open a project first'); return; }
  await saveGitHubSettings();
  state.pubOther = ghOther();
  const cfg = await invoke('get_publish_settings', { other: state.pubOther });
  state.pubScope = cfg.scope;
  $('pubRepo').textContent = (cfg.repo_url ? cfg.repo_url.replace('https://github.com/', '') + (cfg.has_token ? '' : '  (token missing)') : 'not set: fill in Menu \u2192 GitHub and Save Settings');
  $('pubTheWord').checked = cfg.theword;
  $('pubUsfm').checked = cfg.usfm_zip;
  $('pubMySword').checked = !!cfg.mysword;
  $('pubESword').checked = !!cfg.esword_bbli;
  $('pubSyncReadme').checked = cfg.sync_readme_about !== false;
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
    const cfg = await invoke('get_publish_settings', { other: !!state.pubOther });
    cfg.theword = $('pubTheWord').checked;
    cfg.usfm_zip = $('pubUsfm').checked;
    cfg.mysword = $('pubMySword').checked;
    cfg.esword_bbli = $('pubESword').checked;
    cfg.sync_readme_about = $('pubSyncReadme').checked;
    cfg.base_filename = $('pubBase').value;
    cfg.release_tag = $('pubTag').value;
    cfg.update_release = $('pubUpdate').checked;
    const res = await invoke('publish_github', { settings: cfg, notes: $('pubNotes').value, other: !!state.pubOther });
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
  $('updVersion').textContent = '\u00b7 ' + info.current;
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

async function loadRecent() {
  const box = $('recentList');
  box.innerHTML = '';
  try {
    const recent = await invoke('list_recent_projects');
    for (const p of recent) {
      const btn = document.createElement('button');
      btn.className = 'small-btn';
      btn.textContent = 'Resume: ' + p.split(/[\\/]/).pop();
      btn.onclick = () => guarded(async () => {
        const s = await invoke('open_project_file', { sourcePath: p, inPlace: true });
        await onProjectLoaded(s);
      });
      box.appendChild(btn);
    }
  } catch (_) {}
}

// ---- Timotheos word-correction handoff (Documents/TBM-Corrections/) -----------
const DONE_CORR_KEY = 'tbm.doneCorrections';
let corrQueue = [];
let activeCorrection = null;
let pendingCorrectionForLoad = null;

function getDoneCorrections() {
  try { return new Set(JSON.parse(localStorage.getItem(DONE_CORR_KEY) || '[]')); }
  catch (_) { return new Set(); }
}
function saveDoneCorrection(id) {
  if (!id) return;
  const s = getDoneCorrections();
  s.add(id);
  const arr = [...s].slice(-400);
  try { localStorage.setItem(DONE_CORR_KEY, JSON.stringify(arr)); } catch (_) {}
}
function completeCorrection(corr) {
  if (!corr) return;
  saveDoneCorrection(corr.id || corr._fileName);
  if (window.TbmFiles && typeof window.TbmFiles.deleteTimotheosCorrection === 'function') {
    try { window.TbmFiles.deleteTimotheosCorrection(corr._fileName || '', corr._uri || ''); } catch (_) {}
  }
  corrQueue = corrQueue.filter(x => (x.id || x._fileName) !== (corr.id || corr._fileName));
}
function escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function openCorrectionInEditMode(corr) {
  if (!corr || !state.project) return;
  const pareId = `${corr.b},${corr.c},${corr.v}`;
  try {
    await loadVerse(pareId);
  } catch (e) {
    toast(`Verse ${corr.ref || pareId} was not found in this project`, 5000);
    return;
  }
  activeCorrection = corr;
  switchTab('work');
  state.editing = true;
  $('editBox').classList.remove('hidden');
  $('workWords').classList.add('hidden');
  syncDockVisibility();
  const ta = $('txtWorkEdit');
  ta.value = state.verse.work_text || '';
  if (typeof editUndoOpen === 'function') editUndoOpen('a');
  $('corrBannerTitle').textContent = `Timotheos Correction · ${corr.ref || pareId}${corr.bibleAbbr ? ' (' + corr.bibleAbbr + ')' : ''}`;
  $('corrBannerDetail').innerHTML = `Replace <b>“${escHtml(corr.target)}”</b> → <b>“${escHtml(corr.replacement)}”</b>`;
  $('corrBannerReason').textContent = corr.reason ? `Reason: ${corr.reason}` : '';
  $('corrBanner').classList.remove('hidden');
  ta.focus();
  if (corr.target) {
    const idx = ta.value.indexOf(corr.target);
    if (idx >= 0) ta.setSelectionRange(idx, idx + corr.target.length);
  }
}

async function showCorrectionPrompt() {
  if (!corrQueue.length) {
    $('corrModal').classList.add('hidden');
    return;
  }
  const corr = corrQueue[0];
  $('corrModalTitle').textContent = `Word Correction (${corrQueue.length} pending)`;
  $('corrModalBody').innerHTML = `
    <p><b>${escHtml(corr.ref || `${corr.b}:${corr.c}:${corr.v}`)}</b>${corr.bibleAbbr ? ` <span class="corr-pill">${escHtml(corr.bibleAbbr)}</span>` : ''}</p>
    <p>Revise: <span class="corr-pill">${escHtml(corr.target)}</span> → <span class="corr-pill">${escHtml(corr.replacement)}</span></p>
    ${corr.reason ? `<p><b>Reason:</b> ${escHtml(corr.reason)}</p>` : ''}
    ${corr.lemma ? `<p class="edit-note"><b>Lemma:</b> ${escHtml(corr.lemma.slice(0, 180))}</p>` : ''}
    ${corr.morph ? `<p class="edit-note"><b>Morph:</b> ${escHtml(corr.morph.slice(0, 180))}</p>` : ''}
  `;
  const listEl = $('corrProjectList');
  listEl.innerHTML = '';
  if (state.project) {
    const curBtn = document.createElement('button');
    curBtn.className = 'primary-btn full';
    curBtn.textContent = `Open in current project: ${state.project.name}`;
    curBtn.onclick = () => guarded(async () => {
      $('corrModal').classList.add('hidden');
      await openCorrectionInEditMode(corr);
    });
    listEl.appendChild(curBtn);
  }
  try {
    const recent = await invoke('list_recent_projects');
    for (const p of recent) {
      const fname = p.split(/[\\/]/).pop();
      if (state.project && state.project.name === fname) continue;
      const btn = document.createElement('button');
      btn.className = 'small-btn full';
      btn.textContent = `Load project: ${fname}`;
      btn.onclick = () => guarded(async () => {
        $('corrModal').classList.add('hidden');
        pendingCorrectionForLoad = corr;
        const s = await invoke('open_project_file', { sourcePath: p, inPlace: true });
        await onProjectLoaded(s);
      });
      listEl.appendChild(btn);
    }
  } catch (_) {}
  $('corrModal').classList.remove('hidden');
}

async function checkTimotheosCorrections(forceShow = false) {
  if (!window.TbmFiles || typeof window.TbmFiles.listTimotheosCorrections !== 'function') return;
  if (!forceShow && !$('corrModal').classList.contains('hidden')) return;
  if (!forceShow && activeCorrection && state.editing) return;
  try {
    const raw = window.TbmFiles.listTimotheosCorrections();
    const items = JSON.parse(raw || '[]');
    const done = getDoneCorrections();
    const fresh = [];
    for (const it of items) {
      try {
        const data = JSON.parse(it.content);
        if (!data || !data.b || !data.c || !data.v) continue;
        const key = data.id || it.fileName;
        if (done.has(key)) continue;
        fresh.push(Object.assign({}, data, { _fileName: it.fileName, _uri: it.uri || '' }));
      } catch (_) {}
    }
    corrQueue = fresh;
    if (corrQueue.length) await showCorrectionPrompt();
  } catch (_) {}
}

window.__tbmCheckCorrections = () => { checkTimotheosCorrections(false); };

$('btnCloseCorr').onclick = () => $('corrModal').classList.add('hidden');
$('btnSkipCorr').onclick = () => {
  if (corrQueue.length) completeCorrection(corrQueue[0]);
  showCorrectionPrompt();
};
$('btnPickCorrProj').onclick = () => {
  if (!corrQueue.length) return;
  pendingCorrectionForLoad = corrQueue[0];
  $('corrModal').classList.add('hidden');
  openFilePicker();
};
$('btnCorrDismiss').onclick = () => {
  if (activeCorrection) completeCorrection(activeCorrection);
  activeCorrection = null;
  $('corrBanner').classList.add('hidden');
  setTimeout(() => checkTimotheosCorrections(true), 250);
};
$('btnCorrApply').onclick = () => {
  if (!activeCorrection) return;
  const ta = $('txtWorkEdit');
  const tgt = activeCorrection.target || '';
  const rep = activeCorrection.replacement || '';
  if (tgt && ta.value.includes(tgt)) {
    const idx = ta.value.indexOf(tgt);
    ta.value = ta.value.slice(0, idx) + rep + ta.value.slice(idx + tgt.length);
    ta.focus();
    ta.setSelectionRange(idx, idx + rep.length);
    toast('Replacement applied — tap Save to commit');
  } else {
    toast(`Could not find “${tgt}” automatically — edit manually and tap Save`, 4500);
    ta.focus();
  }
};

(async function init() {
  guarded(initDictionaries);
  setTimeout(() => checkUpdate(false), 1500);
  loadRecent();
  setTimeout(() => checkTimotheosCorrections(false), 600);
})();
