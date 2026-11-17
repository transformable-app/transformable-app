#!/bin/sh
# Ported from transformable-backend's SystemUpdateRecipe.
# Refresh APT indexes and report available upgrades and service status.
# Use the SSH terminal if sudo needs a password.

recipe_source() {
cat <<'TRANSFORMABLE_UPDATE_RECIPE'
#!/bin/bash

# System Update Check Script
set -e  # Exit on any error

# Ensure we're running as root or have sudo access
if [ "$EUID" -ne 0 ]; then
    echo "ERROR: This script must be run as root" >&2
    exit 1
fi

# Initialize results array
declare -A results

# Refresh before the package observations. Details fail closed if refresh fails.
if timeout 30 apt update -qq >/dev/null 2>&1; then
    results[repository_access]="true"
else
    results[repository_access]="false"
fi

# Check Ubuntu version
results[ubuntu_version]=$(lsb_release -r -s 2>/dev/null || echo "unknown")

# Check package updates
if upgradable_output=$(apt list --upgradable 2>/dev/null); then
    results[package_updates]=$(printf '%s\n' "$upgradable_output" | awk '/upgradable/{count++} END {print count+0}')
else
    results[package_updates]="unknown"
fi

# Check for packages that would be kept back (dependency conflicts)
# Use existing package lists to check what packages would be kept back
# This avoids running apt update which could interfere with ongoing operations
results[packages_kept_back]=0
results[distribution_updates]="unknown"
if upgrade_simulation=$(LC_ALL=C apt upgrade --dry-run 2>/dev/null); then
    results[packages_kept_back]=$(printf '%s\n' "$upgrade_simulation" | grep -E "kept back|not upgraded" | wc -l)

    # Count installed packages upgraded by full-upgrade but held back by upgrade.
    if full_upgrade_simulation=$(LC_ALL=C apt full-upgrade --dry-run 2>/dev/null); then
        results[distribution_updates]=$(printf '%s\n' "$upgrade_simulation" '---' "$full_upgrade_simulation" |
            awk '
                /^---$/ { full_upgrade = 1; next }
                $1 == "Inst" && $3 ~ /^\[/ {
                    if (!full_upgrade) regular[$2] = 1
                    else if (!($2 in regular)) additional[$2] = 1
                }
                END { for (package in additional) count++; print count+0 }
            ')
    fi
fi

# Check for stuck updates
results[stuck_updates]=$(dpkg --audit 2>/dev/null | wc -l || echo "0")

# Read the effective settings across all APT configuration files.
read_automatic_updates_config() {
    local settings
    periodic_enabled=1
    update_interval=0
    upgrade_interval=0
    automatic_reboot=false
    reboot_time=
    settings=$(apt-config shell periodic_enabled APT::Periodic::Enable \
        update_interval APT::Periodic::Update-Package-Lists \
        upgrade_interval APT::Periodic::Unattended-Upgrade \
        automatic_reboot Unattended-Upgrade::Automatic-Reboot \
        reboot_time Unattended-Upgrade::Automatic-Reboot-Time) || return
    # apt-config shell returns shell-quoted assignments for the requested keys.
    eval "$settings"
}

apt_enabled() (
    shopt -s nocasematch
    case "$1" in
        1|true|yes|on|enable|enabled) return 0 ;;
        *) return 1 ;;
    esac
)

positive_number() {
    [[ "$1" =~ ^[0-9]*[1-9][0-9]*$ ]]
}

active_interval() {
    [[ "$1" == always || "$1" =~ ^[0-9]*[1-9][0-9]*[smhd]?$ ]]
}

automatic_updates_configured() {
    positive_number "$periodic_enabled" && active_interval "$update_interval" && active_interval "$upgrade_interval"
}

unattended_upgrades_installed() {
    local status
    status=$(dpkg-query -W -f='${Status}' unattended-upgrades 2>/dev/null) && [[ "$status" == *" ok installed" ]]
}

read_automatic_updates_config
results[automatic_updates]="false"
results[unattended_upgrades_installed]="false"
results[auto_reboot]="false"
if automatic_updates_configured; then results[automatic_updates]="true"; fi
if unattended_upgrades_installed; then results[unattended_upgrades_installed]="true"; fi
if apt_enabled "$automatic_reboot"; then results[auto_reboot]="true"; fi

# Check unattended-upgrades service
if systemctl is-active --quiet unattended-upgrades 2>/dev/null; then
    results[unattended_upgrades_running]="true"
else
    results[unattended_upgrades_running]="false"
fi

# Check for stuck apt/dpkg processes
results[stuck_processes]=$(ps aux | grep -E "apt|dpkg" | grep -v grep | wc -l || echo "0")

# Check apt/dpkg lock status (more accurate detection)
apt_locked=false

# Check if lock files exist AND are being held by active processes
if [ -f "/var/lib/apt/lists/lock" ]; then
    # Check if the lock is held by an active process
    lock_pid=$(lsof -t "/var/lib/apt/lists/lock" 2>/dev/null | head -1)
    if [ -n "$lock_pid" ] && kill -0 "$lock_pid" 2>/dev/null; then
        apt_locked=true
    fi
fi

if [ -f "/var/cache/apt/archives/lock" ]; then
    lock_pid=$(lsof -t "/var/cache/apt/archives/lock" 2>/dev/null | head -1)
    if [ -n "$lock_pid" ] && kill -0 "$lock_pid" 2>/dev/null; then
        apt_locked=true
    fi
fi

if [ -f "/var/lib/dpkg/lock" ]; then
    lock_pid=$(lsof -t "/var/lib/dpkg/lock" 2>/dev/null | head -1)
    if [ -n "$lock_pid" ] && kill -0 "$lock_pid" 2>/dev/null; then
        apt_locked=true
    fi
fi

# Also check if apt or dpkg processes are actually running
if pgrep -f "apt|dpkg" >/dev/null 2>&1; then
    apt_locked=true
fi

if [ "$apt_locked" = true ]; then
    results[apt_dpkg_locked]="true"
else
    results[apt_dpkg_locked]="false"
fi

# Check unattended-upgrades recent activity
results[recent_activity]=$(find /var/log/unattended-upgrades/ -name "*.log" -mtime -7 2>/dev/null | wc -l || echo "0")

# Check reboot requirement (simpler but more accurate)
reboot_needed=false

# Check if /var/run/reboot-required exists
if [ -f "/var/run/reboot-required" ]; then
    # Check if kernel was updated and running kernel is different
    current_kernel=$(uname -r)
    installed_kernels=$(dpkg -l | grep "linux-image" | grep "^ii" | awk '{print $2}' | sed 's/linux-image-//' | sort -V | tail -1)

    if [ -n "$installed_kernels" ] && [ "$current_kernel" != "$installed_kernels" ]; then
        reboot_needed=true
    fi
fi

# Set reboot_required based on actual need
if [ "$reboot_needed" = true ]; then
    results[reboot_required]="true"
else
    results[reboot_required]="false"
fi

# Check repository terms
results[pending_terms]=$(apt list --upgradable 2>/dev/null | grep -c "WARNING" | tr -d '\n' || echo "0")

# Check interactive scripts
results[interactive_scripts]=$(dpkg --audit 2>/dev/null | grep -c "interactive" | tr -d '\n' || echo "0")

# Check broken packages
results[broken_packages]=$(dpkg --audit 2>/dev/null | wc -l | tr -d '\n' || echo "0")

# Check system uptime
results[system_uptime]=$(uptime -p 2>/dev/null | sed "s/up //" || echo "unknown")

# Check disk space (calculate free space percentage)
disk_info=$(df / | awk 'NR==2 {print $2, $3, $4}' 2>/dev/null)
if [ -n "$disk_info" ]; then
    total=$(echo "$disk_info" | awk '{print $1}')
    used=$(echo "$disk_info" | awk '{print $2}')
    free=$(echo "$disk_info" | awk '{print $3}')

    if [ "$total" -gt 0 ] 2>/dev/null; then
        # Calculate free space percentage
        free_percent=$(( (free * 100) / total ))
        results[free_space_percent]="$free_percent"
    else
        results[free_space_percent]="0"
    fi
else
    results[free_space_percent]="0"
fi

# Check memory usage
results[memory_usage_percent]=$(free | awk 'NR==2 {printf "%.1f", $3*100/$2}' 2>/dev/null || echo "unknown")

# Check load average
results[load_average]=$(uptime | awk -F"load average:" '{ print $2 }' | sed "s/,//g" 2>/dev/null || echo "unknown")

# Check services
results[cron_running]=$(systemctl is-active --quiet cron && echo "true" || echo "false")
results[ssh_running]=$(systemctl is-active --quiet ssh && echo "true" || echo "false")
results[nginx_running]=$(systemctl is-active --quiet nginx && echo "true" || echo "false")
results[apache2_running]=$(systemctl is-active --quiet apache2 && echo "true" || echo "false")
results[snap_running]=$(systemctl is-active --quiet snapd && echo "true" || echo "false")
results[ufw_active]=$(ufw status | grep -q "Status: active" && echo "true" || echo "false")
results[fail2ban_running]=$(systemctl is-active --quiet fail2ban && echo "true" || echo "false")
results[rsyslog_running]=$(systemctl is-active --quiet rsyslog && echo "true" || echo "false")
results[systemd_resolved_running]=$(systemctl is-active --quiet systemd-resolved && echo "true" || echo "false")
results[timesyncd_running]=$(systemctl is-active --quiet systemd-timesyncd && echo "true" || echo "false")

# Check MongoDB installation and runtime health.
if command -v mongod >/dev/null 2>&1; then
    results[mongodb_installed]="true"

    if command -v mongosh >/dev/null 2>&1 \
        && systemctl is-active --quiet mongod \
        && timeout 15s mongosh --quiet --eval 'db.runCommand({ ping: 1 }).ok === 1' 2>/dev/null | grep -q true; then
        results[mongodb_running]="true"
    else
        results[mongodb_running]="false"
    fi
else
    results[mongodb_installed]="false"
    results[mongodb_running]="false"
fi

# Comprehensive Docker status check
# Check for rootless Docker first (for forge user)
FORGE_HOME=$(getent passwd forge 2>/dev/null | cut -d: -f6)
FORGE_UID=$(id -u forge 2>/dev/null || echo "")
FORGE_XDG_RUNTIME_DIR=""
ROOTLESS_DOCKER_INSTALLED=false
ROOTLESS_DOCKER_RUNNING=false
ROOTLESS_DOCKER_HEALTHY=false
DOCKER_ENV=""

if [ -n "$FORGE_UID" ] && [ -n "$FORGE_HOME" ]; then
    FORGE_XDG_RUNTIME_DIR="/run/user/$FORGE_UID"
    FORGE_PATH="$FORGE_HOME/bin:/usr/local/bin:/usr/bin:/bin"

    # Add iptables directory to PATH if needed
    if [ -d /usr/sbin ] && ! echo "$FORGE_PATH" | grep -q "/usr/sbin"; then
        FORGE_PATH="/usr/sbin:$FORGE_PATH"
    fi

    # Check if rootless Docker is installed
    if [ -f "$FORGE_HOME/bin/dockerd-rootless.sh" ]; then
        ROOTLESS_DOCKER_INSTALLED=true
        results[rootless_docker_installed]="true"

        # Check if rootless Docker process is running
        if pgrep -f "dockerd-rootless" >/dev/null 2>&1; then
            ROOTLESS_DOCKER_RUNNING=true
            results[rootless_docker_process_running]="true"
        else
            results[rootless_docker_process_running]="false"
        fi

        # Check if rootless Docker socket exists
        ROOTLESS_DOCKER_SOCKET="$FORGE_XDG_RUNTIME_DIR/docker.sock"
        if [ -S "$ROOTLESS_DOCKER_SOCKET" ]; then
            results[rootless_docker_socket_exists]="true"

            # Test rootless Docker connectivity
            DOCKER_ENV="export PATH=\"$FORGE_PATH\" && export XDG_RUNTIME_DIR=\"$FORGE_XDG_RUNTIME_DIR\" && export DOCKER_HOST=\"unix://$ROOTLESS_DOCKER_SOCKET\""
            if timeout 30s runuser -u forge -- sh -c "$DOCKER_ENV && docker info" >/dev/null 2>&1; then
                ROOTLESS_DOCKER_HEALTHY=true
                results[rootless_docker_healthy]="true"
            else
                results[rootless_docker_healthy]="false"
            fi
        else
            results[rootless_docker_socket_exists]="false"
        fi

        # Check rootless Docker systemd user service status
        if runuser -u forge -- sh -c "export XDG_RUNTIME_DIR=\"$FORGE_XDG_RUNTIME_DIR\" && systemctl --user is-active --quiet docker.service" 2>/dev/null; then
            results[rootless_docker_service_running]="true"
        else
            results[rootless_docker_service_running]="false"
        fi

        # Check rootless Docker container count
        if [ "$ROOTLESS_DOCKER_HEALTHY" = true ]; then
            ROOTLESS_CONTAINER_COUNT=$(timeout 30s runuser -u forge -- sh -c "$DOCKER_ENV && docker ps -q" 2>/dev/null | wc -l)
            results[rootless_docker_active_containers]="$ROOTLESS_CONTAINER_COUNT"
        else
            results[rootless_docker_active_containers]="0"
        fi
    else
        results[rootless_docker_installed]="false"
        results[rootless_docker_process_running]="false"
        results[rootless_docker_socket_exists]="false"
        results[rootless_docker_healthy]="false"
        results[rootless_docker_service_running]="false"
        results[rootless_docker_active_containers]="0"
    fi
else
    results[rootless_docker_installed]="false"
    results[rootless_docker_process_running]="false"
    results[rootless_docker_socket_exists]="false"
    results[rootless_docker_healthy]="false"
    results[rootless_docker_service_running]="false"
    results[rootless_docker_active_containers]="0"
fi

# Check if Docker is installed and run comprehensive checks (regular Docker)
if command -v docker &> /dev/null || which docker >/dev/null 2>&1 || [ -x "/usr/bin/docker" ] || [ -x "/usr/local/bin/docker" ]; then
    # Docker is available, set installed status
    results[docker_installed]="true"

    # Get Docker version
    docker_version=$(docker --version 2>/dev/null || echo "unknown")
    results[docker_version]="$docker_version"

    # Check if Docker daemon process is running (dockerd or containerd)
    docker_daemon_running=false
    if pgrep -f "dockerd" >/dev/null; then
        docker_daemon_running=true
    fi

    if pgrep -f "containerd" >/dev/null; then
        docker_daemon_running=true
    fi

    # Also try pgrep with different patterns
    if pgrep -f "docker" >/dev/null; then
        docker_daemon_running=true
    fi

    if pgrep -f "container" >/dev/null; then
        docker_daemon_running=true
    fi

    results[docker_daemon_process]="$docker_daemon_running"

    # Check Docker service status (try docker, docker.io, and containerd service names)
    docker_service_running=false
    if systemctl is-active --quiet docker; then
        docker_service_running=true
    elif systemctl is-active --quiet docker.io; then
        docker_service_running=true
    elif systemctl is-active --quiet containerd; then
        docker_service_running=true
    fi
    results[docker_service_running]="$docker_service_running"

    # Check Docker daemon health with timeout
    if timeout 30s docker system info >/dev/null 2>&1; then
        results[docker_daemon_healthy]="true"
    else
        results[docker_daemon_healthy]="false"
    fi

    # Check container status
    container_count=$(docker ps -q | wc -l)
    results[docker_active_containers]="$container_count"

    starting_containers=$(docker ps --filter "status=created" --filter "status=restarting" -q | wc -l)
    results[docker_starting_containers]="$starting_containers"

    # Check docker-compose availability
    if command -v docker-compose >/dev/null 2>&1; then
        results[docker_compose_available]="true"
    else
        results[docker_compose_available]="false"
    fi

    # Overall Docker status - check both regular and rootless Docker
    docker_healthy=false

    # If rootless Docker is healthy, use that
    if [ "$ROOTLESS_DOCKER_HEALTHY" = true ]; then
        docker_healthy=true
    # Otherwise check regular Docker
    elif [ "$docker_daemon_running" = true ] && [ "$docker_service_running" = true ]; then
        if timeout 30s docker system info >/dev/null 2>&1; then
            docker_healthy=true
        fi
    fi

    # Check for stuck containers (only if Docker is healthy)
    if [ "$docker_healthy" = true ]; then
        if [ "$ROOTLESS_DOCKER_HEALTHY" = true ]; then
            # Check rootless Docker containers
            ROOTLESS_STARTING=$(timeout 30s runuser -u forge -- sh -c "$DOCKER_ENV && docker ps --filter 'status=created' --filter 'status=restarting' -q" 2>/dev/null | wc -l)
            if [ "$ROOTLESS_STARTING" -gt 0 ]; then
                docker_healthy=false
            fi
        else
            # Check regular Docker containers
            if [ "$starting_containers" -gt 0 ]; then
                docker_healthy=false
            fi
        fi
    fi

    if [ "$docker_healthy" = true ]; then
        if [ "$ROOTLESS_DOCKER_HEALTHY" = true ]; then
            results[docker_status]="healthy_rootless"
        else
            results[docker_status]="healthy"
        fi
    else
        if [ "$ROOTLESS_DOCKER_INSTALLED" = true ] && [ "$ROOTLESS_DOCKER_RUNNING" != true ]; then
            results[docker_status]="rootless_not_running"
        elif [ "$ROOTLESS_DOCKER_INSTALLED" = true ]; then
            results[docker_status]="rootless_unhealthy"
        else
            results[docker_status]="unhealthy"
        fi
    fi

else
    results[docker_installed]="false"
    # If rootless Docker is installed but not regular Docker, still mark as installed
    if [ "$ROOTLESS_DOCKER_INSTALLED" = true ]; then
        results[docker_status]="rootless_installed"
    else
        results[docker_status]="not_installed"
    fi
fi

# Check logrotate
if [ -f "/etc/logrotate.conf" ]; then
    results[logrotate_configured]="true"
else
    results[logrotate_configured]="false"
fi

# Collect structured package details with the system Python (no automatic installation).
if [ -x /usr/bin/python3 ]; then
    package_details=$(timeout 60s /usr/bin/python3 -I - "${results[repository_access]}" 5000 2097152 <<'TRANSFORMABLE_PACKAGES_PY'
#!/usr/bin/python3
"""Read APT candidates without changing package selections or installing software."""

import json
import re
import sys


def failure(code):
    return {"schema_version": 1, "status": "error", "error_code": code}


def encode(value):
    return json.dumps(value, ensure_ascii=True, separators=(",", ":"))


def collect(cache, compare, max_rows, max_bytes):
    rows = []
    count = 0
    size = 256  # Reserve the envelope and the PHP encoder's whitespace.
    limited = False
    packages = sorted(cache, key=lambda package: (
        package.shortname, package.installed.architecture if package.installed else package.architecture()))
    for package in packages:
        installed, candidate = package.installed, package.candidate
        if installed is None or candidate is None or compare(candidate.version, installed.version) <= 0:
            continue
        row = {"name": package.shortname, "architecture": installed.architecture,
               "installed_version": installed.version, "available_version": candidate.version}
        for key, length in (("name", 200), ("architecture", 40), ("installed_version", 512), ("available_version", 512)):
            value = row[key]
            if not isinstance(value, str) or not value or len(value) > length or re.search(r"[^\x21-\x7e]", value):
                raise ValueError("Invalid package field")
        if (not re.fullmatch(r"[a-z0-9][a-z0-9+.-]*", row["name"])
                or not re.fullmatch(r"[a-z0-9][a-z0-9-]*", row["architecture"])
                or any(not re.fullmatch(r"[0-9][a-zA-Z0-9.+:~\-]*", row[key])
                       for key in ("installed_version", "available_version"))):
            raise ValueError("Invalid package identity or version")
        count += 1
        row_bytes = len(encode(row)) + 12
        if limited or len(rows) >= max_rows or size + row_bytes > max_bytes:
            limited = True
            continue
        rows.append(row)
        size += row_bytes
    return {"schema_version": 1, "status": "partial" if limited else "ready", "package_count": count,
            "truncated": limited, "packages": rows}


def main():
    if sys.argv[1] != "true":
        return failure("collection_failed")
    try:
        import apt
        import apt_pkg
    except ImportError:
        return failure("collector_unavailable")
    try:
        return collect(apt.Cache(), apt_pkg.version_compare, int(sys.argv[2]), int(sys.argv[3]))
    except Exception:
        return failure("collection_failed")


if __name__ == "__main__":
    print(encode(main()))
TRANSFORMABLE_PACKAGES_PY
    ) || package_details='{"schema_version":1,"status":"error","error_code":"collection_failed"}'

    # NUL-delimited scalar values and a single JSON line avoid shell/argument size limits.
    {
        printf '%s\n' "$package_details"
        for key in "${!results[@]}"; do
            printf '%s\0%s\0' "$key" "${results[$key]}"
        done
    } | /usr/bin/python3 -I -c '
import json, sys
details = json.loads(sys.stdin.buffer.readline().decode("utf-8"))
values = sys.stdin.buffer.read().decode("utf-8").split("\0")[:-1]
result = dict(zip(values[::2], values[1::2]))
result["package_details"] = details
if details.get("status") in ("ready", "partial"):
    result["package_updates"] = str(details["package_count"])
print("TRANSFORMABLE_SYSTEM_UPDATES_BEGIN")
print(json.dumps(result, ensure_ascii=True, separators=(",", ":")))
print("TRANSFORMABLE_SYSTEM_UPDATES_END")
'
    exit 0
fi

# Legacy scalar output remains available on servers without the system Python.
# Output results
# Build complete JSON output in memory first, then output all at once
# This ensures the JSON is output as a single block for easier parsing
keys_array=($(printf "%s\\n" "${!results[@]}" | sort))
total=${#keys_array[@]}
count=0

# Build JSON output
json_output="{"
for key in "${keys_array[@]}"; do
    value="${results[$key]}"

    # Clean up the value: remove newlines, extra spaces, and ensure it's JSON-safe
    clean_value=$(echo "$value" | tr -d '\n\r' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//' | sed 's/"/\\"/g')

    count=$((count + 1))

    if [ $count -eq $total ]; then
        # Last item - no comma
        json_output="${json_output}\n  \"$key\": \"$clean_value\""
    else
        # Not last item - add comma
        json_output="${json_output}\n  \"$key\": \"$clean_value\","
    fi
done
json_output="${json_output}\n}"

# Output the complete JSON all at once to stdout using printf (more portable than echo -e)
printf 'TRANSFORMABLE_SYSTEM_UPDATES_BEGIN\n'
printf "%b\n" "$json_output"
printf 'TRANSFORMABLE_SYSTEM_UPDATES_END\n'
TRANSFORMABLE_UPDATE_RECIPE
}
recipe=$(recipe_source) || exit 1

if [ "$(id -u)" -eq 0 ]; then
  exec bash -c "$recipe"
fi
exec sudo bash -c "$recipe"
