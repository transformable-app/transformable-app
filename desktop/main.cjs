const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, MenuItem, safeStorage, session, shell } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { profileArgs, remoteList, remotePath, ssh, readRemote, remoteMetadata, transferFile, withTemp } = require('./transport.cjs');
const updates = require('./updates.cjs');
const { createManagedSSH } = require('./managed-ssh.cjs');
const { loadTopology } = require('./topology.cjs');
const { checkAppUpdate } = require('./app-update.cjs');
const { updateScripts, suggestedScript, library, sourceLimit, rebootScript, scriptPreflight } = require('./scripts.cjs');
const { checkScriptPreflight } = require('./script-preflight.cjs');
const { reboot } = require('./reboot.cjs');
const { chat, stopChat, listModels, defaultModel, normalizeModelBaseUrl } = require('./chat.cjs');
const { defaultSystemPrompt, normalizeSystemPrompt } = require('./model-prompts.cjs');
const { chatFileLimit, chatFileLimitLabel, fileReadResult } = require('./chat-files.cjs');
const { signInDashboard, clearDashboardCookies } = require('./dashboard.cjs');
const { startProcessMonitor } = require('./process-monitor.cjs');
const { detectLogs, readLog, readLogWithPassword, createLogRecorder } = require('./server-logs.cjs');
const { maxFileBytes, transferPassword, collectCredentials, encryptCredentials, decryptCredentials, mergeCredentials } = require('./credential-transfer.cjs');
const { migrateBackups, backupTitle, backupList } = require('./server-backups.cjs');
const { createRemoteControl, scriptVersion } = require('./remote-control.cjs');
const { createRemoteChat } = require('./remote-chat.cjs');
const { folderPath, childFolder, createLocalFolder, createRemoteFolder, deleteLocalFolder, deleteRemoteFolder,
  deletionEntries, deleteLocalEntry, deleteRemoteEntry, moveEntriesPlan, moveLocalEntry, moveRemoteEntry, transferDirectory } = require('./folders.cjs');
const { remoteArchivePlan, localArchivePlan, runRemoteArchive, runLocalArchive } = require('./archives.cjs');

// Keep the existing state directory when changing the displayed app name.
app.setPath('userData', app.getPath('userData'));
app.setName('transformable.app');

const defaultOrigin = 'https://api.transformable.app';
const dashboard = { url: 'https://transformable.app/dashboard', partition: 'persist:transformable-dashboard' };
const entry = path.resolve(__dirname, '../dist/index.html');
const terminals = new Map();
const pendingTerminalOutput = new Map();
const terminalChecks = new Map([
  ['failed-services', { name: 'Failed services', source: 'systemctl --failed --no-pager' }],
  ['recent-warnings', { name: 'Recent warnings', source: 'journalctl -b -p warning -n 100 --no-pager' }]
]);
const transfers = new Map();
const scriptReviews = new Map();
let managedSSH;
let window, state, storage, token, owner, inventory = new Map(), activeBatch;
// The API login is independent of the account selected for SSH operations.
let signedInOwner, signedInInventory = new Map();
let pendingRequests = 0;
let loginPending = false;
let disconnectPending = false;
let processMonitor;
let logRecorder;
let inventoryRefresh;
let restoreLogin;
let companyName = '';
let credentialTransferPending = false;
let remoteControl;
let remoteChat;
let remoteControlError = '';
let appUpdate = null;
const runningScriptTargets = new Map();
const remoteScriptTargets = new Set();
function remoteService() {
  if (!remoteControl) throw new Error(remoteControlError || 'Remote control is starting. Try again.');
  return remoteControl;
}
const publish = (type, data) => {
  if (window && !window.isDestroyed()) window.webContents.send('desktop:event', { type, ...data });
};
async function refreshAppUpdate() {
  try {
    const update = await checkAppUpdate(app.getVersion());
    if (update?.url === appUpdate?.url) return;
    appUpdate = update;
    publish('appUpdate', { update });
  } catch (error) {
    console.warn('App update check:', error.message);
  }
}
function save() {
  fs.writeFileSync(storage + '.tmp', JSON.stringify(state), { mode: 0o600 });
  fs.renameSync(storage + '.tmp', storage);
}
function modelSettings(serverId, scopeOwner = owner) {
  const item = serverId ? server(serverId, scopeOwner) : undefined;
  const profile = item ? (item.local ? state.local.servers[item.id].profile : account(scopeOwner).profiles[item.id]) : undefined;
  return { baseUrl: state.modelBaseUrl ?? '', defaultModelId: state.defaultModelId ?? '',
    systemPrompt: state.systemPrompt || defaultSystemPrompt, serverSystemPrompt: profile?.systemPrompt ?? '' };
}
function account(scopeOwner = owner) {
  if (!scopeOwner) throw new Error('Connect transformable.app to load your servers.');
  return state.accounts[scopeOwner] ??= { profiles: {}, runs: [] };
}
const isLocalId = id => String(id).startsWith('local:');
function localInventory() {
  return {
    servers: Object.values(state.local.servers).map(({ item }) => item),
    profiles: Object.fromEntries(Object.entries(state.local.servers).map(([id, { profile }]) => [id, publicProfile(profile)]))
  };
}
const fleetKey = (id, scopeOwner) => isLocalId(id) ? String(id) : JSON.stringify([scopeOwner, String(id)]);
function fleetInventory() {
  const groups = new Map(Object.values(state.serverBackups || {}).map(backup => [backup.owner, backup]));
  if (owner) groups.set(owner, { owner, companyName: state.serverBackups?.[owner]?.companyName, servers: [...inventory.values()] });
  if (token) groups.set(signedInOwner, { owner: signedInOwner, companyName, servers: [...signedInInventory.values()] });
  const result = { servers: [], profiles: {} };
  const add = (item, scopeOwner, group, profile) => {
    const key = fleetKey(item.id, scopeOwner);
    result.servers.push({ ...item, id: key, serverId: item.id, owner: scopeOwner, group });
    if (profile) result.profiles[key] = publicProfile(profile);
  };
  for (const { item, profile } of Object.values(state.local.servers || {})) add(item, '', 'Local', profile);
  for (const backup of groups.values()) {
    for (const item of backup.servers) add(item, backup.owner, backupTitle(backup), state.accounts[backup.owner]?.profiles[item.id]);
  }
  return result;
}
function remoteCatalog() {
  const fleet = fleetInventory();
  const servers = fleet.servers.map(item => {
    let configured = true;
    try { connection(item.serverId, item.owner); } catch { configured = false; }
    return { key: item.id, serverId: item.serverId, owner: item.owner || '', title: item.title,
      group: item.group, configured };
  });
  const scopes = new Map(servers.map(item => [item.owner, item.group]));
  const available = [];
  for (const [scopeOwner, group] of scopes) {
    for (const script of scripts(Boolean(scopeOwner), scopeOwner)) {
      if (script.kind !== 'saved' && script.id !== updateScripts.preflight.id && script.id !== updateScripts.upgrade.id) continue;
      available.push({ key: JSON.stringify([scopeOwner, script.id]), id: script.id,
        owner: scopeOwner, group, name: script.name, source: script.source, version: scriptVersion(script) });
    }
  }
  return { servers, scripts: available };
}
function runHistory() {
  const history = new Map();
  for (const [scopeOwner, scope] of [['', state.local], ...Object.entries(state.accounts || {})]) {
    for (const run of scope.runs || []) {
      const rows = run.rows.map(row => ({ ...row, owner: scopeOwner, key: fleetKey(row.id, scopeOwner) }));
      const previous = history.get(run.id);
      history.set(run.id, { ...run, rows: [...(previous?.rows || []), ...rows] });
    }
  }
  return [...history.values()].sort((a, b) => b.started - a.started);
}
function scripts(includeAccount = Boolean(owner), scopeOwner = owner) {
  return library(state.scripts, includeAccount ? account(scopeOwner).scripts : undefined, state.deletedScripts);
}
function scriptList() {
  return scripts().map(script => {
    const plan = scriptPreflight(script);
    const preflight = plan && { mode: plan.mode, description: plan.description, defaultEnabled: plan.defaultEnabled };
    return { ...script, preflight };
  });
}
function retainScript(script, scope) {
  scope.scripts ??= {};
  if (Object.hasOwn(scope.scripts, script.id)) return;
  writeScript(script, scope);
}
function writeScript(script, scope) {
  scope.scripts ??= {};
  const previous = scope.scripts[script.id];
  scope.scripts[script.id] = script;
  try { save(); }
  catch (error) {
    if (previous) scope.scripts[script.id] = previous;
    else delete scope.scripts[script.id];
    throw error;
  }
  publish('scripts', { scripts: scriptList() });
}
function findScript(id, includeAccount, scopeOwner = owner) {
  const script = scripts(includeAccount, scopeOwner).find(item => item.id === id);
  if (!script) throw new Error('Script is no longer available.');
  return script;
}
function editScript(current, name, source, includeAccount, scopeOwner = owner) {
  if (findScript(current.id, includeAccount, scopeOwner) !== current) {
    throw new Error('The script changed during review. Open the latest version and try again.');
  }
  const next = suggestedScript(name, source);
  if (current.kind === 'update') {
    retainScript(next, state);
    return next;
  }
  const scope = includeAccount && Object.hasOwn(account(scopeOwner).scripts || {}, current.id) ? account(scopeOwner) : state;
  // A library entry can exist in both scopes, so preserve its account ownership.
  const updated = { ...next, id: current.id, revision: randomUUID() };
  writeScript(updated, scope);
  return updated;
}
function apiOrigin(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Enter a self-hosted API host.');
  const host = value.trim();
  const url = URL.parse(/^[a-z][a-z\d+.-]*:\/\//i.test(host) ? host : 'https://' + host);
  const loopback = url && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!url || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Enter an HTTPS API host with no path, query, or credentials. Localhost may use HTTP.');
  }
  return url.origin;
}
async function api(endpoint, payload, bearer, origin) {
  const response = await fetch(origin + endpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}) },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw Object.assign(new Error('Transformable API returned ' + response.status), { status: response.status });
  return response.json();
}
async function apiGet(endpoint, bearer, origin) {
  const response = await fetch(origin + endpoint, {
    method: 'GET', redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: { Accept: 'application/json', Authorization: 'Bearer ' + bearer }
  });
  if (!response.ok) throw Object.assign(new Error('Transformable API returned ' + response.status), { status: response.status });
  return response.json();
}
function secureStorageAvailable() {
  return safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()));
}
function publicProfile({ encryptedSudoPassword, ...profile }) {
  return { ...profile, hasSudoPassword: Boolean(encryptedSudoPassword) };
}
function sameConnection(before, after) {
  return Boolean(before && ['host', 'user', 'port', 'inventoryAddress'].every(key => before[key] === after[key]));
}
function withSudoPassword(profile, previous, password, remove) {
  if (password !== undefined && (typeof password !== 'string' || /[\x00-\x1f\x7f]/.test(password) ||
      Buffer.byteLength(password) > 1024)) throw new Error('Enter a sudo password up to 1024 bytes without control characters.');
  if (remove === 'on' && password) throw new Error('Clear the password field to remove the saved password.');
  if (password) {
    if (!secureStorageAvailable()) throw new Error('Secure storage is unavailable on this device.');
    profile.encryptedSudoPassword = safeStorage.encryptString(password).toString('base64');
  } else if (remove !== 'on' && sameConnection(previous, profile) && previous.encryptedSudoPassword) {
    profile.encryptedSudoPassword = previous.encryptedSudoPassword;
  }
  return profile;
}
function savedSudoPassword(profile) {
  if (!profile.encryptedSudoPassword) throw new Error('Save a sudo password in this server’s SSH settings and try again.');
  if (!secureStorageAvailable()) throw new Error('Secure storage is unavailable on this device.');
  try { return safeStorage.decryptString(Buffer.from(profile.encryptedSudoPassword, 'base64')); }
  catch { throw new Error('The saved sudo password could not be read. Save it again in the server settings.'); }
}
function rememberedLoginPath() {
  return path.join(app.getPath('userData'), 'remembered-login');
}
function forgetLogin() {
  fs.rmSync(rememberedLoginPath(), { force: true });
}
function rememberLogin(origin, accountOwner, accessToken) {
  if (!secureStorageAvailable()) return 'Signed in for this session. Secure storage is unavailable on this device.';
  const file = rememberedLoginPath();
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    const encrypted = safeStorage.encryptString(JSON.stringify({ origin, owner: accountOwner, token: accessToken }));
    fs.writeFileSync(temp, encrypted, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
  } catch {
    try { fs.rmSync(temp, { force: true }); } catch {}
    return 'Signed in for this session. The app could not save your login.';
  }
}
async function restoreRememberedLogin() {
  let saved;
  try {
    const encrypted = fs.readFileSync(rememberedLoginPath());
    if (!secureStorageAvailable()) return 'Secure storage is unavailable. Sign in to reconnect.';
    saved = JSON.parse(safeStorage.decryptString(encrypted));
    if (apiOrigin(saved.origin) !== saved.origin || typeof saved.owner !== 'string' ||
        !saved.owner || typeof saved.token !== 'string' || !saved.token) {
      return 'The saved login could not be read. Sign in to reconnect.';
    }
  } catch (error) {
    if (error.code === 'ENOENT') return;
    return 'The saved login could not be read. Sign in to reconnect.';
  }
  try {
    const [next, profile] = await Promise.all([
      fetchInventory(saved.token, saved.origin),
      api('/api/user', null, saved.token, saved.origin).catch(() => null)
    ]);
    state.apiOrigin = saved.origin;
    companyName = typeof profile?.company_name === 'string' ? profile.company_name.trim() : '';
    signedInOwner = saved.owner;
    signedInInventory = next;
    token = saved.token;
    replaceInventory(next, saved.owner, companyName, !owner || owner === saved.owner);
  } catch (error) {
    if (error.status === 401) {
      try { forgetLogin(); } catch {}
      return 'Your saved session has expired. Sign in to reconnect.';
    }
    return 'Could not reconnect using your saved login. Sign in to try again.';
  }
}
async function fetchInventory(bearer, origin) {
  const next = new Map();
  for (let page = 1; ; page++) {
    const data = await api('/api/servers/index', { page, limit: 100, projection: 'mobile' }, bearer, origin);
    if (!Array.isArray(data.list)) throw new Error('Invalid server inventory response.');
    for (const server of data.list) {
      const { id, title, ip_address, ubuntu_version, last_update_check_at } = server;
      if (isLocalId(id)) throw new Error('Invalid account server ID.');
      next.set(String(id), { id: String(id), title, ip_address, ubuntu_version, last_update_check_at });
    }
    if (page >= Number(data.last_page ?? 1)) break;
    if (page >= 200) throw new Error('Inventory exceeded the page limit.');
  }
  return next;
}
function accountInventory() {
  const profiles = owner ? Object.fromEntries(Object.entries(account().profiles)
    .map(([id, profile]) => [id, publicProfile(profile)])) : {};
  return { owner, servers: [...inventory.values()], profiles, backups: backupList(state),
    fleet: fleetInventory(),
    companyName: (owner === signedInOwner ? companyName : '') || state.serverBackups?.[owner]?.companyName || '',
    connectedAccount: token ? { owner: signedInOwner, companyName, servers: [...signedInInventory.values()] } : null };
}
function replaceInventory(next, nextOwner, nextCompanyName, activate = true) {
  const invalidated = new Set(activate ? [...inventory.values()].filter(item => {
    const updated = next.get(item.id);
    return owner !== nextOwner || !updated || updated.ip_address !== item.ip_address;
  }).map(item => item.id) : []);
  closeServerSessions(id => invalidated.has(id));
  if (activate) {
    owner = nextOwner;
    inventory = next;
    state.activeBackupOwner = owner;
  }
  migrateBackups(state);
  const previous = state.serverBackups[nextOwner];
  state.serverBackups = { ...state.serverBackups, [nextOwner]: {
    owner: nextOwner, companyName: nextCompanyName || (nextOwner === signedInOwner ? companyName : '') || previous?.companyName || '',
    servers: [...next.values()]
  } };
  let backupSaved = true;
  try { save(); }
  catch (error) {
    backupSaved = false;
    console.warn('Could not save the Transformable server list:', error.message);
  }
  return { ...accountInventory(), invalidated: [...invalidated], backupSaved };
}
function requireBackupIdle() {
  if (pendingRequests > 1 || activeBatch || loginPending || inventoryRefresh || remoteControl?.hasActiveRuns()) {
    throw new Error('Wait for active operations to finish before changing account backups.');
  }
}
function backupResult(invalidated = []) {
  return { account: { ...accountInventory(), invalidated }, runs: runHistory(), scripts: scriptList(),
    signedIn: Boolean(token), companyName };
}
function refreshInventory() {
  if (!token) throw new Error('Sign in to Transformable to refresh the server list.');
  inventoryRefresh ??= fetchInventory(token, state.apiOrigin ?? defaultOrigin).then(next => {
    signedInInventory = next;
    const result = replaceInventory(next, signedInOwner, companyName, owner === signedInOwner);
    publish('accountInventory', result);
    return result;
  }).finally(() => { inventoryRefresh = undefined; });
  return inventoryRefresh;
}
function server(id, scopeOwner = owner) {
  const value = isLocalId(id) ? state.local.servers[id]?.item
    : scopeOwner === owner ? inventory.get(String(id))
    : token && scopeOwner === signedInOwner ? signedInInventory.get(String(id))
    : state.serverBackups?.[scopeOwner]?.servers.find(item => item.id === String(id));
  if (!value) throw new Error('Server is unavailable.');
  return value;
}
function connection(id, scopeOwner = owner) {
  const item = server(id, scopeOwner);
  const profile = item.local ? state.local.servers[item.id].profile : account(scopeOwner).profiles[item.id];
  profileArgs(profile);
  if (profile.inventoryAddress !== item.ip_address) throw new Error('Inventory address changed. Review the SSH profile.');
  return { item, profile, owner: item.local ? '' : scopeOwner };
}
function selectedConnections(ids, refs) {
  const selected = new Map();
  for (const ref of refs ?? ids.map(id => ({ id: String(id), owner }))) {
    if (!ref || typeof ref.id !== 'string' || (!isLocalId(ref.id) && (typeof ref.owner !== 'string' || !ref.owner))) {
      throw new Error('Select a server and its account.');
    }
    const key = fleetKey(ref.id, ref.owner);
    if (!selected.has(key)) selected.set(key, connection(ref.id, ref.owner));
  }
  return [...selected.values()];
}
function terminalConnection({ id, terminalId }) {
  if (!terminalId) return connection(id);
  const session = terminals.get(terminalId);
  if (!session) throw new Error('SSH terminal is no longer open.');
  const target = connection(session.serverId, session.owner);
  if (!sameConnection(session.profile, target.profile)) throw new Error('The SSH profile changed. Reopen the terminal.');
  return { ...target, runId: session.runId };
}
function logScope(item) {
  return { id: item.id, owner: item.local ? '' : owner };
}
function stopProcessMonitor() {
  if (!processMonitor) return;
  processMonitor?.stop();
  processMonitor = undefined;
  publishSSHConnections();
}
function startRemoteProcessMonitor(target, emit) {
  const selected = connection(target.serverId, target.owner);
  return {
    stop: startProcessMonitor(selected.profile, emit),
    validate() {
      if (!sameConnection(selected.profile, connection(target.serverId, target.owner).profile)) {
        throw new Error('The SSH profile changed. Reconnect the process monitor.');
      }
    }
  };
}
function sshConnections() {
  return [...terminals.values(), ...(processMonitor ? [processMonitor] : [])]
    .map(({ serverId, owner, connected }) => ({ serverId, owner, connected: Boolean(connected) }));
}
function publishSSHConnections() {
  publish('sshConnections', { connections: sshConnections() });
}
function closeServerSessions(matches, scopeOwner) {
  const inScope = sessionOwner => scopeOwner === undefined || sessionOwner === scopeOwner;
  logRecorder?.stopMatching(scope => matches(scope.id) && inScope(scope.owner));
  if (processMonitor && matches(processMonitor.serverId) && inScope(processMonitor.owner)) stopProcessMonitor();
  for (const [terminalId, { terminal, serverId, owner: sessionOwner }] of terminals) {
    if (matches(serverId) && inScope(sessionOwner)) {
      terminal.kill();
      terminals.delete(terminalId);
    }
  }
  publishSSHConnections();
  for (const [terminalId, { serverId, owner: sessionOwner }] of pendingTerminalOutput) {
    if (matches(serverId) && inScope(sessionOwner)) pendingTerminalOutput.delete(terminalId);
  }
}
function targetName({ item, profile }) {
  return item.title + ' (' + (profile.user ? profile.user + '@' : '') + profile.host +
    (profile.port ? ', port ' + profile.port : '') + ')';
}
function fleetTargetName(target) {
  const backup = state.serverBackups?.[target.owner];
  const company = token && target.owner === signedInOwner ? companyName : backup && backupTitle(backup);
  return (company ? company + ' · ' : '') + targetName(target);
}
async function runSavedScript(script, { item, profile, owner: targetOwner = owner }, includeAccount, signal, { chatId, run, preflight, scriptOwner = owner } = {}) {
  const key = fleetKey(item.id, targetOwner);
  if (managedSSH?.hasActive(profile)) throw new Error('A managed operation is active on this host.');
  if (!run?.remote && (remoteScriptTargets.has(key) || remoteControl?.ownsRunningTarget(key))) throw new Error('A mobile script is already running on this server.');
  if (run?.remote && (activeBatch || runningScriptTargets.has(key) || [...terminals.values()].some(session =>
    session.scriptRunning && sameConnection(session.profile, profile)))) throw new Error('This server already has an active desktop script or batch.');
  runningScriptTargets.set(key, (runningScriptTargets.get(key) || 0) + 1);
  if (run?.remote) remoteScriptTargets.add(key);
  try {
    return await executeSavedScript(script, { item, profile, owner: targetOwner }, includeAccount, signal,
      { chatId, run, preflight, scriptOwner });
  } finally {
    if (run?.remote) remoteScriptTargets.delete(key);
    const remaining = runningScriptTargets.get(key) - 1;
    if (remaining) runningScriptTargets.set(key, remaining);
    else runningScriptTargets.delete(key);
  }
}
async function executeSavedScript(script, { item, profile, owner: targetOwner = owner }, includeAccount, signal, { chatId, run, preflight, scriptOwner = owner } = {}) {
  function validate() {
    signal.throwIfAborted();
    run?.authorize?.();
    if (findScript(script.id, includeAccount, scriptOwner) !== script) throw new Error('The script changed. Review the run again.');
    if (connection(item.id, targetOwner).profile !== profile) throw new Error('SSH profile changed. Review the run again.');
  }
  validate();
  const plan = scriptPreflight(script);
  if (plan?.mode === 'required') preflight = plan;
  if (preflight?.mode === 'optional' || preflight?.probe) {
    run?.onProgress({ status: 'Running preflight' });
    const failure = await checkScriptPreflight(preflight, script, profile, signal);
    if (failure) return { status: 'Blocked by preflight', output: failure };
    validate();
  }
  if (script.id === updateScripts.upgrade.id) {
    let terminalId, output = '';
    try {
      const status = await updates.execute((source, onOutput) => {
        const terminal = startRunTerminal(item, source, script.name, { chatId, ...run, owner: targetOwner,
          allowSavedSudo: Boolean(run?.remote), onOutput(data) { onOutput(data); run?.onOutput?.(data); } });
        terminalId = terminal.terminalId;
        return terminal.completion;
      }, ({ phase, log }) => {
        if (phase) run?.onProgress({ status: phase });
        if (log) output = (output + log).slice(-60000);
      });
      return { status, output };
    } finally {
      if (run?.remote && terminalId) actions.terminalClose({ terminalId });
    }
  }
  if (script.id === rebootScript.id) {
    run?.onProgress({ status: 'Running' });
    let requestOutput = '';
    const result = await reboot(profile, script.source, signal, run?.onProgress, async source => {
      validate();
      run?.onProgress({ status: 'Requesting reboot in terminal' });
      const terminal = startRunTerminal(item, source, script.name, { chatId, ...run, owner: targetOwner,
        allowSavedSudo: Boolean(run?.remote), onOutput(data) {
          requestOutput = (requestOutput + data).slice(-8000);
          run?.onOutput?.(data);
        } });
      const close = () => actions.terminalClose({ terminalId: terminal.terminalId });
      signal.addEventListener('abort', close, { once: true });
      try {
        const completion = await terminal.completion;
        signal.throwIfAborted();
        return { ...completion, output: requestOutput };
      } finally {
        signal.removeEventListener('abort', close);
        if (run?.remote && !signal.aborted) close();
      }
    }, validate);
    if (!run?.remote && (result.status === 'Reboot verified' || result.status === 'Rebooted with failed service checks')) {
      try {
        validate();
        publishRunTerminal(item, script.name, { chatId, ...run, owner: targetOwner }, startTerminal(item.id, { owner: targetOwner, runId: run?.runId }));
      } catch (error) {
        result.output += '\nCould not open the SSH terminal: ' + error.message;
      }
    }
    return result;
  }
  run?.onProgress({ status: 'Running in terminal' });
  const { completion, terminalId } = startRunTerminal(item, script.source, script.name, { chatId, ...run, owner: targetOwner, allowSavedSudo: Boolean(run?.remote) });
  if (!run) return { status: 'Opened SSH terminal', output: '' };
  const result = await completion;
  // Mobile script permission does not grant a persistent interactive shell.
  if (run.remote) actions.terminalClose({ terminalId });
  const status = result.signal ? 'Stopped' : result.disconnected ? 'Outcome unknown' : 'Exit ' + result.exitCode;
  return { status, output: result.disconnected ? 'SSH disconnected before reporting the script exit status.' : '' };
}
async function reviewServerAction(target, message, source, signal, options = { plainText: true }) {
  const accepted = await reviewScript(message + ' on ' + targetName(target) + '?', source, signal, options);
  signal.throwIfAborted();
  if (accepted && connection(target.item.id, target.owner).profile !== target.profile) {
    throw new Error('SSH profile changed. Review a new proposal.');
  }
  return accepted;
}
async function readLogWithSudoFallback(target, file) {
  try { return await readLog(target.profile, file, { signal: AbortSignal.timeout(20000) }); }
  catch (error) {
    if (error.code !== 'SFTP_REMOTE_PERMISSION_DENIED') throw error;
  }
  const approved = await reviewServerAction(target, 'Open this log with sudo',
    'Remote path\n' + file + '\n\nAllow one read. If elevated SFTP is unavailable, the app will use the saved sudo password for a one-time SSH read.',
    AbortSignal.timeout(120000), { plainText: true, approvalLabel: 'Allow sudo once' });
  if (!approved) throw new Error('Elevated SFTP access was declined.');
  try { return await readLog(target.profile, file, { elevated: true, signal: AbortSignal.timeout(20000) }); }
  catch (error) {
    if (error.code !== 'SFTP_SUDO_AUTH_REQUIRED') throw error;
    if (connection(target.item.id, target.owner).profile !== target.profile) throw new Error('SSH profile changed. Review a new proposal.');
    return readLogWithPassword(target.profile, file, savedSudoPassword(target.profile));
  }
}
function reviewScript(message, source, signal, options = {}) {
  signal?.throwIfAborted();
  return new Promise(resolve => {
    const id = randomUUID();
    const cancel = () => finish(false);
    function finish(accepted) {
      signal?.removeEventListener('abort', cancel);
      scriptReviews.delete(id);
      publish('scriptReviewClosed', { id });
      resolve(accepted);
    }
    scriptReviews.set(id, (accepted, preflightEnabled) => {
      if (accepted && options.preflight?.selectable) {
        finish({ preflightEnabled: preflightEnabled ?? options.preflight.enabled });
      } else finish(accepted);
    });
    signal?.addEventListener('abort', cancel, { once: true });
    publish('scriptReview', { id, message, source, ...options });
  });
}
async function batch(ids, parallel, refs) {
  if (activeBatch) throw new Error('A batch is already active.');
  if (remoteScriptTargets.size || remoteControl?.hasActiveRuns()) throw new Error('Wait for active mobile scripts to finish before starting a batch.');
  const batch = { stopped: false };
  activeBatch = batch;
  try {
    if (token && (refs ? refs.some(ref => !isLocalId(ref.id) && ref.owner === signedInOwner)
      : owner === signedInOwner && ids.some(id => !isLocalId(id)))) await refreshInventory();
    const seen = new Set();
    const targets = selectedConnections(ids, refs);
    if (targets.some(target => managedSSH?.hasActive(target.profile))) throw new Error('A selected host has an active managed operation.');
    for (const { profile } of targets) {
      const key = [profile.host.toLowerCase(), profile.port || 22].join(':');
      if (seen.has(key)) throw new Error('Two selected servers share an SSH target.');
      seen.add(key);
    }
    if (!targets.length) throw new Error('Select at least one server.');
    const run = { id: randomUUID(), started: Date.now(), rows: targets.map(({item, profile, owner: scopeOwner = owner}) => ({
      id: item.id, owner: item.local || isLocalId(item.id) ? '' : scopeOwner,
      title: refs ? fleetTargetName({ item, profile, owner: scopeOwner }) : item.title,
      phase: 'Preflight', log: ''
    })) };
    function record(runs, rows) {
      runs.unshift({ ...run, rows });
      runs.splice(30);
    }
    for (const scopeOwner of new Set(run.rows.map(row => row.owner))) {
      record(scopeOwner ? account(scopeOwner).runs : state.local.runs, run.rows.filter(row => row.owner === scopeOwner));
    }
    const emit = () => { save(); publish('runs', { runs: runHistory() }); };
    emit();
    const eligible = [];
    for (const [index, { profile }] of targets.entries()) {
      const row = run.rows[index];
      if (batch.stopped) row.phase = 'Canceled';
      else {
        try {
          const result = await updates.probe(profile);
          row.log = (result.stdout + result.stderr).slice(-60000);
          row.phase = result.code === 0 ? 'Queued' : 'Blocked';
          if (result.code === 0) eligible.push(index);
        } catch (error) { row.phase = 'Blocked'; row.log = error.message; }
      }
      emit();
    }
    if (!eligible.length) return;
    const sessionDetail = eligible.length === 1 ? '' : parallel
      ? 'Run all ' + eligible.length + ' selected servers concurrently. '
      : 'Run one canary, then the remaining selected servers concurrently. ';
    const accepted = !batch.stopped && await reviewScript('Run Ubuntu upgrades?', updateScripts.upgrade.source, undefined, {
      targets: eligible.map(i => refs ? fleetTargetName(targets[i]) : targetName(targets[i])), terminalOnly: true,
      detail: sessionDetail +
        'Refresh package indexes, then simulate and install a regular upgrade followed by a full upgrade. The full upgrade can remove packages. Answer sudo prompts in the run terminals.',
    });
    let timer;
    const stream = () => {
      if (timer) return;
      timer = setTimeout(() => { timer = undefined; emit(); }, 500);
    };
    async function install(index) {
      const row = run.rows[index];
      row.phase = 'Starting';
      emit();
      try {
        row.phase = await updates.execute((source, onOutput) => {
          if (connection(targets[index].item.id, targets[index].owner).profile !== targets[index].profile) {
            throw new Error('SSH profile changed. Review the run again.');
          }
          const { completion } = startRunTerminal(targets[index].item, source, updateScripts.upgrade.name,
            { runId: run.id, onOutput, owner: targets[index].owner });
          return completion;
        }, ({ phase, log }) => {
          if (phase) row.phase = phase;
          if (log) row.log = (row.log + log).slice(-60000);
          stream();
        });
      } catch (error) { row.phase = 'Outcome unknown'; row.log += '\n' + error.message; }
      emit();
      return row.phase;
    }
    if (accepted && !batch.stopped) {
      const canary = parallel ? null : await install(eligible.shift());
      if (parallel || canary === 'Succeeded' || canary === 'Reboot required') {
        await Promise.all(Array.from({length: eligible.length}, async () => {
          while (!batch.stopped && eligible.length) {
            const result = await install(eligible.shift());
            if (result !== 'Succeeded' && result !== 'Reboot required') batch.stopped = true;
          }
        }));
      }
    }
    for (const index of eligible) run.rows[index].phase = 'Canceled';
    clearTimeout(timer);
    emit();
  } finally { activeBatch = undefined; }
}

function publishRunTerminal(item, name, { chatId, runId, owner: scopeOwner = owner, remote }, { terminalId }) {
  const backup = state.serverBackups?.[scopeOwner];
  const company = token && scopeOwner === signedInOwner ? companyName : backup && backupTitle(backup);
  publish('scriptTerminal', { terminalId, serverId: item.id, owner: item.local ? '' : scopeOwner, remote,
    title: runId && company ? company + ' · ' + item.title : item.title, chatId, runId, name });
}

function startRunTerminal(item, source, name, { chatId, runId, onOutput, owner: scopeOwner = owner, allowSavedSudo, remote, terminalId }) {
  const session = startTerminal(item.id, { source, name, onOutput, owner: scopeOwner, runId, allowSavedSudo, terminalId });
  publishRunTerminal(item, name, { chatId, runId, owner: scopeOwner, remote }, session);
  return session;
}

function setSudoPrompt(terminalId, session, prompt) {
  if (session.sudoPrompt === prompt) return;
  session.sudoPrompt = prompt;
  publish('terminalSudoPrompt', { terminalId, prompt });
  remoteControl?.terminalPrompt(terminalId, { prompt, hasSudoPassword: Boolean(session.profile.encryptedSudoPassword) });
  if (prompt && session.allowSavedSudo && session.profile.encryptedSudoPassword && session.sudoAttempts < 3) {
    try {
      const { profile } = connection(session.serverId, session.owner);
      if (!sameConnection(session.profile, profile)) return;
      const password = savedSudoPassword(profile);
      session.sudoAttempts++;
      session.sudoPrompt = null;
      publish('terminalSudoPrompt', { terminalId, prompt: null });
      session.terminal.write(password + '\r');
    } catch { /* The desktop operator can still answer the sudo prompt. */ }
  }
}

function startTerminal(id, { source, name, onOutput, owner: scopeOwner = owner, runId, allowSavedSudo = false, terminalId = randomUUID() } = {}) {
  const markerName = 'transformable-' + randomUUID() + ':';
  const marker = '\x1b]' + markerName;
  const hasScript = source !== undefined;
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const wrapper = [`printf '\\033]${markerName}ready\\007'`, `export SUDO_PROMPT="$(printf "\\033]${markerName}sudo\\007")"`];
  if (hasScript) {
    // Run the script as a child so it can exit without replacing the wrapper.
    wrapper.push(
      "trap ':' INT",
      'sh -c "$1" "$2"',
      'status=$?',
      `printf '\\033]${markerName}%03d\\007' "$status"`,
      `printf '\\nScript exited (%s). SSH terminal remains open.\\n' "$status"`
    );
  }
  wrapper.push('exec "${SHELL:-/bin/sh}" -il');
  const commandArgs = [wrapper.join(hasScript ? '\n' : '; '), 'transformable'];
  if (hasScript) commandArgs.push(source, name);
  const command = 'sh -c ' + commandArgs.map(quote).join(' ');
  const startedAt = Date.now();
  const log = (stage, details = {}) => {
    console.info('[ssh-terminal]', JSON.stringify({
      timestamp: new Date().toISOString(), terminalId, stage, elapsedMs: Date.now() - startedAt, ...details
    }));
  };
  let stage = 'profile';
  let terminal, profile;
  log('requested');
  try {
    ({ profile } = connection(id, scopeOwner));
    stage = 'load-pty';
    const pty = require('node-pty');
    stage = 'spawn-ssh';
    log(stage, { executable: '/usr/bin/ssh', platform: process.platform, arch: process.arch });
    // Pass password characters through verbatim, including a leading SSH escape character.
    const args = [...profileArgs(profile, { interactive: true }), '-e', 'none', '-tt', profile.host, command];
    terminal = pty.spawn('/usr/bin/ssh', args, {
      name: 'xterm-256color', cols: 90, rows: 24, cwd: app.getPath('home'), env: process.env
    });
  } catch (error) {
    log('failed', { step: stage, code: error.code, message: error.message });
    throw error;
  }
  log('spawned', { pid: terminal.pid });
  const session = { terminal, serverId: id, owner: isLocalId(id) ? '' : scopeOwner, runId, profile,
    sudoPrompt: null, allowSavedSudo, sudoAttempts: 0, scriptRunning: hasScript };
  terminals.set(terminalId, session);
  publishSSHConnections();
  pendingTerminalOutput.set(terminalId, { serverId: id, owner: session.owner, data: '' });
  function output(data) {
    remoteControl?.terminalData(terminalId, data);
    const buffer = pendingTerminalOutput.get(terminalId);
    if (buffer) {
      buffer.data = (buffer.data + data).slice(-65536);
    } else publish('terminal', { terminalId, data });
  }
  let pending = '';
  let promptNumber = 0;
  const completion = new Promise(resolve => {
    let scriptRunning = hasScript;
    function terminalOutput(data) {
      if (!data) return;
      output(data);
      if (scriptRunning) onOutput?.(data);
    }
    terminal.onData(data => {
      setSudoPrompt(terminalId, session, null);
      pending += data;
      // Prompt and exit markers can be split across PTY chunks.
      while (pending) {
        const start = pending.indexOf(marker);
        if (start < 0) {
          const escape = pending.lastIndexOf('\x1b');
          const partial = escape >= 0 && marker.startsWith(pending.slice(escape));
          terminalOutput(partial ? pending.slice(0, escape) : pending);
          pending = partial ? pending.slice(escape) : '';
          break;
        }
        terminalOutput(pending.slice(0, start));
        pending = pending.slice(start);
        const end = pending.indexOf('\x07', marker.length);
        if (end < 0 && pending.length <= marker.length + 5) break;
        const message = end < 0 ? '' : pending.slice(marker.length, end);
        if (message === 'ready') {
          session.connected = true;
          publishSSHConnections();
          pending = pending.slice(end + 1);
        } else if (scriptRunning && /^\d{3}$/.test(message)) {
          scriptRunning = false;
          session.scriptRunning = false;
          resolve({ exitCode: Number(message) });
          pending = pending.slice(end + 1);
        } else if (message === 'sudo') {
          terminalOutput('[sudo] Password: ');
          pending = pending.slice(end + 1);
          if (!pending && terminals.has(terminalId)) setSudoPrompt(terminalId, session, ++promptNumber);
        } else {
          terminalOutput(marker);
          pending = pending.slice(marker.length);
        }
      }
    });
    terminal.onExit(({ exitCode, signal }) => {
      log('exited', { exitCode, signal });
      setSudoPrompt(terminalId, session, null);
      terminals.delete(terminalId);
      publishSSHConnections();
      terminalOutput(pending);
      output('\r\nSSH exited (' + exitCode + ')\r\n');
      remoteControl?.terminalExit(terminalId, { exitCode, signal });
      resolve({ exitCode, signal, disconnected: true });
    });
  });
  return { terminalId, completion };
}

function desktopChat(payload, context = {}) {
  return chat(payload, context.publish || publish, async (proposal, signal) => {
    let reviewStarted = false;
    const reviewLibrary = async (...args) => {
      context.authorize?.(proposal);
      context.reviewing?.();
      reviewStarted = true;
      const accepted = await reviewScript(...args);
      signal.throwIfAborted();
      context.authorize?.(proposal);
      return accepted;
    };
    try {
      context.authorize?.(proposal);
      const scopeOwner = payload.owner ?? owner;
      const includeAccount = Boolean(payload.serverId && !isLocalId(payload.serverId) && scopeOwner);
      if (proposal.action === 'readScript' || proposal.action === 'editScript') {
        if (payload.serverId) server(payload.serverId, scopeOwner);
        const current = findScript(proposal.id, includeAccount, scopeOwner);
        if (proposal.action === 'readScript') {
          const accepted = await reviewLibrary('Read ' + current.name + ' and share it with the local model?', current.source, signal);
          signal.throwIfAborted();
          return accepted
            ? { heading: current.name, output: current.source, language: 'bash' }
            : 'Script read denied.';
        }
        const name = current.kind === 'update' ? current.name.replace(/\.sh$/, '-custom.sh') : current.name;
        const next = suggestedScript(name, proposal.source);
        const accepted = await reviewLibrary('Save changes to ' + next.name + '?', next.source, signal,
          { previousSource: current.source, approvalLabel: current.kind === 'update' ? 'Save edited copy' : 'Approve changes' });
        signal.throwIfAborted();
        if (!accepted) return 'Script update denied.';
        const updated = editScript(current, next.name, next.source, includeAccount, scopeOwner);
        return 'Saved ' + updated.name + '.\nScript ID: ' + updated.id;
      }
      if (proposal.action === 'addScript') {
        if (payload.serverId) server(payload.serverId, scopeOwner);
        const scope = includeAccount ? account(scopeOwner) : state;
        const script = suggestedScript(proposal.name, proposal.source);
        if (scope.scripts?.[script.id]) return script.name + ' is already saved.\nScript ID: ' + script.id;
        const accepted = await reviewLibrary('Save ' + script.name + ' to Scripts?', script.source, signal);
        signal.throwIfAborted();
        if (!accepted) return 'Script save denied.';
        retainScript(script, scope);
        return 'Saved ' + script.name + ' to Scripts.\nScript ID: ' + script.id;
      }
      const connectionTarget = connection(payload.serverId, scopeOwner);
      const { item, profile } = connectionTarget;
      const target = targetName(connectionTarget);
      const review = async (message, details, options) => {
        context.authorize?.(proposal);
        reviewStarted = true;
        let accepted;
        if (context.remote && context.reviewAction) {
          accepted = await context.reviewAction(proposal, { title: message, source: details, target }, signal);
          if (accepted && connection(connectionTarget.item.id, connectionTarget.owner).profile !== profile) throw new Error('SSH profile changed. Review a new proposal.');
          if (accepted && options?.preflight?.selectable) accepted = { preflightEnabled: options.preflight.enabled };
        } else {
          context.reviewing?.();
          accepted = await reviewServerAction(connectionTarget, message, details, signal, options);
        }
        signal.throwIfAborted();
        context.authorize?.(proposal);
        return accepted;
      };
      if (proposal.action === 'runScript') {
        const script = scripts(includeAccount, scopeOwner).find(script =>
          (script.kind === 'saved' || script.id === updateScripts.upgrade.id) && script.id === proposal.id);
        if (!script) throw new Error('Choose a saved script or Ubuntu upgrade from Scripts.');
        const plan = scriptPreflight(script);
        const approved = await review('Run ' + script.name, script.source, { terminalOnly: script.id !== rebootScript.id,
          preflight: plan && { mode: plan.mode, description: plan.description,
            enabled: plan.defaultEnabled, selectable: plan.mode === 'optional' } });
        if (!approved) return 'Script run denied.';
        const result = await runSavedScript(script, connectionTarget, includeAccount, signal,
          { chatId: payload.id, scriptOwner: scopeOwner,
            run: context.remote ? { remote: true, runId: randomUUID(),
              authorize: () => context.authorize(proposal), onProgress() {} }
              : payload.runId ? { runId: payload.runId, onProgress() {} } : undefined,
            preflight: plan?.mode === 'required' || approved.preflightEnabled ? plan : null });
        return { heading: script.name + ' on ' + target + '\n' + result.status, output: result.output };
      }
      if (proposal.action === 'read') {
        const source = remotePath(proposal.path);
        if (!await review('Read a file via SFTP', source + '\nRead and share up to ' + chatFileLimitLabel +
          ' with the local model. The file must fit within the model’s context window.')) return 'Denied by operator.';
        const bytes = await readRemote(profile, source, signal, chatFileLimit);
        return fileReadResult(source, bytes);
      }
      if (proposal.action === 'download') {
        const source = remotePath(proposal.path);
        const destination = await dialog.showSaveDialog(window, { title: 'Download from ' + target, defaultPath: path.basename(source) });
        if (destination.canceled || !await review('Download a file via SFTP',
          'From the server\n' + source + '\n\nTo this Mac\n' + destination.filePath + '\n\nThe destination may be replaced.')) return 'Denied by operator.';
        await transferFile(profile, 'download', destination.filePath, source, { signal });
        return 'Downloaded to the operator’s chosen location.';
      }
      if (proposal.action === 'create' || proposal.action === 'update') {
        const destination = remotePath(proposal.path);
        if (typeof proposal.content !== 'string' || proposal.content.length > 12000) throw new Error('File proposals support up to 12,000 characters of text.');
        let previous;
        if (proposal.action === 'update') {
          if (!await review('Read the current file via SFTP', destination + '\nThe snapshot stays in the app.')) return 'Denied by operator.';
          const metadata = await remoteMetadata(profile, destination, signal);
          const contents = await readRemote(profile, destination, signal);
          if (contents.length > 12000 || contents.includes(0)) throw new Error('File update review supports small text files.');
          previous = { metadata, contents };
        }
        const preview = destination + '\n\n' + (previous ? 'Current contents:\n' + previous.contents.toString('utf8') + '\n\n' : '') + 'Proposed contents:\n' + proposal.content;
        if (!await review(proposal.action === 'create' ? 'Create a file via SFTP' : 'Replace a file via SFTP', preview)) return 'Denied by operator.';
        await withTemp(async temporary => {
          await fsp.writeFile(temporary, proposal.content, { mode: 0o600 });
          await transferFile(profile, 'upload', temporary, destination, { signal, exclusive: !previous, previous });
        });
        return 'Saved ' + destination;
      }
      if (proposal.action === 'command') {
        const commands = { uptime: 'uptime', disk: 'df -h', memory: 'free -h', os: 'cat /etc/os-release' };
        if (typeof proposal.command !== 'string' || !proposal.command.trim() ||
            Buffer.byteLength(proposal.command) > 12000) {
          throw new Error('The command must contain between 1 and 12,000 bytes of shell source.');
        }
        if (/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(proposal.command)) {
          throw new Error('The command contains control characters that cannot be displayed in the review.');
        }
        if (!Object.hasOwn(commands, proposal.command)) {
          if (!await review('Run a command', proposal.command, {
            sourceLabel: 'Shell command', approvalLabel: 'Approve and open SSH terminal',
            detail: 'Answer any prompts in the SSH terminal. The terminal stays open after the command exits.'
          })) return 'Denied by operator.';
          const terminalId = context.remote ? remoteService().registerChatTerminal(context.deviceId, context.serverKey) : undefined;
          startRunTerminal(item, proposal.command, 'Chat command', { chatId: payload.id, owner: scopeOwner, runId: payload.runId, terminalId });
          if (terminalId) context.associate(terminalId);
          return 'Opened SSH terminal on ' + target + '.';
        }
        const command = commands[proposal.command];
        if (!await review('Run a command', command, { sourceLabel: 'Shell command' })) return 'Denied by operator.';
        const result = await ssh(profile, command, { signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]), limit: 64000 });
        const output = result.stdout && result.stderr && !result.stdout.endsWith('\n')
          ? result.stdout + '\n' + result.stderr : result.stdout + result.stderr;
        return { heading: 'Exit ' + result.code, output, command };
      }
      throw new Error('Unsupported proposal.');
    } catch (error) {
      signal.throwIfAborted();
      // Before review, only proposal validation and local lookups have run.
      // Once review starts, failures may follow execution and must not be retried.
      if (!reviewStarted) error.proposalNotExecuted = true;
      throw error;
    }
  }, scripts(Boolean(payload.serverId && !isLocalId(payload.serverId) && (payload.owner ?? owner)), payload.owner ?? owner)
    .filter(script => {
      if (!context.remote) return true;
      try { context.authorize({ action: 'runScript', id: script.id }); return true; } catch { return false; }
    }).map(({ id, name, kind }) => ({ id, name, kind })),
  { ...modelSettings(payload.serverId, payload.owner ?? owner), remotePolicy: context.remote
    ? 'This is a remote conversation. Only command and runScript proposals are available, subject to device permissions and explicit action approval on the requesting device or desktop. File access, script reads, script creation, and script editing are unavailable. Never claim an action ran without an execution result.' : '' });
}

const managedTemplates = new Map();
async function managedPayload(payload) {
    if (!payload.templateId) return payload;
    const template = managedTemplates.get(payload.templateId);
    if (!template || template.owner !== signedInOwner || !token) throw new Error('Reload the library app for the current account.');
    const { validateFieldValues, deploymentEnvironment } = await import('./app-fields.mjs');
    const values = validateFieldValues(template.fields, payload.fieldValues);
    const env = deploymentEnvironment(template.environment, payload.env, values, {
      ...(payload.domain ? { site_url: 'https://' + payload.domain } : {}),
      ...(payload.port ? { app_port: String(payload.port) } : {})
    });
    return { ...payload, env };
}
const actions = {
  topology: async () => {
    if (!token || !signedInOwner) throw new Error('Connect transformable.app to load the infrastructure map.');
    const bearer = token, accountOwner = signedInOwner, origin = state.apiOrigin ?? defaultOrigin;
    const result = await loadTopology(
      () => apiGet('/api/servers/topology', bearer, origin),
      page => apiGet(`/api/apps/index?projection=mobile&page=${page}&limit=100`, bearer, origin)
    );
    if (bearer !== token || accountOwner !== signedInOwner) throw new Error('Account changed. Reload the infrastructure map.');
    if (result?.schema_version !== 1 || !Array.isArray(result.nodes) || !Array.isArray(result.edges)) throw new Error('Invalid infrastructure map response.');
    return result;
  },
  managedInspect: payload => managedSSH.inspect(payload.ref),
  managedSaveConnection: payload => managedSSH.saveConnection(payload),
  managedList: payload => managedSSH.list(payload),
  managedRefresh: payload => managedSSH.refresh(payload),
  managedServices: payload => managedSSH.services(payload),
  managedServiceAction: payload => managedSSH.serviceAction(payload),
  managedHealth: payload => managedSSH.health(payload),
  managedDatabaseBackup: async ({ ref, database, databaseUser = 'transformable' }) => {
    if (!ref || !['mysql','mongodb'].includes(database) || typeof databaseUser !== 'string' || !/^[a-z][a-z0-9_]{0,30}$/.test(databaseUser)) throw new Error('Invalid database backup.');
    const target = connection(ref.id, ref.owner);
    if (activeBatch || managedSSH.hasActive(target.profile) || remoteControl?.hasActiveRuns()) throw new Error('Wait for active host operations to finish.');
    const name = database === 'mysql' ? 'mysql-dump-all.sh' : 'mongodb-dump.sh';
    let source = fs.readFileSync(path.join(__dirname,'scripts',name),'utf8');
    if (database === 'mysql') source = source.replace("mysql_user='forge'", "mysql_user='" + databaseUser + "'");
    if (!await reviewServerAction(target, 'Create a database backup', source, undefined, { plainText: true })) return { canceled: true };
    if (connection(ref.id, ref.owner).profile !== target.profile || managedSSH.hasActive(target.profile)) throw new Error('Connection changed or host became busy.');
    startRunTerminal(target.item, source, name, { owner: target.owner });
    return { openedTerminal: true };
  },
  managedDeployPublicKey: payload => managedSSH.deployPublicKey(payload),
  managedAppRead: payload => managedSSH.appRead(payload),
  managedProvision: payload => managedSSH.provision(payload),
  managedInstall: async payload => managedSSH.install(await managedPayload(payload)),
  managedAppConfig: payload => managedSSH.appConfig(payload),
  managedConfigure: async payload => managedSSH.configure(await managedPayload(payload)),
  managedAppAction: payload => managedSSH.appAction(payload),
  managedRetry: payload => managedSSH.retry(payload),
  managedStatus: payload => managedSSH.status(payload),
  managedLibrary: async ({ search = '' }) => {
    if (!token) throw new Error('Sign in to browse the Transformable library.');
    const data = await api('/api/apps/library', { search: String(search).slice(0, 120), page: 1, limit: 100 }, token, state.apiOrigin ?? defaultOrigin);
    return { list: (data.list || []).map(item => ({ name: item.name, slug: item.slug, description: item.description })) };
  },
  managedTemplate: async ({ slug }) => {
    if (!token || typeof slug !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(slug)) throw new Error('Sign in and select a library app.');
    const origin = state.apiOrigin ?? defaultOrigin;
    const scopeOwner = signedInOwner, bearer = token;
    const data = await api('/api/apps/library/app', { slug }, bearer, origin);
    const definitions = await api('/api/apps/types/fields', { id: data.id }, bearer, origin);
    if (scopeOwner !== signedInOwner || origin !== (state.apiOrigin ?? defaultOrigin)) throw new Error('Account changed. Select the app again.');
    const { normalizeFields } = await import('./app-fields.mjs');
    const fields = normalizeFields(definitions.fields || [], slug);
    const templateId = randomUUID();
    if (managedTemplates.size >= 100) managedTemplates.delete(managedTemplates.keys().next().value);
    const environment = data.stack_environment_defaults || '';
    managedTemplates.set(templateId, { owner: scopeOwner, fields, environment });
    return { templateId, fields, name: data.name, compose: data.stack_docker_compose || '', composeArm64: data.stack_docker_compose_arm64 || '', environment, source: origin, revision: data.updated_at || null };
  },
  remoteStatus: () => remoteService().status(),
  remoteConfigure: payload => remoteService().configure(payload),
  remoteInvite: () => remoteService().invite(),
  remotePairingDecision: payload => remoteService().decidePairing(payload),
  remoteUpdateDevice: payload => remoteService().updateDevice(payload),
  remoteRevoke: payload => remoteService().revoke(payload),
  initialize: async () => {
    const loginNotice = await restoreLogin;
    return {
      home: app.getPath('home'), chats: state.chats, scripts: scriptList(), scriptSourceLimit: sourceLimit,
      apiOrigin: state.apiOrigin ?? defaultOrigin, defaultOrigin, dashboard, local: localInventory(), runs: runHistory(),
      account: accountInventory(), signedIn: Boolean(token), companyName, loginNotice: token ? undefined : loginNotice,
      modelSettings: modelSettings(), appUpdate, sshConnections: sshConnections()
    };
  },
  login: async ({ email, password, instance, host, rememberMe }) => {
    await restoreLogin;
    if (token || loginPending) throw new Error('This app already has an active or pending sign-in.');
    const origin = instance === 'self-hosted' ? apiOrigin(host) : defaultOrigin;
    loginPending = true;
    try {
      const login = await api('/api/login', { username: email, password }, undefined, origin);
      if (!login.access_token || !login.user?.id) throw new Error('Sign-in returned no account token.');
      const [next, profile] = await Promise.all([
        fetchInventory(login.access_token, origin),
        api('/api/user', null, login.access_token, origin).catch(() => null)
      ]);
      const userId = String(login.user.id);
      const nextOwner = origin === defaultOrigin ? userId : JSON.stringify([origin, userId]);
      const switchingAccounts = owner && owner !== nextOwner;
      if (switchingAccounts && pendingRequests > 1) {
        throw new Error('Wait for active operations to finish before switching accounts.');
      }
      let dashboardSignedIn;
      if (origin === defaultOrigin) {
        const webSession = session.fromPartition(dashboard.partition);
        try {
          await clearDashboardCookies(webSession, dashboard.url);
          await signInDashboard(webSession, dashboard.url, { email: login.user.email || email, password });
          dashboardSignedIn = true;
        } catch {
          await clearDashboardCookies(webSession, dashboard.url).catch(() => {});
          dashboardSignedIn = false;
        }
      }
      if (switchingAccounts && pendingRequests > 1) {
        if (dashboardSignedIn) await clearDashboardCookies(session.fromPartition(dashboard.partition), dashboard.url);
        throw new Error('Wait for active operations to finish before switching accounts.');
      }
      forgetLogin();
      const loginNotice = rememberMe === true ? rememberLogin(origin, nextOwner, login.access_token) : undefined;
      state.apiOrigin = origin;
      companyName = typeof profile?.company_name === 'string' ? profile.company_name.trim()
        : typeof login.user.company_name === 'string' ? login.user.company_name.trim() : '';
      signedInOwner = nextOwner;
      signedInInventory = next;
      token = login.access_token;
      const account = replaceInventory(next, nextOwner, companyName);
      restoreLogin = Promise.resolve();
      return { account, companyName, apiOrigin: origin, runs: runHistory(), scripts: scriptList(), dashboardSignedIn, loginNotice };
    } finally {
      loginPending = false;
    }
  },
  disconnect: async () => {
    await restoreLogin;
    if (loginPending || inventoryRefresh) throw new Error('Wait for the server list to finish loading before signing out.');
    disconnectPending = true;
    try {
      if (state.apiOrigin === defaultOrigin) {
        await clearDashboardCookies(session.fromPartition(dashboard.partition), dashboard.url);
      }
      forgetLogin();
      token = undefined;
      signedInOwner = undefined;
      signedInInventory = new Map();
      companyName = '';
      logRecorder.stopMatching(scope => Boolean(scope.owner));
    } finally {
      disconnectPending = false;
    }
    return backupResult();
  },
  refresh: refreshInventory,
  selectBackup: async ({ owner: nextOwner }) => {
    await restoreLogin;
    requireBackupIdle();
    const backup = token && nextOwner === signedInOwner
      ? { owner: signedInOwner, servers: [...signedInInventory.values()] }
      : Object.hasOwn(state.serverBackups || {}, nextOwner) && state.serverBackups[nextOwner];
    if (!backup) throw new Error('Account backup is unavailable.');
    if (owner === nextOwner) return backupResult();
    const previous = state.activeBackupOwner;
    state.activeBackupOwner = nextOwner;
    try { save(); }
    catch (error) { state.activeBackupOwner = previous; throw error; }
    const invalidated = [...inventory.keys()];
    closeServerSessions(id => !isLocalId(id));
    owner = nextOwner;
    inventory = new Map(backup.servers.map(item => [item.id, item]));
    return backupResult(invalidated);
  },
  deleteBackup: async ({ owner: backupOwner }) => {
    await restoreLogin;
    requireBackupIdle();
    const backup = Object.hasOwn(state.serverBackups || {}, backupOwner) && state.serverBackups[backupOwner];
    if (!backup) throw new Error('Account backup is unavailable.');
    const { response } = await dialog.showMessageBox(window, {
      type: 'question', title: 'Delete account backup', message: `Delete the ${backupTitle(backup)} backup?`,
      detail: 'This removes the saved server list from this device. SSH profiles, chats, and remote servers are kept. ' +
        (signedInOwner === backupOwner && token ? 'Signing in again or refreshing servers will create a new backup.'
          : owner === backupOwner ? 'Its open SSH sessions will close.' : ''),
      buttons: ['Cancel', 'Delete backup'], defaultId: 0, cancelId: 0, noLink: true
    });
    if (response !== 1) return { canceled: true };
    requireBackupIdle();
    if (state.serverBackups[backupOwner] !== backup) throw new Error('The backup changed. Review it again.');
    const previousActive = state.activeBackupOwner;
    delete state.serverBackups[backupOwner];
    if (state.activeBackupOwner === backupOwner) delete state.activeBackupOwner;
    try { save(); }
    catch (error) {
      state.serverBackups[backupOwner] = backup;
      state.activeBackupOwner = previousActive;
      throw error;
    }
    const clearSelection = owner === backupOwner && !(token && signedInOwner === backupOwner);
    const invalidated = clearSelection ? [...inventory.keys()] : [];
    if (clearSelection) {
      closeServerSessions(id => !isLocalId(id));
      owner = undefined;
      inventory = new Map();
    }
    return backupResult(invalidated);
  },
  exportCredentials: async ({ password }) => {
    if (credentialTransferPending) throw new Error('Wait for the credential transfer to finish.');
    transferPassword(password);
    credentialTransferPending = true;
    let temporary;
    try {
      await restoreLogin;
      const collected = collectCredentials(state, savedSudoPassword);
      const { canceled, filePath } = await dialog.showSaveDialog(window, {
        title: 'Export saved SSH credentials',
        defaultPath: `transformable-credentials-${new Date().toISOString().slice(0, 10)}.tcredentials`,
        filters: [{ name: 'Encrypted Transformable credentials', extensions: ['tcredentials'] }]
      });
      if (canceled || !filePath) return { canceled: true };
      const encrypted = await encryptCredentials(collected.bundle, password);
      temporary = `${filePath}.${randomUUID()}.tmp`;
      await fsp.writeFile(temporary, encrypted, { mode: 0o600, flag: 'wx' });
      await fsp.rename(temporary, filePath);
      temporary = undefined;
      return { count: collected.count };
    } finally {
      if (temporary) await fsp.rm(temporary, { force: true }).catch(() => {});
      credentialTransferPending = false;
    }
  },
  importCredentials: async ({ password }) => {
    if (credentialTransferPending) throw new Error('Wait for the credential transfer to finish.');
    transferPassword(password);
    credentialTransferPending = true;
    const requireIdle = () => {
      if (activeBatch || loginPending || inventoryRefresh || pendingRequests > 1) {
        throw new Error('Wait for active operations to finish before importing credentials.');
      }
    };
    try {
      await restoreLogin;
      requireIdle();
      const { canceled, filePaths } = await dialog.showOpenDialog(window, {
        title: 'Import saved SSH credentials', properties: ['openFile'],
        filters: [{ name: 'Encrypted Transformable credentials', extensions: ['tcredentials'] }]
      });
      if (canceled || !filePaths?.[0]) return { canceled: true };
      const file = await fsp.open(filePaths[0], 'r');
      let contents;
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > maxFileBytes) throw new Error('Choose a credential transfer file up to 16 MB.');
        // Read a bounded snapshot even if another process grows the file.
        const bytes = Buffer.alloc(stat.size);
        let offset = 0;
        while (offset < bytes.length) {
          const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
          if (!bytesRead) break;
          offset += bytesRead;
        }
        contents = bytes.subarray(0, offset).toString('utf8');
      } finally { await file.close(); }
      const { bundle, count, passwords } = await decryptCredentials(contents, password);
      if (passwords && !secureStorageAvailable()) throw new Error('Secure storage is unavailable on this device.');
      const { response } = await dialog.showMessageBox(window, {
        type: 'question', title: 'Import saved SSH credentials',
        message: `Import ${count} saved SSH connection${count === 1 ? '' : 's'}?`,
        detail: `${passwords} saved sudo password${passwords === 1 ? '' : 's'} will be encrypted on this device.\n\n` +
          'Matching connections and supplied passwords will be updated. Other saved connections will be kept. ' +
          'Local servers will be added. Account credentials stay linked to their original account and API instance; sign in to that account to load its servers. ' +
          'Sessions for changed connections will close.',
        buttons: ['Cancel', 'Import credentials'], defaultId: 0, cancelId: 0, noLink: true
      });
      if (response !== 1) return { canceled: true };
      requireIdle();
      const previous = state;
      const next = mergeCredentials(state, bundle, value => safeStorage.encryptString(value).toString('base64'));
      const changed = [];
      for (const { id } of bundle.local) {
        if (previous.local.servers[id] && !sameConnection(previous.local.servers[id].profile, next.local.servers[id].profile)) changed.push(id);
      }
      for (const account of bundle.accounts) if (account.owner === owner) {
        for (const { id } of account.profiles) {
          if (previous.accounts[owner]?.profiles[id] && !sameConnection(previous.accounts[owner].profiles[id], next.accounts[owner].profiles[id])) changed.push(id);
        }
      }
      state = next;
      try { save(); }
      catch (error) { state = previous; throw error; }
      closeServerSessions(id => changed.includes(id));
      return { count, local: localInventory(), account: { ...accountInventory(), invalidated: changed } };
    } finally { credentialTransferPending = false; }
  },
  profile: ({ id, host, user, port, sudoPassword, removeSudoPassword, systemPrompt }) => {
    if (activeBatch) throw new Error('Wait for the batch to finish before changing profiles.');
    const item = server(id);
    if (item.local) throw new Error('Edit the local server to change its SSH profile.');
    const profile = { host, user, port, inventoryAddress: item.ip_address, systemPrompt: normalizeSystemPrompt(systemPrompt) };
    profileArgs(profile);
    const profiles = account().profiles;
    const previous = profiles[id];
    profiles[id] = withSudoPassword(profile, previous, sudoPassword, removeSudoPassword);
    try { save(); }
    catch (error) {
      if (previous) profiles[id] = previous;
      else delete profiles[id];
      throw error;
    }
    if (previous && !sameConnection(previous, profile)) {
      logRecorder.stopMatching(scope => scope.id === item.id);
    }
    return publicProfile(profile);
  },
  saveLocalServer: ({ id, title, host, user, port, sudoPassword, removeSudoPassword, systemPrompt }) => {
    if (id && managedSSH?.hasActive(connection(id).profile)) throw new Error('Refresh and finish the managed operation before editing this server.');
    if (activeBatch && id) throw new Error('Wait for the batch to finish before editing this server.');
    if (id && (!isLocalId(id) || !state.local.servers[id])) throw new Error('Local server is unavailable.');
    title = typeof title === 'string' ? title.trim() : '';
    if (!title || title.length > 120) throw new Error('Enter a server name of up to 120 characters.');
    if (typeof host !== 'string' || typeof user !== 'string' || typeof port !== 'string') {
      throw new Error('Enter a valid SSH profile.');
    }
    host = host.trim();
    const profile = { host, user: user.trim(), port: port.trim(), inventoryAddress: host,
      systemPrompt: normalizeSystemPrompt(systemPrompt) };
    profileArgs(profile);
    id ||= 'local:' + randomUUID();
    const servers = state.local.servers;
    const previous = servers[id];
    const connectionChanged = previous && !sameConnection(previous.profile, profile);
    withSudoPassword(profile, previous?.profile, sudoPassword, removeSudoPassword);
    servers[id] = { item: { id, title, ip_address: host, local: true },
      profile: previous && !connectionChanged && previous.profile.systemPrompt === profile.systemPrompt &&
        !sudoPassword && removeSudoPassword !== 'on' ? previous.profile : profile };
    try { save(); }
    catch (error) {
      if (previous) servers[id] = previous;
      else delete servers[id];
      throw error;
    }
    if (connectionChanged) closeServerSessions(serverId => serverId === id);
    return { id, local: localInventory() };
  },
  removeBackupServer: ({ id, owner: backupOwner }) => {
    requireBackupIdle();
    if (!backupOwner || backupOwner !== owner || isLocalId(id)) throw new Error('The selected account changed. Open the server settings again.');
    const item = server(id, backupOwner);
    const backup = state.serverBackups?.[backupOwner];
    const previousChats = state.chats;
    state.serverBackups[backupOwner] = {
      ...(backup || { owner: backupOwner, companyName }),
      servers: [...inventory.values()].filter(server => server.id !== item.id)
    };
    state.chats = state.chats.map(chat => chat.owner === backupOwner && chat.project === item.id
      ? { ...chat, project: '', owner: '' } : chat);
    try { save(); }
    catch (error) {
      if (backup) state.serverBackups[backupOwner] = backup;
      else delete state.serverBackups[backupOwner];
      state.chats = previousChats;
      throw error;
    }
    inventory.delete(item.id);
    if (token && signedInOwner === backupOwner) signedInInventory.delete(item.id);
    closeServerSessions(serverId => serverId === item.id, backupOwner);
    return { ...backupResult(), chats: state.chats };
  },
  removeLocalServer: ({ id }) => {
    if (pendingRequests > 1) throw new Error('Wait for active operations to finish before removing this server.');
    const servers = state.local.servers;
    if (!isLocalId(id) || !servers[id]) throw new Error('Local server is unavailable.');
    const previous = servers[id];
    if (managedSSH?.hasActive(previous.profile)) throw new Error('Finish the managed operation before removing this server.');
    delete servers[id];
    try { save(); }
    catch (error) { servers[id] = previous; throw error; }
    closeServerSessions(serverId => serverId === id);
    return localInventory();
  },
  chooseLocalFolder: async ({ directory }) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(window, {
      title: 'Choose a local folder',
      defaultPath: typeof directory === 'string' && path.isAbsolute(directory) ? directory : app.getPath('home'),
      properties: ['openDirectory']
    });
    return canceled ? null : filePaths[0] || null;
  },
  localList: async ({ directory }) => {
    const entries = await fsp.readdir(directory, { withFileTypes: true }).catch(error => {
      if (['EACCES', 'EPERM'].includes(error.code)) {
        throw new Error(process.platform === 'darwin'
          ? 'Permission denied for this folder. Use Choose folder to select it and allow access. If access is still blocked, enable folder access for Transformable (or Electron when running in development) in System Settings → Privacy & Security → Files and Folders, then try again.'
          : 'Permission denied for this folder. Choose another folder or check its access permissions.');
      }
      throw error;
    });
    return { directory, entries: await Promise.all(entries.map(async entry => {
      const stat = await fsp.lstat(path.join(directory, entry.name)).catch(() => null);
      return { name: entry.name, kind: entry.isDirectory() ? 'd' : entry.isSymbolicLink() ? 'l' : entry.isFile() ? '-' : '?', size: stat?.size, modified: stat?.mtime.toISOString() };
    })) };
  },
  remoteList: async ({ id, directory }) => {
    const target = connection(id);
    directory = directory === '.' ? directory : remotePath(directory);
    return remoteList(target.profile, directory, AbortSignal.timeout(20000));
  },
  createFolder: async ({ id, side, directory, name }) => {
    if (!['local', 'remote'].includes(side)) throw new Error('Invalid file pane.');
    const destination = childFolder(directory, name, side === 'remote');
    if (side === 'local') await createLocalFolder(directory, name);
    else {
      const target = connection(id);
      if (!await reviewServerAction(target, 'Create a folder via SFTP', destination, AbortSignal.timeout(180000))) return false;
      await createRemoteFolder(target.profile, directory, name, AbortSignal.timeout(30000));
    }
    return true;
  },
  deleteFolder: async ({ id, side, directory }) => {
    if (!['local', 'remote'].includes(side)) throw new Error('Invalid file pane.');
    directory = folderPath(directory, side === 'remote');
    const details = directory + '\n\nPermanently delete this folder and all files and subfolders inside it. This cannot be undone.';
    const options = { plainText: true, approvalLabel: 'Delete folder' };
    if (side === 'local') {
      if (!await reviewScript('Delete this local folder?', details, AbortSignal.timeout(180000), options)) return false;
      await deleteLocalFolder(directory);
    } else {
      const target = connection(id);
      if (!await reviewServerAction(target, 'Delete this folder via SFTP', details, AbortSignal.timeout(180000), options)) return false;
      await deleteRemoteFolder(target.profile, directory, AbortSignal.timeout(300000));
    }
    return true;
  },
  deleteEntries: async ({ id, side, directory, entries }) => {
    if (!['local', 'remote'].includes(side)) throw new Error('Invalid file pane.');
    const items = deletionEntries(directory, entries, side === 'remote');
    const target = side === 'remote' ? connection(id) : null;
    const details = items.map(item => `${item.kind === 'd' ? 'Folder' : item.kind === 'l' ? 'Symbolic link' : 'File'}: ${item.path}`).join('\n')
      + '\n\nPermanently delete these selected items. Folders include all files and subfolders inside them. Symbolic links are removed without deleting their targets. This cannot be undone.';
    const options = { plainText: true, approvalLabel: `Delete ${items.length} ${items.length === 1 ? 'item' : 'items'}` };
    const signal = AbortSignal.timeout(180000);
    const accepted = target
      ? await reviewServerAction(target, 'Delete selected items via SFTP', details, signal, options)
      : await reviewScript('Delete selected local items?', details, signal, options);
    if (!accepted) return false;
    const deleted = [], errors = [];
    for (const item of items) {
      try {
        if (target) {
          if (connection(id, target.owner).profile !== target.profile) throw new Error('SSH profile changed. Review a new proposal.');
          await deleteRemoteEntry(target.profile, item.path, item.kind, AbortSignal.timeout(300000));
        } else await deleteLocalEntry(item.path, item.kind);
        deleted.push(item.name);
      } catch (error) { errors.push({ name: item.name, message: error.message }); }
    }
    return { deleted, errors };
  },
  moveEntries: async ({ id, side, directory, destination, entries }) => {
    if (!['local', 'remote'].includes(side)) throw new Error('Invalid file pane.');
    const items = moveEntriesPlan(directory, destination, entries, side === 'remote');
    const target = side === 'remote' ? connection(id) : null;
    if (target) {
      const details = items.map(item => `${item.source}\n→ ${item.destination}`).join('\n\n')
        + '\n\nMove the selected items. Folders include all their contents. Existing destination names are refused.';
      if (!await reviewServerAction(target, 'Move selected items via SFTP', details, AbortSignal.timeout(180000),
        { plainText: true, approvalLabel: `Move ${items.length} ${items.length === 1 ? 'item' : 'items'}` })) return false;
    }
    const moved = [], errors = [];
    for (const item of items) {
      try {
        if (target) {
          if (connection(id, target.owner).profile !== target.profile) throw new Error('SSH profile changed. Review a new proposal.');
          await moveRemoteEntry(target.profile, item.source, item.destination, item.kind, AbortSignal.timeout(30000));
        } else await moveLocalEntry(item.source, item.destination, item.kind);
        moved.push(item.name);
      } catch (error) { errors.push({ name: item.name, message: error.message }); }
    }
    return { moved, errors };
  },
  localArchive: async selection => {
    const plan = localArchivePlan(selection);
    const creating = plan.operation === 'create';
    const details = plan.details + '\n\n' + plan.commands.map(command => command.source).join('\n');
    if (!await reviewScript(creating ? 'Create a local tar.gz archive?' : 'Extract local tar.gz archives?', details,
      AbortSignal.timeout(180000), { plainText: true, approvalLabel: creating ? 'Create archive' : 'Extract archives' })) return false;
    const completed = [], errors = [], warnings = [];
    for (const command of plan.commands) {
      try {
        const result = await runLocalArchive(command.source, AbortSignal.timeout(1800000));
        for (const message of result?.warnings || []) warnings.push({ name: command.name, message });
        completed.push(command.name);
      } catch (error) { errors.push({ name: command.name, message: error.message }); }
    }
    return { completed, errors, warnings };
  },
  remoteArchive: async ({ id, ...selection }) => {
    const plan = remoteArchivePlan(selection);
    const target = connection(id);
    const creating = plan.operation === 'create';
    const details = plan.details + '\n\n' + plan.commands.map(command => command.source).join('\n');
    if (!await reviewServerAction(target, creating ? 'Create a tar.gz archive' : 'Extract tar.gz archives', details,
      AbortSignal.timeout(180000), { plainText: true, approvalLabel: creating ? 'Create archive' : 'Extract archives' })) return false;
    const completed = [], errors = [], warnings = [];
    for (const command of plan.commands) {
      try {
        if (connection(id, target.owner).profile !== target.profile) throw new Error('SSH profile changed. Review a new proposal.');
        const result = await runRemoteArchive(target.profile, command.source, AbortSignal.timeout(1800000));
        for (const message of result?.warnings || []) warnings.push({ name: command.name, message });
        completed.push(command.name);
      } catch (error) { errors.push({ name: command.name, message: error.message }); }
    }
    return { completed, errors, warnings };
  },
  detectLogs: ({ id }) => detectLogs(connection(id).profile),
  readLog: ({ id, file }) => readLogWithSudoFallback(connection(id), remotePath(file)),
  listLogRecordings: ({ id }) => logRecorder.list(logScope(server(id))),
  startLogRecording: ({ id, file }) => {
    const target = connection(id);
    logRecorder.start(logScope(target.item), target.profile, file);
  },
  stopLogRecording: ({ id, recordingId }) => logRecorder.stop(logScope(server(id)), recordingId),
  copyLogRecording: ({ id, recordingId }) => clipboard.writeText(logRecorder.copyText(logScope(server(id)), recordingId)),
  transfer: async ({ id, transferId, direction, local, remote, kind = '-' }) => {
    const target = connection(id);
    if (direction !== 'upload' && direction !== 'download') throw new Error('Invalid transfer direction.');
    if (kind !== '-' && kind !== 'd') throw new Error('Choose a regular file or folder to transfer.');
    if (typeof local !== 'string' || !path.isAbsolute(local)) throw new Error('Enter an absolute local path.');
    const upload = direction === 'upload';
    remote = remotePath(remote);
    const paths = (upload ? 'From this Mac\n' + local + '\n\nTo the server\n' + remote
      : 'From the server\n' + remote + '\n\nTo this Mac\n' + local) + (kind === 'd'
        ? '\n\nCopy this folder and all its contents. The destination folder must not already exist.'
        : '\n\nThe destination may be replaced.');
    if (!await reviewServerAction(target, upload ? 'Upload via SFTP' : 'Download via SFTP',
      paths, AbortSignal.timeout(180000))) return false;
    const controller = new AbortController();
    transfers.set(transferId, controller);
    publish('transfer', { transferId, status: 'Transferring' });
    try {
      await (kind === 'd' ? transferDirectory : transferFile)(target.profile, direction, local, remote, {
        signal: controller.signal,
        onProgress: progress => publish('transfer', { transferId, status: 'Transferring', ...progress })
      });
      return true;
    }
    finally { transfers.delete(transferId); }
  },
  cancelTransfer: ({ transferId }) => transfers.get(transferId)?.abort(),
  processMonitorStart: ({ id, monitorId }) => {
    if (typeof monitorId !== 'string' || !/^[a-f0-9-]{36}$/.test(monitorId)) throw new Error('Invalid process monitor ID.');
    const { profile, owner: scopeOwner } = connection(id);
    stopProcessMonitor();
    const stop = startProcessMonitor(profile, update => {
      if (processMonitor?.id !== monitorId) return;
      if (update.error) stopProcessMonitor();
      else if (update.sample && !processMonitor.connected) {
        processMonitor.connected = true;
        publishSSHConnections();
      }
      publish('processMonitor', { monitorId, ...update });
    });
    processMonitor = { id: monitorId, serverId: id, owner: scopeOwner, connected: false, stop };
    publishSSHConnections();
  },
  processMonitorStop: ({ monitorId }) => {
    if (processMonitor?.id === monitorId) stopProcessMonitor();
  },
  terminalStart: ({ id }) => startTerminal(id).terminalId,
  terminalRebootStatus: async payload => {
    const { profile } = terminalConnection(payload);
    const result = await ssh(profile,
      "if [ -e /run/reboot-required ]; then printf 'required'; else printf 'not-required'; fi",
      { signal: AbortSignal.timeout(15000), limit: 4096 });
    if (result.code !== 0 || !sameConnection(profile, terminalConnection(payload).profile)) {
      throw new Error('Could not check reboot status.');
    }
    const status = result.stdout.trim();
    if (!['required', 'not-required'].includes(status)) throw new Error('Unknown reboot status.');
    return status === 'required';
  },
  terminalCheck: ({ id, terminalId, check }) => {
    const command = terminalChecks.get(check);
    if (!command) throw new Error('Unknown terminal check.');
    const target = terminalConnection({ id, terminalId });
    startRunTerminal(target.item, command.source, command.name, { owner: target.owner, runId: target.runId });
  },
  terminalReboot: async payload => {
    const resolve = () => payload.terminalId ? terminalConnection(payload)
      : { ...connection(payload.id, payload.owner ?? owner), runId: payload.runId };
    const target = resolve();
    const { response } = await dialog.showMessageBox(window, {
      type: 'warning',
      message: `Reboot ${targetName(target)}?`,
      detail: 'Runs sudo reboot in a new SSH session. A reboot interrupts active sessions and services.',
      buttons: ['Cancel', 'Reboot'],
      defaultId: 0,
      cancelId: 0
    });
    if (response !== 1) return;
    if (!sameConnection(target.profile, resolve().profile)) {
      throw new Error('The SSH profile changed. Review the reboot again.');
    }
    startRunTerminal(target.item, 'sudo reboot', 'sudo reboot', { owner: target.owner, runId: target.runId });
  },
  terminalCopy: ({ text }) => {
    if (typeof text !== 'string') throw new Error('Invalid terminal output.');
    clipboard.writeText(text);
  },
  terminalReady: ({ terminalId }) => {
    if (!pendingTerminalOutput.has(terminalId)) return;
    const { data } = pendingTerminalOutput.get(terminalId);
    pendingTerminalOutput.delete(terminalId);
    publish('terminal', { terminalId, data });
    publish('terminalSudoPrompt', { terminalId, prompt: terminals.get(terminalId)?.sudoPrompt ?? null });
  },
  terminalWrite: ({ terminalId, data }) => {
    const session = terminals.get(terminalId);
    if (!session) return;
    setSudoPrompt(terminalId, session, null);
    session.terminal.write(data);
  },
  terminalFillSudo: ({ terminalId, prompt }) => {
    const session = terminals.get(terminalId);
    if (!session?.sudoPrompt || session.sudoPrompt !== prompt) throw new Error('This sudo prompt is no longer active.');
    const { profile } = connection(session.serverId, session.owner);
    if (!sameConnection(session.profile, profile)) throw new Error('The SSH profile changed. Reopen the terminal to use its saved password.');
    const password = savedSudoPassword(profile);
    setSudoPrompt(terminalId, session, null);
    session.terminal.write(password + '\r');
  },
  terminalResize: ({ terminalId, cols, rows }) => { terminals.get(terminalId)?.terminal.resize(cols, rows); },
  terminalClose: ({ terminalId }) => {
    pendingTerminalOutput.delete(terminalId);
    const session = terminals.get(terminalId);
    terminals.delete(terminalId);
    publishSSHConnections();
    session?.terminal.kill();
  },
  batch: ({ ids = [], targets, parallel }) => batch(ids, parallel === true, targets),
  recheck: async ({ id }) => {
    const { profile } = connection(id);
    const result = await updates.probe(profile);
    return [result.stdout, result.stderr].filter(Boolean).join('\n') || 'Check ended with status ' + result.code;
  },
  stopBatch: () => { if (activeBatch) activeBatch.stopped = true; },
  decideScript: ({ id, accepted, preflightEnabled }) => {
    scriptReviews.get(id)?.(accepted === true,
      typeof preflightEnabled === 'boolean' ? preflightEnabled : undefined);
  },
  editScript: ({ id, revision, name, source }) => {
    const includeAccount = Boolean(owner);
    const current = findScript(id, includeAccount);
    if (current.revision !== revision) throw new Error('The script changed. Open the latest version and try again.');
    return editScript(current, name, source, includeAccount);
  },
  createScript: ({ name, source }) => {
    const script = { ...suggestedScript(name, source), id: randomUUID() };
    writeScript(script, state);
    return script;
  },
  deleteScript: ({ id, revision }) => {
    const current = findScript(id);
    if (current.kind === 'update') throw new Error('Preflight and upgrade scripts cannot be deleted.');
    if (current.revision !== revision) throw new Error('The script changed. Open the latest version and try again.');
    const scopes = owner ? [state, account()] : [state];
    const previous = scopes.map(scope => scope.scripts);
    const deleted = state.deletedScripts;
    for (const scope of scopes) {
      scope.scripts = { ...scope.scripts };
      delete scope.scripts[id];
    }
    // Bundled scripts need a persisted marker to keep them removed after restart.
    state.deletedScripts = { ...deleted, [id]: true };
    try { save(); }
    catch (error) {
      scopes.forEach((scope, index) => { scope.scripts = previous[index]; });
      state.deletedScripts = deleted;
      throw error;
    }
    const remaining = scriptList();
    publish('scripts', { scripts: remaining });
    return remaining;
  },
  runScripts: async ({ id, revision, serverIds = [], targets: refs, runId, preflightEnabled }) => {
    const includeAccount = Boolean(owner);
    const script = findScript(id, includeAccount);
    if ((script.kind !== 'saved' && script.id !== updateScripts.preflight.id) || script.revision !== revision) {
      throw new Error('Select the latest runnable script.');
    }
    const targets = selectedConnections(serverIds, refs);
    if (!targets.length) throw new Error('Select at least one server.');
    const names = targets.map(refs ? fleetTargetName : targetName);
    const isReboot = script.id === rebootScript.id;
    const plan = scriptPreflight(script);
    const enabled = plan?.mode === 'required' || (plan?.mode === 'optional' &&
      (typeof preflightEnabled === 'boolean' ? preflightEnabled : plan.defaultEnabled));
    const signal = AbortSignal.timeout(180000);
    const approved = await reviewScript('Run ' + script.name + ' on ' + targets.length + ' server' +
      (targets.length === 1 ? '?' : isReboot ? 's in parallel?' : 's?'), script.source, signal,
      { targets: names, terminalOnly: !isReboot,
        preflight: plan && { mode: plan.mode, description: plan.description, enabled } });
    if (!approved) return false;
    await Promise.all(targets.map(async target => {
      const serverId = target.item.id;
      const emit = details => publish('scriptRunRow', { runId, serverId,
        targetKey: refs ? fleetKey(serverId, target.owner) : serverId, ...details });
      let result;
      try {
        result = await runSavedScript(script, target, includeAccount, AbortSignal.timeout(enabled ? 180000 : 155000),
          { preflight: enabled ? plan : null, run: { runId, onProgress: emit } });
      } catch (error) {
        result = { status: error.name === 'AbortError' || error.name === 'TimeoutError' ? 'Timed out' : 'Failed', output: error.message };
      }
      emit(result);
    }));
    return true;
  },
  chats: ({ chats }) => {
    // Remote-origin records are host-owned. A renderer autosave from before an
    // SSE update must neither erase nor replace them or their durable retry keys.
    const remote = state.chats.filter(item => item.remote);
    const ids = new Set(remote.map(item => item.id));
    const previous = state.chats;
    state.chats = [...chats.filter(item => !item.remote && !ids.has(item.id)), ...remote];
    try { save(); } catch (error) { state.chats = previous; throw error; }
  },
  remoteDesktopMessage: ({ id, content, idempotencyKey, model }) => {
    const item = state.chats.find(item => item.id === id && item.remote);
    if (!item) throw new Error('Conversation not found.');
    return remoteChat.desktopSubmit(id, { content, idempotencyKey, model });
  },
  deleteRemoteConversation: ({ id }) => {
    const item = state.chats.find(item => item.id === id && item.remote);
    if (!item) return;
    if (['queued', 'streaming', 'awaiting_approval'].includes(item.generation?.status)) throw new Error('Stop the reply before deleting this conversation.');
    // Keep a tombstone and its keys so an old retry cannot create a generation.
    // Hiding on desktop does not transfer access to another device.
    const previous = state.chats;
    state.chats = state.chats.map(chat => chat.id === id ? { ...chat, desktopHidden: true } : chat);
    try { save(); } catch (error) { state.chats = previous; throw error; }
  },
  saveModelSettings: ({ baseUrl, defaultModelId, systemPrompt }) => {
    if (typeof defaultModelId !== 'string') throw new Error('Enter a valid model ID.');
    const nextBaseUrl = typeof baseUrl === 'string' && !baseUrl.trim() ? '' : normalizeModelBaseUrl(baseUrl);
    const nextModelId = defaultModelId.trim();
    const nextPrompt = normalizeSystemPrompt(systemPrompt) || defaultSystemPrompt;
    const previous = { modelBaseUrl: state.modelBaseUrl, defaultModelId: state.defaultModelId, systemPrompt: state.systemPrompt };
    if (nextBaseUrl === (previous.modelBaseUrl ?? '') && nextModelId === (previous.defaultModelId ?? '') &&
        nextPrompt === (previous.systemPrompt || defaultSystemPrompt)) {
      return modelSettings();
    }
    state.modelBaseUrl = nextBaseUrl || undefined;
    state.defaultModelId = nextModelId || undefined;
    state.systemPrompt = nextPrompt === defaultSystemPrompt ? undefined : nextPrompt;
    try { save(); }
    catch (error) { Object.assign(state, previous); throw error; }
    return modelSettings();
  },
  modelList: async () => {
    const { baseUrl, defaultModelId } = modelSettings();
    try {
      const models = await listModels(baseUrl);
      return { model: defaultModel(models, defaultModelId), models };
    } catch (error) { return { model: defaultModel([], defaultModelId), models: [], error: error.message }; }
  },
  chat: payload => {
    if (state.chats.some(item => item.id === payload.id && item.remote)) throw new Error('Use the persisted conversation message action.');
    return desktopChat(payload);
  },
  stopChat: ({ id, generationId }) => state.chats.some(item => item.id === id && item.remote)
    ? remoteChat.desktopStop(id, generationId) : stopChat(id)
};

function focusMainWindow() {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}
app.on('second-instance', focusMainWindow);
app.on('activate', focusMainWindow);

if (!app.requestSingleInstanceLock()) {
  console.log('Transformable is already running. Quit the existing app before starting this checkout.');
  app.quit();
}
else app.whenReady().then(() => {
  const iconPath = path.join(__dirname, 'app-icon.png');
  if (app.dock) {
    app.dock.setIcon(iconPath);
    // The standard macOS About panel takes its icon from the app bundle.
    const menu = Menu.getApplicationMenu();
    const appMenu = menu.items.find(item => item.role === 'appmenu').submenu;
    const aboutIndex = appMenu.items.findIndex(item => item.role === 'about');
    const about = appMenu.items[aboutIndex];
    about.visible = false;
    appMenu.insert(aboutIndex, new MenuItem({
      label: about.label,
      click: async () => {
        const { response } = await dialog.showMessageBox(window, {
          message: app.name,
          detail: `Version ${app.getVersion()}`,
          icon: iconPath,
          buttons: ['OK', 'Visit transformable.app'],
          cancelId: 0
        });
        if (response === 1) {
          try {
            await shell.openExternal('https://transformable.app/');
          } catch {
            dialog.showErrorBox('Could not open the website', 'Open https://transformable.app/ in your browser.');
          }
        }
      }
    }));
    Menu.setApplicationMenu(menu);
  } else {
    app.setAboutPanelOptions({ iconPath });
  }
  storage = path.join(app.getPath('userData'), 'state.json');
  logRecorder = createLogRecorder(path.join(app.getPath('userData'), 'log-recordings'),
    id => publish('logRecordingsChanged', { id }));
  try { state = JSON.parse(fs.readFileSync(storage, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; state = { accounts: {}, chats: [] }; }
  state.local ??= { servers: {}, runs: [] };
  migrateBackups(state);
  const backup = state.serverBackups[state.activeBackupOwner] || Object.values(state.serverBackups).at(-1);
  if (backup) {
    owner = backup.owner;
    inventory = new Map(backup.servers.map(item => [item.id, item]));
  }
  for (const account of [state.local, ...Object.values(state.accounts)]) {
    for (const run of account.runs) for (const row of run.rows) {
      if (['Queued','Preflight'].includes(row.phase)) row.phase = 'Canceled';
      if (['Starting','Refreshing indexes','Checking proposed changes','Installing','Verifying'].includes(row.phase)) row.phase = 'Outcome unknown';
    }
  }
  managedSSH = createManagedSSH({
    directory: path.join(app.getPath('userData'), 'managed-ssh'), connection,
    async inspectInteractive(ref, source) {
      const target = connection(ref.id, ref.owner);
      let output = '';
      const session = startRunTerminal(target.item, source, 'Inspect prerequisites', {
        owner: target.owner, onOutput: chunk => { output = (output + chunk).slice(-128 * 1024); }
      });
      const result = await session.completion;
      if (result.disconnected || result.signal) throw new Error('Interactive inspection disconnected before completion. Read its terminal output and reconnect.');
      if (result.exitCode !== 0) throw new Error('Interactive inspection exited with status ' + result.exitCode + '. Read its terminal output.');
      return { output, interactive: true };
    },
    encrypt(value) {
      if (!secureStorageAvailable()) throw new Error('Secure storage is required for saved deployment configuration.');
      return safeStorage.encryptString(value).toString('base64');
    },
    decrypt: value => safeStorage.decryptString(Buffer.from(value, 'base64')),
    busy: profile => Boolean(activeBatch || [...terminals.values()].some(item => item.scriptRunning && sameConnection(item.profile, profile)) || remoteControl?.hasActiveRuns()),
    approve: async detail => (await dialog.showMessageBox(window, { type: 'warning', title: 'Review SSH operation', message: 'Run this operation on the selected server?', detail, buttons: ['Cancel', 'Run operation'], defaultId: 0, cancelId: 0, noLink: true })).response === 1
  });
  restoreLogin = restoreRememberedLogin();
  try {
    remoteChat = createRemoteChat({
      getChats: () => state.chats,
      commit(chats, changed) {
        const previous = state.chats;
        state.chats = chats;
        try { save(); } catch (error) { state.chats = previous; throw error; }
        if (changed) publish('remoteChatChanged', { chat: changed });
      },
      authorize: (...args) => remoteService().authorizeChat(...args),
      target: key => remoteCatalog().servers.find(item => item.key === key),
      requiresDesktopApproval: id => remoteService().chatRequiresDesktopApproval(id),
      execute: (payload, context) => desktopChat(payload, context),
      stop: stopChat,
      emit: (...args) => remoteControl?.chatEvent(...args)
    });
    remoteControl = createRemoteControl({
      chat: remoteChat,
      monitorProcesses: startRemoteProcessMonitor,
      directory: path.join(app.getPath('userData'), 'remote-control'),
      catalog: remoteCatalog,
      notify: () => publish('remoteControlChanged', {}),
      review: ({ client, target, script }, signal) => reviewScript(
        client.name + ' requests ' + script.name + ' on ' + target.title + '?', script.source, signal,
        { targets: [target.group + ' · ' + target.title], plainText: true }),
      async executeScript({ script, target, runId, onOutput, onProgress, authorize }) {
        if (loginPending || inventoryRefresh || disconnectPending || credentialTransferPending) throw new Error('Wait for desktop account changes to finish.');
        const current = findScript(script.id, Boolean(script.owner), script.owner);
        if (scriptVersion(current) !== script.version) throw new Error('The script changed. Approve its new version in Electron.');
        const selected = connection(target.serverId, target.owner);
        pendingRequests++;
        try {
          return await runSavedScript(current, selected, Boolean(script.owner), AbortSignal.timeout(180000),
            { scriptOwner: script.owner, run: { runId, remote: true, onOutput, onProgress, authorize }, preflight: scriptPreflight(current) });
        } finally { pendingRequests--; }
      },
      openTerminal: (target, { terminalId }) => {
        if (loginPending || disconnectPending || credentialTransferPending) throw new Error('Wait for desktop account changes to finish.');
        return startTerminal(target.serverId, { owner: target.owner, terminalId }).terminalId;
      },
      writeTerminal: (terminalId, data) => {
        terminalConnection({ terminalId });
        actions.terminalWrite({ terminalId, data });
      },
      resizeTerminal: (terminalId, cols, rows) => actions.terminalResize({ terminalId, cols, rows }),
      closeTerminal: terminalId => actions.terminalClose({ terminalId }),
      async terminalStatus(terminalId) {
        const target = terminalConnection({ terminalId });
        return { hasSudoPassword: Boolean(target.profile.encryptedSudoPassword),
          rebootRequired: await actions.terminalRebootStatus({ terminalId }) };
      },
      fillTerminalSudo(terminalId, prompt) {
        terminalConnection({ terminalId });
        actions.terminalFillSudo({ terminalId, prompt });
      },
      async rebootTerminal({ terminalId, signal, authorize, createTerminal }) {
        authorize();
        const target = terminalConnection({ terminalId });
        const approved = await reviewServerAction(target, 'Reboot server', 'sudo reboot', signal,
          { sourceLabel: 'Shell command', approvalLabel: 'Reboot server',
            detail: 'Runs sudo reboot in a new SSH session. A reboot interrupts active sessions and services.' });
        signal.throwIfAborted();
        authorize();
        if (!approved) return {};
        const nextId = createTerminal();
        startRunTerminal(target.item, 'sudo reboot', 'sudo reboot', { owner: target.owner, terminalId: nextId });
        return { terminalId: nextId };
      }
    });
    remoteControl.restore().then(() => publish('remoteControlChanged', {})).catch(error => console.warn('Remote control:', error.message));
  } catch (error) {
    remoteControlError = 'Remote control could not start: ' + error.message;
    console.warn(remoteControlError);
  }
  ipcMain.handle('desktop:request', async (event, action, payload) => {
    if (!window || window.isDestroyed() || event.sender !== window.webContents || !event.senderFrame ||
      event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== pathToFileURL(entry).href ||
      !Object.hasOwn(actions, action)) throw new Error('Invalid desktop request.');
    if (disconnectPending) throw new Error('Wait for the instance switch to finish.');
    pendingRequests++;
    try { return await actions[action](payload ?? {}); }
    finally { pendingRequests--; }
  });
  window = new BrowserWindow({
    width: 1380, height: 910, minWidth: 780, minHeight: 580, titleBarStyle: 'hiddenInset', backgroundColor: '#151412',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: true }
  });
  const dashboardSession = session.fromPartition(dashboard.partition);
  const dashboardOrigin = new URL(dashboard.url).origin;
  dashboardSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  dashboardSession.setPermissionCheckHandler(() => false);
  dashboardSession.webRequest.onBeforeRequest((details, callback) => {
    const url = URL.parse(details.url);
    callback({ cancel: details.resourceType === 'mainFrame' &&
      (url?.protocol !== 'https:' || url.origin !== dashboardOrigin || Boolean(url.username || url.password)) });
  });
  window.webContents.on('will-attach-webview', (event, preferences, params) => {
    if (params.src !== dashboard.url || params.partition !== dashboard.partition) {
      event.preventDefault();
      return;
    }
    delete preferences.preload;
    Object.assign(preferences, {
      session: dashboardSession, sandbox: true, contextIsolation: true, webSecurity: true,
      nodeIntegration: false, nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false,
      allowRunningInsecureContent: false, webviewTag: false
    });
  });
  window.webContents.on('did-attach-webview', (_event, guest) => {
    guest.setWindowOpenHandler(() => ({ action: 'deny' }));
    const keepOnDashboard = event => {
      const url = URL.parse(event.url);
      if (event.isMainFrame && (url?.protocol !== 'https:' || url.origin !== dashboardOrigin)) event.preventDefault();
    };
    guest.on('will-navigate', keepOnDashboard);
    guest.on('will-redirect', keepOnDashboard);
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url === appUpdate?.url || url === 'https://testflight.apple.com/join/fXQMPsxP') {
      shell.openExternal(url).catch(() => dialog.showErrorBox('Could not open link', `Open ${url} in your browser.`));
    }
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.on('close', event => {
    if (activeBatch) { event.preventDefault(); activeBatch.stopped = true; }
  });
  window.on('closed', stopProcessMonitor);
  window.webContents.on('did-start-loading', stopProcessMonitor);
  window.webContents.on('render-process-gone', stopProcessMonitor);
  window.loadFile(entry);
  if (process.argv.includes('--smoke-test')) {
    window.webContents.once('did-finish-load', async () => {
      try {
        const result = await window.webContents.executeJavaScript(
          'window.desktop.request("initialize").then(result => Boolean(result.home && document.querySelector(".composer")))'
        );
        if (!result) throw new Error('Renderer or preload did not initialize.');
        console.log('Electron renderer and preload passed.');
        if (process.argv.includes('--smoke-apps')) {
          if (!/^\/(?:private\/)?tmp\//.test(app.getPath('userData'))) throw new Error('Apps smoke test requires an isolated /tmp profile.');
          const smoke = require('./managed-ui-smoke.cjs');
          await window.webContents.executeJavaScript('(' + smoke.toString() + ')()');
          await fsp.writeFile('/tmp/transformable-apps-smoke.png', (await window.webContents.capturePage()).toPNG());
          console.log('Apps accordion and optional-service controls passed.');
        }
        setTimeout(() => app.exit(0), 300);
      } catch (error) { console.error(error); app.exit(1); }
    });
  } else if (app.isPackaged) {
    void refreshAppUpdate();
    const timer = setInterval(refreshAppUpdate, 60 * 60 * 1000);
    timer.unref();
    window.once('closed', () => clearInterval(timer));
  }
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  if (activeBatch) { event.preventDefault(); activeBatch.stopped = true; }
  else {
    try { remoteControl?.shutdown(); }
    catch (error) { console.warn('Could not save remote-control shutdown:', error.message); }
    logRecorder?.stopMatching(() => true);
  }
});
