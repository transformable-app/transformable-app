import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, Circle, Copy, FileText, Folder, RotateCw, Square } from 'lucide-react';
import { TerminalAction } from './TerminalAction.jsx';
import { CodeBlock } from './ChatContent.jsx';

export function ServerLogs({ serverId, initialLog, visible, onOpen, configured, openSettings, request, subscribe }) {
  const [recordings, setRecordings] = useState(null);
  const [listError, setListError] = useState('');
  const [feedback, setFeedback] = useState(null);
  const [pending, setPending] = useState(false);
  const history = useRef(null);

  useEffect(() => {
    let current = true;
    let revision = 0;
    function load() {
      const version = ++revision;
      request('listLogRecordings', { id: serverId }).then(items => {
        if (!current || version !== revision) return;
        setRecordings(items);
        setListError('');
      }).catch(error => {
        if (current && version === revision) setListError(error.message);
      });
    }
    const unsubscribe = subscribe?.(event => {
      if (event.type === 'logRecordingsChanged' && event.id === serverId) load();
    });
    load();
    return () => { current = false; unsubscribe?.(); };
  }, [serverId, request, subscribe]);

  async function act(action, params) {
    setPending(true);
    setFeedback(null);
    if (action === 'startLogRecording' && history.current) history.current.open = true;
    try {
      await request(action, { id: serverId, ...params });
      if (action === 'copyLogRecording') setFeedback({ text: 'Recording copied to clipboard.' });
      if (action === 'terminalCopy') setFeedback({ text: 'Log preview copied to clipboard.' });
    } catch (error) {
      setFeedback({ error: error.message });
    } finally { setPending(false); }
  }
  const items = recordings || [];
  const recordingCount = items.filter(item => item.status === 'Recording').length;

  return <section className="server-logs" aria-label="Server logs" hidden={!visible}>
    {configured ? <LogViewer serverId={serverId} initialLog={initialLog} visible={visible} onOpen={onOpen} request={request} items={items}
      recordingControlsDisabled={pending || !recordings} copyPending={pending} act={act}/>
      : <div className="tool-empty">
        <FileText size={30}/>
        <p>Set up SSH to view this server’s logs.</p>
        <button className="primary" onClick={openSettings}>Configure SSH</button>
      </div>}
    <details className="server-recordings" ref={history}>
      <summary>Recordings{recordingCount > 0 && <span className="recording-active">{recordingCount} recording</span>}</summary>
      <div className="server-recording-list">
        {listError ? <p role="alert">{listError}</p>
          : !recordings ? <p role="status">Loading recordings…</p>
            : !items.length ? <p>Open a log and select Record to capture new entries on this device.</p>
              : <ul>{items.map(item => <li key={item.recordingId}>
                <div>
                  <code title={item.file}>{item.file}</code>
                  <small>{new Date(item.startedAt).toLocaleString()} · {item.status}
                    {item.status !== 'Recording' && ` · ${item.bytes.toLocaleString()} bytes`}
                  </small>
                  {item.detail && <small>{item.detail}</small>}
                </div>
                <div className="server-recording-actions">
                  {item.status === 'Recording' && <button className="nav" disabled={pending}
                    onClick={() => act('stopLogRecording', { recordingId: item.recordingId })}><Square size={14}/> Stop</button>}
                  <button className="nav" disabled={pending || (item.status !== 'Recording' && !item.bytes)}
                    onClick={() => act('copyLogRecording', { recordingId: item.recordingId })}><Copy size={14}/> Copy</button>
                </div>
              </li>)}</ul>}
      </div>
    </details>
    {feedback && <div className="server-recording-feedback" role={feedback.error ? 'alert' : 'status'}>
      {feedback.error || feedback.text}
    </div>}
  </section>;
}

function useLogRequest(request, action, params) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!params) return;
    let active = true;
    request(action, params).then(data => {
      if (active) setResult({ params, data });
    }).catch(error => {
      if (active) setResult({ params, error: error.message });
    });
    return () => { active = false; };
  }, [request, action, params]);
  return result?.params === params ? result : null;
}

function LogViewer({ serverId, initialLog, visible, onOpen, request, items, recordingControlsDisabled, copyPending, act }) {
  const initialFile = initialLog?.file || '';
  const [scan, setScan] = useState(() => initialLog?.fromFiles ? null : { id: serverId });
  const [selection, setSelection] = useState(() => initialFile ? { id: serverId, file: initialFile } : null);
  const [path, setPath] = useState(initialFile);
  const [browsing, setBrowsing] = useState(false);
  const detected = useLogRequest(request, 'detectLogs', scan);
  const preview = useLogRequest(request, 'readLog', selection);
  const files = detected?.data || [];
  const active = items.find(item => item.file === selection?.file && item.status === 'Recording');
  const output = useRef(null);
  const scrolledPreview = useRef(null);
  useLayoutEffect(() => {
    if (visible && output.current && scrolledPreview.current !== preview) {
      output.current.scrollTop = output.current.scrollHeight;
      scrolledPreview.current = preview;
    }
  }, [preview, visible]);

  function open(file) {
    setPath(file);
    setSelection({ id: serverId, file });
    onOpen(file);
  }

  return <>
    <div className="server-log-tools">
      <div className="server-log-controls">
        <label className="server-log-picker">Detected logs
          <select value={files.includes(selection?.file) ? selection.file : ''}
            disabled={!files.length} onChange={event => open(event.target.value)}>
            <option value="" disabled>{!scan ? 'Scan to detect logs' : !detected ? 'Detecting logs…' : files.length ? 'Choose a log' : 'No logs listed'}</option>
            {files.map(file => <option key={file} value={file}>{file}</option>)}
          </select>
        </label>
        <button className="nav" disabled={Boolean(scan && !detected)} onClick={() => setScan({ id: serverId })}>
          <RotateCw size={15}/> {scan ? 'Scan again' : 'Scan for logs'}
        </button>
      </div>
      {detected?.error && <div className="notice" role="alert">{detected.error}</div>}
      <form className="server-log-path" onSubmit={event => { event.preventDefault(); if (path) open(path); }}>
        <label>Log file path
          <input value={path} onChange={event => setPath(event.target.value)} placeholder="/var/log/example.log" spellCheck={false}/>
        </label>
        <button className="primary" disabled={!path}>Open log</button>
        <button className="nav" type="button" aria-expanded={browsing} onClick={() => setBrowsing(value => !value)}><Folder size={16}/> Browse files</button>
      </form>
    </div>
    <div className={browsing ? 'server-log-body browsing' : 'server-log-body'}>
      {browsing && <LogBrowser serverId={serverId} request={request} open={open}/>}
      <div className="server-log-viewer">
        {selection ? <>
          <div className="server-log-caption">
            <code title={selection.file}>{selection.file}</code>
            <div className="terminal-actions">
              <TerminalAction label="Refresh log" disabled={!preview}
                onClick={() => setSelection({ id: serverId, file: selection.file })}><RotateCw size={16}/></TerminalAction>
              {active ? <TerminalAction label="Stop recording" disabled={recordingControlsDisabled}
                onClick={() => act('stopLogRecording', { recordingId: active.recordingId })}><Square className="recording-active" size={16}/></TerminalAction>
                : <TerminalAction label="Record log" disabled={recordingControlsDisabled || !preview?.data}
                  onClick={() => act('startLogRecording', { file: selection.file })}><Circle size={16}/></TerminalAction>}
              <TerminalAction label="Copy to clipboard" disabled={copyPending || !preview?.data?.text}
                onClick={() => act('terminalCopy', { text: preview.data.text })}><Copy size={16}/></TerminalAction>
            </div>
          </div>
          {!preview ? <p className="server-log-message" role="status">Reading log…</p>
            : preview.error ? <div className="notice" role="alert">{preview.error}</div>
              : <>
                {preview.data.truncated && <p className="server-log-message">Showing the latest 256 KiB.</p>}
                {preview.data.text ? <CodeBlock className="server-log-output" outputRef={output} label="Log output"
                  source={preview.data.ansiText || preview.data.text} language="output"/>
                  : <p className="server-log-message">This log is empty.</p>}
              </>}
        </> : <div className="tool-empty"><FileText size={30}/><p>Open a log to view its latest entries.</p></div>}
      </div>
    </div>
  </>;
}

function LogBrowser({ serverId, request, open }) {
  const [location, setLocation] = useState(() => ({ id: serverId, directory: '/var/log' }));
  const listing = useLogRequest(request, 'remoteList', location);
  const directory = listing?.data?.directory || location.directory;
  const entries = [...(listing?.data?.entries || [])].sort((a, b) =>
    Number(b.kind === 'd') - Number(a.kind === 'd') || a.name.localeCompare(b.name));

  function go(directory) {
    setLocation({ id: serverId, directory });
  }

  return <div className="server-log-browser">
    <form className="path" key={directory} onSubmit={event => {
      event.preventDefault();
      go(new FormData(event.currentTarget).get('directory'));
    }}>
      <button type="button" className="icon" aria-label="Parent directory" disabled={directory === '/'}
        onClick={() => go(directory.split('/').slice(0, -1).join('/') || '/')}><ArrowUp size={15}/></button>
      <input name="directory" aria-label="Remote directory" defaultValue={directory} required spellCheck={false}/>
      <button className="nav">Go</button>
    </form>
    {!listing && <p role="status">Loading files…</p>}
    {listing?.error && <div className="notice" role="alert">{listing.error}</div>}
    {listing?.data && !entries.length && <p>No files in this folder.</p>}
    <ul>
      {entries.map(entry => {
        const isDirectory = entry.kind === 'd';
        const Icon = isDirectory ? Folder : FileText;
        const file = directory.replace(/\/$/, '') + '/' + entry.name;
        return <li key={entry.name}>
          <button className="nav" onClick={() => (isDirectory ? go : open)(file)}><Icon size={15}/>{entry.name}</button>
        </li>;
      })}
    </ul>
  </div>;
}
