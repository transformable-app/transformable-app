import React, { useEffect, useMemo, useState } from 'react';
import { Copy } from 'lucide-react';
import { pairingQr } from './pairingQr.js';

export function PairingInvitation({ bundle, request }) {
  const [now, setNow] = useState(Date.now);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const code = useMemo(() => {
    try { return pairingQr(bundle); } catch { return null; }
  }, [bundle]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (now >= bundle.expiresAt) return <div className="remote-invitation" role="status">
    <strong>Invitation expired</strong><p className="muted">Create another invitation to pair your phone.</p>
  </div>;
  return <div className="remote-invitation">
    <div className="remote-qr-pairing">
      {code ? <svg className="remote-qr" viewBox={`0 0 ${code.size} ${code.size}`} role="img" aria-label="Scan this pairing invitation with Transformable Mobile" shapeRendering="crispEdges">
        <rect width={code.size} height={code.size} fill="#fff"/>
        <path d={code.path} fill="#000"/>
      </svg> : <p role="status">This invitation is too large for a QR code. Copy the pairing bundle below.</p>}
      <div className="remote-qr-instructions">
        <h3>Connect your phone</h3>
        <ol><li>Open Remote control in Transformable Mobile.</li><li>Tap <strong>Scan QR code</strong> and scan this invitation.</li><li>Select a reachable address and request desktop approval.</li><li>Approve the device here, then grant its permissions.</li></ol>
        <p className="muted">Expires at {new Date(bundle.expiresAt).toLocaleTimeString()} · works once. Both devices need LAN or Tailscale access.</p>
      </div>
    </div>
    <details><summary>Copy JSON instead</summary>
      <label>Pairing bundle<textarea rows={5} readOnly value={JSON.stringify(bundle)}/></label>
      <button type="button" onClick={async () => {
        setError('');
        try { await request('terminalCopy', { text: JSON.stringify(bundle) }); setCopied(true); }
        catch { setError('Could not copy the invitation. Select the JSON and copy it manually.'); }
      }}><Copy size={14}/> {copied ? 'Copied' : 'Copy pairing bundle'}</button>
    </details>
    {error && <p role="alert">{error}</p>}
  </div>;
}
