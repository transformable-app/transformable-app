const test = require('node:test');
const assert = require('node:assert/strict');
const { loadTopology } = require('./topology.cjs');
const graph = () => ({ schema_version: 1, nodes: [
  { id: 'server:1', type: 'server', server_id: 1 },
  { id: 'app:2', type: 'app', server_id: 1, app_id: 2 },
], edges: [] });
test('legacy topology gets paginated sites with correct relationships and only safe display data', async () => {
  const pages = [];
  const result = await loadTopology(async () => graph(), async page => {
    pages.push(page);
    return { last_page: 2, list: [{ id: page + 1, server: { id: 1 }, title: 'Site', site_url: `https://site${page}.test/private?token=SECRET`, status: 'deployed', env: 'SECRET' }] };
  });
  assert.deepEqual(pages, [1, 2]);
  assert.equal(result.nodes.filter(n => n.type === 'site').length, 2);
  const site = result.nodes.find(n => n.id === 'site:1:2');
  assert.equal(site.label, 'site1.test');
  assert.deepEqual(site.attributes, { domain: 'site1.test', status: 'deployed' });
  assert.ok(result.edges.some(e => e.type === 'app_site' && e.source === 'app:2' && e.target === site.id));
  assert.ok(result.edges.some(e => e.type === 'server_site' && e.source === 'server:1' && e.target === site.id));
  assert.ok(!JSON.stringify(result).includes('SECRET'));
});
test('new topology keeps authoritative sites and avoids an extra request', async () => {
  const input = graph(); input.nodes.push({ id: 'site:1:2', type: 'site' });
  assert.equal(await loadTopology(async () => input, () => assert.fail('unexpected request')), input);
});
test('foreign servers, duplicates and credential URLs cannot leak into the map', async () => {
  const row = { id: 2, server: { id: 1 }, title: 'Safe title', site_url: 'https://user:SECRET@example.test/?SECRET' };
  const result = await loadTopology(async () => graph(), async () => ({ last_page: 1, list: [row, row, { ...row, id: 3, server: { id: 9 } }] }));
  assert.equal(result.nodes.filter(n => n.type === 'site').length, 1);
  assert.equal(result.nodes.at(-1).attributes.domain, null);
  assert.ok(!JSON.stringify(result).includes('SECRET'));
});
test('site API failure preserves the graph with visible coverage status', async () => {
  const input = graph();
  const result = await loadTopology(async () => input, async () => { throw new Error('unavailable'); });
  assert.deepEqual(result.nodes.slice(0, input.nodes.length), input.nodes);
  assert.equal(result.nodes.at(-1).type, 'site');
  assert.equal(result.nodes.at(-1).app_id, 2);
  assert.ok(result.edges.some(e => e.source === 'server:1' && e.target === 'site:1:2'));
  assert.equal(result.site_inventory.status, 'failed');
});
test('apps omitted by the secondary inventory retain a site without inventing a domain', async () => {
  const input = graph(); input.nodes[1].label = 'My website';
  const result = await loadTopology(async () => input, async () => ({ list: [], last_page: 0 }));
  const site = result.nodes.find(n => n.type === 'site');
  assert.equal(site.label, 'My website');
  assert.equal(site.attributes.domain, null);
  assert.ok(result.edges.some(e => e.type === 'app_site' && e.target === site.id));
});
