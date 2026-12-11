const fs = require('node:fs');
const path = require('node:path');
const YAML = require('yaml');

function localPort(value) {
  return Number.isInteger(value) && value > 0 && value <= 65535;
}

function prepareConfig({ templatePath, stateDir, resourcesPath }) {
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const configPath = path.join(stateDir, 'config.yaml');
  const source = fs.existsSync(configPath) ? configPath : templatePath;
  const config = YAML.parse(fs.readFileSync(source, 'utf8')) || {};
  for (const section of ['handler', 'review', 'diagnostics']) {
    const address = config[section];
    if (!address || address.host !== '127.0.0.1' || !localPort(address.port)) {
      throw new Error(`${section} must use a valid 127.0.0.1 loopback port`);
    }
  }
  const ports = [config.handler.port, config.review.port, config.diagnostics.port];
  if (new Set(ports).size !== ports.length) throw new Error('Handler, review, and diagnostics ports must be distinct');
  config.paths ||= {};
  for (const name of ['artifacts', 'runs', 'orders']) {
    const destination = path.join(stateDir, name);
    fs.mkdirSync(destination, { recursive: true, mode: 0o700 });
    config.paths[name] = destination;
  }
  config.paths.resources = path.resolve(resourcesPath);
  const temporary = `${configPath}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, YAML.stringify(config), { mode: 0o600 });
  fs.renameSync(temporary, configPath);
  return { configPath, url: `http://127.0.0.1:${config.handler.port}/`, ports: { handler: config.handler.port, review: config.review.port } };
}

function isAllowedAppURL(value, ports) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' &&
      url.username === '' && url.password === '' && ports.includes(Number(url.port));
  } catch {
    return false;
  }
}

async function ensureHandler({ url, configPath, expectedVersion, expectedDesktopUI, runStatus, spawnStart, fetchStatus, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), attempts = 40 }) {
  let running = await runStatus();
  if (!running) await spawnStart();
  let lastError;
  for (let index = 0; index < attempts; index++) {
    if (!running) running = await runStatus();
    if (running) {
      try {
        const status = await fetchStatus(url);
        if (status.service !== 'nib-handler' || status.version !== expectedVersion || status.handler_state !== 'running') {
          throw new Error('A different Handler version or service is running');
        }
        if (path.resolve(status.config_file) !== path.resolve(configPath)) {
          throw new Error('A Handler with a different configuration is already running');
        }
        if (expectedDesktopUI && status.desktop_ui !== expectedDesktopUI) {
          throw new Error('A different Desktop console build is running');
        }
        return status;
      } catch (error) {
        lastError = error;
        if (/different Handler|different configuration|different Desktop console/.test(error.message)) throw error;
      }
    }
    if (index < attempts - 1) await sleep(500);
  }
  throw new Error(`Handler did not become ready${lastError ? `: ${lastError.message}` : ''}`);
}

module.exports = { prepareConfig, ensureHandler, isAllowedAppURL };
