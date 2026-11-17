#!/bin/sh
# Enter DNS names, one per line. Each name is checked on HTTPS port 443.
domains=''
warn_days=21

set -eu
export LC_ALL=C
set -f
set -- $domains
[ "$#" -ge 1 ] && [ "$#" -le 10 ] || { echo 'Set domains to 1–10 DNS names.' >&2; exit 2; }
case $warn_days in ''|*[!0-9]*) echo 'Set warn_days to a nonnegative integer.' >&2; exit 2 ;; esac
[ "$warn_days" -le 3650 ] || exit 2
for domain do
  case $domain in -*|.*|*..*|*[!A-Za-z0-9.-]*) echo "Invalid DNS name: $domain" >&2; exit 2 ;; esac
done
command -v openssl >/dev/null || { echo 'OpenSSL is required.' >&2; exit 2; }

status=0
now=$(date +%s)
for domain do
  printf '\n%s\n' "$domain"
  # Check the live endpoint with SNI and keep the leaf even if validation fails.
  if ! session=$(timeout 8s openssl s_client -connect "$domain:443" -servername "$domain" \
    -verify 10 -verify_hostname "$domain" -showcerts -ign_eof </dev/null 2>&1); then
    # Some servers leave the connection open after sending a complete handshake.
    if ! printf '%s\n' "$session" | grep -q 'Verify return code:'; then
      echo 'TLS handshake or certificate validation did not complete.'
      status=1
      continue
    fi
  fi
  verify=$(printf '%s\n' "$session" | sed -n 's/^[[:space:]]*Verify return code: //p' | tail -n 1)
  printf 'Chain and hostname validation: %s\n' "${verify:-unavailable}"
  case $verify in '0 (ok)') ;; *) status=1 ;; esac
  leaf=$(printf '%s\n' "$session" | awk '/^-----BEGIN CERTIFICATE-----$/{show=1} show; /^-----END CERTIFICATE-----$/{exit}')
  if expiration=$(printf '%s\n' "$leaf" | openssl x509 -noout -enddate 2>/dev/null) &&
    epoch=$(date -d "${expiration#notAfter=}" +%s 2>/dev/null); then
    seconds=$((epoch - now))
    if [ "$seconds" -lt 0 ]; then
      printf 'Expiration: %s (expired)\n' "${expiration#notAfter=}"
    else
      printf 'Expiration: %s (%s whole days remaining)\n' "${expiration#notAfter=}" "$((seconds / 86400))"
    fi
    if [ "$seconds" -le "$((warn_days * 86400))" ]; then
      echo "Certificate expires within $warn_days days or has already expired."
      status=1
    fi
  else
    echo 'Could not read the leaf certificate expiration.'
    status=1
  fi
done

printf '\nLocal certificate renewal timers (where present)\n'
timeout 5s systemctl list-timers --all --no-pager 'certbot*' 'snap.certbot.*' 'acme*' 'lego*' 2>/dev/null ||
  echo 'systemd timer status is unavailable.'
exit "$status"
