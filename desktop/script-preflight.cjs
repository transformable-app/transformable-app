const { ssh } = require('./transport.cjs');

const shell = { mode: 'optional', defaultEnabled: false, description: 'Check SSH access and shell syntax.' };

function before(source, boundary) {
  const index = source.indexOf(boundary);
  return index < 0 ? null : source.slice(0, index);
}

// Recognize the bundled template with literal settings. Never run a fragment
// of edited shell source as a preflight.
const workerSetting = /^(app_dir|supervisor_group|supervisor_sudo|php_bin|worker_type)=(?:'([^'\r\n]*)'|([a-zA-Z0-9_./-]+))$/gm;
function workerProbe(source, template) {
  const values = {};
  const normalize = (text, capture) => text.replace(workerSetting, (_, name, quoted, bare) => {
    if (capture) values[name] = quoted ?? bare;
    return name + '=';
  });
  if (normalize(source, true) !== normalize(template, false)) return null;
  const setup = before(template, '\nset -eu\n');
  const checks = before(template, '\n# A second invocation');
  if (!setup || !checks || !checks.startsWith(setup)) return null;
  const settings = Object.entries(values).map(([name, value]) => `${name}='${value}'`).join('\n');
  return settings + checks.slice(setup.length) + `
command -v "$php_bin" >/dev/null || { echo 'The configured PHP executable is unavailable.' >&2; exit 2; }
set --
if [ "$supervisor_sudo" = yes ]; then set -- sudo -n; fi
if ! timeout 4s "$@" supervisorctl status "$supervisor_group:*"; then
  echo 'Could not check the configured Supervisor group.' >&2
  exit 2
fi
`;
}

function optionalPreflight(source, nodeTemplate, workerTemplate) {
  if (source === nodeTemplate) {
    const probe = before(nodeTemplate, '\n. "$NVM_DIR/nvm.sh"');
    if (probe) return { mode: 'optional', defaultEnabled: true, description: 'Check that nvm is installed for the SSH user.', probe };
  }
  const probe = workerProbe(source, workerTemplate);
  if (probe) return { mode: 'optional', defaultEnabled: true, description: 'Check the Laravel app, PHP, and configured Supervisor group.', probe };
  return shell;
}

async function checkScriptPreflight(plan, script, profile, signal, connect = ssh) {
  const timeout = AbortSignal.timeout(25000);
  const limit = 8192;
  try {
    const result = await connect(profile, plan.probe ? 'sh -s' : 'sh -n -s', {
      input: plan.probe ?? script.source, signal: AbortSignal.any([signal, timeout]), limit
    });
    signal.throwIfAborted();
    if (result.code === 0) return null;
    return [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join('\n') ||
      (result.signal ? 'Preflight stopped: ' + result.signal : 'Preflight exited with status ' + result.code + '.');
  } catch (error) {
    signal.throwIfAborted();
    return timeout.aborted ? 'Preflight timed out.' : error.message;
  }
}

module.exports = { optionalPreflight, checkScriptPreflight };
