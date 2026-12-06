'use strict';
// A small always-on-top card that follows Eclipse or Visual Studio. Shown only when the student
// still has to do something in that IDE (docs/COMPETITION_DESIGN.md §3.2).
const { execFile } = require('node:child_process');
const path = require('node:path');
const { coachBounds } = require('../core/external-ide/coach-layout.cjs');

const PROCESS = { eclipse: 'eclipse', visualstudio: 'devenv' };
let current = null;

function findIdeWindow(processName) {
  const script = [
    `$p = Get-Process -Name '${processName}' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Sort-Object StartTime -Descending | Select-Object -First 1`,
    'if (-not $p) { exit 0 }',
    'if (-not ("CtWin" -as [type])) { Add-Type @"',
    'using System; using System.Runtime.InteropServices;',
    'public class CtWin {',
    '  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);',
    '  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }',
    '}',
    '"@ }',
    '$r = New-Object CtWin+RECT',
    '[void][CtWin]::GetWindowRect($p.MainWindowHandle, [ref]$r)',
    'Write-Output ("{0},{1},{2},{3}" -f $r.Left, $r.Top, $r.Right, $r.Bottom)'
  ].join('\n');
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: 8000 },
      (error, stdout) => {
        const parts = String(stdout || '').trim().split(',').map(Number);
        if (error || parts.length !== 4 || parts.some(part => !Number.isFinite(part))) return resolve(null);
        const [left, top, right, bottom] = parts;
        if (right - left < 200 || bottom - top < 120) return resolve(null);
        resolve({ x: left, y: top, width: right - left, height: bottom - top });
      });
  });
}

function toDip(screen, rect) {
  try {
    const origin = screen.screenToDipPoint({ x: rect.x, y: rect.y });
    const far = screen.screenToDipPoint({ x: rect.x + rect.width, y: rect.y + rect.height });
    return { x: origin.x, y: origin.y, width: Math.max(1, far.x - origin.x), height: Math.max(1, far.y - origin.y) };
  } catch { return rect; }
}

function showIdeCoach({ title, steps, ide }) {
  const { BrowserWindow, screen } = require('electron');
  if (current && !current.isDestroyed()) current.close();
  const size = { width: 420, height: Math.min(440, Math.max(220, 92 + (steps?.length || 1) * 52)) };
  const win = new BrowserWindow({
    ...size, frame: false, alwaysOnTop: true, skipTaskbar: true, resizable: false, minimizable: false, maximizable: false,
    show: false, backgroundColor: '#252526', autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, devTools: !require('electron').app.isPackaged }
  });
  current = win;
  const { workArea } = screen.getPrimaryDisplay();
  const place = rect => { if (!win.isDestroyed()) win.setBounds(coachBounds(rect, size, ide === 'visualstudio' ? 'left' : 'right')); };
  place(workArea);
  // The card is a static local page: it never opens windows or navigates.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.loadFile(path.join(__dirname, 'ide-coach.html'));
  win.webContents.on('did-finish-load', () => {
    win.webContents.executeJavaScript(`render(${JSON.stringify({ title, steps: steps || [] })})`).catch(() => {});
  });
  win.once('ready-to-show', () => { if (!win.isDestroyed()) win.showInactive(); });
  const processName = PROCESS[ide];
  // PowerShell start-up plus Add-Type can take longer than the poll interval;
  // skip a tick while the previous lookup is still running so processes never pile up.
  let polling = false;
  const timer = setInterval(async () => {
    if (win.isDestroyed()) { clearInterval(timer); return; }
    if (!processName || polling) return;
    polling = true;
    try {
      const found = await findIdeWindow(processName);
      if (found) place(toDip(screen, found));
    } finally { polling = false; }
  }, 1200);
  timer.unref?.();
  win.on('closed', () => { clearInterval(timer); if (current === win) current = null; });
  return { close() { if (!win.isDestroyed()) win.close(); } };
}

module.exports = { showIdeCoach, findIdeWindow };
