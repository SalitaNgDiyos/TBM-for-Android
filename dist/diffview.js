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

// prev: the result of import_preview. onApply runs when the user accepts.
function showDiffPreview(prev, onApply) {
  diffv.prev = prev;
  diffv.onApply = onApply;
  diffv.shown = 30;
  $('diffList').innerHTML = '';
  if (!prev.changed) {
    $('diffSummary').textContent = `No verse text would change (${prev.applied} verse${prev.applied === 1 ? '' : 's'} checked).`;
  } else {
    $('diffSummary').textContent = `${prev.changed} verse${prev.changed === 1 ? '' : 's'} would change out of ${prev.applied} placed.` +
      (prev.total > prev.shown ? ` The first ${prev.shown} can be looked through here.` : '');
  }
  $('diffBooks').textContent = prev.books.length ? prev.books.map(b => `${b[0]}: ${b[1]}`).join('  \u00b7  ') : '';
  $('btnDiffApply').textContent = prev.changed ? 'Apply these changes' : 'Apply anyway';
  renderDiffItems();
  $('diffModal').classList.remove('hidden');
}

$('btnDiffMore').onclick = () => { diffv.shown += 50; renderDiffItems(); };
$('btnCloseDiff').onclick = () => $('diffModal').classList.add('hidden');
$('btnDiffApply').onclick = () => {
  $('diffModal').classList.add('hidden');
  if (diffv.onApply) guarded(diffv.onApply);
};
