// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//
// Translation memory of the selected Source word (the desktop's Translation Memory
// panel), shown as chips under Word details, and Linked association memory
// (desktop: Project -> Linked Association Memory). Loaded after app.js.
'use strict';

const TM_WORK1_KEY = 'tbm_tm_work1';
const TM_WORK2_KEY = 'tbm_tm_work2';

function memReadBoolPref(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    if (v === '0' || v === 'false') return false;
    if (v === '1' || v === 'true') return true;
  } catch (_) {}
  return fallback;
}

const mem = {
  linked: [],
  mode: 'select',
  seq: 0,
  alts: [],
  srcIdx: -1,
  autoKey: '',
  includeWork1: memReadBoolPref(TM_WORK1_KEY, true),
  includeWork2: memReadBoolPref(TM_WORK2_KEY, true),
};

function memWorkFilterArgs() {
  return { includeWork1: !!mem.includeWork1, includeWork2: !!mem.includeWork2 };
}

function memSyncWorkFilterUI() {
  const t = (state.project && state.project.titles) || {};
  const w1Name = t.work && t.work.trim() ? `Work Text 1 (${t.work.trim()})` : 'Work Text 1';
  const w2Name = t.ref1 && t.ref1.trim() ? `Work Text 2 (${t.ref1.trim()})` : 'Work Text 2';
  const hasW2 = !!(state.project && state.project.work2_enabled);
  const w2Suffix = state.project && !hasW2 ? ' — not enabled in this project' : '';

  const pairs = [
    ['chkTmWork1', 'lblTmWork1', mem.includeWork1, w1Name],
    ['chkTmWork2', 'lblTmWork2', mem.includeWork2, w2Name + w2Suffix],
    ['chkExpDictWork1', 'lblExpDictWork1', mem.includeWork1, 'Include ' + w1Name],
    ['chkExpDictWork2', 'lblExpDictWork2', mem.includeWork2, 'Include ' + w2Name + w2Suffix],
  ];
  for (const [chkId, lblId, val, label] of pairs) {
    const chk = $(chkId);
    if (chk) chk.checked = !!val;
    const lbl = $(lblId);
    if (lbl) lbl.textContent = label;
  }
}

function memSetWorkFilter(which, checked) {
  if (which === 1) {
    mem.includeWork1 = !!checked;
    try { localStorage.setItem(TM_WORK1_KEY, mem.includeWork1 ? '1' : '0'); } catch (_) {}
  } else {
    mem.includeWork2 = !!checked;
    try { localStorage.setItem(TM_WORK2_KEY, mem.includeWork2 ? '1' : '0'); } catch (_) {}
  }
  memSyncWorkFilterUI();
  if (window.memResetAuto) window.memResetAuto();
  if (state.verse) memShow();
  const lm = $('linkedModal');
  if (lm && !lm.classList.contains('hidden')) guarded(() => memDrawLinked());
}

function memAutoKeyFor(srcIdx) {
  return state.verse ? `${state.verse.pare_id}|${srcIdx}|${state.pairs.length}` : '';
}

window.memResetAuto = function () {
  mem.autoKey = '';
};

window.memSkipAuto = function () {
  const i = memSourceIdx();
  mem.autoKey = i >= 0 ? memAutoKeyFor(i) : '';
};

window.memScanNext = function () {
  if (!window.TbmPredict || !state.linkMode || state.editing || !state.verse) return;
  if (!state.sel.size) return;
  const visibleAlts = (mem.alts || []).slice(0, MEM_MAX_CHIPS);
  const curMark = [...state.mark];
  const srcIdx = memSourceIdx();
  const srcCtx = srcIdx >= 0 ? { srcSyn: state.srcSyn, srcIdx, syn: state.srcSyn[srcIdx] } : null;
  const pred = window.TbmPredict.scanNextWorkMatch(visibleAlts, state.dstSyn, state.pairs, curMark, srcCtx);
  if (!pred.idxs.length) {
    toast('No unlinked words left to scan');
    return;
  }
  state.mark = new Set(pred.idxs);
  state.autoMark = true;
  state.autoMarkSource = pred.source;
  const i = memSourceIdx();
  if (i >= 0) mem.autoKey = memAutoKeyFor(i);
  render();
  const el = document.querySelector('#workWords .tok.marked');
  if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
};

window.memScanNextUnlinked = function () {
  if (!state.linkMode || state.editing || !state.verse) return;
  const linkedDst = linkedSets(state.pairs).sb;
  const unlinked = [];
  for (let j = 0; j < state.dstSyn.length; j++) {
    const s = state.dstSyn[j];
    if (isWord(s) && !s.italic && !linkedDst.has(j)) unlinked.push(j);
  }
  if (!unlinked.length) {
    toast('No unlinked Work Text words left');
    return;
  }
  const cur = state.mark.size ? Math.max(...state.mark) : -1;
  let next = unlinked.find(j => j > cur);
  if (next === undefined) next = unlinked[0];
  state.mark = new Set([next]);
  state.autoMark = true;
  state.autoMarkSource = 'next';
  const i = memSourceIdx();
  if (i >= 0) mem.autoKey = memAutoKeyFor(i);
  render();
  const el = document.querySelector('#workWords .tok.marked');
  if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
};

const MEM_MAX_CHIPS = 14;

function memNextUnlinkedSrcIdxs(afterIdx, count) {
  const linkedSrc = linkedSets(state.pairs).sa;
  const out = [];
  for (let i = afterIdx + 1; i < state.srcSyn.length && out.length < count; i++) {
    const s = state.srcSyn[i];
    if (isWord(s) && !s.italic && !linkedSrc.has(i)) out.push(i);
  }
  return out;
}

async function memAutoPredict(srcIdx, alts, seq) {
  if (!window.TbmPredict || !state.linkMode || state.editing || !state.verse) return;
  if (state.sel.size !== 1 || !state.sel.has(srcIdx)) return;
  if (state.workFirst || state.mark.size > 0) return;
  if (dstLinkedTo(state.sel).size > 0) return;
  const key = memAutoKeyFor(srcIdx);
  if (!key || mem.autoKey === key) return;
  mem.autoKey = key;

  const visibleAlts = (alts || []).slice(0, MEM_MAX_CHIPS);
  const srcCtx = srcIdx >= 0 ? { srcSyn: state.srcSyn, srcIdx, syn: state.srcSyn[srcIdx] } : null;
  const batch = [{ alts: visibleAlts, srcCtx }];

  // 3-word lookahead batch: also pull visible TM chips for the next 2 unlinked
  // Source Text words so dangling edge words (like "sa" before "sa kanila") stay
  // reserved for the following word.
  if (window.TbmPredict.predictWorkLinkBatch) {
    const linked = memLinkedPaths();
    const nextIdxs = memNextUnlinkedSrcIdxs(srcIdx, 2);
    if (nextIdxs.length) {
      const nextRes = await Promise.all(nextIdxs.map(ni => {
        const ns = state.srcSyn[ni];
        return invoke('memory_suggestions', { key: memKeyOf(ns), linked }).catch(() => null);
      }));
      if (seq !== mem.seq) return;
      if (!state.linkMode || state.editing || state.sel.size !== 1 || !state.sel.has(srcIdx)) return;
      if (state.workFirst || state.mark.size > 0) return;
      for (let k = 0; k < nextIdxs.length; k++) {
        const ni = nextIdxs[k];
        const r = nextRes[k];
        batch.push({
          alts: ((r && r.alternatives) || []).slice(0, MEM_MAX_CHIPS),
          srcCtx: { srcSyn: state.srcSyn, srcIdx: ni, syn: state.srcSyn[ni] },
        });
      }
    }
  }

  const pred = window.TbmPredict.predictWorkLinkBatch
    ? window.TbmPredict.predictWorkLinkBatch(batch, state.dstSyn, state.pairs, state.lastDstIdx)
    : window.TbmPredict.predictWorkLink(visibleAlts, state.dstSyn, state.pairs, state.lastDstIdx, srcCtx);
  if (!pred.idxs.length) return;
  state.mark = new Set(pred.idxs);
  state.autoMark = true;
  state.autoMarkSource = pred.source;
  render();
}

// Desktop TSyntagm.GetSuggestionKey(plStrong): the word's Strong's tags, else its text.
function memKeyOf(syn) {
  const tags = (syn.raw || '').match(/<W[GH][^>]*>/gi) || [];
  const key = tags.map(t => '<w' + t.slice(2, -1) + '>').join('');
  return (key || syn.text || '').toLowerCase();
}

function memSourceIdx() {
  const idxs = selectionForDetails();
  return idxs.length ? idxs[0] : -1;
}

// The Work Text words the chips work on: those marked (Link on), the tapped
// one, or the words linked to the Source word.
function memTargetIdxs(srcIdx) {
  if (state.linkMode && state.mark.size) return [...state.mark].sort((a, b) => a - b);
  if (!state.linkMode && state.focus && state.focus.side === 'dst') return [state.focus.idx];
  if (srcIdx < 0) return [];
  return [...dstLinkedTo(new Set([srcIdx]))].sort((a, b) => a - b);
}

function memLinkedPaths() {
  return mem.linked.filter(l => l.path).map(l => l.path);
}

window.memShow = async function () {
  const box = $('memBox');
  const seq = ++mem.seq;
  const i = memSourceIdx();
  const syn = state.srcSyn[i];
  if (!state.verse || !syn || !isWord(syn)) { box.classList.add('hidden'); return; }
  let res;
  try { res = await invoke('memory_suggestions', { key: memKeyOf(syn), linked: memLinkedPaths(), ...memWorkFilterArgs() }); }
  catch (e) {
    if (seq === mem.seq) {
      box.classList.add('hidden');
      memAutoPredict(i, [], seq);
    }
    return;
  }
  if (seq !== mem.seq) return;
  mem.alts = res.alternatives || [];
  mem.srcIdx = i;
  memAutoPredict(i, mem.alts, seq);
  memRender();
};

function memRender() {
  const box = $('memBox'), chips = $('memChips'), note = $('memNote');
  box.classList.remove('hidden');
  chips.innerHTML = '';
  $('btnMemSelect').classList.toggle('on', mem.mode === 'select');
  $('btnMemReplace').classList.toggle('on', mem.mode === 'replace');
  if (!mem.alts.length) {
    note.textContent = (!mem.includeWork1 && !mem.includeWork2)
      ? 'Both Work Text 1 and Work Text 2 are excluded from Translation Memory.'
      : 'No translation memory for this word yet' + (mem.linked.length ? ' (here or in the linked projects).' : '.');
    return;
  }
  const cur = new Set(memTargetIdxs(mem.srcIdx).map(j => (state.dstSyn[j] || {}).text).filter(Boolean).map(t => t.toLowerCase()));
  for (const a of mem.alts.slice(0, MEM_MAX_CHIPS)) {
    const b = document.createElement('button');
    b.className = 'mem-chip' + (a.linked ? ' has-linked' : '') + (a.words.length && a.words.every(w => cur.has(w)) ? ' current' : '');
    const t = document.createElement('span');
    t.textContent = a.translation;
    const n = document.createElement('i');
    const own = a.occurrences - a.linked;
    n.textContent = !a.linked ? String(a.occurrences) : own > 0 ? `${own} · +${a.linked} linked` : `${a.linked} linked`;
    b.append(t, n);
    b.onclick = () => guarded(() => memUse(a));
    chips.appendChild(b);
  }
  note.textContent = mem.mode === 'select'
    ? 'Tap one to mark those words in the Work Text, then Confirm.'
    : 'Tap one to put its words in place of the highlighted Work Text words (they are linked to the Source word).';
}

// The panel folds with its heading; the phone remembers it.
function memSetFold(folded, save) {
  $('memBox').classList.toggle('folded', folded);
  $('btnMemFold').setAttribute('aria-expanded', String(!folded));
  $('memFoldArrow').innerHTML = folded ? '&#9656;' : '&#9662;';
  if (save) { try { localStorage.setItem('tbm.memFolded', folded ? '1' : '0'); } catch (_) {} }
}
$('btnMemFold').onclick = () => memSetFold(!$('memBox').classList.contains('folded'), true);
try { memSetFold(localStorage.getItem('tbm.memFolded') === '1', false); } catch (_) {}

$('btnMemSelect').onclick = () => { mem.mode = 'select'; memRender(); };
$('btnMemReplace').onclick = () => { mem.mode = 'replace'; memRender(); };

// Starts Link with the Source word, as if it had been tapped with Associate on.
function memEnsureLinkMode(srcIdx) {
  if (state.linkMode) return;
  state.linkMode = true;
  $('chkLinkMode').checked = true;
  state.focus = null;
  state.sel = new Set([srcIdx]);
  state.mark = dstLinkedTo(state.sel);
  state.mark2 = new Set();
  state.phrase = false; state.done = false; state.autoSel = false;
}

// Where the words of a chip are in the Work Text: the same words next to each
// other (unlinked ones first), else each word on its own.
function memFind(words) {
  const ws = [];
  state.dstSyn.forEach((s, j) => { if (isWord(s) && !s.italic) ws.push(j); });
  const low = j => state.dstSyn[j].text.toLowerCase();
  const linked = linkedSets(state.pairs).sb;
  const runs = [];
  for (let k = 0; k + words.length <= ws.length; k++) {
    if (words.every((w, x) => low(ws[k + x]) === w)) runs.push(ws.slice(k, k + words.length));
  }
  if (runs.length) return runs.find(r => r.every(j => !linked.has(j))) || runs[0];
  const out = [];
  for (const w of words) {
    const j = ws.find(j => low(j) === w && !out.includes(j) && !linked.has(j)) ?? ws.find(j => low(j) === w && !out.includes(j));
    if (j === undefined) return [];
    out.push(j);
  }
  return out;
}

async function memUse(a) {
  const srcIdx = mem.srcIdx;
  if (srcIdx < 0 || !state.verse) return;
  if (state.editing) { toast('Close the edit box first'); return; }
  if (mem.mode === 'select') {
    const found = memFind(a.words);
    if (!found.length) { toast(`"${a.translation}" is not in this verse's Work Text. Use Replace to put it in.`, 5000); return; }
    memEnsureLinkMode(srcIdx);
    state.mark = new Set(found);
    state.autoMark = false;
    state.autoMarkSource = '';
    mem.autoKey = memAutoKeyFor(srcIdx);
    refresh();
    return;
  }
  await memReplace(a, srcIdx);
}

// Puts the chip's words in place of the highlighted Work Text words and links
// them to the Source word; every other link stays on its word.
async function memReplace(a, srcIdx) {
  const v = state.verse, syn = state.dstSyn;
  const target = memTargetIdxs(srcIdx);
  if (!target.length) { toast('Highlight the Work Text word(s) to replace first.', 4000); return; }
  const first = target[0], last = target[target.length - 1];
  for (let j = first; j <= last; j++) {
    const s = syn[j];
    if (isWord(s) && !target.includes(j)) { toast('Replace works on words next to each other. Highlight one word or a run of words.', 5000); return; }
    if (s.kind === 'tag' || s.kind === 'meta') { toast('The highlighted words have formatting between them; edit this verse instead.', 5000); return; }
  }
  // Capital letters: as the words are usually written; the first one capital when the replaced word was at the start of a sentence.
  const forms = (a.forms && a.forms.length === a.words.length ? a.forms : a.words).slice();
  const old0 = syn[first].text;
  let k = first - 1;
  while (k >= 0 && !isWord(syn[k]) && !/[.!?“"]/.test(syn[k].text)) k--;
  const sentenceStart = k < 0 || !isWord(syn[k]);
  if (sentenceStart && /^\p{Lu}/u.test(old0)) forms[0] = forms[0].charAt(0).toUpperCase() + forms[0].slice(1);
  const before = syn.slice(0, first).map(s => s.raw).join('');
  const after = syn.slice(last + 1).map(s => s.raw).join('');
  const text = before + forms.join(' ') + after;
  if (text === v.work_text) { toast('Already there'); return; }
  const newSyn = Tok.parseVerse(text, v.tokenizer_version);
  // the new words: the same number of words before them as before the old ones
  const wordsBefore = syn.slice(0, first).filter(isWord).length;
  const newWords = [];
  newSyn.forEach((s, j) => { if (isWord(s)) newWords.push(j); });
  const added = newWords.slice(wordsBefore, wordsBefore + forms.length);
  const rest = state.pairs.map(p => ({ a: p.a, b: p.b.filter(j => j < first || j > last) })).filter(p => p.b.length);
  // the pieces around the new words are the same as before, only moved
  const delta = newSyn.length - syn.length;
  const same = syn.every((s, j) => j >= first && j <= last || (newSyn[j < first ? j : j + delta] || {}).raw === s.raw);
  const kept = same
    ? rest.map(p => ({ a: p.a, b: p.b.map(j => (j < first ? j : j + delta)) }))
    : Tok.remapAfterEdit(syn, newSyn, rest);
  const pairs = kept.filter(p => !p.a.includes(srcIdx)).concat(added.length ? [{ a: [...new Set([srcIdx, ...(state.linkMode ? state.sel : [])])].sort((x, y) => x - y), b: added }] : []);
  await invoke('save_verse_text', { pareId: v.pare_id, workText: text, pairs: Tok.serializePairs(pairs), other: false });
  state.autoPending = v.pare_id;
  const keepMode = state.linkMode;
  await loadVerse(v.pare_id);
  if (keepMode) refresh();
  toast(`Replaced "${target.map(j => syn[j].text).join(' ')}" with "${forms.join(' ')}"`);
}

// ---- Linked association memory -------------------------------------------------

// Opens the linked projects of this project (read in place on Android).
async function memLoadLinked() {
  mem.linked = [];
  let list;
  try { list = await invoke('linked_memory_list'); } catch (_) { return; }
  if (!list) return;
  for (const it of list.items) {
    let path = it.path;
    if (it.source && it.source.startsWith('content:') && window.TbmFiles && window.TbmFiles.openDictionary) {
      path = window.TbmFiles.openDictionary('link:' + it.source, it.source) || '';
    }
    mem.linked.push({ name: it.name, source: it.source || it.path, path });
  }
  mem.pc = list.pc || [];
}

window.memOnProject = async function () {
  memSyncWorkFilterUI();
  try { await memLoadLinked(); } catch (_) { mem.linked = []; }
  // Automatically update Assoc./Translation Memory every time a project loads.
  invoke('maint_rebuild_memory')
    .then(() => invoke('memory_suggestions', { key: '', linked: memLinkedPaths(), ...memWorkFilterArgs() }))
    .then(() => { if (state.verse && window.memShow) guarded(window.memShow); })
    .catch(() => {});
};

async function memSaveLinked() {
  await invoke('linked_memory_save', { items: mem.linked.map(l => [l.name, l.path, l.source]) });
}

async function memDrawLinked() {
  const box = $('linkedList');
  box.innerHTML = '';
  if (!mem.linked.length) {
    box.innerHTML = '<p class="muted">No linked projects yet. Tap "Add project…" to link another .tbm or .bib file.</p>';
  }
  for (const [i, l] of mem.linked.entries()) {
    const row = document.createElement('div');
    row.className = 'linked-row';
    const info = document.createElement('div');
    info.className = 'linked-info';
    const name = document.createElement('b');
    name.textContent = l.name;
    const st = document.createElement('small');
    st.textContent = 'Reading…';
    info.append(name, st);
    const tools = document.createElement('div');
    tools.className = 'linked-tools';
    const mk = (label, fn, cls) => { const b = document.createElement('button'); b.className = 'small-btn' + (cls ? ' ' + cls : ''); b.textContent = label; b.onclick = () => guarded(fn); tools.appendChild(b); };
    mk('▲', async () => { if (i > 0) { [mem.linked[i - 1], mem.linked[i]] = [mem.linked[i], mem.linked[i - 1]]; await memSaveLinked(); memDrawLinked(); } });
    mk('▼', async () => { if (i < mem.linked.length - 1) { [mem.linked[i + 1], mem.linked[i]] = [mem.linked[i], mem.linked[i + 1]]; await memSaveLinked(); memDrawLinked(); } });
    mk('Remove', async () => { mem.linked.splice(i, 1); await memSaveLinked(); memDrawLinked(); memShow(); }, 'danger');
    row.append(info, tools);
    box.appendChild(row);
    if (!l.path) { st.textContent = 'Cannot be opened on this phone now; remove it and add it again.'; st.className = 'err'; continue; }
    invoke('linked_memory_check', { path: l.path, ...memWorkFilterArgs() }).then(r => {
      st.textContent = r.ok ? `${r.pairs.toLocaleString()} link${r.pairs === 1 ? '' : 's'} remembered` : r.error;
      st.className = r.ok ? 'ok' : 'err';
    }).catch(e => { st.textContent = String(e); st.className = 'err'; });
  }
  const pc = mem.pc || [];
  $('linkedPc').textContent = pc.length
    ? `On the PC this project links ${pc.length} project${pc.length === 1 ? '' : 's'} (${pc.map(p => p.split(/[\\/]/).pop()).join(', ')}). Those are files on the computer, so the phone keeps its own list.`
    : '';
}

function memAddLinked(path, name, source) {
  return guarded(async () => {
    const src = source || path;
    if (mem.linked.some(l => l.source === src)) { toast('This project is already in the list.'); return; }
    const r = await invoke('linked_memory_check', { path, ...memWorkFilterArgs() });
    if (!r.ok) { toast(`Could not link "${name}": ${r.error}`, 6000); return; }
    mem.linked.push({ name, source: src, path });
    await memSaveLinked();
    await memDrawLinked();
    toast(`Linked ${name}: ${r.pairs.toLocaleString()} links`);
    memShow();
  });
}
window.__tbmLinkedPicked = (path, name, uri) => memAddLinked(path, name, uri);

function memUpdateAspStatus() {
  const el = $('aspEngineStatus');
  if (!el || !window.TbmPredict || !window.TbmPredict.getAspEngineInfo) return;
  const info = window.TbmPredict.getAspEngineInfo();
  el.textContent = info.custom
    ? `ASP engine: custom imported rules active (${info.strongsRules} Strong's rules, ${info.nameOverrides} name overrides, ${info.functionWords} function words).`
    : `ASP engine: built-in defaults (${info.strongsRules} Strong's rules, ${info.nameOverrides} name overrides, ${info.functionWords} function words).`;
  const rst = $('btnAspReset');
  if (rst) rst.disabled = !info.custom;
}

$('btnLinkedMem').onclick = () => {
  if (!state.project) { toast('Open a project first'); return; }
  $('moreModal').classList.add('hidden');
  $('linkedModal').classList.remove('hidden');
  memSyncWorkFilterUI();
  memUpdateAspStatus();
  guarded(async () => { await memLoadLinked(); await memDrawLinked(); });
};
$('btnCloseLinked').onclick = () => $('linkedModal').classList.add('hidden');
$('btnLinkedRefresh').onclick = () => guarded(async () => { await memLoadLinked(); await memDrawLinked(); memShow(); });
$('btnLinkedAdd').onclick = () => {
  if (window.TbmFiles && window.TbmFiles.pickLinkedProject) { window.TbmFiles.pickLinkedProject(); return; }
  // without the Android picker (a desktop test): a copy of the file
  guarded(async () => {
    const files = await pickBibleFiles();
    if (files.length) await memAddLinked(files[0][1], files[0][0], files[0][1]);
  });
};

$('btnTmExport').onclick = () => guarded(async () => {
  if (!state.project) { toast('Open a project first'); return; }
  const includeLinked = !!($('chkTmIncludeLinked') && $('chkTmIncludeLinked').checked);
  const aspJson = window.TbmPredict && window.TbmPredict.exportAspEngine
    ? JSON.stringify(window.TbmPredict.exportAspEngine())
    : '';
  const [outPath, filename, pairs] = await invoke('tm_bundle_export', {
    linked: memLinkedPaths(),
    includeLinked,
    aspJson,
    ...memWorkFilterArgs(),
  });
  await saveToDevice(outPath, filename, `TM + ASP (${pairs.toLocaleString()} links)`);
});

async function memExportTheWordDict(includeLinked) {
  if (!state.project) { toast('Open a project first'); return; }
  if (!mem.includeWork1 && !mem.includeWork2) {
    toast('Include at least Work Text 1 or Work Text 2 before exporting', 5000);
    return;
  }
  const [outPath, filename, topics, links] = await invoke('tm_export_theword_dict', {
    linked: memLinkedPaths(),
    includeLinked: !!includeLinked,
    ...memWorkFilterArgs(),
  });
  await saveToDevice(
    outPath,
    filename,
    `theWord Dictionary (${topics.toLocaleString()} Greek words, ${links.toLocaleString()} links)`,
  );
}

$('btnTmExportDict').onclick = () => guarded(() =>
  memExportTheWordDict($('chkTmIncludeLinked') && $('chkTmIncludeLinked').checked)
);

if ($('btnExpDictGo')) {
  $('btnExpDictGo').onclick = () => guarded(() =>
    memExportTheWordDict($('chkExpDictLinked') && $('chkExpDictLinked').checked)
  );
}

$('btnTmImport').onclick = () => {
  if (!state.project) { toast('Open a project first'); return; }
  const inp = $('tmImportFile');
  if (!inp) return;
  inp.value = '';
  inp.click();
};

$('tmImportFile').onchange = () => guarded(async () => {
  const inp = $('tmImportFile');
  const file = inp && inp.files && inp.files[0];
  if (!file) return;
  const content = await file.text();
  const res = await invoke('tm_bundle_import', { name: file.name || 'imported.tbmtm.json', content });
  if (res.pairs > 0 && !mem.linked.some(l => l.path === res.path)) {
    mem.linked.push({ name: res.name, source: res.path, path: res.path });
    await memSaveLinked();
    await memDrawLinked();
  }
  let aspApplied = false;
  if (res.has_asp && res.asp && window.TbmPredict && window.TbmPredict.importAspEngine) {
    aspApplied = window.TbmPredict.importAspEngine(res.asp);
  }
  memUpdateAspStatus();
  if (window.memResetAuto) window.memResetAuto();
  if (state.verse) memShow();
  const parts = [];
  if (res.pairs > 0) parts.push(`${res.pairs.toLocaleString()} TM links attached`);
  if (aspApplied) parts.push('ASP engine loaded');
  toast(`Imported ${res.name}${parts.length ? ': ' + parts.join(' & ') : ''}`, 5000);
});

$('btnAspReset').onclick = () => guarded(async () => {
  if (!window.TbmPredict || !window.TbmPredict.resetAspEngine) return;
  window.TbmPredict.resetAspEngine();
  memUpdateAspStatus();
  if (window.memResetAuto) window.memResetAuto();
  if (state.verse) memShow();
  toast('ASP engine reset to built-in defaults', 3500);
});

// Sync Work Text 1 / Work Text 2 TM & Analytical Dictionary filter toggles
if ($('chkTmWork1')) $('chkTmWork1').onchange = e => memSetWorkFilter(1, e.target.checked);
if ($('chkTmWork2')) $('chkTmWork2').onchange = e => memSetWorkFilter(2, e.target.checked);
if ($('chkExpDictWork1')) $('chkExpDictWork1').onchange = e => memSetWorkFilter(1, e.target.checked);
if ($('chkExpDictWork2')) $('chkExpDictWork2').onchange = e => memSetWorkFilter(2, e.target.checked);
memSyncWorkFilterUI();
