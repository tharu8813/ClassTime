'use strict';
// The app draws its own menus, but Electron still installs a hidden default one whose shortcuts work:
// Ctrl+R reloaded the page (which the student app treats as closing) and Ctrl+W closed the window.
// Keep only view shortcuts that cannot lose the place someone is working in.
function menuTemplate({ packaged = true } = {}) {
  return [{ label: '보기', submenu: [
    { role: 'resetZoom', label: '기본 크기' },
    { role: 'zoomIn', label: '확대' },
    { role: 'zoomIn', label: '확대', accelerator: 'CommandOrControl+=', visible: false },
    { role: 'zoomOut', label: '축소' },
    { role: 'togglefullscreen', label: '전체 화면' },
    ...(packaged ? [] : [{ role: 'toggleDevTools', label: '개발자 도구' }])
  ] }];
}
function installAppMenu({ Menu, packaged, platform = process.platform }) {
  // macOS takes copy and paste from its application menu, so its default stays.
  if (platform === 'darwin') return false;
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate({ packaged })));
  return true;
}
module.exports = { installAppMenu, menuTemplate };
