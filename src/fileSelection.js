export function sortFileEntries(entries) {
  return [...entries].sort((a, b) => Number(b.kind === 'd') - Number(a.kind === 'd') || a.name.localeCompare(b.name));
}

export function selectedFileEntries(entries, selection) {
  const names = new Set(selection?.names);
  return sortFileEntries(entries).filter(item => names.has(item.name));
}

export function selectFile(entries, selection, name, { shiftKey, metaKey, ctrlKey, toggle } = {}) {
  const ordered = sortFileEntries(entries).map(item => item.name);
  const names = (selection?.names || []).filter(value => ordered.includes(value));
  const additive = metaKey || ctrlKey || toggle;
  const anchor = ordered.indexOf(selection?.anchor);
  const index = ordered.indexOf(name);
  if (index === -1) return { names, anchor: selection?.anchor };
  if (shiftKey && anchor !== -1) {
    const range = ordered.slice(Math.min(anchor, index), Math.max(anchor, index) + 1);
    return { names: additive ? [...new Set([...names, ...range])] : range, anchor: selection.anchor };
  }
  return {
    names: additive ? names.includes(name) ? names.filter(value => value !== name) : [...names, name] : [name],
    anchor: name
  };
}
