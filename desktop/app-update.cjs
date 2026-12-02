const repository = 'transformable-app/transformable-app';
const latestReleaseUrl = `https://api.github.com/repos/${repository}/releases/latest`;
const releasesUrl = `https://github.com/${repository}/releases`;

function versionParts(value) {
  const match = typeof value === 'string' && /^v?(\d+)\.(\d+)\.(\d+)$/.exec(value);
  const parts = match ? match.slice(1).map(Number) : null;
  return parts?.every(Number.isSafeInteger) ? parts : null;
}

async function checkAppUpdate(installedVersion, fetchRelease = fetch) {
  const response = await fetchRelease(latestReleaseUrl, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Transformable-Desktop' },
    redirect: 'error',
    signal: AbortSignal.timeout(10000)
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub release check returned HTTP ${response.status}.`);

  const release = await response.json();
  if (!release || release.draft || release.prerelease) return null;

  const installed = versionParts(installedVersion);
  const latest = versionParts(release.tag_name);
  if (!installed || !latest) return null;
  const changed = latest.findIndex((part, index) => part !== installed[index]);
  if (changed === -1 || latest[changed] < installed[changed]) return null;

  const version = latest.join('.');
  const tag = release.tag_name;
  const dmgUrl = `${releasesUrl}/download/${tag}/Transformable-${version}-arm64.dmg`;
  const hasDmg = Array.isArray(release.assets) && release.assets.some(asset => asset?.browser_download_url === dmgUrl);
  return { version, url: hasDmg ? dmgUrl : `${releasesUrl}/tag/${tag}` };
}

module.exports = { checkAppUpdate };
