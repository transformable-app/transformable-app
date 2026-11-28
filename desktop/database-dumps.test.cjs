const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { library } = require('./scripts.cjs');

function run(t, name, env = {}, edit = source => source) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'database-dumps-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  const password = 's e"c\\ret';
  fs.writeFileSync(path.join(root, 'password-input'), password + '\n');
  const checkCredentials = `
    const assert = require('node:assert/strict');
    const args = process.argv.slice(2);
    const config = args[0].replace('--defaults-file=', '');
    assert.equal(fs.statSync(config).mode & 0o777, 0o600);
    assert.ok(fs.readFileSync(config, 'utf8').includes(${JSON.stringify('password="s e\\"c\\\\ret"')}));
    assert.ok(!JSON.stringify(args).includes(${JSON.stringify(password)}));
    assert.equal(process.env.MYSQL_PWD, undefined);
  `;
  const commands = {
    stty: `if (process.argv[2] === '-g') process.stdout.write('saved-terminal-state\\n');`,
    mysql: checkCredentials + `process.stdout.write(['mysql', 'app with space', 'odd/../name', 'trailing\\n'].map(x => Buffer.from(x).toString('hex').toUpperCase()).join('\\n') + '\\n');`,
    mysqldump: checkCredentials + `fs.appendFileSync(process.env.CALLS, JSON.stringify(process.argv.slice(2)) + '\\n'); process.stdout.write('-- SQL dump'); if (process.env.FAIL) process.exit(1);`,
    mongodump: `fs.appendFileSync(process.env.CALLS, JSON.stringify(process.argv.slice(2)) + '\\n'); fs.writeFileSync(process.argv.slice(2).find(x => x.startsWith('--archive=')).slice(10), 'archive'); if (process.env.FAIL) process.exit(1);`
  };
  for (const [command, body] of Object.entries(commands)) {
    fs.writeFileSync(path.join(bin, command), `#!${process.execPath}\nconst fs = require('node:fs');\n${body}\n`, { mode: 0o700 });
  }
  const script = library().find(script => script.name === name);
  assert.ok(script, 'script is bundled in the library');
  const callsPath = path.join(root, 'calls');
  const result = spawnSync('sh', ['-s'], {
    input: edit(script.source).replace('exec 3<>/dev/tty', 'exec 3<"$HOME/password-input"').replaceAll('>&3', '>&2'), encoding: 'utf8',
    env: { ...process.env, HOME: root, TMPDIR: root, PATH: bin + path.delimiter + process.env.PATH, CALLS: callsPath, ...env }
  });
  const backupRoot = path.join(root, 'database-backups');
  assert.ok(fs.existsSync(backupRoot), result.stderr);
  const folder = path.join(backupRoot, fs.readdirSync(backupRoot)[0]);
  assert.ok(!fs.readdirSync(root).some(name => name.startsWith('transformable-mysql-')), 'temporary password file is removed');
  return { ...result, folder, calls: fs.existsSync(callsPath) ? fs.readFileSync(callsPath, 'utf8').trim().split('\n').map(JSON.parse) : [] };
}

test('MySQL creates private SQL files for every returned database and preserves unusual names', t => {
  const result = run(t, 'mysql-dump-all.sh');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.calls.length, 4);
  assert.equal((result.stderr.match(/MySQL password for forge:/g) || []).length, 1);
  assert.ok(result.calls.every(args => args.includes('--user=forge')));
  assert.ok(!(result.stdout + result.stderr).includes('s e"c\\ret'));
  assert.equal(new Set(result.calls.map(args => args[0])).size, 1, 'all dumps reuse the prompted credentials');
  assert.deepEqual(result.calls.map(args => args.at(-1)), ['mysql', 'app with space', 'odd/../name', 'trailing\n']);
  assert.ok(result.calls.every(args => args.includes('--routines') && args.includes('--events') && args.includes('--databases')));
  const files = fs.readdirSync(result.folder).filter(name => name.endsWith('.sql'));
  assert.equal(files.length, 4);
  assert.equal(fs.statSync(result.folder).mode & 0o777, 0o700);
  for (const name of files) assert.equal(fs.statSync(path.join(result.folder, name)).mode & 0o777, 0o600);
});

test('MySQL stops on dump failure and retains a clearly incomplete file', t => {
  const result = run(t, 'mysql-dump-all.sh', { FAIL: '1' });
  assert.equal(result.status, 1);
  assert.equal(result.calls.length, 1);
  assert.ok(fs.readdirSync(result.folder).some(name => name.endsWith('.sql.partial')));
  assert.ok(!result.stdout.includes('backup complete'));
});

test('MongoDB creates a compressed archive without selecting a single database', t => {
  const result = run(t, 'mongodb-dump.sh');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.calls[0].includes('--gzip'));
  assert.ok(!result.calls[0].includes('--db'));
  assert.deepEqual(fs.readdirSync(result.folder), ['mongodb.archive.gz']);
  assert.equal(fs.statSync(path.join(result.folder, 'mongodb.archive.gz')).mode & 0o777, 0o600);
});

test('MongoDB reports failures without publishing a completed archive', t => {
  const result = run(t, 'mongodb-dump.sh', { FAIL: '1' });
  assert.equal(result.status, 1);
  assert.deepEqual(fs.readdirSync(result.folder), ['mongodb.archive.gz.partial']);
  assert.ok(!result.stdout.includes('backup complete'));
});

test('MongoDB accepts a private configuration file and opt-in replica-set oplog', t => {
  const result = run(t, 'mongodb-dump.sh', {}, source => source
    .replace("config_file=''", "config_file=\"$HOME/mongo.yaml\"\nprintf 'uri: mongodb://localhost\\n' > \"$config_file\"")
    .replace('use_oplog=no', 'use_oplog=yes'));
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.calls[0].some(arg => arg.startsWith('--config=')));
  assert.ok(result.calls[0].includes('--oplog'));
});
