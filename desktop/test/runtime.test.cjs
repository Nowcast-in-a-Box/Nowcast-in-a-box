const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { prepareConfig, ensureHandler, isAllowedAppURL } = require('../src/runtime.cjs');

test('prepares writable state without changing the packaged template', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nib-desktop-'));
  const template = path.join(root, 'template.yaml');
  const resources = path.join(root, 'bundle', 'resources');
  const state = path.join(root, 'state');
  fs.writeFileSync(template, 'handler:\n  host: 127.0.0.1\n  port: 8765\nreview:\n  host: 127.0.0.1\n  port: 8766\ndiagnostics:\n  host: 127.0.0.1\n  port: 8767\npaths:\n  resources: .\n  artifacts: artifacts\n  runs: runs\n  orders: orders\n');
  const result = prepareConfig({ templatePath: template, stateDir: state, resourcesPath: resources });
  assert.equal(result.url, 'http://127.0.0.1:8765/');
  assert.ok(fs.statSync(path.join(state, 'runs')).isDirectory());
  assert.match(fs.readFileSync(result.configPath, 'utf8'), new RegExp(resources.replaceAll('\\', '\\\\')));
  assert.equal(fs.readFileSync(template, 'utf8').includes(resources), false);
  const saved = fs.readFileSync(result.configPath, 'utf8');
  prepareConfig({ templatePath: template, stateDir: state, resourcesPath: resources });
  assert.equal(fs.readFileSync(result.configPath, 'utf8'), saved);
});

test('rejects a non-loopback configured listener', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nib-desktop-'));
  const template = path.join(root, 'template.yaml');
  fs.writeFileSync(template, 'handler: {host: 0.0.0.0, port: 8765}\n');
  assert.throws(() => prepareConfig({ templatePath: template, stateDir: path.join(root, 'state'), resourcesPath: root }), /loopback/);
});

test('starts a missing handler and waits for a matching local instance', async () => {
  let checks = 0;
  let starts = 0;
  const status = { service: 'nib-handler', version: 'v0.0.13', handler_state: 'running', config_file: '/state/config.yaml' };
  const result = await ensureHandler({
    url: 'http://127.0.0.1:8765/', configPath: '/state/config.yaml', expectedVersion: 'v0.0.13',
    runStatus: async () => ++checks > 1,
    spawnStart: () => { starts++; },
    fetchStatus: async () => status,
    sleep: async () => {},
    attempts: 3
  });
  assert.equal(result, status);
  assert.equal(starts, 1);
});

test('refuses an unrelated handler already occupying the local address', async () => {
  await assert.rejects(ensureHandler({
    url: 'http://127.0.0.1:8765/', configPath: '/state/config.yaml', expectedVersion: 'v0.0.13',
    runStatus: async () => true,
    spawnStart: () => assert.fail('must not replace running handler'),
    fetchStatus: async () => ({ service: 'nib-handler', version: 'v0.0.13', handler_state: 'running', config_file: '/other/config.yaml' })
  }), /different configuration/);
});

test('surfaces a handler launch failure instead of waiting for a timeout', async () => {
  await assert.rejects(ensureHandler({
    url: 'http://127.0.0.1:8765/', configPath: '/state/config.yaml', expectedVersion: 'v0.0.13',
    runStatus: async () => false,
    spawnStart: async () => { throw new Error('binary missing'); },
    fetchStatus: async () => assert.fail('must not fetch'),
    sleep: async () => {}, attempts: 2
  }), /binary missing/);
});

test('allows only local Handler and result viewer URLs', () => {
  assert.equal(isAllowedAppURL('http://127.0.0.1:8765/v1/status', [8765, 8766]), true);
  assert.equal(isAllowedAppURL('http://127.0.0.1:8766/visualization', [8765, 8766]), true);
  assert.equal(isAllowedAppURL('http://evil.example/', [8765, 8766]), false);
  assert.equal(isAllowedAppURL('file:///etc/passwd', [8765, 8766]), false);
  assert.equal(isAllowedAppURL('http://127.0.0.1:8767/', [8765, 8766]), false);
  assert.equal(isAllowedAppURL('http://127.0.0.1:8765.evil.example/', [8765, 8766]), false);
});

test('refuses an older Desktop console even when Handler version and profile match', async () => {
  await assert.rejects(ensureHandler({
    url: 'http://127.0.0.1:8765/', configPath: '/state/config.yaml', expectedVersion: 'v0.0.13',
    expectedDesktopUI: '2.0.0-alpha.1',
    runStatus: async () => true,
    spawnStart: () => assert.fail('must not replace the running Handler'),
    fetchStatus: async () => ({ service: 'nib-handler', version: 'v0.0.13', handler_state: 'running', config_file: '/state/config.yaml' })
  }), /different Desktop console/);
});
