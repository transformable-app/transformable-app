#!/bin/sh
# Run as the application user. Configure the app and its exact Supervisor group.
app_dir=''
supervisor_group=''
# Set to yes if status access requires passwordless sudo.
supervisor_sudo=no
php_bin=php
# Choose queue or horizon. Supervisor must be configured to restart the workers.
# Laravel's restart signal can reach other workers that share the same cache or Horizon prefix.
worker_type=queue

set -eu
export LC_ALL=C
case $app_dir in /*) ;; *) echo 'Set app_dir to an absolute Laravel application path.' >&2; exit 2 ;; esac
case $supervisor_group in ''|-*|*[!A-Za-z0-9_.-]*) echo 'Set supervisor_group to the exact Supervisor group.' >&2; exit 2 ;; esac
case $worker_type in queue|horizon) ;; *) echo 'Set worker_type to queue or horizon.' >&2; exit 2 ;; esac
[ "$(id -u)" -ne 0 ] || { echo 'Run this recipe as the Laravel application user.' >&2; exit 2; }
cd "$app_dir"
[ -r artisan ] && [ -r vendor/autoload.php ] || { echo 'The Laravel application or its dependencies are missing.' >&2; exit 2; }
app_dir=$(pwd -P)
case $worker_type in queue) expected=queue:work ;; horizon) expected=horizon ;; esac

# A second invocation for the same release must wait until this run is finished.
exec 9< "$app_dir"
flock -n 9 || { echo 'A worker restart is already running for this release.' >&2; exit 1; }

snapshot() {
  set --
  if [ "$supervisor_sudo" = yes ]; then set -- sudo -n; fi
  if ! output=$(timeout 4s "$@" supervisorctl status "$supervisor_group:*"); then
    printf '%s\n' "$output" >&2
    return 1
  fi
  printf '%s\n' "$output" | awk '
    NF { if ($2 != "RUNNING" || $3 != "pid" || $4 !~ /^[0-9]+,$/) {bad=1; next}
         sub(/,$/, "", $4); print $1, $4; found=1 }
    END {exit !found || bad}'
}

previous=$(snapshot) || { echo 'All processes in the configured group must be running before restart.' >&2; exit 1; }
set -f
set -- $previous
while [ "$#" -gt 0 ]; do
  process=$1 pid=$2
  shift 2
  cwd=$(readlink "/proc/$pid/cwd") || exit 1
  args=$(tr '\000' ' ' < "/proc/$pid/cmdline") || exit 1
  if [ "$cwd" != "$app_dir" ] || ! printf '%s\n' "$args" | grep -Eq "(^|[ /])artisan[[:space:]]+$expected([[:space:]]|$)"; then
    printf '%s does not match %s in %s.\n' "$process" "$expected" "$app_dir" >&2
    exit 1
  fi
done

case $worker_type in
  queue) command=queue:restart ;;
  horizon) command=horizon:terminate ;;
esac
timeout 15s "$php_bin" artisan --no-ansi --no-interaction "$command"
echo 'Waiting for Supervisor to replace the workers after their current jobs finish.'
deadline=$(( $(date +%s) + 105 ))
while [ "$(date +%s)" -lt "$deadline" ]; do
  if current=$(snapshot 2>/dev/null) && printf '%s\n\n%s\n' "$previous" "$current" | awk '
    !NF {current=1; next}
    !current {old[$1]=$2; old_pid[$2]=1; next}
    {if (!($1 in old) || ($2 in old_pid)) bad=1; delete old[$1]}
    END {for (name in old) bad=1; exit bad}'; then
    if [ "$worker_type" = horizon ]; then
      timeout 5s "$php_bin" artisan --no-ansi --no-interaction horizon:status || { sleep 3; continue; }
    fi
    printf 'Replacement processes are running (process, PID):\n%s\n' "$current"
    exit 0
  fi
  sleep 3
done
echo 'Restart was requested. Supervisor has not yet confirmed all replacement workers.' >&2
exit 1
