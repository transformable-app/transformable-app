const { spawn } = require('node:child_process');
const { mkdtemp, open, readFile, writeFile, rm, copyFile, rename, lstat } = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { tmpdir } = require('node:os');
const path = require('node:path');

function profileArgs(profile, { interactive = false } = {}) {
  if (!profile || !/^(?!-)[a-zA-Z0-9_.:%-]+$/.test(profile.host)) {
    throw new Error('Choose a valid SSH host or alias in the project connection settings.');
  }
  const args = [
    '-o', 'StrictHostKeyChecking=' + (interactive ? 'ask' : 'yes'),
    '-o', 'BatchMode=' + (interactive ? 'no' : 'yes'),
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

function run(binary, args, { input, output, signal, env, keepStdinOpen = false, limit = 4 * 1024 * 1024 } = {}) {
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
    if (!keepStdinOpen) child.stdin.end(input);
  });
}

function ssh(profile, command, options) {
  return run('/usr/bin/ssh', [...profileArgs(profile), '-T', profile.host, command], options);
}

function sftpQuote(value) {
  if (typeof value !== 'string' || /[\x00-\x1f\x7f*?\[\]\\]/.test(value)) throw new Error('This SFTP client does not support control or glob characters in paths.');
  return '"' + value.replace(/[\\"]/g, '\\$&') + '"';
}

const elevatedSftp = `/bin/sh -c '
for server in /usr/lib/openssh/sftp-server /usr/libexec/openssh/sftp-server /usr/lib/ssh/sftp-server /usr/libexec/sftp-server; do
  if [ -x "$server" ]; then exec sudo -n -- "$server" -R; fi
done
echo "OpenSSH sftp-server was not found." >&2
exit 1'`;

async function sftp(profile, command, { elevated = false, ...options } = {}) {
  const args = [...profileArgs(profile), '-b', '-'];
  if (elevated) args.push('-s', elevatedSftp);
  const result = await run('/usr/bin/sftp', [...args, profile.host], {
    ...options, env: { ...process.env, LC_ALL: 'C' }, input: command + '\n'
  });
  const lines = result.stdout.split('\n').filter(line => line && !line.startsWith('sftp> '));
  // OpenSSH can report a directory read failure on stderr with exit status 0.
  const diagnostics = [result.stderr.trim(), ...(result.code !== 0 ? lines : [])].filter(Boolean).join('\n');
  if (/^(?:remote\s|Couldn't (?:canonicalize|stat|read)|Can't ls:).*permission denied\s*$/im.test(diagnostics)) {
    const error = new Error(diagnostics);
    error.code = 'SFTP_REMOTE_PERMISSION_DENIED';
    throw error;
  }
  if (result.code !== 0) {
    if (elevated && /sudo:.*(?:password is required|no tty|not allowed|not in the sudoers|may not run)/i.test(diagnostics)) {
      const error = new Error('Elevated SFTP requires passwordless sudo access to the server’s read-only sftp-server command.');
      error.code = 'SFTP_SUDO_AUTH_REQUIRED';
      throw error;
    }
    throw new Error(diagnostics || 'SFTP failed.');
  }
  return lines;
}

async function sftpCopy(profile, command, { signal, onProgress }) {
  if (!onProgress) return sftp(profile, command, { signal });
  // OpenSSH renders its progress meter to a terminal. A batch file preserves
  // exit-on-error behavior without sending commands through the terminal input.
  return withTemp(async batch => {
    await writeFile(batch, 'progress\n' + command + '\n', { mode: 0o600 });
    signal?.throwIfAborted();
    const args = [...profileArgs(profile), '-b', batch, profile.host];
    let terminal;
    try {
      terminal = require('node-pty').spawn('/usr/bin/sftp', args, {
        cols: 120, rows: 24, cwd: tmpdir(), env: { ...process.env, LC_ALL: 'C' }
      });
    } catch {
      // A native terminal launch can fail before SFTP starts (for example,
      // posix_spawnp on macOS). The progress meter must not block the copy.
      signal?.throwIfAborted();
      await sftp(profile, command, { signal });
      onProgress({ percent: 100 });
      return;
    }
    await new Promise((resolve, reject) => {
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
      if (signal?.aborted) abort();
    });
  });
}

function remotePath(value) {
  sftpQuote(value);
  if (!value.startsWith('/')) throw new Error('Enter an absolute remote path.');
  return path.posix.normalize(value);
}

async function remoteList(profile, directory, signal) {
  if (directory === '.') {
    const result = await sftp(profile, 'pwd', { signal });
    directory = result.find(line => line.startsWith('Remote working directory: '))?.slice(26);
    if (!directory) throw new Error('Could not determine the remote home directory.');
  }
  directory = remotePath(directory);
  const lines = await sftp(profile, 'cd ' + sftpQuote(directory) + '\nls -lan', { signal });
  const entries = lines.flatMap(line => {
    const match = /^([dlbcps-])\S*\s+[\d?]+\s+\S+\s+\S+\s+(\d+(?:,\s*\d+)?)\s+(\S+\s+\S+\s+\S+)\s+(.*)$/.exec(line);
    if (!match) return [];
    const [, kind, size, modified, raw] = match;
    const name = kind === 'l' ? raw.split(' -> ')[0] : raw;
    if (name === '.' || name === '..' || name.includes('/')) return [];
    return [{ name, kind, size: /^[bc]$/.test(kind) ? undefined : Number(size), modified }];
  });
  return { directory, entries };
}

async function withTemp(action) {
  const directory = await mkdtemp(path.join(tmpdir(), 'transformable-'));
  try { return await action(path.join(directory, 'file')); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

async function readRemote(profile, source, signal, maxBytes = 8 * 1024 * 1024) {
  return withTemp(async temporary => {
    await sftp(profile, 'get ' + sftpQuote(remotePath(source)) + ' ' + sftpQuote(temporary), { signal });
    if ((await lstat(temporary)).size > maxBytes) throw new Error('Use Download for files larger than ' + (maxBytes / (1024 * 1024)) + ' MiB.');
    return readFile(temporary);
  });
}

async function readRemoteTail(profile, source, maxBytes, options) {
  const remote = remotePath(source);
  const quoted = sftpQuote(remote);
  const lines = await sftp(profile, 'ls -ln ' + quoted, options);
  const match = lines[0]?.match(/^-\S*\s+[\d?]+\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+\S+\s+(.*)$/);
  const size = Number(match?.[1]);
  if (lines.length !== 1 || match?.[2] !== remote || !Number.isSafeInteger(size)) {
    throw new Error('The path must point to a regular file.');
  }

  return withTemp(async temporary => {
    const offset = Math.max(0, size - maxBytes);
    const file = await open(temporary, 'wx+', 0o600);
    try {
      // OpenSSH resumes at the local file size. Reserve the skipped prefix
      // sparsely and read only the bytes SFTP writes after it.
      if (offset) await file.truncate(offset);
      await sftp(profile, (offset ? 'get -a ' : 'get ') + quoted + ' ' + sftpQuote(temporary), options);
      const end = (await file.stat()).size;
      if (offset && end <= offset) throw new Error('The log changed during the read. Refresh to try again.');
      const start = Math.max(offset, end - maxBytes);
      const buffer = Buffer.alloc(end - start);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await file.read(buffer, length, buffer.length - length, start + length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      return { buffer: buffer.subarray(0, length), truncated: start > 0 };
    } finally {
      await file.close();
    }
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

async function remoteMkdir(profile, directory, signal) {
  await sftp(profile, 'mkdir ' + sftpQuote(remotePath(directory)), { signal });
}

async function remoteRemove(profile, file, directory, signal) {
  await sftp(profile, (directory ? 'rmdir ' : 'rm ') + sftpQuote(remotePath(file)), { signal });
}

async function remoteRename(profile, source, destination, signal) {
  await sftp(profile, 'rename ' + sftpQuote(remotePath(source)) + ' ' + sftpQuote(remotePath(destination)), { signal });
}

module.exports = { profileArgs, run, ssh, remotePath, remoteList, withTemp, readRemote, readRemoteTail, remoteMetadata, transferFile,
  remoteMkdir, remoteRemove, remoteRename };
