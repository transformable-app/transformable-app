const deploymentKey = node => node.server_id != null && node.app_id != null
  ? JSON.stringify([String(node.server_id), String(node.app_id)]) : null;

// App and site are two API projections of one deployment. Collapse by explicit
// identity, never by a domain or label that another deployment can share.
export function mergeApplicationNodes(graph) {
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  const apps = new Map();
  for (const node of graph.nodes) {
    const key = deploymentKey(node);
    if (node.type === 'app' && key) apps.set(key, [...(apps.get(key) || []), node]);
  }
  const aliases = new Map(), merged = new Map();
  for (const site of graph.nodes.filter(node => node.type === 'site')) {
    const key = deploymentKey(site), matches = key ? apps.get(key) || [] : [];
    const linked = new Set();
    for (const edge of graph.edges) {
      if (edge.type !== 'app_site') continue;
      const app = byId.get(edge.source === site.id ? edge.target : edge.target === site.id ? edge.source : null);
      if (app?.type !== 'app' || app.server_id == null || site.server_id == null || String(app.server_id) !== String(site.server_id)) continue;
      if (app.app_id != null && site.app_id != null && String(app.app_id) !== String(site.app_id)) continue;
      linked.add(app);
    }
    const app = matches.length === 1 ? matches[0] : matches.length === 0 && linked.size === 1 ? [...linked][0] : null;
    if (!app) continue;
    aliases.set(site.id, app.id);
    const current = merged.get(app.id) || app;
    const attributes = { ...site.attributes, ...current.attributes };
    for (const field of ['domain', 'status']) {
      if (attributes[field] == null && site.attributes?.[field] != null) attributes[field] = site.attributes[field];
    }
    merged.set(app.id, { ...current, label: attributes.domain || current.label || site.label, attributes });
  }
  const nodes = graph.nodes.filter(node => !aliases.has(node.id)).map(node => merged.get(node.id)
    || (node.type === 'site' ? { ...node, type: 'app' } : node));
  const seen = new Set(), edges = [];
  for (const edge of graph.edges) {
    const source = aliases.get(edge.source) || edge.source, target = aliases.get(edge.target) || edge.target;
    if (source === target) continue;
    const type = edge.type.split('_').map(part => part === 'site' ? 'app' : part).join('_');
    const key = JSON.stringify([source, target, type]);
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push(source === edge.source && target === edge.target && type === edge.type ? edge : { ...edge, source, target, type });
  }
  return { ...graph, nodes, edges };
}

// Ownership is explicit in inventory even when the topology API omits edges.
// Use server IDs rather than names so containers cannot attach to the wrong host.
export function connectInfrastructure(graph) {
  graph = mergeApplicationNodes(graph);
  const edges = [...graph.edges];
  const servers = new Map(graph.nodes.filter(node => node.type === 'server' && node.server_id != null)
    .map(node => [String(node.server_id), node]));
  const pair = (a, b) => JSON.stringify([a, b].sort());
  const connected = new Set(edges.map(edge => pair(edge.source, edge.target)));
  for (const node of graph.nodes) {
    if (!['app', 'container', 'site'].includes(node.type) || node.server_id == null) continue;
    const server = servers.get(String(node.server_id));
    if (!server || connected.has(pair(server.id, node.id))) continue;
    edges.push({ id: `ownership:${server.id}:${node.id}`, source: server.id, target: node.id,
      type: `server_${node.type}`, attributes: {} });
    connected.add(pair(server.id, node.id));
  }
  return { ...graph, edges };
}
