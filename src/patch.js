// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//
// Create patch / Apply patch (the desktop's patch files, .ibpatch) and the button that commits
// the patch of the current chapter. Loaded after app.js.
'use strict';

const patchUi = { chapters: new Set(), path: '', preview: null, sel: new Set(), open: new Set(), plan: null };

function patchOpen(mode) {
  if (!state.project) { toast('Open a project first'); return; }
  $('moreModal').classList.add('hidden');
  $('patchModal').classList.remove('hidden');
  $('patchCreate').classList.toggle('hidden', mode !== 'create');
  $('patchApply').classList.toggle('hidden', mode !== 'apply');
  $('patchTitle').textContent = mode === 'create' ? 'Create patch' : 'Apply patch';
}
$('btnClosePatch').onclick = () => $('patchModal').classList.add('hidden');

// ---- Create ----
const chapKey = (b, c) => b + ',' + c;

function patchDrawBooks() {
  const box = $('patchBooks');
  box.innerHTML = '';
  for (const b of state.project.books) {
    const keys = b.chapters.map(c => chapKey(b.book_id, c.number));
    const row = document.createElement('div');
    row.className = 'patch-book';
    const head = document.createElement('div');
    head.className = 'patch-book-head';
    const on = keys.filter(k => patchUi.chapters.has(k)).length;
    const all = document.createElement('button');
    all.className = 'small-btn' + (on === keys.length ? ' on' : '');
    all.textContent = on === keys.length ? '✓' : (on ? '–' : '+');
    all.onclick = () => { keys.forEach(k => (on === keys.length ? patchUi.chapters.delete(k) : patchUi.chapters.add(k))); patchDrawBooks(); };
    const name = document.createElement('span');
    name.className = 'patch-book-name';
    name.textContent = b.name + (on ? `  (${on}/${keys.length})` : '');
    head.appendChild(all);
    head.appendChild(name);
    row.appendChild(head);
    const grid = document.createElement('div');
    grid.className = 'patch-chaps';
    for (const c of b.chapters) {
      const k = chapKey(b.book_id, c.number);
      const t = document.createElement('button');
      t.className = 'patch-chap' + (patchUi.chapters.has(k) ? ' on' : '');
      t.textContent = c.label;
      t.onclick = () => { patchUi.chapters.has(k) ? patchUi.chapters.delete(k) : patchUi.chapters.add(k); patchDrawBooks(); };
      grid.appendChild(t);
    }
    row.appendChild(grid);
    box.appendChild(row);
  }
}

$('btnPatchCreate').onclick = () => {
  if (!state.project) { toast('Open a project first'); return; }
  patchUi.chapters = new Set(state.verse ? [chapKey(state.curBook, state.curChap)] : []);
  patchOpen('create');
  patchDrawBooks();
};
$('btnPatchAll').onclick = () => { state.project.books.forEach(b => b.chapters.forEach(c => patchUi.chapters.add(chapKey(b.book_id, c.number)))); patchDrawBooks(); };
$('btnPatchNone').onclick = () => { patchUi.chapters.clear(); patchDrawBooks(); };
$('btnPatchMake').onclick = () => guarded(async () => {
  if (!patchUi.chapters.size) { toast('Choose at least one chapter'); return; }
  const [path, name] = await invoke('patch_create', { chapters: [...patchUi.chapters] });
  saveToDevice(path, name, 'Patch');
});

// ---- Apply ----
const KIND_TEXT = { new: 'differs', same: 'identical', missing: 'not in this project' };

function patchDrawChapters() {
  const box = $('patchChapters');
  box.innerHTML = '';
  for (const ch of patchUi.preview.chapters) {
    const changing = ch.verses.filter(v => v.kind === 'new');
    const on = changing.filter(v => patchUi.sel.has(v.reference)).length;
    const row = document.createElement('div');
    row.className = 'patch-book';
    const head = document.createElement('div');
    head.className = 'patch-book-head';
    const tick = document.createElement('button');
    tick.className = 'small-btn' + (on && on === changing.length ? ' on' : '');
    tick.textContent = !changing.length ? '·' : on === changing.length ? '✓' : (on ? '–' : '+');
    tick.disabled = !changing.length;
    tick.onclick = () => { changing.forEach(v => (on === changing.length ? patchUi.sel.delete(v.reference) : patchUi.sel.add(v.reference))); patchDrawChapters(); };
    const name = document.createElement('button');
    name.className = 'patch-book-name linkish';
    name.textContent = `${ch.name}  (${changing.length} differ${changing.length === ch.verses.length ? '' : ' of ' + ch.verses.length})`;
    name.onclick = () => { patchUi.open.has(ch.key) ? patchUi.open.delete(ch.key) : patchUi.open.add(ch.key); patchDrawChapters(); };
    head.appendChild(tick);
    head.appendChild(name);
    row.appendChild(head);
    if (patchUi.open.has(ch.key)) {
      const grid = document.createElement('div');
      grid.className = 'patch-chaps';
      for (const v of ch.verses) {
        const t = document.createElement('button');
        t.className = 'patch-chap ' + v.kind + (patchUi.sel.has(v.reference) ? ' on' : '');
        t.textContent = v.label;
        t.title = KIND_TEXT[v.kind];
        t.disabled = v.kind !== 'new';
        t.onclick = () => { patchUi.sel.has(v.reference) ? patchUi.sel.delete(v.reference) : patchUi.sel.add(v.reference); patchDrawChapters(); };
        grid.appendChild(t);
      }
      row.appendChild(grid);
    }
    box.appendChild(row);
  }
  $('btnPatchGo').disabled = !patchUi.sel.size;
  $('btnPatchGo').textContent = patchUi.plan ? 'Apply with these statuses' : `Apply patch (${patchUi.sel.size} verse${patchUi.sel.size === 1 ? '' : 's'})`;
}

$('btnPatchApply').onclick = () => guarded(async () => {
  if (!state.project) { toast('Open a project first'); return; }
  let files;
  try { files = await pickBibleFiles(); } catch (e) { toast(String(e), 5000); return; }
  if (!files.length) return;
  const path = files[0][1];
  const pv = await invoke('patch_read', { path });
  patchUi.path = path;
  patchUi.preview = pv;
  patchUi.plan = null;
  patchUi.open = new Set();
  patchUi.sel = new Set(pv.chapters.flatMap(c => c.verses.filter(v => v.kind === 'new').map(v => v.reference)));
  $('patchStatuses').classList.add('hidden');
  $('patchSummary').textContent = `${pv.total} verse${pv.total === 1 ? '' : 's'} in the patch: ${pv.new} differ from this project, ${pv.same} are identical (left alone)` + (pv.missing ? `, ${pv.missing} are not in this project (skipped).` : '.') + ' Tap a chapter name to choose single verses.';
  patchOpen('apply');
  if (!pv.new) $('patchSummary').textContent = 'The content of this patch is identical to what you have in your project. The patch will not be applied.';
  patchDrawChapters();
});
$('btnPatchSelAll').onclick = () => { patchUi.sel = new Set(patchUi.preview.chapters.flatMap(c => c.verses.filter(v => v.kind === 'new').map(v => v.reference))); patchUi.plan = null; $('patchStatuses').classList.add('hidden'); patchDrawChapters(); };
$('btnPatchSelNone').onclick = () => { patchUi.sel.clear(); patchUi.plan = null; $('patchStatuses').classList.add('hidden'); patchDrawChapters(); };

function patchDrawStatuses(plan) {
  const rows = $('patchStatusRows');
  rows.innerHTML = '';
  for (const p of plan) {
    const r = document.createElement('div');
    r.className = 'patch-status-row';
    const l = document.createElement('span');
    l.textContent = `${p.caption} (ID ${p.patch_id}) →`;
    const sel = document.createElement('select');
    sel.dataset.pid = p.patch_id;
    for (const s of patchUi.preview.project_statuses) {
      const o = document.createElement('option');
      o.value = s.id;
      o.textContent = `${s.caption} (ID ${s.id})`;
      if (s.id === p.project_id) o.selected = true;
      sel.appendChild(o);
    }
    r.appendChild(l);
    r.appendChild(sel);
    rows.appendChild(r);
  }
  $('patchStatuses').classList.remove('hidden');
}

$('btnPatchGo').onclick = () => guarded(async () => {
  const refs = [...patchUi.sel];
  if (!refs.length) return;
  if (!patchUi.plan) {
    const plan = await invoke('patch_status_plan', { path: patchUi.path, refs });
    if (plan.some(p => p.differs)) {
      patchUi.plan = plan;
      patchDrawStatuses(plan);
      patchDrawChapters();
      return;
    }
    patchUi.plan = plan;
  }
  const map = [...document.querySelectorAll('#patchStatusRows select')].map(s => [Number(s.dataset.pid), Number(s.value)]);
  toast('Applying patch…', 60000);
  const r = await invoke('patch_apply', { path: patchUi.path, refs, map });
  $('patchModal').classList.add('hidden');
  patchUi.plan = null;
  toast(`Patch applied: ${r.updated} verse${r.updated === 1 ? '' : 's'} updated` + (r.missing ? `, ${r.missing} not in this project` : ''), 6000);
  if (state.verse) await loadVerse(state.verse.pare_id);
});

// ---- the current chapter's patch, now ----
$('btnChapterPatchNow').onclick = () => guarded(async () => {
  if (!state.verse) { toast('Open a project first'); return; }
  await saveGitHubSettings();
  toast('Committing the chapter patch…', 60000);
  toast(await invoke('chapter_patch_commit', { pareId: state.verse.pare_id, force: true }), 6000);
});
