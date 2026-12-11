'use strict';

const { app, BrowserWindow, dialog, ipcMain, Menu } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { HandlerConnection, identify } = require('./handler.cjs');
const { runtimePaths } = require('./paths.cjs');

const startup = pathToFileURL(path.join(__dirname, 'startup.html')).href;
const runtime = new HandlerConnection(() => runtimePaths(app));
let win, check, closing = false, allowClose = false;

function localCaller(event) {
  if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || event.senderFrame.url !== startup) {
    throw new Error('Only the local startup panel can request this operation.');
  }
}

function workbenchCaller(event) {
  if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url === startup || !allowed(event.senderFrame.url)) {
    throw new Error('Only the local workbench can request this operation.');
  }
}

function allowed(url) {
  if (url === startup) return true;
  try {
    const target = new URL(url);
    return target.protocol === 'http:' && !target.username && !target.password &&
      (target.origin === runtime.identity?.origin || target.origin === runtime.identity?.review);
  } catch { return false; }
}

async function start() {
  win = new BrowserWindow({ width: 1200, height: 800, minWidth: 660, minHeight: 480,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false } });
  win.webContents.session.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  for (const event of ['will-navigate', 'will-redirect', 'will-frame-navigate']) {
    win.webContents.on(event, e => { if (!allowed(e.url)) e.preventDefault(); });
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (allowed(url) && url !== startup) void win.loadURL(url).catch(() => win.loadURL(startup));
    return { action: 'deny' };
  });
  win.webContents.on('did-fail-load', (_event, code, _why, url, main) => {
    if (main && code !== -3 && url !== startup) void win.loadURL(startup);
  });
  ipcMain.handle('startup:check', event => {
    localCaller(event);
    check ??= runtime.check().finally(() => { check = null; });
    return check;
  });
  ipcMain.handle('startup:doctor', event => {
    localCaller(event);
    return runtime.doctor();
  });
  ipcMain.handle('startup:prepare', event => {
    localCaller(event);
    return runtime.prepareResources();
  });
  ipcMain.handle('startup:demo', async event => {
    localCaller(event);
    return runtime.setupDemo(runtimePaths(app).demoRoot);
  });
  ipcMain.handle('startup:data-folder', async event => {
    localCaller(event);
    const result = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    if (result.canceled) return null;
    await runtime.api('/v1/settings', { method: 'PATCH', body: { data_id: 'cma_radar', data_root: result.filePaths[0] } });
    return result.filePaths[0];
  });
  ipcMain.handle('startup:open', async (event, page) => {
    localCaller(event);
    if (!runtime.identity) throw new Error('Check the Handler connection first.');
    const latest = await identify(runtime.identity.origin);
    if (latest.id !== runtime.identity.id) throw new Error('The Handler changed. Choose Check again.');
    const requestedPage = ['pipelines', 'execution', 'visualization', 'settings'].includes(page) ? page : '';
    await win.loadURL(latest.origin + '/' + (requestedPage ? '#' + requestedPage : ''));
  });
  ipcMain.handle('workbench:pick-folder', async event => {
    workbenchCaller(event);
    const result = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    return result.canceled ? null : result.filePaths[0];
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { label: 'Workbench', submenu: [
      { label: 'Startup status', click: () => win.loadURL(startup) },
      { label: 'Back', accelerator: 'Alt+Left', click: () => win.webContents.navigationHistory.goBack() },
      { role: 'quit' }
    ] }, { role: 'editMenu' }, { role: 'viewMenu' }
  ]));
  win.on('close', event => {
    if (allowClose) return;
    event.preventDefault();
    if (closing) return;
    closing = true;
    runtime.close().then(() => { allowClose = true; win.close(); }).catch(error => {
      dialog.showMessageBox(win, { type: 'info', message: 'NiB Desktop is still open', detail: error.message });
    }).finally(() => { closing = false; });
  });
  await win.loadURL(startup);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(start).catch(err => { dialog.showErrorBox('NiB Desktop', err.message); app.quit(); });
}
