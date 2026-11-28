#!/bin/sh
# Save a compressed archive of the databases accessible on the local instance.
# For authentication, set config_file to a private mongodump YAML file with
# a URI and password. Use a URI without a database path to dump all databases.
# For a consistent live replica-set backup, set use_oplog=yes.
backup_root="$HOME/database-backups"
config_file=''
use_oplog=no

set -eu
umask 077
command -v mongodump >/dev/null || { echo 'Install MongoDB Database Tools (mongodump) before running this script.' >&2; exit 2; }
set --
if [ -n "$config_file" ]; then
  [ -r "$config_file" ] || { echo 'The MongoDB configuration file is not readable.' >&2; exit 2; }
  set -- "--config=$config_file"
fi
case $use_oplog in
  yes) set -- "$@" --oplog ;;
  no) ;;
  *) echo 'Set use_oplog to yes or no.' >&2; exit 2 ;;
esac
mkdir -p -- "$backup_root"
backup_dir=$(mktemp -d "$backup_root/mongodb-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX")
output="$backup_dir/mongodb.archive.gz"
printf 'Saving MongoDB archive in: %s\n' "$backup_dir"
trap 'echo "Backup interrupted; the folder may contain an incomplete archive: $backup_dir" >&2; exit 1' HUP INT TERM
# Without --oplog, pause writes if a consistent snapshot is required.
if ! mongodump "$@" --gzip --archive="$output.partial"; then
  printf 'MongoDB dump failed. Incomplete archive: %s.partial\n' "$output" >&2
  exit 1
fi
mv -- "$output.partial" "$output"
printf 'MongoDB backup complete: %s\n' "$output"
