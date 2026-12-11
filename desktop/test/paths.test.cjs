'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runtimePaths } = require('../paths.cjs');

test('a packaged first launch seeds a writable config and preserves edited pipelines across upgrades', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'NiB desktop paths '));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const user = path.join(tmp, 'user data');
  const app = { isPackaged: true, getPath: () => user };
  const previousConfig = process.env.NIB_CONFIG;
  delete process.env.NIB_CONFIG;
  t.after(() => { if (previousConfig !== undefined) process.env.NIB_CONFIG = previousConfig; });
  const template = path.resolve(__dirname, '../../config.yaml');
  const example = path.resolve(__dirname, '../../docs/examples/order.example.yaml');
  const saved = path.join(user, 'orders', 'cma-local.yaml');
  for (const build of ['first', 'upgrade']) {
    const root = path.join(tmp, build);
    fs.mkdirSync(path.join(root, 'resources'), { recursive: true });
    fs.copyFileSync(template, path.join(root, 'config.yaml'));
    fs.copyFileSync(example, path.join(root, 'cma-local.yaml'));
    process.resourcesPath = root;
    const { binary, config } = runtimePaths(app);
    assert.equal(path.dirname(binary), path.join(root, 'bin'));
    assert.equal(path.dirname(config), user);
    assert.match(fs.readFileSync(config, 'utf8'), /resources: bundled-resources/);
    assert.equal(fs.realpathSync(path.join(user, 'bundled-resources')), fs.realpathSync(path.join(root, 'resources')));
    if (build === 'first') {
      assert.equal(fs.readFileSync(saved, 'utf8'), fs.readFileSync(example, 'utf8'));
      fs.writeFileSync(saved, 'edited locally');
    } else assert.equal(fs.readFileSync(saved, 'utf8'), 'edited locally');
  }
  delete process.resourcesPath;
});

test('an explicit packaged config still has a writable demo path', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'NiB desktop config '));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  process.resourcesPath = tmp;
  t.after(() => { delete process.resourcesPath; });
  const previousConfig = process.env.NIB_CONFIG;
  process.env.NIB_CONFIG = path.join(tmp, 'config.yaml');
  t.after(() => { if (previousConfig !== undefined) process.env.NIB_CONFIG = previousConfig; });
  const user = path.join(tmp, 'user data');
  const result = runtimePaths({ isPackaged: true, getPath: () => user });
  assert.equal(result.demoRoot, path.join(user, 'demo-data'));
});
