const { spawn } = require('node:child_process');
const { mkdtemp, readFile, writeFile, rm, copyFile, rename, lstat } = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { tmpdir } = require('node:os');
const path = require('node:path');

function profileArgs(profile) {
  if (!profile || !/^(?!-)[a-zA-Z0-9_.:%-]+$/.test(profile.host)) {
    throw new Error('Choose a valid SSH host or alias in the project connection settings.');
  }
  const args = [
    '-o', 'StrictHostKeyChecking=yes', '-o', 'BatchMode=yes',
    '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '-o', 'ClearAllForwardings=yes',
    '-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-o', 'PermitLocalCommand=no',
    '-o', 'ConnectTimeout=12', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2'
  ];
  if (profile.user) {
    if (!/^[a-zA-Z0-9_.-]+$/.test(profile.user)) throw new Error('Invalid SSH user.');
    args.push('-o', 'User=' + profile.user);
  }
  if (profile.port) {
    const port = Number(profile.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid SSH port.');
    args.push('-o', 'Port=' + port);
  }
  return args;
}

function run(binary, args, { input, output, signal, env, limit = 4 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ['pipe', 'pipe', 'pipe'], signal, env });
    let stdout = '', stderr = '';
    for (const [stream, isError] of [[child.stdout, false], [child.stderr, true]]) {
      stream.setEncoding('utf8');
      stream.on('data', chunk => {
        if (isError) stderr = (stderr + chunk).slice(-limit);
        else stdout = (stdout + chunk).slice(-limit);
        output?.(chunk, isError);
      });
    }
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

function ssh(profile, command, options) {
  return run('/usr/bin/ssh', [...profileArgs(profile), '-T', profile.host, command], options);
}

function sftpQuote(value) {
  if (typeof value !== 'string' || /[\x00-\x1f\x7f*?\[\]\\]/.test(value)) throw new Error('This SFTP client does not support control or glob characters in paths.');
  return '"' + value.replace(/[\\"]/g, '\\$&') + '"';
}

async function sftp(profile, command, options) {
  const result = await run('/usr/bin/sftp', [...profileArgs(profile), '-b', '-', profile.host], {
    ...options, input: command + '\n'
  });
  if (result.code !== 0) throw new Error(result.stderr.trim() || 'SFTP failed.');
  return result.stdout.split('\n').filter(line => line && !line.startsWith('sftp> '));
}

async function sftpCopy(profile, command, { signal, onProgress }) {
  if (!onProgress) return sftp(profile, command, { signal });
  // OpenSSH renders its progress meter to a terminal. A batch file preserves
  // exit-on-error behavior without sending commands through the terminal input.
  return withTemp(async batch => {
    await writeFile(batch, 'progress\n' + command + '\n', { mode: 0o600 });
    signal?.throwIfAborted();
    await new Promise((resolve, reject) => {
      const terminal = require('node-pty').spawn('/usr/bin/sftp', [
        ...profileArgs(profile), '-b', batch, profile.host
      ], { cols: 120, rows: 24, env: { ...process.env, LC_ALL: 'C' } });
      let pending = '', diagnostics = '';
      function readLine(line) {
        const meter = /\s(\d{1,3})%\s+\d+(?:[KMGT]B)?\s+(\d+(?:\.\d+)?[KMGT]?B\/s)(?:\s|$)/.exec(line);
        if (meter && !line.startsWith('sftp> ')) {
          onProgress({ percent: Math.min(100, Number(meter[1])), speed: meter[2] });
        } else if (line.trim() && !line.startsWith('sftp> ') && line !== 'Progress meter enabled') {
          diagnostics = (diagnostics + line + '\n').slice(-4096);
        }
      }
      terminal.onData(chunk => {
        const lines = (pending + chunk).split(/[\r\n]/);
        pending = lines.pop();
        for (const line of lines) readLine(line);
      });
      const abort = () => terminal.kill();
      signal?.addEventListener('abort', abort, { once: true });
      terminal.onExit(({ exitCode, signal: exitSignal }) => {
        signal?.removeEventListener('abort', abort);
        if (signal?.aborted) reject(signal.reason);
        else if (exitCode !== 0 || exitSignal) reject(new Error(diagnostics.trim() || 'SFTP failed.'));
        else resolve();
      });
    });
  });
}

function remotePath(value) {
  sftpQuote(value);
  if (!value.startsWith('/')) throw new Error('Enter an absolute remote path.');
  return path.posix.normalize(value);
}

async function remoteList(profile, directory) {
  if (directory === '.') {
    const result = await sftp(profile, 'pwd');
    directory = result.find(line => line.startsWith('Remote working directory: '))?.slice(26);
    if (!directory) throw new Error('Could not determine the remote home directory.');
  }
  directory = remotePath(directory);
  const lines = await sftp(profile, 'cd ' + sftpQuote(directory) + '\nls -lan');
  const entries = lines.flatMap(line => {
    const match = /^([dl-])\S*\s+[\d?]+\s+\S+\s+\S+\s+(\d+)\s+(\S+\s+\S+\s+\S+)\s+(.*)$/.exec(line);
    if (!match) return [];
    const [, kind, size, modified, raw] = match;
    const name = kind === 'l' ? raw.split(' -> ')[0] : raw;
    if (name === '.' || name === '..' || name.includes('/')) return [];
    return [{ name, kind, size: Number(size), modified }];
  });
  return { directory, entries };
}

async function withTemp(action) {
  const directory = await mkdtemp(path.join(tmpdir(), 'transformable-'));
  try { return await action(path.join(directory, 'file')); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

async function readRemote(profile, source, signal) {
  return withTemp(async temporary => {
    await sftp(profile, 'get ' + sftpQuote(remotePath(source)) + ' ' + sftpQuote(temporary), { signal });
    if ((await lstat(temporary)).size > 8 * 1024 * 1024) throw new Error('Use Download for files larger than 8 MiB.');
    return readFile(temporary);
  });
}

async function remoteMetadata(profile, remote, signal) {
  const lines = await sftp(profile, 'ls -ln ' + sftpQuote(remote), { signal });
  const fields = lines[0]?.match(/^(-[rwx-]{9})\s+[\d?]+\s+(\S+)\s+(\S+)\s+/);
  if (!fields) throw new Error('The destination must be a regular file with standard permissions.');
  const [, permissions, user, group] = fields;
  const mode = [1, 4, 7].map(index => [...permissions.slice(index, index + 3)]
    .reduce((value, character, bit) => value + (character === '-' ? 0 : 4 >> bit), 0)).join('');
  return { user, group, mode };
}

async function transferFile(profile, direction, local, remote, { signal, exclusive = false, previous, onProgress } = {}) {
  if (!path.isAbsolute(local)) throw new Error('Enter an absolute local path.');
  remote = remotePath(remote);
  const temporaryName = '.transformable-' + randomUUID();
  if (direction === 'download') {
    const temporary = path.join(path.dirname(local), temporaryName);
    try {
      await sftpCopy(profile, 'get ' + sftpQuote(remote) + ' ' + sftpQuote(temporary), { signal, onProgress });
      signal?.throwIfAborted();
      if (exclusive) await copyFile(temporary, local, require('node:fs').constants.COPYFILE_EXCL);
      else await rename(temporary, local);
    } finally { await rm(temporary, { force: true }); }
    return;
  }
  const temporary = path.posix.join(path.posix.dirname(remote), temporaryName);
  try {
    await sftpCopy(profile, 'put ' + sftpQuote(local) + ' ' + sftpQuote(temporary), { signal, onProgress });
    if (previous) {
      const staged = await remoteMetadata(profile, temporary, signal);
      if (staged.user !== previous.metadata.user || staged.group !== previous.metadata.group) {
        throw new Error('The SSH account cannot preserve ownership on this replacement.');
      }
      await sftp(profile, 'chmod ' + previous.metadata.mode + ' ' + sftpQuote(temporary), { signal });
      const metadata = await remoteMetadata(profile, remote, signal);
      const contents = await readRemote(profile, remote, signal);
      if (JSON.stringify(metadata) !== JSON.stringify(previous.metadata) || !contents.equals(previous.contents)) {
        throw new Error('The remote file changed. Review a fresh proposal.');
      }
    }
    signal?.throwIfAborted();
    const operation = exclusive ? 'ln ' : 'rename ';
    await sftp(profile, operation + sftpQuote(temporary) + ' ' + sftpQuote(remote), { signal });
  } finally {
    await sftp(profile, 'rm ' + sftpQuote(temporary), { signal: AbortSignal.timeout(12000) }).catch(() => {});
  }
}

module.exports = { profileArgs, run, ssh, remotePath, remoteList, withTemp, readRemote, remoteMetadata, transferFile };
