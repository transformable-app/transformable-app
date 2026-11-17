#!/bin/sh
# Use the SSH account that owns the application. Set an absolute path to a trusted Laravel release.
app_dir=''
php_bin=php
# Leave blank for the configured default connection and queue.
connection=''
queues=''
# Optional Supervisor group, for example myapp-worker.
supervisor_group=''
# Set to yes if status access requires passwordless sudo.
supervisor_sudo=no

set -eu
export LC_ALL=C
case $app_dir in /*) ;; *) echo 'Set app_dir to an absolute Laravel application path.' >&2; exit 2 ;; esac
[ "$(id -u)" -ne 0 ] || { echo 'Run this recipe as the Laravel application user.' >&2; exit 2; }
cd "$app_dir"
[ -r artisan ] && [ -r vendor/autoload.php ] || { echo 'The Laravel application or its dependencies are missing.' >&2; exit 2; }

status=0
if [ -n "$supervisor_group" ]; then
  case $supervisor_group in -*|*[!A-Za-z0-9_.-]*) echo 'Set supervisor_group to an exact Supervisor group.' >&2; exit 2 ;; esac
  set --
  if [ "$supervisor_sudo" = yes ]; then set -- sudo -n; fi
  printf 'Supervisor group %s\n' "$supervisor_group"
  if output=$(timeout 8s "$@" supervisorctl status "$supervisor_group:*"); then
    printf '%s\n' "$output"
    if ! printf '%s\n' "$output" | awk 'NF {found=1; if ($2 != "RUNNING") bad=1} END {exit !found || bad}'; then
      status=1
    fi
  else
    printf '%s\n' "$output"
    status=1
  fi
fi

result=0
timeout 45s "$php_bin" /dev/stdin "$connection" "$queues" <<'PHP' || result=$?
<?php
ini_set('display_errors', 'stderr');

try {
    require 'vendor/autoload.php';
    $app = require 'bootstrap/app.php';
    $kernel = $app->make(Illuminate\Contracts\Console\Kernel::class);
    $kernel->bootstrap();
} catch (Throwable $error) {
    fwrite(STDERR, 'Laravel bootstrap failed ('.get_class($error).').'.PHP_EOL);
    exit(2);
}

$status = 0;
if (class_exists(Laravel\Horizon\Horizon::class)) {
    try {
        $result = $kernel->call('horizon:status', ['--no-ansi' => true, '--no-interaction' => true]);
        echo PHP_EOL, 'Horizon status', PHP_EOL, $kernel->output();
        if ($result !== 0) {
            $status = 1;
        }
    } catch (Throwable $error) {
        echo 'Horizon status unavailable (', get_class($error), ').', PHP_EOL;
        $status = 2;
    }
}

$connection = $argv[1] ?: $app['config']->get('queue.default');
$queues = preg_split('/[\s,]+/', trim($argv[2]), -1, PREG_SPLIT_NO_EMPTY) ?: [null];
echo PHP_EOL, 'Queue connection: ', $connection, PHP_EOL;
try {
    $queue = $app['queue']->connection($connection);
    foreach (array_slice($queues, 0, 10) as $name) {
        echo $name ?? '(default queue)', ': total=', $queue->size($name);
        if (is_callable([$queue, 'pendingSize'])) {
            echo ', ready=', $queue->pendingSize($name);
        }
        if (is_callable([$queue, 'creationTimeOfOldestPendingJob'])) {
            $oldest = $queue->creationTimeOfOldestPendingJob($name);
            echo ', oldest pending age=', $oldest === null ? 'no timestamp' : max(0, time() - $oldest).'s';
        } else {
            echo ', oldest pending age unavailable';
        }
        echo PHP_EOL;
    }
} catch (Throwable $error) {
    echo PHP_EOL, 'Queue metrics unavailable (', get_class($error), ').', PHP_EOL;
    $status = 2;
}

try {
    $config = $app['config']->get('queue.failed', []);
    if (!in_array($config['driver'] ?? null, ['database', 'database-uuids'], true)) {
        echo 'Recent failure timestamps require a database-backed failed-job provider.', PHP_EOL;
        exit($status);
    }
    $failures = $app['db']->connection($config['database'])->table($config['table'])
        ->where('connection', $connection)->orderByDesc('failed_at')->limit(10)->get(['queue', 'failed_at']);
    echo PHP_EOL, 'Latest failed jobs on this connection (up to 10)', PHP_EOL;
    if ($failures->isEmpty()) {
        echo 'None recorded.', PHP_EOL;
    }
    foreach ($failures as $failure) {
        echo $failure->failed_at, ' ', $failure->queue, PHP_EOL;
    }
} catch (Throwable $error) {
    echo 'Failed-job history unavailable (', get_class($error), ').', PHP_EOL;
    $status = 2;
}
exit($status);
PHP

[ "$result" -eq 0 ] || exit "$result"
exit "$status"
