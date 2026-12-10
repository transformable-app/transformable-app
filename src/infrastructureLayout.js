import { hierarchyTargets, nodeRadius } from './infrastructurePhysics.js';

export const DEFAULT_HIDDEN_TYPES = Object.freeze(['container', 'image']);
export const MIN_MAP_SCALE = .025;
export const layoutStorageKey = account => account ? `infrastructureMapLayout:${JSON.stringify(account)}` : null;
const point = value => value && Number.isFinite(value.x) && Number.isFinite(value.y);
export function readMapLayout(storage, key) {
  const empty = { positions: {}, viewport: null };
  if (!key) return empty;
  try {
    const data = JSON.parse(storage.getItem(key));
    if (data?.version !== 3) return empty;
    const positions = Object.fromEntries(Object.entries(data.positions || {}).filter(([, value]) => point(value))
      .map(([id, value]) => [id, { x: value.x, y: value.y }]));
    const viewport = point(data.viewport) && Number.isFinite(data.viewport.scale) && data.viewport.scale >= MIN_MAP_SCALE && data.viewport.scale <= 3
      ? { x: data.viewport.x, y: data.viewport.y, scale: data.viewport.scale } : null;
    return { positions, viewport };
  } catch { return empty; }
}
export function writeMapLayout(storage, key, data) {
  if (!key) return;
  try { storage.setItem(key, JSON.stringify({ version: 3, ...data })); } catch { /* Storage may be unavailable or full. */ }
}
export function clearMapLayout(storage, key) {
  if (!key) return;
  try { storage.removeItem(key); } catch { /* Reset still applies for this session. */ }
}
export function arrangeNodes(resources, previous = [], saved = {}) {
  const byId = new Map(previous.map(node => [node.id, node]));
  const targets = hierarchyTargets(resources), positions = new Map();
  function positionFor(id) {
    if (positions.has(id)) return positions.get(id);
    const old = byId.get(id), stored = Object.hasOwn(saved, id) ? saved[id] : null;
    if (old || stored) { const position = old || stored; positions.set(id, position); return position; }
    const target = targets.get(id) || { x: 0, y: 0 };
    const parent = target.parentId ? positionFor(target.parentId) : { x: 0, y: 0 };
    const position = { x: parent.x + target.x, y: parent.y + target.y };
    positions.set(id, position);
    return position;
  }
  return resources.map(node => {
    const old = byId.get(node.id), position = Object.hasOwn(saved, node.id) ? saved[node.id] : null;
    const initial = positionFor(node.id);
    return { ...node, x: initial.x, y: initial.y,
      vx: old?.vx ?? 0, vy: old?.vy ?? 0, fixed: old?.fixed ?? Boolean(position) };
  });
}

export function moveLayoutNode(nodes, node, x, y) {
  const dx = x - node.x, dy = y - node.y;
  for (const member of nodes) {
    if (member !== node && !(node.type === 'server' && node.server_id != null && member.type !== 'server' &&
      member.server_id != null && String(member.server_id) === String(node.server_id))) continue;
    member.x += dx; member.y += dy; member.vx = member.vy = 0;
  }
}

export function filterVisibleNodes(nodes, query = '', hiddenTypes = new Set()) {
  const q = query.trim().toLowerCase();
  return nodes.filter(node => !hiddenTypes.has(node.type) && (!q ||
    [node.label, node.type, ...Object.values(node.attributes || {})]
      .some(value => String(value ?? '').toLowerCase().includes(q))));
}

// Fit only visible members of a server galaxy; individual resources get a close view.
export function focusViewport(nodes, selectedId, width, height) {
  const selected = nodes.find(node => node.id === selectedId);
  const focused = !selected || selected.type === 'account' ? nodes
    : selected.type === 'server' && selected.server_id != null
      ? nodes.filter(node => node.id === selected.id || (node.type !== 'account' && node.server_id != null && String(node.server_id) === String(selected.server_id)))
      : [selected];
  return fitViewport(focused, width, height);
}

export function fitViewport(nodes, width, height) {
  if (!nodes.length || width <= 0 || height <= 0) return { x: width / 2, y: height / 2, scale: 1 };
  const minX = Math.min(...nodes.map(node => node.x - nodeRadius(node) - 8));
  const maxX = Math.max(...nodes.map(node => node.x + nodeRadius(node) + 188));
  const minY = Math.min(...nodes.map(node => node.y - nodeRadius(node) - 8));
  const maxY = Math.max(...nodes.map(node => node.y + nodeRadius(node) + 8));
  const contentWidth = Math.max(1, maxX - minX), contentHeight = Math.max(1, maxY - minY);
  const scale = Math.min(2.5, Math.max(MIN_MAP_SCALE, Math.min((width - 32) / contentWidth, (height - 74) / contentHeight)));
  return { x: width / 2 - ((minX + maxX) / 2) * scale, y: (height - 54) / 2 - ((minY + maxY) / 2) * scale, scale };
}
