#!/bin/sh
# Refresh the Redis APT signing key and package indexes.
set -eu

as_admin() {
  if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo "$@"; fi
}

echo 'Updating the Redis APT signing key...'
curl -fsSL https://packages.redis.io/keys/deb | as_admin gpg --yes --dearmor -o /usr/share/keyrings/redis-archive-keyring.gpg
as_admin chmod 644 /usr/share/keyrings/redis-archive-keyring.gpg
echo 'Refreshing package indexes...'
as_admin /usr/bin/apt-get -o DPkg::Lock::Timeout=30 -o APT::Update::Error-Mode=any update
