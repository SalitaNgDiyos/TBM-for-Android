// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Bro. Ed
//
// Export of the whole project or chosen books (USFM zip or theWord), Close project and
// Recent projects. Loaded after app.js.
'use strict';

// Anything still waiting to be sent to GitHub (the edited verse, the finished chapter's
// patch) goes out before the project is closed or another one is opened.
async function leaveProject() {
  const verse = state.autoPending;
  const touched = state.touchedVerse;
  state.autoPending = null;
  state.touchedVerse = null;
  if (!state.project) return;
  if (verse || touched) toast('Sending the last changes to GitHub…', 20000);
  if (verse) { try { await invoke('github_commit_verse', { pareId: verse }); } catch (_) {} }
  if (touched) { try { await invoke('chapter_patch_commit', { pareId: touched }); } catch (_) {} }
  if (window.maybeAutoCloudBackup) { try { await window.maybeAutoCloudBackup('close'); } catch (_) {} }
}

// ---- Close project ----
$('btnCloseProject').onclick = () => guarded(async () => {
  $('moreModal').classList.add('hidden');
  await leaveProject();
  await invoke('close_project');
  const name = state.project ? state.project.name : '';
  state.project = null;
  state.verse = null;
  state.editing = false;
  state.editing2 = false;
  state.pairs = [];
  ['Work', 'Dig', 'Chapter', 'Notes'].forEach(p => $('tab' + p).classList.add('hidden'));
  $('dock').classList.add('hidden');
  $('detailsDock').classList.add('hidden');
  $('emptyState').classList.remove('hidden');
  $('navMain').textContent = '';
  $('navProj').textContent = '';
  await loadRecent();
  toast(name ? `Closed ${name}` : 'Project closed');
});

// Opening another file first sends what is still waiting.
{
  const pick = openFilePicker;
  const wrapped = () => { leaveProject().then(pick); };
  $('btnOpen').onclick = () => { $('moreModal').classList.add('hidden'); wrapped(); };
  $('btnOpenHero').onclick = wrapped;
}

// ---- Recent projects ----
$('btnRecent').onclick = () => guarded(async () => {
  $('moreModal').classList.add('hidden');
  const list = await invoke('list_recent_projects');
  const box = $('recentModalList');
  box.innerHTML = '';
  if (!list.length) box.textContent = 'No projects kept on this phone yet.';
  for (const p of list) {
    const file = p.split(/[\\/]/).pop();
    const dir = p.replace(/[\\/][^\\/]*$/, '');
    const current = state.project && state.project.path === p;
    const b = document.createElement('button');
    b.className = 'patch-chap' + (current ? ' on' : '');
    b.style.textAlign = 'left';
    b.style.width = '100%';
    const l1 = document.createElement('div');
    l1.textContent = file + (current ? '  (open now)' : '');
    const l2 = document.createElement('div');
    l2.className = 'edit-note';
    l2.textContent = dir;
    b.append(l1, l2);
    b.onclick = () => guarded(async () => {
      $('recentModal').classList.add('hidden');
      if (current) return;
      await leaveProject();
      const s = await invoke('open_project_file', { sourcePath: p, inPlace: true });
      await onProjectLoaded(s);
    });
    box.appendChild(b);
  }
  $('recentModal').classList.remove('hidden');
});
$('btnCloseRecent').onclick = () => $('recentModal').classList.add('hidden');

// ---- Export ----
const exp = { fmt: 'usfm', all: true, books: new Set() };

function expDraw() {
  $('expFmtUsfm').classList.toggle('on', exp.fmt === 'usfm');
  $('expFmtTw').classList.toggle('on', exp.fmt === 'theword');
  $('expAll').classList.toggle('on', exp.all);
  $('expSome').classList.toggle('on', !exp.all);
  $('expBooksBox').classList.toggle('hidden', exp.all);
  const box = $('expBooks');
  box.innerHTML = '';
  for (const b of state.project.books) {
    const t = document.createElement('button');
    t.className = 'patch-chap' + (exp.books.has(b.book_id) ? ' on' : '');
    t.textContent = b.name;
    t.onclick = () => { exp.books.has(b.book_id) ? exp.books.delete(b.book_id) : exp.books.add(b.book_id); expDraw(); };
    box.appendChild(t);
  }
  $('expNote').textContent = exp.fmt === 'usfm'
    ? 'USFM: a zip with one file per book.'
    : 'theWord: a module file (.ont / .ot / .nt). Books you did not choose stay empty in it.';
  $('btnExportGo').disabled = !exp.all && !exp.books.size;
}

$('btnExportUsfm').onclick = () => {
  if (!state.project) { toast('Open a project first'); return; }
  $('moreModal').classList.add('hidden');
  exp.books = new Set();
  exp.all = true;
  $('exportModal').classList.remove('hidden');
  expDraw();
};
$('btnCloseExport').onclick = () => $('exportModal').classList.add('hidden');
$('expFmtUsfm').onclick = () => { exp.fmt = 'usfm'; expDraw(); };
$('expFmtTw').onclick = () => { exp.fmt = 'theword'; expDraw(); };
$('expAll').onclick = () => { exp.all = true; expDraw(); };
$('expSome').onclick = () => { exp.all = false; if (!exp.books.size && state.verse) exp.books.add(state.curBook); expDraw(); };
$('expBooksAll').onclick = () => { state.project.books.forEach(b => exp.books.add(b.book_id)); expDraw(); };
$('expBooksNone').onclick = () => { exp.books.clear(); expDraw(); };
$('btnExportGo').onclick = () => guarded(async () => {
  toast('Building the export…', 60000);
  const books = exp.all ? [] : [...exp.books];
  const [path, name] = await invoke('export_project', { format: exp.fmt, books });
  $('exportModal').classList.add('hidden');
  saveToDevice(path, name, exp.fmt === 'usfm' ? 'USFM' : 'theWord');
});
