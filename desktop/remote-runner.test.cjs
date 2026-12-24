const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { scriptVersion } = require('./remote-control.cjs');

function harness() {
  const mainPath = path.join(__dirname, 'main.cjs');
  const localRequire = createRequire(mainPath);
  const controls = { started: [], closed: [], claimed: false, preflightCalls: 0, preflight: async () => {
    controls.preflightCalls++;
    return null;
  },
    reboot: async (profile, source, signal, progress, request) => request('prepared request'),
    output: 'output', completion: { exitCode: 0 }, processMonitors: [] };
  const context = vm.createContext({
    Buffer, URL, AbortSignal, console, process, setTimeout, clearTimeout, __dirname, controls,
    require(name) {
      if (name === 'electron') return { app: { setPath() {}, getPath: () => '/tmp', setName() {},
        requestSingleInstanceLock: () => false, quit() {}, on() {} } };
      if (name === './script-preflight.cjs') return { checkScriptPreflight: (...args) => controls.preflight(...args) };
      if (name === './reboot.cjs') return { reboot: (...args) => controls.reboot(...args) };
      if (name === './process-monitor.cjs') return { startProcessMonitor: (profile, emit) => {
        const monitor = { profile, emit, stopped: false };
        controls.processMonitors.push(monitor);
        return () => { monitor.stopped = true; };
      } };
      return localRequire(name);
    }
  });
  vm.runInContext(fs.readFileSync(mainPath, 'utf8') + `
    state = { scripts: {}, chats: [], local: { servers: {}, runs: [] }, accounts: {}, serverBackups: {} };
    for (const id of ['one', 'two']) {
      const item = { id: '1', title: id, ip_address: id + '.example' };
      state.accounts[id] = { profiles: { '1': { host: item.ip_address, inventoryAddress: item.ip_address } }, runs: [], scripts: {} };
      state.serverBackups[id] = { owner: id, companyName: id, servers: [item] };
    }
    owner = 'two';
    inventory = new Map(state.serverBackups.two.servers.map(item => [item.id, item]));
    remoteControl = { ownsRunningTarget: () => controls.claimed, hasActiveRuns: () => controls.claimed };
    save = () => {};
    startRunTerminal = (item, source, name, options) => {
      controls.started.push({ item, source, name, options });
      options.onOutput?.(controls.output);
      return { terminalId: 'test-terminal', completion: Promise.resolve(controls.completion) };
    };
    actions.terminalClose = ({terminalId}) => controls.closed.push(terminalId);
    globalThis.harness = { actions, remoteCatalog, state, runSavedScript, connection, startRemoteProcessMonitor,
      script: () => scripts(true, 'one').find(item => item.name === 'system-update-check.sh'),
      rebootScript: () => scripts(true, 'one').find(item => item.name === 'reboot-with-post-checks.sh'),
      batchActive(value) { activeBatch = value; } };
  `, context, { filename: mainPath });
  return { ...context.harness, controls };
}

test('remote catalog scopes identical server IDs and script versions without exposing SSH credentials', () => {
  const app = harness();
  app.state.accounts.one.profiles['1'].encryptedSudoPassword = 'secret';
  const catalog = app.remoteCatalog();
  assert.equal(catalog.servers.length, 2);
  assert.equal(new Set(catalog.servers.map(item => item.key)).size, 2);
  assert.ok(catalog.scripts.some(item => item.owner === 'one'));
  assert.ok(catalog.scripts.some(item => item.owner === 'two'));
  assert.ok(!JSON.stringify(catalog).includes('encryptedSudoPassword'));
  const original = catalog.scripts.find(item => item.owner === 'one' && item.id === app.script().id);
  const updated = { ...app.script(), source: 'echo edited', revision: 'new' };
  app.state.accounts.one.scripts[updated.id] = updated;
  const changed = app.remoteCatalog().scripts.find(item => item.key === original.key);
  assert.notEqual(changed.version, original.version);
  assert.equal(changed.version, scriptVersion(updated));
});

test('mobile runner uses the explicit account, sends output, and closes its shell after the script', async () => {
  const app = harness();
  const script = app.script(), output = [];
  let authorized = 0;
  const result = await app.runSavedScript(script, app.connection('1', 'one'), true, new AbortController().signal,
    { scriptOwner: 'one', run: { remote: true, runId: 'mobile', authorize: () => authorized++, onOutput: data => output.push(data), onProgress() {} } });
  assert.equal(result.status, 'Exit 0');
  assert.equal(app.controls.started[0].options.owner, 'one');
  assert.equal(app.controls.started[0].options.allowSavedSudo, true);
  assert.deepEqual(output, ['output']);
  assert.deepEqual(app.controls.closed, ['test-terminal']);
  assert.ok(authorized > 0);
});

test('desktop scripts retain their terminal and do not enable automatic sudo entry', async () => {
  const app = harness();
  await app.runSavedScript(app.script(), app.connection('1', 'one'), true, new AbortController().signal,
    { scriptOwner: 'one', run: { runId: 'desktop', onProgress() {} } });
  assert.equal(app.controls.started[0].options.allowSavedSudo, false);
  assert.deepEqual(app.controls.closed, []);
});

test('built-in reboot skips generic preflight and starts its request in the interactive terminal', async () => {
  const app = harness();
  const script = app.rebootScript();
  app.controls.reboot = async (profile, source, signal, progress, request) => {
    await request('prepared request');
    return { status: 'Reboot request failed', output: 'sudo denied' };
  };
  const result = await app.runSavedScript(script, app.connection('1', 'one'), true, new AbortController().signal,
    { scriptOwner: 'one', run: { runId: 'desktop-reboot', onProgress() {} } });
  assert.equal(result.status, 'Reboot request failed');
  assert.equal(app.controls.preflightCalls, 0);
  assert.equal(app.controls.started.length, 1);
  assert.equal(app.controls.started[0].source, 'prepared request');
  assert.equal(app.controls.started[0].options.allowSavedSudo, false);
});

test('mobile runner enforces required preflight and rechecks grants after preflight', async () => {
  const app = harness();
  const script = app.remoteCatalog().scripts.find(item => item.owner === 'one' && item.name === 'dist-upgrade.sh');
  const saved = require('./scripts.cjs').library().find(item => item.id === script.id);
  let allowed = true;
  app.controls.preflight = async () => { allowed = false; return null; };
  await assert.rejects(app.runSavedScript(saved, app.connection('1', 'one'), true, new AbortController().signal,
    { scriptOwner: 'one', run: { remote: true, runId: 'mobile', authorize() { if (!allowed) throw new Error('Revoked'); }, onProgress() {} } }), /Revoked/);
  assert.equal(app.controls.started.length, 0);
});

test('mobile requests and desktop batches cannot overlap, and desktop scripts respect an active mobile run', async () => {
  const app = harness();
  app.batchActive({});
  await assert.rejects(app.runSavedScript(app.script(), app.connection('1', 'one'), true, new AbortController().signal,
    { scriptOwner: 'one', run: { remote: true, onProgress() {} } }), /desktop script or batch/);
  app.batchActive(undefined);
  app.controls.claimed = true;
  await assert.rejects(app.runSavedScript(app.script(), app.connection('1', 'one'), true, new AbortController().signal,
    { scriptOwner: 'one', run: { onProgress() {} } }), /mobile script/);
  await assert.rejects(app.actions.batch({ ids: [] }), /mobile scripts/);
});

test('Ubuntu upgrade appears in each mobile account with the current version', () => {
  const app = harness();
  const { updateScripts } = require('./scripts.cjs');
  const upgrades = app.remoteCatalog().scripts.filter(script => script.name === 'ubuntu-upgrade.sh');
  assert.equal(upgrades.length, 2);
  assert.equal(new Set(upgrades.map(script => script.key)).size, 2);
  assert.ok(upgrades.every(script => script.version === scriptVersion(updateScripts.upgrade)));
});

for (const [completion, status] of [
  [{ exitCode: 0 }, 'Succeeded'], [{ exitCode: 10 }, 'Reboot required'],
  [{ exitCode: 20 }, 'Blocked'], [{ exitCode: 1 }, 'Failed'],
  [{ exitCode: 0, disconnected: true }, 'Outcome unknown']
]) test('mobile Ubuntu upgrade reports ' + status + ' and closes the script shell', async () => {
  const app = harness();
  const { updateScripts } = require('./scripts.cjs');
  const phases = [], output = [];
  let preflightCount = 0;
  app.controls.completion = completion;
  app.controls.output = '@phase Installing\npackage output\n';
  app.controls.preflight = async plan => {
    assert.equal(plan.mode, 'required');
    assert.equal(plan.probe, require('./updates.cjs').preflight);
    preflightCount++;
    return null;
  };
  const result = await app.runSavedScript(updateScripts.upgrade, app.connection('1', 'one'), true,
    new AbortController().signal, { scriptOwner: 'one',
      run: { remote: true, onProgress: value => phases.push(value.status), onOutput: data => output.push(data) } });
  assert.equal(preflightCount, 1);
  assert.equal(result.status, status);
  assert.match(result.output, /package output/);
  assert.deepEqual(phases, ['Running preflight', 'Installing']);
  assert.deepEqual(output, [app.controls.output]);
  assert.equal(app.controls.started[0].source, updateScripts.upgrade.source);
  assert.equal(app.controls.started[0].options.owner, 'one');
  assert.equal(app.controls.started[0].options.allowSavedSudo, true);
  assert.deepEqual(app.controls.closed, ['test-terminal']);
});

test('Ubuntu upgrade cannot bypass required preflight or revoked authority', async () => {
  const app = harness();
  const { updateScripts } = require('./scripts.cjs');
  const options = { scriptOwner: 'one', preflight: null, run: { remote: true, onProgress() {} } };
  app.controls.preflight = async () => 'Reboot required before updates';
  const result = await app.runSavedScript(updateScripts.upgrade, app.connection('1', 'one'), true,
    new AbortController().signal, options);
  assert.equal(result.status, 'Blocked by preflight');
  let allowed = true;
  app.controls.preflight = async () => { allowed = false; return null; };
  options.run.authorize = () => { if (!allowed) throw new Error('Revoked'); };
  await assert.rejects(app.runSavedScript(updateScripts.upgrade, app.connection('1', 'one'), true,
    new AbortController().signal, options), /Revoked/);
  assert.equal(app.controls.started.length, 0);
});

test('a remote chat upgrade blocks desktop batches and scripts until completion', async () => {
  const app = harness();
  const { updateScripts } = require('./scripts.cjs');
  let finish;
  app.controls.completion = new Promise(resolve => { finish = resolve; });
  const running = app.runSavedScript(updateScripts.upgrade, app.connection('1', 'one'), true,
    new AbortController().signal, { scriptOwner: 'one', run: { remote: true, onProgress() {} } });
  await new Promise(setImmediate);
  assert.equal(app.controls.started.length, 1);
  await assert.rejects(app.actions.batch({ ids: [] }), /mobile scripts/);
  await assert.rejects(app.runSavedScript(app.script(), app.connection('1', 'one'), true,
    new AbortController().signal, { scriptOwner: 'one', run: { onProgress() {} } }), /mobile script/);
  finish({ exitCode: 0 });
  await running;
  await assert.rejects(app.actions.batch({ ids: [] }), /Select at least one server/);
});

test('remote process collector uses the explicit account without replacing the desktop monitor', () => {
  const app = harness(), received = [];
  app.actions.processMonitorStart({ id: '1', monitorId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' });
  const adapter = app.startRemoteProcessMonitor({ serverId: '1', owner: 'one' }, update => received.push(update));
  assert.equal(app.controls.processMonitors[0].profile.host, 'two.example');
  assert.equal(app.controls.processMonitors[1].profile.host, 'one.example');
  assert.equal(app.controls.processMonitors[0].stopped, false);
  app.controls.processMonitors[1].emit({ sample: { receivedAt: 1234 } });
  assert.equal(received[0].sample.receivedAt, 1234);
  adapter.validate();
  app.state.accounts.one.profiles['1'] = { host: 'changed.example', inventoryAddress: 'one.example' };
  assert.throws(() => adapter.validate(), /SSH profile changed/);
  adapter.stop();
  assert.equal(app.controls.processMonitors[1].stopped, true);
  assert.equal(app.controls.processMonitors[0].stopped, false);
  app.actions.processMonitorStop({ monitorId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' });
});
