'use strict';
// The student AI tutor pop-up (electron/ai-tutor.html) may only ask about its own problem: it has no other channels.
const { contextBridge, ipcRenderer } = require('electron');
const allow = new Set(['ai:tutor-info', 'ai:tutor-ask', 'ai:tutor-cancel', 'ai:tutor-reset', 'ai:tutor-remember', 'ai:open-usage']);
contextBridge.exposeInMainWorld('classTimeTutor', Object.freeze({
  invoke(channel, payload) {
    if (!allow.has(channel)) return Promise.reject(new Error('지원하지 않는 동작입니다.'));
    return ipcRenderer.invoke(channel, payload);
  }
}));
