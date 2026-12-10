// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//
// Unlimited Undo and Redo in Work Text edit mode (the desktop's per-verse,
// per-Work-Text edit history): the steps are kept for each verse and Work
// Text while the project is open, also after Save, Cancel, another verse and
// coming back. A step is recorded after a short pause in typing.

const EU = {
  hist: new Map(), // "pare_id|work number" -> { s: [texts], i: current index }
  panels: {
    a: { ta: 'txtWorkEdit', undo: 'btnUndoEdit', redo: 'btnRedoEdit', timer: null },
    b: { ta: 'txtWork2Edit', undo: 'btnUndoEdit2', redo: 'btnRedoEdit2', timer: null },
  },
};

function euKey(panel) {
  const v = state.verse;
  if (!v) return '';
  const w = Number(v.active_work) === 2 ? 2 : 1;
  return `${v.pare_id}|${panel === 'a' ? w : 3 - w}`;
}

// Makes `text` the current step (anything that could be redone is dropped, as typing does).
function euSync(key, text) {
  let b = EU.hist.get(key);
  if (!b) { b = { s: [text], i: 0 }; EU.hist.set(key, b); return b; }
  if (b.s[b.i] !== text) { b.s.splice(b.i + 1); b.s.push(text); b.i = b.s.length - 1; }
  return b;
}

function euButtons(panel) {
  const p = EU.panels[panel];
  const b = EU.hist.get(euKey(panel));
  $(p.undo).disabled = !b || b.i <= 0;
  $(p.redo).disabled = !b || b.i >= b.s.length - 1;
}

// An edit box is opened or refilled with the verse's text.
function editUndoOpen(panel) {
  const p = EU.panels[panel];
  clearTimeout(p.timer);
  euSync(euKey(panel), $(p.ta).value);
  euButtons(panel);
}

// The text was saved (or is about to be): it is a step of its own.
function editUndoRecord(panel) {
  const p = EU.panels[panel];
  clearTimeout(p.timer);
  euSync(euKey(panel), $(p.ta).value);
  euButtons(panel);
}

function editUndoReset() { EU.hist.clear(); for (const k of ['a', 'b']) { clearTimeout(EU.panels[k].timer); euButtons(k); } }

function euStep(panel, delta) {
  const p = EU.panels[panel];
  const ta = $(p.ta);
  clearTimeout(p.timer);
  const b = euSync(euKey(panel), ta.value);
  const to = b.i + delta;
  if (to < 0 || to >= b.s.length) return;
  b.i = to;
  ta.value = b.s[to];
  ta.focus();
  try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch (_) {}
  euButtons(panel);
}

for (const panel of ['a', 'b']) {
  const p = EU.panels[panel];
  $(p.ta).addEventListener('input', () => {
    clearTimeout(p.timer);
    p.timer = setTimeout(() => editUndoRecord(panel), 500);
    euButtons(panel);
  });
  $(p.ta).addEventListener('keydown', e => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); euStep(panel, -1); }
    else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); euStep(panel, 1); }
  });
  $(p.undo).onclick = () => euStep(panel, -1);
  $(p.redo).onclick = () => euStep(panel, 1);
}
