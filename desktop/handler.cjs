'use strict';

const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

function localOrigin(value) {
  const url = new URL(value);
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' ||
    (require('node:net').isIPv4(url.hostname) && url.hostname.startsWith('127.'));
  if (url.protocol !== 'http:' || !loopback ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('The Handler returned an invalid local address.');
  }
  return url.origin;
}

async function getJSON(origin, path, timeout, token) {
  const response = await fetch(origin + path, { redirect: 'error', signal: AbortSignal.timeout(timeout),
    headers: token ? { Authorization: 'Bearer ' + token } : {} });
  if (!response.ok) throw new Error(`Handler returned HTTP ${response.status}.`);
  return response.json();
}

async function identify(origin) {
  const id = await getJSON(origin, '/v1/identity', 2500);
  if (id.service !== 'nib-handler' || id.protocol !== 1 || id.state !== 'running' ||
      !id.instance_id || localOrigin(id.url) !== origin) {
    throw new Error('The service at the configured address is not a compatible running NiB Handler.');
  }
  return { id: id.instance_id, origin, review: localOrigin(id.review_url) };
}

async function checkDocker(identity) {
  const base = { handler: 'Connected', docker: 'Unknown', connected: true };
  try {
    const status = await getJSON(identity.origin, '/v1/status', 12000);
    if (status.instance_id !== identity.id || typeof status.docker?.ok !== 'boolean') {
      throw new Error('Status unavailable');
    }
    if (status.docker.ok) return { ...base, docker: 'Ready', guidance: 'You can open the workbench.' };
    return { ...base, docker: 'Unavailable', guidance: 'Start Docker Desktop or the Docker service, then choose Check again. If Docker is already running, check the configured Docker context. You can still edit pipelines.' };
  } catch {
    return { ...base, guidance: 'The Handler answered, but its Docker check did not finish. Choose Check again.' };
  }
}

class HandlerConnection {
  constructor(paths) { this.paths = paths; }

  launch() {
    if (this.ready) return this.ready;
    const { binary, config } = this.paths();
    // Finder launches without the shell PATH where Docker Desktop installs its CLI.
    const env = { ...process.env };
    if (process.platform === 'darwin') {
      env.PATH = [env.PATH, '/usr/local/bin', '/opt/homebrew/bin', '/Applications/Docker.app/Contents/Resources/bin'].filter(Boolean).join(':');
    }
    const child = spawn(binary, ['desktop', '-config', config], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    // A child that attached to an existing Handler exits immediately after readiness.
    child.stdin.on('error', () => {});
    let diagnostic = '';
    child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-1500); });
    let announced = false;
    let token = '';
    this.ready = new Promise((resolve, reject) => {
      const lines = createInterface({ input: child.stdout });
      lines.on('line', line => {
        if (line.startsWith('token ')) {
          token = line.slice(6).trim();
          if (!token || /\s/.test(token)) reject(new Error('The Handler returned an invalid control token.'));
        } else if (line.startsWith('console ')) {
          try {
            const origin = localOrigin(line.slice(8));
            if (!token) throw new Error('The Handler did not provide its private control session.');
            this.identity = { origin };
            this.token = token;
            announced = true;
            resolve(origin);
          } catch (err) { reject(err); }
        } else if (line.startsWith('busy ')) {
          this.finishClose?.(new Error(line.slice(5)));
        }
      });
      child.once('error', reject);
      child.once('close', () => {
        if (this.child === child) {
          this.child = null;
          this.ready = null;
          this.finishClose?.();
        }
        if (!announced) reject(new Error(diagnostic.trim() || 'Handler exited before it was ready.'));
      });
    });
    return this.ready;
  }

  async check() {
    try {
      const origin = await bounded(this.launch(), 22000, 'Handler startup is taking longer than expected.');
      this.identity = await identify(origin);
      return await checkDocker(this.identity);
    } catch (err) {
      this.identity = null;
      this.token = '';
      if (!this.child) this.ready = null;
      return { handler: 'Disconnected', docker: 'Unknown', connected: false,
        guidance: `Check the Handler binary, local address and startup configuration, then choose Check again. ${err.message}` };
    }
  }
  async api(path, options = {}, timeout = 30000) {
    if (!this.identity || !this.token) throw new Error('Check the Handler connection first.');
    const response = await fetch(this.identity.origin + path, {
      method: options.method || 'GET', redirect: 'error', signal: AbortSignal.timeout(timeout),
      headers: { Authorization: 'Bearer ' + this.token, ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    if (!response.ok) throw new Error(`Handler returned HTTP ${response.status}.`);
    return response.status === 204 ? null : response.json();
  }

  async doctor() {
    const status = await this.check();
    if (!status.connected) return { ...status, checks: [], resources: null };
    const [settings, resources] = await Promise.all([
      this.api('/v1/settings'),
      this.api('/v1/resources?data_id=cma_radar&refresh=true', {}, 20000),
    ]);
    const root = settings.data_roots?.cma_radar || '';
    let data = { status: root ? 'Unknown' : 'Missing', message: root ? 'Sample discovery requires the CMA reader image.' : 'Choose a CMA radar folder or create the local synthetic demo.' };
    if (root) {
      try {
        const samples = await this.api('/v1/datasets/cma_radar/samples?limit=1', {}, 20000);
        const count = samples.total ?? samples.samples?.length;
        data = { status: count ? 'Ready' : 'Missing', message: count ? `${count} sample window(s) available.` : 'No complete 26-frame sample windows found.' };
      } catch (err) { data.message = err.message; }
    }
    return { ...status, data: { root, ...data }, settings, resources,
      checks: [
        { name: 'CMA data', status: data.status, message: `${root || 'No folder selected'}${data.message ? '. ' + data.message : ''}` },
      ] };
  }

  async prepareResources() {
    return this.api('/v1/resources/prepare', { method: 'POST', body: { data_id: 'cma_radar', models: ['pysteps_lk'] } });
  }

  async setupDemo(root) {
    const { createSyntheticDemo, demoOrder } = require('./demo.cjs');
    const dataRoot = createSyntheticDemo(root);
    await this.api('/v1/settings', { method: 'PATCH', body: { data_id: 'cma_radar', data_root: dataRoot } });
    const order = demoOrder();
    let path = '/v1/orders', method = 'POST';
    try {
      const existing = await this.api('/v1/orders/' + order.order_id);
      path += '/' + order.order_id;
      method = 'PATCH';
      order.revision = existing.revision;
    } catch (err) {
      if (!err.message.includes('HTTP 404')) throw err;
    }
    await this.api(path, { method, body: { order } });
    return { dataRoot, orderId: order.order_id };
  }

  async close() {
    const child = this.child;
    if (!child) return;
    const response = new Promise((resolve, reject) => {
      this.finishClose = err => err ? reject(err) : resolve();
      child.stdin.write('close\n');
    });
    try { await bounded(response, 30000, 'The Handler is still closing. Try again when its current work finishes.'); }
    finally { this.finishClose = null; }
  }
}

async function bounded(promise, ms, message) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    })]);
  } finally { clearTimeout(timer); }
}

module.exports = { HandlerConnection, identify, localOrigin, checkDocker };
