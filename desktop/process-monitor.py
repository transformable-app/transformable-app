import json
import os
import pwd
import time
from functools import lru_cache


@lru_cache(maxsize=256)
def username(uid):
    try:
        return pwd.getpwuid(uid).pw_name
    except (KeyError, OSError):
        return str(uid)


def read_proc(path):
    with open('/proc/' + path, encoding='utf-8', errors='replace') as file:
        return file.read()


def cpu_counters():
    lines = read_proc('stat').splitlines()
    # Guest time is already included in user and nice time.
    ticks = [int(value) for value in lines[0].split()[1:9]]
    cores = sum(line.split()[0][3:].isdigit() for line in lines if line.startswith('cpu'))
    return sum(ticks), ticks[3] + ticks[4], cores


def command_line(pid, name):
    try:
        with open('/proc/' + pid + '/cmdline', 'rb') as file:
            raw = file.read(513)
    except OSError:
        return name
    args = raw[:512].rstrip(b'\0').replace(b'\0', b' ').decode('utf-8', errors='replace')
    clean = ''.join(char if char.isprintable() else ' ' for char in args).strip()
    return (clean + ('…' if len(raw) > 512 else '')) if clean else name


def processes(previous, elapsed, ticks_per_second, page_kib, memory_total):
    rows = []
    counters = {}
    with os.scandir('/proc') as entries:
        for entry in entries:
            if not entry.name.isdecimal():
                continue
            try:
                stat = read_proc(entry.name + '/stat')
                # The command can contain spaces, newlines, and parentheses.
                end = stat.rindex(')')
                fields = stat[end + 2:].split()
                identity = (int(entry.name), int(fields[19]))
                ticks = int(fields[11]) + int(fields[12])
                rss = max(0, int(fields[21]) * page_kib)
                status = read_proc(entry.name + '/status').splitlines()
                uid = next(int(line.split()[2]) for line in status if line.startswith('Uid:'))
            except (OSError, ValueError, IndexError, StopIteration):
                # Processes may exit or be hidden from the SSH user during a sample.
                continue
            counters[identity] = ticks
            before = previous.get(identity)
            cpu = None
            if before is not None and elapsed > 0:
                cpu = round(max(0, ticks - before) * 100 / (elapsed * ticks_per_second), 1)
            name = ''.join(char if char.isprintable() else ' ' for char in stat[stat.index('(') + 1:end])
            name = ' '.join(name.split()) or '—'
            rows.append({
                'pid': identity[0], 'started': identity[1], 'user': username(uid),
                'state': fields[0], 'cpu': cpu, 'rss': rss,
                'memory': round(rss * 100 / memory_total, 1),
                'command': command_line(entry.name, name),
            })
    return rows, counters


def main():
    if not os.path.isfile('/proc/stat') or not os.path.isfile('/proc/meminfo'):
        raise SystemExit('The process monitor requires Linux with /proc available.')
    ticks_per_second = os.sysconf('SC_CLK_TCK')
    page_kib = os.sysconf('SC_PAGE_SIZE') // 1024
    previous_time = time.monotonic()
    previous_cpu = None
    previous_processes = {}
    while True:
        now = time.monotonic()
        total, idle, cores = cpu_counters()
        cpu = None
        if previous_cpu is not None:
            all_ticks = total - previous_cpu[0]
            idle_ticks = idle - previous_cpu[1]
            if all_ticks > 0:
                cpu = round(min(100, max(0, (1 - idle_ticks / all_ticks) * 100)), 1)
        memory = {}
        for line in read_proc('meminfo').splitlines():
            key, value = line.split(':', 1)
            memory[key] = int(value.split()[0])
        memory_total = memory['MemTotal']
        rows, previous_processes = processes(previous_processes, now - previous_time, ticks_per_second, page_kib, memory_total)
        print(json.dumps({
            'cpu': cpu, 'cores': cores,
            'memory': [max(0, memory_total - memory['MemAvailable']), memory_total],
            'swap': [memory['SwapTotal'] - memory['SwapFree'], memory['SwapTotal']],
            'load': [float(value) for value in read_proc('loadavg').split()[:3]],
            'uptime': float(read_proc('uptime').split()[0]),
            'processes': rows,
        }, separators=(',', ':')), flush=True)
        previous_time, previous_cpu = now, (total, idle)
        time.sleep(max(0, 2 - (time.monotonic() - now)))


if __name__ == '__main__':
    try:
        main()
    except BrokenPipeError:
        pass
