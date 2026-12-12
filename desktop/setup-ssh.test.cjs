const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { spawnSync } = require('node:child_process');
const { setupSSH, validateAuthentication, elevatedRequest } = require('./setup-ssh.cjs');

test('validates login inputs and strips credentials from other login methods', () => {
  for (const value of [{ user: '-bad', method: 'agent' }, { user: 'ubuntu', method: 'password' }, { user: 'ubuntu', method: 'key', keyPath: '-key' }, { user: 'ubuntu', method: 'password', password: 'x\ny' }]) assert.throws(() => validateAuthentication(value));
  assert.equal(validateAuthentication({ user: 'ubuntu', method: 'agent', password: 'stale' }).password, undefined);
});

test('askpass uses private temporary files, rejects host trust prompts, and cleans up on success and failure', async () => {
  for (const fail of [false, true]) {
    let helper;
    const call = setupSSH({ host: 'host.example' }, 'id', { authentication: { user: 'ubuntu', method: 'password', password: 'secret $() value' } }, async (binary, args, options) => {
      assert.equal(binary, '/usr/bin/ssh');
      assert.ok(args.includes('StrictHostKeyChecking=yes'));
      assert.ok(args.includes('BatchMode=no'));
      assert.ok(!args.join(' ').includes('secret $() value'));
      assert.ok(!JSON.stringify(options.env).includes('secret $() value'));
      helper = options.env.SSH_ASKPASS;
      assert.equal((await fs.stat(path.dirname(helper))).mode & 0o777, 0o700);
      assert.equal((await fs.stat(path.join(path.dirname(helper), 'secret'))).mode & 0o777, 0o600);
      assert.equal(spawnSync(helper, ["ubuntu@host's password:"], { encoding: 'utf8' }).stdout, 'secret $() value\n');
      assert.equal(spawnSync(helper, ['Continue connecting (yes/no/fingerprint)?']).status, 1);
      if (fail) throw new Error('failed spawn');
      return { code: 255, stdout: '', stderr: 'Permission denied secret $() value' };
    });
    if (fail) await assert.rejects(call, /failed spawn/);
    else { const result = await call; assert.equal(result.authenticationFailed, true); assert.ok(!result.stderr.includes('secret $() value')); }
    await assert.rejects(fs.stat(helper), { code: 'ENOENT' });
  }
});

test('explicit key login selects the file and supports a passphrase', async t => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'td-key-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const keyPath = path.join(directory, 'key with spaces'); await fs.writeFile(keyPath, 'fake-key');
  await setupSSH({ host: 'host.example' }, 'id', { authentication: { user: 'ubuntu', method: 'key', keyPath, passphrase: 'key-secret' } }, async (_binary, args, options) => {
    assert.equal(args[args.indexOf('-i') + 1], keyPath);
    assert.ok(args.includes('PreferredAuthentications=publickey'));
    assert.equal(spawnSync(options.env.SSH_ASKPASS, ['Enter passphrase for key:'], { encoding: 'utf8' }).stdout, 'key-secret\n');
    return { code: 0, stdout: 'ok', stderr: '' };
  });
});
test('recognizes Ubuntu sudo refusals before returning operation status', async () => {
  for (const stderr of ['ubuntu is not in the sudoers file.', 'Sorry, user ubuntu is not allowed to execute /bin/bash as root', 'sudo: a password is required', 'sudo: 1 incorrect password attempt', 'sudo: a terminal is required to read the password']) {
    const result = await setupSSH({ host: 'host.example' }, 'id', { authentication: { user: 'ubuntu', method: 'agent' } }, async () => ({ code: 1, stderr, stdout: '' }));
    assert.equal(result.authenticationFailed, true, stderr);
  }
});

test('root, password sudo and passwordless sudo preserve command input and SSH port without executing passwords', async t => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'td-sudo-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(path.join(directory, 'id'), '#!/bin/sh\nprintf "%s\\n" "$FAKE_UID"\n', { mode: 0o700 });
  await fs.writeFile(path.join(directory, 'sudo'), '#!/bin/sh\nwhile [ "$1" != -- ]; do shift; done\nshift\nif [ "$FAKE_SUDO" = password ]; then IFS= read -r pw; [ "$pw" = "$EXPECTED_PASSWORD" ] || exit 1; fi\nexec "$@"\n', { mode: 0o700 });
  for (const mode of ['root', 'password', 'nopass']) {
    const request = elevatedRequest('bash -s', 'printf "port=%s\\n" "$SSH_CONNECTION"\nprintf "%s\\n" "literal input"', '$(echo PASSWORD_EXECUTED)');
    const result = spawnSync('/bin/bash', ['-c', request.command], { encoding: 'utf8', input: request.input, env: { ...process.env, PATH: directory + ':' + process.env.PATH, FAKE_UID: mode === 'root' ? '0' : '1000', FAKE_SUDO: mode, EXPECTED_PASSWORD: '$(echo PASSWORD_EXECUTED)', SSH_CONNECTION: '1.2.3.4 1234 5.6.7.8 2222' } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'port=1.2.3.4 1234 5.6.7.8 2222\nliteral input\n');
  }
});
