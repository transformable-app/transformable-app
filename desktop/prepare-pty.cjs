const fs = require('node:fs');
const path = require('node:path');

if (process.platform === 'darwin') {
  const root = path.dirname(require.resolve('node-pty/package.json'));
  const helper = path.join(root, 'prebuilds', 'darwin-' + process.arch, 'spawn-helper');
  try {
    const { mode } = fs.statSync(helper);
    // pnpm's installed prebuild can be missing the executable bit.
    if (!(mode & 0o100)) fs.chmodSync(helper, (mode & 0o777) | 0o100);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
