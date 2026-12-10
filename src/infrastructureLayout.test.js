import test from 'node:test';
import assert from 'node:assert/strict';
import { arrangeNodes, filterVisibleNodes, fitViewport, layoutStorageKey, readMapLayout, writeMapLayout, clearMapLayout } from './infrastructureLayout.js';
import { stepLayout } from './infrastructurePhysics.js';
const storage = () => {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
};
const resources = [{ id: 'server:1', type: 'server' }, { id: 'app:1', type: 'app' }];

test('positions and viewport survive reopening and stay fixed during physics', () => {
  const store = storage(), key = layoutStorageKey('account-a');
  writeMapLayout(store, key, { positions: { 'server:1': { x: 145, y: -92 }, 'app:1': { x: 250, y: 0 } }, viewport: { x: 32, y: -40, scale: 1.25 } });
  const saved = readMapLayout(store, key), nodes = arrangeNodes(resources, [], saved.positions);
  for (let i = 0; i < 100; i++) stepLayout(nodes, [[nodes[0], nodes[1]]]);
  assert.deepEqual(nodes.map(n => [n.x, n.y]), [[145, -92], [250, 0]]);
  assert.deepEqual(saved.viewport, { x: 32, y: -40, scale: 1.25 });
});
test('refresh retains existing coordinates and new resources settle around saved nodes', () => {
  const saved = { 'server:1': { x: 123, y: 456 } };
  const nodes = arrangeNodes(resources, [], saved);
  assert.equal(nodes[0].fixed, true); assert.equal(nodes[1].fixed, false);
  const before = { x: nodes[0].x, y: nodes[0].y };
  for (let i = 0; i < 200; i++) stepLayout(nodes, [[nodes[0], nodes[1]]]);
  assert.deepEqual({ x: nodes[0].x, y: nodes[0].y }, before);
  const refreshed = arrangeNodes([...resources, { id: 'new', type: 'site' }], nodes, saved);
  assert.deepEqual(refreshed.slice(0, 2).map(n => [n.x, n.y]), nodes.map(n => [n.x, n.y]));
  assert.equal(refreshed[2].fixed, false);
});
test('account layouts are independent and reset clears only the current map', () => {
  const store = storage(), a = layoutStorageKey('account-a'), b = layoutStorageKey('account-b');
  const saved = { positions: { 'server:1': { x: 123, y: 456 } }, viewport: null };
  writeMapLayout(store, a, saved); writeMapLayout(store, b, saved);
  clearMapLayout(store, a);
  assert.deepEqual(readMapLayout(store, a).positions, {});
  assert.deepEqual(readMapLayout(store, b).positions, saved.positions);
  assert.ok(arrangeNodes(resources).every(n => !n.fixed));
  assert.equal(layoutStorageKey(''), null);
});
test('invalid or inaccessible storage cannot corrupt the layout', () => {
  const store = storage(), key = 'layout';
  store.setItem(key, '{invalid'); assert.deepEqual(readMapLayout(store, key).positions, {});
  store.setItem(key, JSON.stringify({ version: 1, positions: { good: { x: 0, y: 4 }, bad: { x: '5', y: null } }, viewport: { x: 0, y: 0, scale: 99 } }));
  assert.deepEqual(readMapLayout(store, key), { positions: { good: { x: 0, y: 4 } }, viewport: null });
  const unavailable = { getItem() { throw Error('denied'); }, setItem() { throw Error('full'); }, removeItem() { throw Error('denied'); } };
  assert.deepEqual(readMapLayout(unavailable, key).positions, {});
  assert.doesNotThrow(() => writeMapLayout(unavailable, key, {}));
  assert.doesNotThrow(() => clearMapLayout(unavailable, key));
});

test('legend type filters compose with resource search', () => {
  const nodes = [
    { id: 'server:1', type: 'server', label: 'Web host' },
    { id: 'app:1', type: 'app', label: 'Storefront' },
    { id: 'site:1', type: 'site', label: 'Storefront', attributes: { domain: 'shop.example' } },
  ];
  assert.deepEqual(filterVisibleNodes(nodes, '', new Set(['app'])).map(node => node.id), ['server:1', 'site:1']);
  assert.deepEqual(filterVisibleNodes(nodes, 'shop.example', new Set()).map(node => node.id), ['site:1']);
  assert.deepEqual(filterVisibleNodes(nodes, 'storefront', new Set(['site'])).map(node => node.id), ['app:1']);
});

test('fitViewport centers and scales visible nodes into the current stage', () => {
  const nodes = [{ id: 'a', type: 'server', x: -120, y: -60 }, { id: 'b', type: 'app', x: 160, y: 100 }];
  const viewport = fitViewport(nodes, 900, 600);
  assert.ok(viewport.scale > .2 && viewport.scale <= 2.5);
  for (const node of nodes) {
    const x = viewport.x + node.x * viewport.scale, y = viewport.y + node.y * viewport.scale;
    assert.ok(x > 0 && x < 900);
    assert.ok(y > 0 && y < 600);
  }
  assert.deepEqual(fitViewport([], 800, 500), { x: 400, y: 250, scale: 1 });
});
