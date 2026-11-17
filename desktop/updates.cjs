const { stripVTControlCharacters } = require('node:util');
const { ssh } = require('./transport.cjs');

const preflight = `
set -eu
. /etc/os-release
[ "$ID" = ubuntu ] || { echo 'Ubuntu required'; exit 20; }
case "$VERSION_ID" in 22.04|24.04|26.04) ;; *) echo 'Unsupported Ubuntu release'; exit 20;; esac
[ ! -e /run/reboot-required ] || { echo 'Reboot required before updates'; exit 20; }
[ -z "$(dpkg --audit)" ] || { echo 'Package database needs attention'; exit 20; }
for target in / /var /boot; do
  available=$(df -Pk "$target" | awk 'NR==2 {print $4}')
  [ "\${available:-0}" -ge 262144 ] || { echo "Insufficient disk space on $target"; exit 20; }
done
if [ "$(id -u)" -ne 0 ] && ! command -v sudo >/dev/null; then
  echo 'sudo is required for upgrades'; exit 20
fi
echo "Ubuntu $VERSION_ID ready"
`;

const recipe = preflight + `
as_admin() {
  if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo "$@"; fi
}
echo '@phase Refreshing indexes'
as_admin /usr/bin/apt-get -o DPkg::Lock::Timeout=30 -o APT::Update::Error-Mode=any update
echo '@phase Checking proposed changes'
as_admin /usr/bin/apt-get -s upgrade
echo '@phase Installing'
as_admin /usr/bin/apt-get -y -o DPkg::Lock::Timeout=30 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold upgrade
echo 'Checking proposed full upgrade changes'
as_admin /usr/bin/apt -s full-upgrade
echo 'Installing full upgrades'
as_admin /usr/bin/apt -y -o DPkg::Lock::Timeout=30 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold full-upgrade
echo '@phase Verifying'
audit=$(dpkg --audit)
[ -z "$audit" ] || { printf '%s\\n' "$audit"; exit 21; }
apt list --upgradable
[ ! -e /run/reboot-required ] || exit 10
`;

function probe(profile) {
  return ssh(profile, 'sh -s', { input: preflight });
}

async function execute(start, update) {
  let pending = '', diagnostics = '';
  const completion = start(recipe, chunk => {
    chunk = stripVTControlCharacters(chunk);
    update({ log: chunk });
    diagnostics = (diagnostics + chunk).slice(-4096);
    const lines = (pending + chunk).split('\n');
    pending = lines.pop().slice(-4096);
    for (const line of lines) {
      if (line.startsWith('@phase ')) update({ phase: line.slice(7).trimEnd() });
    }
  });
  const { exitCode, disconnected } = await completion;
  if (disconnected) return 'Outcome unknown';
  return exitCode === 0 ? 'Succeeded' : exitCode === 10 ? 'Reboot required'
    : exitCode === 20 || /Could not get lock|Unable to acquire/.test(diagnostics) ? 'Blocked'
    : 'Failed';
}

module.exports = { preflight, recipe, probe, execute };
