const root = '/var/lib/transformable-desktop';
const q = value => "'" + String(value).replaceAll("'", "'\\''") + "'";
function lifecycleStages(app, manager, action, backupId) {
  const dir = `${root}/apps/${app.id}`;
  const prefix = manager === 'portainer' ? 'uid=$(id -u forge)\nexport XDG_RUNTIME_DIR=/run/user/$uid DOCKER_HOST=unix:///run/user/$uid/docker.sock\ndocker_cmd() { runuser -u forge -- env XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" DOCKER_HOST="$DOCKER_HOST" docker "$@"; }\n' : 'docker_cmd() { docker "$@"; }\n';
  const compose = `docker_cmd compose --project-name ${q(app.stack)} --env-file ${q(dir+'/app.env')} -f ${q(dir+'/compose.yaml')}`;
  const setup = prefix + `cd ${q(dir)}\n`;
  if (['start','stop','restart','update'].includes(action)) return [{ name: action + ' application', source: setup + (action === 'update' ? compose+' pull\n'+compose+' up -d --wait --wait-timeout 180\n' : action === 'start' ? compose+' up -d --wait --wait-timeout 180\n' : compose+' '+action+'\n') }];
  if (!['backup','restore'].includes(action) || !/^[0-9a-f-]{36}$/.test(backupId || '')) throw new Error('Invalid backup action.');
  const backupDir = `${dir}/backups/${backupId}`;
  const checks = `${compose} config --format json > config-check.json
python3 - <<'PY'
import json
config=json.load(open('config-check.json'))
for service in config.get('services',{}).values():
 for volume in service.get('volumes',[]):
  if isinstance(volume,dict) and volume.get('type') == 'bind':
   raise SystemExit('Bind mounts need an explicit Files backup. This operation supports owned named volumes only.')
for volume in config.get('volumes',{}).values():
 if volume.get('external'): raise SystemExit('External/shared volumes require a separate backup policy.')
PY
rm config-check.json
volumes=$(docker_cmd volume ls --filter label=com.docker.compose.project=${app.stack} --format '{{.Name}}')
`;
  let source = setup + checks + `if ${compose} ps --status running -q | grep -q .; then was_running=1; else was_running=0; fi\n`;
  if (action === 'backup') {
    source += `mkdir -p ${q(backupDir)}
chmod 711 ${q(dir+'/backups')}
chmod 700 ${q(backupDir)}
` + (manager === 'portainer' ? `chown forge:forge ${q(backupDir)}\n` : '') + `${compose} stop
trap 'if [ "$was_running" = 1 ]; then ${compose} start; fi' EXIT
for volume in $volumes; do
case "$volume" in *[!a-zA-Z0-9_.-]*) exit 1;; esac
if [ ! -f ${q(backupDir)}/"$volume.tar.gz" ]; then
docker_cmd run --rm --network none -v "$volume:/data:ro" -v ${q(backupDir)}:/backup alpine:3 tar czf "/backup/$volume.tar.gz.tmp" -C /data .
mv ${q(backupDir)}/"$volume.tar.gz.tmp" ${q(backupDir)}/"$volume.tar.gz"
fi
done
cp -p ${q(dir+'/compose.yaml')} ${q(dir+'/app.env')} ${q(backupDir)}/\nprintf '%s\\n' "$volumes" > ${q(backupDir)}/volumes
cd ${q(backupDir)}
if [ -n "$volumes" ]; then sha256sum compose.yaml app.env *.tar.gz > SHA256SUMS; else sha256sum compose.yaml app.env > SHA256SUMS; fi
printf 'Backup complete: %s\\n' ${q(backupDir)}
if [ "$was_running" = 1 ]; then ${compose} start; fi
trap - EXIT
`;
  } else {
    source += `test -f ${q(backupDir)}/volumes
cd ${q(backupDir)}
if [ -s SHA256SUMS ]; then sha256sum -c SHA256SUMS; fi
# Compare volume ownership before any data changes.
printf '%s\\n' "$volumes" | sort > current-volumes
sort volumes > saved-volumes
cmp current-volumes saved-volumes
${compose} stop
trap 'if [ "$was_running" = 1 ]; then ${compose} start; fi' EXIT
for volume in $volumes; do
case "$volume" in *[!a-zA-Z0-9_.-]*) exit 1;; esac
docker_cmd run --rm --network none -v "$volume:/data" -v ${q(backupDir)}:/backup:ro alpine:3 sh -ec 'find /data -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +; tar xzf "/backup/$1.tar.gz" -C /data' sh "$volume"
done
if [ "$was_running" = 1 ]; then ${compose} start; fi
trap - EXIT
${compose} ps
`;
  }
  return [{ name: action === 'backup' ? 'Consistent named-volume backup' : 'Restore named-volume backup', source }];
}
module.exports = { lifecycleStages };
