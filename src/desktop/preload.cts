const { contextBridge, ipcRenderer } = require('electron') as typeof import('electron');

contextBridge.exposeInMainWorld('workbenchDesktop', {
  isDesktop: true,
  platform: process.platform,
  openDataFolder: (): Promise<string> => ipcRenderer.invoke('workbench:open-data-folder'),
  getVersion: (): Promise<string> => ipcRenderer.invoke('workbench:get-version'),
});
