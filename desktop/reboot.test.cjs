const assert = require('node:assert/strict');
const { test } = require('node:test');
const transport = require('./transport.cjs');
const { rebootScript } = require('./scripts.cjs');

test('interactive reboot request receives the verified original boot ID', async t => {
  const previousSSH = transport.ssh;
  const bootId = '01234567-89ab-cdef-0123-456789abcdef';
  transport.ssh = async () => ({ code: 0, stdout: bootId + '\n', stderr: '' });
  t.after(() => { transport.ssh = previousSSH; });

  const { reboot } = require('./reboot.cjs');
  let requestedSource;
  let validations = 0;
  const result = await reboot({ host: 'reboot.example' }, rebootScript.source,
    new AbortController().signal, () => {}, async source => {
      requestedSource = source;
      return { exitCode: 1, output: 'sudo denied' };
    }, () => validations++);

  assert.equal(result.status, 'Reboot request failed');
  assert.equal(requestedSource, 'set -- request ' + bootId + '\n' + rebootScript.source);
  assert.match(requestedSource, /set -- sudo;/);
  assert.equal(require('./scripts.cjs').scriptPreflight(rebootScript), null);
  assert.equal(validations, 1);
});
