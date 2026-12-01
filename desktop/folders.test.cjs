const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { remotePath } = require('./transport.cjs');

async function harness(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'transformable-folders-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const local = path.join(root, 'local'), remote = path.join(root, 'remote');
  await fs.mkdir(local); await fs.mkdir(remote);
  const resolve = file => path.join(remote, remotePath(file));
  const controls = { operations: [], progress: [] };
  const transport = {
    remotePath,
    remoteList: async (_, directory, signal) => {
      signal?.throwIfAborted();
      const entries = await Promise.all((await fs.readdir(resolve(directory))).map(async name => {
        const stat = await fs.lstat(path.join(resolve(directory), name));
        return { name, kind: stat.isDirectory() ? 'd' : stat.isSymbolicLink() ? 'l' : '-', size: stat.size };
      }));
      return { directory, entries };
    },
    remoteMkdir: async (_, directory, signal) => { signal?.throwIfAborted(); await fs.mkdir(resolve(directory)); },
    remoteRemove: async (_, file, directory, signal) => {
      signal?.throwIfAborted(); controls.operations.push([directory ? 'rmdir' : 'rm', file]);
      await (directory ? fs.rmdir(resolve(file)) : fs.unlink(resolve(file)));
    },
    remoteRename: async (_, source, destination, signal) => { signal?.throwIfAborted(); await fs.rename(resolve(source), resolve(destination)); },
    transferFile: async (_, direction, localFile, remoteFile, { signal, onProgress }) => {
      signal?.throwIfAborted();
      if (controls.failCopy) throw new Error('Connection lost');
      if (direction === 'upload') await fs.copyFile(localFile, resolve(remoteFile));
      else await fs.copyFile(resolve(remoteFile), localFile);
      onProgress?.({ percent: 50, speed: '1MB/s' });
      await controls.onCopy?.();
      signal?.throwIfAborted();
    }
  };
  const filename = path.join(__dirname, 'folders.cjs');
  const context = { module: { exports: {} }, AbortSignal, require: name => name === './transport.cjs' ? transport : createRequire(filename)(name) };
  vm.runInNewContext(syncFs.readFileSync(filename, 'utf8'), context, { filename });
  return { ...context.module.exports, local, resolve, controls };
}

async function tree(directory) {
  await fs.mkdir(path.join(directory, 'nested', 'empty'), { recursive: true });
  await fs.writeFile(path.join(directory, '.hidden'), 'hidden');
  await fs.writeFile(path.join(directory, 'nested', 'quoted " file.txt'), 'contents');
  await fs.writeFile(path.join(directory, 'zero'), '');
}

async function assertTree(directory) {
  assert.equal(await fs.readFile(path.join(directory, '.hidden'), 'utf8'), 'hidden');
  assert.equal(await fs.readFile(path.join(directory, 'nested', 'quoted " file.txt'), 'utf8'), 'contents');
  assert.deepEqual(await fs.readdir(path.join(directory, 'nested', 'empty')), []);
  assert.equal((await fs.stat(path.join(directory, 'zero'))).size, 0);
}

test('upload and download whole folders, including hidden files, nested contents, and empty folders', async t => {
  const app = await harness(t);
  const source = path.join(app.local, 'source folder');
  await tree(source);
  await app.transferDirectory({}, 'upload', source, '/uploaded folder', { onProgress: value => app.controls.progress.push(value.percent) });
  await assertTree(app.resolve('/uploaded folder'));
  await assertTree(source);
  assert.equal(app.controls.progress.at(-1), 100);
  assert.ok(app.controls.progress.every((value, index, all) => index === 0 || value >= all[index - 1]));
  const download = path.join(app.local, 'downloaded');
  await app.transferDirectory({}, 'download', download, '/uploaded folder');
  await assertTree(download);
  assert.deepEqual((await fs.readdir(app.local)).sort(), ['downloaded', 'source folder']);
  assert.deepEqual(await fs.readdir(app.resolve('/')), ['uploaded folder']);
});

test('transfers an entirely empty folder in both directions', async t => {
  const app = await harness(t);
  const empty = path.join(app.local, 'empty'); await fs.mkdir(empty);
  await app.transferDirectory({}, 'upload', empty, '/empty');
  await app.transferDirectory({}, 'download', path.join(app.local, 'copy'), '/empty');
  assert.deepEqual(await fs.readdir(path.join(app.local, 'copy')), []);
});

test('refuses existing destinations without changing their contents', async t => {
  const app = await harness(t);
  const source = path.join(app.local, 'source'); await tree(source);
  await tree(app.resolve('/existing'));
  await assert.rejects(app.transferDirectory({}, 'upload', source, '/existing'), /destination already exists/);
  await assert.rejects(app.transferDirectory({}, 'download', source, '/existing'), /destination already exists/);
  await assertTree(source); await assertTree(app.resolve('/existing'));
});

test('failed and canceled copies remove staging folders in both directions', async t => {
  const app = await harness(t);
  const source = path.join(app.local, 'source'); await tree(source);
  await tree(app.resolve('/source'));
  for (const direction of ['upload', 'download']) {
    const destination = path.join(app.local, 'copy');
    app.controls.failCopy = true;
    await assert.rejects(app.transferDirectory({}, direction, direction === 'upload' ? source : destination,
      direction === 'upload' ? '/copy' : '/source'), /Connection lost/);
    app.controls.failCopy = false;
    const controller = new AbortController();
    app.controls.onCopy = () => controller.abort();
    await assert.rejects(app.transferDirectory({}, direction, direction === 'upload' ? source : destination,
      direction === 'upload' ? '/copy' : '/source', { signal: controller.signal }), /aborted/i);
    app.controls.onCopy = undefined;
    assert.deepEqual(await fs.readdir(app.local), ['source']);
    assert.deepEqual(await fs.readdir(app.resolve('/')), ['source']);
  }
});

test('does not overwrite a destination created while a folder copy is running', async t => {
  const app = await harness(t);
  const source = path.join(app.local, 'source'); await fs.mkdir(source); await fs.writeFile(path.join(source, 'file'), 'copy');
  app.controls.onCopy = () => fs.mkdir(app.resolve('/new'));
  await assert.rejects(app.transferDirectory({}, 'upload', source, '/new'), /destination appeared/);
  assert.deepEqual(await fs.readdir(app.resolve('/new')), []);
  assert.deepEqual(await fs.readdir(app.resolve('/')), ['new']);
});

test('rejects symbolic links during transfer without following or silently skipping them', async t => {
  const app = await harness(t);
  const source = path.join(app.local, 'source'); await fs.mkdir(source);
  await fs.symlink(app.local, path.join(source, 'loop'));
  await assert.rejects(app.transferDirectory({}, 'upload', source, '/new'), /symbolic links/);
  await fs.mkdir(app.resolve('/source')); await fs.symlink(app.resolve('/'), app.resolve('/source/loop'));
  await assert.rejects(app.transferDirectory({}, 'download', path.join(app.local, 'new'), '/source'), /symbolic links/);
  assert.deepEqual(await fs.readdir(app.resolve('/')), ['source']);
});

test('creates folders and deletes nonempty trees without following symbolic links', async t => {
  const app = await harness(t);
  await app.createLocalFolder(app.local, 'new folder');
  await app.createRemoteFolder({}, '/', 'new folder');
  await assert.rejects(app.createLocalFolder(app.local, 'new folder'), /EEXIST/);
  await tree(path.join(app.local, 'new folder')); await tree(app.resolve('/new folder'));
  await fs.writeFile(path.join(app.local, 'keep'), 'keep');
  await fs.symlink(path.join(app.local, 'keep'), path.join(app.local, 'new folder', 'link'));
  await fs.writeFile(app.resolve('/keep'), 'keep');
  await fs.symlink(app.resolve('/keep'), app.resolve('/new folder/link'));
  await app.deleteLocalFolder(path.join(app.local, 'new folder'));
  await app.deleteRemoteFolder({}, '/new folder');
  assert.equal(await fs.readFile(path.join(app.local, 'keep'), 'utf8'), 'keep');
  assert.equal(await fs.readFile(app.resolve('/keep'), 'utf8'), 'keep');
  assert.deepEqual(app.controls.operations.at(-1), ['rmdir', '/new folder']);
});

test('rejects filesystem roots, traversal names, and paths that are no longer folders', async t => {
  const app = await harness(t);
  await assert.rejects(app.deleteLocalFolder('/'), /filesystem root/);
  await assert.rejects(app.deleteRemoteFolder({}, '/folder/..'), /filesystem root/);
  for (const name of ['..', '.', '../outside', 'two/folders', 'bad\nname', '']) {
    await assert.rejects(app.createLocalFolder(app.local, name), /folder name/);
    await assert.rejects(app.createRemoteFolder({}, '/', name), /folder name/);
  }
  await fs.writeFile(path.join(app.local, 'file'), 'keep'); await fs.writeFile(app.resolve('/file'), 'keep');
  await assert.rejects(app.deleteLocalFolder(path.join(app.local, 'file')), /no longer a folder/);
  await assert.rejects(app.deleteRemoteFolder({}, '/file'), /no longer a folder/);
});

test('SFTP folder commands quote paths and distinguish unlinking from removing directories', async () => {
  const filename = path.join(__dirname, 'transport.cjs');
  const calls = [];
  const context = { require: createRequire(filename), module: { exports: {} }, process, calls };
  vm.runInNewContext(syncFs.readFileSync(filename, 'utf8') + `
    run = async (binary, args, options) => { calls.push(options.input); return { code: 0, stdout: '', stderr: '' }; };
  `, context, { filename });
  const transport = context.module.exports;
  await transport.remoteMkdir({ host: 'example.test' }, '/srv/a "quoted" folder');
  await transport.remoteRemove({ host: 'example.test' }, '/srv/link', false);
  await transport.remoteRemove({ host: 'example.test' }, '/srv/empty', true);
  await transport.remoteRename({ host: 'example.test' }, '/srv/stage', '/srv/final');
  assert.deepEqual(calls, ['mkdir "/srv/a \\"quoted\\" folder"\n', 'rm "/srv/link"\n', 'rmdir "/srv/empty"\n', 'rename "/srv/stage" "/srv/final"\n']);
  await assert.rejects(transport.remoteMkdir({ host: 'example.test' }, '/srv/bad\ncommand'), /control or glob/);
});

test('copies bulk folders through real OpenSSH when the progress terminal cannot start', async t => {
  const server = ['/usr/libexec/sftp-server', '/usr/lib/openssh/sftp-server'].find(file => syncFs.existsSync(file));
  if (!server) return t.skip('OpenSSH sftp-server is not installed.');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'transformable-sftp-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const transportFile = path.join(__dirname, 'transport.cjs');
  const localRequire = createRequire(transportFile);
  let launchFailures = 0;
  const context = { module: { exports: {} }, process, AbortSignal, server,
    require(name) {
      if (name === 'node-pty') return { spawn() { launchFailures++; throw new Error('posix_spawnp failed.'); } };
      return localRequire(name);
    }
  };
  vm.runInNewContext(syncFs.readFileSync(transportFile, 'utf8') + `
    const originalRun = run;
    run = (binary, args, options) => originalRun(binary, ['-D', server, ...args], options);
  `, context, { filename: transportFile });
  const filename = path.join(__dirname, 'folders.cjs');
  const foldersContext = { module: { exports: {} }, AbortSignal,
    require: name => name === './transport.cjs' ? context.module.exports : createRequire(filename)(name) };
  vm.runInNewContext(syncFs.readFileSync(filename, 'utf8'), foldersContext, { filename });
  const folders = foldersContext.module.exports;
  const profile = { host: 'local-subsystem' };
  const source = path.join(root, 'source'), remote = path.join(root, 'remote'), copy = path.join(root, 'copy');
  await tree(source);
  const count = 24;
  for (let index = 0; index < count; index++) await fs.writeFile(path.join(source, 'nested', 'bulk-' + index), 'contents-' + index);
  const progress = [];
  await folders.transferDirectory(profile, 'upload', source, remote, { onProgress: event => progress.push(event.percent) });
  await assertTree(remote);
  assert.equal(progress.at(-1), 100);
  progress.length = 0;
  await folders.transferDirectory(profile, 'download', copy, remote, { onProgress: event => progress.push(event.percent) });
  await assertTree(copy);
  assert.equal(progress.at(-1), 100);
  assert.equal(launchFailures, 2 * (count + 3));
  for (let index = 0; index < count; index++) {
    assert.equal(await fs.readFile(path.join(remote, 'nested', 'bulk-' + index), 'utf8'), 'contents-' + index);
    assert.equal(await fs.readFile(path.join(copy, 'nested', 'bulk-' + index), 'utf8'), 'contents-' + index);
  }
  await folders.createRemoteFolder(profile, remote, 'new empty folder');
  const keep = path.join(root, 'keep');
  await fs.writeFile(keep, 'keep');
  await fs.symlink(keep, path.join(remote, 'link'));
  await assert.rejects(folders.transferDirectory(profile, 'download', path.join(root, 'with-link'), remote), /symbolic links/);
  for (const item of folders.deletionEntries(remote, [
    { name: 'new empty folder', kind: 'd' }, { name: 'zero', kind: '-' }, { name: 'link', kind: 'l' }
  ], true)) await folders.deleteRemoteEntry(profile, item.path, item.kind);
  for (const name of ['new empty folder', 'zero', 'link']) await assert.rejects(fs.lstat(path.join(remote, name)), { code: 'ENOENT' });
  assert.equal(await fs.readFile(path.join(remote, '.hidden'), 'utf8'), 'hidden');
  assert.equal(await fs.readFile(keep, 'utf8'), 'keep');
  // Exercise real SFTP renames for files and nonempty folders, including quotes.
  await folders.createRemoteFolder(profile, remote, 'move destination');
  for (const item of folders.moveEntriesPlan(remote, path.join(remote, 'move destination'), [
    { name: 'nested', kind: 'd' }, { name: '.hidden', kind: '-' }
  ], true)) await folders.moveRemoteEntry(profile, item.source, item.destination, item.kind);
  await assert.rejects(fs.lstat(path.join(remote, 'nested')), { code: 'ENOENT' });
  await assert.rejects(fs.lstat(path.join(remote, '.hidden')), { code: 'ENOENT' });
  assert.equal(await fs.readFile(path.join(remote, 'move destination', 'nested', 'quoted " file.txt'), 'utf8'), 'contents');
  await fs.writeFile(path.join(remote, '.hidden'), 'new contents');
  await assert.rejects(folders.moveRemoteEntry(profile, path.join(remote, '.hidden'), path.join(remote, 'move destination', '.hidden'), '-'), /already exists/);
  assert.equal(await fs.readFile(path.join(remote, '.hidden'), 'utf8'), 'new contents');
  assert.equal(await fs.readFile(path.join(remote, 'move destination', '.hidden'), 'utf8'), 'hidden');
  await folders.deleteRemoteFolder(profile, remote);
  assert.equal(await fs.readFile(keep, 'utf8'), 'keep');
  assert.deepEqual((await fs.readdir(root)).sort(), ['copy', 'keep', 'source']);
});

function actionHarness() {
  const filename = path.join(__dirname, 'main.cjs');
  const localRequire = createRequire(filename);
  const controls = { accepted: false, reviews: [], mutations: [], events: [] };
  const context = { Buffer, URL, AbortSignal, AbortController, console, process, setTimeout, clearTimeout, __dirname, controls,
    require(name) {
      if (name === 'electron') return { app: { setPath() {}, getPath: () => '/tmp', setName() {}, requestSingleInstanceLock: () => false, quit() {}, on() {} } };
      if (name === './folders.cjs') return { ...localRequire(name), ...Object.fromEntries(
        ['createLocalFolder', 'createRemoteFolder', 'deleteLocalFolder', 'deleteRemoteFolder', 'deleteLocalEntry', 'deleteRemoteEntry', 'moveLocalEntry', 'moveRemoteEntry', 'transferDirectory'].map(method =>
          [method, async (...args) => { controls.mutations.push({ method, args }); if (controls.failName && args.includes(controls.failName)) throw new Error('Permission denied'); }])) };
      if (name === './transport.cjs') return { ...localRequire(name), transferFile: async (...args) => controls.mutations.push({ method: 'transferFile', args }) };
      if (name === './archives.cjs') return { ...localRequire(name), runRemoteArchive: async (...args) => {
        controls.mutations.push({ method: 'runRemoteArchive', args });
        if (controls.failArchive && args[1].includes(controls.failArchive)) throw new Error('Archive failed');
        return { warnings: controls.archiveWarnings || [] };
      }, runLocalArchive: async (...args) => {
        controls.mutations.push({ method: 'runLocalArchive', args });
        if (controls.failArchive && args[0].includes(controls.failArchive)) throw new Error('Archive failed');
        return { warnings: controls.archiveWarnings || [] };
      } };
      return localRequire(name);
    }
  };
  vm.runInNewContext(syncFs.readFileSync(filename, 'utf8') + `
    state = { local: { servers: { 'local:test': { item: { id: 'local:test', title: 'Test', local: true, ip_address: 'example.test' },
      profile: { host: 'example.test', inventoryAddress: 'example.test' } } } } };
    window = { isDestroyed: () => false, webContents: { send: (channel, event) => controls.events.push(event) } };
    reviewScript = async (...args) => { controls.reviews.push(args); controls.beforeReview?.(); return controls.accepted; };
    globalThis.testActions = actions;
    globalThis.changeProfile = () => { state.local.servers['local:test'].profile = { ...state.local.servers['local:test'].profile }; };
  `, context, { filename });
  return { actions: context.testActions, changeProfile: context.changeProfile, controls };
}

test('local and remote folder deletion require approval and reject changed SSH profiles', async () => {
  const app = actionHarness();
  for (const side of ['local', 'remote']) {
    assert.equal(await app.actions.deleteFolder({ id: 'local:test', side, directory: '/test/folder' }), false);
  }
  assert.equal(app.controls.mutations.length, 0);
  assert.match(app.controls.reviews[0][1], /all files and subfolders/);
  app.controls.accepted = true;
  await app.actions.deleteFolder({ id: 'local:test', side: 'local', directory: '/test/folder' });
  await app.actions.deleteFolder({ id: 'local:test', side: 'remote', directory: '/test/folder' });
  assert.deepEqual(app.controls.mutations.map(call => call.method), ['deleteLocalFolder', 'deleteRemoteFolder']);
  app.controls.beforeReview = app.changeProfile;
  await assert.rejects(app.actions.deleteFolder({ id: 'local:test', side: 'remote', directory: '/test/folder' }), /SSH profile changed/);
  assert.equal(app.controls.mutations.length, 2);
});

test('remote folder creation and recursive transfer use the reviewed connection and preserve file transfers', async () => {
  const app = actionHarness();
  assert.equal(await app.actions.createFolder({ id: 'local:test', side: 'remote', directory: '/srv', name: 'new' }), false);
  const transfer = { id: 'local:test', transferId: 'test', direction: 'upload', local: '/local/folder', remote: '/srv/folder', kind: 'd' };
  assert.equal(await app.actions.transfer(transfer), false);
  assert.equal(app.controls.mutations.length, 0);
  app.controls.accepted = true;
  await app.actions.createFolder({ id: 'local:test', side: 'remote', directory: '/srv', name: 'new' });
  await app.actions.transfer(transfer);
  await app.actions.transfer({ ...transfer, kind: '-' });
  assert.deepEqual(app.controls.mutations.map(call => call.method), ['createRemoteFolder', 'transferDirectory', 'transferFile']);
  assert.match(app.controls.reviews[1][1], /destination folder must not already exist/);
  await assert.rejects(app.actions.deleteFolder({ side: 'local', directory: '/' }), /filesystem root/);
  await assert.rejects(app.actions.createFolder({ side: 'local', directory: '/tmp', name: '..' }), /folder name/);
});

test('mixed deletion batches require one approval listing every path on each pane', async () => {
  const entries = [{ name: 'folder', kind: 'd' }, { name: 'file.txt', kind: '-' }, { name: 'link', kind: 'l' }];
  for (const side of ['local', 'remote']) {
    const app = actionHarness();
    const selection = { id: 'local:test', side, directory: '/test', entries };
    assert.equal(await app.actions.deleteEntries(selection), false);
    assert.equal(app.controls.reviews.length, 1);
    assert.equal(app.controls.mutations.length, 0);
    for (const item of entries) assert.ok(app.controls.reviews[0][1].includes('/test/' + item.name));
    assert.equal(app.controls.reviews[0][3].approvalLabel, 'Delete 3 items');
    app.controls.accepted = true;
    const result = await app.actions.deleteEntries(selection);
    assert.deepEqual(Array.from(result.deleted), entries.map(item => item.name));
    assert.equal(result.errors.length, 0);
    assert.equal(app.controls.reviews.length, 2);
    assert.deepEqual(app.controls.mutations.map(call => call.method), Array(3).fill(side === 'local' ? 'deleteLocalEntry' : 'deleteRemoteEntry'));
  }
});

test('batch deletion validates the entire selection before approval or mutation', async () => {
  const app = actionHarness();
  app.controls.accepted = true;
  const valid = { name: 'keep', kind: '-' };
  for (const side of ['local', 'remote']) {
    for (const entries of [[], [valid, { name: '../outside', kind: 'd' }], [valid, { name: '/', kind: 'd' }], [valid, { name: 'fifo', kind: '?' }], [valid, valid]]) {
      await assert.rejects(app.actions.deleteEntries({ id: 'local:test', side, directory: '/test', entries }));
    }
    await assert.rejects(app.actions.deleteEntries({ id: 'local:test', side, directory: '.', entries: [valid] }), /absolute/);
  }
  assert.equal(app.controls.reviews.length, 0);
  assert.equal(app.controls.mutations.length, 0);
});

test('batch deletion reports individual failures and continues with the remaining approved items', async () => {
  for (const side of ['local', 'remote']) {
    const app = actionHarness();
    app.controls.accepted = true;
    app.controls.failName = '/test/denied';
    const result = await app.actions.deleteEntries({ id: 'local:test', side, directory: '/test', entries: [
      { name: 'first', kind: '-' }, { name: 'denied', kind: 'd' }, { name: 'last', kind: '-' }
    ] });
    assert.deepEqual(Array.from(result.deleted), ['first', 'last']);
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0].name, 'denied');
    assert.equal(result.errors[0].message, 'Permission denied');
    assert.equal(app.controls.mutations.length, 3);
  }
});

test('remote batch deletion rejects an SSH profile changed during approval', async () => {
  const app = actionHarness();
  app.controls.accepted = true;
  app.controls.beforeReview = app.changeProfile;
  await assert.rejects(app.actions.deleteEntries({ id: 'local:test', side: 'remote', directory: '/test', entries: [{ name: 'file', kind: '-' }] }), /SSH profile changed/);
  assert.equal(app.controls.mutations.length, 0);
});

test('deletes local and remote files, nested folders, and links while keeping unselected items', async t => {
  const app = await harness(t);
  for (const base of [app.local, app.resolve('/')]) {
    await tree(path.join(base, 'selected folder'));
    await fs.writeFile(path.join(base, 'selected file.txt'), 'delete');
    await fs.writeFile(path.join(base, 'unselected.txt'), 'keep');
    await fs.symlink(path.join(base, 'unselected.txt'), path.join(base, 'selected link'));
  }
  const entries = [{ name: 'selected folder', kind: 'd' }, { name: 'selected file.txt', kind: '-' }, { name: 'selected link', kind: 'l' }];
  for (const item of app.deletionEntries(app.local, entries)) await app.deleteLocalEntry(item.path, item.kind);
  for (const item of app.deletionEntries('/', entries, true)) await app.deleteRemoteEntry({}, item.path, item.kind);
  for (const base of [app.local, app.resolve('/')]) {
    assert.deepEqual(await fs.readdir(base), ['unselected.txt']);
    assert.equal(await fs.readFile(path.join(base, 'unselected.txt'), 'utf8'), 'keep');
  }
});

test('entry deletion refuses changed file types and filesystem roots', async t => {
  const app = await harness(t);
  for (const base of [app.local, app.resolve('/')]) {
    await fs.mkdir(path.join(base, 'folder'));
    await fs.writeFile(path.join(base, 'file'), 'keep');
    await fs.symlink(path.join(base, 'file'), path.join(base, 'link'));
  }
  for (const [name, kind] of [['folder', '-'], ['file', 'd'], ['link', '-'], ['file', 'l']]) {
    await assert.rejects(app.deleteLocalEntry(path.join(app.local, name), kind));
    await assert.rejects(app.deleteRemoteEntry({}, '/' + name, kind));
  }
  await assert.rejects(app.deleteLocalEntry('/', 'd'), /filesystem root/);
  await assert.rejects(app.deleteRemoteEntry({}, '/', 'd'), /filesystem root/);
  assert.equal(await fs.readFile(path.join(app.local, 'file'), 'utf8'), 'keep');
  assert.equal(await fs.readFile(app.resolve('/file'), 'utf8'), 'keep');
});

test('remote archive creation and extraction require approval and reject changed SSH profiles', async () => {
  const app = actionHarness();
  const selection = { id: 'local:test', directory: '/srv', entries: [{ name: 'folder', kind: 'd' }], operation: 'create', archiveName: 'result.tar.gz' };
  assert.equal(await app.actions.remoteArchive(selection), false);
  assert.equal(app.controls.mutations.length, 0);
  assert.match(app.controls.reviews[0][1], /\/srv\/result.tar.gz/);
  assert.match(app.controls.reviews[0][1], /tar -zcvf/);
  app.controls.accepted = true;
  const result = await app.actions.remoteArchive(selection);
  assert.deepEqual(Array.from(result.completed), ['result.tar.gz']);
  assert.equal(app.controls.mutations[0].method, 'runRemoteArchive');
  const extraction = { ...selection, operation: 'extract', entries: [{ name: 'one.tgz', kind: '-' }, { name: 'two.tar.gz', kind: '-' }] };
  app.controls.failArchive = './one.tgz';
  const extracted = await app.actions.remoteArchive(extraction);
  assert.deepEqual(Array.from(extracted.completed), ['two.tar.gz']);
  assert.equal(extracted.errors[0].name, 'one.tgz');
  assert.match(app.controls.reviews[2][1], /Existing files may be replaced/);
  app.controls.beforeReview = app.changeProfile;
  await assert.rejects(app.actions.remoteArchive(selection), /SSH profile changed/);
  assert.equal(app.controls.mutations.length, 3);
});

test('moves local and remote files and nonempty folders without leaving source copies', async t => {
  const app = await harness(t);
  for (const remote of [false, true]) {
    const base = remote ? '/' : app.local;
    const disk = remote ? app.resolve('/') : app.local;
    await tree(path.join(disk, 'source folder'));
    await fs.writeFile(path.join(disk, 'quoted " file.txt'), 'move me');
    await fs.mkdir(path.join(disk, 'destination'));
    const plan = app.moveEntriesPlan(base, path.join(base, 'destination'), [
      { name: 'source folder', kind: 'd' }, { name: 'quoted " file.txt', kind: '-' }
    ], remote);
    for (const item of plan) {
      if (remote) await app.moveRemoteEntry({}, item.source, item.destination, item.kind);
      else await app.moveLocalEntry(item.source, item.destination, item.kind);
    }
    assert.deepEqual(await fs.readdir(disk), ['destination']);
    await assertTree(path.join(disk, 'destination', 'source folder'));
    assert.equal(await fs.readFile(path.join(disk, 'destination', 'quoted " file.txt'), 'utf8'), 'move me');
  }
});

test('moves refuse destination conflicts, changed types and missing destination folders', async t => {
  const app = await harness(t);
  for (const remote of [false, true]) {
    const base = remote ? '/' : app.local, disk = remote ? app.resolve('/') : app.local;
    await fs.writeFile(path.join(disk, 'file'), 'source');
    await fs.mkdir(path.join(disk, 'folder'));
    await fs.mkdir(path.join(disk, 'destination'));
    await fs.writeFile(path.join(disk, 'destination', 'file'), 'keep');
    await fs.mkdir(path.join(disk, 'destination', 'folder'));
    const move = (name, kind, destination = 'destination') => remote
      ? app.moveRemoteEntry({}, path.join(base, name), path.join(base, destination, name), kind)
      : app.moveLocalEntry(path.join(base, name), path.join(base, destination, name), kind);
    await assert.rejects(move('file', '-'), /already exists/);
    await assert.rejects(move('folder', 'd'), /already exists/);
    await assert.rejects(move('file', 'd'), /type changed/);
    await assert.rejects(move('folder', '-'), /type changed/);
    await assert.rejects(move('file', '-', 'missing'));
    assert.equal(await fs.readFile(path.join(disk, 'file'), 'utf8'), 'source');
    assert.equal(await fs.readFile(path.join(disk, 'destination', 'file'), 'utf8'), 'keep');
  }
});

test('move plans reject unsafe batches and self or descendant destinations before mutation', async () => {
  const app = actionHarness();
  const entry = { name: 'folder', kind: 'd' };
  for (const side of ['local', 'remote']) {
    const base = { side, id: 'local:test', directory: '/work', destination: '/destination', entries: [entry] };
    for (const destination of ['/work', '/work/destination/..', '/work/folder', '/work/folder/child']) {
      await assert.rejects(app.actions.moveEntries({ ...base, destination }), /already in|itself/);
    }
    for (const entries of [[], [entry, entry], [entry, { name: '../bad', kind: '-' }], [{ name: 'link', kind: 'l' }]]) {
      await assert.rejects(app.actions.moveEntries({ ...base, entries }));
    }
    await assert.rejects(app.actions.moveEntries({ ...base, destination: '.' }), /absolute/);
  }
  assert.equal(app.controls.reviews.length, 0);
  assert.equal(app.controls.mutations.length, 0);
});

test('local moves reject self targets through symbolic link aliases', async t => {
  const app = await harness(t);
  const source = path.join(app.local, 'source');
  await tree(source);
  const alias = path.join(app.local, 'alias');
  await fs.symlink(path.join(source, 'nested'), alias);
  await assert.rejects(app.moveLocalEntry(source, path.join(alias, 'source'), 'd'), /itself/);
  await assertTree(source);
});

test('remote batch moves require one approval and refuse an SSH profile changed during approval', async () => {
  const app = actionHarness();
  const selection = { id: 'local:test', side: 'remote', directory: '/srv', destination: '/srv/destination',
    entries: [{ name: 'folder', kind: 'd' }, { name: 'file.txt', kind: '-' }] };
  assert.equal(await app.actions.moveEntries(selection), false);
  assert.equal(app.controls.mutations.length, 0);
  for (const item of selection.entries) {
    assert.ok(app.controls.reviews[0][1].includes('/srv/' + item.name));
    assert.ok(app.controls.reviews[0][1].includes('/srv/destination/' + item.name));
  }
  assert.equal(app.controls.reviews[0][3].approvalLabel, 'Move 2 items');
  app.controls.accepted = true;
  const result = await app.actions.moveEntries(selection);
  assert.deepEqual(Array.from(result.moved), ['folder', 'file.txt']);
  assert.equal(result.errors.length, 0);
  app.controls.beforeReview = app.changeProfile;
  await assert.rejects(app.actions.moveEntries(selection), /SSH profile changed/);
  assert.equal(app.controls.mutations.length, 2);
});

test('batch moves report individual failures and continue moving remaining items', async () => {
  for (const side of ['local', 'remote']) {
    const app = actionHarness();
    app.controls.accepted = true;
    app.controls.failName = '/test/denied';
    const result = await app.actions.moveEntries({ id: 'local:test', side, directory: '/test', destination: '/destination',
      entries: [{ name: 'first', kind: '-' }, { name: 'denied', kind: 'd' }, { name: 'last', kind: '-' }] });
    assert.deepEqual(Array.from(result.moved), ['first', 'last']);
    assert.equal(result.errors[0].name, 'denied');
    assert.equal(result.errors[0].message, 'Permission denied');
    assert.equal(app.controls.mutations.length, 3);
  }
});

test('local archive creation and batch extraction require confirmation without an SSH connection', async () => {
  const app = actionHarness();
  const selection = { directory: '/tmp/local', entries: [{ name: 'folder', kind: 'd' }, { name: 'file.txt', kind: '-' }], operation: 'create', archiveName: 'backup.tar.gz' };
  assert.equal(await app.actions.localArchive(selection), false);
  assert.equal(app.controls.mutations.length, 0);
  assert.match(app.controls.reviews[0][0], /local tar.gz/);
  assert.match(app.controls.reviews[0][1], /\/tmp\/local\/file.txt/);
  app.controls.accepted = true;
  const result = await app.actions.localArchive(selection);
  assert.deepEqual(Array.from(result.completed), ['backup.tar.gz']);
  assert.equal(result.errors.length, 0);
  assert.equal(app.controls.mutations[0].method, 'runLocalArchive');
  assert.ok(app.controls.reviews[1][1].includes(app.controls.mutations[0].args[0]));
  app.controls.failArchive = './bad.tgz';
  const extracted = await app.actions.localArchive({ directory: '/tmp/local', operation: 'extract', entries: [
    { name: 'bad.tgz', kind: '-' }, { name: 'good.tar.gz', kind: '-' }
  ] });
  assert.deepEqual(Array.from(extracted.completed), ['good.tar.gz']);
  assert.equal(extracted.errors[0].name, 'bad.tgz');
  assert.equal(app.controls.mutations.length, 3);
  assert.equal(app.controls.reviews.length, 3);
  await assert.rejects(app.actions.localArchive({ ...selection, directory: '.' }), /absolute local/);
  assert.equal(app.controls.reviews.length, 3);
});

test('local and remote archive actions return file-change warnings alongside successful completion', async () => {
  for (const action of ['localArchive', 'remoteArchive']) {
    const app = actionHarness();
    app.controls.accepted = true;
    app.controls.archiveWarnings = ['Archive created with warnings: sessions changed.'];
    const result = await app.actions[action]({ id: 'local:test', directory: '/srv', operation: 'create',
      entries: [{ name: 'sessions', kind: 'd' }], archiveName: 'backup.tar.gz' });
    assert.deepEqual(Array.from(result.completed), ['backup.tar.gz']);
    assert.equal(result.errors.length, 0);
    assert.equal(result.warnings.length, 1);
    assert.equal(result.warnings[0].name, 'backup.tar.gz');
    assert.equal(result.warnings[0].message, app.controls.archiveWarnings[0]);
  }
});
