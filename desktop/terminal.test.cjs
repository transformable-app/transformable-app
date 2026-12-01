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
      if (name === 'electron') return { app: { setPath() {}, getPath: () => '/tmp', setName() {},
        requestSingleInstanceLock: () => false, quit() {}, on() {} } };
      if (name === 'node-pty') return { spawn(binary, args) {
        controls.launch = { binary, args };
        return { pid: 123, onData(listener) { controls.onData = listener; },
          onExit(listener) { controls.onExit = listener; }, write(data) { controls.writes.push(data); } };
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
    globalThis.harness = { actions, startTerminal };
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
  assert.equal(app.controls.events.length, 0);
  app.actions.terminalReady({ terminalId });
  assert.equal(app.controls.events.find(event => event.type === 'terminal').data, prompt);
  app.actions.terminalWrite({ terminalId, data: 'yes\r' });
  app.controls.onData('Password: ');
  app.actions.terminalWrite({ terminalId, data: 'password\r' });
  assert.deepEqual(app.controls.writes, ['yes\r', 'password\r']);
  assert.ok(app.controls.events.some(event => event.type === 'terminal' && event.data === 'Password: '));
  app.controls.onExit({ exitCode: 0 });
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
