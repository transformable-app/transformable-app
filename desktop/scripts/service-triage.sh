#!/bin/sh
# Edit these systemd unit names or patterns to match the fleet.
units='nginx.service php*-fpm.service redis*.service supervisor.service mysql.service mariadb.service postgresql*.service docker.service'
lookback='24 hours ago'

set -eu
set -f
export LC_ALL=C
failed=$(timeout 8s systemctl list-units --type=service --state=failed --no-legend --no-pager --plain)
printf 'Failed system services\n%s\n' "${failed:-None}"
status=0
[ -z "$failed" ] || status=1

set -- $units
[ "$#" -gt 0 ] || exit "$status"
matched=$(timeout 8s systemctl list-units --all --type=service --no-legend --no-pager --plain -- "$@")
if [ -z "$matched" ]; then
  echo 'No loaded services matched the configured selection.'
  exit "$status"
fi
selected=$(printf '%s\n' "$matched" | awk 'NF {print $1}')
printf '\nSelected services (up to 10)\n'
printf '%s\n' "$selected" | head -n 10 | while IFS= read -r unit; do
  printf '\n%s\n' "$unit"
  timeout 4s systemctl show --no-pager -p ActiveState -p SubState -p Result -p NRestarts -- "$unit" ||
    echo 'Service details unavailable.'
  printf 'Recent journal errors visible to the SSH user\n'
  timeout 4s journalctl --no-pager --since "$lookback" -u "$unit" -p err -n 8 -o short-iso ||
    echo 'Journal query failed.'
done
exit "$status"
