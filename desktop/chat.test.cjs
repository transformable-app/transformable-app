const assert = require('node:assert/strict');
const { test } = require('node:test');
const { chat } = require('./chat.cjs');

async function simulate(t, replies, { serverId = 'local:test', result = 'Approved action completed.', execute, replay, modelSettings = {} } = {}) {
  const requests = [];
  const proposals = [];
  const events = [];
  const fetch = global.fetch;
  t.after(() => { global.fetch = fetch; });
  global.fetch = async (_url, options) => {
    requests.push(JSON.parse(options.body));
    assert.ok(replies.length, 'Unexpected extra model request');
    const event = { choices: [{ delta: { content: replies.shift() }, finish_reason: 'stop' }] };
    return new Response('data: ' + JSON.stringify(event) + '\n\ndata: [DONE]\n\n', {
      headers: { 'Content-Type': 'text/event-stream' }
    });
  };
  const response = await chat({
    id: t.name, serverId, model: 'test-model', replay, messages: [{ role: 'user', content: 'Check the server.' }]
  }, (type, payload) => events.push({ type, ...payload }), async proposal => {
    proposals.push(proposal);
    return execute ? execute(proposal, proposals.length) : result;
  }, [], { baseUrl: 'http://127.0.0.1:1234/v1', ...modelSettings });
  return { response, requests, proposals, events };
}

test('uses the built-in prompt when no custom prompt is set', async t => {
  const { defaultSystemPrompt } = require('./model-prompts.cjs');
  const { requests } = await simulate(t, ['Ready.']);
  assert.ok(requests[0].messages[0].content.startsWith(defaultSystemPrompt + '\n'));
});

test('uses the default prompt in general chats without leaking a server override', async t => {
  const { requests } = await simulate(t, ['Ready.'], {
    serverId: '', modelSettings: { systemPrompt: 'Be concise.', serverSystemPrompt: 'Use server-specific context.' }
  });
  const prompt = requests[0].messages[0].content;
  assert.ok(prompt.startsWith('Be concise.\n'));
  assert.ok(!prompt.includes('Use server-specific context.'));
});

test('server prompt replaces the default and keeps app action instructions', async t => {
  const { requests } = await simulate(t, ['Ready.'], {
    modelSettings: { systemPrompt: 'Global instructions.', serverSystemPrompt: 'Use server-specific context.' }
  });
  const prompt = requests[0].messages[0].content;
  assert.ok(prompt.startsWith('Use server-specific context.\n'));
  assert.ok(!prompt.includes('Global instructions.'));
  assert.match(prompt, /SFTP after user approval/);
  assert.match(prompt, /Saving and running require separate approvals/);
});

test('blank server prompt inherits the default', async t => {
  const { requests } = await simulate(t, ['Ready.'], {
    modelSettings: { systemPrompt: 'Global instructions.', serverSystemPrompt: '  \n' }
  });
  assert.ok(requests[0].messages[0].content.startsWith('Global instructions.\n'));
});

test('prompt validation trims text and rejects invalid or oversized values', () => {
  const { normalizeSystemPrompt, promptLimit } = require('./model-prompts.cjs');
  assert.equal(normalizeSystemPrompt('  First line\nSecond line  '), 'First line\nSecond line');
  assert.equal(normalizeSystemPrompt(' \n '), '');
  assert.equal(normalizeSystemPrompt(undefined), '');
  assert.throws(() => normalizeSystemPrompt(null), /model prompt/);
  assert.throws(() => normalizeSystemPrompt('x'.repeat(promptLimit + 1)), /model prompt/);
});

test('corrects an unknown action before asking for approval', async t => {
  const corrected = { action: 'command', command: 'uptime' };
  const { response, requests, proposals } = await simulate(t, [
    '{"action":"execute","command":"uptime"}', JSON.stringify(corrected)
  ]);
  assert.deepEqual(proposals, [corrected]);
  assert.equal(requests.length, 2);
  assert.match(requests[1].messages.at(-1).content, /did not execute.*unsupported/);
  assert.match(response.content, /Approved action completed/);
});

test('stops after one unsuccessful correction without dispatching anything', async t => {
  const { response, requests, proposals } = await simulate(t, [
    '{"action":"execute"}', 'Here is the action:\n```json\n{"action":"shell"}\n```'
  ]);
  assert.equal(requests.length, 2);
  assert.deepEqual(proposals, []);
  assert.match(response.content, /No action was executed/);
});

test('allows a prose explanation after an unsupported action', async t => {
  const { response, proposals } = await simulate(t, ['{"action":"unsupported"}', 'Please attach a server first.']);
  assert.equal(response.content, 'Please attach a server first.');
  assert.deepEqual(proposals, []);
});

test('handles script proposals with introductory text in a general chat', async t => {
  const proposal = { action: 'addScript', name: 'check.sh', source: 'uptime' };
  const { proposals, requests } = await simulate(t, [
    'Here is the script:\n```json\n' + JSON.stringify(proposal) + '\n```'
  ], { serverId: '' });
  assert.deepEqual(proposals, [proposal]);
  assert.equal(requests.length, 1);
});

test('does not dispatch server actions without an attached server', async t => {
  const { proposals } = await simulate(t, ['{"action":"command","command":"uptime"}'], { serverId: '' });
  assert.deepEqual(proposals, []);
});

test('keeps supported file reads and their follow-up answer working', async t => {
  const proposal = { action: 'read', path: '/etc/os-release' };
  const { response, proposals, requests } = await simulate(t, [JSON.stringify(proposal), 'The server runs Ubuntu.'], {
    result: { heading: '/etc/os-release', output: 'NAME=Ubuntu', truncated: false }
  });
  assert.deepEqual(proposals, [proposal]);
  assert.equal(requests.length, 2);
  assert.equal(response.content, 'The server runs Ubuntu.');
});

test('passes file contents beyond the old SFTP and excerpt limits to the model', async t => {
  const { fileReadResult } = require('./chat-files.cjs');
  const contents = 'a'.repeat(9 * 1024 * 1024) + '\nEnd of file: café ✓';
  const { requests } = await simulate(t, ['{"action":"read","path":"/tmp/large.log"}', 'Reviewed.'], {
    result: fileReadResult('/tmp/large.log', Buffer.from(contents))
  });
  const message = requests[1].messages.at(-1).content;
  const result = JSON.parse(message.slice(message.indexOf('\n\n') + 2));
  assert.equal(result.contents, contents);
  assert.equal(result.truncated, false);
  assert.match(requests[0].messages[0].content, /100 MiB/);
});

test('file reads accept 100 MiB, reject larger files, and detect binary data throughout', () => {
  const { chatFileLimit, fileReadResult } = require('./chat-files.cjs');
  assert.equal(chatFileLimit, 100 * 1024 * 1024);
  const bytes = Buffer.alloc(chatFileLimit + 1, 'a');
  assert.equal(fileReadResult('/tmp/large.log', bytes.subarray(0, chatFileLimit)).output.length, chatFileLimit);
  assert.throws(() => fileReadResult('/tmp/large.log', bytes), /larger than 100 MiB/);
  bytes[70000] = 0;
  assert.match(fileReadResult('/tmp/binary', bytes.subarray(0, 80000)), /binary data/);
});

test('continues an approved script read into a separately reviewed run', async t => {
  const read = { action: 'readScript', id: 'disk-script' };
  const run = { action: 'runScript', id: 'disk-script' };
  const { proposals, requests, response } = await simulate(t, [JSON.stringify(read), JSON.stringify(run)], {
    execute: proposal => proposal.action === 'readScript'
      ? { heading: 'disk-pressure.sh', output: 'df -h', language: 'bash' }
      : { heading: 'disk-pressure.sh on server\nOpened SSH terminal', output: '' }
  });
  assert.deepEqual(proposals, [read, run]);
  assert.equal(requests.length, 2);
  assert.match(requests[1].messages.at(-1).content, /separate execution approval/);
  assert.match(response.content, /Opened SSH terminal/);
});

test('can explain an approved script without running it', async t => {
  const read = { action: 'readScript', id: 'disk-script' };
  const { proposals, response } = await simulate(t, [JSON.stringify(read), 'This script reports disk usage.'], {
    result: { heading: 'disk-pressure.sh', output: 'df -h', language: 'bash' }
  });
  assert.deepEqual(proposals, [read]);
  assert.equal(response.content, 'This script reports disk usage.');
});

test('does not continue a denied script read or a general-chat read', async t => {
  const read = { action: 'readScript', id: 'disk-script' };
  const denied = await simulate(t, [JSON.stringify(read)], { result: 'Script read denied.' });
  assert.equal(denied.requests.length, 1);
  assert.equal(denied.response.content, 'Script read denied.');
  const general = await simulate(t, [JSON.stringify(read)], {
    serverId: '', result: { heading: 'disk-pressure.sh', output: 'df -h', language: 'bash' }
  });
  assert.equal(general.requests.length, 1);
  assert.equal(general.response.code.language, 'bash');
});

test('bounds repeated script reads without continuing indefinitely', async t => {
  const read = { action: 'readScript', id: 'disk-script' };
  const { requests, response } = await simulate(t, [JSON.stringify(read), JSON.stringify(read)], {
    result: { heading: 'disk-pressure.sh', output: 'df -h', language: 'bash' }
  });
  assert.equal(requests.length, 2);
  assert.equal(response.code.language, 'bash');
});

test('feeds validation errors back to the model and reviews the corrected proposal', async t => {
  const { proposals, requests, response } = await simulate(t, [
    '{"action":"runScript","id":"invented-id"}', '{"action":"runScript","id":"saved-id"}'
  ], { execute: (proposal, attempt) => {
    if (attempt === 1) throw Object.assign(new Error('Choose a saved script from Scripts.'), { proposalNotExecuted: true });
    return 'Opened SSH terminal.';
  } });
  assert.deepEqual(proposals.map(item => item.id), ['invented-id', 'saved-id']);
  assert.match(requests[1].messages.at(-1).content, /Choose a saved script/);
  assert.equal(response.content, 'Opened SSH terminal.');
});

test('shares one correction budget across unsupported actions and validation errors', async t => {
  const { proposals, requests, response } = await simulate(t, [
    '{"action":"execute"}', '{"action":"command","command":""}'
  ], { execute: () => {
    throw Object.assign(new Error('The command is empty.'), { proposalNotExecuted: true });
  } });
  assert.equal(proposals.length, 1);
  assert.equal(requests.length, 2);
  assert.match(response.content, /No action was executed/);
  assert.match(response.content, /command is empty/);
});

test('does not retry a declined approval', async t => {
  const { proposals, requests, response } = await simulate(t, [
    '{"action":"command","command":"uptime"}'
  ], { result: 'Denied by operator.' });
  assert.equal(proposals.length, 1);
  assert.equal(requests.length, 1);
  assert.match(response.content, /Denied by operator/);
});

test('does not retry failures when execution may have started', async t => {
  await assert.rejects(simulate(t, ['{"action":"command","command":"uptime"}'], {
    execute: () => { throw new Error('SSH disconnected.'); }
  }), /SSH disconnected/);
});

test('does not retry a canceled action even if tagged as unexecuted', async t => {
  await assert.rejects(simulate(t, ['{"action":"command","command":"uptime"}'], {
    execute: () => {
      const { stopChat } = require('./chat.cjs');
      stopChat(t.name);
      throw Object.assign(new Error('Canceled.'), { proposalNotExecuted: true });
    }
  }), { name: 'AbortError' });
});

test('retains the exact command for later reruns', async t => {
  const replay = { action: 'command', command: 'printf "%s\\n" "$HOSTNAME"' };
  const { response } = await simulate(t, [JSON.stringify(replay)], {
    result: { heading: 'Exit 0', output: 'test-server\n' }
  });
  assert.deepEqual(response.replay, replay);
  assert.ok(response.content.includes('Server action · command\n\nCommand:\n' + replay.command + '\n\nExit 0'));
  assert.equal(response.content.slice(response.code.start), 'test-server\n');
  assert.match(response.content, /test-server/);
});

test('shows the shell command used for a status shortcut', async t => {
  const { response } = await simulate(t, ['{"action":"command","command":"disk"}'], {
    result: { heading: 'Exit 0', output: 'Disk usage', command: 'df -h' }
  });
  assert.ok(response.content.includes('Command:\ndf -h\n\nExit 0'));
  assert.equal(response.content.slice(response.code.start), 'Disk usage');
});

test('reruns the exact command through approval without asking the model', async t => {
  const replay = { action: 'command', command: 'uptime' };
  const { response, proposals, requests } = await simulate(t, [], { replay });
  assert.deepEqual(proposals, [replay]);
  assert.equal(requests.length, 0);
  assert.deepEqual(response.replay, replay);
  assert.ok(response.content.includes('Command:\nuptime\n\nApproved action completed.'));
});

test('publishes the known command before execution can fail', async t => {
  const replay = { action: 'command', command: 'uptime' };
  const fetch = global.fetch;
  t.after(() => { global.fetch = fetch; });
  global.fetch = async () => { throw new Error('The model must not be called'); };
  const events = [];
  await assert.rejects(chat({ id: t.name, serverId: 'local:test', messages: [], replay },
    (type, payload) => events.push({ type, ...payload }), async () => {
      assert.deepEqual(events, [{ type: 'chatProposal', id: t.name, replay }]);
      throw new Error('SSH disconnected');
    }, []), /SSH disconnected/);
});

test('finds known command JSON without interpreting prose or output as commands', async () => {
  const { commandReplay } = await import('../src/chatRetry.js');
  const proposal = { action: 'command', command: 'printf "%s\\n" "$HOSTNAME"' };
  for (const message of [
    { replay: proposal },
    { content: JSON.stringify(proposal) },
    { content: 'Run this:\n```json\n' + JSON.stringify(proposal) + '\n```' },
    { content: 'Run this:\n' + JSON.stringify(proposal) }
  ]) assert.deepEqual(commandReplay(message), proposal);
  for (const content of ['Run uptime', '```bash\nuptime\n```', 'Server action · command\n\nExit 0\nhello',
    '{"action":"update","content":"uptime"}']) {
    assert.equal(commandReplay({ content }), null);
  }
});

test('rejects direct reruns without a server or for other action types', async t => {
  await assert.rejects(simulate(t, [], { serverId: '', replay: { action: 'command', command: 'uptime' } }), /Only server commands/);
  await assert.rejects(simulate(t, [], { replay: { action: 'update', path: '/etc/test', content: 'test' } }), /Only server commands/);
});

test('does not let the model change a rerun when validation fails', async t => {
  await assert.rejects(simulate(t, [], {
    replay: { action: 'command', command: '' },
    execute: () => { throw Object.assign(new Error('Invalid command'), { proposalNotExecuted: true }); }
  }), /Invalid command/);
});

test('a denied rerun is not executed again', async t => {
  const { proposals, requests, response } = await simulate(t, [], {
    replay: { action: 'command', command: 'uptime' }, result: 'Denied by operator.'
  });
  assert.equal(proposals.length, 1);
  assert.equal(requests.length, 0);
  assert.match(response.content, /Denied by operator/);
});
