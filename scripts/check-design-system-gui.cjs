'use strict';
// Opt-in Electron-only smoke. No ClassTime main, runtime tools, account or student data.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const fixture = '/tests/fixtures/design-system-smoke.html';
const contentTypes = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
let server, win;
function serve() {
  // Expose only the test fixture and renderer source on loopback.
  server = http.createServer((req,res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method !== 'GET' || !(url.pathname === fixture || url.pathname.startsWith('/src/'))) {
        res.writeHead(404).end(); return;
      }
      const file = path.resolve(root, '.' + decodeURIComponent(url.pathname));
      if (!contentTypes[path.extname(file)] ||
          (file !== path.join(root,'tests','fixtures','design-system-smoke.html') && !file.startsWith(path.join(root,'src') + path.sep))) {
        res.writeHead(404).end(); return;
      }
      res.setHeader('Content-Type', contentTypes[path.extname(file)]);
      fs.readFile(file,(err,bytes) => { if (err) res.writeHead(404).end(); else res.end(bytes); });
    } catch { res.writeHead(400).end(); }
  });
  return new Promise((resolve,reject) => { server.once('error',reject); server.listen(0,'127.0.0.1',() => resolve('http://127.0.0.1:' + server.address().port)); });
}
async function setup() {
  const dom = await import('/src/shared/dom.mjs');
  const context = await import('/src/shared/context-menu.mjs');
  const { createCommandPalette } = await import('/src/shared/command-palette.mjs');
  const palette = createCommandPalette();
  palette.setCommands([{label:'저장',run:()=>{}},{label:'사용 불가',disabled:true,run:()=>{}},{label:'실행',run:()=>{}}]);
  document.getElementById('app').append(palette.element);
  window.smoke = { dom, context, palette };
  document.getElementById('app').append(dom.createToastHost());
  const trigger = document.getElementById('trigger');
  context.bindContextMenu(trigger, () => [context.menuAction('실행', () => {}), context.menuAction('복사', () => {})]);
  const icon = dom.iconButton('settings','공통 설정',()=>{}); icon.id = 'tooltip-trigger';
  trigger.after(icon);
}
async function inspect(theme,size,accent) {
  const html = document.documentElement;
  html.dataset.theme = theme;
  html.dataset.uiTextSize = size;
  html.dataset.accent = accent;
  const { dom } = window.smoke;
  const trigger = document.getElementById('trigger');
  const field = document.getElementById('field');
  const rect = trigger.getBoundingClientRect();
  const input = field.getBoundingClientRect();
  const dialog = dom.createDialog('profile-dialog', {label:'공통 팝업'});
  const form = dom.el('div','profile-form');
  form.append(dom.el('h2','','입력 확인'),dom.labeled('내용','한글 입력').wrap,dom.action('닫기',()=>{},'button primary'));
  dialog.append(form); document.body.append(dialog); trigger.focus(); dialog.showModal();
  const dialogRect = dialog.getBoundingClientRect();
  const modalFocus = dialog.contains(document.activeElement);
  const host = dom.toastTarget();
  const modalHost = host.parentElement === dialog;
  const dialogFits = dialogRect.left >= -1 && dialogRect.top >= -1 && dialogRect.right <= innerWidth + 1 && dialogRect.bottom <= innerHeight + 1;
  dom.closeDialog(dialog,trigger);
  const style = getComputedStyle(field), active = getComputedStyle(document.getElementById('selected'));
  const buttonStyle = getComputedStyle(trigger);
  const rootStyle = getComputedStyle(html);
  const fontSize = parseFloat(buttonStyle.fontSize), fontAdjust = parseFloat(rootStyle.getPropertyValue('--ui-font-adjust'));
  const buttonBackground = buttonStyle.backgroundColor, buttonColor = buttonStyle.color;
  const neutral = getComputedStyle(document.getElementById('selected-neutral'));
  const marker = neutral.boxShadow;
  const focusColor = rootStyle.getPropertyValue('--focus').trim();
  const colorProbe = document.createElement('span'); colorProbe.style.color = focusColor; document.body.append(colorProbe);
  const markerColor = getComputedStyle(colorProbe).color; colorProbe.remove();
  field.setAttribute('aria-invalid','true'); field.focus();
  const errorBorder = getComputedStyle(field).borderTopColor;
  const errorProbe = document.createElement('span'); errorProbe.style.color = rootStyle.getPropertyValue('--err').trim(); document.body.append(errorProbe);
  const errorColor = getComputedStyle(errorProbe).color; errorProbe.remove();
  field.removeAttribute('aria-invalid'); trigger.focus();
  window.smoke.palette.open();
  const paletteBox = window.smoke.palette.element.querySelector('.ide-palette');
  const paletteRect = paletteBox.getBoundingClientRect();
  const paletteFits = paletteRect.left >= -1 && paletteRect.top >= -1 && paletteRect.right <= innerWidth + 1 && paletteRect.bottom <= innerHeight + 1;
  const paletteFocus = document.activeElement === window.smoke.palette.input;
  window.smoke.palette.close();
  return { width: innerWidth, height: innerHeight, dpr: devicePixelRatio, buttonHeight: rect.height, inputHeight: input.height,
    border:style.borderTopColor, selected:active.backgroundColor, modalFocus, modalHost, dialogFits, paletteFits, paletteFocus,
    restored:document.activeElement === trigger, motion:getComputedStyle(trigger).transitionDuration,
    fontSize, fontAdjust, buttonBackground, buttonColor, marker, markerColor, errorBorder, errorColor,
    overflow:document.getElementById('app').scrollWidth > document.getElementById('app').clientWidth + 1 };
}
const exec = (fn,...args) => win.webContents.executeJavaScript('(' + fn.toString() + ')(' + args.map(arg => JSON.stringify(arg)).join(',') + ')');
async function run() {
  const origin = await serve();
  win = new BrowserWindow({ width: 1100, height: 760, show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate',(event,url) => { if (url !== origin + fixture) event.preventDefault(); });
  await win.loadURL(origin + fixture);
  await exec(setup);
  win.webContents.debugger.attach('1.3');
  const send = (method,params) => win.webContents.debugger.sendCommand(method,params);
  let cases = 0;
  for (const [width,height] of [[1366,768],[1920,1080]]) {
    for (const scale of [1,1.25,1.5,2]) {
      await send('Emulation.setDeviceMetricsOverride',{ width: Math.floor(width/scale),height: Math.floor(height/scale),deviceScaleFactor:scale,mobile:false });
      for (const theme of ['dark','light','contrast']) for (const size of ['compact','normal','large']) for (const accent of ['blue','green','orange']) {
        const result = await exec(inspect,theme,size,accent);
        const label = width+'x'+height+' @ '+scale+' '+theme+'/'+size+'/'+accent;
        assert.equal(result.width,Math.floor(width/scale),label+' viewport width');
        assert.equal(result.height,Math.floor(height/scale),label+' viewport height');
        assert.ok(Math.abs(result.dpr-scale)<.01,label+' DPR');
        const adjust = {compact:-1,normal:0,large:2}[size];
        assert.equal(result.fontAdjust,adjust,label+' font adjustment');
        assert.equal(result.fontSize,13+adjust,label+' computed button font');
        const expectedFill = theme === 'contrast' ? 'rgb(15, 74, 133)' : accent === 'green' ? 'rgb(34, 116, 71)' : accent === 'orange' ? 'rgb(160, 78, 19)' : theme === 'light' ? 'rgb(49, 85, 187)' : 'rgb(63, 99, 206)';
        assert.equal(result.buttonBackground,expectedFill,label+' actual accent fill');
        assert.equal(result.buttonColor,'rgb(255, 255, 255)',label+' accent foreground');
        assert.ok(result.marker.includes(result.markerColor),label+' visible selection marker');
        assert.equal(result.errorBorder,result.errorColor,label+' invalid border retained during focus');
        assert.ok(result.buttonHeight >= (size === 'large' ? 34 : 32),label+' button height');
        assert.ok(result.inputHeight >= (size === 'large' ? 34 : 32),label+' input height');
        assert.ok(result.modalFocus && result.modalHost && result.dialogFits && result.restored,label+' modal: '+JSON.stringify(result));
        assert.ok(result.paletteFits && result.paletteFocus,label+' palette: '+JSON.stringify(result));
        assert.equal(result.motion,'0s',label+' reduced motion');
        assert.equal(result.overflow,false,label+' horizontal overflow');
        assert.notEqual(result.border,'rgba(0, 0, 0, 0)',label+' field border');
        assert.notEqual(result.selected,'rgba(0, 0, 0, 0)',label+' selection');
        cases++;
      }
    }
  }
  // Use Chromium input dispatch for menu arrow and Escape keys.
  await send('Emulation.clearDeviceMetricsOverride');
  await exec(() => { document.documentElement.dataset.accent = 'blue'; });
  await exec(() => {
    const trigger = document.getElementById('trigger');
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent('keydown',{key:'ContextMenu',bubbles:true,cancelable:true}));
  });
  assert.equal(await exec(() => document.activeElement.textContent),'실행');
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowDown',code:'ArrowDown',windowsVirtualKeyCode:40});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowDown',code:'ArrowDown',windowsVirtualKeyCode:40});
  assert.equal(await exec(() => document.activeElement.textContent),'복사');
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  assert.equal(await exec(() => document.activeElement.id),'trigger');
  assert.equal(await exec(() => !!document.querySelector('.ct-context-menu')),false);
  await exec(() => window.smoke.palette.open());
  assert.equal(await exec(() => window.smoke.palette.list.children[0].getAttribute('aria-selected')),'true');
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowDown',code:'ArrowDown',windowsVirtualKeyCode:40});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowDown',code:'ArrowDown',windowsVirtualKeyCode:40});
  assert.equal(await exec(() => window.smoke.palette.list.children[2].getAttribute('aria-selected')),'true');
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  assert.equal(await exec(() => document.activeElement.getAttribute('aria-label')),'명령 팔레트 닫기');
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  assert.equal(await exec(() => document.activeElement.id),'trigger');
  assert.equal(await exec(() => window.smoke.palette.input.hasAttribute('aria-activedescendant')),false);
  // The first Tab from the trigger reaches the adjacent icon. Test the actual top-layer tooltip.
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  const tip = await exec(() => {
    const node = document.querySelector('.ct-keyboard-tooltip:popover-open');
    const rect = node?.getBoundingClientRect();
    return {focused:document.activeElement.id, text:node?.textContent, hidden:node?.getAttribute('aria-hidden'), fits:!!rect && rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth + 1 && rect.bottom <= innerHeight + 1};
  });
  assert.deepEqual(tip,{focused:'tooltip-trigger',text:'공통 설정',hidden:'true',fits:true});
  assert.equal(await exec(() => document.getElementById('tooltip-trigger').textContent),'');
  assert.equal(await exec(() => document.querySelector('.ct-keyboard-tooltip').parentElement === document.body),true);
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  assert.equal(await exec(() => document.activeElement.id),'tooltip-trigger');
  assert.equal(await exec(() => !!document.querySelector('.ct-keyboard-tooltip')),false);
  await exec(() => { document.getElementById('trigger').focus(); document.getElementById('tooltip-trigger').focus(); });
  assert.equal(await exec(() => !!document.querySelector('.ct-keyboard-tooltip:popover-open')),true);
  await exec(() => document.getElementById('tooltip-trigger').remove());
  assert.equal(await exec(() => !!document.querySelector('.ct-keyboard-tooltip')),false);
  await exec(() => {
    const { dom } = window.smoke;
    const modal = dom.createDialog('profile-dialog',{label:'툴팁 테스트'});
    modal.id = 'tooltip-modal';
    const field = dom.labeled('내용','').wrap;
    const button = dom.iconButton('settings','모달 설정',()=>{}); button.id = 'modal-tooltip-trigger';
    modal.append(field,button); document.body.append(modal); modal.showModal();
    field.querySelector('input').focus();
  });
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  assert.equal(await exec(() => document.activeElement.id),'modal-tooltip-trigger');
  assert.equal(await exec(() => document.querySelector('.ct-keyboard-tooltip:popover-open')?.parentElement.id),'tooltip-modal');
  await exec(() => { document.getElementById('modal-tooltip-trigger').disabled = true; });
  assert.equal(await exec(() => !!document.querySelector('.ct-keyboard-tooltip')),false);
  await exec(() => window.smoke.dom.closeDialog(document.getElementById('tooltip-modal'),document.getElementById('trigger')));
  win.webContents.debugger.detach();
  console.log('Shared Electron UI smoke: '+cases+' simulated viewport/theme/text-size/accent combinations; context menu, palette and tooltip keyboard PASS');
}
app.whenReady().then(async () => {
  const timeout = setTimeout(() => { console.error('Shared UI smoke timeout'); app.exit(1); }, 120000);
  try { await run(); clearTimeout(timeout); win.destroy(); server.close(); app.exit(0); }
  catch (err) { clearTimeout(timeout); console.error(err); if (win && !win.isDestroyed()) win.destroy(); server?.close(); app.exit(1); }
});
