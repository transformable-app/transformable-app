const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { remotePath, remoteList, remoteMkdir, remoteRemove, remoteRename, transferFile } = require('./transport.cjs');

function folderPath(value, remote = false) {
  const paths = remote ? path.posix : path;
  if (typeof value !== 'string' || !paths.isAbsolute(value)) throw new Error('Enter an absolute folder path.');
  const normalized = remote ? remotePath(value) : paths.normalize(value);
  if (normalized === paths.parse(normalized).root) throw new Error('Choose a folder below the filesystem root.');
  return normalized.replace(/\/$/, '');
}

function childFolder(directory, name, remote = false) {
  if (typeof name !== 'string' || !name.trim() || name === '.' || name === '..' || /[/\\\x00-\x1f\x7f]/.test(name)) {
    throw new Error('Enter a folder name without slashes or control characters.');
  }
  const paths = remote ? path.posix : path;
  return folderPath(paths.join(directory, name), remote);
}

async function createLocalFolder(directory, name) {
  const destination = childFolder(directory, name);
  await fs.mkdir(destination);
}

async function createRemoteFolder(profile, directory, name, signal) {
  await remoteMkdir(profile, childFolder(directory, name, true), signal);
}

async function deleteLocalFolder(directory) {
  directory = folderPath(directory);
  if (!(await fs.lstat(directory)).isDirectory()) throw new Error('The selected path is no longer a folder.');
  await fs.rm(directory, { recursive: true });
}

async function remoteEntry(profile, directory, signal) {
  const listing = await remoteList(profile, path.posix.dirname(directory), signal);
  return listing.entries.find(entry => entry.name === path.posix.basename(directory));
}

async function deleteRemoteFolder(profile, directory, signal) {
  directory = folderPath(directory, true);
  if ((await remoteEntry(profile, directory, signal))?.kind !== 'd') throw new Error('The selected path is no longer a folder.');
  await removeTree(profile, directory, signal);
}

async function removeTree(profile, directory, signal) {
  signal?.throwIfAborted();
  const { entries } = await remoteList(profile, directory, signal);
  for (const entry of entries) {
    const child = path.posix.join(directory, entry.name);
    if (entry.kind === 'd') await removeTree(profile, child, signal);
    else await remoteRemove(profile, child, false, signal);
  }
  await remoteRemove(profile, directory, true, signal);
}

async function transferDirectory(profile, direction, local, remote, { signal, onProgress } = {}) {
  if (direction !== 'upload' && direction !== 'download') throw new Error('Invalid transfer direction.');
  local = folderPath(local);
  remote = folderPath(remote, true);
  const upload = direction === 'upload';
  // Plan the whole tree first. Never follow links or silently omit special files.
  const directories = [''], files = [];
  async function scan(relative) {
    signal?.throwIfAborted();
    let entries;
    if (upload) {
      entries = await Promise.all((await fs.readdir(path.join(local, relative), { withFileTypes: true })).map(async entry => {
        const stat = await fs.lstat(path.join(local, relative, entry.name));
        return { name: entry.name, kind: stat.isDirectory() ? 'd' : stat.isFile() ? '-' : '?', size: stat.size };
      }));
    } else {
      entries = (await remoteList(profile, path.posix.join(remote, relative), signal)).entries;
    }
    for (const entry of entries) {
      const child = path.posix.join(relative, entry.name);
      if (entry.kind === 'd') {
        directories.push(child);
        await scan(child);
      } else if (entry.kind === '-') files.push({ relative: child, size: entry.size });
      else throw new Error('Folder transfers do not support symbolic links or special files: ' + child);
    }
  }
  if (upload) {
    if (!(await fs.lstat(local)).isDirectory()) throw new Error('The source is no longer a folder.');
    if (await remoteEntry(profile, remote, signal)) throw new Error('The destination already exists. Choose another folder or name.');
  } else {
    if ((await remoteEntry(profile, remote, signal))?.kind !== 'd') throw new Error('The source is no longer a folder.');
    try {
      await fs.lstat(local);
      throw new Error('The destination already exists. Choose another folder or name.');
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  await scan('');
  signal?.throwIfAborted();
  const temporaryName = '.transformable-' + randomUUID();
  const staging = upload ? path.posix.join(path.posix.dirname(remote), temporaryName) : path.join(path.dirname(local), temporaryName);
  let staged = false;
  try {
    if (upload) await remoteMkdir(profile, staging, signal);
    else await fs.mkdir(staging);
    staged = true;
    for (const relative of directories.slice(1)) {
      signal?.throwIfAborted();
      if (upload) await remoteMkdir(profile, path.posix.join(staging, relative), signal);
      else await fs.mkdir(path.join(staging, relative));
    }
    const total = files.reduce((sum, file) => sum + file.size, 0);
    let completed = 0;
    for (const [index, file] of files.entries()) {
      signal?.throwIfAborted();
      const progress = percent => total ? (completed + file.size * percent / 100) / total * 100
        : (index + percent / 100) / files.length * 100;
      onProgress?.({ percent: Math.floor(progress(0)), file: file.relative });
      await transferFile(profile, direction,
        path.join(upload ? local : staging, file.relative),
        path.posix.join(upload ? staging : remote, file.relative), {
          signal, onProgress: event => onProgress?.({ ...event, percent: Math.floor(progress(event.percent)), file: file.relative })
        });
      completed += file.size;
    }
    signal?.throwIfAborted();
    // Check again after the copy so a newly created destination is never merged.
    if (upload) {
      if (await remoteEntry(profile, remote, signal)) throw new Error('The destination appeared during the transfer.');
      await remoteRename(profile, staging, remote, signal);
    } else {
      try {
        await fs.lstat(local);
        throw new Error('The destination appeared during the transfer.');
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      await fs.rename(staging, local);
    }
    staged = false;
    onProgress?.({ percent: 100 });
  } finally {
    if (staged) {
      if (upload) await removeTree(profile, staging, AbortSignal.timeout(30000)).catch(() => {});
      else await fs.rm(staging, { recursive: true, force: true });
    }
  }
}

module.exports = { folderPath, childFolder, createLocalFolder, createRemoteFolder, deleteLocalFolder, deleteRemoteFolder, transferDirectory };
