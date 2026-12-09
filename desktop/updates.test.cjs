const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { preflight, recipe } = require('./updates.cjs');

for (const [label, uid, failInstall, rebootMarker, newReboot] of [
  ['root', 0, false], ['sudo', 1000, false], ['failed install', 0, true],
  ['pending reboot', 0, false, 'reboot-required'],
  ['pending package reboot with sudo', 1000, false, 'reboot-required.pkgs'],
  ['reboot during upgrade', 0, false, undefined, true],
  ['failed install with pending reboot', 0, true, 'reboot-required']
]) {
  test(`applies service restart and configuration defaults only during installs (${label})`, t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ubuntu-upgrade-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const command = (name, body) => fs.writeFileSync(path.join(root, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    command('df', "printf 'Filesystem Blocks Used Available Capacity Mounted\\n/dev/test 1000000 1 999999 1%% /\\n'");
    command('id', `echo ${uid}`);
    command('sudo', 'exec "$@"');
    command('dpkg', 'exit 0');
    command('apt-get', 'exec apt "$@"');
    command('apt', `
      printf '%s %s %s %s\\n' "$*" "\${UCF_FORCE_CONFFOLD:-unset}" "\${NEEDRESTART_MODE:-unset}" "\${DEBCONF_DB_OVERRIDE:-unset}" >> "$COMMAND_LOG"
      case " $* " in
        *' -y '*)
          answers=\${DEBCONF_DB_OVERRIDE#File\\{}
          cat "\${answers%% *}" >> "$ANSWER_LOG" || exit 99
          ${newReboot ? 'touch "$REBOOT_MARKER"' : ''}
          ${failInstall ? 'exit 100' : 'exit 0'} ;;
      esac
    `);
    fs.writeFileSync(path.join(root, 'os-release'), 'ID=ubuntu\nVERSION_ID=24.04\n');
    if (rebootMarker) fs.writeFileSync(path.join(root, rebootMarker), '');
    const rewrite = source => source.replaceAll('/etc/os-release', path.join(root, 'os-release'))
      .replaceAll('/run/reboot-required', path.join(root, 'reboot-required'))
      .replaceAll('/tmp/transformable-restarts.', path.join(root, 'answers.'))
      .replaceAll('/usr/bin/apt-get', path.join(root, 'apt-get'))
      .replaceAll('/usr/bin/apt', path.join(root, 'apt'));
    const commandLog = path.join(root, 'commands');
    const answerLog = path.join(root, 'answer-log');
    const options = {
      encoding: 'utf8',
      timeout: 15000,
      env: { PATH: `${root}${path.delimiter}${process.env.PATH}`, COMMAND_LOG: commandLog, ANSWER_LOG: answerLog,
        REBOOT_MARKER: path.join(root, 'reboot-required') }
    };
    const probe = spawnSync('/bin/sh', ['-c', rewrite(preflight)], options);
    assert.ifError(probe.error);
    assert.equal(probe.status, 0, probe.stderr);
    assert.ok(!fs.existsSync(commandLog), 'preflight must not invoke APT');
    const result = spawnSync('/bin/sh', ['-c', rewrite(recipe)], options);
    assert.ifError(result.error);
    assert.equal(result.status, failInstall ? 100 : rebootMarker || newReboot ? 10 : 0, result.stderr);
    const commands = fs.readFileSync(commandLog, 'utf8').trimEnd().split('\n');
    const installs = commands.filter(line => line.startsWith('-y '));
    assert.equal(installs.length, failInstall ? 1 : 2);
    for (const install of installs) {
      assert.match(install, / Dpkg::Options::=--force-confold (?:full-)?upgrade 1 a File\{[^}]+ readonly:true\}$/);
      assert.doesNotMatch(install, /--force-conf(?:def|new)/);
    }
    assert.ok(commands.filter(line => !line.startsWith('-y ')).every(line => line.endsWith(' unset unset unset')));
    const answers = fs.readFileSync(answerLog, 'utf8');
    assert.match(answers, /Name: libraries\/restart-without-asking\n.*\nValue: true\n.*\nFlags: seen\n/);
    assert.ok(!fs.readdirSync(root).some(name => name.startsWith('answers.')));
  });
}
