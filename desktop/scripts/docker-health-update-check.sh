#!/bin/sh
# Report Docker container health and registry image changes.
# Registry comparison adapted from transformable-backend's container inventory.
# Uses the SSH user's Docker context and registry credentials.
# Checks the configured tag without pulling images or changing containers.

if ! command -v python3 >/dev/null 2>&1; then
  printf '%s\n' 'Python 3 is required.' >&2
  exit 1
fi

exec python3 -I - <<'TRANSFORMABLE_DOCKER_PY'
import json
import re
import subprocess
import sys
import time

DEADLINE = time.monotonic() + 100
MAX_CONTAINERS = 100


def command(args, seconds=15):
    remaining = DEADLINE - time.monotonic()
    if remaining <= 0:
        return None
    try:
        result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                universal_newlines=True, timeout=min(seconds, remaining), check=False)
        if result.returncode or len(result.stdout) > 2_000_000:
            return None
        return result.stdout
    except (OSError, UnicodeError, subprocess.TimeoutExpired):
        return None


def document(args, seconds=15):
    output = command(args, seconds)
    if output is None:
        return None
    try:
        return json.loads(output)
    except (ValueError, TypeError):
        return None


def registry_manifest(image):
    manifest = document(['docker', 'buildx', 'imagetools', 'inspect', '--raw', image], 30)
    if not isinstance(manifest, dict):
        # Rootless Docker installations do not always include the Buildx plugin.
        manifest = document(['docker', 'manifest', 'inspect', image], 30)
    return manifest


def registry_config(image, platform):
    if not image or '@sha256:' in image or image.startswith('sha256:'):
        return None, 'pinned_or_local_image'
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}', image):
        return None, 'invalid_image_reference'
    manifest = registry_manifest(image)
    if not isinstance(manifest, dict):
        return None, 'registry_unavailable'
    if isinstance(manifest.get('manifests'), list):
        if not platform.get('os') or not platform.get('architecture'):
            return None, 'platform_unavailable'
        matches = [item for item in manifest['manifests'] if
            isinstance(item, dict) and isinstance(item.get('platform'), dict) and
            all(item['platform'].get(key) == value for key, value in platform.items() if value)]
        selected = matches[0] if len(matches) == 1 else None
        digest = selected.get('digest') if selected else None
        if not isinstance(digest, str) or not re.fullmatch(r'sha256:[a-f0-9]{64}', digest):
            return None, 'platform_unavailable'
        repository = image.split('@')[0]
        # Use a digest-only reference; keep registry ports but remove the image tag.
        if ':' in repository.rsplit('/', 1)[-1]:
            repository = repository.rsplit(':', 1)[0]
        manifest = registry_manifest(repository + '@' + digest)
    config = manifest.get('config') if isinstance(manifest, dict) else None
    digest = config.get('digest') if isinstance(config, dict) else None
    if not isinstance(digest, str) or not re.fullmatch(r'sha256:[a-f0-9]{64}', digest):
        return None, 'manifest_unavailable'
    return digest, None


def inspect(kind, identifier):
    rows = document(['docker', kind, 'inspect', identifier])
    return rows[0] if isinstance(rows, list) and rows and isinstance(rows[0], dict) else {}


def inventory():
    ids = command(['docker', 'ps', '-aq', '--no-trunc'])
    if ids is None:
        print('Docker is unavailable. Check the SSH user’s Docker context and daemon access.', file=sys.stderr)
        return 1

    listed = ids.splitlines()
    valid = [identifier for identifier in listed if re.fullmatch(r'[a-f0-9]{64}', identifier)]
    rows = []
    cache = {}
    for identifier in valid[:MAX_CONTAINERS]:
        if time.monotonic() >= DEADLINE:
            break
        item = inspect('container', identifier)
        if not item:
            rows.append(dict(id=identifier, state='unknown', reason='inspect_unavailable'))
            continue
        state = item.get('State') or {}
        reference = (item.get('Config') or {}).get('Image', '')
        image_id = item.get('Image', '')
        row = dict(name=item.get('Name', '').lstrip('/'), state=state.get('Status', 'unknown'),
                   health=(state.get('Health') or {}).get('Status', 'no_healthcheck'),
                   restarts=item.get('RestartCount'), exit_code=state.get('ExitCode'), image=reference)
        if not state.get('Running'):
            row['image_status'] = 'not_running'
        elif not re.fullmatch(r'sha256:[a-f0-9]{64}', image_id):
            row.update(image_status='unknown', reason='image_id_unavailable')
        else:
            image = inspect('image', image_id)
            platform = {key.lower(): image[key] for key in ('Os', 'Architecture', 'Variant') if image.get(key)}
            key = (reference, tuple(sorted(platform.items())))
            if key not in cache:
                cache[key] = registry_config(reference, platform)
            remote, reason = cache[key]
            if reason:
                row.update(image_status='unknown', reason=reason)
            else:
                row['image_status'] = 'current' if remote == image_id else 'update_available'
        rows.append(row)

    omitted = len(listed) - len(rows)
    print(json.dumps(dict(containers=rows, omitted=omitted), indent=2))
    return 0


sys.exit(inventory())
TRANSFORMABLE_DOCKER_PY
