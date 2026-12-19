const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('snakeCityDesktop', {
  isElectron: true,
  nativeWebview: true,
  setStudyMode: (enabled) => ipcRenderer.invoke('snakecity:set-study-mode', enabled),
  installExtension: () => ipcRenderer.invoke('snakecity:install-extension'),
  installExtensionPackage: () => ipcRenderer.invoke('snakecity:install-extension-package'),
  installExtensionWebStore: (listingUrl) => ipcRenderer.invoke('snakecity:install-extension-webstore', listingUrl),
  listExtensions: () => ipcRenderer.invoke('snakecity:list-extensions'),
  removeExtension: (extensionId) => ipcRenderer.invoke('snakecity:remove-extension', extensionId),
});
