#!/bin/sh
# Report local filesystems. Change this threshold to investigate earlier.
threshold=85
export LC_ALL=C

set -eu
case $threshold in ''|*[!0-9]*) echo 'Set threshold to a percentage from 0 to 100.' >&2; exit 2 ;; esac
[ "$threshold" -le 100 ] || exit 2

printf '%s\n' 'Filesystem disk usage (human-readable)'
timeout 10s df -h
printf '\n'

report=$(timeout 10s df -l --output=pcent,ipcent,avail,iavail,target)
printf '%s\n' 'Local filesystems (available space in KiB)' "$report"
pressured=$(printf '%s\n' "$report" | awk -v limit="$threshold" '
  NR > 1 && (($1 ~ /%/ && $1+0 >= limit) || ($2 ~ /%/ && $2+0 >= limit)) {
    sub(/^[[:space:]]*[^[:space:]]+[[:space:]]+[^[:space:]]+[[:space:]]+[^[:space:]]+[[:space:]]+[^[:space:]]+[[:space:]]+/, ""); print
  }')
[ -n "$pressured" ] || exit 0
printf '\nMounts at or above %s%% in space or inode usage:\n%s\n' "$threshold" "$pressured"

printf '%s\n' "$pressured" | head -n 4 | while IFS= read -r mount; do
  printf '\nLargest directories on %s (KiB)\n' "$mount"
  if sizes=$(timeout 10s du -x -k -d 1 -- "$mount" 2>/dev/null); then
    printf '%s\n' "$sizes" | sort -nr | head -n 12
  else
    echo 'Directory totals are partial or timed out.'
    printf '%s\n' "$sizes" | sort -nr | head -n 12
  fi
  printf '\nDirectories using the most inodes on %s\n' "$mount"
  if counts=$(timeout 10s du -x --inodes -d 1 -- "$mount" 2>/dev/null); then
    printf '%s\n' "$counts" | sort -nr | head -n 12
  else
    echo 'Inode totals are partial or timed out.'
    printf '%s\n' "$counts" | sort -nr | head -n 12
  fi
  if command -v lsof >/dev/null; then
    printf '\nDeleted open files visible to the SSH user on %s\n' "$mount"
    opened=$(timeout 5s lsof -nP -a +L1 +f -- "$mount" 2>&1) && result=0 || result=$?
    if [ "$result" -eq 1 ] && [ -z "$opened" ]; then
      echo 'None visible.'
    else
      printf '%s\n' "$opened" | sed -n '1,15p'
      [ "$result" -eq 0 ] || echo 'Open-file inspection was incomplete.'
    fi
  else
    echo 'Install lsof to inspect deleted open files.'
  fi
done
exit 1
