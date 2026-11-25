const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createRemoteProcesses, leaseMs, maxPerDevice, maxMonitors, responseByteLimit } = require('./remote-processes.cjs');

function fixture(options = {}) {
  let now = 0, sequence = 0;
  const timers = new Map(), sessions = [];
  const grants = new Map([['one', new Set(['server'])], ['two', new Set(['server'])]]);
  const service = createRemoteProcesses({
    authorize(deviceId, serverKey) {
      if (!grants.get(deviceId)?.has(serverKey)) throw Object.assign(new Error('Denied'), { status: 403 });
      return { key: serverKey, owner: 'account', serverId: '1' };
    },
    startMonitor(target, emit) {
      const session = { target, emit, stops: 0, valid: true };
      sessions.push(session);
      options.start?.(session);
      return { stop: () => { session.stops++; options.stopping?.(session); },
        validate() { if (!session.valid) throw new Error('Profile changed'); } };
    },
    setTimer(callback, ms) { const id = ++sequence; timers.set(id, { callback, at: now + ms }); return id; },
    clearTimer(id) { timers.delete(id); }
  });
  function advance(ms) {
    now += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.callback(); }
  }
  return { service, sessions, grants, timers, advance };
}
const sample = { cpu: null, cores: 2, memory: [100, 200], swap: [0, 100], load: [1, 2, 3], uptime: 42,
  receivedAt: 1795500000000, processes: [{ pid: 1, started: 3, user: 'root', state: 'S', cpu: null, rss: 10, memory: 5, command: 'init' }] };

test('GET starts one read-only monitor and returns the existing collector sample including receivedAt', () => {
  const app = fixture();
  assert.deepEqual(app.service.get('one', 'server'), { status: 'connecting', sample: null });
  assert.equal(app.sessions.length, 1);
  app.sessions[0].emit({ sample });
  assert.deepEqual(app.service.get('one', 'server'), { status: 'live', sample });
  assert.equal(app.sessions.length, 1);
  assert.deepEqual(app.sessions[0].target, { key: 'server', owner: 'account', serverId: '1' });
  app.service.stopDevice();
});

test('polling renews the 15-second lease and expiry stops SSH without an automatic reconnect', () => {
  const app = fixture(); app.service.get('one', 'server');
  app.advance(leaseMs - 1); assert.equal(app.sessions[0].stops, 0);
  app.service.get('one', 'server');
  app.advance(leaseMs - 1); assert.equal(app.sessions[0].stops, 0);
  app.advance(1); assert.equal(app.sessions[0].stops, 1);
  app.sessions[0].emit({ sample }); // Disposed collectors cannot resurrect their session.
  assert.equal(app.sessions.length, 1);
  assert.equal(app.service.get('one', 'server').status, 'connecting');
  assert.equal(app.sessions.length, 2);
  app.service.stopDevice();
});

test('devices on the same server have separate samples, leases and idempotent DELETE', () => {
  const app = fixture(); app.service.get('one', 'server'); app.service.get('two', 'server');
  app.sessions[0].emit({ sample });
  assert.equal(app.service.get('one', 'server').status, 'live');
  assert.equal(app.service.get('two', 'server').sample, null);
  assert.deepEqual(app.service.delete('two', 'server'), { stopped: true });
  assert.deepEqual(app.service.delete('two', 'server'), { stopped: true });
  assert.equal(app.sessions[0].stops, 0); assert.equal(app.sessions[1].stops, 1);
  assert.equal(app.service.get('one', 'server').sample, sample);
  app.service.stopDevice();
});

test('errors stop SSH, hide internal exception details, and remain errored until explicit DELETE', () => {
  const app = fixture(); app.service.get('one', 'server');
  app.sessions[0].emit({ sample });
  app.sessions[0].emit({ error: 'secret /Users/private/key user@internal-host' });
  assert.equal(app.sessions[0].stops, 1);
  const failed = app.service.get('one', 'server');
  assert.equal(failed.status, 'error'); assert.equal(failed.sample, sample);
  assert.ok(!failed.error.includes('secret'));
  app.advance(leaseMs * 3);
  assert.equal(app.service.get('one', 'server').status, 'error');
  assert.equal(app.sessions.length, 1);
  app.sessions[0].emit({ sample: { ...sample, cpu: 99 } });
  assert.equal(app.service.get('one', 'server').sample.cpu, null);
  app.service.delete('one', 'server');
  assert.equal(app.service.get('one', 'server').status, 'connecting');
  assert.equal(app.sessions.length, 2);
  app.service.stopDevice();
});

test('authorization is checked before starting, on reads and deletes, and before accepting collector updates', () => {
  const app = fixture();
  assert.throws(() => app.service.get('missing', 'server'), /Denied/);
  assert.equal(app.sessions.length, 0);
  app.service.get('one', 'server'); app.grants.get('one').delete('server');
  app.sessions[0].emit({ sample });
  assert.equal(app.sessions[0].stops, 1);
  assert.throws(() => app.service.get('one', 'server'), /Denied/);
  assert.throws(() => app.service.delete('one', 'server'), /Denied/);
  app.grants.get('one').add('server'); app.service.get('one', 'server');
  app.grants.get('one').delete('server');
  assert.throws(() => app.service.get('one', 'server'), /Denied/);
  assert.equal(app.sessions[1].stops, 1);
  app.service.stopDevice();
});

test('permission changes and host shutdown stop selected device monitors and cancel their lease timers', () => {
  const app = fixture(); app.service.get('one', 'server'); app.service.get('two', 'server');
  app.service.stopDevice('one');
  assert.equal(app.sessions[0].stops, 1); assert.equal(app.sessions[1].stops, 0);
  assert.equal(app.timers.size, 1);
  app.service.stopDevice(); app.service.stopDevice();
  assert.equal(app.sessions[1].stops, 1); assert.equal(app.timers.size, 0);
  app.advance(leaseMs);
  assert.equal(app.sessions.length, 2);
});

test('changed SSH connections stop the monitor, clear stale samples and require explicit reconnect', () => {
  const app = fixture(); app.service.get('one', 'server'); app.sessions[0].emit({ sample });
  app.sessions[0].valid = false;
  assert.equal(app.service.get('one', 'server').status, 'error');
  assert.equal(app.service.get('one', 'server').sample, null);
  assert.equal(app.sessions[0].stops, 1);
  assert.equal(app.sessions.length, 1);
  app.service.delete('one', 'server'); app.service.get('one', 'server');
  app.sessions[1].valid = false; app.sessions[1].emit({ sample });
  assert.equal(app.sessions[1].stops, 1);
  assert.equal(app.service.get('one', 'server').status, 'error');
  app.service.stopDevice();
});

test('synchronous startup errors and samples handle stop callbacks safely', () => {
  const app = fixture({ start: session => session.emit({ error: 'startup failure' }) });
  assert.equal(app.service.get('one', 'server').status, 'error');
  assert.equal(app.sessions[0].stops, 1);
  app.service.stopDevice();
  assert.equal(app.sessions[0].stops, 1);
  const live = fixture({ start: session => session.emit({ sample }) });
  assert.equal(live.service.get('one', 'server').sample, sample);
  live.service.stopDevice();
});

test('per-device monitor limits include failed records and DELETE releases capacity', () => {
  const app = fixture();
  for (let i = 0; i < maxPerDevice; i++) {
    const key = 'server-' + i; app.grants.get('one').add(key); app.service.get('one', key);
    app.sessions[i].emit({ error: 'failed' });
  }
  app.grants.get('one').add('extra');
  assert.throws(() => app.service.get('one', 'extra'), error => error.status === 409);
  app.service.delete('one', 'server-0');
  assert.equal(app.service.get('one', 'extra').status, 'connecting');
  app.service.stopDevice();
});

test('authorization loss during synchronous collector startup stops its SSH adapter before returning data', () => {
  const app = fixture({ start: session => {
    app.grants.get('one').delete('server');
    session.emit({ sample });
  } });
  assert.throws(() => app.service.get('one', 'server'), /Denied/);
  assert.equal(app.sessions[0].stops, 1);
  assert.equal(app.timers.size, 0);
});

test('the host monitor limit prevents unbounded SSH sessions across devices', () => {
  const app = fixture();
  for (let i = 0; i < maxMonitors; i++) {
    const device = 'device-' + i; app.grants.set(device, new Set(['server']));
    app.service.get(device, 'server');
  }
  app.grants.set('extra', new Set(['server']));
  assert.throws(() => app.service.get('extra', 'server'), error => error.status === 409);
  app.service.stopDevice('device-0');
  assert.equal(app.service.get('extra', 'server').status, 'connecting');
  app.service.stopDevice();
  assert.equal(app.timers.size, 0);
});

function sampleWithCommand(command) {
  return { ...sample, processes: [{ ...sample.processes[0], command }] };
}
const wireBytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8');

test('Processes accepts exactly 2 MiB including its envelope and rejects the next byte without truncation', () => {
  const app = fixture(); app.service.get('one', 'server');
  const overhead = wireBytes({ status: 'live', sample: sampleWithCommand('') });
  const boundary = sampleWithCommand('x'.repeat(responseByteLimit - overhead));
  app.sessions[0].emit({ sample: boundary });
  const accepted = app.service.get('one', 'server');
  assert.equal(accepted.status, 'live');
  assert.equal(wireBytes(accepted), 2097152);
  assert.equal(app.sessions[0].stops, 0);
  app.sessions[0].emit({ sample: sampleWithCommand(boundary.processes[0].command + 'x') });
  const rejected = app.service.get('one', 'server');
  assert.equal(rejected.status, 'error'); assert.ok(rejected.sample === null);
  assert.match(rejected.error, /2 MiB/);
  assert.ok(wireBytes(rejected) < responseByteLimit);
  assert.equal(app.sessions[0].stops, 1);
  app.sessions[0].emit({ sample });
  assert.equal(app.service.get('one', 'server').status, 'error');
  assert.equal(app.sessions.length, 1);
  app.service.delete('one', 'server');
  app.service.get('one', 'server'); app.sessions[1].emit({ sample });
  assert.equal(app.service.get('one', 'server').status, 'live');
  app.service.stopDevice();
});

test('Processes counts UTF-8 bytes and JSON escapes rather than raw characters', () => {
  const overhead = wireBytes({ status: 'live', sample: sampleWithCommand('') });
  for (const command of [
    '😃'.repeat(Math.floor((responseByteLimit - overhead) / 4) + 1),
    '"'.repeat(Math.floor((responseByteLimit - overhead) / 2) + 1)
  ]) {
    const app = fixture(); app.service.get('one', 'server');
    const large = sampleWithCommand(command);
    assert.ok(wireBytes({ status: 'live', sample: large }) > responseByteLimit);
    assert.ok(JSON.stringify({ status: 'live', sample: large }).length < responseByteLimit || Buffer.byteLength(command) < responseByteLimit);
    app.sessions[0].emit({ sample: large });
    const result = app.service.get('one', 'server');
    assert.equal(result.status, 'error'); assert.ok(result.sample === null);
    assert.equal(app.sessions[0].stops, 1);
    app.service.stopDevice();
  }
});

test('Processes error envelopes stay within 2 MiB even when the retained live sample previously fit exactly', () => {
  const app = fixture(); app.service.get('one', 'server');
  const overhead = wireBytes({ status: 'live', sample: sampleWithCommand('') });
  app.sessions[0].emit({ sample: sampleWithCommand('x'.repeat(responseByteLimit - overhead)) });
  app.sessions[0].emit({ error: 'SSH timeout' });
  const result = app.service.get('one', 'server');
  assert.equal(result.status, 'error'); assert.ok(result.sample === null);
  assert.match(result.error, /2 MiB/);
  assert.ok(wireBytes(result) <= responseByteLimit);
  assert.equal(app.sessions[0].stops, 1);
  app.service.stopDevice();
});
