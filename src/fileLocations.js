export function fileLocationKey(owner, server) {
  return `fileLocation:${JSON.stringify([server.local ? '' : owner, server.id, server.ip_address])}`;
}

export function readFileLocations(storage, key, home) {
  let saved;
  try { saved = JSON.parse(storage.getItem(key)); } catch { /* Use defaults if storage is unavailable or invalid. */ }
  const directory = value => typeof value === 'string' && value.startsWith('/') && !value.includes('\0');
  return {
    local: directory(saved?.local) ? saved.local : home,
    remote: directory(saved?.remote) ? saved.remote : '.',
  };
}

export function rememberFileLocation(storage, key, side, directory) {
  try {
    let saved;
    try { saved = JSON.parse(storage.getItem(key)); } catch { /* Replace invalid data. */ }
    const locations = {};
    for (const pane of ['local', 'remote']) {
      if (typeof saved?.[pane] === 'string') locations[pane] = saved[pane];
    }
    storage.setItem(key, JSON.stringify({ ...locations, [side]: directory }));
  } catch { /* Navigation still works when storage is unavailable. */ }
}
