// Run with: pnpm exec electron desktop/remote-smoke.cjs
// This check uses a temporary user-data directory and never connects over SSH.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'transformable-electron-remote-'));
app.setPath('userData', directory);
require('./main.cjs');

const timeout = setTimeout(() => finish(new Error('Electron remote smoke check timed out.')), 45000);
let finished = false;
function finish(error) {
  if (finished) return;
  finished = true;
  clearTimeout(timeout);
  if (error) console.error(error);
  else console.log('Electron renderer, remote settings, HTTPS invitation, and disable passed with isolated state.');
  fs.rmSync(directory, { recursive: true, force: true });
  app.exit(error ? 1 : 0);
}

app.whenReady().then(() => {
  const window = BrowserWindow.getAllWindows()[0];
  if (!window) return finish(new Error('Electron did not create a window.'));
  window.webContents.once('did-finish-load', async () => {
    try {
      const probe = net.createServer();
      await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
      const port = probe.address().port;
      await new Promise(resolve => probe.close(resolve));
      const result = await window.webContents.executeJavaScript(`(async () => {
        const wait = async predicate => {
          for (let count = 0; count < 100; count++) {
            const result = predicate();
            if (result) return result;
            await new Promise(resolve => setTimeout(resolve, 30));
          }
          throw new Error('Remote settings UI did not appear.');
        };
        const button = text => [...document.querySelectorAll('button')].find(item => item.textContent.trim() === text);
        await wait(() => button('Settings') && !button('Settings').disabled);
        button('Settings').click();
        await wait(() => button('Manage remote devices'));
        button('Manage remote devices').click();
        await wait(() => document.querySelector('.remote-dialog'));
        const initial = await window.desktop.request('remoteStatus');
        if (initial.enabled || initial.listening || initial.devices.length) throw new Error('The smoke check did not start with isolated state.');
        await window.desktop.request('remoteConfigure', { enabled: true, host: '127.0.0.1', port: ${port} });
        const invitation = await window.desktop.request('remoteInvite');
        if (invitation.protocol !== 'transformable-remote-v1' || !/^[a-f0-9]{64}$/.test(invitation.fingerprint)) throw new Error('HTTPS pairing invitation was invalid.');
        const disabled = await window.desktop.request('remoteConfigure', { enabled: false, host: '127.0.0.1', port: ${port} });
        return !disabled.listening && Boolean(document.querySelector('.remote-dialog'));
      })()`);
      if (!result) throw new Error('Remote control did not disable.');
      finish();
    } catch (error) { finish(error); }
  });
}).catch(finish);
