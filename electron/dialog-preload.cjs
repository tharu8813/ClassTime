'use strict';
// Preload for the confirmation layer only (electron/app-dialogs.cjs). The app pages never get these channels.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('classTimeDialog', Object.freeze({
  ready: () => ipcRenderer.invoke('app-dialog:ready'),
  shown: () => ipcRenderer.invoke('app-dialog:shown'),
  answer: (response, checkboxChecked) => ipcRenderer.invoke('app-dialog:answer', { response, checkboxChecked: checkboxChecked === true })
}));
