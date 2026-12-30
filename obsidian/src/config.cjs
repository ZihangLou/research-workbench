'use strict'

// Always merge into a fresh object. Only normalize the fields consumed by the host.
// An existing calendar, notebook integration or unknown key stays with the vault.
function readSettings(raw) {
  const saved = raw && typeof raw === 'object' && !Array.isArray(raw) ? JSON.parse(JSON.stringify(raw)) : {}
  const settings = {
    openOnStartup: true,
    restReminderMinutes: 45,
    researchWorkspaceUrl: '',
    researchWorkspaceLauncher: '',
    openWorkspaceEmbedded: true,
    allowWorkspaceRestart: false,
    manuscriptLibraryDir: '',
    manuscriptLibraryDirMac: '',
    ...saved,
  }
  if (!Array.isArray(settings.ddls)) settings.ddls = []
  if (!Array.isArray(settings.events)) settings.events = []
  if (!settings.manuscriptMeta || typeof settings.manuscriptMeta !== 'object') settings.manuscriptMeta = {}
  if (!settings.studyTimer || typeof settings.studyTimer !== 'object' || Array.isArray(settings.studyTimer)) {
    settings.studyTimer = {date:'', elapsedSeconds:0}
  }
  return settings
}

function makeWriter(saveData) {
  let pending = Promise.resolve()
  return async settings => {
    const snapshot = JSON.parse(JSON.stringify(settings))
    const write = () => saveData(snapshot)
    pending = pending.then(write, write)
    return pending
  }
}

module.exports = {readSettings, makeWriter}
