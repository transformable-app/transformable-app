import test from 'node:test';
import assert from 'node:assert/strict';
import { hierarchyTargets, stepLayout } from './infrastructurePhysics.js';
import { arrangeNodes, fitViewport } from './infrastructureLayout.js';

const node = (id, x, y) => ({ id, type: 'server', x, y, vx: 0, vy: 0 });
test('linked resources settle into a stable separated layout', () => {
  const nodes = [node('a', -400, 0), node('b', 400, 0)];
  for (let i = 0; i < 1500; i++) stepLayout(nodes, [[nodes[0], nodes[1]]]);
  const distance = Math.hypot(nodes[0].x - nodes[1].x, nodes[0].y - nodes[1].y);
  assert.ok(distance > 80 && distance < 180, `spacing ${distance}`);
  assert.ok(Math.abs(nodes[0].vx) < .01);
});
test('dragged resources stay anchored while neighbors respond', () => {
  const nodes = [node('dragged', 300, 100), node('neighbor', 0, 0)];
  for (let i = 0; i < 50; i++) stepLayout(nodes, [[nodes[0], nodes[1]]], 'dragged');
  assert.equal(nodes[0].x, 300); assert.equal(nodes[0].y, 100);
  assert.ok(nodes[1].x > 100);
});
test('overlapping nodes separate without invalid positions', () => {
  const nodes = [node('a', 0, 0), node('b', 0, 0)];
  for (let i = 0; i < 150; i++) stepLayout(nodes, []);
  assert.ok(nodes.every(n => Number.isFinite(n.x) && Number.isFinite(n.y)));
  assert.ok(Math.hypot(nodes[0].x - nodes[1].x, nodes[0].y - nodes[1].y) > 80);
});

test('compact server galaxies retain local app orbits during physics', () => {
  const resources = [{ id: 'account', type: 'account' }];
  for (let serverId = 1; serverId <= 18; serverId++) {
    resources.push({ id: `server:${serverId}`, type: 'server', server_id: serverId });
    for (let i = 0; i < 12; i++) resources.push({ id: `app:${serverId}:${i}`, type: 'app', server_id: String(serverId) });
  }
  const nodes = arrangeNodes(resources), hierarchy = hierarchyTargets(nodes);
  const byId = new Map(nodes.map(node => [node.id, node]));
  const links = nodes.filter(node => node.type !== 'account').map(node => [
    byId.get(node.type === 'server' ? 'account' : `server:${node.server_id}`), node,
  ]);
  for (let i = 0; i < 250; i++) stepLayout(nodes, links, null, 1, hierarchy);
  const servers = nodes.filter(node => node.type === 'server');
  for (const app of nodes.filter(node => node.type === 'app')) {
    const owner = byId.get(`server:${app.server_id}`), distance = Math.hypot(app.x - owner.x, app.y - owner.y);
    assert.ok(distance < 320, `${app.id} is ${distance} from its server`);
  }
  assert.ok(servers.every(server => Math.hypot(server.x, server.y) < 800));
  assert.ok(Math.hypot(nodes[0].x, nodes[0].y) < 10);
  const viewport = fitViewport(nodes, 1000, 600);
  assert.ok(nodes.every(node => {
    const x = viewport.x + node.x * viewport.scale, y = viewport.y + node.y * viewport.scale;
    return Number.isFinite(x) && x >= 0 && x <= 1000 && y >= 0 && y <= 600;
  }));
});
