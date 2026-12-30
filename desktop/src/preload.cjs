const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nibDesktop', Object.freeze({
  arco: action => ipcRenderer.invoke('nib:arco', action),
  storage: action => ipcRenderer.invoke('nib:storage', action),
  hostGPU: () => ipcRenderer.invoke('nib:host-gpu'),
  openRuns: () => ipcRenderer.invoke('nib:open-runs'),
  chooseFolder: () => ipcRenderer.invoke('nib:choose-folder')
}));

ipcRenderer.on('nib:startup', (_event, message) => {
  window.addEventListener('DOMContentLoaded', () => {
    const status = document.getElementById('startup-status');
    if (status) status.textContent = message;
  }, { once: true });
  const status = document.getElementById('startup-status');
  if (status) status.textContent = message;
});
