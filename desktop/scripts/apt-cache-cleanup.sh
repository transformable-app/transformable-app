#!/bin/sh
# Remove downloaded package archives from the APT cache.
set -eu

as_admin() {
  if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo "$@"; fi
}

echo 'Cleaning downloaded APT package archives...'
as_admin /usr/bin/apt-get -o DPkg::Lock::Timeout=30 clean
echo 'APT cache cleanup completed.'
