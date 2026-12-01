const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const syncFs = require('node:fs');
const { remoteArchivePlan, localArchivePlan, runLocalArchive } = require('./archives.cjs');

function execute(source, cwd, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-s'], { cwd, env: { ...process.env, ...env } });
    let stdout = '', stderr = '';
    child.stdout.on('data', data => { stdout += data; });
    child.stderr.on('data', data => { stderr += data; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, stdout, stderr }));
    child.stdin.end(source);
  });
}

async function directory(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'transformable-archives-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('creates and extracts mixed selections with hidden files, spaces, quotes, shell syntax and option-like names', async t => {
  const root = await directory(t);
  const source = path.join(root, "source ' folder"), destination = path.join(root, 'extracted');
  await fs.mkdir(source); await fs.mkdir(destination);
  const folder = "folder ' with spaces";
  const special = '$(touch INJECTED).txt';
  await fs.mkdir(path.join(source, folder, 'nested'), { recursive: true });
  await fs.writeFile(path.join(source, folder, '.hidden'), 'hidden');
  await fs.writeFile(path.join(source, folder, 'nested', 'file.txt'), 'nested');
  await fs.writeFile(path.join(source, special), 'literal');
  await fs.writeFile(path.join(source, '--checkpoint-action=exec=touch INJECTED'), 'option');
  await fs.symlink(special, path.join(source, 'link'));
  const entries = [
    { name: folder, kind: 'd' }, { name: special, kind: '-' },
    { name: '--checkpoint-action=exec=touch INJECTED', kind: '-' }, { name: 'link', kind: 'l' }
  ];
  const archiveName = "archive ' $(touch INJECTED).tar.gz";
  const plan = remoteArchivePlan({ operation: 'create', directory: source, entries, archiveName });
  const created = await execute(plan.commands[0].source, root, { TAR_OPTIONS: '--invalid-option', GZIP: '--invalid-option' });
  assert.equal(created.code, 0, created.stderr);
  await assert.rejects(fs.lstat(path.join(root, 'INJECTED')), { code: 'ENOENT' });
  await assert.rejects(fs.lstat(path.join(source, 'INJECTED')), { code: 'ENOENT' });
  const archive = await fs.readFile(path.join(source, archiveName));
  assert.ok(archive.length > 0);
  assert.equal(await fs.readFile(path.join(source, special), 'utf8'), 'literal');
  await fs.copyFile(path.join(source, archiveName), path.join(destination, archiveName));
  const extraction = remoteArchivePlan({ operation: 'extract', directory: destination, entries: [{ name: archiveName, kind: '-' }] });
  const extracted = await execute(extraction.commands[0].source, root);
  assert.equal(extracted.code, 0, extracted.stderr);
  assert.equal(await fs.readFile(path.join(destination, folder, '.hidden'), 'utf8'), 'hidden');
  assert.equal(await fs.readFile(path.join(destination, folder, 'nested', 'file.txt'), 'utf8'), 'nested');
  assert.equal(await fs.readFile(path.join(destination, special), 'utf8'), 'literal');
  assert.equal(await fs.readlink(path.join(destination, 'link')), special);
  assert.deepEqual(await fs.readFile(path.join(destination, archiveName)), archive);
  assert.equal((await fs.readdir(source)).some(name => name.startsWith('.transformable-archive.')), false);
});

test('refuses existing output files, folders and symlinks without modifying them', async t => {
  const root = await directory(t);
  await fs.writeFile(path.join(root, 'file'), 'source');
  await fs.writeFile(path.join(root, 'keep'), 'keep');
  await fs.writeFile(path.join(root, 'existing.tar.gz'), 'existing');
  await fs.mkdir(path.join(root, 'folder.tar.gz'));
  await fs.symlink('keep', path.join(root, 'link.tar.gz'));
  for (const archiveName of ['existing.tar.gz', 'folder.tar.gz', 'link.tar.gz']) {
    const plan = remoteArchivePlan({ operation: 'create', directory: root, entries: [{ name: 'file', kind: '-' }], archiveName });
    const result = await execute(plan.commands[0].source, root);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /already exists/);
  }
  assert.equal(await fs.readFile(path.join(root, 'existing.tar.gz'), 'utf8'), 'existing');
  assert.equal(await fs.readFile(path.join(root, 'keep'), 'utf8'), 'keep');
  assert.equal(await fs.readlink(path.join(root, 'link.tar.gz')), 'keep');
  assert.deepEqual(await fs.readdir(path.join(root, 'folder.tar.gz')), []);
});

test('failed creation cleans staging files and does not publish an incomplete archive', async t => {
  const root = await directory(t);
  const plan = remoteArchivePlan({ operation: 'create', directory: root, entries: [{ name: 'missing', kind: '-' }], archiveName: 'result.tar.gz' });
  const result = await execute(plan.commands[0].source, root);
  assert.notEqual(result.code, 0);
  assert.deepEqual(await fs.readdir(root), []);
});

test('refuses a destination that appears as a file or folder during compression', async t => {
  const root = await directory(t);
  const bin = path.join(root, 'bin');
  await fs.mkdir(bin);
  await fs.writeFile(path.join(root, 'file'), 'source');
  await fs.writeFile(path.join(bin, 'tar'), '#!/bin/sh\nif [ "$RACE_KIND" = directory ]; then mkdir "$RACE_PATH"; else printf keep > "$RACE_PATH"; fi\nexec /usr/bin/tar "$@"\n', { mode: 0o700 });
  for (const kind of ['file', 'directory']) {
    const archiveName = kind + '.tar.gz', output = path.join(root, archiveName);
    const plan = remoteArchivePlan({ operation: 'create', directory: root, entries: [{ name: 'file', kind: '-' }], archiveName });
    const result = await execute(plan.commands[0].source, root, { PATH: bin + ':' + process.env.PATH, RACE_KIND: kind, RACE_PATH: output });
    assert.notEqual(result.code, 0);
    if (kind === 'file') assert.equal(await fs.readFile(output, 'utf8'), 'keep');
    else assert.deepEqual(await fs.readdir(output), []);
  }
  assert.equal((await fs.readdir(root)).some(name => name.startsWith('.transformable-archive.')), false);
});

test('rejects invalid selections, paths, archive names, and mixed extraction batches', () => {
  const valid = { operation: 'create', directory: '/srv', entries: [{ name: 'folder', kind: 'd' }], archiveName: 'archive.tar.gz' };
  for (const selection of [
    { operation: 'other' }, { directory: '.' }, { entries: [] },
    { entries: [{ name: '../outside', kind: '-' }] }, { entries: [{ name: 'fifo', kind: '?' }] },
    { archiveName: '../outside.tar.gz' }, { archiveName: 'archive.zip' }, { archiveName: 'bad\nname.tar.gz' },
    { entries: [{ name: 'archive.tar.gz', kind: '-' }] },
    { operation: 'extract', entries: [{ name: 'file.txt', kind: '-' }] },
    { operation: 'extract', entries: [{ name: 'folder.tar.gz', kind: 'd' }] },
    { operation: 'extract', entries: [{ name: 'one.tgz', kind: '-' }, { name: 'file.txt', kind: '-' }] }
  ]) assert.throws(() => remoteArchivePlan({ ...valid, ...selection }));
  const plan = remoteArchivePlan({ operation: 'extract', directory: '/srv', entries: [{ name: 'one.tgz', kind: '-' }, { name: 'two.tar.gz', kind: '-' }] });
  assert.deepEqual(plan.commands.map(command => command.name), ['one.tgz', 'two.tar.gz']);
});

test('archive execution uses the reviewed script as SSH stdin and surfaces command failures', async () => {
  const filename = path.join(__dirname, 'archives.cjs');
  const localRequire = createRequire(filename);
  const calls = [];
  let result = { code: 0, stdout: 'file.txt', stderr: '' };
  const context = { module: { exports: {} }, require: name => name === './transport.cjs'
    ? { ...localRequire(name), ssh: async (...args) => { calls.push(args); return result; } } : localRequire(name) };
  vm.runInNewContext(syncFs.readFileSync(filename, 'utf8'), context, { filename });
  const profile = { host: 'example.test' }, signal = AbortSignal.timeout(10000);
  await context.module.exports.runRemoteArchive(profile, 'reviewed script', signal);
  assert.equal(calls[0][0], profile);
  assert.equal(calls[0][1], 'sh -s');
  assert.equal(calls[0][2].input, 'reviewed script');
  assert.equal(calls[0][2].signal, signal);
  result = { code: 2, stdout: '', stderr: 'tar: Permission denied' };
  await assert.rejects(context.module.exports.runRemoteArchive(profile, 'script', signal), /Permission denied/);
  result = { code: 0, stdout: '', stderr: 'tar: ./sessions: file changed as we read it\nTRANSFORMABLE_ARCHIVE_SOURCE_CHANGED\n' };
  const outcome = await context.module.exports.runRemoteArchive(profile, 'script', signal);
  assert.equal(outcome.warnings.length, 1);
  assert.match(outcome.warnings[0], /Archive created with warnings/);
  assert.match(outcome.warnings[0], /sessions/);
  assert.doesNotMatch(outcome.warnings[0], /TRANSFORMABLE_/);
  result.code = 1;
  await assert.rejects(context.module.exports.runRemoteArchive(profile, 'script', signal), /file changed/);
});

test('local archive runner creates and extracts mixed selections in paths with literal glob characters', async t => {
  const root = await directory(t);
  const source = path.join(root, "local [files] * ' folder"), destination = path.join(root, 'extracted');
  await fs.mkdir(source); await fs.mkdir(destination);
  await fs.mkdir(path.join(source, 'folder', 'nested'), { recursive: true });
  await fs.writeFile(path.join(source, 'folder', '.hidden'), 'hidden');
  await fs.writeFile(path.join(source, 'folder', 'nested', 'file.txt'), 'nested');
  await fs.writeFile(path.join(source, "a ' $(touch INJECTED).txt"), 'literal');
  await fs.symlink("a ' $(touch INJECTED).txt", path.join(source, 'link'));
  const plan = localArchivePlan({ operation: 'create', directory: source, archiveName: 'backup.tgz', entries: [
    { name: 'folder', kind: 'd' }, { name: "a ' $(touch INJECTED).txt", kind: '-' }, { name: 'link', kind: 'l' }
  ] });
  await runLocalArchive(plan.commands[0].source, AbortSignal.timeout(10000));
  assert.equal(await fs.readFile(path.join(source, "a ' $(touch INJECTED).txt"), 'utf8'), 'literal');
  await fs.copyFile(path.join(source, 'backup.tgz'), path.join(destination, 'backup.tgz'));
  const extraction = localArchivePlan({ operation: 'extract', directory: destination, entries: [{ name: 'backup.tgz', kind: '-' }] });
  await runLocalArchive(extraction.commands[0].source, AbortSignal.timeout(10000));
  assert.equal(await fs.readFile(path.join(destination, 'folder', '.hidden'), 'utf8'), 'hidden');
  assert.equal(await fs.readFile(path.join(destination, 'folder', 'nested', 'file.txt'), 'utf8'), 'nested');
  assert.equal(await fs.readlink(path.join(destination, 'link')), "a ' $(touch INJECTED).txt");
  await assert.rejects(fs.lstat(path.join(source, 'INJECTED')), { code: 'ENOENT' });
  const archive = await fs.readFile(path.join(source, 'backup.tgz'));
  await assert.rejects(runLocalArchive(plan.commands[0].source, AbortSignal.timeout(10000)), /already exists/);
  assert.deepEqual(await fs.readFile(path.join(source, 'backup.tgz')), archive);
  assert.deepEqual(await fs.readFile(path.join(destination, 'backup.tgz')), archive);
});

test('local archive failures are reported and incomplete archives are cleaned up', async t => {
  const root = await directory(t);
  const plan = localArchivePlan({ operation: 'create', directory: root, entries: [{ name: 'missing', kind: '-' }], archiveName: 'result.tar.gz' });
  await assert.rejects(runLocalArchive(plan.commands[0].source, AbortSignal.timeout(10000)), /missing/);
  assert.deepEqual(await fs.readdir(root), []);
  await fs.writeFile(path.join(root, 'invalid.tar.gz'), 'invalid');
  const extraction = localArchivePlan({ operation: 'extract', directory: root, entries: [{ name: 'invalid.tar.gz', kind: '-' }] });
  await assert.rejects(runLocalArchive(extraction.commands[0].source, AbortSignal.timeout(10000)));
  assert.equal(await fs.readFile(path.join(root, 'invalid.tar.gz'), 'utf8'), 'invalid');
});

test('local archive planning validates directory paths and selections before execution', () => {
  const valid = { operation: 'create', directory: '/tmp', entries: [{ name: 'folder', kind: 'd' }], archiveName: 'archive.tar.gz' };
  for (const selection of [
    { directory: 'relative' }, { directory: '/tmp/bad\npath' }, { directory: undefined }, { entries: [] },
    { entries: [{ name: '../outside', kind: '-' }] }, { archiveName: '../outside.tgz' },
    { operation: 'extract', entries: [{ name: 'folder.tar.gz', kind: 'd' }] }
  ]) assert.throws(() => localArchivePlan({ ...valid, ...selection }));
});

test('keeps a readable archive when GNU tar reports that active session files changed', async t => {
  const root = await directory(t), bin = path.join(root, 'bin');
  await fs.mkdir(bin);
  await fs.mkdir(path.join(root, 'sessions'));
  await fs.writeFile(path.join(root, 'sessions', 'active'), 'session data');
  await fs.writeFile(path.join(bin, 'tar'), `#!/bin/sh
if [ "$1" = --version ]; then printf '%s\\n' 'tar (GNU tar) 1.35'; exit 0; fi
if [ "$1" = -zcvf ]; then
  /usr/bin/tar "$@" 2>&1 || exit "$?"
  printf '%s\\n' 'tar: ./sessions: file changed as we read it' >&2
  exit 1
fi
exec /usr/bin/tar "$@"
`, { mode: 0o700 });
  const plan = remoteArchivePlan({ operation: 'create', directory: root, entries: [{ name: 'sessions', kind: 'd' }], archiveName: 'result.tar.gz' });
  const result = await execute(plan.commands[0].source, root, { PATH: bin + ':' + process.env.PATH });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /file changed as we read it/);
  const listing = await execute('tar -ztf result.tar.gz', root);
  assert.equal(listing.code, 0, listing.stderr);
  assert.match(listing.stdout, /sessions\/active/);
  assert.equal((await fs.readdir(root)).some(name => name.startsWith('.transformable-archive')), false);
});

test('does not downgrade fatal errors, BSD status 1, other diagnostics, or corrupt archives', async t => {
  const root = await directory(t), bin = path.join(root, 'bin');
  await fs.mkdir(bin);
  await fs.writeFile(path.join(root, 'file'), 'contents');
  await fs.writeFile(path.join(bin, 'tar'), `#!/bin/sh
if [ "$1" = --version ]; then printf '%s\\n' "$TEST_TAR_VERSION"; exit 0; fi
if [ "$1" = -zcvf ]; then
  if [ "$TEST_CORRUPT" = yes ]; then printf invalid > "$2"; else /usr/bin/tar "$@" 2>&1 || exit "$?"; fi
  printf '%s' "$TEST_DIAGNOSTICS" >&2
  exit "$TEST_EXIT_STATUS"
fi
exec /usr/bin/tar "$@"
`, { mode: 0o700 });
  const changed = 'tar: ./sessions: file changed as we read it\n';
  const cases = [
    { TEST_TAR_VERSION: 'bsdtar 3.5.3' },
    { TEST_EXIT_STATUS: '2' },
    { TEST_DIAGNOSTICS: 'tar: ./secret: Permission denied\n' },
    { TEST_DIAGNOSTICS: changed + 'tar: ./secret: Permission denied\n' },
    { TEST_CORRUPT: 'yes' },
    { TEST_DIAGNOSTICS: '' }
  ];
  for (const [index, overrides] of cases.entries()) {
    const archiveName = `result-${index}.tar.gz`;
    const plan = remoteArchivePlan({ operation: 'create', directory: root, entries: [{ name: 'file', kind: '-' }], archiveName });
    const result = await execute(plan.commands[0].source, root, { PATH: bin + ':' + process.env.PATH,
      TEST_TAR_VERSION: 'tar (GNU tar) 1.35', TEST_EXIT_STATUS: '1', TEST_DIAGNOSTICS: changed, TEST_CORRUPT: 'no', ...overrides });
    assert.notEqual(result.code, 0, `case ${index} must fail`);
    await assert.rejects(fs.lstat(path.join(root, archiveName)), { code: 'ENOENT' });
    assert.equal((await fs.readdir(root)).some(name => name.startsWith('.transformable-archive')), false);
  }
});
