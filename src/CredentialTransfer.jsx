import React, { useState } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, KeyRound } from 'lucide-react';

export function CredentialTransfer({ request, disabled, setBusy, imported }) {
  const [mode, setMode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [working, setWorking] = useState(false);
  function choose(next) {
    setMode(next);
    setPassword('');
    setConfirmation('');
    setError('');
    setStatus('');
  }
  async function transfer() {
    setError('');
    setStatus('');
    if (password.length < 12 || new TextEncoder().encode(password).length > 1024) {
      setError('Enter a transfer password of at least 12 characters and at most 1024 bytes.');
      return;
    }
    if (mode === 'export' && password !== confirmation) {
      setError('The transfer passwords do not match.');
      return;
    }
    setWorking(true);
    setBusy(true);
    try {
      const result = await request(mode === 'export' ? 'exportCredentials' : 'importCredentials', { password });
      if (result.canceled) return;
      if (mode === 'import') imported(result);
      setStatus(`${mode === 'export' ? 'Exported' : 'Imported'} ${result.count} saved SSH connection${result.count === 1 ? '' : 's'}.`);
      setMode('');
      setPassword('');
      setConfirmation('');
    } catch (error) { setError(error.message); }
    finally { setWorking(false); setBusy(false); }
  }
  return <section className="credential-transfer" aria-labelledby="credential-transfer-title">
    <h3 id="credential-transfer-title"><KeyRound size={16}/> Transfer saved credentials</h3>
    <p>Copy all saved SSH usernames and sudo passwords to another device, including local servers and all accounts.</p>
    <p>The file is encrypted with a transfer password. SSH keys and account sign-in sessions are not included.</p>
    {!mode ? <div className="credential-transfer-actions">
      <button type="button" disabled={disabled} onClick={() => choose('export')}><ArrowUpFromLine size={15}/> Export credentials</button>
      <button type="button" disabled={disabled} onClick={() => choose('import')}><ArrowDownToLine size={15}/> Import credentials</button>
    </div> : <>
      <label>{mode === 'export' ? 'Create transfer password' : 'Transfer file password'}
        <input type="password" value={password} autoFocus autoComplete={mode === 'export' ? 'new-password' : 'off'}
          disabled={disabled} onChange={event => setPassword(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); if (!disabled) transfer(); } }}/>
        <span className="muted">{mode === 'export'
          ? 'Use at least 12 characters. Enter this password on the other device to import the file.'
          : 'Use the password you created when exporting this file.'}</span>
      </label>
      {mode === 'export' && <label>Confirm transfer password
        <input type="password" value={confirmation} autoComplete="new-password" disabled={disabled}
          onChange={event => setConfirmation(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); if (!disabled) transfer(); } }}/>
      </label>}
      {mode === 'import' && <p>Matching connections and supplied passwords will be updated. Other connections will be kept. Review the import before saving.</p>}
      <div className="credential-transfer-actions">
        <button type="button" disabled={disabled} onClick={transfer}>{working ? 'Working…' : mode === 'export' ? 'Choose export location…' : 'Choose import file…'}</button>
        <button type="button" disabled={disabled} onClick={() => choose('')}>Cancel</button>
      </div>
    </>}
    {error && <div className="notice" role="alert">{error}</div>}
    {status && <div className="credential-transfer-status" role="status">{status}</div>}
  </section>;
}
