// Script approvals are account-specific, even for identical bundled scripts.
export function scriptPermissions(catalog, serverKeys, grants) {
  const owners = new Set(catalog.servers.filter(server => serverKeys.includes(server.key)).map(server => server.owner));
  const selected = catalog.scripts.filter(script => grants.some(grant => grant.key === script.key && grant.version === script.version));
  return {
    choices: catalog.scripts.filter(script => owners.has(script.owner)),
    available: selected.filter(script => owners.has(script.owner)),
    unavailable: selected.filter(script => !owners.has(script.owner)),
    stale: grants.filter(grant => !selected.some(script => script.key === grant.key && script.version === grant.version)),
  };
}
