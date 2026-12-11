const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nib', {
  check: () => ipcRenderer.invoke('startup:check'),
  doctor: () => ipcRenderer.invoke('startup:doctor'),
  prepare: () => ipcRenderer.invoke('startup:prepare'),
  createDemo: () => ipcRenderer.invoke('startup:demo'),
  chooseDataFolder: () => ipcRenderer.invoke('startup:data-folder'),
  open: page => ipcRenderer.invoke('startup:open', page),
  pickFolder: () => ipcRenderer.invoke('workbench:pick-folder'),
});
