import React, { useEffect, useState, useRef } from 'react';

import { HostServices } from './HostServices.jsx';
import { initialFieldValues } from '../desktop/app-fields.mjs';

export function ManagedAccordion({ title, defaultOpen = false, reveal, children }) {
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => { if (reveal) setOpen(true); }, [reveal]);
  return <details className="managed-card managed-accordion" open={open} onToggle={event => setOpen(event.currentTarget.open)}><summary><h3>{title}</h3></summary><div className="managed-accordion-body">{children}</div></details>;
}
export function ManagedServer({ server, owner, request, signedIn, addLocal, openBackupFiles }) {
  const ref = { id: server.id, owner: server.local ? '' : owner || '' };
  const [data, setData] = useState({ apps: [], operations: [], server: null });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [inspection, setInspection] = useState('');
  const [login, setLogin] = useState({ user: 'ubuntu', method: 'password', keyPath: '', password: '', passphrase: '', sudoPassword: '' });
  const [output, setOutput] = useState('');
  const [selected, setSelected] = useState('');
  const [catalog, setCatalog] = useState([]);
  const [form, setForm] = useState({ name: '', compose: '', env: '', domain: '', port: '', email: '' });
  const [template, setTemplate] = useState(null);
  const [fieldValues, setFieldValues] = useState({});
  const [visibleSecrets, setVisibleSecrets] = useState({});
  const [librarySlug, setLibrarySlug] = useState('');
  const selectionRevision = useRef(0);
  useEffect(() => { selectionRevision.current++; setTemplate(null); setFieldValues({}); setVisibleSecrets({}); setLibrarySlug(''); }, [signedIn, owner, server.id]);
  const [architecture, setArchitecture] = useState('amd64');
  const [managerDomain, setManagerDomain] = useState('');
  const [managerEmail, setManagerEmail] = useState('');
  const [managerPassword, setManagerPassword] = useState('');
  const [manager, setManager] = useState('portainer');
  const [services, setServices] = useState({});
  const [editingApp, setEditingApp] = useState(null);
  const [readOutput, setReadOutput] = useState('');
  const [dockerHealth, setDockerHealth] = useState(null);
  const [hostService, setHostService] = useState('nginx');
  const [installReveal, setInstallReveal] = useState(0);
  const activeOperation = data.operations.some(op => ['running','submitted','reconnecting','cancel_requested'].includes(op.status));
  async function appAction(app, action, backupId) {
    await perform(async () => { const result = await request('managedAppAction', { ref, appId: app.id, action, backupId }); setSelected(result.id); });
  }
  async function refresh() { const result = await request('managedList', { ref }); setData(result); return result; }
  async function perform(action) {
    setError(''); setBusy(true);
    try { await action(); await refresh(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  useEffect(() => {
    let live = true;
    setLogin({ user: 'ubuntu', method: 'password', keyPath: '', password: '', passphrase: '', sudoPassword: '' });
    request('managedList', { ref }).then(value => { if (live) { setData(value); setLogin({ ...value.login, password: '', passphrase: '', sudoPassword: '' }); } }).catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [server.id, owner]);
  useEffect(() => {
    if (!selected) return;
    let live = true, timer;
    async function poll() {
      try {
        const result = await request('managedStatus', { ref, operationId: selected });
        if (!live) return;
        setOutput(`${result.status} · ${result.phase}\n\n${result.output}`);
        await refresh();
        if (['submitted', 'running', 'reconnecting', 'cancel_requested'].includes(result.status)) timer = setTimeout(poll, 4000);
      } catch (e) { if (live) setError(e.message); }
    }
    poll(); return () => { live = false; clearTimeout(timer); };
  }, [selected, server.id, owner]);
  const field = (key, label, props = {}) => <label>{label}<input value={form[key]} onChange={event => setForm({ ...form, [key]: event.target.value })} {...props}/></label>;
  return <section className="managed-workspace">
    <header><div><div className="side-label">DIRECT SSH</div><h2>Apps</h2><p>Experimental · live server validation pending. Local execution on {server.title}.</p></div><button className="nav" disabled={busy} onClick={() => perform(async () => setData(await request('managedRefresh', { ref })))}>Refresh</button></header>
    {error && <div className="notice" role="alert">{error}</div>}
    <div className="managed-columns">
      <ManagedAccordion title="Create server" defaultOpen><button className="nav" onClick={addLocal}>Add another SSH host</button><p>Use a clean Ubuntu 24.04 or 26.04 host. Sign in as root or an Ubuntu user with sudo access. Verify the host key in Terminal first using the same host and port.</p>
        <form onSubmit={event => { event.preventDefault(); perform(async () => { await request('managedSaveConnection', { ref, ...login }); setLogin(old => ({ ...old, password: '', passphrase: '', sudoPassword: '' })); }); }}>
          <label>Ubuntu username<input autoComplete="username" required value={login.user} disabled={busy || activeOperation} onChange={e => setLogin({ ...login, user: e.target.value })}/></label>
          <label>SSH login<select value={login.method} disabled={busy} onChange={e => setLogin({ ...login, method: e.target.value, password: '', passphrase: '' })}><option value="password">Username and password</option><option value="key">SSH private key</option><option value="agent">SSH agent or config</option></select></label>
          {login.method === 'password' && <label>SSH password<input type="password" autoComplete="new-password" required value={login.password} disabled={busy} onChange={e => setLogin({ ...login, password: e.target.value })}/></label>}
          {login.method === 'key' && <><label>Private key path<input required placeholder="/Users/you/.ssh/id_ed25519" value={login.keyPath} disabled={busy} onChange={e => setLogin({ ...login, keyPath: e.target.value })}/></label><label>Key passphrase (optional)<input type="password" autoComplete="new-password" value={login.passphrase} disabled={busy} onChange={e => setLogin({ ...login, passphrase: e.target.value })}/></label></>}
          <label>Sudo password (optional)<input type="password" autoComplete="new-password" value={login.sudoPassword} disabled={busy} onChange={e => setLogin({ ...login, sudoPassword: e.target.value })}/></label>
          <p className="muted">Save before inspecting or provisioning. Password login uses the SSH password for sudo unless you supply a different one. Leave sudo password blank for passwordless sudo with a key or agent. Saving replaces the previous Apps login; re-enter any required passwords. Credentials are encrypted on this device. During an operation, you can update credentials for the same SSH user to reconnect.</p>
          {data.login?.saved && <p className="muted">Saved Apps login: {data.login.user} · {data.login.method === 'password' ? 'password' : data.login.method === 'key' ? 'SSH key' : 'SSH agent or config'}.</p>}
          <button className="nav" disabled={busy}>Save Apps login</button>
        </form>
        <button className="nav" disabled={busy} onClick={() => perform(async () => setInspection((await request('managedInspect', { ref })).output))}>Inspect prerequisites</button>
        {inspection && <pre className="managed-output">{inspection}</pre>}
        <label>Container manager<select value={manager} onChange={e => setManager(e.target.value)}><option value="portainer">Portainer · rootless Docker</option><option value="komodo">Komodo · system Docker</option></select></label>
        <label>Manager HTTPS domain<input value={managerDomain} onChange={e => setManagerDomain(e.target.value)} placeholder="containers.example.com"/></label><label>ACME contact email<input type="email" value={managerEmail} onChange={e => setManagerEmail(e.target.value)}/></label><label>Manager admin password<input type="password" autoComplete="new-password" minLength={12} value={managerPassword} onChange={e => setManagerPassword(e.target.value)}/></label><p>Nginx, Docker, and certificate renewal run on the host. Setup preserves SSH keys and firewall rules. Ensure your provider firewall allows HTTP/HTTPS.</p>
        <HostServices value={services} onChange={setServices} disabled={busy || activeOperation}/>
        {data.server && <button className="nav" disabled={busy || activeOperation} onClick={() => perform(async () => { const result = await request('managedServices', { ref, services }); setSelected(result.id); setServices(old => ({ ...old, databasePassword: '' })); })}>Review optional service changes</button>}
        <button className="primary" disabled={busy || data.operations.some(op => ['running','submitted','reconnecting','cancel_requested'].includes(op.status))} onClick={() => perform(async () => { const result = await request('managedProvision', { ref, manager, managerDomain, managerEmail, managerPassword, services }); setManagerPassword(''); setServices(old => ({ ...old, databasePassword: '' })); setSelected(result.id); })}>Review provisioning</button>
        {data.server && <p className="muted">Configured profile: {data.server.manager}. Read the operation result before installing apps.</p>}
      </ManagedAccordion>
      <ManagedAccordion title={editingApp ? "Edit app configuration" : "Install app"} reveal={installReveal}>
        {signedIn && <><button className="nav" disabled={busy} onClick={() => perform(async () => setCatalog((await request('managedLibrary')).list))}>Browse Transformable library</button>
          {!!catalog.length && <label>Library app<select value={librarySlug} disabled={busy} onChange={e => {
            const slug = e.target.value, revision = ++selectionRevision.current;
            setLibrarySlug(slug); setTemplate(null); setFieldValues({}); setVisibleSecrets({});
            setForm(old => ({ ...old, compose: '', env: '' }));
            perform(async () => {
            const value = await request('managedTemplate', { slug });
            if (revision !== selectionRevision.current) return;
            setTemplate(value); setFieldValues(initialFieldValues(value.fields));
            setForm(old => ({ ...old, compose: architecture === 'arm64' ? value.composeArm64 || value.compose : value.compose }));
          }); }}><option value="" disabled>Select an app</option>{catalog.map(item => <option key={item.slug} value={item.slug}>{item.name}</option>)}</select></label>}</>}
        <p>Paste a trusted Compose definition. Bind proxy ports to 127.0.0.1. Library entries with custom setup hooks need manual configuration.</p>
        {template && <><p className="muted">Source: {template.source} · {template.revision || 'unversioned snapshot'} · {template.name}</p><label>Template architecture<select value={architecture} onChange={e => { setArchitecture(e.target.value); setForm(old => ({ ...old, compose: e.target.value === 'arm64' ? template.composeArm64 || template.compose : template.compose })); }}><option value="amd64">amd64</option><option value="arm64">arm64</option></select></label><details><summary>Library environment defaults (review before use)</summary><pre>{typeof template.environment === 'string' ? template.environment : JSON.stringify(template.environment, null, 2)}</pre></details></>}
        <form onSubmit={event => { event.preventDefault(); perform(async () => { const result = await request(editingApp ? 'managedConfigure' : 'managedInstall', { ref, appId: editingApp, ...form, templateId: template?.templateId, fieldValues }); setSelected(result.id); setForm({ name:'', compose:'', env:'', domain:'', port:'', email:'' }); setTemplate(null); setFieldValues({}); setVisibleSecrets({}); setLibrarySlug(''); setEditingApp(null); }); }}>
          {field('name', 'App name', { required: true, readOnly: Boolean(editingApp), pattern: '[a-z][a-z0-9-]{0,47}' })}
          {template?.fields?.length > 0 && <fieldset className="managed-fields"><legend>App configuration</legend>
            {template.fields.map(definition => {
              const value = fieldValues[definition.slug] ?? '';
              const update = event => setFieldValues(old => ({ ...old, [definition.slug]: event.target.value }));
              const props = { value, onChange: update, required: definition.required, placeholder: definition.placeholder, autoComplete: definition.secret ? 'new-password' : 'off' };
              return <label key={definition.slug}>{definition.label}{definition.required ? ' *' : ' (optional)'}
                {definition.type === 'select' ? <select {...props}>{!definition.required && <option value="">None</option>}{definition.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
                  : definition.slug === 'timezone' ? <select {...props}>{[...new Set(['UTC', value, ...(Intl.supportedValuesOf?.('timeZone') || [])])].filter(Boolean).map(zone => <option key={zone}>{zone}</option>)}</select>
                  : ['textarea','wysiwyg'].includes(definition.type) ? <textarea {...props} rows={3}/>
                  : <input {...props} type={definition.secret ? visibleSecrets[definition.slug] ? 'text' : 'password' : definition.type === 'integer' ? 'number' : ['url','email'].includes(definition.type) ? definition.type : 'text'} step={definition.type === 'integer' ? 1 : undefined}/>}
                {definition.secret && <span className="managed-secret-actions"><button className="nav" type="button" onClick={() => setVisibleSecrets(old => ({ ...old, [definition.slug]: !old[definition.slug] }))}>{visibleSecrets[definition.slug] ? 'Hide' : 'Show'} {definition.label}</button><button className="nav" type="button" onClick={() => { const bytes = crypto.getRandomValues(new Uint8Array(32)); setFieldValues(old => ({ ...old, [definition.slug]: [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('') })); }}>Generate</button></span>}
              </label>;
            })}
          </fieldset>}
          <label>Compose YAML<textarea rows={9} required={!editingApp} placeholder={editingApp ? "Leave blank to retain saved Compose" : undefined} value={form.compose} onChange={e => setForm({ ...form, compose: e.target.value })} spellCheck={false}/></label>
          <label>Environment (.env)<textarea rows={4} value={form.env} onChange={e => setForm({ ...form, env: e.target.value })} spellCheck={false}/><span className="muted">Encrypted on this device; stored with restricted permissions on the host.</span></label>
          {field('domain', 'HTTPS domain (optional)', { readOnly: Boolean(editingApp) })}{field('port', 'Local proxy port', { type: 'number', min: 1024, max: 65535, required: Boolean(form.domain) })}{field('email', 'ACME contact email', { type: 'email', required: Boolean(form.domain) })}
          <button className="primary" disabled={busy || !data.server}>{editingApp ? 'Review configuration changes' : 'Review installation'}</button>{editingApp && <button type="button" className="nav" onClick={() => { setEditingApp(null); setForm({ name:'',compose:'',env:'',domain:'',port:'',email:'' }); }}>Cancel editing</button>}
        </form>
      </ManagedAccordion>
    </div>
    <ManagedAccordion title="Applications">
      <section className="managed-health">
        <div className="managed-health-heading"><h4>Docker and container health</h4><button className="nav" disabled={busy || activeOperation} onClick={() => perform(async () => setDockerHealth(await request('managedHealth', { ref })))}>Check health</button></div>
        {dockerHealth && <><div className="managed-health-summary"><span className={`managed-health-indicator ${dockerHealth.daemonHealthy ? 'is-healthy' : 'is-unhealthy'}`}/><strong>Docker {dockerHealth.daemonHealthy ? 'healthy' : 'unavailable'}</strong><span>Manager: {dockerHealth.manager}</span><span>Client {dockerHealth.clientVersion || '—'} · Engine {dockerHealth.daemonVersion || '—'}</span></div>
          {!dockerHealth.daemonHealthy ? <p className="muted">The selected Docker manager could not reach its engine.</p> : !dockerHealth.containers.length ? <p className="muted">No containers found.</p> : <div className="managed-health-containers">{dockerHealth.containers.map(container => { const detail = `${container.state} ${container.status}`.toLowerCase(); const tone = /unhealthy|exited|dead|created/.test(detail) ? 'is-unhealthy' : /restarting|starting|paused/.test(detail) ? 'is-warning' : container.state === 'running' && (!/health/.test(detail) || /healthy/.test(detail)) ? 'is-healthy' : 'is-warning'; return <div className={`managed-health-container ${tone}`} key={container.name}><span className={`managed-health-indicator ${tone}`}/><strong>{container.name}</strong><span>{container.image}</span><span>{container.status || container.state}</span></div>; })}</div>}
        </>}
      </section>
      {!data.apps.length && <p>No local deployments yet.</p>}
      {data.apps.map(app => <article className="managed-app" key={app.id}>
        <h4>{app.name} <span className="muted">{app.status}</span></h4><p>{app.domain || app.stack}</p>
        <div className="managed-actions">
          {['status','logs'].map(action => <button key={action} className="nav" disabled={busy} onClick={() => perform(async () => setReadOutput((await request('managedAppRead',{ref,appId:app.id,action})).output))}>{action === 'logs' ? 'Logs' : 'Container status'}</button>)}
          <button className="nav" disabled={busy || activeOperation || app.status === 'removed'} onClick={() => perform(async () => { setForm(await request('managedAppConfig', {ref,appId:app.id})); setEditingApp(app.id); setTemplate(null); setFieldValues({}); setLibrarySlug(''); setInstallReveal(old=>old+1); })}>Edit configuration</button>
          {['start','stop','restart','update','redeploy','backup','remove'].map(action => <button key={action} className="nav" disabled={busy || activeOperation || app.status === 'removed'} onClick={() => appAction(app,action)}>{({update:'Pull images & update',redeploy:'Redeploy saved version',remove:'Remove · retain volumes',backup:'Back up volumes'})[action] || action[0].toUpperCase()+action.slice(1)}</button>)}
        </div>
        {!!app.backups?.length && <div><h5>Backups</h5>{app.backups.map(backup => <div className="managed-row" key={backup.id}><span>{new Date(backup.createdAt).toLocaleString()} · {backup.status}</span><button className="nav" disabled={busy || activeOperation || backup.status !== 'ready' || app.status === 'removed'} onClick={() => appAction(app,'restore',backup.id)}>Review restore</button><button className="nav" disabled={backup.status !== 'ready'} onClick={() => openBackupFiles(backup.path)}>Open in Files / download</button></div>)}</div>}
      </article>)}
      {readOutput && <pre className="managed-output">{readOutput}</pre>}
    </ManagedAccordion>
    <ManagedAccordion title="Host services"><div className="managed-actions">{['mysql','mongodb'].map(database => <button key={database} className="nav" disabled={busy || activeOperation} onClick={()=>perform(()=>request('managedDatabaseBackup',{ref,database,databaseUser:services.databaseUser || 'transformable'}))}>{database === 'mysql' ? 'MySQL dump in Terminal' : 'MongoDB dump in Terminal'}</button>)}</div><p>Database dumps reuse the bundled scripts. Read the terminal output for the backup path, then download through Files.</p><button className="nav" disabled={busy} onClick={()=>perform(async()=>setReadOutput((await request('managedDeployPublicKey',{ref,user:services.appUser || 'forge'})).output))}>Show application deploy public key</button>
      <label>Service<select value={hostService} onChange={e=>setHostService(e.target.value)}>{['nginx','mysql','redis-server','memcached','mongod','supervisor','fail2ban','docker','php8.3-fpm','php8.4-fpm','php8.5-fpm'].map(name=><option key={name}>{name}</option>)}</select></label>
      <div className="managed-actions">{['status','start','stop','restart','reload','enable','disable'].map(action=><button key={action} className="nav" disabled={busy || (action !== 'status' && activeOperation)} onClick={()=>perform(async()=>{const result=await request('managedServiceAction',{ref,service:hostService,action}); if(result.id) setSelected(result.id); else setReadOutput(result.output);})}>{action}</button>)}</div>
      {readOutput && <pre className="managed-output">{readOutput}</pre>}
    </ManagedAccordion>
    <ManagedAccordion title="Operations" reveal={selected}><p>Prepared remote work continues when Desktop disconnects. Cancel requests stop between stages; they do not interrupt package installation.</p>{data.operations.map(op => <div className="managed-row" key={op.id}><button className="nav" onClick={() => { setSelected(''); setTimeout(() => setSelected(op.id), 0); }}>{op.kind} · {op.status} · {new Date(op.createdAt).toLocaleString()}</button>{op.kind !== 'backup' && ['failed','blocked','canceled','interrupted'].includes(op.status) && <button className="nav" disabled={busy} onClick={() => perform(async () => { await request('managedRetry', { ref, operationId: op.id }); setSelected(''); setTimeout(() => setSelected(op.id), 0); })}>Review retry</button>}{['submitted','running','reconnecting'].includes(op.status) && <button className="nav" disabled={busy} onClick={() => perform(async () => { await request('managedStatus', { ref, operationId: op.id, cancel: true }); setSelected(op.id); })}>Request cancellation</button>}</div>)}{output && <pre className="managed-output" aria-live="polite">{output}</pre>}</ManagedAccordion>
  </section>;
}
