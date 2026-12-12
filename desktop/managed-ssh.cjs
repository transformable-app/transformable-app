const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { setupSSH, validateAuthentication } = require('./setup-ssh.cjs');
const { optionalServiceStages } = require('./provisioning-services.cjs');
const { lifecycleStages } = require('./managed-app-lifecycle.cjs');
const quote = value => "'" + String(value).replaceAll("'", "'\\''") + "'";
const root = '/var/lib/transformable-desktop';
const active = new Set(['submitted', 'running', 'reconnecting', 'cancel_requested']);
function text(value, name, pattern, limit = 128) {
  if (typeof value !== 'string' || !value || value.length > limit || !pattern.test(value)) throw new Error('Invalid ' + name + '.');
  return value;
}
function domain(value) { return text(value, 'domain', /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/, 253); }
function appSpec(input) {
  const name = text(input.name, 'app name', /^[a-z][a-z0-9-]{0,47}$/);
  if (typeof input.compose !== 'string' || !input.compose.trim() || Buffer.byteLength(input.compose) > 65536 || input.compose.includes('\0')) throw new Error('Provide Compose YAML up to 64 KiB.');
  const env = input.env || '';
  if (typeof env !== 'string' || Buffer.byteLength(env) > 65536 || env.includes('\0')) throw new Error('Environment file must be at most 64 KiB.');
  const host = input.domain ? domain(input.domain) : '';
  const port = Number(input.port);
  if (host && (!Number.isInteger(port) || port < 1024 || port > 65535)) throw new Error('Choose a proxy port from 1024 to 65535.');
  if (host && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email || '')) throw new Error('Enter an ACME contact email.');
  return { name, compose: input.compose, env, domain: host, port: host ? port : null, email: host ? input.email : '' };
}
function writeRemote(file, contents, mode = '600') {
  return `printf %s ${quote(Buffer.from(contents).toString('base64'))} | base64 -d > ${quote(file)}\nchmod ${mode} ${quote(file)}\n`;
}
function runner(id, stages) {
  return `#!/bin/bash\nset -euo pipefail\numask 077\ncd ${root}/runs/${id}\nif [ -f status ] && grep -Eq "^(succeeded|failed|blocked|canceled)$" status; then exit 0; fi\nexec 9>${root}/host.lock\nif ! flock -n 9; then echo blocked > status; exit 1; fi\ntrap 'echo failed > status' ERR\necho running > status\n` + stages.map((stage, i) => `if [ ! -f stage-${i}.done ]; then
if [ -f cancel ]; then echo canceled > status; exit 0; fi
echo ${quote(stage.name)} > phase
(
set -euo pipefail
${stage.source}
)
touch stage-${i}.done
fi
`).join('') + 'echo succeeded > status\n';
}
const inspectionScript = `#!/bin/bash
# Read-only inspection. Report blockers instead of aborting on the first one.
blocked=0
block() { printf 'BLOCKED: %s\\n' "$1"; blocked=1; }
printf '%s\\n' '--- SSH identity ---'
id
if [ "$(id -u)" != 0 ]; then block 'Provisioning requires a root SSH profile. Inspection is read-only and can run as this user.'; fi
printf '%s\\n' '--- Operating system ---'
if [ -r /etc/os-release ]; then
. /etc/os-release
printf '%s %s\\n' "$ID" "$VERSION_ID"
architecture=$(dpkg --print-architecture 2>/dev/null || uname -m)
printf 'Architecture: %s\\n' "$architecture"
case "$ID:$VERSION_ID:$architecture" in ubuntu:24.04:amd64|ubuntu:24.04:arm64|ubuntu:26.04:amd64|ubuntu:26.04:arm64) ;; *) block 'Supported targets: Ubuntu 24.04/26.04, amd64/arm64.';; esac
else block 'Cannot read /etc/os-release.'; fi
printf '%s\\n' '--- Initialization ---'
if command -v cloud-init >/dev/null; then
cloud_status=$(cloud-init status 2>&1); cloud_exit=$?
printf '%s\\n' "$cloud_status"
if [ "$cloud_exit" != 0 ] || printf '%s' "$cloud_status" | grep -qi 'status: running'; then block 'cloud-init is running or reported errors. Review its status before provisioning.'; fi
# Do not wait: first boot can exceed the SSH request timeout.
fi
printf '%s\\n' '--- Package database ---'
if command -v dpkg >/dev/null; then
audit=$(dpkg --audit 2>&1); audit_status=$?
if [ "$audit_status" != 0 ] || [ -n "$audit" ]; then printf '%s\\n' "$audit"; block 'Package database needs attention or this account cannot inspect it.'; fi
else block 'dpkg is unavailable.'; fi
printf '%s\\n' '--- Disk space ---'
df -Pk /var
available=$(df -Pk /var 2>/dev/null | awk 'NR==2 {print $4}')
if [ "\${available:-0}" -lt 2097152 ]; then block 'At least 2 GiB of free space is required on /var.'; fi
printf '%s\\n' '--- Existing services ---'
if [ -f /root/.forge-provisioned ]; then block 'Previously provisioned host: bootstrap is unavailable.'; fi
if [ ! -f /var/lib/transformable-desktop/managed-host ]; then
if command -v docker >/dev/null || command -v nginx >/dev/null; then block 'Existing Docker/Nginx installation: automatic adoption is unavailable.'; fi
fi
if command -v systemctl >/dev/null; then systemctl --failed --no-pager 2>&1 || true; else block 'systemd is required.'; fi
printf '%s\\n' '--- Listening ports ---'
if command -v ss >/dev/null; then ss -lnt 2>&1 || true; fi
printf '%s\\n' '--- Result ---'
if [ "$blocked" = 1 ]; then echo 'Resolve the reported blockers before provisioning.'; else echo 'Initial checks passed. Provisioning performs full preflight before changes.'; fi
exit 0
`;
function inspectionError(result) {
  const diagnostic = String(result.stderr || result.stdout || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').slice(-6000).trim();
  let help = 'Read-only prerequisite inspection failed';
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|host key verification failed/i.test(diagnostic)) help = 'SSH host-key verification failed. Review the host fingerprint in Terminal; existing trust was not changed';
  else if (/permission denied|authentication failed/i.test(diagnostic)) help = 'Background SSH authentication failed. Terminal login does not authenticate separate background connections. Unlock the SSH key in your agent or use interactive inspection';
  else if (/connection refused|timed out|could not resolve/i.test(diagnostic)) help = 'The background SSH connection could not reach the configured host';
  return new Error(help + ' (exit ' + result.code + ').' + (diagnostic ? '\n' + diagnostic : ''));
}
const preflight = `test "$(id -u)" = 0 || { echo 'Use a root SSH connection for managed provisioning.'; exit 1; }
. /etc/os-release
case "$ID:$VERSION_ID:$(dpkg --print-architecture)" in ubuntu:24.04:amd64|ubuntu:24.04:arm64|ubuntu:26.04:amd64|ubuntu:26.04:arm64) ;; *) echo 'Requires Ubuntu 24.04/26.04 amd64/arm64'; exit 1;; esac
command -v systemctl >/dev/null
if command -v cloud-init >/dev/null; then cloud-init status --wait; fi
test -z "$(dpkg --audit)"
test "$(df -Pk /var | awk 'NR==2 {print $4}')" -ge 2097152
`;
function bootstrap(manager) {
  if (!['portainer', 'komodo'].includes(manager)) throw new Error('Choose Portainer or Komodo.');
  // Both profiles use the official Docker packages. Only Portainer runs a rootless daemon.
  return [{ name: 'Prerequisites', source: preflight + `
test ! -f /root/.forge-provisioned || { echo 'Previously provisioned host: use its current management tools.'; exit 1; }
if [ ! -f ${root}/managed-host ]; then
if command -v docker >/dev/null || command -v nginx >/dev/null; then echo 'Existing Docker/Nginx installation. Automatic adoption is not supported.'; exit 1; fi
touch ${root}/managed-host
fi
` }, { name: 'Base packages', source: `
export DEBIAN_FRONTEND=noninteractive
apt-get -o DPkg::Lock::Timeout=300 -o APT::Update::Error-Mode=any update
apt-get -y -o DPkg::Lock::Timeout=300 -o Dpkg::Options::=--force-confold install ca-certificates curl gnupg nginx certbot python3-certbot-nginx uidmap dbus-user-session
install -d -m 0755 /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
. /etc/os-release
printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu %s stable\\n' "$(dpkg --print-architecture)" "$VERSION_CODENAME" > /etc/apt/sources.list.d/transformable-docker.list
apt-get -o DPkg::Lock::Timeout=300 -o APT::Update::Error-Mode=any update
apt-get -y -o DPkg::Lock::Timeout=300 -o Dpkg::Options::=--force-confold install docker-ce docker-ce-cli containerd.io docker-compose-plugin docker-ce-rootless-extras
systemctl enable --now nginx certbot.timer
nginx -t
` }, ...(manager === 'portainer' ? [{ name: 'Rootless Docker', source: `
systemctl disable --now docker.service docker.socket
id forge >/dev/null 2>&1 || useradd -m -s /bin/bash forge
loginctl enable-linger forge
uid=$(id -u forge)
systemctl start user@$uid.service
if [ ! -f /home/forge/.config/systemd/user/docker.service ]; then
runuser -u forge -- env XDG_RUNTIME_DIR=/run/user/$uid DOCKER_HOST=unix:///run/user/$uid/docker.sock dockerd-rootless-setuptool.sh install
fi
runuser -u forge -- env XDG_RUNTIME_DIR=/run/user/$uid systemctl --user enable --now docker
runuser -u forge -- env XDG_RUNTIME_DIR=/run/user/$uid DOCKER_HOST=unix:///run/user/$uid/docker.sock docker info >/dev/null
` }, { name: 'Portainer', source: `
uid=$(id -u forge)
docker_run() { runuser -u forge -- env XDG_RUNTIME_DIR=/run/user/$uid DOCKER_HOST=unix:///run/user/$uid/docker.sock docker "$@"; }
docker_run volume create portainer_data >/dev/null
if ! docker_run container inspect transformable-portainer >/dev/null 2>&1; then
docker_run run -d --name transformable-portainer --restart always -p 127.0.0.1:9443:9443 -v /run/user/$uid/docker.sock:/var/run/docker.sock -v portainer_data:/data portainer/portainer-ce:lts
fi
docker_run inspect --format '{{.State.Running}}' transformable-portainer | grep -qx true
` }] : [{ name: 'System Docker', source: 'systemctl enable --now docker\ndocker info >/dev/null' }]), { name: 'Verification', source: 'nginx -t\nsystemctl is-active --quiet nginx\n' }];
}
function dockerPrefix(manager) {
  return manager === 'portainer' ? 'uid=$(id -u forge)\nexport XDG_RUNTIME_DIR=/run/user/$uid DOCKER_HOST=unix:///run/user/$uid/docker.sock\ndocker_cmd() { runuser -u forge -- env XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" DOCKER_HOST="$DOCKER_HOST" docker "$@"; }\n' : 'docker_cmd() { docker "$@"; }\n';
}
function deployStages(app, spec, manager, remove = false) {
  const directory = `${root}/apps/${app.id}`;
  const compose = `${directory}/compose.yaml`, env = `${directory}/app.env`;
  const command = `docker_cmd compose --project-name ${quote(app.stack)} --env-file ${quote(env)} -f ${quote(compose)}`;
  const setup = dockerPrefix(manager) + `cd ${quote(directory)}\n`;
  if (remove) return [{ name: 'Remove stack (keep volumes)', source: setup + command + ' down\n' + (app.domain ? `rm -f /etc/nginx/sites-enabled/td-${app.id} /etc/nginx/sites-available/td-${app.id}\nnginx -t && systemctl reload nginx\n` : '') }];
  let source = `install -d -m 0755 ${quote(directory)}\n` + writeRemote(compose, spec.compose, manager === 'portainer' ? '640' : '600') + writeRemote(env, spec.env, manager === 'portainer' ? '640' : '600');
  if (manager === 'portainer') source += `chown -R root:forge ${quote(directory)}\n`;
  source += setup + command + ' config -q\n' + command + ' up -d --wait --wait-timeout 180\n';
  const stages = [{ name: 'Deploy Compose stack', source }];
  if (spec.domain) {
    const config = `server {\nlisten 80;\nserver_name ${spec.domain};\nlocation / {\nproxy_pass http://127.0.0.1:${spec.port};\nproxy_set_header Host $host;\nproxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\nproxy_set_header X-Forwarded-Proto $scheme;\nproxy_http_version 1.1;\nproxy_set_header Upgrade $http_upgrade;\nproxy_set_header Connection "upgrade";\n}\n}\n`;
    stages.push({ name: 'Proxy and HTTPS', source: `curl --fail --silent --max-time 15 http://127.0.0.1:${spec.port}/ >/dev/null\n` + writeRemote(`/etc/nginx/sites-available/td-${app.id}`, config, '644') + `ln -sf /etc/nginx/sites-available/td-${app.id} /etc/nginx/sites-enabled/td-${app.id}\nnginx -t\nsystemctl reload nginx\ncertbot --nginx --non-interactive --agree-tos --redirect -m ${quote(spec.email)} -d ${quote(spec.domain)}\ncurl --fail --silent --max-time 30 https://${spec.domain}/ >/dev/null\n` });
  }
  return stages;
}
function createManagedSSH({ directory, connection, encrypt, decrypt, approve, busy = () => false, executeSSH = setupSSH, inspectInteractive }) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, 'inventory.json');
  let state;
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; state = { version: 1, servers: {}, apps: {}, operations: [] }; }
  state.backupSpecs ||= {};
  state.setupConnections ||= {};
  const targets = new Map(), authentication = new WeakMap();
  const inFlight = new Set();
  if (state.version !== 1) throw new Error('Unsupported managed inventory version.');
  const save = () => {
    const fd = fs.openSync(file + '.tmp', 'w', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(state)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(file + '.tmp', file);
  };
  const scope = ref => JSON.stringify([ref.owner || '', ref.id]);
  const baseTarget = ref => { if (!ref || typeof ref.id !== 'string' || typeof ref.owner !== 'string') throw new Error('Select a server and owner.'); return connection(ref.id, ref.owner); };
  const fingerprint = profile => JSON.stringify([profile.host, profile.user, profile.port]);
  const target = ref => {
    const base = baseTarget(ref), saved = state.setupConnections[scope(ref)];
    if (!saved) return base;
    if (saved.connection !== fingerprint(base.profile)) throw new Error('SSH connection changed. Save the Apps login settings again.');
    let cached = targets.get(scope(ref));
    if (!cached || cached.base !== base.profile || cached.saved !== saved) {
      const auth = validateAuthentication(JSON.parse(decrypt(saved.encrypted)));
      cached = { base: base.profile, saved, profile: { ...base.profile, user: auth.user } };
      authentication.set(cached.profile, auth); targets.set(scope(ref), cached);
    }
    return { ...base, profile: cached.profile };
  };
  const locked = profile => state.operations.some(op => active.has(op.status) && op.host === profile.host.toLowerCase() && op.port === Number(profile.port || 22));
  async function remote(profile, command, input) {
    const result = await executeSSH(profile, command, { input, authentication: authentication.get(profile), signal: AbortSignal.timeout(40000), limit: 128 * 1024 });
    if (result.authenticationFailed) throw Object.assign(new Error('Apps SSH or sudo authentication failed. Update the Apps login settings before retrying.'), { code: 'SETUP_AUTH_FAILED' });
    if (result.code !== 0) throw new Error('SSH request failed. Check the connection and inspect the operation before retrying.');
    return result.stdout;
  }
  async function start(ref, kind, stages, details, appId, secretValues = [], prepare) {
    const { profile } = target(ref);
    if (locked(profile) || busy(profile) || inFlight.has(scope(ref))) throw new Error('This host has an active operation. Refresh its status first.');
    inFlight.add(scope(ref));
    try {
      if (!await approve(`SSH target: ${profile.user || '(SSH default)'}@${profile.host}:${profile.port || 22}\n\n${details}`)) throw new Error('Operation canceled.');
      if (target(ref).profile !== profile || busy(profile)) throw new Error('The connection changed or became busy. Review again.');
      const id = randomUUID();
      const source = runner(id, stages);
      const op = { id, ref, kind, appId, host: profile.host.toLowerCase(), port: Number(profile.port || 22), connection: JSON.stringify([profile.host, profile.user, profile.port]), status: 'submitted', phase: 'Submitting', createdAt: Date.now(), version: 1, hash: createHash('sha256').update(source).digest('hex'), encryptedSecrets: encrypt(JSON.stringify(secretValues.filter(Boolean))), encryptedRedactions: encrypt(JSON.stringify(stages.map(s => s.source))) };
      state.operations.unshift(op); prepare?.(op); save();
      const dir = `${root}/runs/${id}`;
      const unit = `transformable-desktop-${id}.service`;
      const unitSource = `[Unit]\nDescription=Transformable Desktop operation\nAfter=network-online.target\nWants=network-online.target\n[Service]\nType=oneshot\nEnvironmentFile=-${dir}/connection.env\nExecStart=/bin/bash ${dir}/run.sh\nStandardOutput=append:${dir}/output.log\nStandardError=append:${dir}/output.log\n[Install]\nWantedBy=multi-user.target\n`;
      try {
        await remote(profile, 'bash -s', `set -euo pipefail\numask 077\ntest "$(id -u)" = 0\ninstall -d -m 0711 ${root}\ninstall -d -m 0700 ${root}/runs ${dir}\ninstall -d -m 0755 ${root}/apps\n` + `echo "TD_SSH_PORT=$(printf '%s' "\${SSH_CONNECTION:-}" | awk '{print $4}')" > ${dir}/connection.env\n` + writeRemote(`${dir}/run.sh`, source, '700') + writeRemote(`/etc/systemd/system/${unit}`, unitSource, '600') + `systemctl daemon-reload\nsystemctl enable ${unit}\nsystemctl start --no-block ${unit}\n`);
        op.status = 'running';
      } catch (error) { op.status = error.code === 'SETUP_AUTH_FAILED' ? 'failed' : 'reconnecting'; if (error.code === 'SETUP_AUTH_FAILED') { save(); throw error; } }
      save(); return { id };
    } finally { inFlight.delete(scope(ref)); }
  }
  return {
    hasActive: (profile) => locked(profile),
    async saveConnection({ ref, ...input }) {
      const { profile } = baseTarget(ref);
      const auth = validateAuthentication(input);
      const previous = state.setupConnections[scope(ref)];
      const before = previous && previous.connection === fingerprint(profile) ? JSON.parse(decrypt(previous.encrypted)) : null;
      const sameIdentity = before && before.user === auth.user;
      if ((locked(profile) && !sameIdentity) || busy(profile) || inFlight.has(scope(ref))) throw new Error('Finish active host operations before changing the Apps login identity. Passwords for the same saved login can be updated to reconnect.');
      state.setupConnections[scope(ref)] = { connection: fingerprint(profile), encrypted: encrypt(JSON.stringify(auth)) };
      try { save(); } catch (error) { if (previous) state.setupConnections[scope(ref)] = previous; else delete state.setupConnections[scope(ref)]; throw error; }
      targets.delete(scope(ref));
      return { user: auth.user, method: auth.method, keyPath: auth.keyPath || '', saved: true };
    },
    async inspect(ref) {
      const { profile } = target(ref);
      let result;
      try { result = await executeSSH(profile, 'bash -s', { input: inspectionScript, authentication: authentication.get(profile), signal: AbortSignal.timeout(40000), limit: 128 * 1024 }); }
      catch (error) { throw new Error(error.name === 'TimeoutError' || error.name === 'AbortError' ? 'SSH inspection timed out. Check the host connection in Terminal.' : 'Could not start SSH inspection: ' + error.message); }
      if (result.code !== 0) {
        if (!authentication.has(profile) && result.code === 255 && /permission denied|authentication failed/i.test(result.stderr || '') && inspectInteractive) return inspectInteractive(ref, inspectionScript);
        throw inspectionError(result);
      }
      return { output: result.stdout + (result.stderr ? '\n' + result.stderr : '') };
    },
    async provision({ ref, manager, managerDomain, managerEmail, managerPassword, services = {} }) {
      if (services.sshHardening && authentication.get(target(ref).profile)?.method === 'password') throw new Error('Save and verify SSH key or agent login before disabling password SSH.');
      const existing = state.servers[scope(ref)];
      if (existing && existing.manager !== manager) throw new Error('Automatic container-manager conversion is not supported.');
      const servicesPlan = optionalServiceStages(services, target(ref).profile.port);
      const baseline = bootstrap(manager);
      const stages = [baseline[0], ...servicesPlan.preflightStages, ...baseline.slice(1), ...servicesPlan.stages];
      const host = domain(managerDomain);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(managerEmail || '')) throw new Error('Enter an ACME email.');
      if (typeof managerPassword !== 'string' || managerPassword.length < 12 || managerPassword.length > 256 || /[\r\n\0]/.test(managerPassword)) throw new Error('Manager password requires 12–256 characters without line breaks.');
      if (manager === 'komodo') {
        const compose = `services:
  mongo:
    image: mongo:7
    restart: unless-stopped
    volumes: [mongo-data:/data/db]
    environment:
      MONGO_INITDB_ROOT_USERNAME: admin
      MONGO_INITDB_ROOT_PASSWORD: \${DATABASE_PASSWORD}
  core:
    image: ghcr.io/moghtech/komodo-core:2
    restart: unless-stopped
    depends_on: [mongo]
    ports: ["127.0.0.1:9120:9120"]
    env_file: ./app.env
    environment:
      KOMODO_DATABASE_ADDRESS: mongo:27017
    volumes: [keys:/config/keys, backups:/backups]
  periphery:
    image: ghcr.io/moghtech/komodo-periphery:2
    restart: unless-stopped
    env_file: ./app.env
    volumes: [keys:/config/keys, /var/run/docker.sock:/var/run/docker.sock, /proc:/proc, /etc/komodo:/etc/komodo]
volumes:
  mongo-data:
  keys:
  backups:
`;
        const escaped = JSON.stringify(managerPassword).replaceAll('$', '$$');
        const env = `DATABASE_PASSWORD=${escaped}\nKOMODO_DATABASE_USERNAME=admin\nKOMODO_DATABASE_PASSWORD=${escaped}\nKOMODO_HOST=https://${host}\nKOMODO_LOCAL_AUTH=true\nKOMODO_INIT_ADMIN_USERNAME=admin\nKOMODO_INIT_ADMIN_PASSWORD=${escaped}\nKOMODO_FIRST_SERVER_NAME=Transformable\nKOMODO_PERIPHERY_PUBLIC_KEY=file:/config/keys/periphery.pub\nPERIPHERY_CORE_ADDRESS=ws://core:9120\nPERIPHERY_CONNECT_AS=Transformable\nPERIPHERY_CORE_PUBLIC_KEYS=file:/config/keys/core.pub\nPERIPHERY_ROOT_DIRECTORY=/etc/komodo\n`;
        stages.splice(stages.length - 1, 0, ...deployStages({ id: 'manager-komodo', stack: 'td-komodo' }, { compose, env, domain: '', port: null }, 'komodo'));
      } else {
        stages.splice(stages.length - 1, 0, { name: 'Initialize Portainer admin', source: writeRemote(`${root}/portainer-admin.json`, JSON.stringify({ Username: 'admin', Password: managerPassword })) + `\nfor i in $(seq 1 30); do if curl -ksf https://127.0.0.1:9443/api/status >/dev/null; then break; fi; sleep 2; done\nif ! curl -ksf -H 'Content-Type: application/json' --data-binary @${root}/portainer-admin.json https://127.0.0.1:9443/api/auth >/dev/null; then\ncurl -ksf -H 'Content-Type: application/json' --data-binary @${root}/portainer-admin.json https://127.0.0.1:9443/api/users/admin/init >/dev/null\ncurl -ksf -H 'Content-Type: application/json' --data-binary @${root}/portainer-admin.json https://127.0.0.1:9443/api/auth >/dev/null\nfi\nrm -f ${root}/portainer-admin.json\n` });
      }
      const proxy = `server { listen 80; server_name ${host}; location / { proxy_pass ${manager === 'portainer' ? 'https://127.0.0.1:9443' : 'http://127.0.0.1:9120'}; proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto $scheme; proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade"; } }\n`;
      stages.push({ name: 'Manager HTTPS', source: writeRemote('/etc/nginx/sites-available/td-manager', proxy, '644') + `ln -sf /etc/nginx/sites-available/td-manager /etc/nginx/sites-enabled/td-manager\nnginx -t\nsystemctl reload nginx\ncertbot --nginx --non-interactive --agree-tos --redirect -m ${quote(managerEmail)} -d ${quote(host)}\ncurl --fail --silent --max-time 30 https://${host}/ >/dev/null\n` });
      const result = await start(ref, 'provision', stages, `Provision Ubuntu with Nginx, certificate renewal, Docker and ${manager} at ${host}?\n\nUse a clean host. Existing SSH keys and firewall rules are preserved. The manager receives HTTPS through Nginx. Point its DNS records to this host first.\n\nOptional host stages: ${servicesPlan.stages.map(stage => stage.name).join(', ')}`, null, [managerPassword, servicesPlan.options.databasePassword], op => {
        state.servers[scope(ref)] = { ref, manager, managerDomain: host, operationId: op.id, services: Object.fromEntries(Object.entries(servicesPlan.options).filter(([key]) => !/password/i.test(key))) };
      });
      return result;
    },
    async list({ ref }) {
      const { profile } = baseTarget(ref), saved = state.setupConnections[scope(ref)];
      const auth = saved && saved.connection === fingerprint(profile) ? JSON.parse(decrypt(saved.encrypted)) : null;
      return { login: auth ? { user: auth.user, method: auth.method, keyPath: auth.keyPath || '', saved: true } : { user: profile.user || 'ubuntu', method: 'agent', keyPath: '', saved: false }, server: state.servers[scope(ref)] || null, apps: Object.values(state.apps).filter(a => scope(a.ref) === scope(ref)).map(({ encryptedSpec, pendingSpec, ...app }) => app), operations: state.operations.filter(o => scope(o.ref) === scope(ref)).map(({ encryptedRedactions, encryptedSecrets, connection, ...op }) => op) };
    },
    async install({ ref, ...input }) {
      const spec = appSpec(input), server = state.servers[scope(ref)];
      if (!server || !state.operations.some(o => o.id === server.operationId && o.status === 'succeeded')) throw new Error('Complete provisioning and refresh its successful result first.');
      if (Object.values(state.apps).some(a => scope(a.ref) === scope(ref) && a.status !== 'removed' && (a.name === spec.name || (spec.domain && a.domain === spec.domain) || (spec.port && a.port === spec.port)))) throw new Error('An app already reserves that name, domain, or proxy port.');
      if (spec.domain && spec.domain === server.managerDomain) throw new Error('The manager already uses this domain.');
      const id = randomUUID(), app = { id, ref, name: spec.name, domain: spec.domain, port: spec.port, stack: 'td-' + id, status: 'installing', encryptedSpec: encrypt(JSON.stringify(spec)) };
      const result = await start(ref, 'install', deployStages(app, spec, server.manager), `Install ${spec.name}?\n\nCompose definitions can execute privileged containers and mount host files. Only install definitions you trust.\n\n${spec.domain ? 'HTTPS domain: ' + spec.domain + '\nProxy target: localhost:' + spec.port : 'No public proxy requested.'}\n\n${spec.compose}`, id, [], op => { app.operationId = op.id; state.apps[id] = app; });
      return result;
    },
    async refresh({ ref }) {
      target(ref);
      for (const op of state.operations.filter(op => scope(op.ref) === scope(ref) && active.has(op.status))) await this.status({ ref, operationId: op.id });
      return this.list({ ref });
    },
    async services({ ref, services }) {
      if (services.sshHardening && authentication.get(target(ref).profile)?.method === 'password') throw new Error('Save and verify SSH key or agent login before disabling password SSH.');
      const server = state.servers[scope(ref)];
      if (!server) throw new Error('Provision this host first.');
      const plan = optionalServiceStages(services, target(ref).profile.port);
      const result = await start(ref, 'host-services', [{ name: 'Preflight', source: preflight }, ...plan.preflightStages, ...plan.stages], 'Apply optional host services?\n\n' + plan.stages.map(stage => stage.name).join('\n'), null, [plan.options.databasePassword]);
      server.services = Object.fromEntries(Object.entries(plan.options).filter(([key]) => !/password/i.test(key))); save(); return result;
    },
    async serviceAction({ ref, service, action }) {
      if (!/^(nginx|mysql|redis-server|memcached|mongod|supervisor|fail2ban|docker|php8\.[345]-fpm)$/.test(service) || !['status','start','stop','restart','reload','enable','disable'].includes(action)) throw new Error('Invalid service action.');
      if (action === 'status') return { output: await remote(target(ref).profile, `systemctl status --no-pager --lines=30 ${service} 2>&1 || true`) };
      return start(ref, 'service-' + action, [{ name: service + ': ' + action, source: `systemctl ${action} ${service}\nsystemctl status --no-pager --lines=10 ${service} || true\n` }], `${action} ${service}? This can interrupt dependent applications.`, null);
    },
    async health({ ref }) {
      const server = state.servers[scope(ref)];
      if (!server) throw new Error('Provision this host first.');
      const prefix = dockerPrefix(server.manager);
      const source = prefix + `set +e
versions=$(docker_cmd version --format '{{.Client.Version}}|{{.Server.Version}}' 2>/dev/null)
version_status=$?
if [ "$version_status" -eq 0 ]; then
  client=$(printf '%s' "$versions" | cut -d'|' -f1)
  daemon=$(printf '%s' "$versions" | cut -d'|' -f2)
  printf 'CLIENT\\t%s\\nDAEMON\\t%s\\n' "$client" "$daemon"
  docker_cmd ps --all --format '{{.Names}}\\t{{.Image}}\\t{{.State}}\\t{{.Status}}' 2>/dev/null | while IFS="$(printf '\\t')" read -r name image state status; do printf 'CONTAINER\\t%s\\t%s\\t%s\\t%s\\n' "$name" "$image" "$state" "$status"; done
else
  echo 'DOCKER_UNAVAILABLE'
fi
`;
      const output = await remote(target(ref).profile, 'bash -s', source);
      const result = { manager: server.manager, clientVersion: '', daemonVersion: '', daemonHealthy: false, containers: [] };
      for (const line of output.split('\n')) {
        const [kind, ...parts] = line.split('\t');
        if (kind === 'CLIENT') result.clientVersion = parts.join('\t');
        else if (kind === 'DAEMON') { result.daemonVersion = parts.join('\t'); result.daemonHealthy = Boolean(result.daemonVersion); }
        else if (kind === 'CONTAINER' && parts.length >= 4) result.containers.push({ name: parts[0], image: parts[1], state: parts[2], status: parts.slice(3).join('\t') });
      }
      return result;
    },
    async deployPublicKey({ ref, user }) {
      if (typeof user !== 'string' || !/^[a-z_][a-z0-9_-]{0,30}$/.test(user)) throw new Error('Invalid application user.');
      return { output: await remote(target(ref).profile, `cat /home/${user}/.ssh/id_ed25519.pub`) };
    },
    async appRead({ ref, appId, action }) {
      const app = state.apps[appId];
      if (!app || scope(app.ref) !== scope(ref) || !['status','logs'].includes(action)) throw new Error('Invalid application inspection.');
      const dir = `${root}/apps/${app.id}`;
      const source = dockerPrefix(state.servers[scope(ref)].manager) + `docker_cmd compose --project-name ${quote(app.stack)} --env-file ${quote(dir+'/app.env')} -f ${quote(dir+'/compose.yaml')} ` + (action === 'logs' ? 'logs --no-color --tail=100' : 'ps --all') + '\n';
      let output = await remote(target(ref).profile, 'bash -s', source);
      const spec = JSON.parse(decrypt(app.encryptedSpec));
      for (const line of spec.env.split('\n')) { const value = line.match(/^[A-Za-z_][A-Za-z0-9_]*=(.+)$/)?.[1]; if (value) { output = output.split(value).join('[REDACTED]'); if (value.startsWith("'") && value.endsWith("'")) output = output.split(value.slice(1,-1)).join('[REDACTED]'); try { output = output.split(JSON.parse(value)).join('[REDACTED]'); } catch {} } }
      return { output };
    },
    async appConfig({ ref, appId }) {
      const app = state.apps[appId];
      if (!app || scope(app.ref) !== scope(ref)) throw new Error('Application unavailable.');
      const spec = JSON.parse(decrypt(app.encryptedSpec));
      return { name: spec.name, domain: spec.domain, port: spec.port || '', email: spec.email, compose: '', env: '' };
    },
    async configure({ ref, appId, ...input }) {
      const app = state.apps[appId];
      if (!app || scope(app.ref) !== scope(ref) || app.status === 'removed') throw new Error('Application unavailable.');
      const previous = JSON.parse(decrypt(app.encryptedSpec));
      const spec = appSpec({ ...previous, ...input, name: app.name, compose: input.compose || previous.compose, env: input.env || previous.env });
      if (spec.domain !== previous.domain) throw new Error('Changing an existing public domain requires a new app.');
      const result = await start(ref, 'configure', deployStages(app, spec, state.servers[scope(ref)].manager), 'Apply new application configuration? Blank Compose and environment fields retain their saved values.', app.id, [], op => { app.pendingSpec = encrypt(JSON.stringify(spec)); app.operationId = op.id; });
      return result;
    },
    async appAction({ ref, appId, action, backupId }) {
      const app = state.apps[appId];
      if (!app || scope(app.ref) !== scope(ref) || app.status === 'removed' || !['redeploy','remove','start','stop','restart','update','backup','restore'].includes(action)) throw new Error('Invalid app action.');
      const spec = JSON.parse(decrypt(app.encryptedSpec));
      const manager = state.servers[scope(ref)].manager;
      if (action === 'restore' && !app.backups?.some(backup => backup.id === backupId && backup.status === 'ready')) throw new Error('Select a completed backup from this app.');
      if (action === 'backup') backupId = randomUUID();
      let stages = ['redeploy','remove'].includes(action) ? deployStages(app, spec, manager, action === 'remove') : lifecycleStages(app, manager, action, backupId);
      if (action === 'restore') {
        const saved = state.backupSpecs[backupId];
        if (!saved) throw new Error('This backup has no saved configuration.');
        stages = [...stages, ...deployStages(app, JSON.parse(decrypt(saved)), manager)];
      }
      const detail = action === 'remove' ? 'Named volumes and bind-mounted data are retained.' : action === 'restore' ? 'This overwrites the current named-volume data with the selected backup. Back up current data first.' : action === 'backup' ? 'Stops this stack during backup, then restarts it. Shared, external, and bind-mounted data require a separate backup.' : action === 'update' ? 'Pulls current images for the saved tags and recreates the stack. Database migrations cannot be rolled back automatically.' : 'Uses the saved deployment definition and environment.';
      const result = await start(ref, action, stages, `${action} ${app.name}?\n\n${detail}`, app.id, [], op => {
        op.backupId = backupId;
        if (action === 'backup') {
          state.backupSpecs[backupId] = app.encryptedSpec;
          app.backups ||= []; app.backups.unshift({ id: backupId, operationId: op.id, createdAt: Date.now(), status: 'pending', path: `${root}/apps/${app.id}/backups/${backupId}` });
        }
        app.operationId = op.id;
      });
      return result;
    },
    async retry({ ref, operationId }) {
      const op = state.operations.find(o => o.id === operationId && scope(o.ref) === scope(ref));
      if (!op || !['failed', 'blocked', 'canceled', 'interrupted'].includes(op.status)) throw new Error('Refresh a terminal operation result before retrying. Unknown work cannot be retried.');
      if (op.kind === 'backup') throw new Error('Create a new backup instead of retrying an incomplete snapshot.');
      const { profile } = target(ref);
      if (op.connection !== JSON.stringify([profile.host, profile.user, profile.port]) || locked(profile) || busy(profile)) throw new Error('Connection changed or host busy.');
      if (!await approve('Retry the incomplete stages of this operation? Completed checkpoints are retained. Inspect remote state before retrying a failed stage.' + (op.kind === 'restore' ? '\n\nThis will overwrite the current named-volume data again.' : ''))) throw new Error('Operation canceled.');
      if (target(ref).profile !== profile) throw new Error('Connection changed.');
      const unit = 'transformable-desktop-' + op.id + '.service';
      const status = await remote(profile, `systemctl is-active ${unit} || true`);
      if (['active', 'activating', 'deactivating'].includes(status.trim())) throw new Error('The remote operation is still active.');
      // Record the uncertain submission before making any remote change.
      op.status = 'reconnecting'; save();
      try {
        await remote(profile, `rm -f ${root}/runs/${op.id}/status ${root}/runs/${op.id}/cancel; systemctl enable ${unit} && systemctl start --no-block ${unit}`);
        op.status = 'running'; save();
      } catch { /* Reconcile; never submit automatically after a lost response. */ }
      return { id: op.id };
    },
    async status({ ref, operationId, cancel = false }) {
      const op = state.operations.find(o => o.id === operationId && scope(o.ref) === scope(ref));
      if (!op) throw new Error('Operation unavailable.');
      const { profile } = target(ref);
      if (op.connection !== JSON.stringify([profile.host, profile.user, profile.port])) throw new Error('Connection changed. Restore the original SSH profile to inspect this operation.');
      const dir = `${root}/runs/${op.id}`;
      if (cancel) { await remote(profile, `test -d ${dir} && touch ${dir}/cancel`); op.status = 'cancel_requested'; save(); }
      let result;
      try { result = await remote(profile, `status=$(cat ${dir}/status 2>/dev/null || echo unknown)
if [ "$status" = running ]; then
unit_state=$(systemctl show --property=ActiveState --value transformable-desktop-${op.id}.service 2>/dev/null || true)
case "$unit_state" in failed|inactive) status=interrupted;; esac
fi
printf '%s\n' "$status"
cat ${dir}/phase 2>/dev/null || echo Waiting
tail -c 60000 ${dir}/output.log 2>/dev/null || true`); }
      catch (error) { if (error.code === 'SETUP_AUTH_FAILED') throw error; return { status: op.status, phase: 'Waiting for SSH reconnection', output: '' }; }
      const [status, phase, ...lines] = result.split('\n');
      if (['running', 'succeeded', 'failed', 'blocked', 'canceled', 'interrupted'].includes(status)) op.status = status === 'running' && op.status === 'cancel_requested' ? 'cancel_requested' : status;
      op.phase = phase;
      const app = state.apps[op.appId];
      if (app && app.operationId === op.id && op.kind !== 'backup' && ['failed', 'blocked', 'canceled', 'interrupted'].includes(op.status)) app.status = op.status;
      if (app && ['failed','blocked','canceled','interrupted'].includes(op.status)) { const backup = app.backups?.find(item => item.operationId === op.id); if (backup) backup.status = op.status; }
      if (app && op.status === 'succeeded') {
        const backup = app.backups?.find(item => item.operationId === op.id); if (backup) backup.status = 'ready';
        if (app.operationId === op.id) {
          if (op.kind !== 'backup') app.status = op.kind === 'remove' ? 'removed' : op.kind === 'stop' ? 'stopped' : 'ready';
          if (op.kind === 'restore' && state.backupSpecs[op.backupId]) app.encryptedSpec = state.backupSpecs[op.backupId];
          if (op.kind === 'configure' && app.pendingSpec) { app.encryptedSpec = app.pendingSpec; delete app.pendingSpec; }
          const applied = JSON.parse(decrypt(app.encryptedSpec)); app.domain = applied.domain; app.port = applied.port;
        }
      }
      if (['succeeded', 'failed', 'blocked', 'canceled', 'interrupted'].includes(op.status)) await remote(profile, `systemctl disable transformable-desktop-${op.id}.service`).catch(() => {});
      save();
      let output = lines.join('\n');
      // Environment values and credential assignments never leave main in operation output.
      for (const secret of JSON.parse(op.encryptedSecrets ? decrypt(op.encryptedSecrets) : '[]')) output = output.split(secret).join('[REDACTED]');
      const sources = JSON.parse(decrypt(op.encryptedRedactions));
      for (const source of sources) for (const match of source.matchAll(/printf %s '([^']+)' \| base64 -d/g)) {
        const contents = Buffer.from(match[1], 'base64').toString();
        output = output.split(match[1]).join('[REDACTED]');
        try { for (const value of Object.values(JSON.parse(contents))) if (typeof value === 'string' && value) output = output.split(value).join('[REDACTED]'); } catch {}
        for (const line of contents.split('\n')) { const value = line.match(/^[A-Za-z_][A-Za-z0-9_]*=(.+)$/)?.[1]; if (value) { output = output.split(value).join('[REDACTED]'); try { const decoded = JSON.parse(value); if (typeof decoded === 'string' && decoded) output = output.split(decoded.replaceAll('$$', '$')).join('[REDACTED]'); } catch {} } }
      }
      return { status: op.status, phase, output };
    }
  };
}
module.exports = { createManagedSSH, appSpec, bootstrap, runner, deployStages, domain, inspectionScript, inspectionError };
