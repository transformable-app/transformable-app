#!/bin/sh
# Inspect recent kernel and userspace OOM decisions and current memory pressure.
lookback='7 days ago'

set -eu
export LC_ALL=C
printf 'Memory and swap\n'
free -h
if [ -r /proc/pressure/memory ]; then
  printf '\nMemory pressure stall information\n'
  cat /proc/pressure/memory
fi

printf '\nKernel OOM events visible to the SSH user since %s\n' "$lookback"
# Query the kernel transport without -k so persistent journals can include prior boots.
status=0
report_events() {
  count=$1 pattern=$2
  shift 2
  result=0
  events=$(timeout 10s journalctl --no-pager --since "$lookback" -o short-iso -n "$count" \
    --grep "$pattern" "$@" 2>&1) || result=$?
  if [ "$events" = '-- No entries --' ] && { [ "$result" -eq 0 ] || [ "$result" -eq 1 ]; }; then
    echo 'No matching events in the visible journal.'
  elif [ "$result" -eq 0 ] && [ -n "$events" ] && ! printf '%s\n' "$events" | grep -qx -- '-- No entries --'; then
    printf '%s\n' "$events"
    [ "$status" -ne 0 ] || status=1
  else
    printf '%s\n' "$events"
    echo 'Journal query did not complete.'
    status=2
  fi
}

report_events 40 'oom-kill|[Oo]ut of memory|[Kk]illed process|[Ii]nvoked oom-killer' _TRANSPORT=kernel
printf '\nsystemd-oomd kills visible to the SSH user\n'
report_events 20 '[Kk]illed ' -u systemd-oomd.service
exit "$status"
