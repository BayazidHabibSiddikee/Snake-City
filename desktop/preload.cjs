const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('snakeCityDesktop', {
  isElectron: true,
  nativeWebview: true,
  installExtension: () => ipcRenderer.invoke('snakecity:install-extension'),
});
