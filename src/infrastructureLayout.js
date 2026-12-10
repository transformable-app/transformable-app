import { nodeRadius } from './infrastructurePhysics.js';

export const layoutStorageKey = account => account ? `infrastructureMapLayout:${JSON.stringify(account)}` : null;
const point = value => value && Number.isFinite(value.x) && Number.isFinite(value.y);
export function readMapLayout(storage, key) {
  const empty = { positions: {}, viewport: null };
  if (!key) return empty;
  try {
    const data = JSON.parse(storage.getItem(key));
    if (data?.version !== 1) return empty;
    const positions = Object.fromEntries(Object.entries(data.positions || {}).filter(([, value]) => point(value))
      .map(([id, value]) => [id, { x: value.x, y: value.y }]));
    const viewport = point(data.viewport) && Number.isFinite(data.viewport.scale) && data.viewport.scale >= .2 && data.viewport.scale <= 3
      ? { x: data.viewport.x, y: data.viewport.y, scale: data.viewport.scale } : null;
    return { positions, viewport };
  } catch { return empty; }
}
export function writeMapLayout(storage, key, data) {
  if (!key) return;
  try { storage.setItem(key, JSON.stringify({ version: 1, ...data })); } catch { /* Storage may be unavailable or full. */ }
}
export function clearMapLayout(storage, key) {
  if (!key) return;
  try { storage.removeItem(key); } catch { /* Reset still applies for this session. */ }
}
export function arrangeNodes(resources, previous = [], saved = {}) {
  const byId = new Map(previous.map(node => [node.id, node]));
  return resources.map((node, index) => {
    const old = byId.get(node.id), position = Object.hasOwn(saved, node.id) ? saved[node.id] : null;
    const angle = index * 2.399, radius = 30 + Math.sqrt(index + 1) * 22;
    return { ...node, x: old?.x ?? position?.x ?? Math.cos(angle) * radius,
      y: old?.y ?? position?.y ?? Math.sin(angle) * radius,
      vx: old?.vx ?? 0, vy: old?.vy ?? 0, fixed: old?.fixed ?? Boolean(position) };
  });
}

export function filterVisibleNodes(nodes, query = '', hiddenTypes = new Set()) {
  const q = query.trim().toLowerCase();
  return nodes.filter(node => !hiddenTypes.has(node.type) && (!q ||
    [node.label, node.type, ...Object.values(node.attributes || {})]
      .some(value => String(value ?? '').toLowerCase().includes(q))));
}

export function fitViewport(nodes, width, height) {
  if (!nodes.length || width <= 0 || height <= 0) return { x: width / 2, y: height / 2, scale: 1 };
  const minX = Math.min(...nodes.map(node => node.x - nodeRadius(node) - 8));
  const maxX = Math.max(...nodes.map(node => node.x + nodeRadius(node) + 188));
  const minY = Math.min(...nodes.map(node => node.y - nodeRadius(node) - 8));
  const maxY = Math.max(...nodes.map(node => node.y + nodeRadius(node) + 8));
  const contentWidth = Math.max(1, maxX - minX), contentHeight = Math.max(1, maxY - minY);
  const scale = Math.min(2.5, Math.max(.2, Math.min((width - 32) / contentWidth, (height - 74) / contentHeight)));
  return { x: width / 2 - ((minX + maxX) / 2) * scale, y: (height - 54) / 2 - ((minY + maxY) / 2) * scale, scale };
}
