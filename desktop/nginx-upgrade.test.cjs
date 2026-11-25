const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { library } = require('./scripts.cjs');

function fakeCommand() {
  const fs = require('node:fs');
  const path = require('node:path');
  const command = path.basename(process.argv[1]);
  const args = process.argv.slice(2);
  const scenario = process.env.SCENARIO;
  const log = process.env.COMMAND_LOG;
  const previous = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  const history = previous.trim() ? previous.trim().split('\n').map(JSON.parse) : [];
  fs.appendFileSync(log, JSON.stringify({ command, args }) + '\n');
  const target = scenario === 'old-target' ? '1.24.0-1~jammy' :
    scenario === 'old-mainline' ? '1.31.8-1~jammy' :
    scenario === 'mainline' ? '1.31.9-1~jammy' : '1.30.7-1~jammy';
  const changed = fs.existsSync(process.env.INSTALLED_MARKER);
  const installed = scenario === 'already-current' || (changed && scenario !== 'no-upgrade') ? target :
    scenario === 'provider-epoch' ? '1:1.24.0-1' : '1.24.0-4+ubuntu20.04.1+deb.sury.org+1';
  const legacyModules = ['provider-conflict', 'removal-plan', 'partial-install'].includes(scenario);
  if (command === 'id') console.log('0');
  if (command === 'dpkg-query') {
    if (args.includes('-f=${Version}')) process.stdout.write(installed);
    else if (legacyModules) {
      console.log('installed nginx ' + installed);
      if (changed) {
        console.log('installed nginx-module-image-filter 1.30.7-1~jammy');
        console.log('config-files libnginx-mod-brotli 1:1.0.0+1.24.0-1');
      } else {
        console.log('installed nginx-common 1.24.0-1\ninstalled nginx-core 1.24.0-1\ninstalled libnginx-mod-brotli 1:1.0.0+1.24.0-1\ninstalled libnginx-mod-http-brotli-filter 1:1.0.0+1.24.0-1\ninstalled libnginx-mod-http-brotli-static 1:1.0.0+1.24.0-1\ninstalled libnginx-mod-ssl-ct 1:1.3.2+1.24.0-1');
      }
    } else {
      const version = changed || scenario === 'already-current' ? target : '1.24.0-1';
      console.log('installed nginx ' + installed + '\ninstalled nginx-module-njs ' + version + '\ninstalled nginx-module-image-filter ' + version + '\ninstalled openssl 3.0.0\nconfig-files nginx-old 1.18.0');
    }
  }
  if (command === 'dpkg') {
    if (args.includes('--print-architecture')) console.log('amd64');
    else {
      const numbers = value => {
        const parts = value.split(':');
        const epoch = parts.length > 1 ? Number(parts.shift()) : 0;
        return [epoch, ...(parts[0].match(/\d+/g) || []).map(Number)];
      };
      const left = numbers(args[1]), right = numbers(args[3]);
      let comparison = 0;
      for (let i = 0; i < Math.max(left.length, right.length) && comparison === 0; i++) {
        comparison = Math.sign((left[i] || 0) - (right[i] || 0));
      }
      process.exit((args[2] === 'gt' ? comparison > 0 : comparison >= 0) ? 0 : 1);
    }
  }
  if (command === 'curl') {
    if (scenario === 'download-fails') process.exit(22);
    console.log('fake key download');
  }
  if (command === 'gpg') {
    if (args.includes('--show-keys')) {
      console.log('pub:::::::::');
      console.log('fpr:::::::::' + (scenario === 'wrong-key' ? '0000000000000000000000000000000000000000' : '8540A6F18833A80E9C1653A42FD21310B49F6B46') + ':');
    } else fs.writeFileSync(args[args.indexOf('--output') + 1], 'fake binary keyring');
  }
  if (command === 'install') {
    if (args.includes('-d')) fs.mkdirSync(args.at(-1), { recursive: true });
    else fs.copyFileSync(args.at(-2), args.at(-1));
  }
  if (command === 'cp') fs.copyFileSync(args.at(-2), args.at(-1));
  if (command === 'apt-cache') {
    if (args.includes('madison')) {
      console.log('nginx | 1.24.0-4+ubuntu20.04.1+deb.sury.org+1 | http://ppa.launchpad.net/ondrej/php/ubuntu focal/main amd64 Packages');
      if (scenario === 'existing-repo' || scenario === 'mainline' || scenario === 'old-mainline' || fs.existsSync(process.env.REPO_FILE)) {
        if (scenario !== 'no-official') {
          const branch = scenario.includes('mainline') ? 'mainline/' : '';
          const suite = scenario === 'wrong-suite' ? 'focal' : 'jammy';
          const host = scenario === 'wrong-host' ? 'nginx.org.example' : 'nginx.org';
          console.log('nginx | ' + target + ' | https://' + host + '/packages/' + branch + 'ubuntu ' + suite + '/nginx amd64 Packages');
        }
      }
    } else console.log('nginx: Installed: ' + installed + '; Candidate: ' + target);
  }
  if (command === 'nginx') {
    if (args.includes('-t')) {
      const checks = history.filter(item => item.command === 'nginx' && item.args.includes('-t')).length;
      if (scenario === 'invalid-before' || (scenario === 'invalid-after' && checks > 0)) process.exit(1);
    } else {
      const binary = changed && scenario === 'old-binary' ? '1.24.0' : installed.replace(/^\d+:/, '').split('-')[0];
      console.error('nginx version: nginx/' + binary);
    }
  }
  if (command === 'systemctl' && args.includes('is-active') && scenario === 'inactive') process.exit(3);
  if (command === 'apt-get') {
    if (args.includes('update') && scenario === 'apt-fails') process.exit(100);
    if (args.includes('install')) {
      if (args.includes('-s')) {
        if (scenario === 'unresolved-plan' || (legacyModules && (args.includes('--no-remove') || args.some(arg => /^(libnginx-mod-|nginx-common|nginx-core)/.test(arg))))) {
          console.error('Could not resolve package dependencies');
          process.exit(100);
        }
        if (legacyModules) console.log('Remv nginx-common [1.24.0]\nRemv nginx-core [1.24.0]\nRemv libnginx-mod-brotli [1:1.0.0+1.24.0-1]\nRemv libnginx-mod-http-brotli-filter [1:1.0.0+1.24.0-1]\nRemv libnginx-mod-http-brotli-static [1:1.0.0+1.24.0-1]\nRemv libnginx-mod-ssl-ct [1:1.3.2+1.24.0-1]');
        console.log('Inst nginx [1.24.0] (' + target + ' nginx:jammy [amd64])');
        console.log('Inst nginx-module-image-filter [1.24.0] (' + target + ' nginx:jammy [amd64])');
      } else {
        if (scenario === 'install-fails') process.exit(100);
        fs.writeFileSync(process.env.INSTALLED_MARKER, 'installed');
        if (scenario === 'partial-install') process.exit(100);
      }
    }
  }
}

// Run the actual shell recipe with fake system commands, without SSH, root,
// network access, or changes to the host's packages, keyring, or services.
function run(t, scenario = '') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nginx-upgrade-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(root, 'backups'));
  fs.mkdirSync(path.join(root, 'apt', 'sources.list.d'), { recursive: true });
  fs.mkdirSync(path.join(root, 'apt', 'preferences.d'));
  const osRelease = path.join(root, 'os-release');
  fs.writeFileSync(osRelease, 'ID=ubuntu\nVERSION_CODENAME=jammy\n');
  const log = path.join(root, 'commands.jsonl');
  const dispatcher = path.join(bin, 'dispatch');
  fs.writeFileSync(dispatcher, `#!${process.execPath}\n(${fakeCommand.toString()})();\n`, { mode: 0o755 });
  for (const name of ['id', 'nginx', 'dpkg', 'dpkg-query', 'curl', 'gpg', 'systemctl', 'apt-cache', 'apt-get', 'install', 'tar', 'cp']) {
    fs.symlinkSync(dispatcher, path.join(bin, name));
  }
  const script = library().find(item => item.name === 'nginx-upgrade.sh');
  assert.ok(script, 'script must be available in the library');
  const source = script.source
    .replaceAll('/usr/sbin/nginx', path.join(bin, 'nginx'))
    .replaceAll('/etc/os-release', osRelease)
    .replaceAll('/etc/apt/', path.join(root, 'apt') + '/')
    .replaceAll('/var/backups/', path.join(root, 'backups') + '/')
    .replaceAll('/usr/share/keyrings', path.join(root, 'keyrings'));
  const result = spawnSync('/bin/sh', ['-s'], {
    input: source, encoding: 'utf8', timeout: 15000,
    env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH,
      SCENARIO: scenario, COMMAND_LOG: log, TMPDIR: root,
      REPO_FILE: path.join(root, 'apt', 'sources.list.d', 'transformable-nginx.list'),
      INSTALLED_MARKER: path.join(root, 'installed') }
  });
  assert.ifError(result.error);
  const commands = fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  return { ...result, commands, root };
}

test('NGINX has one bundled upgrade script with key repair included', () => {
  const names = library().map(script => script.name);
  assert.equal(names.filter(name => name === 'nginx-upgrade.sh').length, 1);
  assert.ok(!names.includes('upgrage-nginx.sh'));
  assert.ok(!names.includes('repair-nginx-key-update.sh'));
});

test('NGINX upgrade repairs the key, backs up config, preserves conffiles, lets APT switch providers, and restarts after validation', t => {
  const result = run(t);
  assert.equal(result.status, 0, result.stderr);
  const { commands } = result;
  const curl = commands.find(item => item.command === 'curl');
  assert.equal(curl.args.at(-1), 'https://nginx.org/keys/nginx_signing.key');
  const backup = commands.findIndex(item => item.command === 'tar');
  const keyInstall = commands.findIndex(item => item.command === 'install' && item.args.includes('-o'));
  const update = commands.findIndex(item => item.command === 'apt-get' && item.args.includes('update'));
  const install = commands.findIndex(item => item.command === 'apt-get' && item.args.includes('install') && !item.args.includes('-s'));
  const restart = commands.findIndex(item => item.command === 'systemctl' && item.args.includes('restart'));
  const checks = commands.map((item, index) => item.command === 'nginx' && item.args.includes('-t') ? index : -1).filter(index => index >= 0);
  assert.ok(backup < keyInstall && keyInstall < update && update < install);
  assert.ok(checks[0] < backup && install < checks[1] && checks[1] < restart);
  assert.equal(commands[install].args.at(-1), 'nginx=1.30.7-1~jammy');
  assert.ok(!commands[install].args.some(arg => /^(nginx-module-|libnginx-mod-)/.test(arg)));
  assert.ok(commands[install].args.includes('Dpkg::Options::=--force-confold'));
  assert.ok(!commands[install].args.includes('--only-upgrade'));
  assert.ok(!commands[install].args.includes('--no-remove'));
  assert.match(result.stdout, /Updated: nginx-module-njs \(1\.24\.0-1 -> 1\.30\.7-1~jammy\)/);
});

for (const scenario of ['invalid-before', 'download-fails', 'wrong-key']) {
  test(`NGINX ${scenario} stops before keyring replacement or package changes`, t => {
    const result = run(t, scenario);
    assert.notEqual(result.status, 0);
    assert.ok(!result.commands.some(item => ['install', 'apt-get'].includes(item.command)));
    assert.ok(!result.commands.some(item => item.command === 'systemctl' && item.args.includes('restart')));
  });
}

for (const scenario of ['apt-fails', 'unresolved-plan', 'install-fails', 'invalid-after']) {
  test(`NGINX ${scenario} stops without an explicit restart`, t => {
    const result = run(t, scenario);
    assert.notEqual(result.status, 0);
    assert.ok(!result.commands.some(item => item.command === 'systemctl' && item.args.includes('restart')));
    if (scenario === 'apt-fails') assert.ok(!result.commands.some(item => item.command === 'apt-get' && item.args.includes('install')));
  });
}

test('NGINX upgrade does not explicitly start an initially inactive service', t => {
  const result = run(t, 'inactive');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.commands.some(item => item.command === 'systemctl' && item.args.includes('restart')));
});

test('NGINX adds the official stable repository for the actual OS and scopes its preference to Nginx', t => {
  const result = run(t);
  assert.equal(result.status, 0, result.stderr);
  const repository = fs.readFileSync(path.join(result.root, 'apt', 'sources.list.d', 'transformable-nginx.list'), 'utf8');
  assert.match(repository, /https:\/\/nginx\.org\/packages\/ubuntu jammy nginx\n$/);
  assert.match(repository, /signed-by=.*nginx-archive-keyring\.gpg/);
  const pin = fs.readFileSync(path.join(result.root, 'apt', 'preferences.d', 'transformable-nginx'), 'utf8');
  assert.equal(pin, 'Package: nginx nginx-* libnginx-mod-*\nPin: origin nginx.org\nPin-Priority: 900\n');
  assert.equal(result.commands.filter(item => item.command === 'apt-get' && item.args.includes('update')).length, 2);
});

test('NGINX reuses an existing official repository without adding a duplicate', t => {
  const result = run(t, 'existing-repo');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!fs.existsSync(path.join(result.root, 'apt', 'sources.list.d', 'transformable-nginx.list')));
  assert.equal(result.commands.filter(item => item.command === 'apt-get' && item.args.includes('update')).length, 1);
});

for (const scenario of ['old-target', 'old-mainline', 'no-official', 'wrong-suite', 'wrong-host']) {
  test(`NGINX ${scenario} does not attempt package installation or claim success`, t => {
    const result = run(t, scenario);
    assert.notEqual(result.status, 0);
    assert.ok(!result.commands.some(item => item.command === 'apt-get' && item.args.includes('install')));
    assert.ok(!result.stdout.includes('Nginx update completed'));
  });
}

for (const scenario of ['provider-conflict', 'removal-plan']) {
  test(`NGINX ${scenario} reports removed modules and proceeds with the provider switch`, t => {
    const result = run(t, scenario);
    assert.equal(result.status, 0, result.stderr);
    const plans = result.commands.filter(item => item.command === 'apt-get' && item.args.includes('install'));
    assert.equal(plans.length, 2);
    assert.ok(plans[0].args.includes('-s'));
    for (const plan of plans) {
      assert.ok(!plan.args.includes('--no-remove'));
      assert.ok(!plan.args.includes('--only-upgrade'));
      assert.ok(!plan.args.includes('nginx-common'));
      assert.ok(!plan.args.includes('libnginx-mod-brotli'));
      assert.ok(!plan.args.includes('libnginx-mod-ssl-ct'));
    }
    assert.match(result.stdout, /Remove: libnginx-mod-brotli/);
    assert.match(result.stdout, /Removed: libnginx-mod-ssl-ct/);
    assert.match(result.stdout, /Added: nginx-module-image-filter/);
    assert.ok(result.stdout.includes('Nginx update completed'));
    const backup = fs.readdirSync(path.join(result.root, 'backups'))[0];
    const report = fs.readFileSync(path.join(result.root, 'backups', backup, 'module-changes.txt'), 'utf8');
    assert.match(report, /Removed: libnginx-mod-brotli \(1:1\.0\.0\+1\.24\.0-1\)/);
    assert.match(report, /Removed: libnginx-mod-ssl-ct/);
    assert.match(report, /Added: nginx-module-image-filter/);
  });
}

test('NGINX reports actual partial module changes when installation fails', t => {
  const result = run(t, 'partial-install');
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /Actual module changes:/);
  assert.match(result.stdout, /Removed: libnginx-mod-brotli/);
  assert.match(result.stderr, /APT installation failed/);
  assert.ok(!result.commands.some(item => item.command === 'systemctl' && item.args.includes('restart')));
});

test('NGINX permits a provider epoch change when the upstream release increases', t => {
  const result = run(t, 'provider-epoch');
  assert.equal(result.status, 0, result.stderr);
  const installs = result.commands.filter(item => item.command === 'apt-get' && item.args.includes('install'));
  assert.equal(installs.length, 2);
  for (const install of installs) assert.ok(install.args.includes('--allow-downgrades'));
  assert.match(result.stdout, /Allowing the package epoch change/);
});

for (const scenario of ['no-upgrade', 'old-binary']) {
  test(`NGINX ${scenario} fails verification even when APT exits successfully`, t => {
    const result = run(t, scenario);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Upgrade verification failed/);
    assert.ok(!result.commands.some(item => item.command === 'systemctl' && item.args.includes('restart')));
    assert.ok(!result.stdout.includes('Nginx update completed'));
  });
}

test('NGINX accepts patched mainline without switching back to stable', t => {
  const result = run(t, 'mainline');
  assert.equal(result.status, 0, result.stderr);
  const install = result.commands.find(item => item.command === 'apt-get' && item.args.includes('install') && !item.args.includes('-s'));
  assert.ok(install.args.includes('nginx=1.31.9-1~jammy'));
  assert.ok(!fs.existsSync(path.join(result.root, 'apt', 'sources.list.d', 'transformable-nginx.list')));
});

test('NGINX already at the verified target succeeds without an unnecessary restart', t => {
  const result = run(t, 'already-current');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /already installed; no explicit restart/);
  assert.ok(!result.commands.some(item => item.command === 'systemctl' && item.args.includes('restart')));
});
