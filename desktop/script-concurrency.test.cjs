const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const updates = require('./updates.cjs');

// Run the desktop actions with deferred terminal completions and no SSH or disk writes.
function harness(count = 5, { scriptName = 'system-update-check.sh', preflightFailure = null, rebootRunner } = {}) {
  const started = [];
  const probes = [];
  const rebootCalls = [];
  const targets = Array.from({ length: count }, (_, index) => ({
    item: { id: 'local:' + index, title: 'Server ' + index },
    profile: { host: 'server-' + index + '.example' }
  }));
  const mainPath = path.join(__dirname, 'main.cjs');
  const localRequire = createRequire(mainPath);
  const context = vm.createContext({
    Buffer, URL, AbortSignal, console, process, setTimeout, clearTimeout, __dirname, targets, scriptName,
    start(item) {
      let finish;
      const completion = new Promise(resolve => { finish = resolve; });
      started.push({ id: item.id, finish: result => finish(result || { exitCode: 0 }) });
      return { terminalId: item.id, completion };
    },
    require(name) {
      if (name === 'electron') return { app: {
        setPath() {}, getPath: () => '/tmp', setName() {},
        requestSingleInstanceLock: () => false, quit() {}, on() {}
      } };
      if (name === './updates.cjs') return { ...updates,
        probe: async () => ({ code: 0, stdout: 'Ready', stderr: '' }) };
      if (name === './script-preflight.cjs') return {
        checkScriptPreflight: async (plan, script) => {
          probes.push({ plan, script });
          return preflightFailure;
        }
      };
      if (name === './reboot.cjs' && rebootRunner) return {
        reboot: async (profile, source, signal, onProgress, requestInTerminal, validate) => {
          rebootCalls.push(profile.host);
          return rebootRunner(profile, source, signal, onProgress, requestInTerminal, validate);
        }
      };
      return localRequire(name);
    }
  });
  vm.runInContext(fs.readFileSync(mainPath, 'utf8') + `
    state = { scripts: {}, local: { runs: [] } };
    connection = id => targets.find(target => target.item.id === id);
    reviewScript = async () => true;
    startRunTerminal = start;
    startTerminal = () => ({ terminalId: 'mock-follow-up' });
    save = () => {};
    globalThis.harness = { actions, runSavedScript, script: scripts().find(script => script.name === scriptName) };
  `, context, { filename: mainPath });
  return { ...context.harness, started, probes, rebootCalls, targets, ids: targets.map(target => target.item.id) };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('a required distribution preflight cannot be disabled by the Scripts caller', async () => {
  const { actions, script, ids, started, probes } = harness(1, { scriptName: 'dist-upgrade.sh' });
  const run = actions.runScripts({ ...script, serverIds: ids, runId: 'dist-test', preflightEnabled: false });
  await tick();
  assert.equal(probes.length, 1);
  assert.equal(probes[0].plan.mode, 'required');
  assert.equal(started.length, 1);
  started[0].finish();
  assert.equal(await run, true);
});

test('a failed required distribution preflight prevents opening the upgrade terminal', async () => {
  const { actions, script, ids, started, probes } = harness(1,
    { scriptName: 'dist-upgrade.sh', preflightFailure: 'Reboot required.' });
  await actions.runScripts({ ...script, serverIds: ids, runId: 'dist-test', preflightEnabled: false });
  assert.equal(probes.length, 1);
  assert.equal(started.length, 0);
});

test('the shared script runner enforces required preflight when chat supplies no preflight', async () => {
  const { runSavedScript, script, targets, started, probes } = harness(1,
    { scriptName: 'dist-upgrade.sh', preflightFailure: 'Package database needs attention.' });
  const result = await runSavedScript(script, targets[0], false, new AbortController().signal);
  assert.equal(result.status, 'Blocked by preflight');
  assert.match(result.output, /Package database/);
  assert.equal(probes.length, 1);
  assert.equal(started.length, 0);
});

test('script library opens one concurrent terminal per selected server', async () => {
  const { actions, script, ids, started } = harness();
  const run = actions.runScripts({ ...script, serverIds: ids, runId: 'library-test', preflightEnabled: false });
  await tick();
  assert.equal(started.length, ids.length);
  assert.deepEqual(started.map(item => item.id), ids);
  started.forEach(item => item.finish());
  assert.equal(await run, true);
});

test('Fleet Scripts opens all four selected terminals before any script completes', async () => {
  const { actions, script, ids, started } = harness(4);
  const run = actions.runScripts({ ...script, serverIds: ids, runId: 'fleet-test', preflightEnabled: false, fleet: true });
  await tick();
  assert.equal(started.length, 4);
  started.forEach(item => item.finish());
  assert.equal(await run, true);
});

test('Fleet reboot requests open concurrently, a failed request does not skip peers, and the run waits for every confirmation', async () => {
  const confirmations = [];
  const { actions, script, ids, started, rebootCalls } = harness(4, {
    scriptName: 'reboot-with-post-checks.sh',
    rebootRunner: async (profile, source, signal, onProgress, requestInTerminal) => {
      const request = await requestInTerminal(source);
      if (request.exitCode !== 0) return { status: 'Reboot request failed', output: 'sudo denied' };
      await new Promise(resolve => confirmations.push(resolve));
      return { status: 'Reboot verified', output: '' };
    }
  });
  const run = actions.runScripts({ ...script, serverIds: ids, runId: 'reboot-fleet-test', fleet: true });
  await tick();
  assert.deepEqual(rebootCalls, ids.map((_, index) => 'server-' + index + '.example'));
  assert.deepEqual(started.map(item => item.id), ids);

  started[0].finish({ exitCode: 1 });
  await tick();
  assert.equal(started.length, ids.length);
  let settled = false;
  run.then(() => { settled = true; });
  await tick();
  assert.equal(settled, false);

  started.slice(1).forEach(item => item.finish());
  await tick();
  assert.equal(confirmations.length, 3);
  confirmations[2]();
  confirmations[0]();
  await tick();
  assert.equal(settled, false);
  confirmations[1]();
  assert.equal(await run, true);
});

test('Fleet upgrades open all selected servers concurrently, including more than eight', async () => {
  const { actions, ids, started } = harness(10);
  const run = actions.batch({ ids, parallel: true });
  await tick();
  assert.equal(started.length, 10);
  assert.deepEqual(started.map(item => item.id), ids);
  started.forEach(item => item.finish());
  await run;
});

test('concurrency follows the selected subset and ignores duplicate selections', async () => {
  const { actions, ids, started } = harness();
  const selected = [ids[1], ids[3]];
  const run = actions.batch({ ids: [...selected, ids[1]], parallel: true });
  await tick();
  assert.deepEqual(started.map(item => item.id), selected);
  started.forEach(item => item.finish());
  await run;
});

test('upgrades outside Fleet keep the canary, then open all remaining selected servers', async () => {
  const { actions, ids, started } = harness(6);
  const run = actions.batch({ ids });
  await tick();
  assert.equal(started.length, 1);
  started[0].finish();
  await tick();
  assert.equal(started.length, 6);
  started.forEach(item => item.finish());
  await run;
});
