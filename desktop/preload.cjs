const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('snakeCityDesktop', {
  isElectron: true,
  nativeWebview: true,
});
