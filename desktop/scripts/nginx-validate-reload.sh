#!/bin/sh
# Configure the URLs that must respond before and after the reload, one per line.
health_urls=''

set -eu
set -f
export LC_ALL=C
set -- $health_urls
[ "$#" -ge 1 ] && [ "$#" -le 5 ] || { echo 'Set health_urls to 1–5 HTTP or HTTPS URLs.' >&2; exit 2; }
for url do
  case $url in http://?*|https://?*) ;; *) echo 'Health URLs must use HTTP or HTTPS.' >&2; exit 2 ;; esac
done

as_admin() {
  if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo "$@"; fi
}

check_sites() {
  failed=0
  for url do
    if code=$(curl --disable --globoff --silent --show-error --output /dev/null --write-out '%{http_code}' \
      --connect-timeout 3 --max-time 6 -- "$url"); then
      case $code in 2??|3??) printf 'HTTP %s %s\n' "$code" "$url"; continue ;; esac
    fi
    printf 'Health check failed (%s): %s\n' "${code:-no response}" "$url" >&2
    failed=1
  done
  return "$failed"
}

timeout 5s systemctl is-active --quiet nginx.service || { echo 'nginx.service must already be running.' >&2; exit 1; }
echo 'Checking sites before reload'
check_sites "$@" || exit 1
as_admin /usr/sbin/nginx -t
as_admin /usr/bin/systemctl reload nginx.service
timeout 5s systemctl is-active --quiet nginx.service || { echo 'Nginx is not active after reload.' >&2; exit 1; }
echo 'Checking sites after reload'
check_sites "$@"
