import React from 'react';

export function TerminalAction({ label, title = label, onClick, disabled, children, expanded, controls, attention }) {
  return <span title={title}>
    <button type="button" className={attention ? 'terminal-action terminal-action-attention' : 'terminal-action'} aria-label={label} onClick={onClick} disabled={disabled}
      aria-expanded={expanded} aria-controls={controls}>
      {children}
    </button>
  </span>;
}
