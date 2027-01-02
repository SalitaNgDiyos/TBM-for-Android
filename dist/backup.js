// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Bro. Ed
//
// Backup and restore of the open project (the desktop's project backup):
// a zip with the project file and a small backup.ini, plus Cloud Backup
// (GitHub Releases, Google Drive Apps Script, and Android system Save/Share).

const GDRIVE_APPS_SCRIPT = `// TBM for Android — Google Drive Backup Web App
// Deploy -> New deployment -> Web app (Execute as: Me, Who has access: Anyone)
const SECRET = ""; // Optional: set a secret here and in TBMA Cloud Backup settings

function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents || "{}");
    if (SECRET && req.secret !== SECRET) return out({ ok: false, error: "Invalid secret" });
    const folder = getOrCreateFolder(req.folder || "TBM Backups");
    if (req.action === "list") {
      const files = [];
      const it = folder.getFiles();
      while (it.hasNext()) {
        const f = it.next();
        const name = f.getName();
        if (!req.project || name.indexOf(req.project + "_backup_") === 0 || name.indexOf(req.project + "_autobackup_") === 0) {
          files.push({
            id: f.getId(),
            file_name: name,
            size: f.getSize(),
            created: Utilities.formatDate(f.getDateCreated(), "UTC", "yyyy-MM-dd HH:mm"),
            note: f.getDescription() || ""
          });
        }
      }
      return out({ ok: true, files: files });
    }
    if (req.action === "upload") {
      const bytes = Utilities.base64Decode(req.data_b64 || "");
      const blob = Utilities.newBlob(bytes, "application/zip", req.file_name);
      const file = folder.createFile(blob);
      if (req.note) file.setDescription(req.note);
      const keep = Number(req.keep || 0);
      if (keep > 0 && req.project) {
        const list = [];
        const it = folder.getFiles();
        while (it.hasNext()) {
          const f = it.next();
          const n = f.getName();
          if (n.indexOf(req.project + "_backup_") === 0 || n.indexOf(req.project + "_autobackup_") === 0) {
            list.push({ f: f, n: n, t: f.getDateCreated().getTime() });
          }
        }
        list.sort((a, b) => b.t - a.t || b.n.localeCompare(a.n));
        for (let i = keep; i < list.length; i++) list[i].f.setTrashed(true);
      }
      return out({
        ok: true,
        id: file.getId(),
        file_name: file.getName(),
        size: file.getSize(),
        created: Utilities.formatDate(file.getDateCreated(), "UTC", "yyyy-MM-dd HH:mm")
      });
    }
    if (req.action === "download") {
      const f = DriveApp.getFileById(req.id);
      return out({
        ok: true,
        file_name: f.getName(),
        data_b64: Utilities.base64Encode(f.getBlob().getBytes())
      });
    }
    return out({ ok: false, error: "Unknown action" });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  }
}

function getOrCreateFolder(name) {
  const it = DriveApp.getFoldersByName(name);
  return it.hasNext() ? it.next() : DriveApp.createFolder(name);
}

function out(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
`;

let cloudBackupStatus = null;
let lastAutoCloudBackupAt = 0;
let autoCloudBackupBusy = false;

function fmtSize(n) {
  return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
}

function updateCloudProviderBoxes() {
  const p = $('bkCloudProvider').value;
  $('bkCloudGithubBox').classList.toggle('hidden', p !== 'github');
  $('bkCloudGdriveBox').classList.toggle('hidden', p !== 'gdrive');
  $('bkCloudAutoBox').classList.toggle('hidden', p === 'none');
  $('bkCloudSection').classList.toggle('hidden', p === 'none');
  $('btnBackupCloudNow').disabled = p === 'none';
}

async function loadCloudBackupConfig() {
  try {
    const st = await invoke('cloud_backup_get_config');
    cloudBackupStatus = st;
    const cfg = st.config || {};
    $('bkCloudProvider').value = cfg.provider || 'none';
    $('bkCloudGhRepo').value = cfg.github_repo || '';
    $('bkCloudGhTag').value = cfg.github_tag || 'tbm-backups';
    $('bkCloudGdUrl').value = cfg.gdrive_url || '';
    $('bkCloudGdSecret').value = cfg.gdrive_secret || '';
    $('bkCloudGdFolder').value = cfg.gdrive_folder || 'TBM Backups';
    $('bkCloudKeep').value = typeof cfg.keep_count === 'number' ? cfg.keep_count : 5;
    $('bkCloudAutoClose').checked = !!cfg.auto_on_close;
    $('bkCloudAutoInterval').value = String(cfg.auto_interval_mins || 0);
    const repoHint = st.project_github_repo
      ? `Project repo: ${st.project_github_repo}`
      : 'No project GitHub repo set — enter OWNER/REPO above.';
    const tokHint = st.has_github_token
      ? 'GitHub token is saved.'
      : 'No GitHub token yet — save one in Menu → GitHub.';
    $('bkCloudGhHint').textContent = `${tokHint} ${repoHint}`;
    updateCloudProviderBoxes();
    return st;
  } catch (e) {
    cloudBackupStatus = null;
    return null;
  }
}

function readCloudConfigForm() {
  const keep = parseInt($('bkCloudKeep').value, 10);
  const mins = parseInt($('bkCloudAutoInterval').value, 10);
  return {
    provider: $('bkCloudProvider').value || 'none',
    github_repo: $('bkCloudGhRepo').value.trim(),
    github_tag: $('bkCloudGhTag').value.trim() || 'tbm-backups',
    gdrive_url: $('bkCloudGdUrl').value.trim(),
    gdrive_secret: $('bkCloudGdSecret').value.trim(),
    gdrive_folder: $('bkCloudGdFolder').value.trim() || 'TBM Backups',
    keep_count: Number.isFinite(keep) && keep >= 0 ? keep : 5,
    auto_on_close: !!$('bkCloudAutoClose').checked,
    auto_interval_mins: Number.isFinite(mins) && mins >= 0 ? mins : 0,
  };
}

async function drawCloudBackups() {
  const box = $('bkCloudList');
  const p = $('bkCloudProvider').value;
  if (p === 'none') {
    box.innerHTML = '';
    return;
  }
  box.textContent = 'Loading cloud backups…';
  try {
    const list = await invoke('cloud_backup_list');
    box.innerHTML = '';
    if (!list.length) {
      box.textContent = 'No cloud backups of this project yet.';
      return;
    }
    for (const b of list) {
      const row = document.createElement('button');
      row.className = 'patch-chap';
      row.style.textAlign = 'left';
      row.style.width = '100%';
      const l1 = document.createElement('div');
      const tag = b.provider === 'gdrive' ? 'Drive' : 'GitHub';
      l1.textContent = `${b.created || '?'}  ·  ${tag} (${b.kind})` + (b.note ? `  ·  ${b.note}` : '');
      const l2 = document.createElement('div');
      l2.className = 'edit-note';
      l2.textContent = `${b.file_name}  ·  ${fmtSize(b.size)}`;
      row.append(l1, l2);
      row.onclick = () => guarded(() => restoreFromCloud(b));
      box.appendChild(row);
    }
  } catch (e) {
    box.textContent = `Could not list cloud backups: ${String(e)}`;
  }
}

async function restoreFromCloud(item) {
  const name = state.project ? state.project.name : 'this project';
  const label = `${item.created || item.file_name} (${item.provider === 'gdrive' ? 'Google Drive' : 'GitHub'})`;
  const yes = await ask('Restore from Cloud',
    `Download and replace ${name} with the cloud backup of ${label}?\n\nThe project as it is now is kept first as a "before-restore" copy on this phone.`,
    [['no', 'Cancel'], ['yes', 'Download & Restore', true]]);
  if (yes !== 'yes') return;
  await leaveProject();
  toast('Downloading & restoring from cloud…', 120000);
  const s = await invoke('cloud_backup_restore', { provider: item.provider, id: item.id });
  $('backupModal').classList.add('hidden');
  await onProjectLoaded(s);
  toast(`Restored from cloud: ${label}`, 5000);
}

async function drawBackups() {
  const box = $('bkList');
  box.innerHTML = '';
  const list = await invoke('backup_list');
  if (!list.length) { box.textContent = 'No backups of this project were found on this phone.'; return; }
  for (const b of list) {
    const wrap = document.createElement('div');
    wrap.style.display = 'flex';
    wrap.style.gap = '6px';
    wrap.style.alignItems = 'stretch';

    const row = document.createElement('button');
    row.className = 'patch-chap';
    row.style.textAlign = 'left';
    row.style.flex = '1';
    const l1 = document.createElement('div');
    l1.textContent = `${b.created || '?'}  \u00b7  ${b.kind}` + (b.note ? `  \u00b7  ${b.note}` : '');
    const l2 = document.createElement('div');
    l2.className = 'edit-note';
    l2.textContent = `${b.associated} associated verse${b.associated === 1 ? '' : 's'}  \u00b7  ${fmtSize(b.size)}`;
    row.append(l1, l2);
    row.onclick = () => guarded(() => restoreFrom(b.path, `${b.created} (${b.kind})`));
    wrap.appendChild(row);

    if (window.TbmFiles) {
      const shareBtn = document.createElement('button');
      shareBtn.className = 'small-btn';
      shareBtn.type = 'button';
      shareBtn.textContent = 'Save/Cloud';
      shareBtn.title = 'Save to Drive, OneDrive, Dropbox, or device storage';
      shareBtn.onclick = (ev) => {
        ev.stopPropagation();
        saveToDevice(b.path, b.file_name, 'Backup');
      };
      wrap.appendChild(shareBtn);
    }

    box.appendChild(wrap);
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

$('bkCloudProvider').onchange = () => {
  updateCloudProviderBoxes();
};

$('btnSaveCloudCfg').onclick = () => guarded(async () => {
  const cfg = readCloudConfigForm();
  const st = await invoke('cloud_backup_save_config', { config: cfg });
  cloudBackupStatus = st;
  updateCloudProviderBoxes();
  toast('Cloud backup settings saved', 3000);
  if (cfg.provider !== 'none') await drawCloudBackups();
});

$('btnCopyGdriveScript').onclick = () => guarded(async () => {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(GDRIVE_APPS_SCRIPT);
    } else {
      const ta = document.createElement('textarea');
      ta.value = GDRIVE_APPS_SCRIPT;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast('Google Drive script copied — paste into script.google.com and deploy as a Web App.', 6000);
  } catch (e) {
    toast('Could not copy script: ' + String(e), 5000);
  }
});

$('btnRefreshCloudBk').onclick = () => guarded(() => drawCloudBackups());

$('btnBackup').onclick = () => guarded(async () => {
  if (!state.project) { toast('Open a project first'); return; }
  $('moreModal').classList.add('hidden');
  $('bkDone').textContent = '';
  $('bkNote').value = '';
  $('backupModal').classList.remove('hidden');
  await loadCloudBackupConfig();
  await drawBackups();
  if ($('bkCloudProvider').value !== 'none') {
    drawCloudBackups();
  }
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

$('btnBackupCloudNow').onclick = () => guarded(async () => {
  const cfg = readCloudConfigForm();
  if (cfg.provider === 'none') {
    $('bkCloudDetails').open = true;
    toast('Choose GitHub or Google Drive in Cloud backup settings first.', 4000);
    return;
  }
  const btn = $('btnBackupCloudNow');
  btn.disabled = true;
  $('bkDone').textContent = 'Creating & uploading cloud backup…';
  try {
    await invoke('cloud_backup_save_config', { config: cfg });
    const item = await invoke('cloud_backup_upload', { note: $('bkNote').value, automatic: false });
    lastAutoCloudBackupAt = Date.now();
    const where = item.provider === 'gdrive' ? 'Google Drive' : 'GitHub';
    $('bkDone').textContent = `Uploaded to ${where}: ${item.file_name} (${fmtSize(item.size)}).`;
    $('bkNote').value = '';
    await drawBackups();
    await drawCloudBackups();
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

// ---- Optional automatic cloud backup (on project close & interval) ----
window.maybeAutoCloudBackup = async function maybeAutoCloudBackup(reason) {
  if (!state.project || autoCloudBackupBusy) return;
  let st = cloudBackupStatus;
  if (!st) {
    try { st = await invoke('cloud_backup_get_config'); cloudBackupStatus = st; } catch (_) { return; }
  }
  const cfg = st && st.config;
  if (!cfg || cfg.provider === 'none') return;
  if (reason === 'close' && !cfg.auto_on_close) return;
  if (reason === 'interval') {
    const mins = Number(cfg.auto_interval_mins || 0);
    if (!mins) return;
    if (Date.now() - lastAutoCloudBackupAt < mins * 60 * 1000) return;
  }
  autoCloudBackupBusy = true;
  try {
    if (reason === 'close') toast('Auto-backing up project to cloud…', 30000);
    const item = await invoke('cloud_backup_upload', {
      note: reason === 'close' ? 'Auto backup on close' : 'Auto backup',
      automatic: true,
    });
    lastAutoCloudBackupAt = Date.now();
    const where = item.provider === 'gdrive' ? 'Google Drive' : 'GitHub';
    toast(`Cloud auto-backup saved to ${where}`, 3500);
  } catch (e) {
    toast(`Cloud auto-backup failed: ${String(e)}`, 5000);
  } finally {
    autoCloudBackupBusy = false;
  }
};

// Check once per minute for scheduled interval cloud auto-backups while a project is open.
setInterval(() => {
  if (!state.project) return;
  if (lastAutoCloudBackupAt === 0) {
    lastAutoCloudBackupAt = Date.now();
    return;
  }
  window.maybeAutoCloudBackup('interval');
}, 60 * 1000);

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
