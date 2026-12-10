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

test('sites connect to their server without duplicating API relationships', () => {
  const site = { id: 'site:1:42', type: 'site', site_id: 42, server_id: '1', label: 'example.test', attributes: { domain: 'example.test' } };
  const graph = connectInfrastructure({ nodes: [...nodes, site], edges: [] });
  assert.deepEqual(graph.edges.find(edge => edge.target === site.id), {
    id: 'ownership:server:1:site:1:42', source: 'server:1', target: site.id, type: 'server_site', attributes: {},
  });
  const apiEdge = { id: 'server_site:1:42', source: 'server:1', target: site.id, type: 'server_site', attributes: {} };
  const withApi = connectInfrastructure({ nodes: [...nodes, site], edges: [apiEdge] });
  assert.equal(withApi.edges.filter(edge => edge.target === site.id).length, 1);
  assert.equal(withApi.edges.find(edge => edge.target === site.id), apiEdge);
  assert.equal(withApi.nodes.at(-1), site);
});
