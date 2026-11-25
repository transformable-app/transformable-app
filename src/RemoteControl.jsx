import React, { useEffect, useState } from 'react';
import { KeyRound, ShieldCheck, Smartphone, X } from 'lucide-react';
import { PairingInvitation } from './PairingInvitation.jsx';
import { scriptPermissions } from './remotePermissions.js';

export function RemoteControlDialog({ request, close }) {
  const [data, setData] = useState(null);
  const [host, setHost] = useState('0.0.0.0');
  const [port, setPort] = useState(47832);
  const [bundle, setBundle] = useState(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let mounted = true, timer;
    async function refresh(first = false) {
      try {
        const result = await request('remoteStatus');
        if (!mounted) return;
        setData(result);
        if (first) { setHost(result.host); setPort(result.port); }
      } catch (error) { if (mounted) setError(error.message); }
      if (mounted) timer = setTimeout(refresh, 2000);
    }
    refresh(true);
    return () => { mounted = false; clearTimeout(timer); };
  }, [request]);
  async function act(action, payload) {
    setWorking(true);
    setError('');
    try {
      const result = await request(action, payload);
      setData(result);
      return true;
    } catch (error) { setError(error.message); return false; }
    finally { setWorking(false); }
  }
  async function invite() {
    setWorking(true);
    setError('');
    try { setBundle(await request('remoteInvite')); }
    catch (error) { setError(error.message); }
    finally { setWorking(false); }
  }
  return <div className="overlay"><div className="dialog remote-dialog" role="dialog" aria-modal="true" aria-labelledby="remote-title">
    <div className="dialog-title"><h2 id="remote-title"><Smartphone size={20}/> Remote control</h2>
      <button type="button" className="icon" aria-label="Close remote control" disabled={working} onClick={close}><X size={18}/></button></div>
    <p className="muted">Pair a mobile device over LAN, Wi-Fi, or Tailscale. This computer must stay awake with Transformable running.</p>
    {error && <div className="notice" role="alert">{error}</div>}
    {!data ? <p>Loading remote control…</p> : <>
      <section className="remote-section">
        <div className="remote-section-heading"><h3>Connection</h3>
          <span className={'remote-status' + (data.listening ? ' active' : '')}>{data.listening ? 'Listening · HTTPS' : 'Disabled'}</span></div>
        <div className="remote-network">
          <label>Listen on<select aria-label="Listen on" value={host} disabled={working || data.listening} onChange={event => setHost(event.target.value)}>
            {[...new Set(['0.0.0.0', '127.0.0.1', ...data.interfaces, host])].map(address =>
              <option key={address} value={address}>{address === '0.0.0.0' ? 'All IPv4 interfaces (LAN and Tailscale)' : address}</option>)}
          </select></label>
          <label>Port<input type="number" min="1024" max="65535" value={port} disabled={working || data.listening} onChange={event => setPort(Number(event.target.value))}/></label>
          <button type="button" className={data.listening ? '' : 'primary'} disabled={working} onClick={async () => {
            if (await act('remoteConfigure', { enabled: !data.listening, host, port })) setBundle(null);
          }}>{working ? 'Working…' : data.listening ? 'Disable remote control' : 'Enable remote control'}</button>
        </div>
        {data.error && <div className="notice" role="alert">{data.error}</div>}
        {data.listening && <>
          <div className="remote-addresses">{data.addresses.map(address => <code key={address}>{address}</code>)}</div>
          <p className="muted">Use an address reachable from the phone. Tailscale addresses work when both devices are connected to the tailnet.</p>
          <details><summary>HTTPS certificate fingerprint</summary><code className="remote-fingerprint">{data.fingerprint}</code></details>
          <button type="button" disabled={working} onClick={invite}><KeyRound size={15}/> Create pairing invitation</button>
        </>}
        {bundle && data.listening && <PairingInvitation key={bundle.invitation} bundle={bundle} request={request}/>}
      </section>
      {data.pairings.length > 0 && <section className="remote-section" aria-label="Pairing requests">
        <h3>Pairing requests</h3>
        <p className="muted">Approve only a device you are pairing. New devices receive no chat, script, or terminal permissions.</p>
        {data.pairings.map(pairing => <div className="remote-pairing" key={pairing.id}><div><strong>{pairing.name}</strong>
          <small>Request {pairing.id.slice(0, 8)} · expires {new Date(pairing.expiresAt).toLocaleTimeString()}</small></div>
          <button type="button" disabled={working} onClick={() => act('remotePairingDecision', { id: pairing.id, accepted: false })}>Deny</button>
          <button type="button" className="primary" disabled={working} onClick={() => act('remotePairingDecision', { id: pairing.id, accepted: true })}>Approve device</button>
        </div>)}
      </section>}
      <section className="remote-section">
        <div className="remote-section-heading"><h3>Paired devices</h3><span className="muted">{data.devices.length} paired</span></div>
        {!data.devices.length && <p className="muted">Create an invitation to connect your first device.</p>}
        {data.devices.map(device => <DevicePermissions key={device.id} device={device} catalog={data.catalog} disabled={working}
          save={values => act('remoteUpdateDevice', values)} revoke={() => act('remoteRevoke', { id: device.id })}/>)}
      </section>
      {data.runs.length > 0 && <section className="remote-section"><h3>Recent mobile runs</h3>
        <div className="remote-run-list">{[...data.runs].reverse().map(run => <details key={run.id}>
          <summary>{run.deviceName} · {data.catalog.scripts.find(item => item.key === run.scriptKey)?.name || 'Script'} · {run.status}</summary>
          <p className="muted">{data.catalog.servers.find(item => item.key === run.serverKey)?.title || run.serverKey} · {new Date(run.createdAt).toLocaleString()}</p>
          {run.phase && <p>{run.phase}</p>}
          <pre className="terminal-output">{run.output || 'No output yet.'}{run.result?.output ? '\n' + run.result.output : ''}</pre>
          {run.result && <p>{run.result.status}</p>}
        </details>)}</div>
      </section>}
    </>}
  </div></div>;
}

function DevicePermissions({ device, catalog, disabled, save, revoke }) {
  const [name, setName] = useState(device.name);
  const [serverKeys, setServerKeys] = useState(device.serverKeys);
  const [scripts, setScripts] = useState(device.scripts);
  const [terminal, setTerminal] = useState(device.terminal);
  const [chat, setChat] = useState(device.chat === true);
  const [requireApproval, setRequireApproval] = useState(device.requireApproval);
  const [search, setSearch] = useState('');
  const [preview, setPreview] = useState('');
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [saved, setSaved] = useState(false);
  const permissions = scriptPermissions(catalog, serverKeys, scripts);
  const savedPermissions = scriptPermissions(catalog, device.serverKeys, device.scripts);
  const toggleServer = key => setServerKeys(previous => previous.includes(key) ? previous.filter(item => item !== key) : [...previous, key]);
  const selected = script => scripts.some(grant => grant.key === script.key && grant.version === script.version);
  const toggleScript = script => setScripts(previous => [...previous.filter(item => item.key !== script.key),
    ...(previous.some(grant => grant.key === script.key && grant.version === script.version) ? [] : [{ key: script.key, version: script.version }])]);
  return <details className="remote-device"><summary><Smartphone size={16}/><strong>{device.name}</strong>
    <span className="muted">{savedPermissions.available.length} available / {device.scripts.length} approved scripts · terminal {device.terminal ? 'allowed' : 'denied'} · chat {device.chat ? 'allowed' : 'denied'}</span></summary>
    <fieldset disabled={disabled} onChange={() => setSaved(false)}>
      <label>Device name<input value={name} maxLength={80} onChange={event => setName(event.target.value)}/></label>
      <label className="remote-check"><input type="checkbox" checked={chat} onChange={event => setChat(event.target.checked)}/>
        <span>Allow desktop AI chat<small>This device can access only conversations it creates. Server permissions still apply. Commands need terminal access. Scripts need current approval. AI actions need approval on mobile or desktop. File access and script editing stay unavailable.</small></span></label>
      <label className="remote-check"><input type="checkbox" checked={terminal} onChange={event => setTerminal(event.target.checked)}/>
        <span>Allow terminal access<small>Allows arbitrary shell commands on the selected servers. Script approval is separate.</small></span></label>
      <label className="remote-check"><input type="checkbox" checked={requireApproval} onChange={event => setRequireApproval(event.target.checked)}/>
        <span>Require desktop approval for runs and AI actions<small>When disabled, approved scripts run immediately and AI actions ask for approval on mobile.</small></span></label>
      <h4>Permitted servers</h4>
      <div className="remote-choices" aria-label={'Servers for ' + device.name}>
        {catalog.servers.map(server => <label className="remote-check" key={server.key}>
          <input type="checkbox" checked={serverKeys.includes(server.key)} onChange={() => toggleServer(server.key)}/>
          <span>{server.title}<small>{server.group}{server.configured ? '' : ' · SSH setup required'}</small></span>
        </label>)}
        {!catalog.servers.length && <p className="muted">Add or connect servers in Electron first.</p>}
      </div>
      <h4>Approved scripts</h4>
      <p className="muted">Mobile can run scripts and view output. Only Electron can create, edit, or delete scripts. Changed scripts require approval again.</p>
      <p className="muted">Scripts are approved separately for each server account. The picker shows scripts for the permitted servers selected above. Approve each script under the same account as its server.</p>
      <p className="muted" role="status">{permissions.available.length} approved script(s) available to mobile with these server permissions.</p>
      {!permissions.choices.length && <p className="muted">Select permitted servers above to choose scripts for their accounts.</p>}
      {permissions.stale.length > 0 && <p className="notice">{permissions.stale.length} script approval(s) expired. Select the current versions to approve them again.</p>}
      {permissions.unavailable.length > 0 && <div className="notice" role="status">
        <p>{permissions.unavailable.length} approval(s) are hidden from mobile because their accounts have no permitted servers. Select servers from those accounts above, or approve the matching scripts for your permitted servers' accounts.</p>
        <ul>{permissions.unavailable.map(script => <li key={script.key}>{script.name} · {script.group}</li>)}</ul>
      </div>}
      <input aria-label={'Filter scripts for ' + device.name} placeholder="Filter scripts or accounts…" value={search} onChange={event => setSearch(event.target.value)}/>
      <div className="remote-choices remote-script-choices" aria-label={'Scripts for ' + device.name}>
        {[...permissions.choices, ...permissions.unavailable].filter(script => (script.name + ' ' + script.group).toLowerCase().includes(search.toLowerCase())).map(script =>
          <div className="remote-script" key={script.key}>
            <label className="remote-check"><input type="checkbox" checked={selected(script)} onChange={() => toggleScript(script)}/>
              <span>{script.name}<small>{script.group}{permissions.unavailable.includes(script) ? ' · no permitted servers' : ''} · version {script.version.slice(0, 8)}</small></span></label>
            <button type="button" className="nav" onClick={() => setPreview(preview === script.key ? '' : script.key)}>{preview === script.key ? 'Hide' : 'Review'}</button>
            {preview === script.key && <pre className="terminal-output">{script.source}</pre>}
          </div>)}
      </div>
      <div className="remote-device-actions">
        <button type="button" className="primary" onClick={async () => {
          const currentScripts = scripts.filter(grant => catalog.scripts.some(script => script.key === grant.key && script.version === grant.version));
          const currentServers = serverKeys.filter(key => catalog.servers.some(server => server.key === key));
          if (await save({ id: device.id, name, serverKeys: currentServers, scripts: currentScripts, terminal, chat, requireApproval })) {
            setScripts(currentScripts); setServerKeys(currentServers); setSaved(true);
          }
        }}><ShieldCheck size={15}/> Save device permissions</button>
        <button type="button" onClick={async () => { if (confirmRevoke) await revoke(); else setConfirmRevoke(true); }}>
          {confirmRevoke ? 'Confirm revoke access' : 'Revoke access'}</button>
        {confirmRevoke && <button type="button" onClick={() => setConfirmRevoke(false)}>Cancel</button>}
      </div>
      {saved && <p className="remote-saved" role="status">Permissions saved. Existing device terminals and event streams were closed.</p>}
    </fieldset>
  </details>;
}
