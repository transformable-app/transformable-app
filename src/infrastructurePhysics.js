export const nodeRadius = node => node.type === 'account' ? 25 : node.type === 'server' ? 23 : 18;

// Stable local orbits keep each server's resources together. Shared resources
// without a server remain in the account's outer orbit.
export function hierarchyTargets(nodes) {
  const targets = new Map(), account = nodes.find(node => node.type === 'account');
  if (account) targets.set(account.id, { x: 0, y: 0 });
  const servers = nodes.filter(node => node.type === 'server').sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const children = new Map(servers.map(server => [String(server.server_id), []]));
  const outer = [];
  for (const node of nodes) {
    if (node.type === 'account' || node.type === 'server') continue;
    const group = node.server_id != null && children.get(String(node.server_id));
    if (group) group.push(node); else outer.push(node);
  }
  let maxRadius = 120;
  for (const server of servers) {
    const group = children.get(String(server.server_id));
    for (const type of ['app', 'container', 'other']) {
      const members = group.filter(node => type === 'other' ? !['app', 'container'].includes(node.type) : node.type === type)
        .sort((a, b) => String(a.id).localeCompare(String(b.id)));
      const startRadius = type === 'app' ? 130 : type === 'container' ? 240 + Math.sqrt(group.filter(n => n.type === 'app').length) * 22 : 340;
      let index = 0, ring = 0;
      while (index < members.length) {
        const radius = startRadius + ring * 100, count = Math.min(members.length - index, Math.max(6, Math.floor(2 * Math.PI * radius / 110)));
        for (let slot = 0; slot < count; slot++) {
          const angle = slot / count * 2 * Math.PI - Math.PI / 2;
          targets.set(members[index++].id, { parentId: server.id, x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });
        }
        // Hidden infrastructure rings should not expand the whole account.
        // Neighboring app rings may overlap slightly for a compact overview.
        if (type === 'app') maxRadius = Math.max(maxRadius, radius + 30);
        ring++;
      }
    }
  }
  const spacing = maxRadius * 1.25 + 40;
  let index = 0, ring = 1;
  while (index < servers.length) {
    const count = Math.min(servers.length - index, ring * 6), radius = spacing * ring;
    for (let slot = 0; slot < count; slot++) {
      const angle = slot / count * 2 * Math.PI - Math.PI / 2 + (ring % 2 ? 0 : Math.PI / (ring * 6));
      targets.set(servers[index++].id, { parentId: account?.id, x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });
    }
    ring++;
  }
  const outerRadius = spacing * Math.max(1, ring - 1) + maxRadius + 180;
  outer.sort((a, b) => String(a.id).localeCompare(String(b.id))).forEach((node, i) => {
    const angle = i / Math.max(1, outer.length) * 2 * Math.PI;
    targets.set(node.id, { parentId: account?.id, x: Math.cos(angle) * outerRadius, y: Math.sin(angle) * outerRadius });
  });
  return targets;
}

// A damped spring layout: links pull connected resources together while repulsion
// and collision spacing keep the graph readable. Dragged nodes act as anchors.
export function stepLayout(nodes, links, draggedId, alpha = 1, hierarchy) {
  const byId = hierarchy ? new Map(nodes.map(node => [node.id, node])) : null;
  for (const node of nodes) {
    const target = hierarchy?.get(node.id), parent = target?.parentId ? byId.get(target.parentId) : null;
    node.vx += ((target ? (parent?.x || 0) + target.x : 0) - node.x) * (target ? .035 : .0007) * alpha;
    node.vy += ((target ? (parent?.y || 0) + target.y : 0) - node.y) * (target ? .035 : .0007) * alpha;
  }
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j];
      const dx = b.x - a.x || .01, dy = b.y - a.y || .01;
      const distance = Math.max(1, Math.hypot(dx, dy));
      const clearance = nodeRadius(a) + nodeRadius(b) + 38;
      const force = (Math.min(5, 1300 / (distance * distance)) + Math.max(0, clearance - distance) * .08) * alpha;
      a.vx -= dx / distance * force; a.vy -= dy / distance * force;
      b.vx += dx / distance * force; b.vy += dy / distance * force;
    }
  }
  for (const [a, b] of links) {
    // Hierarchy anchors already supply ownership forces. Global springs would
    // pull the server galaxies back into a single cloud, especially via images.
    if (hierarchy) continue;
    const dx = b.x - a.x, dy = b.y - a.y, distance = Math.max(1, Math.hypot(dx, dy));
    const force = (distance - (a.type === 'account' ? 170 : 115)) * .008 * alpha;
    a.vx += dx / distance * force; a.vy += dy / distance * force;
    b.vx -= dx / distance * force; b.vy -= dy / distance * force;
  }
  for (const node of nodes) {
    if (node.fixed || node.id === draggedId) { node.vx = 0; node.vy = 0; continue; }
    node.vx *= .78; node.vy *= .78;
    node.x += node.vx; node.y += node.vy;
  }
}
