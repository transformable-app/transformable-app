#!/bin/sh
# Install MongoDB 7.0 using the Transformable backend's Ubuntu repository mapping.
# Requires root or sudo. Keeps the default local-only MongoDB configuration.
set -eu

mongo_ping() {
  result=$(mongosh --quiet --eval 'db.runCommand({ ping: 1 }).ok === 1') || return 1
  [ "$result" = true ]
}

if command -v mongod >/dev/null 2>&1 \
  && command -v mongosh >/dev/null 2>&1 \
  && systemctl is-active --quiet mongod \
  && mongo_ping; then
  echo 'MongoDB is already installed and running.'
  exit 0
fi

. /etc/os-release
case "${ID:-}:${VERSION_ID:-}" in
  ubuntu:20.04) mongo_codename=focal ;;
  ubuntu:22.04|ubuntu:24.04) mongo_codename=jammy ;;
  *) echo "Unsupported Ubuntu release for MongoDB 7.0: ${ID:-unknown} ${VERSION_ID:-unknown}" >&2; exit 1 ;;
esac
case "$(dpkg --print-architecture)" in
  amd64|arm64) ;;
  *) echo 'MongoDB requires amd64 or arm64.' >&2; exit 1 ;;
esac

as_admin() {
  if [ "$(id -u)" -eq 0 ]; then
    env DEBIAN_FRONTEND=noninteractive "$@"
  else
    sudo env DEBIAN_FRONTEND=noninteractive "$@"
  fi
}

workdir=$(mktemp -d)
trap 'rm -rf "$workdir"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

as_admin apt-get update
as_admin apt-get install -y gnupg curl ca-certificates
# Download separately so a failed download cannot be hidden by a pipeline.
curl -fsSL https://www.mongodb.org/static/pgp/server-7.0.asc -o "$workdir/server-7.0.asc"
gpg --batch --dearmor --yes -o "$workdir/mongodb-server-7.0.gpg" "$workdir/server-7.0.asc"
as_admin install -d -m 0755 /usr/share/keyrings
as_admin install -m 0644 "$workdir/mongodb-server-7.0.gpg" /usr/share/keyrings/mongodb-server-7.0.gpg
printf 'deb [ arch=amd64,arm64 signed-by=/usr/share/keyrings/mongodb-server-7.0.gpg ] https://repo.mongodb.org/apt/ubuntu %s/mongodb-org/7.0 multiverse\n' "$mongo_codename" > "$workdir/mongodb-org-7.0.list"
as_admin install -m 0644 "$workdir/mongodb-org-7.0.list" /etc/apt/sources.list.d/mongodb-org-7.0.list
as_admin apt-get update
as_admin apt-get install -y mongodb-org
as_admin systemctl daemon-reload
as_admin systemctl enable --now mongod
systemctl is-active --quiet mongod

# A newly started server may need a few seconds before accepting connections.
attempt=0
until mongo_ping; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 15 ]; then
    echo 'MongoDB did not respond to a ping after installation.' >&2
    exit 1
  fi
  sleep 2
done
echo 'MongoDB is installed and running.'
