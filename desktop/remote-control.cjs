const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const os = require('node:os');
const net = require('node:net');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { createHash, randomBytes, randomUUID, timingSafeEqual, X509Certificate } = require('node:crypto');
const { createRemoteProcesses, pollIntervalMs } = require('./remote-processes.cjs');

const digest = value => createHash('sha256').update(value).digest('hex');
const scriptVersion = script => digest(JSON.stringify([script.id, script.revision ?? null, script.name, script.source]));
const secret = () => randomBytes(32).toString('base64url');
const outputLimit = 65536;
function tail(value) {
  const buffer = Buffer.from(value);
  if (buffer.length <= outputLimit) return value;
  let start = buffer.length - outputLimit;
  while ((buffer[start] & 0xc0) === 0x80) start++;
  return buffer.subarray(start).toString('utf8');
}
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' &&
  timingSafeEqual(Buffer.from(digest(a)), Buffer.from(digest(b)));
const text = (value, limit = 128) => typeof value === 'string' && value.length > 0 && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value);

async function certificates(directory) {
  const keyPath = path.join(directory, 'server-key.pem');
  const certPath = path.join(directory, 'server-cert.pem');
  if (!fs.existsSync(keyPath) || !fs.existsSync(certPath)) {
    // Generate outside the renderer. Never send the private key through IPC.
    const suffix = randomUUID();
    const keyTemp = keyPath + '.' + suffix;
    const certTemp = certPath + '.' + suffix;
    try {
      await promisify(execFile)(process.platform === 'darwin' ? '/usr/bin/openssl' : 'openssl', ['req', '-x509', '-newkey', 'rsa:3072', '-sha256', '-nodes',
        '-keyout', keyTemp, '-out', certTemp, '-days', '3650', '-subj', '/CN=Transformable Remote Control'], { timeout: 30000 });
      fs.chmodSync(keyTemp, 0o600);
      fs.chmodSync(certTemp, 0o600);
      fs.renameSync(keyTemp, keyPath);
      fs.renameSync(certTemp, certPath);
    } catch {
      throw new Error('Could not create the HTTPS certificate. Install OpenSSL and enable remote control again.');
    } finally {
      fs.rmSync(keyTemp, { force: true });
      fs.rmSync(certTemp, { force: true });
    }
  }
  const key = fs.readFileSync(keyPath);
  const cert = fs.readFileSync(certPath);
  const x509 = new X509Certificate(cert);
  if (Date.parse(x509.validTo) <= Date.now()) throw new Error('The remote HTTPS certificate has expired.');
  return { key, cert, fingerprint: digest(x509.raw) };
}

function createRemoteControl({ directory, catalog, executeScript, openTerminal, writeTerminal, resizeTerminal, closeTerminal,
  review, chat, terminalStatus, fillTerminalSudo, rebootTerminal, monitorProcesses, notify = () => {} }) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, 'state.json');
  let state;
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  state ??= { hostId: randomUUID(), enabled: false, host: '0.0.0.0', port: 47832, devices: [], runs: [] };
  for (const client of state.devices) client.chat ??= false;
  state.terminalActions ??= [];
  for (const action of state.terminalActions) if (['awaiting_approval', 'opening'].includes(action.status)) action.status = 'outcome_unknown';
  for (const run of state.runs) {
    if (['queued', 'awaiting_approval', 'running'].includes(run.status)) {
      run.status = run.status === 'running' ? 'outcome_unknown' : 'canceled';
      run.finishedAt = Date.now();
    }
  }
  let listener, fingerprint = '', invitation, saveTimer, lastError = '', transition = false, stopped = false;
  const pairings = new Map(), terminals = new Map(), streams = new Set(), events = [], rates = new Map();
  const approvals = new Map();
  const eventEpoch = randomUUID();
  let sequence = 0;
  const processes = monitorProcesses ? createRemoteProcesses({
    authorize: (id, serverKey) => checkedGrant(id, serverKey).target,
    startMonitor: monitorProcesses
  }) : null;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    fs.writeFileSync(file + '.tmp', JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
  }
  function scheduleSave() {
    saveTimer ??= setTimeout(() => {
      try { save(); } catch (error) { lastError = error.message; notify(); }
    }, 250);
  }
  save();
  function device(id) {
    const found = state.devices.find(item => item.id === id);
    if (!found || found.revokedAt) fail(401, 'Device access was revoked.');
    return found;
  }
  function prunePairings() {
    for (const [id, item] of pairings) if (item.expiresAt <= Date.now()) pairings.delete(id);
  }
  function send(stream, event) {
    if (stream.response.destroyed || stream.response.writableEnded) return;
    if (event.conversation?.terminalId) {
      try { authorizeChat(stream.deviceId, event.conversation.serverKey, event.conversation.terminalId); }
      catch { event = { ...event, conversation: { ...event.conversation, terminalId: null } }; }
    }
    if (!stream.response.write(`id: ${eventEpoch}:${event.sequence}\nevent: update\ndata: ${JSON.stringify(event)}\n\n`)) {
      // A slow consumer reconnects and resumes instead of growing a memory queue.
      stream.response.destroy();
    }
  }
  function emit(deviceId, type, data) {
    const event = { sequence: ++sequence, type, ...data };
    if (!eventAllowed(deviceId, event)) return;
    events.push({ deviceId, event });
    if (events.length > 256) events.shift();
    for (const stream of streams) if (stream.deviceId === deviceId) send(stream, event);
  }
  function cancelApprovals(id) {
    for (const [runId, pending] of approvals) if (!id || pending.deviceId === id) {
      pending.controller.abort();
      approvals.delete(runId);
    }
  }
  function detach(id) {
    processes?.stopDevice(id);
    cancelApprovals(id);
    try { chat?.cancelDevice(id); }
    catch { lastError = 'Could not persist remote chat cancellation.'; }
    for (const action of state.terminalActions) if ((!id || action.deviceId === id) && action.status === 'awaiting_approval') {
      action.status = 'canceled';
      scheduleSave();
    }
    for (const stream of streams) if (!id || stream.deviceId === id) {
      streams.delete(stream);
      stream.response.end();
    }
    for (const [terminalId, terminal] of terminals) if (!id || terminal.deviceId === id) {
      if (terminal.status === 'open') closeTerminal(terminalId);
      terminals.delete(terminalId);
    }
  }
  const publicDevice = ({ tokenHash, ...value }) => value;
  const publicScript = ({ key, id, owner, group, name, version }) => ({ key, id, owner, group, name, version });
  function status() {
    prunePairings();
    const addresses = [...new Set(Object.values(os.networkInterfaces()).flat().filter(item => item && item.family === 'IPv4').map(item => item.address))];
    const port = listener?.address()?.port ?? state.port;
    return { enabled: state.enabled, listening: Boolean(listener?.listening), host: state.host, port,
      hostId: state.hostId, fingerprint, error: lastError,
      addresses: (state.host === '0.0.0.0' ? addresses : [state.host]).map(host => `https://${host}:${port}`),
      interfaces: addresses, devices: state.devices.filter(item => !item.revokedAt).map(publicDevice),
      pairings: [...pairings.values()].filter(item => item.status === 'pending').map(({ id, name, expiresAt }) => ({ id, name, expiresAt })),
      catalog: catalog(),
      runs: state.runs.map(run => ({ ...run })) };
  }
  function checkedGrant(id, serverKey, scriptKey, version) {
    if (!state.enabled || !listener?.listening) fail(403, 'Remote control is disabled.');
    const client = device(id);
    if (!client.serverKeys.includes(serverKey)) fail(403, 'This server is not approved for this device.');
    const current = catalog();
    const target = current.servers.find(item => item.key === serverKey);
    if (!target?.configured) fail(409, 'The server connection is unavailable or changed.');
    if (!scriptKey) {
      if (!client.terminal) fail(403, 'Terminal access is denied for this device.');
      return { client, target };
    }
    const script = current.scripts.find(item => item.key === scriptKey);
    if (!script || script.version !== version || !client.scripts.some(item => item.key === scriptKey && item.version === version)) {
      fail(403, 'This script version is not approved. Ask for approval in Electron.');
    }
    if (script.owner !== target.owner) fail(403, 'The script and server belong to different accounts.');
    return { client, target, script };
  }
  function visibleRun(client, id) {
    const run = state.runs.find(item => item.id === id && item.deviceId === client.id);
    if (!run) fail(404, 'Run not found.');
    // Permission changes hide previous output for removed targets and scripts.
    checkedGrant(client.id, run.serverKey, run.scriptKey, run.version);
    return run;
  }
  function eventAllowed(deviceId, event) {
    try {
      const client = device(deviceId);
      if (event.type === 'run' || event.type === 'run_output') visibleRun(client, event.run?.id || event.runId);
      if (event.type.startsWith('chat')) chat.allowed(deviceId, event.conversationId);
      if (event.type === 'terminal' || event.type === 'terminal_exit') {
        const terminal = terminals.get(event.terminalId);
        if (!terminal || terminal.deviceId !== deviceId) return false;
        checkedGrant(deviceId, terminal.serverKey);
      }
      if (event.type === 'terminal_prompt') {
        const terminal = terminals.get(event.terminalId);
        if (!terminal || terminal.deviceId !== deviceId || terminal.status !== 'open') return false;
        checkedGrant(deviceId, terminal.serverKey);
        if (event.sudoPrompt !== terminal.promptToken) return false;
      }
      if (event.type === 'terminal_action') visibleTerminalAction(client, event.action.id);
      return true;
    } catch { return false; }
  }
  function authorizeChat(id, serverKey, terminalId, proposal) {
    if (!state.enabled || !listener?.listening) fail(403, 'Remote control is disabled.');
    const client = device(id);
    if (!chat || !client.chat) fail(403, 'Chat access is denied for this device.');
    const target = serverKey ? catalog().servers.find(item => item.key === serverKey && client.serverKeys.includes(serverKey)) : null;
    if (serverKey && !target) fail(403, 'This server is not approved for this device.');
    if (terminalId) {
      const terminal = terminals.get(terminalId);
      if (!terminal || terminal.deviceId !== id || terminal.serverKey !== serverKey || terminal.status !== 'open') fail(404, 'Terminal not found for this server.');
      checkedGrant(id, serverKey);
    }
    if (proposal) {
      if (!target) fail(403, 'This action requires an attached permitted server.');
      if (proposal.action === 'command') checkedGrant(id, serverKey);
      else if (proposal.action === 'runScript') {
        const script = catalog().scripts.find(item => item.id === proposal.id && item.owner === target.owner);
        if (!script) fail(403, 'This script is not approved.');
        checkedGrant(id, serverKey, script.key, script.version);
      } else fail(403, 'Remote chat cannot access files, read script source, or edit scripts.');
    }
    return target;
  }
  function terminalSnapshot(terminalId, terminal) {
    return { terminalId, serverKey: terminal.serverKey, status: terminal.status, data: terminal.data,
      outputSequence: terminal.outputSequence, outputTruncated: terminal.outputTruncated,
      nextInputSequence: terminal.nextInputSequence, sudoPrompt: terminal.promptToken || null,
      hasSudoPassword: terminal.hasSudoPassword === true, ...terminal.exit };
  }
  function visibleTerminalAction(client, id) {
    const action = state.terminalActions.find(item => item.id === id && item.deviceId === client.id);
    if (!action) fail(404, 'Terminal action not found.');
    checkedGrant(client.id, action.serverKey);
    return action;
  }
  function actionEvent(action) {
    save();
    emit(action.deviceId, 'terminal_action', { action: { ...action } });
  }
  async function performReboot(action) {
    if (action.status === 'canceled' || stopped) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 180000);
    approvals.set(action.id, { deviceId: action.deviceId, controller });
    const authorize = () => {
      controller.signal.throwIfAborted();
      checkedGrant(action.deviceId, action.serverKey);
      const terminal = terminals.get(action.terminalId);
      if (!terminal || terminal.deviceId !== action.deviceId || terminal.status !== 'open') fail(409, 'Terminal is closed.');
    };
    try {
      authorize();
      const result = await rebootTerminal({ terminalId: action.terminalId, signal: controller.signal, authorize,
        createTerminal() {
          authorize();
          action.status = 'opening';
          actionEvent(action); // Durable before spawning; never repeat an uncertain reboot.
          return registerTerminal(action.deviceId, action.serverKey);
        } });
      action.status = result?.terminalId ? 'opened' : 'denied';
      if (result?.terminalId) action.outputTerminalId = result.terminalId;
    } catch {
      action.status = action.status === 'opening' ? 'outcome_unknown' : controller.signal.aborted ? 'canceled' : 'failed';
    } finally {
      clearTimeout(timeout);
      approvals.delete(action.id);
      if (!stopped) {
        try { actionEvent(action); }
        catch { lastError = 'Could not persist the terminal action result.'; notify(); }
      }
    }
  }
  function registerTerminal(deviceId, serverKey, terminalId = randomUUID()) {
    checkedGrant(deviceId, serverKey);
    if ([...terminals.values()].filter(item => item.deviceId === deviceId && item.status === 'open').length >= 4) fail(409, 'A device can open at most four terminals.');
    const closed = [...terminals].filter(([, item]) => item.deviceId === deviceId && item.status !== 'open');
    for (const [id] of closed.slice(0, Math.max(0, closed.length - 15))) terminals.delete(id);
    terminals.set(terminalId, { deviceId, serverKey, status: 'open', data: '', outputSequence: 0,
      outputTruncated: false, nextInputSequence: 1 });
    return terminalId;
  }
  function runEvent(run) {
    const { output, ...summary } = run;
    if (summary.result) summary.result = { status: summary.result.status };
    emit(run.deviceId, 'run', { run: summary });
    scheduleSave();
    notify();
  }
  async function perform(run) {
    try {
      if (run.status === 'canceled') return;
      let access = checkedGrant(run.deviceId, run.serverKey, run.scriptKey, run.version);
      if (access.client.requireApproval) {
        run.status = 'awaiting_approval';
        runEvent(run);
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 180000);
        approvals.set(run.id, { controller, deviceId: run.deviceId });
        let accepted;
        try { accepted = await review(access, controller.signal); }
        finally { clearTimeout(timeout); approvals.delete(run.id); }
        if (!accepted || controller.signal.aborted) {
          if (run.status !== 'canceled') run.status = 'denied';
          return;
        }
      }
      if (run.status === 'canceled') return;
      access = checkedGrant(run.deviceId, run.serverKey, run.scriptKey, run.version);
      run.status = 'running';
      runEvent(run);
      const result = await executeScript({ ...access, runId: run.id,
        authorize: () => checkedGrant(run.deviceId, run.serverKey, run.scriptKey, run.version),
        onOutput(data) {
          run.output = tail(run.output + data);
          for (let offset = 0; offset < data.length; offset += 4096) emit(run.deviceId, 'run_output', { runId: run.id, data: data.slice(offset, offset + 4096) });
          scheduleSave();
        },
        onProgress(progress) { run.phase = progress.status; runEvent(run); }
      });
      run.status = /unknown|disconnected/i.test(result.status) ? 'outcome_unknown'
        : /^Blocked/.test(result.status) ? 'blocked'
          : result.status === 'Stopped' ? 'canceled'
            : ['Exit 0', 'Reboot verified', 'Succeeded', 'Reboot required'].includes(result.status) ? 'completed' : 'failed';
      run.result = { ...result, output: tail(String(result.output || '')) };
    } catch (error) {
      run.status = 'failed';
      run.result = { status: 'Failed', output: error.message };
    } finally {
      if (stopped) return;
      run.finishedAt = Date.now();
      runEvent(run);
    }
  }
  async function body(request) {
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) fail(415, 'Use application/json.');
    let size = 0;
    const chunks = [];
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 65536) fail(413, 'Request body exceeds 64 KiB.');
      chunks.push(chunk);
    }
    try {
      const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!result || Array.isArray(result) || typeof result !== 'object') throw new Error();
      return result;
    } catch { fail(400, 'Use a JSON object.'); }
  }
  function rate(request, inputDevice) {
    const address = inputDevice ? `terminal-input:${inputDevice}` : request.socket.remoteAddress;
    const now = Date.now();
    for (const [key, entry] of rates) if (entry.until <= now) rates.delete(key);
    let entry = rates.get(address);
    if (!entry) {
      if (rates.size >= 1024) fail(429, 'Too many connections.');
      rates.set(address, entry = { count: 0, until: now + 60000 });
    }
    if (++entry.count > (inputDevice ? 1800 : 240)) fail(429, 'Too many requests. Retry after one minute.');
  }
  function authenticate(request) {
    const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization || '')?.[1];
    const hash = bearer ? digest(bearer) : '';
    const client = state.devices.find(item => !item.revokedAt && equal(item.tokenHash, hash));
    if (!client) fail(401, 'A paired device token is required.');
    return client;
  }
  async function route(request, response) {
    if (request.headers.origin) fail(403, 'Browser origins are not supported. Use the native mobile client.');
    const url = new URL(request.url, 'https://localhost');
    const endpoint = url.pathname;
    const method = request.method;
    let inputDevice;
    if (method === 'POST' && /^\/v1\/terminals\/[^/]+\/input$/.test(endpoint)) {
      try { inputDevice = authenticate(request).id; }
      catch (error) { rate(request); throw error; }
    }
    rate(request, inputDevice);
    if (method === 'POST' && endpoint === '/v1/pair') {
      const data = await body(request);
      prunePairings();
      if (!invitation || invitation.expiresAt <= Date.now() || !equal(invitation.secret, data.invitation)) fail(403, 'The invitation is invalid or expired.');
      if (!text(data.name, 80)) fail(400, 'Enter a device name of 1 to 80 characters.');
      if (pairings.size >= 8) fail(429, 'Too many pending pairings.');
      const id = randomUUID(), claimSecret = secret();
      pairings.set(id, { id, claimHash: digest(claimSecret), name: data.name, status: 'pending', expiresAt: Date.now() + 300000 });
      invitation = undefined;
      notify();
      return { requestId: id, claimSecret, status: 'pending', expiresAt: pairings.get(id).expiresAt };
    }
    if (method === 'POST' && endpoint === '/v1/pair/claim') {
      const data = await body(request);
      prunePairings();
      const pairing = pairings.get(data.requestId);
      if (!pairing || !equal(pairing.claimHash, typeof data.claimSecret === 'string' ? digest(data.claimSecret) : '')) fail(403, 'Pairing claim is invalid or expired.');
      if (pairing.status === 'approved') {
        device(pairing.deviceId);
        pairings.delete(pairing.id);
        return { status: 'approved', deviceId: pairing.deviceId, token: pairing.token, hostId: state.hostId };
      }
      return { status: pairing.status };
    }
    const client = authenticate(request);
    if (method === 'GET' && endpoint === '/v1/capabilities') return {
      apiVersion: 1, hostId: state.hostId, deviceId: client.id, name: client.name, terminal: client.terminal,
      requireApproval: client.requireApproval, scriptEditing: false, eventEpoch,
      chat: Boolean(chat && client.chat),
      chatProtocol: chat ? { version: 1, scope: 'device-created', actions: ['command', 'runScript'], approvals: true,
        fileAccess: false, scriptEditing: false, limits: chat.limits } : undefined,
      terminalProtocol: { version: 2, snapshots: true, inputSequence: true },
      terminalActions: { version: 1, sudoFill: Boolean(fillTerminalSudo), reboot: Boolean(rebootTerminal), status: Boolean(terminalStatus) },
      processes: processes ? { version: 1, pollIntervalMs } : undefined,
      limits: { outputBytes: outputLimit, terminalInputBytes: 16384, requestsPerMinute: 240, terminalInputRequestsPerMinute: 1800 },
      scriptExecution: 'one-server-per-request', events: 'sse'
    };
    if (method === 'GET' && endpoint === '/v1/servers') return { servers: catalog().servers.filter(item => client.serverKeys.includes(item.key)) };
    const processRoute = /^\/v1\/servers\/([^/]+)\/processes$/.exec(endpoint);
    if (processes && processRoute && ['GET', 'DELETE'].includes(method)) {
      let serverKey;
      try { serverKey = decodeURIComponent(processRoute[1]); }
      catch { fail(400, 'Invalid encoded server key.'); }
      if (!text(serverKey, 2048)) fail(400, 'Supply an opaque server key.');
      return method === 'GET' ? processes.get(client.id, serverKey) : processes.delete(client.id, serverKey);
    }
    if (method === 'GET' && endpoint === '/v1/scripts') {
      const current = catalog();
      return { scripts: current.scripts.filter(item => client.scripts.some(grant => grant.key === item.key && grant.version === item.version) &&
        current.servers.some(server => client.serverKeys.includes(server.key) && server.owner === item.owner)).map(publicScript) };
    }
    if (method === 'GET' && endpoint === '/v1/runs') return {
      runs: state.runs.filter(item => item.deviceId === client.id).filter(item => {
        try { visibleRun(client, item.id); return true; } catch { return false; }
      })
    };
    if (chat && endpoint === '/v1/conversations') {
      authorizeChat(client.id, null);
      if (method === 'GET') return { conversations: chat.list(client.id), cursor: `${eventEpoch}:${sequence}` };
      if (method === 'POST') return { conversation: chat.create(client.id, await body(request)), cursor: `${eventEpoch}:${sequence}` };
    }
    const conversationRoute = /^\/v1\/conversations\/([^/]+)(?:\/(messages|stop|approval))?$/.exec(endpoint);
    if (chat && conversationRoute) {
      const [, id, action] = conversationRoute;
      if (method === 'GET' && !action) return { conversation: chat.get(client.id, id), cursor: `${eventEpoch}:${sequence}` };
      if (method === 'POST' && action === 'approval') return { ...chat.decide(client.id, id, await body(request)), cursor: `${eventEpoch}:${sequence}` };
      if (method === 'POST' && action === 'messages') return { ...chat.submit(client.id, id, await body(request)), cursor: `${eventEpoch}:${sequence}` };
      if (method === 'POST' && action === 'stop') {
        const data = await body(request);
        return { ...chat.stop(client.id, id, data.generationId), cursor: `${eventEpoch}:${sequence}` };
      }
    }
    if (method === 'POST' && endpoint === '/v1/runs') {
      const data = await body(request);
      if (!text(data.idempotencyKey)) fail(400, 'Supply an idempotencyKey of 1 to 128 characters.');
      if (!text(data.scriptKey, 2048) || !text(data.version, 64) || !text(data.serverKey, 2048)) fail(400, 'Supply serverKey, scriptKey, and version.');
      checkedGrant(client.id, data.serverKey, data.scriptKey, data.version);
      const existing = state.runs.find(item => item.deviceId === client.id && item.idempotencyKey === data.idempotencyKey);
      if (existing) {
        if (existing.serverKey !== data.serverKey || existing.scriptKey !== data.scriptKey || existing.version !== data.version) fail(409, 'The idempotency key belongs to another request.');
        return { run: existing };
      }
      if (state.runs.some(item => item.serverKey === data.serverKey && ['queued', 'awaiting_approval', 'running'].includes(item.status))) fail(409, 'This server already has a remote run.');
      if (state.runs.filter(item => ['queued', 'awaiting_approval', 'running'].includes(item.status)).length >= 16) fail(409, 'There are already 16 active remote runs.');
      const run = { id: randomUUID(), deviceId: client.id, deviceName: client.name, serverKey: data.serverKey,
        scriptKey: data.scriptKey, version: data.version, idempotencyKey: data.idempotencyKey,
        status: 'queued', createdAt: Date.now(), output: '' };
      // Persist before executing. Disk failures cannot accidentally start a run.
      const previous = state.runs;
      state.runs = [...state.runs.filter(item => !item.finishedAt), ...state.runs.filter(item => item.finishedAt).slice(-99), run];
      try { save(); } catch (error) { state.runs = previous; throw error; }
      setImmediate(() => { if (!stopped) void perform(run); });
      return { run };
    }
    const runRoute = /^\/v1\/runs\/([^/]+)(\/stop)?$/.exec(endpoint);
    if (runRoute) {
      const run = visibleRun(client, runRoute[1]);
      if (method === 'GET' && !runRoute[2]) return { run };
      if (method === 'POST' && runRoute[2]) {
        if (run.status === 'running') fail(409, 'The script is running. Active scripts are not interrupted.');
        if (['queued', 'awaiting_approval'].includes(run.status)) {
          run.status = 'canceled';
          approvals.get(run.id)?.controller.abort();
          runEvent(run);
        }
        return { run };
      }
    }
    if (method === 'POST' && endpoint === '/v1/terminals') {
      const data = await body(request);
      const access = checkedGrant(client.id, data.serverKey);
      // Register ownership before spawning: SSH can emit a password prompt or
      // exit synchronously, before the create response reaches the client.
      const terminalId = registerTerminal(client.id, data.serverKey);
      try { openTerminal(access.target, { terminalId }); }
      catch (error) { terminals.delete(terminalId); throw error; }
      return { terminalId, terminal: terminalSnapshot(terminalId, terminals.get(terminalId)), cursor: `${eventEpoch}:${sequence}` };
    }
    if (method === 'GET' && endpoint === '/v1/terminals') return {
      terminals: [...terminals].flatMap(([id, terminal]) => {
        try {
          if (terminal.deviceId !== client.id) return [];
          checkedGrant(client.id, terminal.serverKey);
          const { data, ...summary } = terminalSnapshot(id, terminal);
          return [summary];
        } catch { return []; }
      }), cursor: `${eventEpoch}:${sequence}`
    };
    const terminalActionRoute = /^\/v1\/terminal-actions\/([^/]+)$/.exec(endpoint);
    if (method === 'GET' && terminalActionRoute) return { action: visibleTerminalAction(client, terminalActionRoute[1]) };
    const terminalRoute = /^\/v1\/terminals\/([^/]+)(?:\/(input|resize|status|sudo|reboot))?$/.exec(endpoint);
    if (terminalRoute) {
      const terminalId = terminalRoute[1], terminal = terminals.get(terminalId);
      if (!terminal || terminal.deviceId !== client.id) fail(404, 'Terminal not found.');
      checkedGrant(client.id, terminal.serverKey);
      if (method === 'GET' && !terminalRoute[2]) return { terminal: terminalSnapshot(terminalId, terminal), cursor: `${eventEpoch}:${sequence}` };
      if (method === 'GET' && terminalRoute[2] === 'status' && terminalStatus) {
        if (terminal.status !== 'open') fail(409, 'Terminal is closed.');
        const result = await terminalStatus(terminalId);
        checkedGrant(client.id, terminal.serverKey);
        if (terminals.get(terminalId) !== terminal || terminal.status !== 'open') fail(409, 'Terminal is closed.');
        terminal.hasSudoPassword = result.hasSudoPassword === true;
        return { sudoPrompt: terminal.promptToken || null, hasSudoPassword: terminal.hasSudoPassword, rebootRequired: result.rebootRequired };
      }
      if (method === 'POST' && terminalRoute[2] === 'sudo' && fillTerminalSudo) {
        const data = await body(request);
        checkedGrant(client.id, terminal.serverKey);
        if (terminals.get(terminalId) !== terminal || terminal.status !== 'open' || !terminal.promptToken || data.prompt !== terminal.promptToken) fail(409, 'This sudo prompt is no longer active.');
        fillTerminalSudo(terminalId, terminal.prompt);
        // Consume even if an adapter does not emit a cleared prompt callback.
        terminal.prompt = null;
        terminal.promptToken = null;
        return { accepted: true };
      }
      if (method === 'POST' && terminalRoute[2] === 'reboot' && rebootTerminal) {
        const data = await body(request);
        checkedGrant(client.id, terminal.serverKey);
        if (terminals.get(terminalId) !== terminal || terminal.status !== 'open') fail(409, 'Terminal is closed.');
        if (!text(data.idempotencyKey)) fail(400, 'Supply an idempotencyKey.');
        const existing = state.terminalActions.find(item => item.deviceId === client.id && item.idempotencyKey === data.idempotencyKey);
        if (existing) {
          if (existing.terminalId !== terminalId) fail(409, 'The idempotency key belongs to another terminal.');
          return { action: visibleTerminalAction(client, existing.id) };
        }
        if (state.terminalActions.length >= 1000) fail(409, 'The terminal action history is full.');
        if (state.terminalActions.some(item => item.deviceId === client.id && ['awaiting_approval', 'opening'].includes(item.status))) fail(409, 'This device already has a pending terminal action.');
        const action = { id: randomUUID(), deviceId: client.id, serverKey: terminal.serverKey, terminalId,
          idempotencyKey: data.idempotencyKey, status: 'awaiting_approval', createdAt: Date.now() };
        state.terminalActions.push(action);
        try { save(); } catch (error) { state.terminalActions.pop(); throw error; }
        setImmediate(() => { if (!stopped) void performReboot(action); });
        return { action };
      }
      if (method === 'DELETE' && !terminalRoute[2]) {
        if (terminal.status === 'open') closeTerminal(terminalId);
        terminals.delete(terminalId);
        return { closed: true };
      }
      if (method === 'POST' && terminalRoute[2] === 'input') {
        const data = await body(request);
        checkedGrant(client.id, terminal.serverKey);
        if (terminals.get(terminalId) !== terminal || terminal.status !== 'open') fail(409, 'Terminal is closed.');
        if (typeof data.data !== 'string' || Buffer.byteLength(data.data) > 16384) fail(400, 'Terminal input exceeds 16 KiB.');
        if (data.inputSequence !== undefined && data.inputSequence !== terminal.nextInputSequence) fail(409, `Expected inputSequence ${terminal.nextInputSequence}. Do not replay uncertain input.`);
        writeTerminal(terminalId, data.data);
        terminal.nextInputSequence++;
        return { accepted: true, nextInputSequence: terminal.nextInputSequence };
      }
      if (method === 'POST' && terminalRoute[2] === 'resize') {
        const data = await body(request);
        checkedGrant(client.id, terminal.serverKey);
        if (terminals.get(terminalId) !== terminal || terminal.status !== 'open') fail(409, 'Terminal is closed.');
        if (![data.cols, data.rows].every(value => Number.isInteger(value) && value >= 2 && value <= 500)) fail(400, 'Terminal dimensions must be integers from 2 to 500.');
        resizeTerminal(terminalId, data.cols, data.rows);
        return { accepted: true };
      }
    }
    if (method === 'GET' && endpoint === '/v1/events') {
      if ([...streams].filter(item => item.deviceId === client.id).length >= 2) fail(429, 'A device can open at most two event streams.');
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      response.flushHeaders();
      const stream = { deviceId: client.id, response };
      streams.add(stream);
      response.on('error', () => response.destroy());
      const cursor = request.headers['last-event-id'] || url.searchParams.get('after') || '';
      const [epoch, number] = cursor.split(':');
      const after = Number(number);
      if (epoch !== eventEpoch || !Number.isSafeInteger(after) || after > sequence || after < (events[0]?.event.sequence ?? sequence) - 1) {
        send(stream, { sequence, type: 'reset', reason: 'Fetch capabilities, catalog, runs, terminal snapshots, and conversations. Never automatically reopen terminals or replay input.' });
      } else for (const item of events) if (item.deviceId === client.id && item.event.sequence > after && eventAllowed(client.id, item.event)) send(stream, item.event);
      const heartbeat = setInterval(() => { if (!response.write(': heartbeat\n\n')) response.destroy(); }, 15000);
      response.on('close', () => { clearInterval(heartbeat); streams.delete(stream); });
      return undefined;
    }
    fail(404, 'API route not found.');
  }
  async function start() {
    const tls = await certificates(directory);
    fingerprint = tls.fingerprint;
    const server = https.createServer({ key: tls.key, cert: tls.cert, minVersion: 'TLSv1.2', maxHeaderSize: 8192 }, async (request, response) => {
      try {
        const result = await route(request, response);
        if (result === undefined) return;
        response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        response.end(JSON.stringify(result));
      } catch (error) {
        if (response.headersSent) return response.destroy();
        response.writeHead(error.status || 500, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify({ error: { message: error.status ? error.message : 'The desktop could not process the request.' } }));
      }
    });
    server.requestTimeout = 15000;
    server.headersTimeout = 10000;
    server.maxConnections = 64;
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(state.port, state.host, resolve);
    });
    server.on('error', error => { lastError = error.message; notify(); });
    listener = server;
    lastError = '';
  }
  function stop() {
    invitation = undefined;
    pairings.clear();
    detach();
    const server = listener;
    listener = undefined;
    server?.close();
    server?.closeAllConnections();
  }
  return {
    status,
    async restore() {
      transition = true;
      try { if (state.enabled) await start(); }
      catch (error) { lastError = error.message; }
      finally { transition = false; }
      return status();
    },
    async configure({ enabled, host, port }) {
      if (transition) throw new Error('Wait for remote control settings to finish saving.');
      if (typeof enabled !== 'boolean' || net.isIP(host) !== 4 || !Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Use an IPv4 bind address and a port from 1024 to 65535.');
      transition = true;
      stop();
      const previous = { enabled: state.enabled, host: state.host, port: state.port };
      Object.assign(state, { enabled, host, port });
      try {
        if (enabled) await start();
        save();
      } catch (error) {
        stop();
        Object.assign(state, previous);
        state.enabled = false;
        lastError = error.message;
        try { save(); } catch {}
        throw error;
      } finally { transition = false; notify(); }
      return status();
    },
    invite() {
      if (!listener?.listening) throw new Error('Enable remote control before pairing a device.');
      invitation = { secret: secret(), expiresAt: Date.now() + 300000 };
      return { protocol: 'transformable-remote-v1', hostId: state.hostId, fingerprint, urls: status().addresses,
        invitation: invitation.secret, expiresAt: invitation.expiresAt };
    },
    decidePairing({ id, accepted }) {
      prunePairings();
      const pairing = pairings.get(id);
      if (!pairing || pairing.status !== 'pending') throw new Error('This pairing request has expired.');
      if (accepted === true) {
        if (state.devices.filter(item => !item.revokedAt).length >= 32) throw new Error('Revoke a device before adding more than 32 devices.');
        const token = secret();
        const client = { id: randomUUID(), name: pairing.name, tokenHash: digest(token), createdAt: Date.now(),
          serverKeys: [], scripts: [], terminal: false, chat: false, requireApproval: true };
        state.devices.push(client);
        try { save(); } catch (error) { state.devices.pop(); throw error; }
        Object.assign(pairing, { status: 'approved', deviceId: client.id, token });
      } else pairing.status = 'denied';
      notify();
      return status();
    },
    chatRequiresDesktopApproval(id) {
      authorizeChat(id, null);
      return device(id).requireApproval;
    },
    updateDevice({ id, name, serverKeys, scripts, terminal, chat: chatPermission, requireApproval }) {
      const client = device(id), current = catalog();
      chatPermission ??= client.chat;
      if (!text(name, 80) || !Array.isArray(serverKeys) || !Array.isArray(scripts) || typeof terminal !== 'boolean' || typeof requireApproval !== 'boolean') throw new Error('Invalid device permissions.');
      if (typeof chatPermission !== 'boolean') throw new Error('Invalid chat permission.');
      if (serverKeys.length > 1000 || scripts.length > 1000 || serverKeys.some(key => !current.servers.some(item => item.key === key)) ||
        scripts.some(grant => !current.scripts.some(item => item.key === grant.key && item.version === grant.version))) throw new Error('A server or script changed. Reload permissions and approve the current version.');
      const previous = { ...client };
      Object.assign(client, { name, serverKeys: [...new Set(serverKeys)], scripts: scripts.map(({ key, version }) => ({ key, version })), terminal, chat: chatPermission, requireApproval });
      try { save(); } catch (error) { Object.assign(client, previous); throw error; }
      detach(id);
      events.splice(0, events.length, ...events.filter(item => item.deviceId !== id));
      emit(id, 'permissions', { refresh: true });
      notify();
      return status();
    },
    revoke({ id }) {
      const client = device(id);
      client.revokedAt = Date.now();
      try { save(); } catch (error) { delete client.revokedAt; throw error; }
      detach(id);
      for (const [key, item] of pairings) if (item.deviceId === id) pairings.delete(key);
      notify();
      return status();
    },
    terminalData(id, data) {
      const terminal = terminals.get(id);
      if (!terminal || terminal.status !== 'open') return;
      try { checkedGrant(terminal.deviceId, terminal.serverKey); }
      catch { closeTerminal(id); terminals.delete(id); return; }
      terminal.outputTruncated ||= Buffer.byteLength(terminal.data + data) > outputLimit;
      terminal.data = tail(terminal.data + data);
      for (let offset = 0; offset < data.length; offset += 8192) emit(terminal.deviceId, 'terminal', {
        terminalId: id, data: data.slice(offset, offset + 8192), outputSequence: ++terminal.outputSequence });
    },
    terminalExit(id, result) {
      const terminal = terminals.get(id);
      if (terminal) {
        terminal.status = 'exited';
        terminal.prompt = null;
        terminal.promptToken = null;
        terminal.exit = { exitCode: result.exitCode, signal: result.signal };
        emit(terminal.deviceId, 'terminal_exit', { terminalId: id, ...terminal.exit, outputSequence: terminal.outputSequence });
      }
    },
    terminalPrompt(id, { prompt, hasSudoPassword }) {
      const terminal = terminals.get(id);
      if (!terminal || terminal.status !== 'open') return;
      terminal.prompt = prompt;
      terminal.promptToken = prompt ? randomUUID() : null;
      terminal.hasSudoPassword = hasSudoPassword === true;
      emit(terminal.deviceId, 'terminal_prompt', { terminalId: id, sudoPrompt: terminal.promptToken, hasSudoPassword: terminal.hasSudoPassword });
    },
    authorizeChat,
    registerChatTerminal: (deviceId, serverKey) => registerTerminal(deviceId, serverKey),
    chatEvent: (deviceId, type, data) => emit(deviceId, type, data),
    hasActiveRuns() { return state.runs.some(run => run.status === 'running'); },
    ownsRunningTarget(key) { return state.runs.some(run => run.serverKey === key && run.status === 'running'); },
    shutdown() {
      if (stopped) return;
      stopped = true;
      stop();
      chat?.shutdown();
      for (const run of state.runs) if (['queued', 'awaiting_approval', 'running'].includes(run.status)) {
        run.status = run.status === 'running' ? 'outcome_unknown' : 'canceled';
        run.finishedAt = Date.now();
      }
      for (const action of state.terminalActions) if (['awaiting_approval', 'opening'].includes(action.status)) {
        action.status = action.status === 'opening' ? 'outcome_unknown' : 'canceled';
      }
      save();
    }
  };
}

module.exports = { createRemoteControl, scriptVersion };
