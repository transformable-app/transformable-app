function migrateBackups(state) {
  state.serverBackups ??= {};
  if (state.serverBackup?.owner) {
    const backup = state.serverBackup;
    if (!Object.hasOwn(state.serverBackups, backup.owner)) {
      state.serverBackups = { ...state.serverBackups, [backup.owner]: {
        ...backup, companyName: backup.companyName || state.accounts[backup.owner]?.companyName || ''
      } };
    }
    state.activeBackupOwner ??= backup.owner;
    delete state.serverBackup;
  }
}

function backupTitle(backup) {
  if (backup.companyName) return backup.companyName;
  // Older backups did not store a company name. A new sign-in fills it in.
  try {
    const [origin, id] = JSON.parse(backup.owner);
    return `Account ${id} · ${new URL(origin).host}`;
  } catch { return `Account ${backup.owner}`; }
}

function backupList(state) {
  return Object.values(state.serverBackups || {}).map(backup => ({
    owner: backup.owner, companyName: backupTitle(backup), servers: backup.servers
  }));
}

module.exports = { migrateBackups, backupTitle, backupList };
