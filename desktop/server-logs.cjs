const { ssh, readRemoteTail } = require('./transport.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const maxLogBytes = 256 * 1024;
const recordingLimit = 10 * 1024 * 1024;
const discover = `
count=0
for file in /var/log/syslog /var/log/messages /var/log/auth.log /var/log/secure \
  /var/log/kern.log /var/log/daemon.log /var/log/cron /var/log/mail.log \
  /var/log/*.log /var/log/*/*.log /var/log/*/*/*.log \
  /var/log/*/access_log /var/log/*/error_log /var/log/audit/audit.log \
  "$HOME"/.forge/*.log "$HOME"/.pm2/pm2.log "$HOME"/.pm2/logs/*.log \
  "$HOME"/*/storage/logs/*.log "$HOME"/*/current/storage/logs/*.log \
  "$HOME"/*/shared/storage/logs/*.log
do
  if [ -f "$file" ]; then
    printf '%s\\000' "$file"
    count=$((count + 1))
    [ "$count" -lt 1000 ] || break
  fi
done
`;

async function logCommand(profile, input, limit) {
  const result = await ssh(profile, 'sh -s', { input: input + '\n', signal: AbortSignal.timeout(20000), limit });
  if (result.code !== 0) throw new Error(result.stderr.trim() || 'The SSH log request failed.');
  return result.stdout;
}

async function detectLogs(profile) {
  const output = await logCommand(profile, discover);
  return [...new Set(output.split('\0').filter(file => file.startsWith('/') && !/[\x00-\x1f\x7f]/.test(file)))];
}

function quotedLog(file) {
  if (typeof file !== 'string' || !file.startsWith('/') || /[\x00-\x1f\x7f]/.test(file)) {
    throw new Error('Enter an absolute log file path.');
  }
  return shellQuote(file);
}

function shellQuote(value) {
  return "'" + value.replace(/'/g, "'\"'\"'") + "'";
}

function logScript(file, command) {
  return `file=${quotedLog(file)}
if [ ! -f "$file" ] || [ ! -r "$file" ]; then
  printf '%s\\n' 'The path must point to a readable regular file.' >&2
  exit 1
fi
${command}
`;
}

async function readLog(profile, file, options) {
  const { buffer, truncated } = await readRemoteTail(profile, file, maxLogBytes, options);
  return logPreview(buffer, truncated);
}

async function readLogWithPassword(profile, file, password) {
  const command = `LC_ALL=C /usr/bin/sudo -k -S -p '' -- /usr/bin/tail -c ${maxLogBytes + 1} -- ${quotedLog(file)}`;
  const result = await ssh(profile, command, {
    input: password + '\n',
    signal: AbortSignal.timeout(20000),
    limit: maxLogBytes + 1
  });
  if (result.code !== 0) {
    const detail = result.stderr.trim().replaceAll(password, '[redacted]');
    throw new Error(detail || 'The sudo log read failed.');
  }
  const buffer = Buffer.from(result.stdout, 'utf8');
  return logPreview(buffer.subarray(-maxLogBytes), buffer.length > maxLogBytes);
}

function logPreview(buffer, truncated) {
  if (buffer.includes(0)) throw new Error('This file contains binary data. Use Files to download it.');
  let output = buffer.toString('utf8');
  if (truncated) output = output.replace(/^\uFFFD/, '');
  const ansiText = output.replace(/\r\n/g, '\n')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b\[[0-?]*[ -/]*$|[\x00-\x08\x0b-\x1f\x7f]/g,
      sequence => /^\x1b\[[\d;]*m$/.test(sequence) ? sequence : '');
  const text = ansiText.replace(/\x1b\[[\d;]*m/g, '');
  return text === ansiText ? { text, truncated } : { text, ansiText, truncated };
}

function createLogRecorder(root, changed) {
  const active = new Map();

  function directory({ owner, id }) {
    const key = createHash('sha256').update(JSON.stringify([owner, id])).digest('hex');
    return path.join(root, key);
  }

  function paths(scope, recordingId) {
    if (typeof recordingId !== 'string' || !/^[0-9a-f-]{36}$/.test(recordingId)) {
      throw new Error('Invalid recording.');
    }
    const base = path.join(directory(scope), recordingId);
    return { metadata: base + '.json', log: base + '.log' };
  }

  function list(scope) {
    let names;
    try { names = fs.readdirSync(directory(scope)); }
    catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    return names.filter(name => /^[0-9a-f-]{36}\.json$/.test(name)).map(name => {
      const recordingId = name.slice(0, -5);
      const { metadata, log } = paths(scope, recordingId);
      const saved = JSON.parse(fs.readFileSync(metadata, 'utf8'));
      const status = saved.status === 'Recording' && !active.has(metadata) ? 'Interrupted' : saved.status;
      return { ...saved, status, bytes: fs.statSync(log).size };
    }).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  function start(scope, profile, file) {
    const script = logScript(file, `
LC_ALL=C tail -n 0 -F "$file" &
tail_pid=$!
# SSH closes stdin on disconnect. Stop tail even when the log is quiet.
exec 3<&0
( IFS= read -r unused; kill "$tail_pid" 2>/dev/null ) <&3 &
watch_pid=$!
wait "$tail_pid"
status=$?
kill "$watch_pid" 2>/dev/null
exit "$status"
`);
    const folder = directory(scope);
    if ([...active.values()].some(run => run.folder === folder && run.file === file)) {
      throw new Error('This log is already recording.');
    }
    const recordingId = randomUUID();
    const { metadata, log } = paths(scope, recordingId);
    const saved = { recordingId, file, startedAt: new Date().toISOString(), status: 'Recording' };
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const fd = fs.openSync(log, 'wx', 0o600);
    try { fs.writeFileSync(metadata, JSON.stringify(saved), { mode: 0o600, flag: 'wx' }); }
    catch (error) {
      fs.closeSync(fd);
      fs.unlinkSync(log);
      throw error;
    }

    const controller = new AbortController();
    let bytes = 0;
    function finish(status, detail) {
      if (!active.delete(metadata)) return;
      controller.abort();
      try {
        fs.closeSync(fd);
        const temporary = metadata + '.tmp';
        fs.writeFileSync(temporary, JSON.stringify({ ...saved, status, detail }), { mode: 0o600 });
        fs.renameSync(temporary, metadata);
      } catch (error) {
        console.error('Could not finalize log recording:', error.message);
      }
      changed(scope.id);
    }
    active.set(metadata, { scope, folder, file, finish });
    const output = (chunk, isError) => {
      if (isError || !active.has(metadata)) return;
      if (chunk.includes('\0')) return finish('Failed', 'The log contains binary data.');
      try {
        const buffer = Buffer.from(chunk);
        const available = recordingLimit - bytes;
        let length = Math.min(buffer.length, available);
        while (length < buffer.length && (buffer[length] & 0xc0) === 0x80) length--;
        let offset = 0;
        while (offset < length) offset += fs.writeSync(fd, buffer, offset, length - offset);
        bytes += length;
        if (buffer.length >= available) finish('Limit reached', 'This recording reached the 10 MiB limit.');
      } catch (error) {
        finish('Failed', 'Could not save log output locally. ' + error.message);
      }
    };
    try {
      ssh(profile, 'sh -c ' + shellQuote(script), { keepStdinOpen: true, output, signal: controller.signal, limit: 2048 })
        .then(result => finish('Interrupted', result.stderr.trim() || 'The SSH session ended.'))
        .catch(error => finish('Failed', error.message));
    } catch (error) {
      finish('Failed', error.message);
    }
    changed(scope.id);
  }

  return {
    list, start,
    stop(scope, id) { active.get(paths(scope, id).metadata)?.finish('Stopped'); },
    stopMatching(matches) {
      for (const run of active.values()) if (matches(run.scope)) run.finish('Stopped');
    },
    copyText(scope, id) {
      const text = fs.readFileSync(paths(scope, id).log, 'utf8');
      if (!text) throw new Error('This recording has no captured entries yet.');
      return text;
    }
  };
}

module.exports = { detectLogs, readLog, readLogWithPassword, createLogRecorder };
