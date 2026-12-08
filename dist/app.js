const invoke = (cmd, args = {}) => window.__TAURI__.core.invoke(cmd, args);

const state = {
  project: null,
  verse: null,
  chapterVerses: [],
  curBook: 1,
  curChap: 1,
  selSrc: new Set(),
  selDst: new Set(),
  srcTokens: [],
  dstTokens: [],
  pairs: [],
  editing: false,
};

const $ = id => document.getElementById(id);

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), 2800);
}

function stripTags(raw) {
  return (raw || '').replace(/<[^>]*>/g, '');
}

function tokenizeWords(raw) {
  const plain = stripTags(raw);
  const re = /[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu;
  const out = [];
  let m;
  while ((m = re.exec(plain)) !== null) {
    out.push({ idx: out.length, text: m[0] });
  }
  return out;
}

function parsePairsXml(xml) {
  const out = [];
  const re = /<par\s+a="([^"]*)"\s+b="([^"]*)"\s*\/?>/gi;
  let m;
  while ((m = re.exec(xml || '')) !== null) {
    const a = m[1].split(',').map(x => parseInt(x, 10)).filter(Number.isFinite);
    const b = m[2].split(',').map(x => parseInt(x, 10)).filter(Number.isFinite);
    if (a.length && b.length) out.push({ a, b });
  }
  return out;
}

function serializePairsXml(pairs) {
  return pairs.map(p => `<par a="${p.a.join(',')}" b="${p.b.join(',')}">`).join('');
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

function renderWords() {
  const { sa, sb } = linkedSets(state.pairs);
  const pairedDst = new Set();
  const pairedSrc = new Set();
  for (const p of state.pairs) {
    if (p.a.some(i => state.selSrc.has(i))) p.b.forEach(j => pairedDst.add(j));
    if (p.b.some(j => state.selDst.has(j))) p.a.forEach(i => pairedSrc.add(i));
  }

  const sFlow = $('sourceWords');
  sFlow.innerHTML = '';
  for (const tok of state.srcTokens) {
    const sp = document.createElement('span');
    sp.className = 'tok' +
      (sa.has(tok.idx) ? ' linked' : '') +
      (state.selSrc.has(tok.idx) ? ' selected' : '') +
      (pairedSrc.has(tok.idx) ? ' paired-hi' : '');
    sp.textContent = tok.text;
    sp.onclick = () => onTapSource(tok.idx);
    sFlow.appendChild(sp);
  }

  const wFlow = $('workWords');
  wFlow.innerHTML = '';
  for (const tok of state.dstTokens) {
    const sp = document.createElement('span');
    sp.className = 'tok' +
      (sb.has(tok.idx) ? ' linked' : '') +
      (state.selDst.has(tok.idx) ? ' selected' : '') +
      (pairedDst.has(tok.idx) ? ' paired-hi' : '');
    sp.textContent = tok.text;
    sp.onclick = () => onTapWork(tok.idx);
    wFlow.appendChild(sp);
  }

  $('pairHint').textContent = state.selSrc.size
    ? `${state.selSrc.size} Source selected - tap Work Text word`
    : 'Tap a word to link';
}

async function commitPairs(newStatus = null) {
  const xml = serializePairsXml(state.pairs);
  await invoke('save_verse_pairs', { pareId: state.verse.pare_id, pairs: xml, status: newStatus });
  if (newStatus !== null) updateStatusDots(newStatus);
}

async function onTapSource(idx) {
  if (state.selSrc.has(idx)) state.selSrc.delete(idx);
  else state.selSrc.add(idx);

  if (state.selSrc.size > 0 && state.selDst.size > 0) {
    await linkSelection();
  } else {
    renderWords();
  }
}

async function onTapWork(idx) {
  if (state.selSrc.size > 0) {
    if (state.selDst.has(idx)) state.selDst.delete(idx);
    else state.selDst.add(idx);
    await linkSelection();
  } else {
    // Tapping a linked Work Text word unlinks its group or selects it
    const hit = state.pairs.findIndex(p => p.b.includes(idx));
    if (hit >= 0) {
      state.pairs.splice(hit, 1);
      await commitPairs();
      toast('Unlinked word');
    } else {
      if (state.selDst.has(idx)) state.selDst.delete(idx);
      else state.selDst.add(idx);
    }
    renderWords();
  }
}

async function linkSelection() {
  const a = Array.from(state.selSrc).sort((x, y) => x - y);
  const b = Array.from(state.selDst).sort((x, y) => x - y);
  if (!a.length || !b.length) return;
  // Remove overlapping pairs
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

async function loadVerse(pareId) {
  const v = await invoke('get_verse', { pareId });
  state.verse = v;
  const [b, c, vn] = pareId.split(',').map(Number);
  state.curBook = b;
  state.curChap = c;
  const bk = state.project.books.find(x => x.book_id === b);
  $('btnNav').textContent = `${bk ? bk.name : 'Book ' + b} ${c}:${vn}`;
  $('workLabel').textContent = v.work2_enabled ? `Work Text ${v.active_work}` : 'Work Text';

  state.srcTokens = tokenizeWords(v.source);
  state.dstTokens = tokenizeWords(v.work_text);
  state.pairs = parsePairsXml(v.pairs);
  state.selSrc.clear();
  state.selDst.clear();
  renderWords();
  updateStatusDots(v.status);

  $('ref1Body').textContent = stripTags(v.ref1) || '(empty)';
  $('ref2Body').textContent = stripTags(v.ref2) || '(empty)';
  $('txtComments').value = v.comments || '';

  if (state.editing) {
    $('txtWorkEdit').value = $('chkRaw').checked ? v.work_text : stripTags(v.work_text);
  }
  loadChapterList();
  refreshChapterView();
}

async function loadChapterList() {
  state.chapterVerses = await invoke('list_chapter_verses', {
    bookId: state.curBook,
    chapter: state.curChap,
  });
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
    spanV.textContent = `${line.verse}`;
    div.appendChild(spanV);
    div.appendChild(document.createTextNode(stripTags(line.text) || '(empty)'));
    div.onclick = () => {
      switchTab('work');
      loadVerse(line.pare_id);
    };
    container.appendChild(div);
  }
}

function switchTab(name) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
  ['Work', 'Refs', 'Chapter', 'Notes'].forEach(p => {
    $('tab' + p).classList.toggle('hidden', p.toLowerCase() !== name);
  });
  if (name === 'chapter') refreshChapterView();
}

async function onProjectLoaded(summary) {
  state.project = summary;
  $('emptyState').classList.add('hidden');
  switchTab('work');
  await loadVerse(summary.initial_ref);
  toast(`Opened ${summary.name}`);
}

async function openFilePicker() {
  $('fileInput').value = '';
  $('fileInput').click();
}

$('fileInput').onchange = async e => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  try {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    const b64 = btoa(bin);
    const summary = await invoke('import_project_bytes', { fileName: file.name, bytesB64: b64 });
    await onProjectLoaded(summary);
  } catch (err) {
    toast('Open failed: ' + err);
  }
};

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
  renderWords();
};

$('btnEditToggle').onclick = () => {
  if (!state.verse) return;
  state.editing = !state.editing;
  $('editBox').classList.toggle('hidden', !state.editing);
  $('workWords').classList.toggle('hidden', state.editing);
  if (state.editing) {
    $('txtWorkEdit').value = $('chkRaw').checked ? state.verse.work_text : stripTags(state.verse.work_text);
    $('txtWorkEdit').focus();
  }
};

$('btnCancelEdit').onclick = () => {
  state.editing = false;
  $('editBox').classList.add('hidden');
  $('workWords').classList.remove('hidden');
};

$('btnSaveEdit').onclick = async () => {
  if (!state.verse) return;
  const text = $('txtWorkEdit').value;
  await invoke('save_verse_text', { pareId: state.verse.pare_id, workText: text });
  state.editing = false;
  $('editBox').classList.add('hidden');
  $('workWords').classList.remove('hidden');
  await loadVerse(state.verse.pare_id);
  toast('Saved Work Text');
};

document.querySelectorAll('.dot').forEach(d => {
  d.onclick = async () => {
    if (!state.verse) return;
    const st = Number(d.dataset.status);
    await invoke('set_verse_status', { pareId: state.verse.pare_id, status: st });
    updateStatusDots(st);
  };
});

$('btnPrevVerse').onclick = () => stepVerse(-1);
$('btnNextVerse').onclick = () => stepVerse(1);

async function stepVerse(delta) {
  if (!state.verse || !state.chapterVerses.length) return;
  const idx = state.chapterVerses.findIndex(v => v.pare_id === state.verse.pare_id);
  const next = state.chapterVerses[idx + delta];
  if (next) await loadVerse(next.pare_id);
}

$('btnSaveComments').onclick = async () => {
  if (!state.verse) return;
  await invoke('save_verse_comments', { pareId: state.verse.pare_id, comments: $('txtComments').value });
  toast('Comments saved');
};

$('chapPanelSelect').onchange = refreshChapterView;

$('btnNav').onclick = async () => {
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
  fillChapters();
  $('navModal').classList.remove('hidden');
};

function fillChapters() {
  const bId = Number($('selBook').value);
  const bk = state.project.books.find(x => x.book_id === bId);
  const sc = $('selChapter');
  sc.innerHTML = '';
  for (const c of (bk ? bk.chapters : [1])) {
    const opt = document.createElement('option');
    opt.value = c;
    opt.textContent = `Ch ${c}`;
    if (bId === state.curBook && c === state.curChap) opt.selected = true;
    sc.appendChild(opt);
  }
  fillVerseGrid();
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
    btn.textContent = v.verse;
    btn.onclick = async () => {
      $('navModal').classList.add('hidden');
      await loadVerse(v.pare_id);
    };
    grid.appendChild(btn);
  }
}

$('selBook').onchange = fillChapters;
$('selChapter').onchange = fillVerseGrid;
$('btnCloseNav').onclick = () => $('navModal').classList.add('hidden');

$('btnTheme').onclick = () => {
  const cur = document.documentElement.getAttribute('data-theme');
  const next = cur === 'night' ? 'sepia' : 'night';
  document.documentElement.setAttribute('data-theme', next);
  if (window.TbmBars) {
    window.TbmBars.set(next === 'night' ? '#111318' : '#f4ecd8', next === 'sepia');
  }
};

$('btnMenu').onclick = async () => {
  if (!state.project) return toast('Open a project first');
  try {
    const cfg = await invoke('get_github_config');
    $('ghOwner').value = cfg.owner || '';
    $('ghRepo').value = cfg.repo || '';
    $('ghBranch').value = cfg.branch || 'main';
    $('ghFolder').value = cfg.folder || '';
    $('ghToken').value = cfg.token || '';
  } catch (_) {}
  $('moreModal').classList.remove('hidden');
};
$('btnCloseMore').onclick = () => $('moreModal').classList.add('hidden');

$('btnExportProject').onclick = async () => {
  const [path, name] = await invoke('prepare_export_project');
  if (window.TbmFiles) {
    window.__tbmSaved = res => toast('Project export: ' + res);
    window.TbmFiles.saveAs(path, name);
  } else {
    toast('Prepared export at ' + path);
  }
};

$('btnExportUsfm').onclick = async () => {
  const [path, name] = await invoke('export_usfm_book', { bookId: state.curBook });
  if (window.TbmFiles) {
    window.__tbmSaved = res => toast('USFM export: ' + res);
    window.TbmFiles.saveAs(path, name);
  } else {
    toast('Prepared USFM at ' + path);
  }
};

$('btnSaveGh').onclick = async () => {
  await invoke('save_github_config', {
    cfg: {
      owner: $('ghOwner').value,
      repo: $('ghRepo').value,
      branch: $('ghBranch').value,
      folder: $('ghFolder').value,
      token: $('ghToken').value,
    },
  });
  toast('GitHub settings saved');
};

$('btnCommitGh').onclick = async () => {
  try {
    toast('Committing to GitHub...');
    const msg = await invoke('github_commit_book', { bookId: state.curBook });
    toast(msg);
  } catch (err) {
    toast('GitHub error: ' + err);
  }
};

(async function initRecent() {
  try {
    const recent = await invoke('list_recent_projects');
    const box = $('recentList');
    for (const p of recent) {
      const btn = document.createElement('button');
      btn.className = 'small-btn';
      btn.textContent = 'Resume: ' + p.split(/[\\/]/).pop();
      btn.onclick = async () => {
        const s = await invoke('open_project_file', { sourcePath: p });
        await onProjectLoaded(s);
      };
      box.appendChild(btn);
    }
  } catch (_) {}
})();
