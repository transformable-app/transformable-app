const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function harness(t, proposal) {
  const mainPath = path.join(__dirname, 'main.cjs'), localRequire = createRequire(mainPath);
  const controls = { started: [], ssh: [], reviews: [], modelRequests: [], allowed: true,
    review: async () => true, preflight: async () => null };
  const original = global.fetch;
  global.fetch = async (url, options) => {
    controls.modelRequests.push({ url: String(url), data: JSON.parse(options.body) });
    return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: JSON.stringify(proposal) } }] }) + '\n\ndata: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } });
  };
  t.after(() => { global.fetch = original; });
  const context = vm.createContext({ Buffer, URL, AbortSignal, console, process, setTimeout, clearTimeout, __dirname, controls,
    require(name) {
      if (name === 'electron') return { app: { setPath() {}, getPath: () => '/tmp', setName() {}, requestSingleInstanceLock: () => false, quit() {}, on() {} } };
      if (name === './transport.cjs') return { ...localRequire(name), ssh: async (profile, command) => { controls.ssh.push({ profile, command }); return { code: 0, stdout: 'mock output', stderr: '' }; } };
      if (name === './script-preflight.cjs') return { checkScriptPreflight: (...args) => controls.preflight(...args) };
      return localRequire(name);
    }
  });
  vm.runInContext(fs.readFileSync(mainPath, 'utf8') + `
    state = { scripts: {}, chats: [], accounts: {}, serverBackups: {}, defaultModelId: 'test-model',
      modelBaseUrl: 'http://model.invalid/v1', systemPrompt: 'Desktop configuration',
      local: { servers: { 'local:test': { item: { id: 'local:test', local: true, title: 'Local', ip_address: 'test.invalid' },
        profile: { host: 'test.invalid', inventoryAddress: 'test.invalid', systemPrompt: 'Server configuration' } } }, runs: [] } };
    owner = '';
    save = () => {};
    reviewScript = async (...args) => { controls.reviews.push(args); return controls.review(...args); };
    startRunTerminal = (item, source, name, options) => {
      controls.started.push({ item, source, name, options });
      return { terminalId: options.terminalId || 'mock-script-terminal', completion: Promise.resolve({ exitCode: 0 }) };
    };
    actions.terminalClose = () => {};
    remoteControl = { ownsRunningTarget: () => false, hasActiveRuns: () => false, registerChatTerminal: () => 'owned-chat-terminal' };
    globalThis.host = { state, actions, desktopChat, scripts, context: {
      remote: true, deviceId: 'device', serverKey: 'opaque',
      publish() {}, reviewing() {}, associate(id) { controls.association = id; },
      authorize(proposal) {
        if (!controls.allowed) throw new Error('Permission revoked');
        if (proposal && !['command', 'runScript'].includes(proposal.action)) throw new Error('Action denied');
      }
    } };
  `, context, { filename: mainPath });
  return { ...context.host, controls, run() { return context.host.desktopChat({ id: t.name, owner: '', serverId: 'local:test', messages: [{ role: 'user', content: 'Request' }] }, context.host.context); } };
}

function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }

test('remote command uses desktop model/server settings and cannot execute before desktop approval', async t => {
  const app = harness(t, { action: 'command', command: 'echo approved' });
  const gate = deferred(), reviewing = deferred();
  app.controls.review = async () => { reviewing.resolve(); return gate.promise; };
  const reply = app.run();
  await reviewing.promise;
  assert.equal(app.controls.started.length, 0);
  assert.equal(app.controls.ssh.length, 0);
  app.controls.allowed = false;
  gate.resolve(true);
  await assert.rejects(reply, /Permission revoked/);
  assert.equal(app.controls.started.length, 0);
  const model = app.controls.modelRequests[0];
  assert.equal(model.url, 'http://model.invalid/v1/chat/completions');
  assert.equal(model.data.model, 'test-model');
  assert.match(model.data.messages[0].content, /Server configuration/);
  assert.match(model.data.messages[0].content, /remote conversation/);
});

test('remote approved command opens an owned associated terminal and preserves desktop review', async t => {
  const app = harness(t, { action: 'command', command: 'echo approved' });
  const reply = await app.run();
  assert.match(reply.content, /Opened SSH terminal/);
  assert.equal(app.controls.reviews.length, 1);
  assert.equal(app.controls.started[0].source, 'echo approved');
  assert.equal(app.controls.started[0].options.terminalId, 'owned-chat-terminal');
  assert.equal(app.controls.association, 'owned-chat-terminal');
});

test('declining remote command review never opens a terminal or invokes SSH', async t => {
  const app = harness(t, { action: 'command', command: 'uptime' });
  app.controls.review = async () => false;
  const reply = await app.run();
  assert.match(reply.content, /Denied/);
  assert.equal(app.controls.reviews.length, 1);
  assert.equal(app.controls.started.length, 0);
  assert.equal(app.controls.ssh.length, 0);
});

test('file and script mutation proposals are denied before review or execution', async t => {
  const app = harness(t, { action: 'download', path: '/private/key' });
  const reply = await app.run();
  assert.match(reply.content, /No action was executed/);
  assert.equal(app.controls.reviews.length, 0);
  assert.equal(app.controls.started.length, 0);
  assert.equal(app.controls.ssh.length, 0);
});

test('approved remote script rechecks device authority after required preflight', async t => {
  const app = harness(t, { action: 'runScript', id: 'unused' });
  const script = app.scripts(false, '').find(script => script.name === 'dist-upgrade.sh');
  // Change the mocked model proposal without changing host execution code.
  const previousFetch = global.fetch;
  global.fetch = (url, options) => previousFetch(url, options).then(() => new Response(
    'data: ' + JSON.stringify({ choices: [{ delta: { content: JSON.stringify({ action: 'runScript', id: script.id }) } }] }) + '\n\ndata: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } }));
  app.controls.preflight = async () => { app.controls.allowed = false; return null; };
  await assert.rejects(app.run(), /Permission revoked/);
  assert.equal(app.controls.reviews.length, 1);
  assert.equal(app.controls.started.length, 0);
});

test('remote chat can run an approved Ubuntu upgrade after desktop review and required preflight', async t => {
  const proposal = { action: 'runScript', id: '' };
  const app = harness(t, proposal);
  const script = app.scripts(false, '').find(script => script.name === 'ubuntu-upgrade.sh');
  proposal.id = script.id;
  let checked = false;
  app.controls.preflight = async plan => {
    assert.equal(plan.mode, 'required');
    assert.equal(plan.probe, require('./updates.cjs').preflight);
    checked = true;
    return null;
  };
  const reply = await app.run();
  assert.match(reply.content, /Succeeded/);
  assert.equal(app.controls.reviews.length, 1);
  assert.equal(checked, true);
  assert.equal(app.controls.started.length, 1);
  assert.equal(app.controls.started[0].source, script.source);
  assert.equal(app.controls.started[0].options.allowSavedSudo, true);
});

test('remote chat Ubuntu upgrade never opens a terminal after failed preflight', async t => {
  const proposal = { action: 'runScript', id: '' };
  const app = harness(t, proposal);
  proposal.id = app.scripts(false, '').find(script => script.name === 'ubuntu-upgrade.sh').id;
  app.controls.preflight = async () => 'Package database needs attention';
  const reply = await app.run();
  assert.match(reply.content, /Blocked by preflight/);
  assert.equal(app.controls.started.length, 0);
});

test('stale renderer autosaves cannot erase host conversations, messages, or request keys', t => {
  const app = harness(t, { action: 'command', command: 'uptime' });
  const remote = { id: 'remote', messages: [{ content: 'host reply' }], remote: { deviceId: 'one', requests: [{ key: 'durable' }] } };
  app.state.chats = [remote, { id: 'desktop', messages: [] }];
  app.actions.chats({ chats: [{ ...remote, messages: [], remote: { requests: [] } }, { id: 'desktop', messages: [{ content: 'desktop edit' }] }] });
  assert.equal(app.state.chats.find(item => item.id === 'remote'), remote);
  assert.equal(app.state.chats.find(item => item.id === 'desktop').messages.length, 1);
  app.actions.chats({ chats: [] });
  assert.equal(app.state.chats.length, 1);
  assert.equal(app.state.chats[0].remote.requests[0].key, 'durable');
});

test('mobile command approval replaces desktop review and preserves terminal ownership', async t => {
  const app = harness(t, { action: 'command', command: 'echo mobile' });
  const gate = deferred(), reviewing = deferred();
  app.context.reviewAction = async (proposal, display) => {
    assert.equal(display.source, 'echo mobile');
    assert.match(display.target, /Local/);
    reviewing.resolve(); return gate.promise;
  };
  const reply = app.run(); await reviewing.promise;
  assert.equal(app.controls.reviews.length, 0);
  assert.equal(app.controls.started.length, 0);
  gate.resolve(true); await reply;
  assert.equal(app.controls.started.length, 1);
  assert.equal(app.controls.started[0].options.terminalId, 'owned-chat-terminal');
});

test('denied mobile action and revoked permissions never invoke SSH', async t => {
  for (const revoke of [false, true]) {
    const app = harness(t, { action: 'command', command: 'uptime' });
    app.context.reviewAction = async () => { if (revoke) app.controls.allowed = false; return revoke; };
    if (revoke) await assert.rejects(app.run(), /Permission revoked/);
    else assert.match((await app.run()).content, /Denied/);
    assert.equal(app.controls.reviews.length, 0);
    assert.equal(app.controls.ssh.length, 0);
  }
});

test('mobile-approved scripts retain mandatory preflight', async t => {
  const proposal = { action: 'runScript', id: '' }, app = harness(t, proposal);
  const script = app.scripts(false, '').find(item => item.name === 'ubuntu-upgrade.sh');
  proposal.id = script.id;
  app.context.reviewAction = async (_, display) => { assert.equal(display.source, script.source); return true; };
  let checked = false;
  app.controls.preflight = async plan => { assert.equal(plan.mode, 'required'); checked = true; return null; };
  assert.match((await app.run()).content, /Succeeded/);
  assert.equal(checked, true);
  assert.equal(app.controls.reviews.length, 0);
});
