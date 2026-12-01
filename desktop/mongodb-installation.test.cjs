const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { library } = require('./scripts.cjs');

function run(t, scenario = '', release = '24.04', uid = '1000') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mongo-install-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(root, 'os-release'), `ID=ubuntu\nVERSION_ID=${release}\n`);
  const mock = `#!/bin/sh
name=\${0##*/}
printf '%s %s\\n' "$name" "$*" >> "$LOG"
case "$name" in
  id) echo "$MOCK_UID" ;;
  dpkg) echo amd64 ;;
  sudo) exec "$@" ;;
  mongod) exit 0 ;;
  mongosh) [ "$SCENARIO" = healthy ] || [ -f "$STATE" ] || exit 1; echo true ;;
  systemctl)
    if [ "$1" = is-active ]; then [ "$SCENARIO" = healthy ] || [ -f "$STATE" ]; fi ;;
  apt-get)
    [ "$SCENARIO" != apt-fails ] || exit 1
    if [ "$*" = 'install -y mongodb-org' ]; then touch "$STATE"; fi ;;
  curl) [ "$SCENARIO" != download-fails ] ;;
  install)
    case "$*" in
      *mongodb-org-7.0.list*) cat "$3" > "$REPO" ;;
    esac ;;
esac
`;
  for (const name of ['id', 'dpkg', 'sudo', 'mongod', 'mongosh', 'systemctl', 'apt-get', 'curl', 'gpg', 'install']) {
    fs.writeFileSync(path.join(bin, name), mock, { mode: 0o755 });
  }
  const script = library().find(item => item.name === 'mongodb-installation.sh');
  assert.ok(script);
  const result = spawnSync('sh', ['-s'], {
    input: script.source.replace('/etc/os-release', path.join(root, 'os-release')),
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, MOCK_UID: uid, SCENARIO: scenario,
      LOG: path.join(root, 'log'), STATE: path.join(root, 'state'), REPO: path.join(root, 'repo') }
  });
  return { ...result, log: fs.readFileSync(path.join(root, 'log'), 'utf8'), root };
}

for (const [release, codename] of [['20.04', 'focal'], ['22.04', 'jammy'], ['24.04', 'jammy']]) {
  test(`installs through sudo with the backend repository mapping on Ubuntu ${release}`, t => {
    const result = run(t, '', release);
    assert.equal(result.status, 0, result.stderr);
    assert.match(fs.readFileSync(path.join(result.root, 'repo'), 'utf8'), new RegExp(`${codename}/mongodb-org/7.0`));
    assert.match(result.log, /sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y mongodb-org/);
    assert.match(result.log, /systemctl enable --now mongod/);
    assert.match(result.stdout, /MongoDB is installed and running/);
  });
}

test('runs as root without sudo', t => {
  const result = run(t, '', '24.04', '0');
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.log, /sudo /);
});

test('leaves a healthy existing installation unchanged', t => {
  const result = run(t, 'healthy');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /already installed and running/);
  assert.doesNotMatch(result.log, /apt-get|curl|install /);
});

for (const scenario of ['apt-fails', 'download-fails']) {
  test(`${scenario} stops before installing MongoDB or starting the service`, t => {
    const result = run(t, scenario);
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.log, /apt-get install -y mongodb-org|systemctl enable/);
  });
}

test('rejects unsupported Ubuntu before package changes', t => {
  const result = run(t, '', '26.04');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unsupported Ubuntu release/);
  assert.doesNotMatch(result.log, /apt-get|curl|install /);
});
