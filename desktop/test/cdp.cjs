'use strict';

const { setTimeout: delay } = require('node:timers/promises');

class CDP {
  constructor(url) {
    this.url = url;
    this.nextId = 1;
    this.pending = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.url);
    this.keepAlive = setInterval(() => {}, 1000);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', async event => {
      const raw = typeof event.data === 'string' ? event.data : await event.data.text();
      if (process.env.NIB_TEST_DEBUG) console.error(`[cdp] ${raw.slice(0, 300)}`);
      const message = JSON.parse(raw);
      if (!message.id) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out.`));
      }, 15000);
      this.pending.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
    });
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result.value;
  }

  close() {
    this.ws?.close();
    if (this.keepAlive) clearInterval(this.keepAlive);
  }
}

async function pageTarget(port, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json());
      const page = targets.find(target => target.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {}
    await delay(100);
  }
  throw new Error(`No Electron renderer appeared on debugging port ${port}.`);
}

async function waitFor(cdp, label, expression, timeout = 40000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await cdp.evaluate(expression)) return;
    await delay(100);
  }
  const body = await cdp.evaluate('document.body?.innerText?.slice(0, 1000) || ""');
  throw new Error(`${label}. Page: ${body}`);
}

module.exports = { CDP, pageTarget, waitFor };
