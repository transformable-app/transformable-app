function hostname(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.hostname : null;
  } catch { return null; }
}
const safeText = value => typeof value === 'string' && value.length <= 160 && !/[\x00-\x1f\x7f]/.test(value) ? value : null;

// Older topology deployments omit sites. Use the existing authenticated mobile
// inventory and return only display fields, never full URLs or raw app records.
async function loadTopology(getTopology, getAppsPage) {
  const graph = await getTopology();
  if (graph?.schema_version !== 1 || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) throw new Error('Invalid infrastructure map response.');
  if (graph.nodes.some(node => node.type === 'site')) return graph;
  const nodes = [...graph.nodes], edges = [...graph.edges];
  const servers = new Map(nodes.filter(n => n.type === 'server' && n.server_id != null).map(n => [String(n.server_id), n]));
  const apps = new Map(nodes.filter(n => n.type === 'app' && n.app_id != null && n.server_id != null)
    .map(n => [JSON.stringify([String(n.server_id), String(n.app_id)]), n]));
  const seen = new Set(nodes.map(n => n.id));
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
        const id = `site:${serverId}:${appId}`;
        if (seen.has(id)) continue;
        const domain = hostname(row.site_url) || hostname(row.website_url);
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
