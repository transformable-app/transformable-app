#!/bin/sh
# Update installed Nginx packages from the configured APT repositories.
# Package installation may restart Nginx briefly.
set -eu
export LC_ALL=C

as_admin() {
  if [ "$(id -u)" -eq 0 ]; then
    DEBIAN_FRONTEND=noninteractive UCF_FORCE_CONFFOLD=1 "$@"
  else
    sudo DEBIAN_FRONTEND=noninteractive UCF_FORCE_CONFFOLD=1 "$@"
  fi
}

for command in apt-get dpkg-query systemctl; do
  command -v "$command" >/dev/null || { printf '%s is required.\n' "$command" >&2; exit 2; }
done
[ -x /usr/sbin/nginx ] || { echo 'Nginx must already be installed.' >&2; exit 2; }

# Include installed modules and distribution-specific Nginx package variants.
installed=$(dpkg-query -W -f='${db:Status-Status} ${binary:Package}\n')
packages=$(printf '%s\n' "$installed" | awk '$1 == "installed" && $2 ~ /^(nginx(:|$|-)|libnginx-mod-)/ { print $2 }')
[ -n "$packages" ] || { echo 'No installed Nginx APT packages were found.' >&2; exit 2; }

echo 'Validating Nginx configuration before update...'
as_admin /usr/sbin/nginx -t
was_active=no
if systemctl is-active --quiet nginx.service; then was_active=yes; fi

echo 'Refreshing package indexes...'
as_admin apt-get -o DPkg::Lock::Timeout=30 -o APT::Update::Error-Mode=any update

echo 'Updating installed Nginx packages...'
# Package names come from dpkg and are deliberately split into arguments.
set -f
set -- $packages
as_admin apt-get -o DPkg::Lock::Timeout=30 \
  -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold \
  -y --no-remove --only-upgrade install "$@"

echo 'Validating Nginx configuration after update...'
as_admin /usr/sbin/nginx -t
if [ "$was_active" = yes ]; then
  as_admin systemctl reload nginx.service
  systemctl is-active --quiet nginx.service || { echo 'Nginx is not active after update.' >&2; exit 1; }
fi
/usr/sbin/nginx -v
echo 'Nginx update completed.'
