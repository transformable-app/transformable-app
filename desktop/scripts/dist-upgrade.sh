#!/bin/sh
# Upgrade Ubuntu to the next available release with interactive prompts.
# Uses the server's configured release channel (LTS or normal), one release at a time.
# Verify a backup and allow maintenance time before running. Watch the SSH terminal
# for package changes, configuration questions, and the final reboot prompt.
set -eu
export LC_ALL=C

. /etc/os-release
[ "$ID" = ubuntu ] || { echo 'Ubuntu is required for this release upgrade.' >&2; exit 20; }
previous_version=$VERSION_ID

check_reboot() {
  if [ -e /run/reboot-required ] || [ -e /run/reboot-required.pkgs ]; then
    echo 'Reboot required. Reboot this server, then run dist-upgrade.sh again.' >&2
    exit 10
  fi
}

check_packages() {
  audit=$(dpkg --audit)
  [ -z "$audit" ] || { printf '%s\n' "$audit" >&2; exit 20; }
  held=$(apt-mark showhold)
  if [ -n "$held" ]; then
    printf 'Resolve held packages before upgrading:\n%s\n' "$held" >&2
    exit 20
  fi
}

as_admin() {
  if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo "$@"; fi
}

check_packages
# The release upgrader also checks the space required for its actual package plan.
for target in / /var /boot; do
  minimum=5242880
  [ "$target" != /boot ] || minimum=262144
  available=$(df -Pk "$target" | awk 'NR == 2 {print $4}')
  if [ "${available:-0}" -lt "$minimum" ]; then
    echo "Insufficient free space on $target (need at least $minimum KiB)." >&2
    exit 20
  fi
done

# Package changes start below this line.
printf 'Current release: Ubuntu %s\n' "$previous_version"
echo 'Refreshing package indexes...'
as_admin /usr/bin/apt-get -o DPkg::Lock::Timeout=30 -o APT::Update::Error-Mode=any update

# Finish current-release package updates even when a reboot is already pending.
echo 'Updating the current release. Review the proposed package changes in this terminal.'
as_admin /usr/bin/apt-get -o DPkg::Lock::Timeout=30 \
  -o APT::Get::Always-Include-Phased-Updates=true dist-upgrade
as_admin /usr/bin/apt-get check
check_packages
# Ubuntu release changes still require the pending reboot to be completed first.
check_reboot

if ! command -v do-release-upgrade >/dev/null 2>&1; then
  echo 'Installing the Ubuntu release upgrader...'
  as_admin /usr/bin/apt-get -o DPkg::Lock::Timeout=30 install ubuntu-release-upgrader-core
fi

echo 'Checking the next release offered by the configured release channel...'
if ! as_admin /usr/bin/do-release-upgrade --check-dist-upgrade-only; then
  echo 'No release upgrade was started. Review the availability check above.' >&2
  exit 20
fi

# Installing the release upgrader may itself change package and reboot state.
check_packages
check_reboot
echo 'Starting the release upgrade. Stay in this terminal and answer the upgrade prompts.'
# Let Ubuntu select a supported upgrade path. Do not force development releases,
# rewrite repository codenames, or automatically accept configuration/reboot prompts.
as_admin /usr/bin/do-release-upgrade --frontend=DistUpgradeViewText

. /etc/os-release
if [ "$VERSION_ID" = "$previous_version" ]; then
  echo 'The Ubuntu release did not change. Review the upgrader output before trying again.' >&2
  exit 20
fi
check_packages
printf 'Ubuntu %s installed. Reboot is required to finish the release upgrade.\n' "$VERSION_ID"
exit 10
