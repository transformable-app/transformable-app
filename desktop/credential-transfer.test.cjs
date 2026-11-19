const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { collectCredentials, encryptCredentials, decryptCredentials, mergeCredentials } = require('./credential-transfer.cjs');

const password = 'test transfer password 🔑';
const connection = (host = 'test.example', extra = {}) => ({ host, user: 'forge', port: '22', inventoryAddress: host, ...extra });
function sourceState() {
  return {
    local: { servers: { 'local:test': { item: { id: 'local:test', title: 'Local test' },
      profile: connection('local.example', { encryptedSudoPassword: 'source:local-secret', systemPrompt: 'Private prompt' }) } }, runs: [] },
    accounts: {
      '7': { profiles: { '10': connection('cloud.example', { encryptedSudoPassword: 'source:cloud-secret' }) }, runs: [] },
      '["https://api.example","7"]': { profiles: { '10': connection('selfhost.example') }, runs: [] }
    },
    chats: [{ content: 'Private chat' }], scripts: {}, apiOrigin: 'https://api.example', token: 'must-not-export'
  };
}
const collect = state => collectCredentials(state, profile => profile.encryptedSudoPassword.replace('source:', ''));
const emptyState = () => ({ local: { servers: {}, runs: [] }, accounts: {}, chats: [] });

test('exports all account scopes and local credentials without unrelated state', async () => {
  const collected = collect(sourceState());
  assert.equal(collected.count, 3);
  assert.equal(collected.passwords, 2);
  assert.equal(collected.bundle.accounts[1].owner, '["https://api.example","7"]');
  const serialized = JSON.stringify(collected.bundle);
  for (const secret of ['source:', 'Private prompt', 'Private chat', 'must-not-export']) assert.ok(!serialized.includes(secret));
  const first = await encryptCredentials(collected.bundle, password);
  const second = await encryptCredentials(collected.bundle, password);
  assert.notEqual(first, second);
  for (const secret of ['local-secret', 'cloud-secret', 'forge', 'cloud.example']) assert.ok(!first.includes(secret));
  const result = await decryptCredentials(first, password);
  assert.deepEqual(result, collected);
});

test('rejects wrong passwords, tampering, unknown versions, and weak transfer passwords', async () => {
  const bundle = collect(sourceState()).bundle;
  await assert.rejects(encryptCredentials(bundle, 'short'), /at least 12/);
  const encrypted = await encryptCredentials(bundle, password);
  await assert.rejects(decryptCredentials(encrypted, 'incorrect password'), /incorrect.*damaged/);
  const changed = JSON.parse(encrypted);
  const bytes = Buffer.from(changed.data, 'base64');
  bytes[0] ^= 1;
  changed.data = bytes.toString('base64');
  await assert.rejects(decryptCredentials(JSON.stringify(changed), password), /incorrect.*damaged/);
  changed.version = 999;
  await assert.rejects(decryptCredentials(JSON.stringify(changed), password), /not supported/);
  await assert.rejects(decryptCredentials('{', password), /Choose a Transformable/);
  await assert.rejects(decryptCredentials('x'.repeat(16 * 1024 * 1024 + 1), password), /size limit/);
});

test('reencrypts on the destination and preserves unrelated data and account scope', () => {
  const target = emptyState();
  target.local.servers['local:keep'] = { item: { title: 'Keep' }, profile: connection('keep.example') };
  target.accounts['7'] = { profiles: {}, runs: ['existing history'], scripts: { keep: {} } };
  const before = JSON.stringify(target);
  const result = mergeCredentials(target, collect(sourceState()).bundle, value => 'destination:' + value);
  assert.equal(JSON.stringify(target), before);
  assert.equal(result.local.servers['local:test'].profile.encryptedSudoPassword, 'destination:local-secret');
  assert.equal(result.accounts['7'].profiles['10'].encryptedSudoPassword, 'destination:cloud-secret');
  assert.equal(result.accounts['["https://api.example","7"]'].profiles['10'].host, 'selfhost.example');
  assert.deepEqual(result.accounts['7'].runs, ['existing history']);
  assert.ok(result.accounts['7'].scripts.keep);
  assert.ok(result.local.servers['local:keep']);
  const repeated = mergeCredentials(result, collect(sourceState()).bundle, value => 'destination:' + value);
  assert.deepEqual(repeated, result);
});

test('keeps destination passwords only for unchanged connections when the import has no password', () => {
  const target = sourceState();
  target.local.servers['local:test'].profile.systemPrompt = 'Keep this prompt';
  const bundle = collect(sourceState()).bundle;
  delete bundle.local[0].profile.sudoPassword;
  delete bundle.accounts[0].profiles[0].profile.sudoPassword;
  bundle.accounts[0].profiles[0].profile.user = 'deploy';
  const result = mergeCredentials(target, bundle, value => 'destination:' + value);
  assert.equal(result.local.servers['local:test'].profile.encryptedSudoPassword, 'source:local-secret');
  assert.equal(result.local.servers['local:test'].profile.systemPrompt, 'Keep this prompt');
  assert.equal(result.accounts['7'].profiles['10'].encryptedSudoPassword, undefined);
});

test('rejects invalid connections, duplicates, unsafe keys, and invalid passwords before merging', () => {
  for (const mutate of [
    bundle => { bundle.local[0].profile.host = '-bad'; },
    bundle => { bundle.local[0].profile.user = 'bad user'; },
    bundle => { bundle.local[0].profile.port = '65536'; },
    bundle => { bundle.local[0].profile.sudoPassword = 'bad\npassword'; },
    bundle => { bundle.local[0].profile.sudoPassword = '🔑'.repeat(257); },
    bundle => { bundle.local.push(bundle.local[0]); },
    bundle => { bundle.accounts[0].profiles.push(bundle.accounts[0].profiles[0]); },
    bundle => { bundle.accounts[0].owner = '__proto__'; },
    bundle => { bundle.accounts[0].profiles[0].id = 'constructor'; },
    bundle => { bundle.accounts[0].profiles[0].id = 'local:wrong-scope'; }
  ]) {
    const bundle = collect(sourceState()).bundle;
    mutate(bundle);
    const target = emptyState();
    assert.throws(() => mergeCredentials(target, bundle, () => assert.fail('must validate before encrypting')), /invalid credential/);
    assert.deepEqual(target, emptyState());
  }
  assert.throws(() => collect(emptyState()), /no saved SSH credentials/);
});

// Exercise the actual desktop actions with temporary files and a fake OS key store.
// No live app state, account, or SSH connection is accessed.
async function desktopHarness(t, initial = sourceState()) {
  for (const profile of [
    ...Object.values(initial.local.servers).map(entry => entry.profile),
    ...Object.values(initial.accounts).flatMap(account => Object.values(account.profiles))
  ]) if (profile.encryptedSudoPassword) {
    profile.encryptedSudoPassword = Buffer.from(profile.encryptedSudoPassword).toString('base64');
  }
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'transformable-transfer-test-'));
  t.after(() => fsp.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'credentials.tcredentials');
  const storagePath = path.join(directory, 'state.json');
  const controls = { confirm: 1, available: true, failSave: false, cancelSave: false, cancelOpen: false, killed: [] };
  const dialog = {
    showSaveDialog: async () => ({ canceled: controls.cancelSave, filePath }),
    showOpenDialog: async () => ({ canceled: controls.cancelOpen, filePaths: [filePath] }),
    showMessageBox: async () => { controls.beforeConfirm?.(); return { response: controls.confirm }; }
  };
  const mainPath = path.join(__dirname, 'main.cjs');
  const localRequire = createRequire(mainPath);
  const context = vm.createContext({ Buffer, URL, AbortSignal, console, process, setTimeout,
    __dirname, require: name => {
      if (name === 'electron') return { app: { setPath() {}, getPath: () => directory, setName() {},
        requestSingleInstanceLock: () => false, quit() {}, on() {} }, dialog,
        safeStorage: { isEncryptionAvailable: () => controls.available, getSelectedStorageBackend: () => 'gnome_libsecret',
          encryptString: value => Buffer.from('destination:' + value),
          decryptString: value => value.toString().replace(/^source:/, '') } };
      if (name === 'node:fs') return { ...fs, writeFileSync: (...args) => {
        if (controls.failSave) throw new Error('Simulated disk failure');
        return fs.writeFileSync(...args);
      } };
      return localRequire(name);
    }, initial, storagePath, controls });
  vm.runInContext(fs.readFileSync(mainPath, 'utf8') + `
    state = initial; storage = storagePath; owner = '7'; pendingRequests = 1;
    inventory = new Map([['10', { id: '10', title: 'Cloud test', ip_address: 'cloud.example' }]]);
    globalThis.harness = { actions, getState: () => state,
      busy: value => { activeBatch = value; },
      terminal: id => terminals.set(id, { serverId: id, terminal: { kill: () => controls.killed.push(id) } }) };
  `, context, { filename: mainPath });
  return { ...context.harness, controls, filePath, storagePath };
}

test('desktop export/import uses encrypted files and keeps secrets out of renderer results', async t => {
  const harness = await desktopHarness(t);
  const exported = await harness.actions.exportCredentials({ password });
  assert.equal(exported.count, 3);
  assert.equal((await fsp.stat(harness.filePath)).mode & 0o777, 0o600);
  const result = await harness.actions.importCredentials({ password });
  assert.equal(result.count, 3);
  assert.ok(result.local.profiles['local:test'].hasSudoPassword);
  assert.ok(result.account.profiles['10'].hasSudoPassword);
  assert.ok(!JSON.stringify(result).includes('secret'));
  assert.equal(harness.getState().local.servers['local:test'].profile.encryptedSudoPassword,
    Buffer.from('destination:local-secret').toString('base64'));
  assert.equal(JSON.parse(await fsp.readFile(harness.storagePath, 'utf8')).accounts['7'].profiles['10'].user, 'forge');
});

test('desktop cancellation, incorrect password, and unavailable secure storage leave state unchanged', async t => {
  const harness = await desktopHarness(t);
  const initial = JSON.stringify(harness.getState());
  harness.controls.cancelSave = true;
  assert.equal((await harness.actions.exportCredentials({ password })).canceled, true);
  assert.equal(fs.existsSync(harness.filePath), false);
  harness.controls.cancelSave = false;
  await harness.actions.exportCredentials({ password });
  harness.controls.confirm = 0;
  assert.equal((await harness.actions.importCredentials({ password })).canceled, true);
  await assert.rejects(harness.actions.importCredentials({ password: 'wrong transfer password' }), /incorrect/);
  harness.controls.available = false;
  await assert.rejects(harness.actions.importCredentials({ password }), /Secure storage is unavailable/);
  assert.equal(JSON.stringify(harness.getState()), initial);
  assert.equal(fs.existsSync(harness.storagePath), false);
});

test('desktop import rolls back on persistence failure and rechecks active operations after review', async t => {
  const harness = await desktopHarness(t);
  await harness.actions.exportCredentials({ password });
  const initial = harness.getState();
  harness.controls.failSave = true;
  await assert.rejects(harness.actions.importCredentials({ password }), /disk failure/);
  assert.equal(harness.getState(), initial);
  harness.controls.failSave = false;
  harness.controls.beforeConfirm = () => harness.busy(true);
  await assert.rejects(harness.actions.importCredentials({ password }), /active operations/);
  assert.equal(harness.getState(), initial);
  harness.busy(false);
  harness.controls.beforeConfirm = undefined;
  assert.equal((await harness.actions.importCredentials({ password })).count, 3);
});

test('desktop import closes sessions only for changed connections', async t => {
  const harness = await desktopHarness(t);
  const bundle = collect(sourceState()).bundle;
  bundle.accounts[0].profiles[0].profile.user = 'deploy';
  await fsp.writeFile(harness.filePath, await encryptCredentials(bundle, password));
  harness.terminal('10');
  harness.terminal('local:test');
  const result = await harness.actions.importCredentials({ password });
  assert.deepEqual(harness.controls.killed, ['10']);
  assert.equal(JSON.stringify(result.account.invalidated), '["10"]');
});
