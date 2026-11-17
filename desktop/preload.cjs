const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  request: (action, payload) => ipcRenderer.invoke('desktop:request', action, payload),
  subscribe: callback => {
    const handler = (_, event) => callback(event);
    ipcRenderer.on('desktop:event', handler);
    return () => ipcRenderer.removeListener('desktop:event', handler);
  }
});
