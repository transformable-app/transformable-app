export function commandReplay(message) {
  const saved = message.replay;
  if (saved?.action === 'command' && typeof saved.command === 'string') {
    return { action: 'command', command: saved.command };
  }
  const text = message.content?.trim() || '';
  const fenced = /(?:^|\n)```(?:json)?[^\S\n]*\n([\s\S]*?)\n```$/i.exec(text);
  const trailing = /(?:^|\n)[^\S\n]*({\s*"action"\s*:[\s\S]*})$/.exec(text);
  for (const source of [text, fenced?.[1], trailing?.[1]]) {
    if (!source) continue;
    try {
      const proposal = JSON.parse(source);
      if (proposal?.action === 'command' && typeof proposal.command === 'string') {
        return { action: 'command', command: proposal.command };
      }
    } catch { /* Prose and command output are not executable proposals. */ }
  }
  return null;
}
