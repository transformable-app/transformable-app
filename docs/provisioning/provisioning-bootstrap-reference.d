# App-server bootstrap reference

This document preserves useful behavior from a previously reviewed server bootstrap script.
It also records differences from Desktop provisioning.
It is a sanitized reference, not a complete copy or an executable installer.
The original download contained credentials, keys, callbacks, and values for one server.
This document does not preserve those values or the tokenized download link.

## Source and current implementation

The source was a generated script from an external provisioning service.
The reviewed response contained approximately 1,172 lines.
Its general OS check accepted Ubuntu 24.04 and 26.04.
A separate check required Ubuntu 24.04 for that specific server.
These observations describe that response, not every provisioning profile.

Desktop implementation: [managed-ssh.cjs](../../desktop/managed-ssh.cjs).
Other reusable maintenance scripts: [desktop/scripts](../../desktop/scripts).

The current Desktop installer targets container apps.
It does not reproduce the complete PHP application-server profile.
Docker, Portainer, Komodo, and Desktop operation recovery are additional Desktop stages.
The supplied bootstrap did not install those container managers.

## Coverage and deferred work

| Bootstrap behavior observed | Desktop coverage | Preserved work for later |
| --- | --- | --- |
| Root check and Ubuntu checks | Implemented with architecture checks; Apps supports root login or elevation through sudo using saved password/key/agent login | Keep separate package qualification for each release and architecture. |
| Package lock waits and APT timeout configuration | Partial: package commands use a lock timeout | Add consistent lock handling to every optional installer. Never kill active package managers. |
| Repository cleanup and signing-key repair | Not copied | Add targeted repairs after explicit diagnostics. Preserve unrelated repositories. |
| Application user, home, Bash, and SSH directories | Implemented with a configurable application user | Add an optional application-user profile with controlled ownership. |
| Provider keys and connection callbacks | Excluded | Use Desktop credentials, verified host keys, and operation checkpoints. |
| SSH daemon configuration and reload | Optional key-only SSH configuration with syntax validation | Add an optional hardening stage with a verified replacement connection. |
| MOTD suppression | Optional | Optional operator preference. |
| IPv4 address preference | Optional | Diagnose network requirements before changing global address selection. |
| 1 GiB swap file and kernel tuning | Optional: 1/2/4/8 GiB on ext4, with active-swap checks | Optional swap profile with disk, filesystem, and existing-swap checks. |
| Initial package upgrades | Optional: reuses the Desktop upgrade recipe | Reuse Desktop upgrade preflight and configuration-preservation policy. |
| Build tools and operational utilities | Optional package group | Add package groups for PHP/Git apps, workers, diagnostics, and backups. |
| UTC timezone and hostname | Configurable | Add explicit host preferences. Preserve existing host identity by default. |
| AWS CLI for amd64/arm64 | Optional, with required version and SHA-256 verification | Optional backup tooling with artifact verification. |
| Cleanup of old provider files | Excluded | Add retention for Desktop-owned run files and logs only. |
| Sudo and service-control rules | Not copied | Design permissions for optional management users. Do not copy broad rules blindly. |
| Server deploy key and source-control trust | Optional deploy-key generation and public-key display; host trust remains explicit | Generate a dedicated key and verify source-control host fingerprints. |
| Git author identity | Optional operator-supplied identity | Collect operator values. Never copy the original identity. |
| UFW rules for 22/80/443 and firewall enablement | Optional, using the actual remote SSH port | Use the actual SSH port. Preserve existing rules and verify reconnection. |
| PHP 8.5 and extensions | Optional PHP 8.3/8.4/8.5 profile; package qualification remains required | Optional PHP profile with per-release package qualification. |
| Composer | Optional, with installer hash verification | Optional PHP profile with verified installer/artifact integrity. |
| PHP CLI/FPM configuration and pool ownership | Optional profile with selected application user | Preserve the application-user and security configuration described below. |
| Nginx upstream repository and tuning | Partial: Ubuntu Nginx package and minimal proxy configuration | Add optional upstream package policy and tested tuning. |
| Nginx catch-all host and TLS configuration | Optional HTTP catch-all; app TLS uses ACME, without the supplied private key | Add a default host that rejects unknown names. Generate any required local certificate per host. |
| Trusted proxy/CDN address ranges | Not copied | Maintain verified ranges separately. Never trust arbitrary forwarded headers. |
| Node.js 22 and global JavaScript tools | Optional Node 22/24/26 with optional global tools | Reuse bundled Node upgrade scripts. Add tools only when an app requires them. |
| MySQL 8.4, users, initial database, and tuning | Optional Ubuntu MySQL package, scoped localhost user and database | Optional host database profile with local access and scoped credentials. |
| Redis and Memcached | Optional, bound to localhost | Optional private-network or localhost services. |
| Supervisor startup | Optional | Optional worker profile with process-specific ownership. |
| Security-only unattended upgrades | Optional | Reuse backend script behavior through a Desktop stage with an explicit user choice. |
| Automatic restart policy | Partial: existing Desktop upgrade recipe handles restarts | Keep scheduled-update policy separate from certificate renewal. |
| Log rotation and ownership | Optional Desktop log rotation | Add bounded retention and correct service-user ownership. |
| `fs.protected_regular` relaxation | Excluded | Retain the OS protection. Solve any compatibility problem narrowly. |
| Provider completion marker | Excluded | Desktop uses its own operation results and stage checkpoints. |

## Optional Desktop profiles

[provisioning-services.cjs](../../desktop/provisioning-services.cjs) implements the optional stages in the coverage table.
The stage implementations preserve current data and restrict database access to localhost.
MySQL uses the Ubuntu package, not a forced conversion of an existing database to MySQL 8.4.
MongoDB retains the bundled installer compatibility gate and rejects Ubuntu 26.04.
AWS CLI requires the selected archive checksum before installation.

The reference fragments below remain explanatory examples.
Live package and service validation remains outstanding for each selected release and architecture.

## Package groups worth preserving

These are observed package choices, not a requirement to install every package.
Package names and availability require validation before implementation.

| Profile | Observed components |
| --- | --- |
| Build and Git | `acl`, `build-essential`, `g++`, `gcc`, `git`, `make`, `pkg-config`, `zip`, `unzip` |
| Operations | `cron`, `curl`, `fail2ban`, `jq`, `ncdu`, `net-tools`, `python3`, `python3-pip`, `rsyslog`, `supervisor`, `ufw`, `uuid-runtime`, `whois`, `zsh` |
| PHP/image dependencies | `libmagickwand-dev`, `libmcrypt4`, `libpcre2-dev`, `libpcre3-dev`, `libpng-dev`, `sqlite3` |
| Mail | `sendmail` |
| JavaScript | Node.js 22, `pm2`, `gulp`, `yarn`, `pnpm`, `bun` |
| Backups | AWS CLI with separate x86_64 and aarch64 downloads |

The response selected PHP 8.5, MySQL 8.4 LTS, and a Redis 8.8.1 package for Ubuntu noble.
Its AWS CLI download selected version 2.22.35.
These values are historical observations. They are not current version recommendations.

Observed PHP extensions included:

```text
fpm cli dev pgsql sqlite3 gd curl imap mysql mbstring xml zip
bcmath soap intl readline gmp imagick redis memcached msgpack igbinary swoole
```

## Reusable fragments and configuration intent

The fragments below are adapted examples for future versioned stages.
The application does not import or execute them.
Every future stage needs preconditions, checkpoints, and postcondition checks.

### Package configuration preservation

The source preserved existing package configuration during upgrades.
Desktop already uses this policy in [updates.cjs](../../desktop/updates.cjs).
A future optional installer can preserve the same command options:

```bash
# Fragment only. The operation runner provides root access and the host lock.
export DEBIAN_FRONTEND=noninteractive
apt-get -o DPkg::Lock::Timeout=300 -o APT::Update::Error-Mode=any update
apt-get -y -o DPkg::Lock::Timeout=300 \
  -o Dpkg::Options::=--force-confold install "$package"
```

The source lock helper waited up to 300 seconds, then continued.
Desktop must report a blocked stage if the package manager cannot acquire its lock.
A timeout does not establish that a remote package operation stopped.

### PHP CLI and FPM profile

The source used these configuration choices:

```ini
; Common PHP configuration
error_reporting = E_ALL
cgi.fix_pathinfo = 0
memory_limit = 512M
date.timezone = UTC
session.upload_progress.enabled = Off

; CLI only
display_errors = On

; FPM only
display_errors = Off
```

The FPM pool used a dedicated application account for its user, group, and socket ownership.
A future Desktop profile must use its selected application user consistently.
The final pool tuning also needs memory and workload qualification.
Reload commands for several PHP versions do not imply that the script installed every version.

### Swap profile

The source created `/swapfile` only when that file did not exist.
It selected 1 GiB, mode `0600`, swappiness `30`, and VFS cache pressure `50`.
A future stage must also examine active swap, `/etc/fstab`, filesystem support, and free space.
The stage must not overwrite an existing swap file or append duplicate configuration.

### Node and backup tooling

The source configured the NodeSource repository for Node.js 22.
Desktop already bundles separate Node 22, 24, and 26 maintenance scripts.
Those scripts are the starting point for a selectable runtime profile.

The AWS CLI architecture mapping was:

```bash
case "$architecture" in
  amd64) aws_arch=x86_64 ;;
  arm64) aws_arch=aarch64 ;;
  *) exit 1 ;;
esac
```

A backup profile needs a pinned artifact, integrity verification, and credentials from main-process storage.
It must not reuse values from a generated provisioning script.

### Nginx, TLS, and proxy trust

The source used the upstream Nginx repository and a package pin priority of `900`.
It provided separate catch-all syntax for newer and older Nginx versions.
Unknown hosts returned `444`, and the TLS catch-all rejected the handshake.
The source also supplied a catch-all certificate and private key.
Desktop must not copy that key. Any local certificate must use a new host-specific key.

The source configured TLS 1.2/1.3, DH parameters, and trusted proxy/CDN ranges.
A later implementation needs version-tested configuration and current trusted-proxy data.
Desktop currently installs only the application and manager proxy blocks with ACME certificates.
Nginx configuration tests must pass before every reload.

### Databases and caches

The source configured MySQL users, an initial application database, connection limits, and log rotation.
It calculated connection limits from RAM, with a minimum of `100`.
It also contained a purge-and-reinstall recovery branch.
A Desktop database installer must not purge an existing database automatically.

The source exposed MySQL beyond localhost and created broad remote database accounts.
It changed Redis and Memcached to listen on all IPv4 addresses.
A Desktop profile must instead collect explicit access requirements and default to local access.
Generated passwords must remain unique and outside logs and backend payloads.

### Scheduled updates, workers, and retention

The source enabled Supervisor and security-only unattended upgrades.
Its periodic APT configuration refreshed indexes, downloaded updates, and applied security upgrades daily.
It selected a seven-day APT cleanup interval.

The source set a `100M` rotation threshold for several service logs.
It also scheduled logrotate every minute and removed old files from provider directories after 30 days.
Desktop needs its own bounded retention policy for owned files.
It must not delete arbitrary user files or copy the provider cleanup paths.

## Acceptance before enabling an optional profile

1. Validate packages on disposable Ubuntu 24.04 and 26.04 hosts.
2. Validate both amd64 and arm64 targets where the profile supports them.
3. Run each stage twice and confirm that the second run preserves existing data.
4. Interrupt SSH and restart Desktop during a stage.
5. Resume the same operation without duplicate remote work.
6. Confirm service readiness and configuration after a reboot.
7. Confirm that credentials do not appear in logs, events, or saved public inventory.
8. Confirm that existing web management workflows remain unchanged.

This reference does not establish live compatibility or complete parity with the source bootstrap.
