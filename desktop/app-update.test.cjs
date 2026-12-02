const assert = require('node:assert/strict');
const { test } = require('node:test');
const { checkAppUpdate } = require('./app-update.cjs');

const releasesUrl = 'https://github.com/transformable-app/transformable-app/releases';
const dmgUrl = `${releasesUrl}/download/v0.10.0/Transformable-0.10.0-arm64.dmg`;
const release = overrides => async () => Response.json({ tag_name: 'v0.10.0', ...overrides });

test('finds a newer numeric version and links to its GitHub installer', async () => {
  const update = await checkAppUpdate('0.9.9', release({ assets: [{ browser_download_url: dmgUrl }] }));
  assert.deepEqual(update, { version: '0.10.0', url: dmgUrl });
});

test('uses the GitHub release page when there is no matching installer', async () => {
  const update = await checkAppUpdate('0.9.9', release({
    tag_name: '0.10.0',
    html_url: 'https://example.com/release',
    assets: [{ browser_download_url: 'https://example.com/Transformable-0.10.0-arm64.dmg' }]
  }));
  assert.deepEqual(update, { version: '0.10.0', url: `${releasesUrl}/tag/0.10.0` });
});

test('ignores equal, older, unpublished, prerelease, and invalid tags', async () => {
  for (const overrides of [
    { tag_name: '0.10.0' },
    { tag_name: '0.9.99' },
    { tag_name: '0.11.0', draft: true },
    { tag_name: '0.11.0', prerelease: true },
    { tag_name: 'v0.11.0-beta.1' },
    { tag_name: 'latest' }
  ]) {
    assert.equal(await checkAppUpdate('0.10.0', release(overrides)), null);
  }
});

test('distinguishes a missing release from a temporary GitHub failure', async () => {
  assert.equal(await checkAppUpdate('0.9.9', async () => new Response(null, { status: 404 })), null);
  await assert.rejects(checkAppUpdate('0.9.9', async () => new Response(null, { status: 503 })), /HTTP 503/);
});
