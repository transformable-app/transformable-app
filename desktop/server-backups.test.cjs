const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { migrateBackups, backupList } = require('./server-backups.cjs');

const item = (title = 'First server') => ({ id: '10', title, ip_address: title + '.example' });
const profile = host => ({ host, inventoryAddress: host, encryptedSudoPassword: 'secret' });
const initialState = () => ({
  local: { servers: {}, runs: [] }, chats: [{ id: 'chat', owner: 'one', project: '10' }],
  accounts: { one: { profiles: { '10': profile('one') }, runs: [] },
    two: { profiles: { '10': profile('two') }, runs: [] } }
});

function harness(initial = initialState()) {
  const mainPath = path.join(__dirname, 'main.cjs');
  const localRequire = createRequire(mainPath);
  const controls = { confirm: 1, confirmations: 0, forgotten: 0, apiCalls: [], probes: [], events: [], ptys: [],
    saved: undefined, killed: [], failSave: false, pending: 1 };
  const context = vm.createContext({
    Buffer, URL, AbortSignal, console, process, setTimeout, clearTimeout, __dirname, initial, controls, testItem: item,
    require(name) {
      if (name === 'electron') return {
        app: { setPath() {}, getPath: () => '/tmp', setName() {}, requestSingleInstanceLock: () => false, quit() {}, on() {} },
        dialog: { showMessageBox: async () => {
          controls.confirmations++;
          controls.beforeConfirm?.();
          return { response: controls.confirm };
        } },
        safeStorage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'keychain',
          decryptString: value => value.toString() }
      };
      if (name === 'node:fs') return { ...fs, readFileSync(file, ...args) {
        if (file === '/tmp/remembered-login') return Buffer.from(JSON.stringify(controls.remembered));
        return fs.readFileSync(file, ...args);
      } };
      if (name === './updates.cjs') return { ...localRequire(name), probe: async profile => {
        controls.probes.push(profile.host);
        return { code: controls.probeCode ?? 20, stdout: 'Blocked for test', stderr: '' };
      } };
      if (name === './transport.cjs') return { ...localRequire(name), ssh: async profile => {
        controls.probes.push(profile.host);
        return { code: 0, stdout: 'not-required', stderr: '' };
      } };
      if (name === 'node-pty') return { spawn(binary, args) {
        const pty = { args, writes: [], kill() {}, write(value) { pty.writes.push(value); },
          onData(listener) { pty.emit = listener; }, onExit() {} };
        controls.ptys.push(pty);
        return pty;
      } };
      return localRequire(name);
    }
  });
  vm.runInContext(fs.readFileSync(mainPath, 'utf8') + `
    state = initial;
    migrateBackups(state);
    pendingRequests = 1;
    save = () => {
      if (controls.failSave) throw new Error('Disk full');
      controls.saved = JSON.parse(JSON.stringify(state));
    };
    forgetLogin = () => { controls.forgotten++; };
    logRecorder = { stopMatching() {} };
    window = { isDestroyed: () => false, webContents: { send: (channel, event) => controls.events.push(event) } };
    reviewScript = async () => { controls.beforeScriptReview?.(); return true; };
    api = async (endpoint, payload, bearer, origin) => {
      controls.apiCalls.push({ endpoint, bearer, origin });
      if (endpoint === '/api/login') return { access_token: 'token', user: { id: controls.userId || 'one' } };
      if (endpoint === '/api/user') return { company_name: controls.companyName || 'One Ltd' };
      if (endpoint === '/api/servers/index') return { list: controls.serverList || [testItem()], last_page: 1 };
      throw new Error('Unexpected test endpoint: ' + endpoint);
    };
    globalThis.harness = { actions, state, replaceInventory, accountInventory, restoreRememberedLogin, connection,
      signedIn() {
        token = 'token'; signedInOwner = owner; signedInInventory = inventory;
        state.apiOrigin = 'https://self.example'; companyName = state.serverBackups[owner].companyName;
      },
      pending(value) { pendingRequests = value; },
      terminal(id, scopeOwner = owner, terminalId = id) {
        terminals.set(terminalId, { serverId: id, owner: scopeOwner, terminal: { kill() { controls.killed.push(terminalId); } } });
      }
    };
  `, context, { filename: mainPath });
  return { ...context.harness, controls };
}

test('sign-in automatically saves company titles for each account before persisting', async () => {
  const app = harness();
  const form = { email: 'test@example.com', password: 'test', instance: 'self-hosted', host: 'https://self.example' };
  const first = await app.actions.login(form);
  assert.equal(first.account.backups[0].companyName, 'One Ltd');
  assert.equal(app.controls.saved.serverBackups[first.account.owner].companyName, 'One Ltd');
  await app.actions.disconnect();
  app.controls.userId = 'two';
  app.controls.companyName = 'Two Ltd';
  const second = await app.actions.login(form);
  assert.equal(second.account.backups.length, 2);
  assert.equal(app.controls.saved.serverBackups[first.account.owner].companyName, 'One Ltd');
  assert.equal(app.controls.saved.serverBackups[second.account.owner].companyName, 'Two Ltd');
});

test('migrates the previous single backup without losing its inventory', () => {
  const state = initialState();
  state.serverBackup = { owner: 'one', servers: [item()] };
  migrateBackups(state);
  assert.equal(state.activeBackupOwner, 'one');
  assert.equal(state.serverBackup, undefined);
  assert.deepEqual(state.serverBackups.one.servers, [item()]);
  assert.equal(backupList(state)[0].companyName, 'Account one');
  migrateBackups(state);
  assert.equal(backupList(state).length, 1);
});

test('keeps company backups across accounts, refreshes and reloads, with profiles scoped by owner', async () => {
  const app = harness();
  app.replaceInventory(new Map([['10', item()]]), 'one', 'One Ltd');
  app.replaceInventory(new Map([['10', item('Second server')]]), 'two', 'Two Ltd');
  const refreshed = app.replaceInventory(new Map([['10', item('Updated server')]]), 'two');
  assert.equal(refreshed.backups.length, 2);
  assert.equal(refreshed.backups.find(backup => backup.owner === 'two').companyName, 'Two Ltd');
  assert.equal(app.controls.saved.serverBackups.one.servers[0].title, 'First server');
  const reloaded = harness(app.controls.saved);
  const result = await reloaded.actions.selectBackup({ owner: 'one' });
  assert.equal(result.account.servers[0].title, 'First server');
  assert.equal(result.account.profiles['10'].host, 'one');
  assert.equal(result.account.profiles['10'].encryptedSudoPassword, undefined);
  assert.equal(result.account.profiles['10'].hasSudoPassword, true);
  assert.equal(reloaded.controls.saved.activeBackupOwner, 'one');
  assert.ok(!JSON.stringify(result.account.backups).includes('secret'));
});

test('separates accounts on different API instances even with identical user and server IDs', () => {
  const app = harness();
  app.replaceInventory(new Map([['10', item()]]), 'one', 'Cloud');
  const selfHosted = JSON.stringify(['https://self.example', 'one']);
  const result = app.replaceInventory(new Map([['10', item('Self-hosted')]]), selfHosted, 'Self-hosted');
  assert.equal(result.backups.length, 2);
  assert.equal(app.state.serverBackups.one.companyName, 'Cloud');
  assert.equal(app.state.serverBackups[selfHosted].companyName, 'Self-hosted');
});

test('switching backups preserves sign-in without confirmation and uses the new SSH scope', async () => {
  const app = harness();
  app.replaceInventory(new Map([['10', item()]]), 'one', 'One Ltd');
  app.replaceInventory(new Map([['10', item('Second server')]]), 'two', 'Two Ltd');
  app.terminal('10');
  app.terminal('local:keep');
  app.signedIn();
  app.controls.confirm = 0;
  const result = await app.actions.selectBackup({ owner: 'one' });
  assert.equal(result.signedIn, true);
  assert.equal(result.companyName, 'Two Ltd');
  assert.equal(result.account.companyName, 'One Ltd');
  assert.equal(result.account.connectedAccount.owner, 'two');
  assert.equal(result.account.owner, 'one');
  assert.deepEqual(app.controls.killed, ['10']);
  assert.equal(result.account.profiles['10'].host, 'one');
  assert.equal(app.controls.confirmations, 0);
  assert.equal(app.controls.forgotten, 0);
  const returned = await app.actions.selectBackup({ owner: 'two' });
  assert.equal(returned.signedIn, true);
  assert.equal(returned.account.profiles['10'].host, 'two');
});

test('refresh updates only the signed-in inventory while another backup remains selected', async () => {
  const app = harness();
  app.replaceInventory(new Map([['10', item()]]), 'one', 'One Ltd');
  app.replaceInventory(new Map([['10', item('Second server')]]), 'two', 'Two Ltd');
  app.signedIn();
  await app.actions.selectBackup({ owner: 'one' });
  app.terminal('10');
  app.controls.serverList = [item('Refreshed live server')];
  const result = await app.actions.refresh();
  assert.equal(result.owner, 'one');
  assert.equal(result.servers[0].title, 'First server');
  assert.equal(result.profiles['10'].host, 'one');
  assert.equal(result.connectedAccount.owner, 'two');
  assert.equal(result.connectedAccount.servers[0].title, 'Refreshed live server');
  assert.equal(result.backups.find(backup => backup.owner === 'two').companyName, 'Two Ltd');
  assert.equal(result.backups.find(backup => backup.owner === 'two').servers[0].title, 'Refreshed live server');
  assert.equal(app.controls.saved.activeBackupOwner, 'one');
  assert.equal(app.controls.saved.serverBackups.one.servers[0].title, 'First server');
  assert.equal(app.controls.killed.length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(app.controls.apiCalls)), [
    { endpoint: '/api/servers/index', bearer: 'token', origin: 'https://self.example' }
  ]);
  const returned = await app.actions.selectBackup({ owner: 'two' });
  assert.equal(returned.account.servers[0].title, 'Refreshed live server');
});

test('SSH checks and batches on a foreign backup use its credentials without refreshing through the login', async () => {
  const state = initialState();
  state.accounts.one.profiles['10'] = profile('one.example');
  state.accounts.two.profiles['10'] = profile('two.example');
  const app = harness(state);
  app.replaceInventory(new Map([['10', item('one')]]), 'one', 'One Ltd');
  app.replaceInventory(new Map([['10', item('two')]]), 'two', 'Two Ltd');
  app.signedIn();
  await app.actions.selectBackup({ owner: 'one' });
  await app.actions.recheck({ id: '10' });
  await app.actions.batch({ ids: ['10'] });
  assert.deepEqual(app.controls.probes, ['one.example', 'one.example']);
  assert.equal(app.controls.apiCalls.length, 0);
  assert.equal(state.accounts.one.runs.length, 1);
  assert.equal(state.accounts.two.runs.length, 0);
  await app.actions.selectBackup({ owner: 'two' });
  await app.actions.recheck({ id: '10' });
  assert.equal(app.controls.probes.at(-1), 'two.example');
});

test('remembered sign-in restores the API account without replacing the selected foreign backup', async () => {
  const app = harness();
  app.replaceInventory(new Map([['10', item()]]), 'one', 'One Ltd');
  app.replaceInventory(new Map([['10', item('Second server')]]), 'two', 'Two Ltd');
  const reloaded = harness(app.controls.saved);
  await reloaded.actions.selectBackup({ owner: 'one' });
  reloaded.controls.remembered = { origin: 'https://self.example',
    owner: JSON.stringify(['https://self.example', 'two']), token: 'remembered-token' };
  reloaded.controls.companyName = 'Two Ltd';
  await reloaded.restoreRememberedLogin();
  const result = await reloaded.actions.initialize();
  assert.equal(result.signedIn, true);
  assert.equal(result.account.owner, 'one');
  assert.equal(result.account.profiles['10'].host, 'one');
  assert.equal(result.account.connectedAccount.owner, reloaded.controls.remembered.owner);
  assert.equal(result.companyName, 'Two Ltd');
  assert.equal(reloaded.controls.saved.activeBackupOwner, 'one');
});

test('deleting a section removes only that backup and persists without deleting credentials or chats', async () => {
  const app = harness();
  app.replaceInventory(new Map([['10', item()]]), 'one', 'One Ltd');
  app.replaceInventory(new Map([['10', item()]]), 'two', 'Two Ltd');
  app.controls.confirm = 0;
  assert.equal((await app.actions.deleteBackup({ owner: 'one' })).canceled, true);
  assert.ok(app.state.serverBackups.one);
  app.controls.confirm = 1;
  const result = await app.actions.deleteBackup({ owner: 'one' });
  assert.equal(result.account.owner, 'two');
  assert.equal(app.controls.saved.serverBackups.one, undefined);
  assert.ok(app.controls.saved.serverBackups.two);
  assert.equal(app.state.accounts.one.profiles['10'].host, 'one');
  assert.equal(app.state.chats.length, 1);
});

test('deleting an active offline backup clears its context and closes its sessions', async () => {
  const app = harness();
  app.replaceInventory(new Map([['10', item()]]), 'one', 'One Ltd');
  app.terminal('10');
  const result = await app.actions.deleteBackup({ owner: 'one' });
  assert.equal(result.account.owner, undefined);
  assert.equal(result.account.servers.length, 0);
  assert.deepEqual(app.controls.killed, ['10']);
  assert.equal(app.controls.saved.activeBackupOwner, undefined);
});

test('deleting a connected backup keeps the live account and refresh can recreate its backup', async () => {
  const app = harness();
  app.replaceInventory(new Map([['10', item()]]), 'one', 'One Ltd');
  app.signedIn();
  const result = await app.actions.deleteBackup({ owner: 'one' });
  assert.equal(result.signedIn, true);
  assert.equal(result.account.owner, 'one');
  assert.equal(result.account.backups.length, 0);
  assert.equal(result.account.servers.length, 1);
  const refreshed = app.replaceInventory(new Map([['10', item()]]), 'one');
  assert.equal(refreshed.backups.length, 1);
  assert.equal(refreshed.backups[0].companyName, 'One Ltd');
});

test('a deleted connected backup remains accessible after selecting another account', async () => {
  const app = harness();
  app.replaceInventory(new Map([['10', item()]]), 'one', 'One Ltd');
  app.replaceInventory(new Map([['10', item('Second server')]]), 'two', 'Two Ltd');
  app.signedIn();
  await app.actions.deleteBackup({ owner: 'two' });
  await app.actions.selectBackup({ owner: 'one' });
  const result = await app.actions.selectBackup({ owner: 'two' });
  assert.equal(result.signedIn, true);
  assert.equal(result.account.owner, 'two');
  assert.equal(result.account.servers[0].title, 'Second server');
  assert.equal(result.account.backups.length, 1);
});

test('deleting a selected foreign backup clears only its SSH context and keeps the login', async () => {
  const app = harness();
  app.replaceInventory(new Map([['10', item()]]), 'one', 'One Ltd');
  app.replaceInventory(new Map([['10', item('Second server')]]), 'two', 'Two Ltd');
  app.signedIn();
  await app.actions.selectBackup({ owner: 'one' });
  app.terminal('10');
  const result = await app.actions.deleteBackup({ owner: 'one' });
  assert.equal(result.signedIn, true);
  assert.equal(result.companyName, 'Two Ltd');
  assert.equal(result.account.owner, undefined);
  assert.equal(result.account.connectedAccount.owner, 'two');
  assert.equal(result.account.servers.length, 0);
  assert.deepEqual(app.controls.killed, ['10']);
});

test('failed saves roll back deletion and switching without signing out', async () => {
  const app = harness();
  app.replaceInventory(new Map([['10', item()]]), 'one', 'One Ltd');
  app.replaceInventory(new Map([['10', item()]]), 'two', 'Two Ltd');
  app.signedIn();
  app.controls.failSave = true;
  await assert.rejects(app.actions.deleteBackup({ owner: 'two' }), /Disk full/);
  assert.ok(app.state.serverBackups.two);
  assert.equal(app.state.activeBackupOwner, 'two');
  await assert.rejects(app.actions.selectBackup({ owner: 'one' }), /Disk full/);
  assert.equal(app.state.activeBackupOwner, 'two');
  assert.equal(app.accountInventory().owner, 'two');
  app.controls.failSave = false;
  const result = await app.actions.selectBackup({ owner: 'two' });
  assert.equal(result.signedIn, true);
});

test('rejects busy operations and backups changed during confirmation', async () => {
  const app = harness();
  app.replaceInventory(new Map([['10', item()]]), 'one', 'One Ltd');
  app.pending(2);
  await assert.rejects(app.actions.deleteBackup({ owner: 'one' }), /active operations/);
  app.pending(1);
  app.controls.beforeConfirm = () => { app.state.serverBackups.one = { ...app.state.serverBackups.one }; };
  await assert.rejects(app.actions.deleteBackup({ owner: 'one' }), /backup changed/);
  assert.ok(app.state.serverBackups.one);
});

test('removing one backup server persists its removal and moves only its chats to General Chats', () => {
  const app = harness();
  app.state.chats.push({ id: 'other-chat', owner: 'two', project: '10' });
  app.replaceInventory(new Map([['10', item()], ['20', { ...item('Keep'), id: '20' }]]), 'one', 'One Ltd');
  app.replaceInventory(new Map([['10', item('Other account')]]), 'two', 'Two Ltd', false);
  app.terminal('10', 'one', 'removed');
  app.terminal('10', 'two', 'other-account');
  app.terminal('20', 'one', 'other-server');
  const result = app.actions.removeBackupServer({ id: '10', owner: 'one' });
  assert.deepEqual(Array.from(result.account.servers, server => server.id), ['20']);
  assert.deepEqual(Array.from(app.controls.saved.serverBackups.one.servers, server => server.id), ['20']);
  assert.equal(app.controls.saved.serverBackups.two.servers[0].id, '10');
  assert.equal(app.controls.saved.chats[0].project, '');
  assert.equal(app.controls.saved.chats[0].owner, '');
  assert.equal(app.controls.saved.chats[1].project, '10');
  assert.equal(app.controls.saved.chats[1].owner, 'two');
  assert.equal(result.chats[0].id, 'chat');
  assert.equal(app.state.accounts.one.profiles['10'].host, 'one');
  assert.deepEqual(app.controls.killed, ['removed']);
  assert.equal(result.account.fleet.servers.some(server => server.owner === 'one' && server.serverId === '10'), false);
  assert.equal(app.controls.apiCalls.length, 0);
});

test('removing a connected server clears the live list until refresh restores it', async () => {
  const app = harness();
  app.replaceInventory(new Map([['10', item()]]), 'one', 'One Ltd');
  app.signedIn();
  const result = app.actions.removeBackupServer({ id: '10', owner: 'one' });
  assert.equal(result.signedIn, true);
  assert.equal(result.account.connectedAccount.servers.length, 0);
  assert.equal(result.account.servers.length, 0);
  assert.equal(result.account.fleet.servers.length, 0);
  assert.equal(app.controls.saved.serverBackups.one.servers.length, 0);
  const refreshed = await app.actions.refresh();
  assert.equal(refreshed.servers.length, 1);
});

test('a failed server removal restores the backup and chats and keeps sessions open', () => {
  const app = harness();
  app.replaceInventory(new Map([['10', item()]]), 'one', 'One Ltd');
  app.signedIn();
  app.terminal('10');
  const previousBackup = app.state.serverBackups.one;
  const previousChats = app.state.chats;
  app.controls.failSave = true;
  assert.throws(() => app.actions.removeBackupServer({ id: '10', owner: 'one' }), /Disk full/);
  assert.equal(app.state.serverBackups.one, previousBackup);
  assert.equal(app.state.chats, previousChats);
  assert.equal(app.accountInventory().servers.length, 1);
  assert.equal(app.accountInventory().connectedAccount.servers.length, 1);
  assert.equal(app.controls.killed.length, 0);
});

test('server removal rejects a stale account, missing server and busy operations', () => {
  const app = harness();
  app.replaceInventory(new Map([['10', item()]]), 'one', 'One Ltd');
  assert.throws(() => app.actions.removeBackupServer({ id: '10', owner: 'two' }), /account changed/);
  assert.throws(() => app.actions.removeBackupServer({ id: 'missing', owner: 'one' }), /unavailable/);
  assert.throws(() => app.actions.removeBackupServer({ id: 'local:keep', owner: 'one' }), /account changed/);
  app.pending(2);
  assert.throws(() => app.actions.removeBackupServer({ id: '10', owner: 'one' }), /active operations/);
  assert.equal(app.state.serverBackups.one.servers.length, 1);
});

function fleetHarness() {
  const state = initialState();
  state.accounts.one.profiles['10'] = profile('one.example');
  state.accounts.two.profiles['10'] = profile('two.example');
  state.accounts.one.profiles['10'].encryptedSudoPassword = Buffer.from('one-password').toString('base64');
  state.accounts.two.profiles['10'].encryptedSudoPassword = Buffer.from('two-password').toString('base64');
  state.local.servers['local:keep'] = { item: { id: 'local:keep', title: 'Local server', local: true, ip_address: 'local.example' },
    profile: profile('local.example') };
  const app = harness(state);
  app.replaceInventory(new Map([['10', item('one')]]), 'one', 'One Ltd');
  app.replaceInventory(new Map([['10', item('two')]]), 'two', 'Two Ltd');
  app.signedIn();
  app.controls.serverList = [item('two')];
  return app;
}

const fleetRefs = [{ id: '10', owner: 'one' }, { id: '10', owner: 'two' }, { id: 'local:keep', owner: '' }];
const marker = pty => '\x1b]' + pty.args.at(-1).match(/transformable-[0-9a-f-]+:/)[0];
const tick = () => new Promise(resolve => setImmediate(resolve));

test('history reboot uses the selected backup and run without an existing terminal', async () => {
  const app = fleetHarness();
  await app.actions.terminalReboot({ id: '10', owner: 'one', runId: 'blocked-run' });
  assert.equal(app.controls.confirmations, 1);
  assert.equal(app.controls.ptys.at(-1).args.at(-2), 'one.example');
  const session = app.controls.events.find(event => event.type === 'scriptTerminal');
  assert.equal(session.owner, 'one');
  assert.equal(session.runId, 'blocked-run');
});

test('history reboot respects cancellation and rejects a changed profile after confirmation', async () => {
  const app = fleetHarness();
  const payload = { id: '10', owner: 'one', runId: 'blocked-run' };
  app.controls.confirm = 0;
  await app.actions.terminalReboot(payload);
  assert.equal(app.controls.ptys.length, 0);
  app.controls.confirm = 1;
  app.controls.beforeConfirm = () => {
    app.state.accounts.one.profiles['10'] = { ...app.state.accounts.one.profiles['10'], host: 'changed.example' };
  };
  await assert.rejects(app.actions.terminalReboot(payload), /SSH profile changed/);
  assert.equal(app.controls.ptys.length, 0);
});

test('Fleet inventory includes every backup and local server with unique IDs and public profiles', () => {
  const app = fleetHarness();
  const fleet = app.accountInventory().fleet;
  assert.equal(fleet.servers.length, 3);
  assert.equal(new Set(fleet.servers.map(item => item.id)).size, 3);
  assert.equal(fleet.servers.find(item => item.owner === 'one').group, 'One Ltd');
  assert.equal(fleet.profiles[JSON.stringify(['one', '10'])].host, 'one.example');
  assert.equal(fleet.profiles[JSON.stringify(['two', '10'])].host, 'two.example');
  assert.ok(!JSON.stringify(fleet).includes('encryptedSudoPassword'));
  assert.ok(!JSON.stringify(fleet).includes('one-password'));
});

test('Fleet scripts run matching IDs from different accounts concurrently with their own terminal credentials', async () => {
  const app = fleetHarness();
  const script = (await app.actions.initialize()).scripts.find(script => script.name === 'system-update-check.sh');
  const run = app.actions.runScripts({ ...script, targets: [...fleetRefs, fleetRefs[0]], runId: 'mixed', preflightEnabled: false });
  await tick();
  assert.equal(app.controls.ptys.length, 3);
  assert.deepEqual(app.controls.ptys.map(pty => pty.args.at(-2)), ['one.example', 'two.example', 'local.example']);
  const sessions = app.controls.events.filter(event => event.type === 'scriptTerminal');
  assert.deepEqual(sessions.map(event => event.owner), ['one', 'two', '']);
  for (const index of [0, 1]) {
    const pty = app.controls.ptys[index];
    pty.emit(marker(pty) + 'sudo\x07');
    const prompt = app.controls.events.filter(event => event.type === 'terminalSudoPrompt'
      && event.terminalId === sessions[index].terminalId).at(-1).prompt;
    app.actions.terminalFillSudo({ terminalId: sessions[index].terminalId, prompt });
    assert.equal(pty.writes.at(-1), (index === 0 ? 'one-password' : 'two-password') + '\r');
  }
  app.controls.ptys.forEach(pty => pty.emit(marker(pty) + '000\x07'));
  assert.equal(await run, true);
  const completed = app.controls.events.filter(event => event.type === 'scriptRunRow' && event.status === 'Exit 0');
  assert.equal(new Set(completed.map(event => event.targetKey)).size, 3);
  assert.equal(app.accountInventory().owner, 'two');
  assert.equal(app.controls.forgotten, 0);
  assert.equal(app.controls.apiCalls.length, 0);
  await app.actions.terminalRebootStatus({ terminalId: sessions[0].terminalId });
  assert.equal(app.controls.probes.at(-1), 'one.example');
  app.actions.terminalCheck({ terminalId: sessions[0].terminalId, check: 'failed-services' });
  assert.equal(app.controls.ptys.at(-1).args.at(-2), 'one.example');
  assert.equal(app.controls.events.filter(event => event.type === 'scriptTerminal').at(-1).runId, 'mixed');
});

test('Fleet upgrades keep per-account history, merge matching IDs, and refresh only the connected account', async () => {
  const app = fleetHarness();
  app.controls.probeCode = 0;
  const run = app.actions.batch({ targets: fleetRefs, parallel: true });
  await tick();
  assert.equal(app.controls.ptys.length, 3);
  assert.deepEqual(app.controls.ptys.map(pty => pty.args.at(-2)), ['one.example', 'two.example', 'local.example']);
  app.controls.ptys.forEach(pty => pty.emit(marker(pty) + '000\x07'));
  await run;
  assert.equal(app.state.accounts.one.runs[0].rows.length, 1);
  assert.equal(app.state.accounts.two.runs[0].rows.length, 1);
  assert.equal(app.state.local.runs[0].rows.length, 1);
  const result = await app.actions.initialize();
  assert.equal(result.runs[0].rows.length, 3);
  assert.equal(new Set(result.runs[0].rows.map(row => row.key)).size, 3);
  assert.ok(result.runs[0].rows.every(row => row.phase === 'Succeeded'));
  assert.equal(app.controls.apiCalls.length, 1);
  assert.equal(app.controls.apiCalls[0].bearer, 'token');
  assert.equal(result.account.owner, 'two');
});

test('Fleet selection rejects unknown backups and refuses changed credentials before execution', async () => {
  const app = fleetHarness();
  const script = (await app.actions.initialize()).scripts.find(script => script.name === 'system-update-check.sh');
  await assert.rejects(app.actions.runScripts({ ...script, targets: [{ id: '10', owner: 'missing' }] }), /unavailable/);
  app.controls.beforeScriptReview = () => {
    app.state.accounts.one.profiles['10'] = { ...profile('changed.example'), inventoryAddress: 'one.example' };
  };
  assert.equal(await app.actions.runScripts({ ...script, targets: [fleetRefs[0]], runId: 'changed', preflightEnabled: false }), true);
  assert.equal(app.controls.ptys.length, 0);
  assert.match(app.controls.events.filter(event => event.type === 'scriptRunRow').at(-1).output, /profile changed/);
});
