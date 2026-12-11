import { MIN_MAP_SCALE } from './infrastructureLayout.js';

export const camera3dStorageKey = account => account ? `infrastructureMapCamera3d:${JSON.stringify(account)}` : null;
export const MIN_CAMERA3D_SCALE = .004;
export const defaultCamera3d = () => ({ target: { x: 0, y: 0, z: 0 }, yaw: -.42, pitch: .36, scale: .42 });
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const hash = value => { let h = 2166136261; for (const c of String(value)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
export function depthForNode(node) {
  const owner = node.type === 'server' ? node.server_id ?? node.id : node.server_id;
  if (owner == null) return (hash(node.id) % 181) - 90;
  const base = (hash(owner) % 401) - 200;
  return base + ((hash(node.id) % 91) - 45);
}
export function sphericalCoordinates(nodes, spacing = 320) {
  const servers = nodes.filter(n => n.type === 'server');
  const owners = new Map(servers.map(s => [String(s.server_id ?? s.id), s]));
  const grouped = new Map(servers.map(s => [s.id, []]));
  for (const n of nodes) if(n.type!=='server' && n.server_id!=null){const s=owners.get(String(n.server_id));if(s)grouped.get(s.id).push(n);}
  const result=new Map();
  for(const s of servers){
    const members=[...grouped.get(s.id)].sort((a,b)=>String(a.id).localeCompare(String(b.id))), count=members.length;
    result.set(s.id,{x:s.x,y:s.y,z:depthForNode(s)});
    members.forEach((n,i)=>{const y=1-2*(i+.5)/Math.max(1,count), r=Math.sqrt(Math.max(0,1-y*y)), theta=Math.PI*(3-Math.sqrt(5))*i;
      result.set(n.id,{x:s.x+Math.cos(theta)*r*spacing,y:s.y+y*spacing,z:depthForNode(s)+Math.sin(theta)*r*spacing});});
  }
  return result;
}
export function project3d(node, camera, width, height) {
  const xyz=node.position3d||{x:node.x,y:node.y,z:depthForNode(node)};
  const x = xyz.x - camera.target.x, y = xyz.y - camera.target.y, z = xyz.z - camera.target.z;
  const cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw), cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch);
  const rx = x * cy - z * sy, rz = x * sy + z * cy, ry = y * cp - rz * sp, dz = y * sp + rz * cp;
  const persp = clamp(900 / (900 - dz), .5, 1.8), scale = camera.scale * persp;
  return { x: width / 2 + rx * scale, y: height / 2 + ry * scale, scale, depth: dz, visible: 900 - dz > 120 };
}
export function pick3d(nodes, camera, width, height, x, y) {
  return nodes.map(node => ({ node, p: project3d(node, camera, width, height) })).filter(({ node, p }) => p.visible && Math.hypot(p.x - x, p.y - y) <= (node.type === 'account' ? 25 : node.type === 'server' ? 23 : 18) * p.scale + 4).sort((a, b) => b.p.depth - a.p.depth)[0]?.node || null;
}
export function readCamera3d(storage, key) {
  if (!key) return null;
  try {
    const d = JSON.parse(storage.getItem(key));
    if (d?.version !== 1 || ![d.yaw,d.pitch,d.scale,d.target?.x,d.target?.y,d.target?.z].every(Number.isFinite) || d.scale < MIN_CAMERA3D_SCALE || d.scale > 3 || Math.abs(d.target.x)>1e6 || Math.abs(d.target.y)>1e6 || Math.abs(d.target.z)>1e4) return null;
    return { yaw:d.yaw, pitch:clamp(d.pitch,-1.35,1.35), scale:d.scale, target:d.target };
  } catch { return null; }
}
export function writeCamera3d(storage,key,camera) { if(key) try { storage.setItem(key,JSON.stringify({version:1,...camera})); } catch {} }
export function clearCamera3d(storage,key) { if(key) try { storage.removeItem(key); } catch {} }
