#!/bin/sh
# Optionally filter timers and list the Laravel schedule for a trusted application.
timers='*.timer'
laravel_app=''
php_bin=php
# Jobs can touch a marker after success. One row per job: name|max age in minutes|absolute marker path.
markers=''

set -eu
set -f
export LC_ALL=C
status=0
set -- $timers
output=$(timeout 8s systemctl list-timers --all --no-pager -- "$@") || { echo 'Cannot list systemd timers.' >&2; exit 2; }
printf 'Systemd schedules and last triggers (first 40 lines)\n'
printf '%s\n' "$output" | sed -n '1,40p'

units=$(printf '%s\n' "$output" |
  awk 'NF >= 2 && $(NF-1) ~ /\.timer$/ && $NF ~ /\.service$/ {print $NF}' | sort -u | head -n 10)
for unit in $units; do
  printf '\n%s\n' "$unit"
  if outcome=$(timeout 4s systemctl show --no-pager -p Result -p ExecMainCode -p ExecMainStatus -p ExecMainExitTimestamp -- "$unit"); then
    printf '%s\n' "$outcome"
    if printf '%s\n' "$outcome" | grep -Eq '^Result=.' && ! printf '%s\n' "$outcome" | grep -qx 'Result=success'; then
      echo 'The last recorded service result was unsuccessful.'
      [ "$status" -ne 0 ] || status=1
    fi
  else
    echo 'Last service outcome unavailable.'
    status=2
  fi
done

if [ -n "$laravel_app" ]; then
  printf '\nLaravel schedules and next due times\n'
  if [ "$(id -u)" -eq 0 ]; then
    echo 'Run Laravel schedule checks using the application user.' >&2
    status=2
  elif schedule=$(cd "$laravel_app" && timeout 20s "$php_bin" artisan --no-ansi --no-interaction schedule:list); then
    printf '%s\n' "$schedule" | sed -n '1,40p'
  else
    echo 'Laravel schedule unavailable.' >&2
    status=2
  fi
fi

if [ -n "$markers" ]; then
  printf '\nJob success markers\n'
  now=$(date +%s)
  while IFS='|' read -r name max_minutes marker; do
    [ -n "$name$max_minutes$marker" ] || continue
    case $max_minutes in ''|*[!0-9]*) echo "Invalid maximum age for $name" >&2; status=2; continue ;; esac
    case $marker in /*) ;; *) echo "Set an absolute marker path for $name" >&2; status=2; continue ;; esac
    if modified=$(stat -c %Y -- "$marker" 2>/dev/null) && [ "$modified" -le "$now" ]; then
      age=$(( (now - modified) / 60 ))
      printf '%s: last success %s (%s minutes ago)\n' "$name" "$(date -d "@$modified" -Iseconds)" "$age"
      if awk -v seconds="$((now - modified))" -v minutes="$max_minutes" 'BEGIN {exit !(seconds > minutes * 60)}'; then
        echo 'Success marker is overdue.'
        [ "$status" -ne 0 ] || status=1
      fi
    else
      printf '%s: marker missing, unreadable, or dated in the future.\n' "$name"
      [ "$status" -ne 0 ] || status=1
    fi
  done <<EOF
$markers
EOF
else
  echo 'Set markers to evaluate overdue jobs against recorded successes.'
fi
exit "$status"
