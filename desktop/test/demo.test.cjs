'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { HandlerConnection } = require('../handler.cjs');
const { createSyntheticDemo, demoOrder } = require('../demo.cjs');

test('synthetic demo is a complete 26-frame CREF window', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nib-demo-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataRoot = createSyntheticDemo(root);
  const files = fs.readdirSync(path.join(dataRoot, '20260730', 'CREF'));
  assert.equal(files.length, 26);
  assert.match(files[0], /_20260730_212400\.bin$/);
  assert.ok(files.some(file => /_20260730_235400\.bin$/.test(file)));
  const frame = fs.readFileSync(path.join(dataRoot, '20260730', 'CREF', files[0]));
  assert.equal(frame.length, 256 + 512 * 512 * 2);
  assert.equal(frame.readInt32LE(148), 512);
  assert.equal(frame.readInt32LE(152), 512);
  assert.equal(frame.readInt16LE(166), 0);
  assert.equal(demoOrder().models[0], 'pysteps_lk');
});

test('desktop API calls use the private token and save the demo order', async t => {
  let saved;
  const server = http.createServer((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer private-token');
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      if (req.url === '/v1/settings' && req.method === 'PATCH') {
        assert.ok(JSON.parse(body).data_root.endsWith(path.join('cma_radar')));
        res.end('{}');
      } else if (req.url === '/v1/orders/nib-synthetic-demo') {
        res.writeHead(404).end();
      } else if (req.url === '/v1/orders' && req.method === 'POST') {
        saved = JSON.parse(body).order;
        res.end('{}');
      } else {
        res.writeHead(500).end();
      }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const runtime = new HandlerConnection(() => ({}));
  runtime.identity = { origin: 'http://127.0.0.1:' + server.address().port };
  runtime.token = 'private-token';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nib-demo-api-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = await runtime.setupDemo(root);
  assert.equal(result.orderId, 'nib-synthetic-demo');
  assert.equal(saved.sample_starts[0], '2026-07-30T21:24:00Z');
});
