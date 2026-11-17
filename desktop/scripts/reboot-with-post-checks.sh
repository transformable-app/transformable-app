#!/bin/sh
# Select systemd units that must be active after the host reboots.
# Add the services expected on this server to the list below.
# The SSH account needs noninteractive permission to schedule the reboot.
services='ssh.service'

set -eu
set -f
export LC_ALL=C
mode=${1:-}
previous_boot=${2:-}
set -- $services
[ "$#" -le 8 ] || { echo 'Configure up to eight expected services.' >&2; exit 2; }
case $mode in
  request)
    current_boot=$(cat /proc/sys/kernel/random/boot_id)
    [ "$current_boot" = "$previous_boot" ] || { echo 'Boot ID changed before scheduling the reboot.' >&2; exit 1; }
    for unit do
      case $unit in -*|*[!A-Za-z0-9_.@:-]*) echo "Invalid systemd unit: $unit" >&2; exit 2 ;; esac
    done
    if [ "$#" -gt 0 ]; then
      loads=$(timeout 5s systemctl show -p LoadState --value -- "$@")
      if ! printf '%s\n' "$loads" | awk -v count="$#" '$0 != "loaded" && NF {bad=1} $0 == "loaded" {loaded++} END {exit bad || loaded != count}'; then
        echo 'One or more expected services are not loaded.' >&2
        exit 2
      fi
    fi
    if [ "$(id -u)" -ne 0 ]; then set -- sudo -n; else set --; fi
    # Delay the reboot just long enough for SSH to return the scheduling result.
    "$@" /usr/bin/systemd-run --unit=transformable-reboot --on-active=8s \
      --timer-property=AccuracySec=1s /usr/bin/systemctl reboot
    ;;
  verify)
    current_boot=$(cat /proc/sys/kernel/random/boot_id)
    [ "$current_boot" != "$previous_boot" ] || exit 75
    printf 'New boot ID: %s\n' "$current_boot"
    [ "$#" -gt 0 ] || exit 0
    if states=$(timeout 5s systemctl show -p Id -p ActiveState -- "$@"); then
      printf '%s\n' "$states"
      if printf '%s\n' "$states" | awk -v count="$#" '/^ActiveState=active$/ {active++} END {exit active != count}'; then
        exit 0
      fi
    else
      echo 'Could not check systemd service states.'
    fi
    exit 76
    ;;
  *) echo 'Launch this recipe from Transformable Scripts for SSH reconnection and post-checks.' >&2; exit 2 ;;
esac
