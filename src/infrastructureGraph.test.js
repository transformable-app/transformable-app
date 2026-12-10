import test from 'node:test';
import assert from 'node:assert/strict';
import { connectInfrastructure } from './infrastructureGraph.js';

const nodes = [
  { id: 'server:1', type: 'server', server_id: 1 },
  { id: 'server:2', type: 'server', server_id: 2 },
  { id: 'app:1', type: 'app', server_id: '1' },
  { id: 'container:1:a', type: 'container', server_id: 1 },
  { id: 'container:2:b', type: 'container', server_id: 2 },
  { id: 'image:a', type: 'image' },
];
test('containers and apps connect to their recorded server, retaining image and app links', () => {
  const edges = [
    { id: 'app-container', source: 'app:1', target: 'container:1:a', type: 'app_container' },
    { id: 'container-image', source: 'container:1:a', target: 'image:a', type: 'container_image' },
  ];
  const graph = connectInfrastructure({ nodes, edges });
  for (const [source, target] of [['server:1', 'app:1'], ['server:1', 'container:1:a'], ['server:2', 'container:2:b']]) {
    assert.ok(graph.edges.some(edge => edge.source === source && edge.target === target));
  }
  assert.equal(graph.edges.length, 5);
  assert.equal(edges.length, 2);
  // All resources are now reachable from their server, including images.
  const reached = new Set(['server:1']);
  for (let i = 0; i < nodes.length; i++) for (const edge of graph.edges) {
    if (reached.has(edge.source)) reached.add(edge.target);
  }
  assert.ok(reached.has('image:a'));
  assert.ok(!reached.has('container:2:b'));
});
test('existing ownership links are not duplicated, including on refresh', () => {
  const edge = { id: 'existing', source: 'server:1', target: 'app:1', type: 'server_app' };
  const graph = connectInfrastructure({ nodes, edges: [edge] });
  assert.equal(graph.edges.filter(e => e.target === 'app:1').length, 1);
  assert.deepEqual(connectInfrastructure(graph), graph);
});
test('unknown hosts and ambiguous names do not create guessed app relationships', () => {
  const graph = connectInfrastructure({ nodes: [...nodes, { id: 'orphan', type: 'container', server_id: 999 }], edges: [] });
  assert.ok(!graph.edges.some(e => e.target === 'orphan'));
  assert.ok(!graph.edges.some(e => e.type === 'app_container'));
});

test('inventory-only native sites remain visible as apps on their own server', () => {
  const site = { id: 'site:1:42', type: 'site', site_id: 42, server_id: '1', label: 'example.test', attributes: { domain: 'example.test' } };
  const graph = connectInfrastructure({ nodes: [...nodes, site], edges: [] });
  assert.deepEqual(graph.edges.find(edge => edge.target === site.id), {
    id: 'ownership:server:1:site:1:42', source: 'server:1', target: site.id, type: 'server_app', attributes: {},
  });
  const apiEdge = { id: 'server_site:1:42', source: 'server:1', target: site.id, type: 'server_site', attributes: {} };
  const withApi = connectInfrastructure({ nodes: [...nodes, site], edges: [apiEdge] });
  assert.equal(withApi.edges.filter(edge => edge.target === site.id).length, 1);
  assert.equal(withApi.edges.find(edge => edge.target === site.id).type, 'server_app');
  assert.deepEqual(withApi.nodes.at(-1), { ...site, type: 'app' });
  assert.equal(site.type, 'site');
});

test('app and site projections collapse into one deployment with all relationships', () => {
  const app = { id: 'app:42', type: 'app', server_id: 1, app_id: 42, label: 'Store', attributes: { slug: 'store', domain: null } };
  const site = { id: 'site:1:42', type: 'site', server_id: '1', app_id: '42', label: 'store.example', attributes: { domain: 'store.example', status: 'deployed' } };
  const input = { nodes: [...nodes, app, site], edges: [
    { id: 'server-app', source: 'server:1', target: app.id, type: 'server_app' },
    { id: 'server-site', source: 'server:1', target: site.id, type: 'server_site' },
    { id: 'app-site', source: app.id, target: site.id, type: 'app_site' },
    { id: 'site-container', source: site.id, target: 'container:1:a', type: 'site_container' },
    { id: 'app-container', source: app.id, target: 'container:1:a', type: 'app_container' },
  ] };
  const graph = connectInfrastructure(input);
  assert.ok(!graph.nodes.some(node => node.id === site.id));
  assert.deepEqual(graph.nodes.find(node => node.id === app.id), { ...app, label: 'store.example', attributes: { slug: 'store', domain: 'store.example', status: 'deployed' } });
  assert.equal(graph.edges.filter(edge => edge.source === 'server:1' && edge.target === app.id).length, 1);
  assert.equal(graph.edges.filter(edge => edge.source === app.id && edge.target === 'container:1:a').length, 1);
  assert.ok(graph.edges.every(edge => edge.source !== edge.target && edge.source !== site.id && edge.target !== site.id));
  assert.deepEqual(connectInfrastructure(graph), graph);
  assert.equal(input.nodes.length, nodes.length + 2);
  assert.equal(input.edges.length, 5);
});

test('explicit app-site links match legacy records but cannot cross servers or conflicting IDs', () => {
  const app = { id: 'app:legacy', type: 'app', server_id: 1, label: 'same.example' };
  const sites = [
    { id: 'site:legacy', type: 'site', server_id: '1', label: 'same.example' },
    { id: 'site:foreign', type: 'site', server_id: 2, label: 'same.example' },
    { id: 'site:unlinked', type: 'site', server_id: 1, label: 'same.example' },
  ];
  const graph = connectInfrastructure({ nodes: [...nodes, app, ...sites], edges: sites.slice(0, 2).map(site => ({ id: site.id, source: app.id, target: site.id, type: 'app_site' })) });
  assert.ok(!graph.nodes.some(node => node.id === 'site:legacy'));
  assert.ok(graph.nodes.some(node => node.id === 'site:foreign'));
  assert.ok(graph.nodes.some(node => node.id === 'site:unlinked'));
  const conflicting = connectInfrastructure({ nodes: [{ ...app, app_id: 1 }, { ...sites[0], app_id: 2 }], edges: [{ id: 'bad', source: app.id, target: sites[0].id, type: 'app_site' }] });
  assert.equal(conflicting.nodes.length, 2);
});
