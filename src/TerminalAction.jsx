import React from 'react';

export function TerminalAction({ label, title = label, onClick, disabled, children, expanded, controls }) {
  return <span title={title}>
    <button type="button" className="terminal-action" aria-label={label} onClick={onClick} disabled={disabled}
      aria-expanded={expanded} aria-controls={controls}>
      {children}
    </button>
  </span>;
}
