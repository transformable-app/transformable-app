function hostname(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.hostname : null;
  } catch { return null; }
}
const safeText = value => typeof value === 'string' && value.length <= 160 && !/[\x00-\x1f\x7f]/.test(value) ? value : null;

// Topology can contain sites for only some servers. Reconcile the authenticated
// mobile inventory without replacing authoritative sites or exposing raw records.
async function loadTopology(getTopology, getAppsPage) {
  const graph = await getTopology();
  if (graph?.schema_version !== 1 || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) throw new Error('Invalid infrastructure map response.');
  const nodes = [...graph.nodes], edges = [...graph.edges];
  const servers = new Map(nodes.filter(n => n.type === 'server' && n.server_id != null).map(n => [String(n.server_id), n]));
  const apps = new Map(nodes.filter(n => n.type === 'app' && n.app_id != null && n.server_id != null)
    .map(n => [JSON.stringify([String(n.server_id), String(n.app_id)]), n]));
  // An app is already an authenticated deployment record. Keep its site visible
  // even if an older deployment cannot serve the separate apps projection.
  const siteKey = (serverId, appId) => JSON.stringify([String(serverId), String(appId)]);
  const authoritative = new Set(nodes.filter(n => n.type === 'site' && n.server_id != null && n.app_id != null)
    .map(n => siteKey(n.server_id, n.app_id)));
  const sites = new Map();
  for (const app of apps.values()) {
    const server = servers.get(String(app.server_id));
    if (!server) continue;
    if (authoritative.has(siteKey(app.server_id, app.app_id))) continue;
    const id = `site:${app.server_id}:${app.app_id}`;
    const site = { id, type: 'site', site_id: app.app_id, app_id: app.app_id, server_id: app.server_id,
      label: safeText(app.label) || 'Site', attributes: { domain: null, status: null } };
    nodes.push(site); sites.set(id, site);
    edges.push({ id: `server_site:${app.server_id}:${app.app_id}`, type: 'server_site', source: server.id, target: id, attributes: {} });
    edges.push({ id: `app_site:${app.server_id}:${app.app_id}`, type: 'app_site', source: app.id, target: id, attributes: {} });
  }
  const seen = new Set();
  let status = 'available';
  try {
    for (let page = 1; ; page++) {
      const result = await getAppsPage(page);
      if (!Array.isArray(result?.list)) throw new Error('Invalid site inventory response.');
      for (const row of result.list) {
        const serverId = row.server?.id, appId = row.id;
        if (serverId == null || !['number', 'string'].includes(typeof appId) || String(appId) === '') continue;
        const server = servers.get(String(serverId));
        if (!server) continue;
        if (authoritative.has(siteKey(serverId, appId))) continue;
        const id = `site:${serverId}:${appId}`;
        if (seen.has(id)) continue;
        const domain = hostname(row.site_url) || hostname(row.website_url);
        const existing = sites.get(id);
        if (existing) {
          existing.label = domain || safeText(row.title) || existing.label;
          existing.attributes = { domain, status: safeText(row.status) };
          seen.add(id);
          continue;
        }
        nodes.push({ id, type: 'site', site_id: appId, app_id: appId, server_id: serverId,
          label: domain || safeText(row.title) || 'Site', attributes: { domain, status: safeText(row.status) } });
        seen.add(id);
        edges.push({ id: `server_site:${serverId}:${appId}`, type: 'server_site', source: server.id, target: id, attributes: {} });
        const app = apps.get(JSON.stringify([String(serverId), String(appId)]));
        if (app) edges.push({ id: `app_site:${serverId}:${appId}`, type: 'app_site', source: app.id, target: id, attributes: {} });
      }
      const lastPage = Number(result.last_page);
      if (!Number.isFinite(lastPage) || lastPage < 0) throw new Error('Invalid site inventory pagination.');
      if (page >= lastPage) break;
      if (page >= 100) { status = 'partial'; break; }
    }
  } catch { status = 'failed'; }
  return { ...graph, nodes, edges, site_inventory: { source: 'mobile_apps', status } };
}
module.exports = { loadTopology };
