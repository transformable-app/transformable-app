#!/bin/sh
# Install or upgrade the system Node.js package to 26.x on Ubuntu or Debian.
set -eu

if ! command -v curl >/dev/null 2>&1; then
  printf 'Install curl first with sudo apt-get install -y curl.\n' >&2
  exit 1
fi

setup_script=$(mktemp)
trap 'rm -f "$setup_script"' EXIT
curl -fsSL https://deb.nodesource.com/setup_26.x -o "$setup_script"
sudo -E bash "$setup_script"

version=$(LC_ALL=C apt-cache policy nodejs | awk '$1 == "Candidate:" { print $2 }')
case "$version" in
  26.*) sudo apt-get install -y "nodejs=$version" ;;
  *)
    printf 'Expected a Node.js 26 package candidate, found %s.\n' "${version:-none}" >&2
    exit 1
    ;;
esac

installed=$(/usr/bin/node --version)
case "$installed" in
  v26.*) printf 'System Node.js %s\n' "$installed" ;;
  *)
    printf 'Expected system Node.js 26, found %s.\n' "$installed" >&2
    exit 1
    ;;
esac
