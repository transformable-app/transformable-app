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

test('copies and deletes folders through the real OpenSSH SFTP subsystem', async t => {
  const server = ['/usr/libexec/sftp-server', '/usr/lib/openssh/sftp-server'].find(file => syncFs.existsSync(file));
  if (!server) return t.skip('OpenSSH sftp-server is not installed.');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'transformable-sftp-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const transportFile = path.join(__dirname, 'transport.cjs');
  const localRequire = createRequire(transportFile);
  const context = { module: { exports: {} }, process, AbortSignal, server,
    require(name) {
      if (name === 'node-pty') return { spawn: (binary, args, options) => localRequire(name).spawn(binary, ['-D', server, ...args], options) };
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
  await folders.transferDirectory(profile, 'upload', source, remote);
  await assertTree(remote);
  await folders.transferDirectory(profile, 'download', copy, remote);
  await assertTree(copy);
  await folders.createRemoteFolder(profile, remote, 'new empty folder');
  const keep = path.join(root, 'keep');
  await fs.writeFile(keep, 'keep');
  await fs.symlink(keep, path.join(remote, 'link'));
  await assert.rejects(folders.transferDirectory(profile, 'download', path.join(root, 'with-link'), remote), /symbolic links/);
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
        ['createLocalFolder', 'createRemoteFolder', 'deleteLocalFolder', 'deleteRemoteFolder', 'transferDirectory'].map(method =>
          [method, async (...args) => { controls.mutations.push({ method, args }); }])) };
      if (name === './transport.cjs') return { ...localRequire(name), transferFile: async (...args) => controls.mutations.push({ method: 'transferFile', args }) };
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
