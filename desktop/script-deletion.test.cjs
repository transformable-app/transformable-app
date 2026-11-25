const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { library, suggestedScript } = require('./scripts.cjs');

function harness(initial = { scripts: {}, accounts: {} }, signedIn = false) {
  const mainPath = path.join(__dirname, 'main.cjs');
  const localRequire = createRequire(mainPath);
  let persisted;
  const context = vm.createContext({
    Buffer, URL, AbortSignal, console, process, setTimeout, clearTimeout, __dirname, initial, signedIn,
    persist(state) { persisted = JSON.parse(JSON.stringify(state)); },
    require(name) {
      if (name === 'electron') return { app: {
        setPath() {}, getPath: () => '/tmp', setName() {},
        requestSingleInstanceLock: () => false, quit() {}, on() {}
      } };
      return localRequire(name);
    }
  });
  vm.runInContext(fs.readFileSync(mainPath, 'utf8') + `
    state = initial;
    owner = signedIn ? 'test' : '';
    save = () => persist(state);
    globalThis.harness = { actions, scripts, state,
      failSave() { save = () => { throw new Error('Disk full'); }; } };
  `, context, { filename: mainPath });
  return { ...context.harness, persisted: () => persisted };
}

test('bundled script deletion persists across reload and retains the protected scripts', () => {
  const app = harness();
  const script = app.scripts().find(script => script.name === 'disk-pressure.sh');
  const remaining = app.actions.deleteScript(script);
  assert.ok(!remaining.some(item => item.id === script.id));
  const reloaded = harness(app.persisted());
  assert.ok(!reloaded.scripts().some(item => item.id === script.id));
  assert.equal(reloaded.scripts().filter(item => item.kind === 'update').length, 2);
});

test('preflight and upgrade scripts reject deletion in the desktop action', () => {
  const app = harness();
  for (const script of app.scripts().filter(item => item.kind === 'update')) {
    assert.throws(() => app.actions.deleteScript(script), /cannot be deleted/);
  }
  assert.equal(app.persisted(), undefined);
});

test('deletion removes local and active account copies while preserving other accounts', () => {
  const script = suggestedScript('custom.sh', '#!/bin/sh\necho custom\n');
  const app = harness({ scripts: { [script.id]: script }, accounts: {
    test: { scripts: { [script.id]: script } }, other: { scripts: { [script.id]: script } }
  } }, true);
  app.actions.deleteScript(script);
  assert.equal(app.state.scripts[script.id], undefined);
  assert.equal(app.state.accounts.test.scripts[script.id], undefined);
  assert.equal(app.state.accounts.other.scripts[script.id], script);
  assert.ok(!app.scripts().some(item => item.id === script.id));
});

test('deleting an edited bundled script does not reveal its original source', () => {
  const bundled = library().find(script => script.name === 'disk-pressure.sh');
  const edited = { ...bundled, source: '#!/bin/sh\necho edited\n', revision: 'edited' };
  const app = harness({ scripts: { [edited.id]: edited }, accounts: {} });
  app.actions.deleteScript(edited);
  assert.ok(!app.scripts().some(item => item.id === edited.id));
});

test('a stale revision rejects deletion and a failed save restores the library', () => {
  const script = { ...suggestedScript('custom.sh', '#!/bin/sh\necho custom\n'), revision: 'latest' };
  const app = harness({ scripts: { [script.id]: script }, accounts: {} });
  assert.throws(() => app.actions.deleteScript({ ...script, revision: 'old' }), /script changed/);
  app.failSave();
  assert.throws(() => app.actions.deleteScript(script), /Disk full/);
  assert.equal(app.scripts().find(item => item.id === script.id), script);
  assert.equal(app.state.deletedScripts, undefined);
});

test('a removed bundled script can be explicitly saved to the library again', () => {
  const script = library().find(script => script.name === 'disk-pressure.sh');
  const restored = library({ [script.id]: script }, undefined, { [script.id]: true });
  assert.ok(restored.some(item => item.id === script.id));
});
