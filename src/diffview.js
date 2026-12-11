// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//
// Preview of a text change before it is saved (the PC's "what words are about
// to be replaced" view). It reuses the change-log word diff of tools.js.

const diffv = { prev: null, shown: 0, onApply: null };

function renderDiffItems() {
  const box = $('diffList');
  const p = diffv.prev;
  const end = Math.min(diffv.shown, p.items.length);
  for (let i = box.querySelectorAll('.diff-item').length; i < end; i++) {
    const it = p.items[i];
    const wrap = document.createElement('div');
    wrap.className = 'diff-item';
    const h = document.createElement('b');
    h.textContent = it.label;
    wrap.appendChild(h);
    const [o, n] = computeLogDiff(it.before, it.after);
    wrap.appendChild(diffSideEl(o, false));
    wrap.appendChild(diffSideEl(n, true));
    box.appendChild(wrap);
  }
  $('btnDiffMore').classList.toggle('hidden', end >= p.items.length);
}

// ---- verse alignment of the file with the project's layout ----
const alignv = { al: null, report: '', shown: 0, file: '' };
const fmtN = n => Number(n).toLocaleString('en-US');

function renderAlignItems() {
  const box = $('alignList');
  const items = alignv.al.items;
  const end = Math.min(alignv.shown, items.length);
  for (let i = box.children.length; i < end; i++) {
    const d = document.createElement('div');
    d.className = 'k-' + items[i].kind;
    d.textContent = items[i].text;
    box.appendChild(d);
  }
  const more = alignv.al.items_total - end;
  $('btnAlignMore').classList.toggle('hidden', end >= items.length);
  $('btnAlignMore').textContent = `Show more (${fmtN(more)} left)`;
}

// Fills the alignment part of the preview; returns true when it is perfect.
function showAlignment(al, report, file) {
  alignv.al = al; alignv.report = report || ''; alignv.shown = 60; alignv.file = file || '';
  const box = $('alignBox');
  if (!al) { box.classList.add('hidden'); $('alignAck').checked = true; return true; }
  box.classList.remove('hidden');
  const head = $('alignHead');
  $('alignList').innerHTML = '';
  $('alignBooks').innerHTML = '';
  if (al.perfect) {
    head.className = 'align-head ok';
    head.textContent = `\u2713 Perfectly aligned: every verse of the file has its place in the ${al.layout} layout of this project (${fmtN(al.matched)} of ${fmtN(al.checked)} verses).`;
    $('alignStats').textContent = '';
    $('alignNote').textContent = al.note || '';
    for (const id of ['alignList', 'btnAlignCopy', 'btnAlignSave', 'alignAckRow', 'btnAlignMore']) $(id).classList.add('hidden');
    $('alignAck').checked = true;
    return true;
  }
  head.className = 'align-head warn';
  head.textContent = `\u26A0 The verses of this file do not line up with the ${al.layout} layout of this project.`;
  $('alignStats').textContent = `${fmtN(al.matched)} of ${fmtN(al.checked)} project verses filled \u00b7 ${fmtN(al.missing)} project verses not filled \u00b7 ${fmtN(al.extra)} verses of the file with no place.`;
  $('alignNote').textContent = al.note || '';
  for (const b of al.books) {
    if (!b.missing && !b.extra && !b.note) continue;
    const r = document.createElement('div');
    const a = document.createElement('span'); a.textContent = b.name;
    const c = document.createElement('span');
    c.textContent = b.note ? b.note : `${fmtN(b.missing)} not filled, ${fmtN(b.extra)} no place`;
    r.append(a, c);
    $('alignBooks').appendChild(r);
  }
  for (const id of ['alignList', 'btnAlignCopy', 'btnAlignSave', 'alignAckRow']) $(id).classList.remove('hidden');
  $('alignAck').checked = false;
  renderAlignItems();
  return false;
}

function alignGate() {
  const ok = $('alignAck').checked || $('alignBox').classList.contains('hidden');
  $('btnDiffApply').disabled = !ok;
}
$('alignAck').onchange = alignGate;
$('btnAlignMore').onclick = () => { alignv.shown += 200; renderAlignItems(); };
$('btnAlignCopy').onclick = async () => {
  try { await navigator.clipboard.writeText(alignv.report); toast('The list is copied'); }
  catch (_) { toast('Could not copy the list'); }
};
$('btnAlignSave').onclick = () => guarded(async () => {
  const d = new Date(), z = n => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}`;
  const base = (alignv.file || 'text').replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N} ._-]/gu, '_');
  const name = `${base}_alignment_${stamp}.txt`;
  const path = await invoke('stage_text_file', { fileName: name, text: alignv.report });
  if (window.TbmFiles && window.TbmFiles.saveAs) window.TbmFiles.saveAs(path, name);
  else toast('Saved as ' + name);
});

// prev: the result of import_preview. onApply runs when the user accepts.
function showDiffPreview(prev, onApply) {
  diffv.prev = prev;
  diffv.onApply = onApply;
  diffv.shown = 30;
  $('diffList').innerHTML = '';
  $('diffList').classList.remove('hidden');
  showAlignment(prev.alignment, prev.report, prev.file);
  if (!prev.changed) {
    $('diffSummary').textContent = `No verse text would change (${prev.applied} verse${prev.applied === 1 ? '' : 's'} checked).`;
  } else {
    $('diffSummary').textContent = `${prev.changed} verse${prev.changed === 1 ? '' : 's'} would change out of ${prev.applied} placed.` +
      (prev.total > prev.shown ? ` The first ${prev.shown} can be looked through here.` : '');
  }
  $('diffBooks').textContent = prev.books.length ? prev.books.map(b => `${b[0]}: ${b[1]}`).join('  \u00b7  ') : '';
  $('btnDiffApply').textContent = prev.changed ? 'Apply these changes' : 'Apply anyway';
  renderDiffItems();
  alignGate();
  $('diffModal').classList.remove('hidden');
}

// The alignment check alone (New project): resolves true to load the text.
function confirmAlignment(al, report, file) {
  return new Promise(resolve => {
    diffv.prev = { items: [] };
    $('diffList').innerHTML = '';
    $('diffList').classList.add('hidden');
    $('diffBooks').textContent = '';
    $('btnDiffMore').classList.add('hidden');
    $('diffSummary').textContent = `Before loading ${file}:`;
    showAlignment(al, report, file);
    $('btnDiffApply').textContent = 'Load this text';
    alignGate();
    diffv.onApply = async () => resolve(true);
    diffv.onBack = () => resolve(false);
    $('diffModal').classList.remove('hidden');
  });
}

$('btnDiffMore').onclick = () => { diffv.shown += 50; renderDiffItems(); };
$('btnCloseDiff').onclick = () => {
  $('diffModal').classList.add('hidden');
  const b = diffv.onBack; diffv.onBack = null;
  if (b) b();
};
$('btnDiffApply').onclick = () => {
  $('diffModal').classList.add('hidden');
  diffv.onBack = null;
  if (diffv.onApply) guarded(diffv.onApply);
};
