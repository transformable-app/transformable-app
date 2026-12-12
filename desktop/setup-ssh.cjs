const fs = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { randomUUID } = require('node:crypto');
const { profileArgs, run } = require('./transport.cjs');
const quote = value => "'" + String(value).replaceAll("'", "'\\''") + "'";

function validateAuthentication(value) {
  if (!value || !['password', 'key', 'agent'].includes(value.method) ||
      typeof value.user !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/.test(value.user)) throw new Error('Choose an SSH login method and valid Ubuntu username.');
  for (const key of ['password', 'passphrase', 'sudoPassword']) {
    if (value[key] !== undefined && (typeof value[key] !== 'string' || /[\x00-\x1f\x7f]/.test(value[key]) || Buffer.byteLength(value[key]) > 1024)) throw new Error('Passwords must be at most 1024 bytes without control characters.');
  }
  if (value.method === 'password' && !value.password) throw new Error('Enter the Ubuntu SSH password.');
  if (value.method === 'key' && (typeof value.keyPath !== 'string' || !path.isAbsolute(value.keyPath) || /[\x00-\x1f\x7f]/.test(value.keyPath) || value.keyPath.length > 4096)) throw new Error('Enter an absolute SSH private key path.');
  return { user: value.user, method: value.method,
    ...(value.method === 'password' ? { password: value.password } : {}),
    ...(value.method === 'key' ? { keyPath: value.keyPath, passphrase: value.passphrase || '' } : {}),
    sudoPassword: value.sudoPassword || '' };
}

// sudo receives only its password on stdin. The command's input lives in a
// private temporary script, so passwordless sudo cannot consume it as shell code.
function elevatedRequest(command, input, password = '') {
  const delimiter = 'TD_INPUT_' + randomUUID().replaceAll('-', '');
  const source = input === undefined ? command + '\n' : `${command} <<'${delimiter}'\n${input}\n${delimiter}\n`;
  return {
    command: `if [ "$(id -u)" = 0 ]; then IFS= read -r td_unused; exec /bin/bash -s; fi
umask 077
td_script=$(mktemp) || exit 1
trap 'rm -f "$td_script"' EXIT
trap 'exit 1' HUP INT TERM
IFS= read -r td_password || exit 1
printf 'export SSH_CONNECTION=%q\\n' "\${SSH_CONNECTION:-}" > "$td_script"
cat >> "$td_script" || exit 1
printf '%s\\n' "$td_password" | sudo -k -S -p '' -- /bin/bash "$td_script"`,
    input: password + '\n' + source
  };
}

async function setupSSH(profile, command, { authentication, ...options } = {}, execute = run) {
  if (!authentication) return execute('/usr/bin/ssh', [...profileArgs(profile), '-T', profile.host, command], options);
  const auth = validateAuthentication(authentication);
  const args = profileArgs({ ...profile, user: auth.user });
  const request = elevatedRequest(command, options.input, auth.sudoPassword || (auth.method === 'password' ? auth.password : ''));
  let directory;
  try {
    if (auth.method === 'key') {
      if (!(await fs.stat(auth.keyPath)).isFile()) throw new Error('Choose an SSH private key file.');
      args.push('-i', auth.keyPath, '-o', 'IdentitiesOnly=yes', '-o', 'PreferredAuthentications=publickey');
    }
    if (auth.method === 'password') args.push('-o', 'PreferredAuthentications=password,keyboard-interactive', '-o', 'PubkeyAuthentication=no', '-o', 'PasswordAuthentication=yes', '-o', 'KbdInteractiveAuthentication=yes');
    const secret = auth.method === 'password' ? auth.password : auth.passphrase;
    let env = { ...process.env };
    // Disable inherited askpass programs; unconfigured prompts must fail closed.
    env.SSH_ASKPASS_REQUIRE = 'never';
    if (secret) {
      directory = await fs.mkdtemp(path.join(tmpdir(), 'transformable-ssh-'));
      await fs.chmod(directory, 0o700);
      const secretPath = path.join(directory, 'secret');
      const helper = path.join(directory, 'askpass');
      await fs.writeFile(secretPath, secret + '\n', { mode: 0o600 });
      await fs.writeFile(helper, '#!/bin/sh\ncase "$1" in\n*[Pp]assword*|*[Pp]assphrase*) exec /bin/cat ' + quote(secretPath) + ';;\n*) exit 1;;\nesac\n', { mode: 0o700 });
      env = { ...env, SSH_ASKPASS: helper, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: 'transformable:0' };
      // profileArgs defaults to batch authentication; override the existing value.
      args[args.indexOf('BatchMode=yes')] = 'BatchMode=no';
      args.push('-o', 'NumberOfPasswordPrompts=1');
    }
    const result = await execute('/usr/bin/ssh', [...args, '-T', profile.host, '/bin/bash -c ' + quote(request.command)], { ...options, input: request.input, env });
    result.authenticationFailed = result.code !== 0 && /permission denied|authentication failed|not in the sudoers|not allowed to (?:run|execute)|a password is required|no password was provided|incorrect password|sorry, try again|a terminal is required|must have a tty|no tty present|sudo:.*(?:password|sudoers|not allowed|command not found)/i.test(result.stderr || '');
    // Never return credential text from an SSH diagnostic or a remote command.
    for (const key of ['stdout', 'stderr']) if (typeof result[key] === 'string') {
      for (const value of [auth.password, auth.passphrase, auth.sudoPassword].filter(Boolean)) result[key] = result[key].split(value).join('[REDACTED]');
    }
    return result;
  } finally { if (directory) await fs.rm(directory, { recursive: true, force: true }); }
}

module.exports = { setupSSH, validateAuthentication, elevatedRequest };
