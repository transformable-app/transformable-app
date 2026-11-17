#!/bin/sh
# Install the latest Node.js LTS for the SSH user and set it as the nvm default.

if [ -z "${NVM_DIR:-}" ]; then
  if [ -n "${XDG_CONFIG_HOME:-}" ]; then
    NVM_DIR="$XDG_CONFIG_HOME/nvm"
  else
    NVM_DIR="$HOME/.nvm"
  fi
fi
export NVM_DIR

if [ ! -r "$NVM_DIR/nvm.sh" ]; then
  printf 'nvm is required for this SSH user. Expected %s/nvm.sh\n' "$NVM_DIR" >&2
  exit 1
fi

. "$NVM_DIR/nvm.sh" --no-use || exit 1
nvm install -b --lts || exit 1
version=$(nvm current) || exit 1
node --version && npm --version && nvm alias default "$version"
