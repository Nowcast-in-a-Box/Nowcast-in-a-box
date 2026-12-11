'use strict';

// node desktop/test/installed-smoke.cjs <app-executable> <resources-directory>
// Set NIB_TEST_DATA_ROOT to an absolute dataset root to include a real Docker forecast.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { CDP, pageTarget, waitFor } = require('./cdp.cjs');


const debug = message => { if (process.env.NIB_TEST_DEBUG) console.error(`[installed-smoke] ${message}`); };


function prepareForecastData(sourceRoot, targetRoot) {
  assert.ok(path.isAbsolute(sourceRoot), 'NIB_TEST_DATA_ROOT must be absolute');
  const sources = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.bin')) sources.push(full);
    }
  };
  walk(sourceRoot);
  assert.ok(sources.length, `No CMA .bin sample found under ${sourceRoot}`);
  const payload = fs.readFileSync(sources[0]);
  const output = path.join(targetRoot, 'cma_radar', '20260730', 'CREF');
  fs.mkdirSync(output, { recursive: true });
  const stamp = date => date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, '').replace('T', '');
  const start = Date.UTC(2026, 6, 30, 21, 24);
  for (let index = 0; index < 26; index++) {
    const data = new Date(start + index * 6 * 60 * 1000);
    const generation = stamp(new Date(data.getTime() + 60 * 1000));
    const value = stamp(data);
    const name = `Z_RADA_C_BABJ_${generation}_P_DOR_ACHN_CREF_${value.slice(0, 8)}_${value.slice(8)}.bin`;
    fs.writeFileSync(path.join(output, name), payload);
  }
  console.log('Prepared a synthetic 26-frame CMA window from one local sample; this checks workflow, not forecast skill.');
  return targetRoot;
}
async function runRealForecast(cdp, dataRoot) {
  await cdp.evaluate(`api('/v1/resources/prepare', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data_id: 'cma_radar', models: ['pysteps_lk'] }) })`);
  let resources;
  for (let attempt = 0; attempt < 900; attempt++) {
    resources = await cdp.evaluate(`api('/v1/resources')`);
    const groups = [resources.diagnostics, resources.execution].filter(Boolean);
    if (groups.some(group => group.status === 'failed')) throw new Error(JSON.stringify(resources));
    if (groups.length === 2 && groups.every(group => ['ready', 'prepared'].includes(group.status))) break;
    if (attempt % 30 === 0) console.log('Preparing CMA demo resources:', JSON.stringify(resources));
    await delay(2000);
  }
  assert.ok([resources.diagnostics, resources.execution].every(group => ['ready', 'prepared'].includes(group.status)), 'Resource preparation did not finish');
  console.log('PASS real Docker resources: diagnostics and pysteps_lk ready');
  const settings = await cdp.evaluate(`api('/v1/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data_id: 'cma_radar', data_root: ${JSON.stringify(dataRoot)} }) })`);
  assert.equal(settings.data_roots.cma_radar, dataRoot);
  const status = await cdp.evaluate(`api('/v1/status')`);
  assert.equal(status.docker?.ok, true, status.docker?.message || 'Docker is not ready');
  const detail = await cdp.evaluate(`api('/v1/orders/cma-local')`);
  const submitted = await cdp.evaluate(`api('/v1/orders/cma-local/runs', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ revision: ${JSON.stringify(detail.revision)} }) })`);
  const runId = submitted.id || submitted.job?.id;
  assert.ok(runId, 'Handler did not return a run ID');
  let run;
  for (let attempt = 0; attempt < 180; attempt++) {
    run = await cdp.evaluate(`api('/v1/runs/' + encodeURIComponent(${JSON.stringify(runId)}))`);
    if (['succeeded', 'partial', 'failed', 'interrupted'].includes(run.status)) break;
    await delay(2000);
  }
  assert.equal(run.status, 'succeeded', JSON.stringify(run));
  await cdp.evaluate(`document.querySelector('nav a[href="#visualization"]').click()`);
  await waitFor(cdp, 'real forecast did not appear in Visualization', `document.querySelector('#report-pipeline')?.options.length > 1`);
  await cdp.evaluate(`document.querySelector('#report-pipeline').value = 'cma-local'; document.querySelector('#report-pipeline').dispatchEvent(new Event('change'))`);
  await waitFor(cdp, 'real forecast run selector did not populate', `document.querySelector('#report-run')?.options.length > 1`);
  await cdp.evaluate(`document.querySelector('#report-run').value = ${JSON.stringify(runId)}; document.querySelector('#report-run').dispatchEvent(new Event('change'))`);
  await waitFor(cdp, 'real forecast report link did not appear', `!!document.querySelector('#report-selection a')`);
  await cdp.evaluate(`document.querySelector('#report-selection a').click()`);
  await waitFor(cdp, 'real forecast report did not open in the same window', `location.pathname.startsWith('/v1/runs/')`);
  const reportURL = await cdp.evaluate('location.href');
  assert.equal((await fetch(reportURL)).status, 200);
  console.log(`PASS real Docker forecast: run ${runId} reached succeeded and its report opened`);
}
async function freePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function assertPortClosed(port) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const server = net.createServer();
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', resolve);
      });
      return;
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
      await delay(100);
    } finally {
      if (server.listening) await new Promise(resolve => server.close(resolve));
    }
  }
  throw new Error(`Port ${port} is still occupied after Desktop closed`);
}
async function main() {
  const [executable, resources] = process.argv.slice(2);
  assert.ok(executable && resources, 'usage: installed-smoke.cjs <app-executable> <resources-directory>');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'NiB installed smoke '));
  const configPath = path.join(root, 'config.yaml');
  const syntheticDemo = process.env.NIB_TEST_SYNTHETIC_DEMO === 'true';
  const forecastRoot = process.env.NIB_TEST_DATA_ROOT
    ? prepareForecastData(process.env.NIB_TEST_DATA_ROOT, path.join(root, 'forecast-data'))
    : syntheticDemo
      ? require('../demo.cjs').createSyntheticDemo(path.join(root, 'forecast-data'))
      : null;
  const ports = await Promise.all([freePort(), freePort(), freePort(), freePort()]);
  const [debugPort, handlerPort, reviewPort, diagnosticsPort] = ports;
  const origins = [
    `http://127.0.0.1:${handlerPort}`,
    `http://127.0.0.1:${reviewPort}`,
    `http://127.0.0.1:${diagnosticsPort}`,
  ];
  for (const dir of ['orders', 'runs', 'artifacts', 'profile', 'docker']) fs.mkdirSync(path.join(root, dir));
  fs.writeFileSync(path.join(root, 'orders', 'cma-local.yaml'), JSON.stringify({
    schema_version: 'nib.order.v1',
    order_id: 'cma-local',
    data_id: 'cma_radar',
    event_id: '20260730',
    sample_starts: ['2026-07-30T21:24:00Z'],
    models: ['pysteps_lk'],
    region: { center_lon: 118, center_lat: 32 },
    verification: { models: ['pysteps_lk'], methods: ['mae', 'fss'], levels: [10, 20, 30], half_windows: [1, 3] },
    visualization: { models: ['pysteps_lk'] },
  }));

  const useHostDocker = Boolean(syntheticDemo || process.env.NIB_TEST_DATA_ROOT);
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(NIB_|ELECTRON_RUN_AS_NODE|NODE_OPTIONS$)/i.test(key)) delete env[key];
    if (!useHostDocker && /^DOCKER_/i.test(key)) delete env[key];
  }
  Object.assign(env, {
    NIB_CONFIG: configPath,
    ...(useHostDocker ? {} : {
      DOCKER_CONFIG: path.join(root, 'docker'),
      DOCKER_CONTEXT: 'nib-installed-smoke-offline',
    }),
  });
  const args = [
    `--remote-debugging-address=127.0.0.1`,
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${path.join(root, 'profile')}`,
  ];
  if (process.platform === 'linux' && process.env.GITHUB_ACTIONS === 'true') args.unshift('--no-sandbox');
  const child = spawn(executable, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
  debug(`spawn ${executable}`);
  let output = '';
  child.stdout.on('data', chunk => { output = (output + chunk).slice(-20000); });
  child.stderr.on('data', chunk => { output = (output + chunk).slice(-20000); });
  let exited = false;
  const exit = once(child, 'exit').then(([code, signal]) => ({ code, signal }));
  child.on('exit', () => { exited = true; });
  let cdp;
  try {
    const target = await pageTarget(debugPort);
    debug('waiting for renderer');
    cdp = new CDP(target);
    await cdp.connect();
    debug('renderer connected');
    await cdp.send('Runtime.enable');
    await waitFor(cdp, 'packaged startup did not show missing-config guidance',
      `document.querySelector('#handler')?.textContent === 'Disconnected' && !!document.querySelector('#check')`);
    assert.equal(await cdp.evaluate(`document.querySelector('#open').disabled`), true);

    fs.writeFileSync(configPath, JSON.stringify({
      handler: { host: '127.0.0.1', port: handlerPort },
      review: { host: '127.0.0.1', port: reviewPort },
      diagnostics: { host: '127.0.0.1', port: diagnosticsPort },
      paths: {
        artifacts: path.join(root, 'artifacts'),
        runs: path.join(root, 'runs'),
        orders: path.join(root, 'orders'),
        resources,
      },
      runtime: {
        image_registry: 'ghcr.io/nowcast-in-a-box',
        image_source: 'auto',
        max_batch_samples: 32,
        max_concurrent_jobs: 1,
        allowed_origins: origins,
        atlas_revision: '3795c42d6d55c3c19d9a72ff11b8c50c5c42fce0',
      },
    }));
    await cdp.evaluate(`document.querySelector('#check').click()`);
    debug('checking Handler again');
    await waitFor(cdp, 'packaged startup did not recover after Check again',
      `document.querySelector('#handler')?.textContent === 'Connected' && !document.querySelector('#open').disabled`);
    assert.equal(await cdp.evaluate(`typeof window.nib?.chooseDataFolder`), 'function');
    assert.equal(await cdp.evaluate(`typeof window.nib?.createDemo`), 'function');
    await cdp.evaluate(`document.querySelector('#demo').click()`);
    await waitFor(cdp, 'local synthetic demo did not complete', `document.querySelector('#guidance')?.textContent.includes('"nib-synthetic-demo" are ready')`, 30000);
    await cdp.evaluate(`document.querySelector('#open').click()`);
    debug('opening workbench');
    await waitFor(cdp, 'packaged workbench did not open',
      `location.protocol === 'http:' && !!document.querySelector('nav a')`);
    assert.equal(await cdp.evaluate(`typeof window.nib?.pickFolder`), 'function');
    for (const title of ['Pipelines', 'Execution', 'Visualization', 'Settings']) {
      const id = title.toLowerCase();
      await cdp.evaluate(`document.querySelector('nav a[href="#${id}"]').click()`);
      await waitFor(cdp, `packaged ${title} page did not render`,
        `location.hash === '#${id}' && document.body.dataset.page === '${id}' && document.querySelector('#page-title')?.innerText === '${title}'`);
    }
    if (forecastRoot) await runRealForecast(cdp, forecastRoot);
    await cdp.evaluate('window.close()');
    debug('closing window');
    const result = await Promise.race([
      exit,
      delay(35000).then(() => { throw new Error('Packaged app did not exit after window.close().'); }),
    ]);
    exited = true;
    assert.equal(result.code, 0, `Packaged app exited with ${result.code || result.signal}. ${output}`);
    for (const port of [handlerPort, reviewPort, diagnosticsPort]) await assertPortClosed(port);
    console.log(`PASS ${process.platform}/${process.arch}: installed startup, retry, four pages, graceful close`);
  } finally {
    cdp?.close();
    if (!exited) {
      if (process.platform === 'win32') {
        child.kill('SIGTERM');
        await Promise.race([exit, delay(5000)]);
        if (!exited) child.kill('SIGKILL');
      } else {
        const signal = name => { try { process.kill(-child.pid, name); } catch {} };
        signal('SIGTERM');
        await Promise.race([exit, delay(5000)]);
        signal('SIGKILL');
      }
      child.stdout.destroy();
      child.stderr.destroy();
    }
    if (output && process.env.NIB_TEST_DEBUG) console.error(output);
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
    } catch (err) {
      // Windows can retain the temporary Electron profile briefly after a successful close.
      if (!['EPERM', 'EBUSY'].includes(err.code)) throw err;
      console.warn(`Temporary installed-app profile was retained: ${err.message}`);
    }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
