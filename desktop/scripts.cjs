const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { preflight, recipe } = require('./updates.cjs');
const { optionalPreflight } = require('./script-preflight.cjs');

function entry(name, source, kind) {
  const id = createHash('sha256').update(JSON.stringify([kind, name, source])).digest('hex');
  return { id, name, source, kind };
}

const updateScripts = {
  preflight: entry('ubuntu-preflight.sh', preflight, 'update'),
  upgrade: entry('ubuntu-upgrade.sh', recipe, 'update')
};
const updateScriptNames = new Set(Object.values(updateScripts).map(script => script.name));

const bundledScripts = [
  'node-22-upgrade.sh', 'node-24-upgrade.sh', 'node-26-upgrade.sh',
  'system-update-check.sh', 'fix-upgrades.sh', 'dist-upgrade.sh', 'apt-cache-cleanup.sh', 'runtime-security-check.sh',
  'docker-health-update-check.sh', 'disk-pressure.sh', 'tls-expiry.sh', 'service-triage.sh',
  'scheduled-job-health.sh', 'laravel-worker-health.sh', 'oom-report.sh',
  'mysql-dump-all.sh', 'mongodb-dump.sh', 'mongodb-installation.sh',
  'nginx-upgrade.sh', 'nginx-validate-reload.sh', 'laravel-worker-restart.sh', 'reboot-with-post-checks.sh'
].map(name => entry(name, readFileSync(path.join(__dirname, 'scripts', name), 'utf8'), 'saved'));
const rebootScript = bundledScripts.find(script => script.name === 'reboot-with-post-checks.sh');
const bundledSource = name => bundledScripts.find(script => script.name === name).source;
const sourceLimit = 65536;

function scriptPreflight(script) {
  if (script.id === updateScripts.preflight.id) return null;
  if (script.id === updateScripts.upgrade.id) {
    return { mode: 'required', description: 'Check Ubuntu version, disk space, and package health. Package updates can run with a pending reboot.', probe: preflight };
  }
  if (script.id === rebootScript.id) {
    return { mode: 'required', description: 'Check the current boot ID and configured services before rebooting.' };
  }
  const distUpgrade = bundledSource('dist-upgrade.sh');
  if (script.source === distUpgrade) {
    return {
      mode: 'required',
      description: 'Check Ubuntu, disk space, package health, and held packages. Current-release packages update before any required reboot.',
      probe: distUpgrade.slice(0, distUpgrade.indexOf('\n# Package changes start below this line.')) +
        '\nprintf "Distribution upgrade preflight passed.\\n"\n'
    };
  }
  const withoutHealthUrls = source => source.replace(/^health_urls='[^']*'$/m, "health_urls=''");
  if (withoutHealthUrls(script.source) === bundledSource('nginx-validate-reload.sh')) {
    return { mode: 'required', description: 'Check the configured sites and validate Nginx before reloading.' };
  }
  return optionalPreflight(script.source, bundledSource('laravel-worker-restart.sh'));
}

function suggestedScript(name, source) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,75}\.sh$/.test(name)) {
    throw new Error('Use a .sh filename with letters, numbers, dots, underscores, or hyphens.');
  }
  if (typeof source !== 'string' || !source.trim() || Buffer.byteLength(source) > sourceLimit ||
      /[\x00-\x08\x0b-\x1f\x7f]/.test(source)) {
    throw new Error('Use plain shell text of up to 64 KiB with Unix line endings.');
  }
  return entry(name, source, 'saved');
}

function library(general, account, deleted = {}) {
  // Older releases saved copies of the built-in updates under content-based IDs.
  const saved = [...Object.values(general || {}), ...Object.values(account || {})]
    .filter(script => script.kind !== 'update' || !updateScriptNames.has(script.name));
  const scripts = [...Object.values(updateScripts), ...bundledScripts.filter(script => !deleted[script.id]), ...saved];
  return [...new Map(scripts.map(script => [script.id, script])).values()];
}

module.exports = { updateScripts, suggestedScript, library, sourceLimit, rebootScript, scriptPreflight };
