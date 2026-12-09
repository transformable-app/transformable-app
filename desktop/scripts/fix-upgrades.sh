#!/bin/sh
# Repair interrupted Ubuntu package operations and apply routine and full upgrades.
set -eu

. /etc/os-release
case "$ID:$VERSION_ID" in
  ubuntu:22.04|ubuntu:24.04|ubuntu:26.04) ;;
  *) echo 'Ubuntu 22.04, 24.04, or 26.04 is required.' >&2; exit 20 ;;
esac

check_reboot() {
  if [ -e /run/reboot-required ] || [ -e /run/reboot-required.pkgs ]; then
    echo 'Reboot required.' >&2
    exit 10
  fi
}

as_admin() {
  if [ "$(id -u)" -eq 0 ]; then
    DEBIAN_FRONTEND=noninteractive UCF_FORCE_CONFFOLD=1 "$@"
  else
    sudo DEBIAN_FRONTEND=noninteractive UCF_FORCE_CONFFOLD=1 "$@"
  fi
}

apt_command() {
  apt_binary=$1
  shift
  as_admin "$apt_binary" -o DPkg::Lock::Timeout=30 \
    -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold "$@"
}

# A pending reboot does not prevent APT from repairing and upgrading packages.
echo 'Configuring interrupted packages...'
if ! as_admin /usr/bin/dpkg --force-confdef --force-confold --configure -a; then
  echo 'Package configuration failed. APT will attempt dependency repair.' >&2
fi

echo 'Refreshing package indexes...'
apt_command /usr/bin/apt-get -o APT::Update::Error-Mode=any update

echo 'Repairing package dependencies...'
apt_command /usr/bin/apt-get -y --no-remove --fix-broken install

echo 'Checking package state...'
audit=$(/usr/bin/dpkg --audit)
if [ -n "$audit" ]; then
  printf '%s\n' "$audit" >&2
  exit 21
fi
echo 'Installing routine upgrades...'
apt_command /usr/bin/apt-get -y --no-remove upgrade

echo 'Installing full upgrades...'
apt_command /usr/bin/apt -y full-upgrade

echo 'Verifying package state...'
apt_command /usr/bin/apt-get check
audit=$(/usr/bin/dpkg --audit)
if [ -n "$audit" ]; then
  printf '%s\n' "$audit" >&2
  exit 21
fi
echo 'Cleaning downloaded APT package archives...'
apt_command /usr/bin/apt-get clean

check_reboot
echo 'Package repair and upgrades completed.'
