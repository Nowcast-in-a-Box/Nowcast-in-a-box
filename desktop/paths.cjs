const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function runtimePaths(app) {
  const root = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '..');
  const binary = path.join(root, 'bin', process.platform === 'win32' ? 'nib-handler.exe' : 'nib-handler');
  const demoRoot = app.isPackaged ? path.join(app.getPath('userData'), 'demo-data') : path.join(os.tmpdir(), 'nib-desktop-demo-data');
  if (process.env.NIB_CONFIG) return { binary, config: path.resolve(process.env.NIB_CONFIG), demoRoot };
  const template = path.join(root, 'config.yaml');
  if (!app.isPackaged) return { binary, config: template };

  const userDir = app.getPath('userData');
  fs.mkdirSync(userDir, { recursive: true });
  // AppImage mounts can change on each launch. Keep the config's resource path stable.
  const target = path.join(root, 'resources');
  const link = path.join(userDir, 'bundled-resources');
  try {
    if (path.normalize(fs.readlinkSync(link)) !== target) fs.unlinkSync(link);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (!fs.lstatSync(link, { throwIfNoEntry: false })) fs.symlinkSync(target, link, 'junction');

  const config = path.join(userDir, 'config.yaml');
  if (!fs.existsSync(config)) {
    const defaults = fs.readFileSync(template, 'utf8');
    const resourceLine = /^  resources: \.(?=\r?$)/m;
    if (!resourceLine.test(defaults)) throw new Error('Missing paths.resources default in packaged config.yaml');
    const orders = path.join(userDir, 'orders');
    fs.mkdirSync(orders, { recursive: true });
    const example = path.join(orders, 'cma-local.yaml');
    if (!fs.existsSync(example)) fs.copyFileSync(path.join(root, 'cma-local.yaml'), example, fs.constants.COPYFILE_EXCL);
    fs.writeFileSync(config, defaults.replace(resourceLine, '  resources: bundled-resources'), { flag: 'wx', mode: 0o600 });
  }
  return { binary, config, demoRoot };
}

module.exports = { runtimePaths };
