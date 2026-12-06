'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('workspacePassword', {
  answer: value => ipcRenderer.send('workspace-password:answer', value)
});
