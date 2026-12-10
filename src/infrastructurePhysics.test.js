import test from 'node:test';
import assert from 'node:assert/strict';
import { stepLayout } from './infrastructurePhysics.js';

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
