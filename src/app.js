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
  selSrc: new Set(),
  selDst: new Set(),
  srcSyn: [],
  dstSyn: [],
  pairs: [],
  editing: false,
  pendingUnlink: null,
};

const $ = id => document.getElementById(id);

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

function stripTags(raw) {
  return (raw || '').replace(/<[^>]*>/g, '');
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

// Draws a verse the way the desktop cuts it: every word is its own piece and
// keeps its piece number, so links stay on the right words.
function renderFlow(container, syntagms, linked, selected, highlighted, onTap) {
  container.innerHTML = '';
  syntagms.forEach((s, idx) => {
    if (s.kind === 'space') {
      container.appendChild(document.createTextNode(' '));
      return;
    }
    if (!Tok.isLinkable(s)) return; // tags, notes and headings are not shown here
    const sp = document.createElement('span');
    sp.className = (s.kind === 'word' ? 'tok' : 'punct') +
      (linked.has(idx) ? ' linked' : '') +
      (selected.has(idx) ? ' selected' : '') +
      (highlighted.has(idx) ? ' paired-hi' : '') +
      (s.italic ? ' added' : '') +
      (state.pendingUnlink && state.pendingUnlink.flow === container.id && state.pendingUnlink.pair.b.includes(idx) ? ' unlink-armed' : '');
    sp.textContent = s.text;
    if (s.kind === 'word') sp.onclick = () => guarded(() => onTap(idx));
    container.appendChild(sp);
  });
}

function renderWords() {
  const { sa, sb } = linkedSets(state.pairs);
  const pairedDst = new Set();
  const pairedSrc = new Set();
  for (const p of state.pairs) {
    if (p.a.some(i => state.selSrc.has(i))) p.b.forEach(j => pairedDst.add(j));
    if (p.b.some(j => state.selDst.has(j))) p.a.forEach(i => pairedSrc.add(i));
  }
  renderFlow($('sourceWords'), state.srcSyn, sa, state.selSrc, pairedSrc, onTapSource);
  renderFlow($('workWords'), state.dstSyn, sb, state.selDst, pairedDst, onTapWork);
  $('pairHint').textContent = state.pendingUnlink
    ? 'Tap the word again to unlink'
    : state.selSrc.size
      ? `${state.selSrc.size} Source selected - tap Work Text word`
      : 'Tap a word to link';
}

async function commitPairs(newStatus = null) {
  const xml = Tok.serializePairs(state.pairs);
  await invoke('save_verse_pairs', { pareId: state.verse.pare_id, pairs: xml, status: newStatus });
  state.verse.pairs = xml;
  if (newStatus !== null) updateStatusDots(newStatus);
}

async function onTapSource(idx) {
  state.pendingUnlink = null;
  if (state.selSrc.has(idx)) state.selSrc.delete(idx);
  else state.selSrc.add(idx);
  if (state.selSrc.size > 0 && state.selDst.size > 0) await linkSelection();
  else renderWords();
}

async function onTapWork(idx) {
  if (state.selSrc.size > 0) {
    state.pendingUnlink = null;
    if (state.selDst.has(idx)) state.selDst.delete(idx);
    else state.selDst.add(idx);
    await linkSelection();
    return;
  }
  const hit = state.pairs.findIndex(p => p.b.includes(idx));
  if (hit >= 0) {
    // Unlinking needs a second tap on the same word, so a stray tap never
    // removes a link.
    const armed = state.pendingUnlink;
    if (armed && armed.pair === state.pairs[hit] && Date.now() - armed.at < 4000) {
      state.pairs.splice(hit, 1);
      state.pendingUnlink = null;
      await commitPairs();
      toast('Unlinked');
    } else {
      state.pendingUnlink = { pair: state.pairs[hit], flow: 'workWords', at: Date.now() };
      clearTimeout(onTapWork._t);
      onTapWork._t = setTimeout(() => { state.pendingUnlink = null; renderWords(); }, 4000);
    }
  } else {
    state.pendingUnlink = null;
    if (state.selDst.has(idx)) state.selDst.delete(idx);
    else state.selDst.add(idx);
  }
  renderWords();
}

async function linkSelection() {
  const a = Array.from(state.selSrc).sort((x, y) => x - y);
  const b = Array.from(state.selDst).sort((x, y) => x - y);
  if (!a.length || !b.length) return;
  // A word belongs to one link only: links sharing a selected word are replaced.
  state.pairs = state.pairs.filter(p => !p.a.some(i => a.includes(i)) && !p.b.some(j => b.includes(j)));
  state.pairs.push({ a, b });
  state.selSrc.clear();
  state.selDst.clear();
  await commitPairs(state.verse.status === 0 ? 1 : null);
  renderWords();
}

function updateStatusDots(st) {
  state.verse.status = st;
  document.querySelectorAll('.dot').forEach(d => {
    d.classList.toggle('active', Number(d.dataset.status) === st);
  });
}

function otherWorkLabel(v) {
  return v.work2_enabled ? `Work Text ${v.active_work === 2 ? 1 : 2}` : 'Reference 1';
}

async function loadVerse(pareId) {
  const v = await invoke('get_verse', { pareId });
  state.verse = v;
  const [b, c] = pareId.split(',').map(Number);
  state.curBook = b;
  state.curChap = c;
  state.pendingUnlink = null;
  $('btnNav').textContent = `${v.book_name} ${v.chapter_label}:${v.label}`;
  $('workLabel').textContent = v.work2_enabled ? `Work Text ${v.active_work}` : 'Work Text';
  $('ref1Label').textContent = otherWorkLabel(v);
  $('optRef1').textContent = otherWorkLabel(v);

  state.srcSyn = Tok.parseVerse(v.source, v.tokenizer_version);
  state.dstSyn = Tok.parseVerse(v.work_text, v.tokenizer_version);
  state.pairs = Tok.parsePairs(v.pairs);
  state.selSrc.clear();
  state.selDst.clear();
  renderWords();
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
}

function switchTab(name) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
  ['Work', 'Refs', 'Chapter', 'Notes'].forEach(p => {
    $('tab' + p).classList.toggle('hidden', p.toLowerCase() !== name);
  });
  if (name === 'chapter') guarded(refreshChapterView);
}

async function onProjectLoaded(summary) {
  state.project = summary;
  state.editing = false;
  $('editBox').classList.add('hidden');
  $('workWords').classList.remove('hidden');
  $('emptyState').classList.add('hidden');
  switchTab('work');
  await loadVerse(summary.initial_ref);
  toast(summary.backup_note ? summary.backup_note : `Opened ${summary.name}`, summary.backup_note ? 9000 : 0);
}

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

$('btnOpen').onclick = openFilePicker;
$('btnOpenHero').onclick = openFilePicker;

document.querySelectorAll('.tab').forEach(t => {
  t.onclick = () => {
    if (!state.project) return;
    switchTab(t.dataset.tab);
  };
});

$('btnClearSel').onclick = () => {
  state.selSrc.clear();
  state.selDst.clear();
  state.pendingUnlink = null;
  renderWords();
};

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

document.querySelectorAll('.dot').forEach(d => {
  d.onclick = () => guarded(async () => {
    if (!state.verse) return;
    const st = Number(d.dataset.status);
    await invoke('set_verse_status', { pareId: state.verse.pare_id, status: st });
    updateStatusDots(st);
  });
});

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
  for (const v of verses) {
    const btn = document.createElement('button');
    btn.className = `v-btn s${v.status}`;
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

$('btnTheme').onclick = () => {
  const cur = document.documentElement.getAttribute('data-theme');
  const next = cur === 'night' ? 'sepia' : 'night';
  document.documentElement.setAttribute('data-theme', next);
  if (window.TbmBars) window.TbmBars.set(next === 'night' ? '#111318' : '#f4ecd8', next === 'sepia');
};

$('btnMenu').onclick = () => guarded(async () => {
  if (!state.project) return toast('Open a project first');
  const cfg = await invoke('get_github_config');
  $('ghRepo').value = cfg.repo_url || '';
  $('ghBranch').value = cfg.branch || '';
  $('ghFolder').value = cfg.folder || '';
  $('ghToken').value = cfg.token || '';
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

(async function initRecent() {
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
