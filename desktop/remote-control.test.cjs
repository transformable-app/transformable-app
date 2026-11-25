const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const tls = require('node:tls');
const net = require('node:net');
const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { createRemoteControl, scriptVersion } = require('./remote-control.cjs');
const { createRemoteChat } = require('./remote-chat.cjs');

async function until(predicate) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await predicate();
    if (result) return result;
    await delay(10);
  }
  throw new Error('Timed out waiting for remote state.');
}

async function harness(t, overrides = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'transformable-remote-test-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const servers = [
    { key: 'local:one', serverId: 'local:one', owner: '', title: 'Local', group: 'Local', configured: true },
    { key: '["account","1"]', serverId: '1', owner: 'account', title: 'Account', group: 'Account', configured: true },
    { key: 'local:two', serverId: 'local:two', owner: '', title: 'Other', group: 'Local', configured: true }
  ];
  const script = { id: 'script-one', name: 'status.sh', source: 'echo safe', key: '["","script-one"]', owner: '', group: 'Local' };
  script.version = scriptVersion(script);
  const scripts = [script];
  const executed = [], written = [], resized = [], closed = [];
  const options = { directory, catalog: () => ({ servers, scripts }), review: async () => true,
    executeScript: async request => {
      executed.push(request);
      request.authorize();
      request.onOutput('live output\n');
      return { status: 'Exit 0', output: '' };
    }, openTerminal: () => randomUUID(), writeTerminal: (...args) => written.push(args),
    resizeTerminal: (...args) => resized.push(args), closeTerminal: id => closed.push(id), ...overrides };
  let chats = [{ id: 'private-desktop-chat', title: 'Private desktop', messages: [{ role: 'user', content: 'private desktop secret' }] }];
  const generations = [], stops = [];
  let control;
  const chat = createRemoteChat({
    getChats: () => chats,
    commit: value => { fs.writeFileSync(path.join(directory, 'chats.json'), JSON.stringify(value)); chats = value; },
    authorize: (...args) => control.authorizeChat(...args),
    requiresDesktopApproval: id => control.chatRequiresDesktopApproval(id),
    target: key => servers.find(item => item.key === key),
    execute: async (payload, context) => {
      generations.push({ payload, context });
      if (overrides.generate) return overrides.generate(payload, context);
      context.publish('chatDelta', { text: 'hello' });
      return { content: 'hello' };
    },
    stop: id => stops.push(id),
    emit: (...args) => control.chatEvent(...args)
  });
  options.chat = chat;
  control = createRemoteControl(options);
  const extraControls = [];
  t.after(() => { control.shutdown(); extraControls.forEach(item => item.shutdown()); fs.rmSync(directory, { recursive: true, force: true }); });
  assert.equal(control.status().enabled, false);
  await control.configure({ enabled: true, host: '127.0.0.1', port });
  const fingerprint = control.status().fingerprint;
  // Verify the exact pinned certificate before allowing HTTP to use the socket.
  const agent = new https.Agent({ keepAlive: false });
  agent.createConnection = (options, callback) => {
    const connection = tls.connect({ host: '127.0.0.1', port, rejectUnauthorized: false });
    connection.once('error', callback);
    connection.once('secureConnect', () => {
      const actual = createHash('sha256').update(connection.getPeerCertificate().raw).digest('hex');
      if (actual !== fingerprint) return connection.destroy(new Error('Certificate pin mismatch'));
      callback(null, connection);
    });
  };
  t.after(() => agent.destroy());
  function request(endpoint, { method = 'GET', token, data, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
      const req = https.request({ hostname: '127.0.0.1', port, path: endpoint, method, agent,
        headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(JSON.stringify(data)) } : {}), ...headers } }, response => {
        let content = '';
        response.setEncoding('utf8');
        response.on('data', chunk => content += chunk);
        response.on('end', () => resolve({ status: response.statusCode, data: JSON.parse(content) }));
      });
      req.on('error', reject);
      req.end(data === undefined ? undefined : JSON.stringify(data));
    });
  }
  async function pair(name = 'Test phone') {
    const invite = control.invite();
    const pending = await request('/v1/pair', { method: 'POST', data: { invitation: invite.invitation, name } });
    assert.equal(pending.status, 200);
    const claim = pending.data;
    const before = await request('/v1/pair/claim', { method: 'POST', data: claim });
    assert.equal(before.data.status, 'pending');
    control.decidePairing({ id: claim.requestId, accepted: true });
    const approved = await request('/v1/pair/claim', { method: 'POST', data: claim });
    assert.equal(approved.data.status, 'approved');
    return { ...approved.data, claim, invitation: invite.invitation };
  }
  function grant(client, values = {}) {
    return control.updateDevice({ id: client.deviceId, name: 'Test phone', serverKeys: ['local:one'],
      scripts: [{ key: script.key, version: script.version }], terminal: false, requireApproval: false, ...values });
  }
  function run(client, values = {}) {
    return request('/v1/runs', { method: 'POST', token: client.token,
      data: { serverKey: 'local:one', scriptKey: script.key, version: script.version, idempotencyKey: randomUUID(), ...values } });
  }
  function stream(client, cursor) {
    const events = [];
    let response;
    const req = https.get({ hostname: '127.0.0.1', port, path: '/v1/events', agent,
      headers: { Authorization: 'Bearer ' + client.token, ...(cursor ? { 'Last-Event-ID': cursor } : {}) } }, result => {
      response = result;
      result.setEncoding('utf8');
      let pending = '';
      result.on('data', chunk => {
        pending += chunk;
        const blocks = pending.split('\n\n');
        pending = blocks.pop();
        for (const block of blocks) {
          const data = block.split('\n').find(line => line.startsWith('data: '));
          const id = block.split('\n').find(line => line.startsWith('id: '))?.slice(4);
          if (data) events.push({ id, ...JSON.parse(data.slice(6)) });
        }
      });
      result.on('error', () => {});
    });
    req.on('error', () => {});
    t.after(() => req.destroy());
    return { events, close: () => req.destroy(), connected: () => Boolean(response), ended: () => response?.complete || response?.destroyed };
  }
  return { control, chat, generations, stops, getChats: () => chats, extraControls, directory, options, port, request, pair, grant, run, stream, servers, scripts, script, executed, written, resized, closed };
}

test('pairing requires an invitation and local approval, claims once, and stores only a token hash', async t => {
  const app = await harness(t);
  assert.equal((await app.request('/v1/capabilities')).status, 401);
  assert.equal((await app.request('/v1/pair', { method: 'POST', data: { invitation: 'wrong', name: 'Phone' } })).status, 403);
  const client = await app.pair();
  assert.equal((await app.request('/v1/pair/claim', { method: 'POST', data: client.claim })).status, 403);
  assert.equal((await app.request('/v1/pair', { method: 'POST', data: { invitation: client.invitation, name: 'Again' } })).status, 403);
  assert.deepEqual((await app.request('/v1/servers', { token: client.token })).data.servers, []);
  assert.deepEqual((await app.request('/v1/scripts', { token: client.token })).data.scripts, []);
  const capabilities = await app.request('/v1/capabilities', { token: client.token });
  assert.equal(capabilities.data.terminal, false);
  assert.equal(capabilities.data.scriptEditing, false);
  const persisted = fs.readFileSync(path.join(app.directory, 'state.json'), 'utf8');
  assert.ok(!persisted.includes(client.token));
  assert.ok(!persisted.includes(client.claim.claimSecret));
  assert.ok(!JSON.stringify(app.control.status()).includes('tokenHash'));
  assert.equal(fs.statSync(path.join(app.directory, 'server-key.pem')).mode & 0o777, 0o600);
});

test('pairing denial and expired invitations never authorize a device', async t => {
  const app = await harness(t);
  const bundle = app.control.invite();
  const pending = await app.request('/v1/pair', { method: 'POST', data: { invitation: bundle.invitation, name: 'Denied phone' } });
  app.control.decidePairing({ id: pending.data.requestId, accepted: false });
  assert.equal((await app.request('/v1/pair/claim', { method: 'POST', data: pending.data })).data.status, 'denied');
  assert.equal(app.control.status().devices.length, 0);
  const expired = app.control.invite();
  const originalNow = Date.now;
  Date.now = () => expired.expiresAt + 1;
  try { assert.equal((await app.request('/v1/pair', { method: 'POST', data: { invitation: expired.invitation, name: 'Expired' } })).status, 403); }
  finally { Date.now = originalNow; }
});

test('script permissions isolate servers and accounts, hide source, and invalidate edited scripts', async t => {
  const app = await harness(t);
  const client = await app.pair();
  assert.equal((await app.run(client)).status, 403);
  app.grant(client);
  const list = await app.request('/v1/scripts', { token: client.token });
  assert.equal(list.data.scripts.length, 1);
  assert.equal(list.data.scripts[0].source, undefined);
  assert.equal((await app.run(client, { serverKey: 'local:two' })).status, 403);
  app.grant(client, { serverKeys: [app.servers[1].key] });
  assert.equal((await app.run(client, { serverKey: app.servers[1].key })).status, 403);
  app.grant(client);
  app.script.source = 'echo changed';
  app.script.version = scriptVersion(app.script);
  assert.equal((await app.run(client)).status, 403);
  assert.deepEqual((await app.request('/v1/scripts', { token: client.token })).data.scripts, []);
  assert.equal(app.executed.length, 0);
  for (const [endpoint, method] of [['/v1/scripts', 'POST'], ['/v1/scripts/script-one', 'PUT'], ['/v1/scripts/script-one', 'DELETE'], ['/desktop:request', 'POST']]) {
    assert.equal((await app.request(endpoint, { method, token: client.token, data: {} })).status, 404);
  }
});

test('upgrade run results preserve successful reboot requirements and failure categories', async t => {
  let resultStatus;
  const app = await harness(t, { executeScript: async request => {
    request.authorize();
    request.onProgress({ status: 'Installing' });
    request.onOutput('package output\n');
    return { status: resultStatus, output: 'upgrade details' };
  } });
  const client = await app.pair();
  app.grant(client);
  for (const [result, expected] of [['Succeeded', 'completed'], ['Reboot required', 'completed'],
    ['Blocked', 'blocked'], ['Failed', 'failed'], ['Outcome unknown', 'outcome_unknown']]) {
    resultStatus = result;
    const started = await app.run(client);
    assert.equal(started.status, 200);
    const finished = await until(async () => {
      const response = await app.request('/v1/runs/' + started.data.run.id, { token: client.token });
      return response.data.run.finishedAt && response.data.run;
    });
    assert.equal(finished.status, expected);
    assert.equal(finished.result.status, result);
    assert.equal(finished.phase, 'Installing');
    assert.match(finished.output, /package output/);
  }
});

test('runs stream output, survive client disconnects, persist history, and deduplicate retries', async t => {
  const app = await harness(t);
  const client = await app.pair();
  app.grant(client);
  const events = app.stream(client);
  await until(() => events.events.some(event => event.type === 'reset'));
  const requested = await app.run(client, { idempotencyKey: 'retry-one' });
  assert.equal(requested.status, 200);
  const runId = requested.data.run.id;
  await until(() => app.control.status().runs.find(item => item.id === runId)?.status === 'completed');
  const retry = await app.run(client, { idempotencyKey: 'retry-one' });
  assert.equal(retry.data.run.id, runId);
  assert.equal(app.executed.length, 1);
  assert.equal((await app.request('/v1/runs/' + runId, { token: client.token })).data.run.output, 'live output\n');
  await until(() => events.events.some(event => event.type === 'run_output'));
  const cursor = events.events[0].id;
  events.close();
  const replay = app.stream(client, cursor);
  await until(() => replay.events.some(event => event.type === 'run_output'));
  assert.equal(replay.events.filter(event => event.type === 'run_output')[0].data, 'live output\n');
  await until(() => replay.events.some(event => event.type === 'run' && event.run.status === 'completed'));
  const latest = replay.events.at(-1).id;
  replay.close();
  const quiet = app.stream(client, latest);
  await until(quiet.connected);
  assert.equal(quiet.events.length, 0);
  const other = await app.pair('Other phone');
  app.grant(other);
  assert.equal((await app.request('/v1/runs/' + runId, { token: other.token })).status, 404);
  assert.deepEqual((await app.request('/v1/runs', { token: other.token })).data.runs, []);
});

test('approval requests recheck permissions and revisions before execution', async t => {
  let approve;
  const app = await harness(t, { review: (_, signal) => new Promise(resolve => {
    approve = resolve;
    signal.addEventListener('abort', () => resolve(false), { once: true });
  }) });
  const client = await app.pair();
  app.grant(client, { requireApproval: true });
  const first = await app.run(client);
  await until(() => approve);
  app.script.source = 'echo newer';
  app.script.version = scriptVersion(app.script);
  approve(true);
  await until(() => app.control.status().runs[0].status === 'failed');
  assert.equal(app.executed.length, 0);
  assert.equal((await app.request('/v1/runs/' + first.data.run.id, { token: client.token })).status, 403);
  app.grant(client, { requireApproval: true });
  approve = undefined;
  const second = await app.run(client);
  await until(() => approve);
  app.control.revoke({ id: client.deviceId });
  await until(() => app.control.status().runs.find(item => item.id === second.data.run.id).finishedAt);
  assert.equal(app.executed.length, 0);
  assert.equal((await app.request('/v1/capabilities', { token: client.token })).status, 401);
});

test('canceling a pending approval never starts the script', async t => {
  const app = await harness(t, { review: (_, signal) => new Promise(resolve => signal.addEventListener('abort', () => resolve(false), { once: true })) });
  const client = await app.pair();
  app.grant(client, { requireApproval: true });
  const requested = await app.run(client);
  await until(() => app.control.status().runs[0].status === 'awaiting_approval');
  await app.request('/v1/runs/' + requested.data.run.id + '/stop', { token: client.token, method: 'POST' });
  await until(() => app.control.status().runs[0].finishedAt);
  assert.equal(app.control.status().runs[0].status, 'canceled');
  assert.equal(app.executed.length, 0);
});

test('terminal permissions are separate and clients cannot control another device terminal', async t => {
  const app = await harness(t);
  const client = await app.pair();
  app.grant(client);
  const open = () => app.request('/v1/terminals', { method: 'POST', token: client.token, data: { serverKey: 'local:one' } });
  assert.equal((await open()).status, 403);
  app.grant(client, { terminal: true, scripts: [] });
  assert.equal((await app.run(client)).status, 403);
  const events = app.stream(client);
  await until(() => events.events.length);
  const terminalId = (await open()).data.terminalId;
  app.control.terminalData(terminalId, 'hello terminal');
  await until(() => events.events.some(event => event.type === 'terminal'));
  const other = await app.pair('Other phone');
  app.grant(other, { terminal: true });
  assert.equal((await app.request('/v1/terminals/' + terminalId + '/input', { method: 'POST', token: other.token, data: { data: 'bad' } })).status, 404);
  assert.equal((await app.request('/v1/terminals/' + terminalId + '/input', { method: 'POST', token: client.token, data: { data: 'ls\r' } })).status, 200);
  assert.deepEqual(app.written, [[terminalId, 'ls\r']]);
  assert.equal((await app.request('/v1/terminals/' + terminalId + '/resize', { method: 'POST', token: client.token, data: { cols: -1, rows: 20 } })).status, 400);
  assert.equal((await app.request('/v1/terminals/' + terminalId + '/resize', { method: 'POST', token: client.token, data: { cols: 90, rows: 24 } })).status, 200);
  assert.deepEqual(app.resized, [[terminalId, 90, 24]]);
  app.grant(client, { terminal: false });
  assert.ok(app.closed.includes(terminalId));
  await until(events.ended);
  assert.equal((await open()).status, 403);
});

test('active scripts cannot be stopped by disconnecting or revoking their client', async t => {
  let finish;
  const app = await harness(t, { executeScript: async () => new Promise(resolve => { finish = resolve; }) });
  const client = await app.pair();
  app.grant(client);
  const first = await app.run(client);
  await until(() => finish);
  assert.equal((await app.run(client)).status, 409);
  assert.equal((await app.request('/v1/runs/' + first.data.run.id + '/stop', { token: client.token, method: 'POST' })).status, 409);
  app.control.revoke({ id: client.deviceId });
  assert.equal(app.control.status().runs[0].status, 'running');
  finish({ status: 'Exit 0' });
  await until(() => app.control.status().runs[0].status === 'completed');
});

test('removing script permission blocks further output even when an active run finishes', async t => {
  let request, finish;
  const app = await harness(t, { executeScript: async value => {
    request = value;
    return new Promise(resolve => { finish = resolve; });
  } });
  const client = await app.pair();
  app.grant(client);
  await app.run(client);
  await until(() => request);
  app.grant(client, { scripts: [] });
  const events = app.stream(client);
  await until(() => events.events.length);
  request.onOutput('must not be shared');
  finish({ status: 'Exit 0' });
  await until(() => app.control.status().runs[0].status === 'completed');
  await delay(30);
  assert.ok(!JSON.stringify(events.events).includes('must not be shared'));
  assert.deepEqual((await app.request('/v1/runs', { token: client.token })).data.runs, []);
});

test('output stays bounded in UTF-8 and a nonzero script exit is a failed run', async t => {
  const app = await harness(t, { executeScript: async request => {
    request.onOutput('😃'.repeat(30000));
    return { status: 'Exit 7', output: 'failure' };
  } });
  const client = await app.pair();
  app.grant(client);
  await app.run(client);
  await until(() => app.control.status().runs[0].finishedAt);
  const run = app.control.status().runs[0];
  assert.equal(run.status, 'failed');
  assert.ok(Buffer.byteLength(run.output) <= 65536);
  assert.ok(!run.output.includes('\ufffd'));
});

test('malformed requests, browser origins, and persistence failures cannot start operations', async t => {
  const app = await harness(t);
  const client = await app.pair();
  app.grant(client, { terminal: true });
  assert.equal((await app.run(client, { scriptKey: undefined })).status, 400);
  assert.equal((await app.request('/v1/capabilities', { token: client.token, headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await app.request('/v1/runs', { token: client.token, method: 'POST' })).status, 415);
  fs.mkdirSync(path.join(app.directory, 'state.json.tmp'));
  assert.equal((await app.run(client)).status, 500);
  assert.equal(app.executed.length, 0);
  assert.deepEqual(app.control.status().runs, []);
  assert.throws(() => app.grant(client, { terminal: false }), /directory|EISDIR/i);
  assert.equal(app.control.status().devices[0].terminal, true);
  fs.rmdirSync(path.join(app.directory, 'state.json.tmp'));
});

test('restart preserves device grants, certificate identity, and reports interrupted runs as unknown', async t => {
  const app = await harness(t);
  const client = await app.pair();
  app.grant(client);
  const before = app.control.status();
  app.control.shutdown();
  const file = path.join(app.directory, 'state.json');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  saved.enabled = false;
  saved.runs = [{ id: 'interrupted', status: 'running' }, { id: 'queued', status: 'queued' }];
  fs.writeFileSync(file, JSON.stringify(saved));
  const restored = createRemoteControl(app.options);
  app.extraControls.push(restored);
  assert.equal(restored.status().hostId, before.hostId);
  assert.deepEqual(restored.status().devices, before.devices);
  assert.equal(restored.status().runs[0].status, 'outcome_unknown');
  assert.equal(restored.status().runs[1].status, 'canceled');
  await restored.configure({ enabled: true, host: '127.0.0.1', port: app.port });
  assert.equal(restored.status().fingerprint, before.fingerprint);
  assert.equal((await app.request('/v1/capabilities', { token: client.token })).status, 200);
});

const post = (app, client, route, data) => app.request(route, { method: 'POST', token: client.token, data });
const createConversation = (app, client, values = {}) => post(app, client, '/v1/conversations',
  { idempotencyKey: randomUUID(), serverKey: 'local:one', ...values });
const message = (app, client, id, values = {}) => post(app, client, `/v1/conversations/${id}/messages`,
  { idempotencyKey: randomUUID(), content: 'Hello', ...values });

test('chat is denied by default, server scoped, device isolated, and returns only narrow records', async t => {
  const app = await harness(t), client = await app.pair(), other = await app.pair('Other');
  assert.equal((await app.request('/v1/capabilities', { token: client.token })).data.chat, false);
  assert.equal((await createConversation(app, client)).status, 403);
  app.grant(client, { chat: true, scripts: [] });
  app.grant(other, { chat: true, scripts: [] });
  assert.equal((await createConversation(app, client, { serverKey: 'local:two' })).status, 403);
  const created = await createConversation(app, client);
  assert.equal(created.status, 200);
  const id = created.data.conversation.id;
  assert.equal((await app.request('/v1/conversations/' + id, { token: other.token })).status, 404);
  assert.equal((await message(app, other, id)).status, 404);
  assert.equal((await post(app, other, `/v1/conversations/${id}/stop`, { generationId: 'x' })).status, 404);
  const listed = await app.request('/v1/conversations', { token: client.token });
  assert.equal(listed.data.conversations.length, 1);
  assert.ok(!JSON.stringify(listed.data).includes('private-desktop'));
  assert.ok(!('messages' in listed.data.conversations[0]));
  assert.ok(!('owner' in created.data.conversation));
  assert.ok(!('model' in created.data.conversation));
  assert.ok(!('remote' in created.data.conversation));
  assert.equal((await createConversation(app, client, { serverKey: null })).status, 200);
  assert.throws(() => app.control.authorizeChat(client.deviceId, 'local:one', undefined, { action: 'command' }), /Terminal access/);
  assert.throws(() => app.control.authorizeChat(client.deviceId, 'local:one', undefined, { action: 'runScript', id: app.script.id }), /not approved/);
  for (const action of ['read', 'download', 'create', 'update', 'readScript', 'addScript', 'editScript']) {
    assert.throws(() => app.control.authorizeChat(client.deviceId, 'local:one', undefined, { action }), /cannot access files/);
  }
});

test('conversation and message keys are durable, duplicates do not generate, and SSE resumes with bounded snapshots', async t => {
  let release;
  const app = await harness(t, { generate: async (payload, context) => {
    context.publish('chatDelta', { text: 'live response' });
    await new Promise(resolve => { release = resolve; });
    context.publish('chatDelta', { text: '😃'.repeat(30000) });
    return { content: '😃'.repeat(30000), replay: { command: 'private action source' } };
  } });
  const client = await app.pair(), other = await app.pair('Other');
  app.grant(client, { chat: true }); app.grant(other, { chat: true });
  const createKey = randomUUID();
  const created = await createConversation(app, client, { idempotencyKey: createKey });
  const id = created.data.conversation.id;
  assert.equal((await createConversation(app, client, { idempotencyKey: createKey })).data.conversation.id, id);
  assert.equal((await createConversation(app, client, { idempotencyKey: createKey, serverKey: null })).status, 409);
  const events = app.stream(client, created.data.cursor), foreign = app.stream(other, created.data.cursor);
  await until(events.connected); await until(foreign.connected);
  const key = randomUUID();
  const replies = await Promise.all([message(app, client, id, { idempotencyKey: key }), message(app, client, id, { idempotencyKey: key })]);
  assert.equal(replies[0].data.generationId, replies[1].data.generationId);
  assert.equal(replies.filter(item => item.data.duplicate).length, 1);
  await until(() => release);
  assert.equal(app.generations.length, 1);
  assert.equal((await message(app, client, id, { idempotencyKey: key, content: 'different' })).status, 409);
  assert.equal((await message(app, client, id)).status, 409);
  const streaming = await app.request('/v1/conversations/' + id, { token: client.token });
  assert.equal(streaming.data.conversation.messages.at(-1).content, 'live response');
  events.close();
  release();
  await until(async () => (await app.request('/v1/conversations/' + id, { token: client.token })).data.conversation.generation.status === 'completed');
  const resumed = app.stream(client, streaming.data.cursor);
  await until(() => resumed.events.some(event => event.type === 'chat' && event.conversation.generation.status === 'completed'));
  const snapshot = (await app.request('/v1/conversations/' + id, { token: client.token })).data.conversation;
  assert.ok(Buffer.byteLength(snapshot.messages.at(-1).content) <= 32768);
  assert.equal(snapshot.messages.at(-1).contentTruncated, true);
  assert.ok(!snapshot.messages.at(-1).content.includes('\ufffd'));
  assert.ok(!JSON.stringify(snapshot).includes('private action source'));
  assert.ok(!foreign.events.some(event => event.type.startsWith('chat')));
  assert.equal((await message(app, client, id, { idempotencyKey: key })).data.duplicate, true);
  assert.equal(app.generations.length, 1);
  const durable = JSON.parse(fs.readFileSync(path.join(app.directory, 'chats.json'))).find(item => item.id === id);
  assert.equal(durable.remote.requests[0].key, key);
  assert.equal(durable.messages.length, 2);
});

test('stop targets the matching authorized generation, persists cancellation and never retries accepted work', async t => {
  let release;
  const app = await harness(t, { generate: async () => { await new Promise(resolve => { release = resolve; }); return { content: 'late result' }; } });
  const client = await app.pair(); app.grant(client, { chat: true });
  const id = (await createConversation(app, client)).data.conversation.id;
  const key = randomUUID(), accepted = await message(app, client, id, { idempotencyKey: key });
  await until(() => release);
  assert.equal((await post(app, client, `/v1/conversations/${id}/stop`, { generationId: 'wrong' })).status, 409);
  assert.equal(app.stops.length, 0);
  const canceled = await post(app, client, `/v1/conversations/${id}/stop`, { generationId: accepted.data.generationId });
  assert.equal(canceled.data.conversation.generation.status, 'canceled');
  assert.deepEqual(app.stops, [id]);
  release();
  await until(async () => (await app.request('/v1/conversations/' + id, { token: client.token })).data.conversation.messages.at(-1).status === 'canceled');
  assert.equal((await message(app, client, id, { idempotencyKey: key })).data.duplicate, true);
  assert.equal(app.generations.length, 1);
});

test('permission saves and revocation cancel chat review, block later actions and suppress event replay', async t => {
  let release, actionExecuted = false;
  const app = await harness(t, { generate: async (payload, context) => {
    context.reviewing();
    await new Promise(resolve => { release = resolve; });
    context.authorize({ action: 'command' });
    actionExecuted = true;
    return { content: 'executed' };
  } });
  const client = await app.pair(); app.grant(client, { chat: true, terminal: true });
  const created = await createConversation(app, client), id = created.data.conversation.id;
  const stream = app.stream(client, created.data.cursor); await until(stream.connected);
  await message(app, client, id);
  await until(() => release);
  app.grant(client, { chat: true, terminal: false, serverKeys: [] });
  await until(stream.ended);
  assert.equal((await app.request('/v1/conversations/' + id, { token: client.token })).status, 403);
  assert.deepEqual((await app.request('/v1/conversations', { token: client.token })).data.conversations, []);
  const replay = app.stream(client, created.data.cursor); await until(() => replay.events.length);
  assert.ok(!replay.events.some(event => event.type.startsWith('chat')));
  release();
  await delay(20);
  assert.equal(actionExecuted, false);
  app.grant(client, { chat: true });
  assert.equal((await app.request('/v1/conversations/' + id, { token: client.token })).data.conversation.generation.status, 'canceled');
  app.control.revoke({ id: client.deviceId });
  assert.equal((await app.request('/v1/conversations/' + id, { token: client.token })).status, 401);
});

test('chat actions recheck terminal grants, approved script versions, server ownership, and terminal associations', async t => {
  const app = await harness(t), client = await app.pair();
  app.grant(client, { chat: true, terminal: true });
  const terminalId = (await post(app, client, '/v1/terminals', { serverKey: 'local:one' })).data.terminalId;
  assert.equal((await createConversation(app, client, { terminalId })).status, 200);
  assert.equal((await createConversation(app, client, { terminalId, serverKey: null })).status, 404);
  const other = await app.pair('Other'); app.grant(other, { chat: true, terminal: true });
  assert.equal((await createConversation(app, other, { terminalId })).status, 404);
  app.control.authorizeChat(client.deviceId, 'local:one', undefined, { action: 'runScript', id: app.script.id });
  app.script.source = 'changed'; app.script.version = scriptVersion(app.script);
  assert.throws(() => app.control.authorizeChat(client.deviceId, 'local:one', undefined, { action: 'runScript', id: app.script.id }), /not approved/);
  app.grant(client, { chat: true, terminal: false });
  assert.throws(() => app.control.authorizeChat(client.deviceId, 'local:one', undefined, { action: 'command' }), /Terminal access/);
});

test('terminal creation captures immediate ANSI prompts, ordered control input, resize, exit and recovery without reopening', async t => {
  let app, opened = 0;
  app = await harness(t, { openTerminal: (target, { terminalId }) => {
    opened++;
    app.control.terminalData(terminalId, '\u001b[32mPassword: \u001b[0m');
  } });
  const client = await app.pair(); app.grant(client, { terminal: true });
  const result = await post(app, client, '/v1/terminals', { serverKey: 'local:one' });
  const id = result.data.terminalId;
  assert.equal(result.data.terminal.data, '\u001b[32mPassword: \u001b[0m');
  const input = data => post(app, client, `/v1/terminals/${id}/input`, data);
  assert.equal((await input({ data: 'out of order', inputSequence: 2 })).status, 409);
  const controls = 'secret\r\t\u001b[A\u001b[B\u001b[C\u001b[D\u007f\u0003\u0004';
  assert.equal((await input({ data: controls, inputSequence: 1 })).status, 200);
  assert.equal((await input({ data: controls, inputSequence: 1 })).status, 409);
  assert.deepEqual(app.written, [[id, controls]]);
  assert.equal((await post(app, client, `/v1/terminals/${id}/resize`, { cols: 120, rows: 40 })).status, 200);
  assert.deepEqual(app.resized, [[id, 120, 40]]);
  app.control.terminalData(id, 'result\r\n');
  app.control.terminalExit(id, { exitCode: 7, signal: 0 });
  const recovered = (await app.request('/v1/terminals/' + id, { token: client.token })).data.terminal;
  assert.equal(recovered.status, 'exited'); assert.equal(recovered.exitCode, 7);
  assert.equal(recovered.data, result.data.terminal.data + 'result\r\n');
  assert.equal(recovered.outputSequence, 2); assert.equal(recovered.nextInputSequence, 2);
  assert.equal((await input({ data: 'no', inputSequence: 2 })).status, 409);
  const reset = app.stream(client, 'old:99'); await until(() => reset.events.length);
  assert.equal(reset.events[0].type, 'reset'); assert.match(reset.events[0].reason, /Never automatically reopen/);
  const replay = app.stream(client, result.data.cursor);
  await until(() => replay.events.some(event => event.type === 'terminal_exit'));
  assert.deepEqual(replay.events.filter(event => event.type === 'terminal').map(event => event.data), ['result\r\n']);
  assert.equal(opened, 1);
});

test('terminal buttons use owned prompts and idempotent desktop-reviewed reboot actions', async t => {
  let app, fill, finishReview, reboots = 0;
  app = await harness(t, { terminalStatus: async () => ({ hasSudoPassword: true, rebootRequired: true }),
    fillTerminalSudo: (id, prompt) => { fill = { id, prompt }; },
    rebootTerminal: async ({ authorize, createTerminal }) => {
      await new Promise(resolve => { finishReview = resolve; });
      authorize(); reboots++;
      return { terminalId: createTerminal() };
    } });
  const client = await app.pair(), other = await app.pair('Other');
  app.grant(client, { terminal: true }); app.grant(other, { terminal: true });
  const id = (await post(app, client, '/v1/terminals', { serverKey: 'local:one' })).data.terminalId;
  app.control.terminalPrompt(id, { prompt: 17, hasSudoPassword: true });
  const status = (await app.request(`/v1/terminals/${id}/status`, { token: client.token })).data;
  assert.equal(status.rebootRequired, true); assert.notEqual(status.sudoPrompt, 17);
  assert.equal((await post(app, other, `/v1/terminals/${id}/sudo`, { prompt: status.sudoPrompt })).status, 404);
  assert.equal((await post(app, client, `/v1/terminals/${id}/sudo`, { prompt: 'stale' })).status, 409);
  assert.equal((await post(app, client, `/v1/terminals/${id}/sudo`, { prompt: status.sudoPrompt })).status, 200);
  assert.deepEqual(fill, { id, prompt: 17 });
  assert.equal((await post(app, client, `/v1/terminals/${id}/sudo`, { prompt: status.sudoPrompt })).status, 409);
  const key = randomUUID(), accepted = await post(app, client, `/v1/terminals/${id}/reboot`, { idempotencyKey: key });
  await until(() => finishReview);
  assert.equal(reboots, 0);
  assert.equal((await post(app, client, `/v1/terminals/${id}/reboot`, { idempotencyKey: key })).data.action.id, accepted.data.action.id);
  assert.equal((await app.request('/v1/terminal-actions/' + accepted.data.action.id, { token: other.token })).status, 404);
  finishReview();
  const action = await until(async () => {
    const result = await app.request('/v1/terminal-actions/' + accepted.data.action.id, { token: client.token });
    return result.data.action?.status === 'opened' && result.data.action;
  });
  assert.ok(action.outputTerminalId); assert.equal(reboots, 1);
});

test('immediate terminal exit survives a lost create response and input rate does not consume the ordinary budget', async t => {
  let app, opens = 0;
  app = await harness(t, { openTerminal: (target, { terminalId }) => {
    if (++opens === 1) {
      app.control.terminalData(terminalId, 'connection refused\r\n');
      app.control.terminalExit(terminalId, { exitCode: 255 });
    }
  } });
  const client = await app.pair(); app.grant(client, { terminal: true });
  const exited = await post(app, client, '/v1/terminals', { serverKey: 'local:one' });
  assert.equal(exited.data.terminal.status, 'exited');
  assert.equal(exited.data.terminal.exitCode, 255);
  assert.equal(exited.data.terminal.data, 'connection refused\r\n');
  const listed = await app.request('/v1/terminals', { token: client.token });
  assert.equal(listed.data.terminals[0].terminalId, exited.data.terminalId);
  const live = await post(app, client, '/v1/terminals', { serverKey: 'local:one' });
  for (let i = 1; i <= 245; i++) {
    const result = await post(app, client, `/v1/terminals/${live.data.terminalId}/input`, { data: '.', inputSequence: i });
    assert.equal(result.status, 200);
  }
  const caps = await app.request('/v1/capabilities', { token: client.token });
  assert.equal(caps.status, 200); assert.equal(caps.data.limits.terminalInputRequestsPerMinute, 1800);
  assert.equal(opens, 2);
});

test('revoking a device during reboot review cancels its action before any new terminal starts', async t => {
  let release, started = false;
  const app = await harness(t, { rebootTerminal: async ({ authorize, createTerminal }) => {
    await new Promise(resolve => { release = resolve; });
    authorize(); started = true;
    return { terminalId: createTerminal() };
  } });
  const client = await app.pair(); app.grant(client, { terminal: true });
  const id = (await post(app, client, '/v1/terminals', { serverKey: 'local:one' })).data.terminalId;
  const accepted = await post(app, client, `/v1/terminals/${id}/reboot`, { idempotencyKey: randomUUID() });
  await until(() => release);
  app.control.revoke({ id: client.deviceId });
  release();
  await until(() => JSON.parse(fs.readFileSync(path.join(app.directory, 'state.json'))).terminalActions[0].status === 'canceled');
  assert.equal(started, false);
  assert.equal((await app.request('/v1/terminal-actions/' + accepted.data.action.id, { token: client.token })).status, 401);
});

test('HTTPS chat approvals are device-owned, one-use, and honor the desktop setting', async t => {
  const executed = [];
  const app = await harness(t, { generate: async (_, context) => {
    const accepted = await context.reviewAction({ action: 'command', command: 'uptime' },
      { title: 'Run a command', source: 'uptime', target: 'Local' }, new AbortController().signal);
    context.authorize({ action: 'command' });
    if (accepted) executed.push('uptime');
    return { content: accepted ? 'executed' : 'denied' };
  } });
  const client = await app.pair(), other = await app.pair('Other');
  app.grant(client, { chat: true, terminal: true }); app.grant(other, { chat: true, terminal: true });
  const capabilities = (await app.request('/v1/capabilities', { token: client.token })).data;
  assert.equal(capabilities.chatProtocol.approvals, true);
  assert.equal(app.control.chatRequiresDesktopApproval(client.deviceId), false);
  const id = (await createConversation(app, client)).data.conversation.id;
  await message(app, client, id);
  const pending = await until(async () => {
    const generation = (await app.request('/v1/conversations/' + id, { token: client.token })).data.conversation.generation;
    return generation?.approval && generation;
  });
  assert.equal(pending.approvalLocation, 'mobile'); assert.deepEqual(executed, []);
  const route = `/v1/conversations/${id}/approval`, data = { generationId: pending.id, approvalId: pending.approval.id, accepted: true };
  assert.equal((await post(app, other, route, data)).status, 404);
  assert.equal((await post(app, client, route, { ...data, approvalId: 'stale' })).status, 409);
  assert.equal((await post(app, client, route, data)).status, 200);
  await until(() => executed.length === 1);
  assert.equal((await post(app, client, route, data)).status, 409);
  app.grant(client, { chat: true, terminal: true, requireApproval: true });
  assert.equal(app.control.chatRequiresDesktopApproval(client.deviceId), true);
});

test('Processes HTTPS routes enforce terminal and server grants, isolate devices, and encode opaque account keys', async t => {
  const sessions = [];
  const app = await harness(t, { monitorProcesses: (target, emit) => {
    const session = { target, emit, stopped: false }; sessions.push(session);
    return { stop: () => { session.stopped = true; }, validate() {} };
  } });
  const client = await app.pair(), other = await app.pair('Other');
  const route = key => '/v1/servers/' + encodeURIComponent(key) + '/processes';
  const get = (who, key) => app.request(route(key), { token: who.token });
  const remove = (who, key) => app.request(route(key), { token: who.token, method: 'DELETE' });
  const caps = (await app.request('/v1/capabilities', { token: client.token })).data;
  assert.deepEqual(caps.processes, { version: 1, pollIntervalMs: 4000 });
  assert.equal((await app.request(route('local:one'))).status, 401);
  app.grant(client, { chat: true });
  assert.equal((await get(client, 'local:one')).status, 403);
  assert.equal(sessions.length, 0);
  const accountKey = app.servers[1].key;
  app.grant(client, { terminal: true, serverKeys: ['local:one', accountKey] });
  app.grant(other, { terminal: true });
  assert.equal((await get(client, 'local:two')).status, 403);
  assert.equal((await app.request('/v1/servers/%ZZ/processes', { token: client.token })).status, 400);
  const connected = await get(client, accountKey);
  assert.deepEqual(connected.data, { status: 'connecting', sample: null });
  assert.equal(sessions[0].target.key, accountKey);
  assert.equal(sessions[0].target.owner, 'account');
  assert.equal(sessions[0].target.serverId, '1');
  sessions[0].emit({ sample: { cpu: 10, receivedAt: 12345, processes: [] } });
  assert.deepEqual((await get(client, accountKey)).data, { status: 'live', sample: { cpu: 10, receivedAt: 12345, processes: [] } });
  assert.equal((await get(other, accountKey)).status, 403);
  await get(client, 'local:one'); await get(other, 'local:one');
  sessions[1].emit({ sample: { cpu: 5, receivedAt: 999, processes: [] } });
  assert.equal((await get(other, 'local:one')).data.sample, null);
  assert.deepEqual((await remove(other, 'local:one')).data, { stopped: true });
  assert.deepEqual((await remove(other, 'local:one')).data, { stopped: true });
  assert.equal(sessions[1].stopped, false); assert.equal(sessions[2].stopped, true);
  await remove(client, 'local:one');
  assert.equal(sessions[1].stopped, true);
  app.grant(client, { terminal: false });
  assert.equal(sessions[0].stopped, true);
  assert.equal((await get(client, 'local:one')).status, 403);
});

test('Processes errors require DELETE, and revocation and host disable stop SSH monitors', async t => {
  const sessions = [];
  const app = await harness(t, { monitorProcesses: (_, emit) => {
    const session = { emit, stops: 0 }; sessions.push(session);
    return { stop: () => { session.stops++; }, validate() {} };
  } });
  const client = await app.pair(), other = await app.pair('Other');
  app.grant(client, { terminal: true }); app.grant(other, { terminal: true });
  const route = '/v1/servers/' + encodeURIComponent('local:one') + '/processes';
  const get = who => app.request(route, { token: who.token });
  await get(client);
  sessions[0].emit({ error: 'private SSH key path and server connection detail' });
  assert.equal(sessions[0].stops, 1);
  const failed = await get(client);
  assert.equal(failed.status, 200); assert.equal(failed.data.status, 'error');
  assert.ok(!failed.data.error.includes('private'));
  await get(client); assert.equal(sessions.length, 1);
  await app.request(route, { token: client.token, method: 'DELETE' });
  assert.equal((await get(client)).data.status, 'connecting');
  app.control.revoke({ id: client.deviceId });
  assert.equal(sessions[1].stops, 1);
  assert.equal((await get(client)).status, 401);
  await get(other);
  await app.control.configure({ enabled: false, host: '127.0.0.1', port: app.port });
  assert.equal(sessions[2].stops, 1);
});

test('Processes HTTP returns a bounded public error for oversized samples and requires explicit reconnect', async t => {
  const sessions = [];
  const app = await harness(t, { monitorProcesses: (_, emit) => {
    const session = { emit, stops: 0 }; sessions.push(session);
    return { stop: () => { session.stops++; }, validate() {} };
  } });
  const client = await app.pair(); app.grant(client, { terminal: true });
  const route = '/v1/servers/' + encodeURIComponent('local:one') + '/processes';
  const get = () => app.request(route, { token: client.token });
  await get();
  sessions[0].emit({ sample: { receivedAt: 1234, processes: [{ command: '😃'.repeat(524288) }] } });
  const result = await get();
  assert.equal(result.status, 200); assert.equal(result.data.status, 'error');
  assert.ok(result.data.sample === null); assert.match(result.data.error, /2 MiB/);
  assert.ok(Buffer.byteLength(JSON.stringify(result.data)) < 2097152);
  assert.equal(sessions[0].stops, 1);
  assert.equal((await get()).data.status, 'error'); assert.equal(sessions.length, 1);
  await app.request(route, { token: client.token, method: 'DELETE' });
  assert.equal((await get()).data.status, 'connecting'); assert.equal(sessions.length, 2);
});
