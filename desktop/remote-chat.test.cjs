const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createRemoteChat, limits } = require('./remote-chat.cjs');

function fixture(options = {}) {
  let chats = options.chats || [], disk = JSON.stringify(chats);
  const events = [], executions = [], stops = [];
  let permitted = true, writeFailure = false;
  const service = createRemoteChat({ getChats: () => chats,
    commit(value) { if (writeFailure) throw new Error('disk full'); disk = JSON.stringify(value); chats = value; },
    authorize() { if (!permitted) throw new Error('Denied'); },
    requiresDesktopApproval: () => options.requireApproval ?? true,
    target: () => ({ serverId: 'local:one', owner: '' }),
    execute: async (payload, context) => { executions.push({ payload, context }); return options.execute ? options.execute(payload, context) : { content: 'reply' }; },
    stop: id => stops.push(id), emit: (...args) => events.push(args) });
  return { service, events, executions, stops, chats: () => chats, disk: () => disk,
    permit: value => { permitted = value; }, failWrites: () => { writeFailure = true; } };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const create = (app, key = 'create') => app.service.create('device', { idempotencyKey: key, serverKey: 'opaque' });
const send = (app, id, key = 'message') => app.service.submit('device', id, { content: 'hello', idempotencyKey: key });

test('restart preserves message keys and partial text but never resumes an interrupted model or action', async () => {
  let release;
  const original = fixture({ execute: async (payload, context) => {
    context.publish('chatDelta', { text: 'partial text' });
    await new Promise(resolve => { release = resolve; });
    return { content: 'late result' };
  } });
  const id = create(original).id, first = send(original, id);
  await tick();
  const restored = fixture({ chats: JSON.parse(original.disk()) });
  const snapshot = restored.service.get('device', id);
  assert.equal(snapshot.generation.status, 'interrupted');
  assert.equal(snapshot.messages.at(-1).content, 'partial text');
  assert.equal(snapshot.messages.at(-1).status, 'interrupted');
  const duplicate = send(restored, id);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.generationId, first.generationId);
  assert.equal(restored.executions.length, 0);
  assert.equal(restored.service.create('device', { idempotencyKey: 'create', serverKey: 'opaque' }).id, id);
  original.service.shutdown(); release();
  await tick();
  assert.equal(original.chats()[0].messages.at(-1).status, 'canceled');
  restored.service.shutdown();
});

test('revocation stops active model work and a late proposal cannot execute', async () => {
  let release, attempted = false;
  const app = fixture({ execute: async (payload, context) => {
    context.reviewing();
    await new Promise(resolve => { release = resolve; });
    context.authorize({ action: 'command' });
    attempted = true;
    return { content: 'should not happen' };
  } });
  const id = create(app).id; send(app, id); await tick();
  app.permit(false); app.service.cancelDevice('device');
  assert.deepEqual(app.stops, [id]);
  release(); await tick();
  assert.equal(attempted, false);
  assert.equal(app.chats()[0].generation.status, 'canceled');
  assert.throws(() => app.service.get('device', id), /Denied/);
  app.permit(true);
  assert.equal(send(app, id).duplicate, true);
  assert.equal(app.executions.length, 1);
  app.service.shutdown();
});

test('model failures expose a public error without provider URLs or credentials', async () => {
  const app = fixture({ execute: async () => { throw new Error('secret-token at https://private-provider.example'); } });
  const id = create(app).id; send(app, id); await tick();
  const snapshot = app.service.get('device', id);
  assert.equal(snapshot.generation.status, 'failed');
  assert.match(snapshot.generation.error, /reply failed/);
  assert.ok(!JSON.stringify(snapshot).includes('secret-token'));
  assert.ok(!JSON.stringify(snapshot).includes('private-provider'));
  app.service.shutdown();
});

test('failed durable acceptance cannot start a generation or consume its key', async () => {
  const app = fixture(), id = create(app).id;
  app.failWrites();
  assert.throws(() => send(app, id), /disk full/);
  await tick();
  assert.equal(app.executions.length, 0);
  assert.equal(app.chats()[0].remote.requests.length, 0);
  assert.equal(app.chats()[0].messages.length, 0);
});

test('conversation and submission limits reject new work without evicting accepted retry keys', async () => {
  const app = fixture();
  let first;
  for (let i = 0; i < limits.conversations; i++) {
    const created = create(app, 'create-' + i);
    first ??= created.id;
  }
  assert.throws(() => create(app, 'over-limit'), /conversation limit/);
  assert.equal(app.service.create('device', { serverKey: 'opaque', idempotencyKey: 'create-0' }).id, first);
  const item = app.chats()[0];
  item.remote.requests = Array.from({ length: limits.submissions }, (_, i) => ({ key: 'key-' + i, content: 'hello', terminalId: null, generationId: 'generation-' + i }));
  assert.throws(() => send(app, first, 'new'), /message limit/);
  assert.equal(send(app, first, 'key-0').generationId, 'generation-0');
  app.service.shutdown();
});

test('bounded snapshots cap history and UTF-8 content, while desktop continuation shares the persistent record', async () => {
  const app = fixture(); const id = create(app).id;
  const item = app.chats()[0];
  item.messages = Array.from({ length: 50 }, (_, i) => ({ id: 'm-' + i, role: 'user', status: 'completed', content: '😃'.repeat(20000) }));
  const snapshot = app.service.get('device', id);
  assert.equal(snapshot.messages.length, limits.snapshotMessages);
  assert.equal(snapshot.messagesTruncated, true);
  assert.ok(snapshot.messages.reduce((n, message) => n + Buffer.byteLength(message.content), 0) <= limits.snapshotBytes);
  assert.ok(snapshot.messages.every(message => !message.content.includes('\ufffd')));
  app.service.desktopSubmit(id, { content: 'Continue on desktop', idempotencyKey: 'desktop-message', model: 'desktop-model' });
  await tick();
  assert.equal(app.executions[0].payload.model, 'desktop-model');
  assert.equal(app.executions[0].context.remote, false);
  assert.equal(app.service.get('device', id).messages.at(-1).content, 'reply');
  assert.equal(app.chats()[0].remote.requests.at(-1).key, 'desktop-message');
  app.service.shutdown();
});

const proposal = { action: 'command', command: 'echo reviewed', token: 'internal-secret' };
const display = { title: 'Run a command', source: 'echo reviewed', target: 'Server' };
function mobileFixture(options = {}) {
  const actions = [];
  const app = fixture({ requireApproval: false, ...options, execute: async (_, context) => {
    if (!context.reviewAction) return { content: 'desktop review' };
    const accepted = await context.reviewAction(proposal, display, new AbortController().signal);
    context.authorize(proposal);
    if (accepted) actions.push(proposal.command);
    return { content: accepted ? 'executed' : 'denied' };
  } });
  return { ...app, actions };
}
function decision(app, id, accepted = true) {
  const generation = app.service.get('device', id).generation;
  return { generationId: generation.id, approvalId: generation.approval.id, accepted };
}

test('mobile reviews expose only display fields, wait for a one-use decision, and reject other devices and stale generations', async () => {
  const app = mobileFixture(), id = create(app).id; send(app, id); await tick();
  const pending = app.service.get('device', id), data = decision(app, id);
  assert.equal(pending.generation.approvalLocation, 'mobile');
  assert.equal(pending.generation.approval.source, proposal.command);
  assert.ok(!JSON.stringify(pending).includes('internal-secret'));
  assert.deepEqual(app.actions, []);
  assert.throws(() => app.service.decide('other-device', id, data), { status: 404 });
  assert.throws(() => app.service.decide('device', id, { ...data, generationId: 'old' }), { status: 409 });
  assert.throws(() => app.service.decide('device', id, { ...data, approvalId: 'old' }), { status: 409 });
  assert.throws(() => app.service.decide('device', id, { ...data, accepted: 'true' }), { status: 400 });
  app.service.decide('device', id, data);
  assert.throws(() => app.service.decide('device', id, data), { status: 409 });
  await tick();
  assert.deepEqual(app.actions, ['echo reviewed']);
  assert.equal(app.service.get('device', id).generation.approval, null);
  app.service.shutdown();
});

test('denial and stop never execute a mobile action', async () => {
  for (const stop of [false, true]) {
    const app = mobileFixture(), id = create(app).id; send(app, id); await tick();
    const data = decision(app, id, false);
    if (stop) app.service.stop('device', id, data.generationId);
    else app.service.decide('device', id, data);
    await tick();
    assert.deepEqual(app.actions, []);
    assert.equal(app.service.get('device', id).generation.approval, null);
    assert.throws(() => app.service.decide('device', id, data), { status: 409 });
    app.service.shutdown();
  }
});

test('approval checks current authority and durable storage before releasing execution', async () => {
  for (const diskFailure of [false, true]) {
    const app = mobileFixture(), id = create(app).id; send(app, id); await tick();
    const data = decision(app, id);
    if (diskFailure) app.failWrites(); else app.permit(false);
    assert.throws(() => app.service.decide('device', id, data), diskFailure ? /disk full/ : /Denied/);
    await tick();
    assert.deepEqual(app.actions, []);
    app.permit(true);
    if (!diskFailure) app.service.shutdown();
    else { try { app.service.shutdown(); } catch {} }
    await tick();
  }
});

test('restart invalidates the pending mobile review and never replays it', async () => {
  const app = mobileFixture(), id = create(app).id; send(app, id); await tick();
  const data = decision(app, id);
  const restored = mobileFixture({ chats: JSON.parse(app.disk()) });
  assert.equal(restored.service.get('device', id).generation.status, 'interrupted');
  assert.equal(restored.service.get('device', id).generation.approval, null);
  assert.throws(() => restored.service.decide('device', id, data), { status: 409 });
  assert.deepEqual(restored.actions, []);
  app.service.shutdown(); restored.service.shutdown(); await tick();
});

test('desktop approval mode and desktop-initiated generations do not offer mobile decisions', async () => {
  for (const requireApproval of [true, false]) {
    const app = mobileFixture({ requireApproval }), id = create(app).id;
    if (requireApproval) send(app, id);
    else app.service.desktopSubmit(id, { content: 'desktop', idempotencyKey: 'desktop' });
    await tick();
    assert.equal(app.executions[0].context.reviewAction, undefined);
    assert.deepEqual(app.actions, []);
    app.service.shutdown();
  }
});
