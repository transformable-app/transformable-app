import React from 'react';
export const hostServiceChoices = [
  ['systemUpgrade','System package upgrades'], ['utilities','Build and operational utilities'], ['swap','Swap file'], ['firewall','UFW firewall and Fail2ban'],
  ['php','PHP and Composer'], ['node','Node.js'], ['mysql','MySQL database'], ['redis','Redis'], ['memcached','Memcached'],
  ['mongodb','MongoDB (Ubuntu 24.04 only)'], ['workers','Supervisor workers'], ['automaticUpdates','Automatic security updates'],
  ['logRotation','Log rotation'], ['aws','AWS CLI'], ['deployKey','Application deploy key'], ['nginxTuning','Nginx catch-all and upload limit'],
  ['sshHardening','Disable password SSH (requires working keys)'], ['mail','Local mail transport'], ['hideMotd','Hide login message'], ['preferIPv4','Prefer IPv4']
];
export function HostServices({ value, onChange, disabled }) {
  const set = (key, next) => onChange({ ...value, [key]: next });
  const allSelected = hostServiceChoices.every(([key]) => Boolean(value[key]));
  const setAll = selected => onChange({ ...value, ...Object.fromEntries(hostServiceChoices.map(([key]) => [key, selected])) });
  const input = (key, label, fallback = '', props = {}) => <label>{label}<input value={value[key] ?? fallback} onChange={e => set(key,e.target.value)} {...props}/></label>;
  return <fieldset className="managed-fields" disabled={disabled}><legend>Optional host services</legend>
    <p>Select only the components this host needs. Databases and caches listen locally. Existing credentials and data are retained.</p>
    <div className="managed-service-bulk"><button type="button" className="nav" disabled={disabled || allSelected} onClick={() => setAll(true)}>Select all optional services</button><button type="button" className="nav" disabled={disabled || !hostServiceChoices.some(([key]) => value[key])} onClick={() => setAll(false)}>Clear selection</button><span className="muted">{hostServiceChoices.filter(([key]) => value[key]).length} of {hostServiceChoices.length} selected</span></div>
    <div className="managed-service-choices">{hostServiceChoices.map(([key,label]) => <label key={key}><input type="checkbox" checked={Boolean(value[key])} onChange={e => set(key,e.target.checked)}/>{label}</label>)}</div>
    {input('appUser','Application user','forge')}{input('timezone','Host timezone','UTC')}{input('hostname','Hostname (optional)')}{input('gitName','Git author name (optional)')}{input('gitEmail','Git author email (optional)','',{type:'email'})}
    {value.swap && <label>Swap size<select value={value.swapGiB ?? 1} onChange={e => set('swapGiB',Number(e.target.value))}>{[1,2,4,8].map(size => <option key={size} value={size}>{size} GiB</option>)}</select></label>}
    {value.php && <><label>PHP version<select value={value.phpVersion || '8.5'} onChange={e => set('phpVersion',e.target.value)}>{['8.3','8.4','8.5'].map(version => <option key={version}>{version}</option>)}</select></label><label className="managed-check"><input type="checkbox" checked={Boolean(value.phpExtras)} onChange={e=>set('phpExtras',e.target.checked)}/>PHP development packages, IMAP, and Swoole (repository support required)</label></>}
    {value.node && <><label>Node.js version<select value={value.nodeVersion || '22'} onChange={e => set('nodeVersion',e.target.value)}>{['22','24','26'].map(version => <option key={version}>{version}</option>)}</select></label><label className="managed-check"><input type="checkbox" checked={Boolean(value.nodeTools)} onChange={e => set('nodeTools',e.target.checked)}/>Install PM2, Gulp, Yarn, pnpm, and Bun</label></>}
    {value.mysql && <>{input('databaseName','Database name','transformable')}{input('databaseUser','Database user','transformable')}{input('databasePassword','Initial database password','',{type:'password',autoComplete:'new-password',minLength:16})}<p>Uses the Ubuntu MySQL package. The password creates a new localhost user; it does not reset an existing user.</p></>}
    {input('sourceHost','Source-control SSH host (optional)')}{value.sourceHost && input('sourceFingerprint','Trusted host SHA-256 fingerprint')}<label>Trusted reverse proxy CIDRs (optional)<textarea rows={3} value={value.trustedProxies || ''} onChange={e=>set('trustedProxies',e.target.value)}/><span className="muted">Only these addresses can supply forwarded client addresses.</span></label>
    {value.aws && <>{input('awsVersion','AWS CLI version (2.x.y)')}{input('awsSha256','SHA-256 for your host architecture')}<p>Provide the checksum for the selected AWS CLI archive. The installer verifies it before execution.</p></>}
  </fieldset>;
}
