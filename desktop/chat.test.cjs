const assert = require('node:assert/strict');
const { test } = require('node:test');
const { chat } = require('./chat.cjs');

async function simulate(t, replies, { serverId = 'local:test', result = 'Approved action completed.', execute } = {}) {
  const requests = [];
  const proposals = [];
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
    id: t.name, serverId, model: 'test-model', messages: [{ role: 'user', content: 'Check the server.' }]
  }, () => {}, async proposal => {
    proposals.push(proposal);
    return execute ? execute(proposal, proposals.length) : result;
  }, [], { baseUrl: 'http://127.0.0.1:1234/v1' });
  return { response, requests, proposals };
}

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
