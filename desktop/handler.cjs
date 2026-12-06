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

async function getJSON(origin, path, timeout) {
  const response = await fetch(origin + path, { redirect: 'error', signal: AbortSignal.timeout(timeout) });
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
    this.ready = new Promise((resolve, reject) => {
      const lines = createInterface({ input: child.stdout });
      lines.on('line', line => {
        if (line.startsWith('console ')) {
          try { const origin = localOrigin(line.slice(8)); announced = true; resolve(origin); }
          catch (err) { reject(err); }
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
      if (!this.child) this.ready = null;
      return { handler: 'Disconnected', docker: 'Unknown', connected: false,
        guidance: `Check the Handler binary, local address and startup configuration, then choose Check again. ${err.message}` };
    }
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
