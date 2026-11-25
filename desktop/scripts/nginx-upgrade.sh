#!/bin/sh
# Update installed Nginx packages, including repair of the official APT signing key.
# Enables the official stable repository if no official repository is available.
# Requires 1.30.7+ (or 1.31.9+ on mainline). Keeps existing configuration and
# reports modules removed or changed by the provider switch. A running Nginx
# is restarted after validation to load the updated binary (brief interruption).
set -eu
export LC_ALL=C

as_admin() {
  if [ "$(id -u)" -eq 0 ]; then
    DEBIAN_FRONTEND=noninteractive UCF_FORCE_CONFFOLD=1 "$@"
  else
    sudo DEBIAN_FRONTEND=noninteractive UCF_FORCE_CONFFOLD=1 "$@"
  fi
}

for command in apt-get apt-cache dpkg dpkg-query systemctl curl gpg awk mktemp install tar; do
  command -v "$command" >/dev/null || { printf '%s is required.\n' "$command" >&2; exit 2; }
done
[ -x /usr/sbin/nginx ] || { echo 'Nginx must already be installed.' >&2; exit 2; }
if [ "$(id -u)" -ne 0 ]; then
  command -v sudo >/dev/null || { echo 'sudo is required.' >&2; exit 2; }
fi

. /etc/os-release
case "${ID:-}:${VERSION_CODENAME:-}" in
  ubuntu:jammy|ubuntu:noble|ubuntu:resolute|debian:bookworm|debian:trixie) ;;
  *) echo 'This script requires a supported Ubuntu or Debian release with VERSION_CODENAME set.' >&2; exit 2 ;;
esac
distro=$ID
codename=$VERSION_CODENAME
case "$(dpkg --print-architecture)" in
  amd64|arm64) ;;
  *) echo 'The official Nginx repository requires amd64 or arm64.' >&2; exit 2 ;;
esac

upstream_version() {
  # Ignore Debian epochs and packaging revisions when checking the Nginx release.
  release=${1#*:}
  printf '%s\n' "${release%%-*}"
}

check_release() {
  release=$(upstream_version "$1")
  case $release in
    1.31.*) minimum=1.31.9 ;;
    *) minimum=1.30.7 ;;
  esac
  dpkg --compare-versions "$release" ge "$minimum"
}

installed=$(dpkg-query -W -f='${db:Status-Status} ${binary:Package} ${Version}\n')
packages=$(printf '%s\n' "$installed" | awk '$1 == "installed" && $2 ~ /^(nginx(:|$|-)|libnginx-mod-)/ { print $2 }')
[ -n "$packages" ] || { echo 'No installed Nginx APT packages were found.' >&2; exit 2; }

echo 'Validating Nginx configuration before update...'
as_admin /usr/sbin/nginx -t
was_active=no
if systemctl is-active --quiet nginx.service; then was_active=yes; fi
echo 'Current binary:'
/usr/sbin/nginx -v
installed_version=$(dpkg-query -W -f='${Version}' nginx)
printf 'Installed package: %s\n' "$installed_version"

umask 077
workdir=$(mktemp -d)
trap 'rm -rf "$workdir"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir "$workdir/gnupg"

# Construct the address so web consoles do not strip a pasted domain or URL.
key_url=$(printf 'https://%s.%s/%s/%s' nginx org keys nginx_signing.key)
echo 'Downloading official Nginx signing keys over HTTPS...'
curl --disable --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
  --connect-timeout 15 --max-time 90 --retry 2 -- "$key_url" > "$workdir/signing.key"

# Full primary-key fingerprints published in the official Nginx install guide.
# Reject unknown primary keys and require the key from the reported APT error.
gpg --batch --homedir "$workdir/gnupg" --with-colons --show-keys "$workdir/signing.key" > "$workdir/key-info"
awk -F: '
  $1 == "pub" { primary = 1; next }
  $1 == "sub" { primary = 0 }
  $1 == "fpr" && primary {
    primary = 0
    if ($10 == "8540A6F18833A80E9C1653A42FD21310B49F6B46") required = 1
    else if ($10 != "573BFD6B3D8FBC641079A6ABABF5BD827BD9BF62" &&
             $10 != "9E9BE90EACBCDE69FE9B204CBCDCD8A38D88A2B3") unknown = 1
  }
  END { exit (!required || unknown) }
' "$workdir/key-info" || { echo 'Unexpected Nginx signing keys. No keyring or packages were changed.' >&2; exit 1; }
gpg --batch --homedir "$workdir/gnupg" --yes --dearmor \
  --output "$workdir/keyring.gpg" "$workdir/signing.key"

echo 'Backing up Nginx configuration and the existing keyring...'
backup_dir=$(as_admin mktemp -d /var/backups/nginx-upgrade.XXXXXXXX)
as_admin chmod 700 "$backup_dir"
printf 'Backup directory: %s\n' "$backup_dir"
as_admin tar -C /etc -czf "$backup_dir/nginx-config.tar.gz" nginx
printf '%s\n' "$installed" > "$workdir/installed-packages.txt"
as_admin install -m 0600 "$workdir/installed-packages.txt" "$backup_dir/installed-packages.txt"
keyring=/usr/share/keyrings/nginx-archive-keyring.gpg
if [ -e "$keyring" ]; then as_admin cp -p "$keyring" "$backup_dir/nginx-archive-keyring.gpg"; fi
as_admin install -d -m 0755 /usr/share/keyrings
as_admin install -o root -g root -m 0644 "$workdir/keyring.gpg" "$keyring"

refresh_indexes() {
  echo 'Refreshing package indexes with signature verification enabled...'
  if ! as_admin apt-get -o DPkg::Lock::Timeout=30 -o APT::Update::Error-Mode=any update; then
    echo 'APT refresh failed; no packages were upgraded. Check the reported repository and its signed-by keyring path.' >&2
    exit 1
  fi
}

# Read versions from the official repository for this OS, rather than trusting
# an old PPA candidate or APT saying an obsolete package is "already the newest".
repo_host=$(printf '%s.%s' nginx org)
official_versions() {
  apt-cache madison nginx > "$workdir/available-versions"
  awk -F '|' -v host="$repo_host" -v distro="$distro" -v suite="$codename/nginx" '
    {
      split($3, origin, " ")
      url = origin[1]
      sub(/^https?:\/\//, "", url)
      if ((url == host "/packages/" distro || url == host "/packages/mainline/" distro) && origin[2] == suite) {
        gsub(/[[:space:]]/, "", $2)
        print $2
      }
    }
  ' "$workdir/available-versions"
}

refresh_indexes
versions=$(official_versions)
if [ -z "$versions" ]; then
  echo 'No official Nginx packages are available from the current sources. Enabling the stable repository...'
  repo_file=/etc/apt/sources.list.d/transformable-nginx.list
  pin_file=/etc/apt/preferences.d/transformable-nginx
  for file in "$repo_file" "$pin_file"; do
    if [ -e "$file" ]; then as_admin cp -p "$file" "$backup_dir/$(basename "$file")"; fi
  done
  repo_url=$(printf 'https://%s.%s/%s/%s' nginx org packages "$distro")
  printf 'deb [signed-by=%s] %s %s nginx\n' "$keyring" "$repo_url" "$codename" > "$workdir/nginx.list"
  # Limit the preference to Nginx packages; PHP and other packages stay with
  # their configured providers. Explicit versions below also handle other pins.
  printf 'Package: nginx nginx-* libnginx-mod-*\nPin: origin %s\nPin-Priority: 900\n' "$repo_host" > "$workdir/nginx.pin"
  as_admin install -m 0644 "$workdir/nginx.list" "$repo_file"
  as_admin install -m 0644 "$workdir/nginx.pin" "$pin_file"
  refresh_indexes
  versions=$(official_versions)
fi

target_version=''
set -f
for version in $versions; do
  if [ -z "$target_version" ] || dpkg --compare-versions "$version" gt "$target_version"; then
    target_version=$version
  fi
done
apt-cache policy nginx
if [ -z "$target_version" ] || ! check_release "$target_version"; then
  printf 'No official Nginx 1.30.7+ or mainline 1.31.9+ package is available for %s %s (found: %s). No packages were changed.\n' "$distro" "$codename" "${target_version:-none}" >&2
  exit 1
fi
printf 'Selected official Nginx package: %s\n' "$target_version"
if dpkg --compare-versions "$(upstream_version "$installed_version")" gt "$(upstream_version "$target_version")"; then
  echo 'The installed Nginx release is newer than the selected official release. Release downgrades are disabled.' >&2
  exit 1
fi

echo 'Updating installed Nginx packages while keeping existing configuration...'
# Request the target binary alone so APT can replace the old provider's packages
# and remove incompatible modules. Do not pin those modules to their old ABI.
set -- "nginx=$target_version"
if dpkg --compare-versions "$installed_version" gt "$target_version"; then
  echo 'Allowing the package epoch change needed to switch providers; the upstream Nginx release is not being downgraded.'
  set -- --allow-downgrades "$@"
fi
echo 'Previewing the provider switch and affected modules...'
if ! as_admin apt-get -s -o DPkg::Lock::Timeout=30 install "$@" > "$workdir/upgrade-plan" 2>&1; then
  cat "$workdir/upgrade-plan"
  echo 'APT could not resolve the provider switch. No packages were changed.' >&2
  exit 1
fi
cat "$workdir/upgrade-plan"
echo 'Planned module changes (these do not block the provider switch):'
awk '
  $2 ~ /^(nginx-module-|libnginx-mod-)/ {
    if ($1 == "Remv") { print "  Remove: " $2; found = 1 }
    if ($1 == "Inst") { print "  Install/update: " $0; found = 1 }
  }
  END { if (!found) print "  None listed by APT." }
' "$workdir/upgrade-plan"
as_admin install -m 0600 "$workdir/upgrade-plan" "$backup_dir/upgrade-plan.txt"

install_ok=yes
if ! as_admin apt-get -o DPkg::Lock::Timeout=30 \
  -o Dpkg::Options::=--force-confold \
  -y install "$@"; then
  install_ok=no
fi

# Compare actual installed module states, including partial changes if APT fails.
dpkg-query -W -f='${db:Status-Status} ${binary:Package} ${Version}\n' > "$workdir/packages-after"
awk '
  FNR == NR {
    if ($1 == "installed" && $2 ~ /^(nginx-module-|libnginx-mod-)/) old[$2] = $3
    next
  }
  $1 == "installed" && $2 ~ /^(nginx-module-|libnginx-mod-)/ { current[$2] = $3 }
  END {
    for (name in old) {
      if (!(name in current)) { print "  Removed: " name " (" old[name] ")"; changed = 1 }
      else if (old[name] != current[name]) { print "  Updated: " name " (" old[name] " -> " current[name] ")"; changed = 1 }
    }
    for (name in current) {
      if (!(name in old)) { print "  Added: " name " (" current[name] ")"; changed = 1 }
    }
    if (!changed) print "  No installed module packages changed."
  }
' "$workdir/installed-packages.txt" "$workdir/packages-after" > "$workdir/module-changes"
echo 'Actual module changes:'
cat "$workdir/module-changes"
as_admin install -m 0600 "$workdir/module-changes" "$backup_dir/module-changes.txt"
printf 'Module report: %s/module-changes.txt\n' "$backup_dir"
if [ "$install_ok" != yes ]; then
  echo 'APT installation failed. Module changes above reflect the resulting package state. No explicit restart attempted.' >&2
  exit 1
fi

actual_version=$(dpkg-query -W -f='${Version}' nginx)
binary_output=$(/usr/sbin/nginx -v 2>&1)
binary_version=$(printf '%s\n' "$binary_output" | awk -F 'nginx/' 'NF > 1 { split($2, version, " "); print version[1]; exit }')
if [ "$actual_version" != "$target_version" ] || [ -z "$binary_version" ] ||
   ! check_release "$binary_version" || [ "$binary_version" != "$(upstream_version "$target_version")" ]; then
  printf 'Upgrade verification failed: expected %s; installed package %s; binary %s. No explicit restart attempted.\n' "$target_version" "$actual_version" "${binary_version:-unknown}" >&2
  exit 1
fi

echo 'Validating Nginx configuration after update...'
if ! as_admin /usr/sbin/nginx -t; then
  printf 'Validation failed. No explicit restart attempted. Configuration backup: %s\n' "$backup_dir" >&2
  exit 1
fi
if [ "$installed_version" = "$actual_version" ]; then
  echo 'The selected Nginx version was already installed; no explicit restart is needed.'
elif [ "$was_active" = yes ]; then
  echo 'Restarting Nginx to load the updated binary...'
  as_admin systemctl restart nginx.service
  systemctl is-active --quiet nginx.service || { echo 'Nginx is not active after restart.' >&2; exit 1; }
else
  echo 'Nginx was inactive before the update; it has not been explicitly started.'
fi
echo 'Installed binary:'
/usr/sbin/nginx -v
printf 'Nginx update completed from the configured APT repositories. Backup: %s\n' "$backup_dir"
