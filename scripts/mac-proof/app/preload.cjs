const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('proof', { run: (step) => ipcRenderer.invoke('step', step) });
