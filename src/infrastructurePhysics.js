export const nodeRadius = node => node.type === 'account' ? 25 : node.type === 'server' ? 23 : 18;

// A damped spring layout: links pull connected resources together while repulsion
// and collision spacing keep the graph readable. Dragged nodes act as anchors.
export function stepLayout(nodes, links, draggedId, alpha = 1) {
  for (const node of nodes) {
    node.vx -= node.x * .0007 * alpha;
    node.vy -= node.y * .0007 * alpha;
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
