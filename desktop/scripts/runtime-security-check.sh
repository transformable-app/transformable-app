#!/bin/sh
# Ported from transformable-backend's ForgeRuntimeCollector.
# Collect host runtime and PHP configuration metadata with system Python.
# Forge deployment roots and Laravel advisory evaluation are external to this recipe.

exec timeout 140s /usr/bin/python3 -I - <<'TRANSFORMABLE_RUNTIME_PY'
import sys
if sys.version_info < (3, 7):
    sys.exit('Python 3.7 or newer is required')
#!/usr/bin/env python3
"""Read bounded runtime metadata. Never import or execute application code."""
import glob
import fnmatch
import itertools
import json
import os
import re
import select
import signal
import stat
import subprocess
import time

PACKAGES = ('next', 'react', 'react-dom', 'react-server-dom-webpack',
            'react-server-dom-parcel', 'react-server-dom-turbopack')
MAX_FILE = 8 * 1024 * 1024
MAX_DIAGNOSTICS = 200
MAX_OUTPUT = 2 * MAX_FILE // 8
STAGES = ('php', 'node', 'php_configuration', 'applications')
STAGE_SECONDS = 35
MAX_DIRECTORIES = 500
RECORD_LIMITS = dict(php=100, node=100, php_configuration=1000, applications=200)
CONFIGURATION_LAYOUT = {
    '/etc/php': ('*/cli/php.ini', '*/fpm/php.ini', '*/cgi/php.ini', '*/apache2/php.ini',
                 '*/cli/conf.d/*.ini', '*/fpm/conf.d/*.ini', '*/cgi/conf.d/*.ini',
                 '*/apache2/conf.d/*.ini', '*/mods-available/*.ini', '*/fpm/php-fpm.conf', '*/fpm/pool.d/*.conf'),
    '/etc/nginx': ('nginx.conf', 'conf.d/*.conf', 'sites-available/*', 'sites-enabled/*'),
    '/etc/apache2': ('apache2.conf', 'ports.conf', 'conf-available/*.conf', 'conf-enabled/*.conf',
                     'mods-available/*.conf', 'mods-enabled/*.conf', 'sites-available/*.conf', 'sites-enabled/*.conf'),
    '/etc/httpd': ('conf/httpd.conf', 'conf.d/*.conf'),
    '/usr/local/etc': ('php.ini', 'php/php.ini', 'php/conf.d/*.ini', 'php-fpm.conf', 'php-fpm.d/*.conf',
                       'nginx/nginx.conf', 'nginx/conf.d/*.conf'),
}


class LimitError(ValueError):
    def __init__(self, reason, limit, value):
        self.reason, self.limit, self.value = reason, limit, value
        super().__init__(reason)


def reason(error):
    if isinstance(error, LimitError):
        return error.reason
    if isinstance(error, PermissionError):
        return 'permission_denied'
    if isinstance(error, FileNotFoundError):
        return 'not_found'
    if isinstance(error, subprocess.TimeoutExpired):
        return 'timeout'
    if isinstance(error, subprocess.CalledProcessError):
        return 'nonzero_exit'
    if isinstance(error, (ValueError, TypeError, KeyError, RecursionError)):
        return 'invalid_metadata'
    return 'io_error'


def safe_target(path):
    # No raw exception, command output, URL, or arbitrary configuration string is returned.
    return path if isinstance(path, str) and len(path) <= 500 and re.fullmatch(r'/[A-Za-z0-9_./+@ -]+', path) else None


class Coverage:
    def __init__(self, selected=None):
        self.selected = selected
        self.deadline = float('inf')
        self.stages = {stage: dict(state='not_checked', inspected=0, skipped=0, failed=0, omitted=0)
                       for stage in STAGES + ('containers', 'live_workers')}
        self.diagnostics = []
        self.omitted = 0
        self.errors = set()

    def gap(self, stage, code, target=None, error=None, limit=None, value=None, omitted=0):
        self.errors.add(code)
        row = self.stages[stage]
        row['state'] = 'partial'
        if omitted == 'unknown' or row['omitted'] == 'unknown':
            row['omitted'] = 'unknown'
        else:
            row['omitted'] += omitted
        item = dict(stage=stage, target=safe_target(target), reason=reason(error) if error else 'discovery_limit',
                    limit=limit, configured_value=value)
        if isinstance(error, LimitError):
            item.update(limit=error.limit, configured_value=error.value)
        if len(self.diagnostics) < MAX_DIAGNOSTICS:
            self.diagnostics.append(item)
        else:
            self.omitted += 1

    def failure(self, stage, code, target, error, command_failure=False):
        self.stages[stage]['failed'] += 1
        if command_failure and isinstance(error, FileNotFoundError):
            error = LimitError('missing_command', None, None)
        elif isinstance(error, subprocess.TimeoutExpired):
            error = LimitError('timeout', 'command_seconds', 8)
        self.gap(stage, code, getattr(error, 'target', None) or target, error)

    def finish(self, stage):
        row = self.stages[stage]
        if row['failed'] and not row['inspected']:
            row['state'] = 'failed'
        elif row['state'] != 'partial':
            row['state'] = 'complete'

    def projection(self):
        for stage in self.stages:
            if self.stages[stage]['state'] != 'not_checked':
                continue
            for key in ('inspected', 'skipped', 'failed', 'omitted'):
                self.stages[stage][key] = 'unknown'
        return dict(version=1, stages=self.stages, diagnostics=self.diagnostics,
                    diagnostics_omitted=self.omitted, diagnostic_limit=MAX_DIAGNOSTICS)



def safe_version(value):
    # Dependency specifications can contain authenticated Git URLs. Never send those to Forge logs.
    return value if isinstance(value, str) and re.fullmatch(r'[v~^<>=\d][\dA-Za-z.*+^~<>=| -]{0,99}', value) else 'unresolved'


def read_text(path):
    try:
        descriptor = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
        with os.fdopen(descriptor, encoding='utf-8', errors='replace') as handle:
            info = os.fstat(handle.fileno())
            if not stat.S_ISREG(info.st_mode):
                raise ValueError('metadata must be a regular file')
            if info.st_size > MAX_FILE:
                raise LimitError('oversized_file', 'file_bytes', MAX_FILE)
            data = handle.read(MAX_FILE + 1)
            if len(data.encode('utf-8')) > MAX_FILE:
                raise LimitError('oversized_file', 'file_bytes', MAX_FILE)
            return data
    except (OSError, ValueError, RecursionError) as error:
        error.target = path
        raise


def read_json(path):
    try:
        data = json.loads(read_text(path))
        if not isinstance(data, dict):
            raise ValueError('metadata must be an object')
        return data
    except (OSError, ValueError, RecursionError) as error:
        error.target = path
        raise


def switch(value):
    value = value.split(';', 1)[0].strip().strip('\"\'').lower()
    if value in ('0', 'off', 'false', 'no', ''):
        return 'disabled'
    if value in ('1', 'on', 'true', 'yes'):
        return 'enabled'
    return 'unknown'


def ini_record(path, coverage=None):
    kind = 'fpm_pool' if '/pool.d/' in path else ('web_override' if path.endswith('.conf') or any(part in path for part in ('/nginx/', '/apache2/', '/httpd/')) or os.path.basename(path) in ('.htaccess', '.user.ini') else 'ini')
    result = dict(path=path, kind=kind, readable=True, values=[], loaded_by=[])
    try:
        for line in read_text(path).splitlines():
            if re.match(r'^\s*[;#]', line):
                continue
            match = re.match(r'^\s*session\.upload_progress\.enabled\s*=\s*(.*?)\s*$', line, re.I)
            if not match:
                match = re.search(r'php_(?:admin_)?(?:value|flag)\s*(?:\[\s*session\.upload_progress\.enabled\s*\]\s*=|\s+session\.upload_progress\.enabled\s+)\s*(.*)', line, re.I)
            if not match and re.search(r'\bPHP_(?:ADMIN_)?VALUE\b', line):
                match = re.search(r'session\.upload_progress\.enabled\s*=\s*([^\s;\"\']+)', line, re.I)
            if match:
                if len(result['values']) >= 100:
                    if coverage:
                        coverage.gap('php_configuration', 'inventory_truncated', path, LimitError('output_limit', 'configuration_values', 100))
                    break
                result['values'].append(switch(match[1]))
    except (OSError, ValueError) as error:
        result['readable'] = False
        if coverage:
            coverage.failure('php_configuration', 'configuration_unreadable', path, error)
    return result


def command(args):
    env = {'PATH': '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'LANG': 'C', 'HOME': '/nonexistent'}
    with subprocess.Popen(args, env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          start_new_session=True) as process:
        deadline = time.monotonic() + 8
        output = bytearray()
        try:
            while True:
                if time.monotonic() >= deadline:
                    raise subprocess.TimeoutExpired(args, 8)
                ready, _, _ = select.select([process.stdout], [], [], 0.1)
                if not ready:
                    continue
                block = os.read(process.stdout.fileno(), 65536)
                if not block:
                    break
                output.extend(block)
                if len(output) > 2 * MAX_FILE:
                    raise LimitError('output_limit', 'command_output_bytes', 2 * MAX_FILE)
            code = process.wait(timeout=max(0.1, deadline - time.monotonic()))
            if code:
                raise subprocess.CalledProcessError(code, args)
            return output.decode('utf-8', 'replace')
        except BaseException:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait()
            raise


def unique_packages(packages):
    unique = {}
    for package in packages:
        package['version'] = safe_version(package['version'])
        unique.setdefault((package['name'], package['version'], package['source']), package)
    return list(unique.values())


def lock_packages(path, filename, coverage=None):
    found = []
    if filename == 'package-lock.json':
        data = read_json(os.path.join(path, filename))
        package_map = data.get('packages', {})
        if not isinstance(package_map, dict):
            raise ValueError('invalid lockfile packages')
        for key, value in package_map.items():
            name = key.split('node_modules/')[-1]
            if name in PACKAGES and isinstance(value, dict):
                found.append(dict(name=name, version=value.get('version', ''), source='package-lock'))
        def dependencies(items, depth=0):
            if depth > 20:
                if coverage:
                    coverage.gap('applications', 'inventory_truncated', os.path.join(path, filename), LimitError('discovery_limit', 'lock_dependency_depth', 20), omitted='unknown')
                return
            if not isinstance(items, dict):
                return
            for name, value in items.items():
                if not isinstance(value, dict):
                    continue
                if name in PACKAGES:
                    found.append(dict(name=name, version=value.get('version', ''), source='package-lock'))
                dependencies(value.get('dependencies'), depth + 1)
        dependencies(data.get('dependencies'))
    else:
        text = read_text(os.path.join(path, filename))
        source = 'pnpm-lock' if filename == 'pnpm-lock.yaml' else 'yarn-lock'
        for name in PACKAGES:
            if source == 'pnpm-lock':
                pattern = r"^\s{2,4}['\"]?/?" + re.escape(name) + r"(?:@|/)(\d+\.\d+\.\d+(?:-[\w.-]+)?)(?:[^\n]*):\s*$"
                versions = re.findall(pattern, text, re.M)
            else:
                pattern = r"^['\"]?" + re.escape(name) + r"@[^\n]+:\s*\n\s+version\s+['\"]([^'\"]+)"
                versions = re.findall(pattern, text, re.M)
            found.extend(dict(name=name, version=v, source=source) for v in versions)
    found = unique_packages(found)
    if len(found) > 200 and coverage:
        coverage.gap('applications', 'inventory_truncated', os.path.join(path, filename), LimitError('output_limit', 'lock_packages', 200), omitted=0)
    return found[:200]


def application(path, coverage=None):
    def metadata(filename):
        if os.path.commonpath([os.path.realpath(filename), os.path.realpath(path)]) != os.path.realpath(path):
            raise ValueError('metadata outside deployment')
        return read_json(filename)
    def budget():
        if coverage and time.monotonic() >= coverage.deadline:
            raise LimitError('timeout', 'stage_seconds', STAGE_SECONDS)
    budget()
    manifest = metadata(os.path.join(path, 'package.json'))
    found = []
    for name in PACKAGES:
        candidates = [os.path.join(path, 'node_modules', name, 'package.json')]
        matches = list(itertools.islice(glob.iglob(os.path.join(path, 'node_modules', '.pnpm', name + '@*', 'node_modules', name, 'package.json')), 101))
        if len(matches) > 100 and coverage:
            coverage.gap('applications', 'inventory_truncated', path, LimitError('discovery_limit', 'installed_candidates_per_package', 100), omitted='unknown')
        candidates += matches[:100]
        for candidate in candidates:
            budget()
            if os.path.isfile(candidate):
                data = metadata(candidate)
                if data.get('name') == name:
                    found.append(dict(name=name, version=data.get('version', ''), source='installed'))
    for filename in ('package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'):
        budget()
        if os.path.isfile(os.path.join(path, filename)):
            if os.path.commonpath([os.path.realpath(os.path.join(path, filename)), os.path.realpath(path)]) != os.path.realpath(path):
                raise ValueError('lockfile outside deployment')
            found += lock_packages(path, filename, coverage)
    # Keep each evidence source. A patched lockfile must not hide a vulnerable installed package.
    for name in PACKAGES:
        for section in ('dependencies', 'devDependencies', 'optionalDependencies'):
            dependencies = manifest.get(section, {})
            if not isinstance(dependencies, dict):
                raise ValueError('invalid manifest dependencies')
            version = dependencies.get(name)
            if isinstance(version, str):
                found.append(dict(name=name, version=version, source='declared'))
    found = unique_packages(found)
    if len(found) > 200 and coverage:
        coverage.gap('applications', 'inventory_truncated', path, LimitError('output_limit', 'application_packages', 200), omitted=0)
    return dict(path=path, app_router=True if any(os.path.isdir(os.path.join(path, part)) for part in ('app', 'src/app', '.next/server/app')) else None,
                packages=found[:200])


def allowed_root(path):
    if not safe_target(path) or '..' in path.split('/'):
        return False
    real = os.path.realpath(path)
    return any(real.startswith(root + '/') for root in ('/home', '/var/www', '/srv', '/opt'))


def discover(roots, coverage, stage, deadline):
    # Expand fixed configuration layouts only. Unrelated subdirectories are outside scope.
    directories = {}
    def entries(path):
        real = os.path.realpath(path)
        if real in directories:
            return directories[real]
        if time.monotonic() >= deadline or len(directories) >= MAX_DIRECTORIES:
            limit, value = ('stage_seconds', STAGE_SECONDS) if time.monotonic() >= deadline else ('directories', MAX_DIRECTORIES)
            raise LimitError('timeout' if limit == 'stage_seconds' else 'discovery_limit', limit, value)
        directories[real] = []
        try:
            with os.scandir(path) as items:
                for index, entry in enumerate(items):
                    if time.monotonic() >= deadline:
                        raise LimitError('timeout', 'stage_seconds', STAGE_SECONDS)
                    if index >= 1000:
                        coverage.gap(stage, 'inventory_truncated', path, LimitError('discovery_limit', 'directory_entries', 1000), omitted='unknown')
                        break
                    directories[real].append(entry.name)
        except FileNotFoundError:
            pass
        except OSError as error:
            coverage.failure(stage, 'configuration_unreadable', path, error)
        return directories[real]

    def expand(parent, parts):
        for name in entries(parent):
            if not fnmatch.fnmatchcase(name, parts[0]):
                continue
            path = os.path.join(parent, name)
            try:
                info = os.stat(path)
                if len(parts) > 1 and stat.S_ISDIR(info.st_mode):
                    yield from expand(path, parts[1:])
                elif len(parts) == 1 and not stat.S_ISDIR(info.st_mode):
                    # The bounded reader reports non-regular files as invalid metadata.
                    yield parent, [name]
            except OSError as error:
                coverage.failure(stage, 'configuration_unreadable', path, error)

    for root in roots:
        try:
            for pattern in CONFIGURATION_LAYOUT.get(root, ()):
                yield from expand(root, pattern.split('/'))
        except LimitError as error:
            coverage.gap(stage, 'inventory_truncated', root, error, omitted='unknown')
            return


def trim_output(result, coverage):
    # Remove only known record counts. Preserve the stage gaps even if diagnostics are full.
    for field in ('applications', 'php_configuration', 'node', 'php'):
        while len(json.dumps(result).encode()) > MAX_OUTPUT and result[field]:
            count = max(1, len(result[field]) // 2)
            del result[field][-count:]
            coverage.gap(field, 'inventory_truncated', error=LimitError('output_limit', 'report_bytes', MAX_OUTPUT), omitted=count)
            result['coverage_details'] = coverage.projection()
            result['errors'] = sorted(coverage.errors)
    return result


def inventory(deployment_roots=(), selected_stage=None, provider_reason=None):
    if selected_stage is not None and selected_stage not in STAGES:
        raise ValueError('invalid collection stage')
    coverage = Coverage(selected_stage)
    result = dict(php=[], php_configuration=[], node=[], applications=[], errors=[])
    roots = []
    for root in deployment_roots[:200]:
        if not allowed_root(root):
            for stage in ('applications', 'php_configuration'):
                if selected_stage in (None, stage):
                    coverage.failure(stage, 'application_metadata_unreadable' if stage == 'applications' else 'configuration_unreadable', root, ValueError())
            continue
        real = os.path.realpath(root)
        if real not in roots:
            roots.append(real)
    if provider_reason and selected_stage in (None, 'applications', 'php_configuration'):
        for affected in ('applications', 'php_configuration'):
            if selected_stage in (None, affected):
                code = 'inventory_truncated' if provider_reason == 'discovery_limit' else ('application_metadata_unreadable' if affected == 'applications' else 'configuration_unreadable')
                coverage.gap(affected, code, error=LimitError(provider_reason, 'provider_sites' if provider_reason == 'discovery_limit' else None, 200 if provider_reason == 'discovery_limit' else None), omitted='unknown')
    for stage in STAGES:
        if selected_stage and stage != selected_stage:
            continue
        deadline = time.monotonic() + STAGE_SECONDS
        coverage.deadline = deadline
        row = coverage.stages[stage]
        row['collection_method'] = {'php': 'package_metadata', 'node': 'package_metadata',
                                    'php_configuration': 'configuration_files', 'applications': 'forge_roots'}[stage]
        def collect(target, callback, command_failure=False):
            if time.monotonic() >= deadline or len(result[stage]) >= RECORD_LIMITS[stage]:
                limit, value = ('stage_seconds', STAGE_SECONDS) if time.monotonic() >= deadline else ('records', RECORD_LIMITS[stage])
                coverage.gap(stage, 'inventory_truncated', target, LimitError('timeout' if limit == 'stage_seconds' else 'discovery_limit', limit, value), omitted='unknown')
                return False
            try:
                record = callback()
                result[stage].append(record)
                if record.get('readable', True):
                    row['inspected'] += 1
            except (OSError, ValueError, TypeError, KeyError, RecursionError, subprocess.SubprocessError) as error:
                code = 'application_metadata_unreadable' if stage == 'applications' else ('configuration_unreadable' if stage == 'php_configuration' else 'runtime_probe_failed')
                coverage.failure(stage, code, target, error, command_failure)
            return True
        if stage in ('php', 'node'):
            try:
                rows = command(['dpkg-query', '-W', '-f=${binary:Package}\t${Version}\t${db:Status-Abbrev}\n'])
                for line in rows.splitlines():
                    parts = line.split('\t')
                    if len(parts) != 3 or not parts[2].startswith('ii'):
                        continue
                    package, revision = parts[0].split(':')[0], parts[1]
                    if stage == 'php':
                        if not re.fullmatch(r'(?:php\d+\.\d+-(?:cli|cgi|fpm)|libapache2-mod-php\d+\.\d+)', package):
                            continue
                    elif package != 'nodejs':
                        continue
                    match = re.match(r'^(?:\d+:)?(\d+\.\d+\.\d+)(.*)', revision)
                    if not match:
                        coverage.failure(stage, 'runtime_probe_failed', None, ValueError())
                        continue
                    version = match[1] + ('-prerelease' if re.match(r'[~.-]?(?:alpha|beta|rc)', match[2], re.I) else '')
                    record = dict(binary='', version=version, package=package, package_version=revision)
                    if stage == 'php':
                        record.update(sapi='apache_module' if package.startswith('libapache2') else package.rsplit('-', 1)[-1], upload_progress='unknown')
                    if not collect(None, lambda: record):
                        break
            except (OSError, ValueError, subprocess.SubprocessError) as error:
                # Preserve the legacy aggregate code for package inventory failures.
                coverage.failure(stage, 'runtime_probe_failed', None, error, True)
        else:
            seen = set()
            def file_record(path):
                real = os.path.realpath(path)
                if real in seen:
                    row['skipped'] += 1
                    return True
                seen.add(real)
                return collect(real, lambda: application(real, coverage) if stage == 'applications' else ini_record(real, coverage))
            if stage == 'php_configuration':
                scan_roots = ['/etc/php', '/etc/nginx', '/etc/apache2', '/etc/httpd', '/usr/local/etc']
                # Only known deployment-level overrides. Do not traverse application trees.
                for root in roots:
                    for name in ('.user.ini', '.htaccess', 'public/.user.ini', 'public/.htaccess'):
                        path = os.path.join(root, name)
                        if os.path.isfile(path):
                            if not os.path.realpath(path).startswith(root + '/'):
                                coverage.failure(stage, 'configuration_unreadable', path, ValueError())
                            else:
                                file_record(path)
            else:
                for root in roots:
                    # Read only the authoritative deployment root, with no recursive app discovery.
                    try:
                        os.stat(os.path.join(root, 'package.json'))
                    except FileNotFoundError:
                        continue
                    except OSError as error:
                        coverage.failure(stage, 'application_metadata_unreadable', os.path.join(root, 'package.json'), error)
                        continue
                    if not file_record(root):
                        break
                scan_roots = []
            configuration_paths = discover(scan_roots, coverage, stage, deadline) if stage == 'php_configuration' else ()
            for path, files in configuration_paths:
                for name in sorted(files):
                    if not file_record(os.path.join(path, name)):
                        break
                if time.monotonic() >= deadline or len(result[stage]) >= RECORD_LIMITS[stage]:
                    limit, value = ('stage_seconds', STAGE_SECONDS) if time.monotonic() >= deadline else ('records', RECORD_LIMITS[stage])
                    coverage.gap(stage, 'inventory_truncated', path, LimitError('timeout' if limit == 'stage_seconds' else 'discovery_limit', limit, value), omitted='unknown')
                    break
        if time.monotonic() >= deadline:
            coverage.gap(stage, 'inventory_truncated', error=LimitError('timeout', 'stage_seconds', STAGE_SECONDS), omitted='unknown')
        coverage.finish(stage)
    for runtime in result['php'] + result['node']:
        runtime['version'] = safe_version(runtime.get('version'))
    result['coverage_details'] = coverage.projection()
    result['errors'] = sorted(coverage.errors)
    return trim_output(result, coverage)


if __name__ == '__main__':
    print(json.dumps(inventory(), separators=(',', ':')))
TRANSFORMABLE_RUNTIME_PY
