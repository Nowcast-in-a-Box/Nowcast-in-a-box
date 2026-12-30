const { app, BrowserWindow, ipcMain, dialog, session, shell } = require('electron');
const fs = require('node:fs');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const { prepareConfig, ensureHandler, isAllowedAppURL } = require('./runtime.cjs');

const execFileAsync = promisify(execFile);
const version = `v${app.getVersion()}`;
let mainWindow;
let appPorts = [];
// An explicit development profile makes it possible to test a packaged-like
// launcher without opening the operator's normal orders, settings or runs.
const devProfile = process.env.NIB_DESKTOP_DEV_PROFILE;
if (!app.isPackaged && devProfile && path.isAbsolute(devProfile)) {
  fs.mkdirSync(devProfile, { recursive: true, mode: 0o700 });
  app.setPath('userData', devProfile);
}
const singleInstance = app.requestSingleInstanceLock();

if (!singleInstance) app.quit();
else app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

function bundledPath(...parts) {
  return path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, '..'), ...(app.isPackaged ? ['nib'] : ['build']), ...parts);
}

function secureWindow({ preload = false, parent } = {}) {
  const win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 900, minHeight: 640,
    show: false, parent,
    webPreferences: {
      preload: preload ? path.join(__dirname, 'preload.cjs') : undefined,
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      webSecurity: true, webviewTag: false
    }
  });
  const blockExternalNavigation = (event, legacyURL) => {
    if (!isAllowedAppURL(event.url ?? legacyURL, appPorts)) event.preventDefault();
  };
  win.webContents.on('will-navigate', blockExternalNavigation);
  win.webContents.on('will-redirect', blockExternalNavigation);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedAppURL(url, appPorts)) setImmediate(() => {
      if (!win.isDestroyed()) void openResultWindow(win, url);
    });
    return { action: 'deny' };
  });
  return win;
}

async function openResultWindow(parent, url) {
  const viewer = secureWindow({ parent });
  viewer.setTitle('Forecast results | NiB Desktop');
  viewer.show();
  try {
    await viewer.loadFile(path.join(__dirname, 'loading.html'), { hash: 'results' });
  } catch {
    // The result can still load if the local loading screen fails.
  }
  while (!viewer.isDestroyed()) {
    try {
      await viewer.loadURL(url);
      return;
    } catch (error) {
      if (viewer.isDestroyed()) return;
      const { response } = await dialog.showMessageBox(viewer, {
        type: 'error',
        title: 'NiB Desktop',
        message: 'Could not open forecast results.',
        detail: error.message,
        buttons: ['Retry', 'Close'],
        defaultId: 0,
        cancelId: 1
      });
      if (response !== 0) {
        if (!viewer.isDestroyed()) viewer.close();
        return;
      }
    }
  }
}

function setStartup(message) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('nib:startup', message);
}

async function runStatus(binary, configPath) {
  try {
    await execFileAsync(binary, ['status', '-config', configPath], { timeout: 5000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

async function fetchStatus(url) {
  const response = await fetch(new URL('v1/status', url), { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`Handler status returned HTTP ${response.status}`);
  return response.json();
}

async function launch() {
  mainWindow = secureWindow({ preload: true });
  await mainWindow.loadFile(path.join(__dirname, 'loading.html'));
  mainWindow.show();
  try {
    const binary = bundledPath('bin', process.platform === 'win32' ? 'nib-handler.exe' : 'nib-handler');
    const prepared = prepareConfig({
      templatePath: bundledPath('config.yaml'), stateDir: app.getPath('userData'), resourcesPath: bundledPath('resources')
    });
    appPorts = [prepared.ports.handler, prepared.ports.review];
    const status = await ensureHandler({
      url: prepared.url,
      configPath: prepared.configPath,
      expectedVersion: version,
      expectedDesktopUI: app.getVersion() + (fs.existsSync(bundledPath('offline.flag')) ? '-offline' : ''),
      runStatus: () => runStatus(binary, prepared.configPath),
      spawnStart: () => new Promise((resolve, reject) => {
        const child = spawn(binary, ['start', '-config', prepared.configPath], {
          detached: true, stdio: 'ignore', windowsHide: true
        });
        child.once('error', reject);
        child.once('spawn', () => { child.unref(); resolve(); });
      }),
      fetchStatus
    });
    if (status.docker?.ok === false) setStartup('Docker is not ready. You can still edit orders and inspect previous runs.');
    await mainWindow.loadURL(prepared.url);
  } catch (error) {
    setStartup(`Could not open NiB Desktop.\n\n${error.message}\n\nIf another NiB Handler is running, stop it with its original launcher and reopen this app.`);
  }
}

if (singleInstance) app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  if (!app.isPackaged && app.dock) app.dock.setIcon(path.join(__dirname, '../assets/nib.png'));
  ipcMain.handle('nib:arco', async (event, action) => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame ||
        !isAllowedAppURL(event.senderFrame.url, appPorts)) throw new Error('Local console only');
    if (action === 'import') {
      const {response} = await dialog.showMessageBox(mainWindow, {message:'Read the ArcoDataHub Access URL from the clipboard?', detail:'NiB will check access with api.arcodatahub.com and replace ~/.nib/arcodatahub.json only after successful verification. This file contains the key in plain text with owner-only permissions.', buttons:['Cancel','Verify and save'],cancelId:0,defaultId:0});
      if (response !== 1) return 'Import canceled.';
      return require('./arco.cjs').check(app.getPath('home'), require('electron').clipboard.readText().trim());
    }
    return require('./arco.cjs').check(app.getPath('home'));
  });
  ipcMain.handle('nib:open-runs', async event => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame ||
        !isAllowedAppURL(event.senderFrame.url, appPorts)) throw new Error('Only the local NiB console can open runs.');
    const error = await shell.openPath(path.join(app.getPath('userData'), 'runs'));
    if (error) throw new Error(error);
  });
  ipcMain.handle('nib:storage', async (event, action) => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame ||
        !isAllowedAppURL(event.senderFrame.url, appPorts)) throw new Error('Local console only');
    const root = app.getPath('userData');
    if (action === 'space') {
      const stats = await fs.promises.statfs(root);
      return { free: stats.bavail * stats.bsize, total: stats.blocks * stats.bsize };
    }
    if (!['orders', 'artifacts'].includes(action)) throw new Error('Unknown storage location');
    const error = await shell.openPath(path.join(root, action));
    if (error) throw new Error(error);
  });
  ipcMain.handle('nib:host-gpu', async event => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame ||
        !isAllowedAppURL(event.senderFrame.url, appPorts)) throw new Error('Local console only');
    const info = await app.getGPUInfo('basic');
    const devices = info.gpuDevice || [];
    return devices.find(device => device.active)?.deviceString || (devices.length ? 'Graphics adapter detected' : 'Not detected');
  });
  ipcMain.handle('nib:choose-folder', async event => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame ||
        !isAllowedAppURL(event.senderFrame.url, appPorts)) throw new Error('Folder picker is available only in the local NiB console');
    const result = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] });
    return result.canceled ? null : result.filePaths[0];
  });
  launch();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) launch(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
