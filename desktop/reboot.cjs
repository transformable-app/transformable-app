const { setTimeout: delay } = require('node:timers/promises');
const { ssh } = require('./transport.cjs');

const bootIdPattern = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const bootIdOnly = new RegExp('^' + bootIdPattern + '$');
const rebootedBootId = new RegExp('^New boot ID: (' + bootIdPattern + ')$', 'm');
const activeTargets = new Set();

async function reboot(profile, source, signal, onProgress, requestInTerminal, validate = () => {}) {
  const key = profile.host.toLowerCase() + ':' + (profile.port || 22);
  if (activeTargets.has(key)) {
    return { status: 'Reboot already in progress', output: 'Another run is using this SSH target.' };
  }
  activeTargets.add(key);
  try {
    return await runReboot(profile, source, signal, onProgress, requestInTerminal, validate);
  } finally {
    activeTargets.delete(key);
  }
}

async function runReboot(profile, source, signal, onProgress = () => {}, requestInTerminal, validate = () => {}) {
  const run = (command, input, seconds) => ssh(profile, command, {
    input, signal: AbortSignal.any([signal, AbortSignal.timeout(seconds * 1000)]), limit: 8000
  });
  const output = result => [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join('\n');
  const boot = await run('cat /proc/sys/kernel/random/boot_id', undefined, 15);
  const bootId = boot.stdout.trim();
  if (boot.code !== 0 || !bootIdOnly.test(bootId)) {
    return { status: 'Reboot not requested', output: 'Could not read the original boot ID.\n' + output(boot) };
  }

  let requestOutput;
  try {
    validate();
    const request = await requestInTerminal('set -- request ' + bootId + '\n' + source);
    requestOutput = request.output || '';
    if (request.disconnected) {
      requestOutput += '\nSSH disconnected during the request. Checking the boot ID.';
    } else if (request.exitCode !== 0) {
      return { status: 'Reboot request failed', output: requestOutput };
    }
  } catch (error) {
    return { status: 'Reboot request failed', output: error.message };
  }

  onProgress({ status: 'Waiting for reboot and services', output: requestOutput });
  const deadline = Date.now() + 100000;
  let postChecks;
  let diagnostic = '';
  while (!signal.aborted && Date.now() < deadline) {
    validate();
    await delay(4000, undefined, { signal });
    try {
      const check = await run('sh -s -- verify ' + bootId, source, 10);
      const newBootId = check.stdout.match(rebootedBootId)?.[1];
      if (newBootId && newBootId !== bootId) {
        if (check.code === 0) {
          return { status: 'Reboot verified', output: [requestOutput, output(check)].filter(Boolean).join('\n') };
        }
        if (check.code === 76) postChecks = output(check);
      }
      if (check.code !== 75) diagnostic = output(check);
    } catch (error) {
      diagnostic = error.message;
    }
  }
  return {
    status: postChecks ? 'Rebooted with failed service checks' : 'Reboot not verified',
    output: [requestOutput, postChecks || diagnostic || 'The host did not report a new boot ID before the deadline.'].filter(Boolean).join('\n')
  };
}

module.exports = { reboot };
