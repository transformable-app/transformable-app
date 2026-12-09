const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { library } = require('./scripts.cjs');

// Run the bundled repair script with fake package commands; never touch host APT.
function run(t, scenario) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fix-upgrades-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const command = (name, body) => fs.writeFileSync(path.join(root, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  command('id', scenario === 'sudo-reboot' ? 'echo 1000' : 'echo 0');
  command('sudo', 'exec env "$@"');
  command('dpkg', `
    echo "dpkg $*" >> "$COMMAND_LOG"
    case " $* " in
      *' --configure '*)
        [ "$SCENARIO" != repair-reboot ] || touch "$REBOOT_MARKER"
        [ "$SCENARIO" != configure-error ] || exit 1 ;;
      *' --audit '*) [ "$SCENARIO" != audit-error ] || echo 'Incomplete package configuration' ;;
    esac
    exit 0
  `);
  command('apt-get', 'exec apt "$@"');
  command('apt', `
    echo "apt $*" >> "$COMMAND_LOG"
    case " $* " in
      *' update '*) [ "$SCENARIO" != index-error ] || exit 100 ;;
      *' upgrade '*) [ "$SCENARIO" != upgrade-error ] || exit 100 ;;
      *' full-upgrade '*) [ "$SCENARIO" != full-upgrade-error ] || exit 100 ;;
      *' check '*) [ "$SCENARIO" != check-error ] || exit 100 ;;
    esac
    exit 0
  `);
  fs.writeFileSync(path.join(root, 'os-release'), 'ID=ubuntu\nVERSION_ID=24.04\n');
  if (scenario !== 'success' && scenario !== 'repair-reboot' && scenario !== 'configure-error') {
    fs.writeFileSync(path.join(root, scenario === 'reboot-pkgs' ? 'reboot-required.pkgs' : 'reboot-required'), '');
  }
  const source = library().find(script => script.name === 'fix-upgrades.sh').source
    .replaceAll('/etc/os-release', path.join(root, 'os-release'))
    .replaceAll('/run/reboot-required', path.join(root, 'reboot-required'))
    .replaceAll('/usr/bin/dpkg', path.join(root, 'dpkg'))
    .replaceAll('/usr/bin/apt-get', path.join(root, 'apt-get'))
    .replaceAll('/usr/bin/apt', path.join(root, 'apt'));
  const log = path.join(root, 'commands');
  const result = spawnSync('/bin/sh', ['-c', source], {
    encoding: 'utf8', timeout: 15000,
    env: { ...process.env, PATH: root + path.delimiter + process.env.PATH,
      SCENARIO: scenario, COMMAND_LOG: log, REBOOT_MARKER: path.join(root, 'reboot-required') }
  });
  assert.ifError(result.error);
  return { ...result, commands: fs.readFileSync(log, 'utf8') };
}

for (const scenario of ['success', 'reboot', 'reboot-pkgs', 'sudo-reboot', 'repair-reboot', 'configure-error']) {
  test(`repair completes all available upgrades before reporting reboot (${scenario})`, t => {
    const result = run(t, scenario);
    assert.equal(result.status, ['success', 'configure-error'].includes(scenario) ? 0 : 10, result.stderr);
    const operations = result.commands.trim().split('\n').map(line => line.split(' ').at(-1));
    assert.deepEqual(operations, ['-a', 'update', 'install', '--audit', 'upgrade', 'full-upgrade', 'check', '--audit', 'clean']);
  });
}

for (const scenario of ['index-error', 'audit-error', 'upgrade-error', 'full-upgrade-error', 'check-error']) {
  test(`pending reboot does not hide a repair failure (${scenario})`, t => {
    const result = run(t, scenario);
    assert.equal(result.status, scenario === 'audit-error' ? 21 : 100, result.stderr);
    assert.doesNotMatch(result.commands, / clean\n/);
    assert.doesNotMatch(result.stderr, /Reboot required/);
  });
}
