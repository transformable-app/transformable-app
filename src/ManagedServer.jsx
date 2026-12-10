import React, { useEffect, useState, useRef } from 'react';

import { initialFieldValues } from '../desktop/app-fields.mjs';

export function ManagedServer({ server, owner, request, signedIn }) {
  const ref = { id: server.id, owner: server.local ? '' : owner || '' };
  const [data, setData] = useState({ apps: [], operations: [], server: null });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [inspection, setInspection] = useState('');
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
  async function refresh() { const result = await request('managedList', { ref }); setData(result); return result; }
  async function perform(action) {
    setError(''); setBusy(true);
    try { await action(); await refresh(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  useEffect(() => { let live = true; request('managedList', { ref }).then(value => { if (live) setData(value); }).catch(e => { if (live) setError(e.message); }); return () => { live = false; }; }, [server.id, owner]);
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
    <header><div><div className="side-label">DIRECT SSH</div><h2>Provision & deploy</h2><p>Experimental · live server validation pending. Local execution on {server.title}. Forge services remain in Dashboard.</p></div><button className="nav" disabled={busy} onClick={() => perform(refresh)}>Refresh</button></header>
    {error && <div className="notice" role="alert">{error}</div>}
    <div className="managed-columns">
      <section className="managed-card"><h3>Server setup</h3><p>Use a clean Ubuntu 24.04 or 26.04 host. Configure root SSH and verify its host key in Terminal first. Background operations require key or agent authentication. Inspection opens a terminal for login prompts when needed.</p>
        <button className="nav" disabled={busy} onClick={() => perform(async () => setInspection((await request('managedInspect', { ref })).output))}>Inspect prerequisites</button>
        {inspection && <pre className="managed-output">{inspection}</pre>}
        <label>Container manager<select value={manager} onChange={e => setManager(e.target.value)}><option value="portainer">Portainer · rootless Docker</option><option value="komodo">Komodo · system Docker</option></select></label>
        <label>Manager HTTPS domain<input value={managerDomain} onChange={e => setManagerDomain(e.target.value)} placeholder="containers.example.com"/></label><label>ACME contact email<input type="email" value={managerEmail} onChange={e => setManagerEmail(e.target.value)}/></label><label>Manager admin password<input type="password" autoComplete="new-password" minLength={12} value={managerPassword} onChange={e => setManagerPassword(e.target.value)}/></label><p>Nginx, Docker, and certificate renewal run on the host. Setup preserves SSH keys and firewall rules. Ensure your provider firewall allows HTTP/HTTPS.</p>
        <button className="primary" disabled={busy || data.operations.some(op => ['running','submitted','reconnecting','cancel_requested'].includes(op.status))} onClick={() => perform(async () => { const result = await request('managedProvision', { ref, manager, managerDomain, managerEmail, managerPassword }); setManagerPassword(''); setSelected(result.id); })}>Review provisioning</button>
        {data.server && <p className="muted">Configured profile: {data.server.manager}. Read the operation result before installing apps.</p>}
      </section>
      <section className="managed-card"><h3>Install a container app</h3>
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
        <form onSubmit={event => { event.preventDefault(); perform(async () => { const result = await request('managedInstall', { ref, ...form, templateId: template?.templateId, fieldValues }); setSelected(result.id); setForm({ name:'', compose:'', env:'', domain:'', port:'', email:'' }); setTemplate(null); setFieldValues({}); setVisibleSecrets({}); setLibrarySlug(''); }); }}>
          {field('name', 'App name', { required: true, pattern: '[a-z][a-z0-9-]{0,47}' })}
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
          <label>Compose YAML<textarea rows={9} required value={form.compose} onChange={e => setForm({ ...form, compose: e.target.value })} spellCheck={false}/></label>
          <label>Environment (.env)<textarea rows={4} value={form.env} onChange={e => setForm({ ...form, env: e.target.value })} spellCheck={false}/><span className="muted">Encrypted on this device; stored with restricted permissions on the host.</span></label>
          {field('domain', 'HTTPS domain (optional)')}{field('port', 'Local proxy port', { type: 'number', min: 1024, max: 65535, required: Boolean(form.domain) })}{field('email', 'ACME contact email', { type: 'email', required: Boolean(form.domain) })}
          <button className="primary" disabled={busy || !data.server}>Review installation</button>
        </form>
      </section>
    </div>
    <section className="managed-card"><h3>Applications</h3>{!data.apps.length && <p>No local deployments yet.</p>}{data.apps.map(app => <div className="managed-row" key={app.id}><div><strong>{app.name}</strong><p>{app.domain || app.stack} · {app.status}</p></div><div>{['redeploy', 'remove'].map(action => <button key={action} className="nav" disabled={busy || app.status === 'removed'} onClick={() => perform(async () => { const result = await request('managedAppAction', { ref, appId: app.id, action }); setSelected(result.id); })}>{action === 'remove' ? 'Remove · retain volumes' : 'Redeploy saved version'}</button>)}</div></div>)}</section>
    <section className="managed-card"><h3>Operations</h3><p>Prepared remote work continues when Desktop disconnects. Cancel requests stop between stages; they do not interrupt package installation.</p>{data.operations.map(op => <div className="managed-row" key={op.id}><button className="nav" onClick={() => { setSelected(''); setTimeout(() => setSelected(op.id), 0); }}>{op.kind} · {op.status} · {new Date(op.createdAt).toLocaleString()}</button>{['failed','blocked','canceled'].includes(op.status) && <button className="nav" disabled={busy} onClick={() => perform(async () => { await request('managedRetry', { ref, operationId: op.id }); setSelected(''); setTimeout(() => setSelected(op.id), 0); })}>Review retry</button>}{['submitted','running','reconnecting'].includes(op.status) && <button className="nav" disabled={busy} onClick={() => perform(async () => { await request('managedStatus', { ref, operationId: op.id, cancel: true }); setSelected(op.id); })}>Request cancellation</button>}</div>)}{output && <pre className="managed-output" aria-live="polite">{output}</pre>}</section>
  </section>;
}
