const { randomUUID } = require('node:crypto');

const limits = { conversations: 100, submissions: 200, messageBytes: 16384, snapshotMessages: 30,
  snapshotBytes: 262144, messageSnapshotBytes: 32768 };
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const validKey = value => typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[\x00-\x1f\x7f]/.test(value);
function suffix(value, bytes) {
  const buffer = Buffer.from(value);
  let start = Math.max(0, buffer.length - bytes);
  while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start++;
  return buffer.subarray(start).toString();
}

// Remote conversations live in the same store as desktop conversations. Only this
// service writes their messages; stale renderer autosaves cannot replace them.
function createRemoteChat({ getChats, commit, authorize, execute, stop, target, requiresDesktopApproval = () => true, emit = () => {} }) {
  const active = new Map();
  let stopped = false;
  function record(id) {
    const found = getChats().find(item => item.id === id && item.remote);
    if (!found) fail(404, 'Conversation not found.');
    return found;
  }
  function allowed(deviceId, id) {
    const item = record(id);
    if (item.remote.deviceId !== deviceId) fail(404, 'Conversation not found.');
    authorize(deviceId, item.remote.serverKey);
    return item;
  }
  function snapshot(item) {
    let budget = limits.snapshotBytes;
    const messages = item.messages.slice(-limits.snapshotMessages).reverse().map(message => {
      const content = suffix(message.content || '', Math.min(limits.messageSnapshotBytes, budget));
      budget -= Buffer.byteLength(content);
      return { id: message.id, role: message.role, content, status: message.status,
        generationId: message.generationId, contentTruncated: content !== message.content };
    }).reverse();
    let terminalId = item.remote.terminalId || null;
    if (terminalId) {
      try { authorize(item.remote.deviceId, item.remote.serverKey, terminalId); } catch { terminalId = null; }
    }
    return { id: item.id, title: item.title, serverKey: item.remote.serverKey, createdAt: item.createdAt,
      updatedAt: item.updatedAt, revision: item.revision, terminalId,
      generation: item.generation ? { ...item.generation } : null, messages,
      messagesTruncated: messages.length !== item.messages.length };
  }
  function replace(next) {
    commit(getChats().map(item => item.id === next.id ? next : item), next);
    return next;
  }
  function update(id, change) {
    const current = record(id);
    return replace({ ...current, ...change(current), updatedAt: Date.now(), revision: current.revision + 1 });
  }
  function announce(item, type = 'chat') {
    emit(item.remote.deviceId, type, { conversationId: item.id, conversation: snapshot(item) });
  }
  // A restart preserves accepted request keys and partial text, never generations.
  const recovered = getChats().map(item => {
    if (!item.remote || !['queued', 'streaming', 'awaiting_approval'].includes(item.generation?.status)) return item;
    return { ...item, revision: item.revision + 1,
      generation: { ...item.generation, status: 'interrupted', approval: null, approvalLocation: undefined, error: 'Electron restarted. The action outcome can be unknown.' },
      messages: item.messages.map(message => message.id === item.generation.messageId ? { ...message, status: 'interrupted' } : message) };
  });
  if (recovered.some((item, i) => item !== getChats()[i])) commit(recovered);

  async function generate(id, generationId) {
    const job = active.get(id);
    function guard(proposal) {
      if (stopped || job.canceled || active.get(id) !== job) fail(409, 'This generation was stopped.');
      if (job.storageFailed) fail(500, 'Chat storage is unavailable.');
      const item = record(id);
      if (job.remote) {
        allowed(item.remote.deviceId, id);
        authorize(item.remote.deviceId, item.remote.serverKey, undefined, proposal);
      }
    }
    function flushDelta() {
      clearTimeout(job.flushTimer);
      job.flushTimer = undefined;
      if (job.pendingText === undefined) return;
      guard();
      const content = job.pendingText;
      job.pendingText = undefined;
      const next = update(id, current => ({ generation: { ...current.generation, status: 'streaming' },
        messages: current.messages.map(message => message.id === current.generation.messageId
          ? { ...message, content, status: 'streaming' } : message) }));
      const text = suffix(content, limits.messageSnapshotBytes);
      emit(next.remote.deviceId, 'chat_delta', { conversationId: id, generationId,
        messageId: next.generation.messageId, revision: next.revision, text, contentTruncated: text !== content });
    }
    try {
      guard();
      let item = update(id, () => ({ generation: { ...record(id).generation, status: 'streaming' } }));
      announce(item);
      const payload = { id, serverId: item.project, owner: item.owner, model: item.model,
        messages: item.messages.filter(message => message.id !== item.generation.messageId) };
      if (job.remote && item.remote.serverKey) {
        const currentTarget = target(item.remote.serverKey);
        if (!currentTarget || currentTarget.serverId !== item.project || currentTarget.owner !== item.owner) fail(409, 'The conversation server changed.');
      }
      const result = await execute(payload, {
        remote: job.remote, deviceId: item.remote.deviceId, serverKey: item.remote.serverKey,
        authorize: guard,
        publish(type, data) {
          guard();
          if (type !== 'chatDelta') return;
          job.pendingText = data.text;
          if (!job.hasDelta) { job.hasDelta = true; flushDelta(); }
          else job.flushTimer ??= setTimeout(() => {
            try { flushDelta(); }
            catch { job.storageFailed = true; stop(id); }
          }, 100);
        },
        reviewAction: job.remote && !requiresDesktopApproval(item.remote.deviceId) ? async (proposal, display, signal) => {
          guard(proposal);
          signal.throwIfAborted();
          flushDelta();
          if (Buffer.byteLength(display.source) > limits.snapshotBytes) fail(400, 'This action is too large for mobile review. Use Electron.');
          const approval = { id: randomUUID(), action: proposal.action, title: display.title,
            source: display.source, target: display.target };
          let finish;
          const decision = new Promise(resolve => { finish = resolve; });
          const abort = () => finish(false);
          job.review = { approval, proposal, finish };
          signal.addEventListener('abort', abort, { once: true });
          try {
            const next = update(id, current => ({ generation: { ...current.generation,
              status: 'awaiting_approval', approvalLocation: 'mobile', approval } }));
            announce(next);
            const accepted = await decision;
            signal.throwIfAborted();
            guard(proposal);
            return accepted;
          } finally {
            signal.removeEventListener('abort', abort);
            if (job.review?.approval.id === approval.id) job.review = undefined;
          }
        } : undefined,
        reviewing() {
          guard();
          flushDelta();
          const next = update(id, current => ({ generation: { ...current.generation, status: 'awaiting_approval', approvalLocation: 'desktop', approval: null } }));
          announce(next);
        },
        associate(terminalId) {
          guard();
          const next = update(id, current => ({ remote: { ...current.remote, terminalId } }));
          announce(next);
        }
      });
      guard();
      flushDelta();
      item = update(id, current => ({ generation: { ...current.generation, status: 'completed', approval: null, approvalLocation: undefined },
        messages: current.messages.map(message => message.id === current.generation.messageId
          ? { ...message, ...result, role: 'assistant', status: 'completed' } : message) }));
      announce(item);
    } catch {
      // Provider exceptions can contain API URLs, account details or credentials.
      // Remote errors intentionally contain only this narrow public description.
      if (!stopped) {
        try {
          const item = update(id, current => ({ generation: { ...current.generation,
            status: job.canceled ? 'canceled' : 'failed', approval: null, approvalLocation: undefined, error: job.canceled ? undefined : 'The reply failed on Electron. Review the desktop before retrying any action.' },
            messages: current.messages.map(message => message.id === current.generation.messageId
              ? { ...message, status: job.canceled ? 'canceled' : 'failed' } : message) }));
          announce(item, 'chat');
        } catch {
          stop(id);
          // Accepted keys are already durable. A disk failure must neither
          // restart this generation nor produce an unhandled promise rejection.
          record(id).generation = { ...record(id).generation, status: 'failed', approval: null, approvalLocation: undefined, error: 'Chat storage is unavailable on Electron.' };
        }
      }
    } finally { clearTimeout(job.flushTimer); if (active.get(id) === job) active.delete(id); }
  }
  function submit(deviceId, id, data, desktop = false) {
    if (stopped) fail(409, 'Chat is shutting down.');
    let item = desktop ? record(id) : allowed(deviceId, id);
    if (!validKey(data.idempotencyKey) || typeof data.content !== 'string' || !data.content.trim() || Buffer.byteLength(data.content) > limits.messageBytes) {
      fail(400, 'Supply content (1 to 16384 UTF-8 bytes) and an idempotencyKey (1 to 128 characters).');
    }
    const terminalId = data.terminalId ?? null;
    const existing = item.remote.requests.find(request => request.key === data.idempotencyKey);
    if (existing) {
      if (existing.content !== data.content || existing.terminalId !== terminalId) fail(409, 'The idempotency key belongs to another message.');
      if (!desktop && terminalId) authorize(deviceId, item.remote.serverKey, undefined, { action: 'command' });
      return { conversation: snapshot(item), generationId: existing.generationId, duplicate: true };
    }
    if (!desktop && terminalId) authorize(deviceId, item.remote.serverKey, terminalId);
    if (active.has(id)) fail(409, 'This conversation already has an active generation.');
    if (active.size >= 8) fail(409, 'There are already eight active chat generations.');
    if (item.remote.requests.length >= limits.submissions) fail(409, 'This conversation reached its message limit. Create a new conversation.');
    const generationId = randomUUID(), messageId = randomUUID();
    item = update(id, current => ({
      model: desktop && typeof data.model === 'string' ? data.model : current.model,
      title: current.messages.length ? current.title : data.content.slice(0, 42),
      remote: { ...current.remote, terminalId: terminalId || current.remote.terminalId,
        requests: [...current.remote.requests, { key: data.idempotencyKey, content: data.content, terminalId, generationId }] },
      generation: { id: generationId, messageId, status: 'queued' },
      messages: [...current.messages, { id: randomUUID(), role: 'user', content: data.content, status: 'completed' },
        { id: messageId, role: 'assistant', content: '', status: 'queued', generationId }]
    }));
    // The accepted key and placeholder are durable before scheduling model work.
    active.set(id, { generationId, remote: !desktop, canceled: false });
    announce(item);
    setImmediate(() => void generate(id, generationId));
    return { conversation: snapshot(item), generationId, duplicate: false };
  }
  function cancel(id, generationId) {
    const item = record(id), job = active.get(id);
    if (item.generation?.id !== generationId) fail(409, 'The generation does not match.');
    if (job && !job.canceled) {
      job.canceled = true;
      clearTimeout(job.flushTimer);
      job.review?.finish(false);
      stop(id);
      const next = update(id, current => ({ generation: { ...current.generation, status: 'canceled', approval: null, approvalLocation: undefined },
        messages: current.messages.map(message => message.id === current.generation.messageId
          ? { ...message, content: job.pendingText ?? message.content, status: 'canceled' } : message) }));
      announce(next);
    }
    return { conversation: snapshot(record(id)), generationId };
  }
  return {
    limits, allowed,
    list(deviceId) {
      return getChats().filter(item => item.remote?.deviceId === deviceId).flatMap(item => {
        try { allowed(deviceId, item.id); const { messages, ...summary } = snapshot(item); return [summary]; } catch { return []; }
      }).slice(-limits.conversations);
    },
    get: (deviceId, id) => snapshot(allowed(deviceId, id)),
    create(deviceId, data) {
      const serverKey = data.serverKey ?? null;
      if (serverKey !== null && (typeof serverKey !== 'string' || !serverKey || serverKey.length > 2048)) fail(400, 'Supply an opaque serverKey or null.');
      if (!validKey(data.idempotencyKey)) fail(400, 'Supply an idempotencyKey.');
      authorize(deviceId, serverKey);
      const existing = getChats().find(item => item.remote?.deviceId === deviceId && item.remote.createKey === data.idempotencyKey);
      if (existing) {
        allowed(deviceId, existing.id);
        if (existing.remote.serverKey !== serverKey || (existing.remote.initialTerminalId || null) !== (data.terminalId || null)) fail(409, 'The idempotency key belongs to another conversation.');
        if (data.terminalId) authorize(deviceId, serverKey, undefined, { action: 'command' });
        return snapshot(existing);
      }
      if (data.terminalId) authorize(deviceId, serverKey, data.terminalId);
      if (getChats().filter(item => item.remote?.deviceId === deviceId).length >= limits.conversations) fail(409, 'This device reached its conversation limit.');
      const scope = serverKey ? target(serverKey) : { serverId: '', owner: '' };
      const item = { id: randomUUID(), title: 'Mobile chat', project: scope.serverId, owner: scope.owner, model: '',
        createdAt: Date.now(), updatedAt: Date.now(), revision: 1, messages: [],
        remote: { deviceId, serverKey, createKey: data.idempotencyKey, requests: [],
          terminalId: data.terminalId || null, initialTerminalId: data.terminalId || null } };
      commit([...getChats(), item], item);
      announce(item);
      return snapshot(item);
    },
    submit,
    decide(deviceId, id, data) {
      const item = allowed(deviceId, id), job = active.get(id), review = job?.review;
      if (typeof data.accepted !== 'boolean') fail(400, 'Supply an approval decision.');
      if (!job?.remote || job.canceled || !review || item.generation?.status !== 'awaiting_approval' ||
          item.generation.id !== data.generationId || review.approval.id !== data.approvalId) fail(409, 'This approval is no longer active.');
      if (requiresDesktopApproval(deviceId)) fail(403, 'This device requires desktop approval.');
      authorize(deviceId, item.remote.serverKey, undefined, review.proposal);
      // Persist and consume the one-use decision before releasing execution.
      const next = update(id, current => ({ generation: { ...current.generation,
        status: 'streaming', approval: null, approvalLocation: undefined } }));
      job.review = undefined;
      review.finish(data.accepted);
      announce(next);
      return { conversation: snapshot(next) };
    },
    stop(deviceId, id, generationId) { allowed(deviceId, id); return cancel(id, generationId); },
    desktopSubmit: (id, data) => submit(null, id, data, true),
    desktopStop: (id, generationId) => cancel(id, generationId),
    cancelDevice(deviceId) {
      let failure;
      for (const [id, job] of active) if (job.remote && (!deviceId || record(id).remote.deviceId === deviceId)) {
        try { cancel(id, job.generationId); } catch (error) { failure = error; }
      }
      if (failure) throw failure;
    },
    shutdown() {
      let failure;
      for (const [id, job] of active) {
        try { cancel(id, job.generationId); } catch (error) { failure = error; }
      }
      stopped = true;
      if (failure) throw failure;
    }
  };
}

module.exports = { createRemoteChat, limits };
