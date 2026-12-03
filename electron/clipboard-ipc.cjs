'use strict';

function registerClipboardHandlers(ipcMain, clipboard, getMainWindow) {
  ipcMain.handle('clipboard:write-text', (event, text) => {
    const mainWindow = getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
      throw new Error('이 창에서는 클립보드에 쓸 수 없습니다.');
    }
    if (typeof text !== 'string') throw new TypeError('복사할 텍스트가 올바르지 않습니다.');
    clipboard.writeText(text);
    return true;
  });
}

module.exports = { registerClipboardHandlers };
