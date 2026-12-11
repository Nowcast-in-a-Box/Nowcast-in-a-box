'use strict';

// node desktop/test/smoke.cjs [native-handler-binary]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

async function listen(port = 0) {
  const server = net.createServer();
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

async function drive() {
  const { app, BrowserWindow, shell } = require('electron');
  const root = path.dirname(process.env.NIB_CONFIG);
  const created = once(app, 'browser-window-created');
  shell.openExternal = () => { throw Error('Unexpected external browser launch'); };
  require(path.join(root, 'desktop/main.cjs'));
  const [, win] = await created;
  const frame = win.webContents;
  const js = expr => frame.executeJavaScript(expr);
  async function waitFor(label, expr) {
    for (let end = Date.now() + 40000; Date.now() < end; await delay(100)) {
      if (await js(expr)) return;
    }
    throw Error(`${label}: ${frame.getURL()} ${await js('document.body.innerText.slice(0, 500)')}`);
  }

  await waitFor('startup with missing config', `document.querySelector('#handler')?.textContent === 'Disconnected'`);
  assert.equal(await js(`document.querySelector('h1').innerText`), 'Local startup');
  assert.equal(await js(`document.querySelector('#open').disabled`), true);
  assert.equal(await js(`document.querySelector('#check').disabled`), false);

  const api = await listen(), review = await listen();
  const ports = [api.address().port, review.address().port];
  const origin = `http://127.0.0.1:${ports[0]}`;
  fs.writeFileSync(process.env.NIB_CONFIG, JSON.stringify({
    handler: { port: ports[0] }, review: { port: ports[1] },
    paths: { resources: process.env.NIB_SMOKE_RESOURCES },
  }));
  await Promise.all([api, review].map(s => new Promise(resolve => s.close(resolve))));
  await js(`document.querySelector('#check').click()`);
  await waitFor('recheck did not connect', `document.querySelector('#handler').textContent === 'Connected' && !document.querySelector('#open').disabled`);
  assert.equal(await js(`document.querySelector('#open').innerText`), 'Open workbench');
  await js(`document.querySelector('#open').click()`);
  await waitFor('in-app workbench', `location.origin === ${JSON.stringify(origin)} && !!document.querySelector('nav a')`);
  for (const title of ['Pipelines', 'Execution', 'Visualization', 'Settings']) {
    const id = title.toLowerCase();
    await js(`document.querySelector('nav a[href="#${id}"]').click()`);
    await waitFor(title, `location.hash === '#${id}' && document.body.dataset.page === '${id}' && document.querySelector('#page-title').innerText === '${title}'`);
  }
  assert.deepEqual(BrowserWindow.getAllWindows().map(w => w.id), [win.id]);
  win.once('closed', () => fs.writeFileSync(path.join(root, 'closed.json'), JSON.stringify(ports)));
  win.close(); // Exercise main.cjs's close handshake, not app.exit().
}

async function run() {
  const electron = require('electron');
  const desktop = path.resolve(__dirname, '..');
  const repo = path.dirname(desktop);
  const binary = process.platform === 'win32' ? 'nib-handler.exe' : 'nib-handler';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nib-ui-smoke-'));
  try {
    // Preserve paths.cjs's relative app/bin layout without touching a developer build.
    for (const dir of ['desktop', 'bin', 'profile']) fs.mkdirSync(path.join(root, dir));
    for (const name of fs.readdirSync(desktop).filter(n => /\.(cjs|js|html|css)$/.test(n))) {
      fs.copyFileSync(path.join(desktop, name), path.join(root, 'desktop', name));
    }
    fs.copyFileSync(process.argv[2] || path.join(repo, 'bin', binary), path.join(root, 'bin', binary));
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (/^(NIB_|DOCKER_|(HOME|USERPROFILE|APPDATA|LOCALAPPDATA|ELECTRON_RUN_AS_NODE|NODE_OPTIONS)$)/i.test(key)) delete env[key];
    }
    Object.assign(env, { HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root,
      XDG_CACHE_HOME: root, XDG_CONFIG_HOME: root, DOCKER_CONFIG: path.join(root, 'docker'),
      DOCKER_CONTEXT: 'nib-smoke-offline', NIB_CONFIG: path.join(root, 'config.yaml'), NIB_SMOKE_RESOURCES: repo });
    const args = [`--user-data-dir=${path.join(root, 'profile')}`, __filename];
    if (process.platform === 'linux' && process.env.GITHUB_ACTIONS === 'true') args.unshift('--no-sandbox');
    const result = spawnSync(electron, args, { env, cwd: root, stdio: 'inherit', timeout: 100000, killSignal: 'SIGKILL' });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `Electron exited ${result.signal || result.status}`);
    const ports = JSON.parse(fs.readFileSync(path.join(root, 'closed.json'), 'utf8'));
    for (const port of ports) (await listen(port)).close(); // Neither owned listener survived close.
    console.log(`PASS ${process.platform}/${process.arch}: startup, recheck, four workbench pages, owned Handler closed`);
  } finally {
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
    } catch (err) {
      // Windows can retain the temporary Electron profile briefly after a successful close.
      if (!['EPERM', 'EBUSY'].includes(err.code)) throw err;
      console.warn(`Temporary smoke profile was retained: ${err.message}`);
    }
  }
}

if (process.versions.electron) drive().catch(err => { console.error(err); require('electron').app.exit(1); });
else run().catch(err => { console.error(err); process.exitCode = 1; });
