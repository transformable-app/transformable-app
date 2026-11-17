import React, { useEffect, useState } from 'react';
import { Activity, ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Cpu, HardDrive, MemoryStick, Pause, Play, Search, Settings } from 'lucide-react';
import './process-monitor.css';

const pageSize = 100;
const columns = [
  ['pid', 'PID'], ['user', 'User'], ['state', 'State'], ['cpu', 'CPU %'],
  ['memory', 'MEM %'], ['rss', 'Resident'], ['command', 'Command']
];
const processStates = { R: 'Running', S: 'Sleeping', D: 'Uninterruptible sleep', Z: 'Zombie', T: 'Stopped', t: 'Tracing stop', I: 'Idle', X: 'Dead' };
const percent = value => value == null ? '—' : value.toFixed(1) + '%';
const shortTime = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' });

function formatMemory(kib) {
  if (kib >= 1048576) return (kib / 1048576).toFixed(1) + ' GiB';
  if (kib >= 1024) return (kib / 1024).toFixed(1) + ' MiB';
  return kib.toLocaleString() + ' KiB';
}

function formatUptime(seconds) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds / 3600) % 24;
  const minutes = Math.floor(seconds / 60) % 60;
  return [days && days + 'd', hours && hours + 'h', minutes + 'm'].filter(Boolean).join(' ');
}

function Meter({ icon: Icon, label, value, detail, usage }) {
  return <div className="process-monitor-meter">
    <h3><Icon size={15} aria-hidden="true"/>{label}</h3>
    <strong>{value}</strong>
    <small>{detail}</small>
    <div className="process-monitor-track" aria-hidden="true">
      <span style={{ width: Math.min(100, usage ?? 0) + '%' }}/>
    </div>
  </div>;
}

function MemoryMeter({ icon, label, usage }) {
  const [used, total] = usage ?? [];
  return <Meter icon={icon} label={label} value={total ? formatMemory(used) : '—'}
    detail={total ? 'of ' + formatMemory(total) : total === 0 ? 'No swap configured' : 'Waiting for sample'}
    usage={total ? used / total * 100 : null}/>;
}

function compareRows(a, b, key, direction) {
  if (a[key] == null || b[key] == null) return Number(a[key] == null) - Number(b[key] == null) || a.pid - b.pid;
  const comparison = typeof a[key] === 'number' ? a[key] - b[key] : a[key].localeCompare(b[key]);
  return direction * comparison || a.pid - b.pid;
}

export function ProcessMonitor({ serverId, configured, request, subscribe, openSettings }) {
  const [sample, setSample] = useState(null);
  const [status, setStatus] = useState('connecting');
  const [error, setError] = useState('');
  const [paused, setPaused] = useState(false);
  const [retry, setRetry] = useState(0);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState({ key: 'cpu', direction: -1 });
  const [page, setPage] = useState(0);

  useEffect(() => {
    if (!configured || paused) return;
    const monitorId = crypto.randomUUID();
    let active = true;
    function fail(message) {
      setError(message);
      setStatus('error');
    }
    setStatus('connecting');
    setError('');
    const unsubscribe = subscribe?.(event => {
      if (!active || event.type !== 'processMonitor' || event.monitorId !== monitorId) return;
      if (event.error) fail(event.error);
      else {
        setSample(event.sample);
        setStatus('live');
      }
    });
    request('processMonitorStart', { id: serverId, monitorId }).catch(error => {
      if (active) fail(error.message);
    });
    return () => {
      active = false;
      unsubscribe?.();
      request('processMonitorStop', { monitorId }).catch(() => {});
    };
  }, [configured, paused, request, retry, serverId, subscribe]);

  if (!configured) return <section className="tool-empty process-monitor-empty">
    <Activity size={32} aria-hidden="true"/>
    <h2>Set up SSH to monitor processes</h2>
    <p>Use the server’s SSH connection to view live usage.</p>
    <button className="primary" onClick={openSettings}>Set up SSH</button>
  </section>;

  const visibleStatus = paused ? 'Paused' : { connecting: 'Connecting', live: 'Live', error: 'Disconnected' }[status];
  const processes = sample?.processes ?? [];
  const filter = query.trim().toLowerCase();
  const matches = processes.filter(row => !filter || [row.pid, row.user, row.command].some(value =>
    String(value).toLowerCase().includes(filter)));
  matches.sort((a, b) => compareRows(a, b, sort.key, sort.direction));
  const lastPage = Math.max(0, Math.ceil(matches.length / pageSize) - 1);
  const currentPage = Math.min(page, lastPage);
  const offset = currentPage * pageSize;
  const rows = matches.slice(offset, offset + pageSize);
  const running = processes.filter(row => row.state === 'R').length;

  return <section className="process-monitor" aria-labelledby="process-monitor-title">
    <div className="process-monitor-overview">
      <div className="process-monitor-top">
        <div className="process-monitor-title">
          <h1 id="process-monitor-title">Processes</h1>
          <span className="process-monitor-status" data-status={visibleStatus} role="status">{visibleStatus}</span>
        </div>
        <div className="process-monitor-controls">
          <button className="nav" onClick={openSettings}><Settings size={15}/> SSH settings</button>
          <button className="nav" onClick={() => {
            if (status === 'error' && !paused) setRetry(value => value + 1);
            else setPaused(value => !value);
          }}>{paused || status === 'error' ? <Play size={14}/> : <Pause size={14}/>}
            {paused ? 'Resume' : status === 'error' ? 'Reconnect' : 'Pause'}
          </button>
        </div>
      </div>
      {error && <p className="process-monitor-error" role="alert">{error}</p>}
      <div className="process-monitor-meters">
        <Meter icon={Cpu} label="CPU" value={percent(sample?.cpu)} usage={sample?.cpu}
          detail={sample ? sample.cores + (sample.cores === 1 ? ' logical CPU' : ' logical CPUs') : 'Waiting for sample'}/>
        <MemoryMeter icon={MemoryStick} label="Memory" usage={sample?.memory}/>
        <MemoryMeter icon={HardDrive} label="Swap" usage={sample?.swap}/>
        <div className="process-monitor-meter process-monitor-load">
          <h3><Activity size={15} aria-hidden="true"/>Load average</h3>
          <dl>{[1, 5, 15].map((minutes, index) => <div key={minutes}>
            <dt>{minutes}m</dt><dd>{sample?.load[index].toFixed(2) ?? '—'}</dd>
          </div>)}</dl>
        </div>
      </div>
      <div className="process-monitor-meta">
        {sample && <><span>{running.toLocaleString()} running</span><span>Uptime {formatUptime(sample.uptime)}</span>
          <span>Last sample {shortTime.format(sample.receivedAt)}</span></>}
      </div>
    </div>
    <div className="process-monitor-list">
      <div className="process-monitor-toolbar">
        <label><Search size={15} aria-hidden="true"/><input type="search" aria-label="Filter processes"
          placeholder="Filter by PID, user, or command" value={query} onChange={event => {
            setQuery(event.target.value);
            setPage(0);
          }}/></label>
        {sample && <span>{filter ? matches.length.toLocaleString() + ' of ' : ''}{processes.length.toLocaleString()} processes</span>}
      </div>
      <div className="process-monitor-scroll" role="region" aria-label="Process list" tabIndex={0}>
        <table>
          <thead><tr>{columns.map(([key, label]) => <th key={key} scope="col" className={'process-col-' + key}
            aria-sort={sort.key === key ? sort.direction === 1 ? 'ascending' : 'descending' : undefined}>
            <button type="button" title={key === 'cpu' ? 'CPU since the previous sample. 100% equals one logical CPU.' : undefined}
              onClick={() => {
                setSort({ key, direction: sort.key === key ? -sort.direction : ['cpu', 'memory', 'rss'].includes(key) ? -1 : 1 });
                setPage(0);
              }}>
              {label}{sort.key === key && (sort.direction === 1 ? <ArrowUp size={12}/> : <ArrowDown size={12}/>)}
            </button>
          </th>)}</tr></thead>
          <tbody>{rows.map(row => <tr key={row.pid + ':' + row.started}>
            <td>{row.pid}</td>
            <td title={row.user}>{row.user}</td>
            <td><span className="process-monitor-state" data-state={row.state} title={processStates[row.state] || row.state}
              aria-label={processStates[row.state] || row.state}>{row.state}</span></td>
            <td className="process-monitor-number" data-busy={row.cpu >= 10}>{percent(row.cpu)}</td>
            <td className="process-monitor-number">{percent(row.memory)}</td>
            <td className="process-monitor-number">{formatMemory(row.rss)}</td>
            <td className="process-monitor-command" title={row.command}>{row.command}</td>
          </tr>)}</tbody>
        </table>
        {!rows.length && <p className="process-monitor-message">
          {sample ? filter ? 'No processes match your filter.' : 'No processes are visible to this SSH user.'
            : paused ? 'Resume to start sampling.' : error ? 'Reconnect to load the process list.' : 'Waiting for the first sample…'}
        </p>}
      </div>
      {lastPage > 0 && <div className="process-monitor-pages">
        <span>{(offset + 1).toLocaleString()}–{(offset + rows.length).toLocaleString()} of {matches.length.toLocaleString()}</span>
        <button className="icon" aria-label="Previous page" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={16}/></button>
        <button className="icon" aria-label="Next page" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}><ChevronRight size={16}/></button>
      </div>}
    </div>
  </section>;
}
