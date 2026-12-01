export function fileDropPlan(source, side, directory, serverId) {
  if (!source || !['local', 'remote'].includes(source.side) || !['local', 'remote'].includes(side)
    || source.serverId !== serverId || typeof source.directory !== 'string' || !source.directory.startsWith('/')
    || typeof directory !== 'string' || !directory.startsWith('/') || !Array.isArray(source.items) || !source.items.length) return null;
  const names = new Set();
  for (const item of source.items) {
    if (!item || typeof item.name !== 'string' || !item.name || ['.', '..'].includes(item.name)
      || /[/\\\x00-\x1f\x7f]/.test(item.name) || !['-', 'd'].includes(item.kind) || names.has(item.name)) return null;
    names.add(item.name);
  }
  if (source.side !== side) return { operation: 'copy', from: source.side };
  const normalize = value => {
    const parts = [];
    for (const part of value.split('/')) {
      if (part === '..') parts.pop();
      else if (part && part !== '.') parts.push(part);
    }
    return '/' + parts.join('/');
  };
  const from = normalize(source.directory), to = normalize(directory);
  if (from === to || source.items.some(item => {
    const folder = (from === '/' ? '' : from) + '/' + item.name;
    return item.kind === 'd' && (to === folder || to.startsWith(folder + '/'));
  })) return null;
  return { operation: 'move', from: side };
}
