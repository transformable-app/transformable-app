#!/bin/sh
# Refresh package indexes using the same APT update step as Ubuntu upgrades.
set -eu

as_admin() {
  if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo "$@"; fi
}

echo 'Refreshing package indexes...'
as_admin /usr/bin/apt-get -o DPkg::Lock::Timeout=30 -o APT::Update::Error-Mode=any update
