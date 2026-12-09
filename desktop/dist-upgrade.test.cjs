const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { library, scriptPreflight } = require('./scripts.cjs');

function fakeCommand() {
  const fs = require('node:fs');
  const path = require('node:path');
  const name = path.basename(process.argv[1]);
  const args = process.argv.slice(2);
  const { SCENARIO: scenario, COMMAND_LOG: log, TEST_ROOT: root } = process.env;
  fs.appendFileSync(log, JSON.stringify({ name, args }) + '\n');
  if (name === 'id') console.log(scenario === 'sudo' ? '1000' : '0');
  if (name === 'sudo') {
    const result = require('node:child_process').spawnSync(args[0], args.slice(1), { stdio: 'inherit' });
    process.exit(result.status ?? 1);
  }
  if (name === 'df') console.log('Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/test 20000000 1 ' +
    (scenario === 'low-space' ? '100' : '10000000') + ' 1% /');
  if (name === 'dpkg' && scenario === 'audit') console.log('Package configuration is incomplete');
  if (name === 'apt-mark' && scenario === 'held') console.log('held-package');
  if (name === 'apt-get') {
    if (scenario === 'index-error' && args.includes('update')) process.exit(100);
    if (args.includes('install') && args.includes('ubuntu-release-upgrader-core')) {
      fs.symlinkSync(path.join(root, 'bin', 'dispatch'), path.join(root, 'bin', 'do-release-upgrade'));
      if (scenario === 'missing-tool-reboot') fs.writeFileSync(path.join(root, 'reboot-required'), '');
    }
    if (args.includes('dist-upgrade')) {
      if (scenario === 'package-error') process.exit(100);
      if (scenario === 'new-reboot') fs.writeFileSync(path.join(root, 'reboot-required'), '');
    }
  }
  if (name === 'do-release-upgrade') {
    if (args.includes('--check-dist-upgrade-only')) {
      if (scenario === 'no-release') { console.log('No new release found.'); process.exit(1); }
      if (scenario === 'check-error') { console.error('Release check failed'); process.exit(2); }
      console.log("New release '26.04 LTS' available.");
    } else {
      if (scenario === 'upgrade-error') process.exit(1);
      if (scenario !== 'cancel') fs.writeFileSync(path.join(root, 'os-release'), 'ID=ubuntu\nVERSION_ID=26.04\n');
    }
  }
}

// Exercise the actual recipe with fake package and release commands. No SSH,
// package operations, privileges, or network access are used by these tests.
function run(t, scenario = '', preflight = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dist-upgrade-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(root, 'os-release'),
    `ID=${scenario === 'unsupported' ? 'debian' : 'ubuntu'}\nVERSION_ID=24.04\n`);
  if (scenario === 'reboot' || scenario === 'reboot-pkgs') {
    fs.writeFileSync(path.join(root, scenario === 'reboot' ? 'reboot-required' : 'reboot-required.pkgs'), '');
  }
  const log = path.join(root, 'commands');
  fs.writeFileSync(log, '');
  const dispatch = path.join(bin, 'dispatch');
  fs.writeFileSync(dispatch, `#!${process.execPath}\n(${fakeCommand.toString()})();\n`, { mode: 0o755 });
  for (const name of ['id', 'sudo', 'df', 'dpkg', 'apt-mark', 'apt-get', 'do-release-upgrade']) {
    if (scenario.startsWith('missing-tool') && name === 'do-release-upgrade') continue;
    fs.symlinkSync(dispatch, path.join(bin, name));
  }
  const script = library().find(item => item.name === 'dist-upgrade.sh');
  assert.ok(script, 'the release upgrade must appear in Scripts');
  const source = (preflight ? scriptPreflight(script).probe : script.source)
    .replaceAll('/etc/os-release', path.join(root, 'os-release'))
    .replaceAll('/run/reboot-required', path.join(root, 'reboot-required'))
    .replaceAll('/usr/bin/apt-get', path.join(bin, 'apt-get'))
    .replaceAll('/usr/bin/do-release-upgrade', path.join(bin, 'do-release-upgrade'));
  const result = spawnSync('/bin/sh', ['-c', source], {
    encoding: 'utf8', timeout: 15000,
    env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH,
      SCENARIO: scenario, COMMAND_LOG: log, TEST_ROOT: root }
  });
  assert.ifError(result.error);
  const commands = fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  return { ...result, commands };
}

test('requires a read-only preflight for the bundled recipe and exact copies', t => {
  const script = library().find(item => item.name === 'dist-upgrade.sh');
  assert.equal(scriptPreflight(script).mode, 'required');
  assert.equal(scriptPreflight({ ...script, id: 'copy' }).mode, 'required');
  assert.equal(scriptPreflight({ ...script, source: script.source + '\necho edited\n' }).mode, 'optional');
  const result = run(t, '', true);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /preflight passed/);
  assert.ok(!result.commands.some(c => ['apt-get', 'do-release-upgrade', 'sudo'].includes(c.name)));
});

for (const scenario of ['unsupported', 'audit', 'held', 'low-space']) {
  test(`required preflight blocks ${scenario} without package changes`, t => {
    const result = run(t, scenario, true);
    assert.notEqual(result.status, 0);
    assert.ok(!result.commands.some(c => ['apt-get', 'do-release-upgrade', 'sudo'].includes(c.name)));
  });
}

test('upgrades one offered release interactively after updating current packages', t => {
  const result = run(t);
  assert.equal(result.status, 10, result.stderr);
  assert.match(result.stdout, /Ubuntu 26.04 installed.*Reboot is required/);
  const check = result.commands.findIndex(c => c.args.includes('--check-dist-upgrade-only'));
  const packages = result.commands.findIndex(c => c.args.includes('dist-upgrade'));
  const upgrade = result.commands.findIndex(c => c.args.includes('--frontend=DistUpgradeViewText'));
  assert.ok(packages >= 0 && check > packages && upgrade > check);
  assert.ok(result.commands[packages].args.includes('APT::Get::Always-Include-Phased-Updates=true'));
  assert.ok(!result.commands.some(c => c.args.includes('-y') || c.args.includes('-d')));
  assert.equal(result.commands.filter(c => c.name === 'do-release-upgrade').length, 2);
});

test('supports a non-root SSH account through sudo', t => {
  const result = run(t, 'sudo');
  assert.equal(result.status, 10, result.stderr);
  assert.ok(result.commands.some(c => c.name === 'sudo' && c.args.includes('--frontend=DistUpgradeViewText')));
});

test('installs the release upgrader when it is missing', t => {
  const result = run(t, 'missing-tool');
  assert.equal(result.status, 10, result.stderr);
  const install = result.commands.findIndex(c => c.args.includes('ubuntu-release-upgrader-core'));
  const check = result.commands.findIndex(c => c.args.includes('--check-dist-upgrade-only'));
  assert.ok(install >= 0 && check > install);
});

for (const scenario of ['unsupported', 'audit', 'held', 'low-space']) {
  test(`blocks before package changes for ${scenario}`, t => {
    const result = run(t, scenario);
    assert.equal(result.status, 20, result.stderr);
    assert.ok(!result.commands.some(c => ['apt-get', 'do-release-upgrade'].includes(c.name)));
  });
}

for (const scenario of ['reboot', 'reboot-pkgs']) {
  test(`preflight allows current-release updates with ${scenario}`, t => {
    const result = run(t, scenario, true);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(!result.commands.some(c => ['apt-get', 'do-release-upgrade', 'sudo'].includes(c.name)));
  });
}

for (const scenario of ['no-release', 'check-error', 'index-error', 'package-error', 'new-reboot', 'reboot', 'reboot-pkgs', 'missing-tool-reboot']) {
  test(`does not start a release upgrade after ${scenario}`, t => {
    const result = run(t, scenario);
    assert.notEqual(result.status, 0);
    assert.ok(!result.commands.some(c => c.args.includes('--frontend=DistUpgradeViewText')));
    if (['no-release', 'check-error'].includes(scenario)) {
      assert.ok(result.commands.some(c => c.args.includes('dist-upgrade')));
    }
    if (['new-reboot', 'reboot', 'reboot-pkgs'].includes(scenario)) {
      assert.equal(result.status, 10, result.stderr);
      assert.ok(result.commands.some(c => c.args.includes('update')));
      assert.ok(result.commands.some(c => c.args.includes('dist-upgrade')));
      assert.ok(result.commands.some(c => c.args.includes('check')));
      assert.ok(!result.commands.some(c => c.name === 'do-release-upgrade'));
    }
    if (scenario === 'missing-tool-reboot') assert.equal(result.status, 10, result.stderr);
  });
}

for (const scenario of ['cancel', 'upgrade-error']) {
  test(`does not report an installed release after ${scenario}`, t => {
    const result = run(t, scenario);
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.stdout, /Ubuntu 26.04 installed/);
  });
}
