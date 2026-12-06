'use strict';
const { contextBridge, ipcRenderer } = require('electron');
// Test-only isolated bridge, limited to read and fixture failure controls.
contextBridge.exposeInMainWorld('classTime', {
  invoke(channel) {
    if (channel !== 'teacher:gradebook') return Promise.reject(new Error('Unexpected smoke IPC: ' + channel));
    return ipcRenderer.invoke(channel);
  },
  failNextRead() { return ipcRenderer.invoke('gradebook-smoke:fail-next'); }
});
