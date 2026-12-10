// Ownership is explicit in inventory even when the topology API omits edges.
// Use server IDs rather than names so containers cannot attach to the wrong host.
export function connectInfrastructure(graph) {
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
