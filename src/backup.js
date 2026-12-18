// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//
// Backup and restore of the open project (the desktop's project backup):
// a zip with the project file and a small backup.ini.

function fmtSize(n) {
  return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
}

async function drawBackups() {
  const box = $('bkList');
  box.innerHTML = '';
  const list = await invoke('backup_list');
  if (!list.length) { box.textContent = 'No backups of this project were found on this phone.'; return; }
  for (const b of list) {
    const row = document.createElement('button');
    row.className = 'patch-chap';
    row.style.textAlign = 'left';
    row.style.width = '100%';
    const l1 = document.createElement('div');
    l1.textContent = `${b.created || '?'}  \u00b7  ${b.kind}` + (b.note ? `  \u00b7  ${b.note}` : '');
    const l2 = document.createElement('div');
    l2.className = 'edit-note';
    l2.textContent = `${b.associated} associated verse${b.associated === 1 ? '' : 's'}  \u00b7  ${fmtSize(b.size)}`;
    row.append(l1, l2);
    row.onclick = () => guarded(() => restoreFrom(b.path, `${b.created} (${b.kind})`));
    box.appendChild(row);
  }
}

async function restoreFrom(path, label) {
  const name = state.project ? state.project.name : 'this project';
  const yes = await ask('Restore project',
    `Replace ${name} with the backup of ${label}?\n\nThe project as it is now is kept first as a "before-restore" copy, so you can come back to it from this list.`,
    [['no', 'Cancel'], ['yes', 'Restore', true]]);
  if (yes !== 'yes') return;
  await leaveProject();
  toast('Restoring\u2026', 60000);
  const s = await invoke('backup_restore', { path });
  $('backupModal').classList.add('hidden');
  await onProjectLoaded(s);
  toast(`Restored ${label}`, 5000);
}

$('btnBackup').onclick = () => guarded(async () => {
  if (!state.project) { toast('Open a project first'); return; }
  $('moreModal').classList.add('hidden');
  $('bkDone').textContent = '';
  $('bkNote').value = '';
  $('backupModal').classList.remove('hidden');
  await drawBackups();
});
$('btnCloseBackup').onclick = () => $('backupModal').classList.add('hidden');

$('btnBackupNow').onclick = () => guarded(async () => {
  const btn = $('btnBackupNow');
  btn.disabled = true;
  $('bkDone').textContent = 'Backing up\u2026';
  try {
    const b = await invoke('backup_create', { note: $('bkNote').value });
    $('bkDone').textContent = `Backup made: ${b.file_name} (${b.associated} associated verses, ${fmtSize(b.size)}).`;
    $('bkNote').value = '';
    await drawBackups();
    if (window.TbmFiles) saveToDevice(b.path, b.file_name, 'Backup');
  } finally { btn.disabled = false; }
});

$('btnBackupOther').onclick = () => guarded(async () => {
  let files;
  try { files = await pickBibleFiles(); } catch (e) { toast(String(e), 5000); return; }
  if (!files.length) return;
  const path = files[0][1];
  let info;
  try { info = await invoke('backup_inspect', { path }); }
  catch (e) { toast(String(e), 6000); return; }
  await restoreFrom(path, `${info.created || files[0][0]}` + (info.project_name ? ` of ${info.project_name}` : ''));
});

// ---- Maintenance (the desktop's File -> Maintenance) ----
$('btnCompact').onclick = () => guarded(async () => {
  if (!state.project) { toast('Open a project first'); return; }
  $('moreModal').classList.add('hidden');
  const yes = await ask('Compact project',
    'Compacting rewrites the project file so it takes less room. It can take a little while on a large project. A copy is kept first.\n\nGo on?',
    [['no', 'Cancel'], ['yes', 'Compact', true]]);
  if (yes !== 'yes') return;
  await leaveProject();
  toast('Compacting\u2026', 120000);
  const r = await invoke('maint_compact');
  toast(`Compacted: ${fmtSize(r.before)} \u2192 ${fmtSize(r.after)}`, 6000);
});

$('btnRebuildMem').onclick = () => guarded(async () => {
  if (!state.project) { toast('Open a project first'); return; }
  $('moreModal').classList.add('hidden');
  toast('Updating Assoc./Translation Memory\u2026', 120000);
  const n = await invoke('maint_rebuild_memory');
  if (window.memShow) guarded(window.memShow);
  toast(`Assoc./Translation Memory updated: ${n} link${n === 1 ? '' : 's'} read. The PC updates its own when it opens this project.`, 7000);
});
