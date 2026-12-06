'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { HandlerConnection, identify, checkDocker, localOrigin } = require('../handler.cjs');

test('only plain loopback origins can be opened', () => {
  for (const url of ['https://localhost', 'http://localhost/x', 'http://example.com', 'http://user@localhost', 'file:///']) {
    assert.throws(() => localOrigin(url));
  }
  assert.equal(localOrigin('http://[::1]:8765/'), 'http://[::1]:8765');
  assert.equal(localOrigin('http://127.0.0.2:8765/'), 'http://127.0.0.2:8765');
  assert.throws(() => localOrigin('http://127.example.org:8765/'));
});

test('identity stays connected when Docker fails and recovers on recheck', async t => {
  let docker = { ok: false };
  let service = 'nib-handler';
  const server = http.createServer((req, res) => {
    const identity = { service, protocol: 1, state: 'running', instance_id: 'first', url: origin, review_url: origin };
    res.end(JSON.stringify(req.url === '/v1/identity' ? identity : { instance_id: 'first', docker }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const id = await identify(origin);
  assert.equal((await checkDocker(id)).docker, 'Unavailable');
  docker = { ok: true };
  assert.equal((await checkDocker(id)).docker, 'Ready');
  docker = null;
  const unknown = await checkDocker(id);
  assert.equal(unknown.connected, true);
  assert.equal(unknown.docker, 'Unknown');
  service = 'other';
  await assert.rejects(identify(origin), /not a compatible/);
});

test('missing binary leaves the startup panel retryable', async () => {
  const runtime = new HandlerConnection(() => ({ binary: '/missing-nib-binary', config: 'unused' }));
  const result = await runtime.check();
  assert.equal(result.connected, false);
  assert.equal(result.docker, 'Unknown');
  assert.match(result.guidance, /Check again/);
});
