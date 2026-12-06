const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nib', {
  check: () => ipcRenderer.invoke('startup:check'),
  open: () => ipcRenderer.invoke('startup:open'),
  pickFolder: () => ipcRenderer.invoke('workbench:pick-folder'),
});
