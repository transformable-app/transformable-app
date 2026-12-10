const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function harness() {
  const filename = path.join(__dirname, 'main.cjs');
  const localRequire = createRequire(filename);
  const controls = { events: [], writes: [] };
  const context = vm.createContext({
    Buffer, URL, AbortSignal, process, setTimeout, clearTimeout, __dirname, controls,
    console: { ...console, info() {} },
    require(name) {
      if (name === './process-monitor.cjs') return { startProcessMonitor: (_profile, emit) => {
        const monitor = { emit, stopped: false };
        controls.monitor = monitor;
        return () => { monitor.stopped = true; };
      } };
      if (name === 'electron') return { app: { setPath() {}, getPath: () => '/tmp', setName() {},
        requestSingleInstanceLock: () => false, quit() {}, on() {} } };
      if (name === 'node-pty') return { spawn(binary, args) {
        controls.launch = { binary, args };
        return { pid: 123, onData(listener) { controls.onData = listener; },
          onExit(listener) { controls.onExit = listener; }, kill() {}, write(data) { controls.writes.push(data); } };
      } };
      return localRequire(name);
    }
  });
  vm.runInContext(fs.readFileSync(filename, 'utf8') + `
    state = { local: { servers: { 'local:test': {
      item: { id: 'local:test', local: true, ip_address: 'example.test' },
      profile: { host: 'example.test', inventoryAddress: 'example.test' }
    } } } };
    window = { isDestroyed: () => false, webContents: { send: (_channel, event) => controls.events.push(event) } };
    globalThis.harness = { actions, startTerminal, sshConnections, closeServerSessions };
  `, context, { filename });
  return { ...context.harness, controls };
}

test('terminal starts before authentication and preserves early host prompts until the view is ready', async () => {
  const app = harness();
  const terminalId = app.actions.terminalStart({ id: 'local:test' });
  assert.equal(typeof terminalId, 'string');
  assert.equal(app.controls.launch.binary, '/usr/bin/ssh');
  assert.ok(app.controls.launch.args.includes('StrictHostKeyChecking=ask'));
  assert.ok(app.controls.launch.args.includes('BatchMode=no'));
  const prompt = 'Are you sure you want to continue connecting (yes/no/[fingerprint])? ';
  app.controls.onData(prompt);
  assert.equal(app.controls.events.filter(event => event.type === 'terminal').length, 0);
  assert.equal(app.sshConnections()[0].connected, false);
  app.actions.terminalReady({ terminalId });
  assert.equal(app.controls.events.find(event => event.type === 'terminal').data, prompt);
  app.actions.terminalWrite({ terminalId, data: 'yes\r' });
  app.controls.onData('Password: ');
  app.actions.terminalWrite({ terminalId, data: 'password\r' });
  assert.deepEqual(app.controls.writes, ['yes\r', 'password\r']);
  assert.ok(app.controls.events.some(event => event.type === 'terminal' && event.data === 'Password: '));
  app.controls.onExit({ exitCode: 0 });
});

function markConnected(app) {
  const markerName = app.controls.launch.args.at(-1).match(/transformable-[a-f0-9-]+:/)[0];
  // Include a chunk boundary immediately before the marker terminator.
  app.controls.onData('\x1b]' + markerName + 'ready');
  assert.equal(app.sshConnections().at(-1).connected, false);
  app.controls.onData('\x07');
}

test('SSH status confirms authentication, strips its marker and clears on exit', () => {
  const app = harness();
  const terminalId = app.actions.terminalStart({ id: 'local:test' });
  app.controls.onData('Password: ');
  assert.equal(app.sshConnections()[0].connected, false);
  markConnected(app);
  assert.equal(app.sshConnections()[0].connected, true);
  app.actions.terminalReady({ terminalId });
  assert.equal(app.controls.events.find(event => event.type === 'terminal').data, 'Password: ');
  app.controls.onExit({ exitCode: 255 });
  assert.equal(app.sshConnections().length, 0);
  assert.equal(app.controls.events.filter(event => event.type === 'sshConnections').at(-1).connections.length, 0);
});

test('closing one terminal retains another connected session until scoped cleanup', () => {
  const app = harness();
  const first = app.actions.terminalStart({ id: 'local:test' });
  markConnected(app);
  app.actions.terminalStart({ id: 'local:test' });
  markConnected(app);
  app.actions.terminalClose({ terminalId: first });
  assert.equal(app.sshConnections().length, 1);
  assert.equal(app.sshConnections()[0].connected, true);
  app.closeServerSessions(() => true, 'another-account');
  assert.equal(app.sshConnections().length, 1);
  app.closeServerSessions(() => true, '');
  assert.equal(app.sshConnections().length, 0);
});

test('script terminals also permit authentication before running the remote command', async () => {
  const app = harness();
  const { completion } = app.startTerminal('local:test', { source: 'echo ready', name: 'test' });
  assert.ok(app.controls.launch.args.includes('StrictHostKeyChecking=ask'));
  assert.ok(app.controls.launch.args.includes('BatchMode=no'));
  assert.match(app.controls.launch.args.at(-1), /echo ready/);
  app.controls.onExit({ exitCode: 255 });
  assert.equal((await completion).disconnected, true);
});

test('process monitoring reports SSH connection only after a sample and clears on stop or failure', () => {
  const app = harness();
  const monitorId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  app.actions.processMonitorStart({ id: 'local:test', monitorId });
  assert.equal(app.sshConnections()[0].connected, false);
  app.controls.monitor.emit({ sample: { receivedAt: 1234 } });
  assert.equal(app.sshConnections()[0].connected, true);
  assert.equal(app.controls.events.filter(event => event.type === 'sshConnections').at(-1).connections[0].connected, true);
  app.actions.processMonitorStop({ monitorId });
  assert.equal(app.controls.monitor.stopped, true);
  assert.equal(app.sshConnections().length, 0);

  app.actions.processMonitorStart({ id: 'local:test', monitorId });
  app.controls.monitor.emit({ sample: { receivedAt: 1235 } });
  app.controls.monitor.emit({ error: 'Disconnected' });
  assert.equal(app.sshConnections().length, 0);
  assert.equal(app.controls.events.filter(event => event.type === 'sshConnections').at(-1).connections.length, 0);
});

test('stopping a process monitor retains a connected terminal and ignores samples from a replaced monitor', () => {
  const app = harness();
  app.actions.terminalStart({ id: 'local:test' });
  markConnected(app);
  const monitorId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  app.actions.processMonitorStart({ id: 'local:test', monitorId });
  const previous = app.controls.monitor;
  app.actions.processMonitorStart({ id: 'local:test', monitorId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' });
  previous.emit({ sample: { receivedAt: 1234 } });
  assert.equal(app.sshConnections().at(-1).connected, false);
  app.closeServerSessions(() => true, 'another-account');
  assert.equal(app.controls.monitor.stopped, false);
  app.actions.processMonitorStop({ monitorId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' });
  assert.equal(app.sshConnections().length, 1);
  assert.equal(app.sshConnections()[0].connected, true);
});
