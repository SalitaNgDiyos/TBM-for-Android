// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//
// Create a new project (port of the desktop's New project wizard): scenario,
// name, scope, tokenizer version and the texts, in one screen.

const np = { scenario: 'association', scope: 'NT', texts: { source: null, work: null, ref1: null, ref2: null } };
const NP_SLOTS = [
  ['source', 'Source text'],
  ['work', 'Work text'],
  ['ref1', 'Reference text 1'],
  ['ref2', 'Reference text 2'],
];
const NP_NOTES = {
  association: 'Use this when you already have a source text and a translated work text. You link source words to work-text words, so both texts are needed.',
  translation: 'Use this when the work text will be written in the app. Only the source text is needed now; the work text can start empty. The verse statuses are Awaiting translation, Translating, Ready for review, Has pending issues and Reviewed.',
};

function npFileName() {
  const n = $('npName').value.replace(/[^\p{L}\p{N} ._-]/gu, ' ').split(/\s+/).filter(Boolean).join(' ').replace(/^\.+|\.+$/g, '').trim();
  return n ? n + '.tbm' : '';
}

function npProblem() {
  if (!$('npName').value.trim()) return 'Please choose a name for your project';
  if (!npFileName()) return 'The project name needs some letters or digits.';
  if (!np.texts.source) return 'Please choose a source Bible text';
  if (np.scenario === 'association' && !np.texts.work) return 'Please choose a work Bible text for an association project';
  return '';
}

function npDraw() {
  $('npAssoc').classList.toggle('on', np.scenario === 'association');
  $('npTrans').classList.toggle('on', np.scenario === 'translation');
  $('npScenarioNote').textContent = NP_NOTES[np.scenario];
  for (const s of ['OT', 'NT', 'ONT']) $('np' + s).classList.toggle('on', np.scope === s);
  $('npVers').disabled = np.scope === 'NT';
  const f = npFileName();
  $('npFile').textContent = f ? `Kept on this phone as ${f}` : '';
  const box = $('npTexts');
  box.innerHTML = '';
  for (const [slot, label] of NP_SLOTS) {
    const need = slot === 'source' || (slot === 'work' && np.scenario === 'association');
    const row = document.createElement('div');
    row.className = 'edit-actions';
    row.style.justifyContent = 'space-between';
    row.style.alignItems = 'center';
    const l = document.createElement('span');
    const chosen = np.texts[slot];
    l.textContent = `${label}${need ? ' (required)' : ' (optional)'}: ` + (chosen ? chosen.name : 'none');
    l.style.fontSize = '13px';
    const b = document.createElement('button');
    b.className = 'small-btn';
    b.textContent = chosen ? 'Change' : 'Choose…';
    b.onclick = () => guarded(async () => {
      const files = await pickBibleFiles();
      if (!files.length) return;
      np.texts[slot] = { name: files[0][0], files };
      npDraw();
    });
    row.append(l, b);
    box.appendChild(row);
  }
  const p = npProblem();
  $('npReview').textContent = p ? `Cannot finish yet: ${p}` : 'Ready to create the project.';
  $('btnNpCreate').disabled = !!p;
}

function npStartWith(source) {
  $('btnNewProject').onclick();
  np.texts.source = source;
  npDraw();
}

$('btnNewProject').onclick = () => {
  $('moreModal').classList.add('hidden');
  np.scenario = 'association';
  np.scope = 'NT';
  np.texts = { source: null, work: null, ref1: null, ref2: null };
  $('npName').value = 'New association project';
  $('npTok').value = '2';
  $('npVers').value = 'kjv';
  npDraw();
  $('newProjModal').classList.remove('hidden');
};
$('btnCloseNewProj').onclick = $('btnNpCancel').onclick = () => $('newProjModal').classList.add('hidden');
$('npAssoc').onclick = () => {
  if ($('npName').value === 'New translation project') $('npName').value = 'New association project';
  np.scenario = 'association'; npDraw();
};
$('npTrans').onclick = () => {
  if ($('npName').value === 'New association project') $('npName').value = 'New translation project';
  np.scenario = 'translation'; npDraw();
};
for (const s of ['OT', 'NT', 'ONT']) $('np' + s).onclick = () => { np.scope = s; npDraw(); };
$('npVers').onchange = npDraw;
$('npName').oninput = npDraw;

$('btnNpCreate').onclick = () => guarded(async () => {
  const problem = npProblem();
  if (problem) { toast(problem, 5000); return; }
  $('btnNpCreate').disabled = true;
  try {
    await leaveProject();
    toast('Creating the project…', 60000);
    const folder = window.TbmFiles && window.TbmFiles.defaultProjectsDir ? window.TbmFiles.defaultProjectsDir() : '';
    const s = await invoke('create_project', {
      name: $('npName').value.trim(), scenario: np.scenario, scope: np.scope, tokenizer: Number($('npTok').value),
      versification: np.scope === 'NT' ? 'kjv' : $('npVers').value,
      folder: folder || null,
    });
    $('newProjModal').classList.add('hidden');
    await onProjectLoaded(s);
    let last = s;
    for (const [slot, label] of NP_SLOTS) {
      const t = np.texts[slot];
      if (!t) continue;
      toast(`Loading the ${label.toLowerCase()}…`, 120000);
      try {
        const sum = await importRead(t.files);
        const chk = await invoke('import_alignment', { kind: 'whole', refs: [] });
        if (chk.alignment.perfect) {
          toast(`${label}: perfectly aligned with the ${chk.alignment.layout} layout (${fmtN(chk.alignment.matched)} verses).`, 4000);
        } else {
          $('toast').classList.add('hidden');
          if (!(await confirmAlignment(chk.alignment, chk.report, t.name))) {
            toast(`The ${label.toLowerCase()} was not loaded. Add it later in Menu → Texts & books.`, 6000);
            continue;
          }
          toast(`Loading the ${label.toLowerCase()}…`, 120000);
        }
        const res = await invoke('import_apply', {
          slot, kind: 'whole', refs: [], keep: false, rules: sum.rules.map(r => !!r.on), wholeBible: false, pareId: '',
        });
        last = res.summary;
      } catch (e) {
        toast(`The ${label.toLowerCase()} was not loaded: ${e}. The project is created; add it in Menu → Texts & books.`, 9000);
        await new Promise(r => setTimeout(r, 1500));
      }
    }
    if (last !== s) await onProjectLoaded(last);
    toast(`Created ${$('npName').value.trim()}`, 5000);
  } finally {
    $('btnNpCreate').disabled = false;
  }
});
