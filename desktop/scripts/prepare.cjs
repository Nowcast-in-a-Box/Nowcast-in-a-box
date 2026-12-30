const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const repo = path.resolve(__dirname, '../..');
const desktop = path.resolve(__dirname, '..');
const build = path.join(desktop, 'build');
const binary = path.join(build, 'bin', process.platform === 'win32' ? 'nib-handler.exe' : 'nib-handler');
const release = require('../package.json').version;
const version = `v${release}`;
const offline = process.env.NIB_OFFLINE === '1';
const pkg = 'github.com/Nowcast-in-a-Box/Nowcast-in-a-box/handler';
const flags = [`-X ${pkg}.Version=${version}`, `-X ${pkg}.desktopUI=${release}${offline ? '-offline' : ''}`];
const manifest = path.join(desktop, 'offline', 'Docker', 'images.txt');
const irene = offline && fs.readFileSync(manifest, 'utf8').match(/^ghcr\.io\/sinapse-inpe\/irene-nowcast:\S+ (sha256:[a-f0-9]{64}) amd64$/m)?.[1];
if (offline && !irene) throw new Error('Missing offline IRENE ID');
if (offline) flags.push(`-X ${pkg}.offlineReader=true`, `-X ${pkg}.offlineIreneID=${irene}`);
const resources = path.join(build, 'resources');
const include = (source) => !source.split(path.sep).some(part =>
  ['.DS_Store', '__pycache__', '.cache', '.pytest_cache', 'node_modules', 'dist', 'dist-embed', 'output'].includes(part) || part.endsWith('.pyc'));

fs.mkdirSync(path.dirname(binary), { recursive: true });
execFileSync('go', ['build', '-ldflags', flags.join(' '), '-o', binary, './handler/cmd/nib-handler'], { cwd: repo, stdio: 'inherit' });
fs.rmSync(resources, { recursive: true, force: true });
for (const folder of ['adapters', 'diagnostics', 'interfaces', 'utils']) {
  fs.cpSync(path.join(repo, folder), path.join(resources, folder), { recursive: true, filter: include });
}
require('./live-reader.cjs')(resources);
fs.copyFileSync(path.join(desktop,'src/arco_live.py'),path.join(resources,'arco_live.py'));
const marker = path.join(build, 'offline.flag');
if (offline) {
  const file = path.join(resources, 'adapters/dpc_sri_geotiff/irene/runtime.yaml');
  const raw = fs.readFileSync(file, 'utf8');
  const patched = raw.replace(/ghcr\.io\/sinapse-inpe\/irene-nowcast@sha256:[a-f0-9]{64}/, irene);
  if (patched === raw) throw new Error('Check IRENE runtime declaration');
  fs.writeFileSync(file, patched);
  fs.writeFileSync(marker, release);
} else fs.rmSync(marker, { force: true });
for (const folder of ['runtime', 'catalog', 'contracts']) {
  fs.cpSync(path.join(repo, 'atlas', folder), path.join(resources, 'atlas', folder), { recursive: true, filter: include });
}
const viewer = path.join(repo, 'diagnostics', 'visualization', 'viewer');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
if (!fs.existsSync(path.join(viewer, 'node_modules', 'vite', 'package.json'))) {
  execFileSync(npm, ['ci', '--no-audit', '--no-fund'], { cwd: viewer, stdio: 'inherit', shell: process.platform === 'win32' });
}
execFileSync(npm, ['run', 'build:embed'], { cwd: viewer, stdio: 'inherit', shell: process.platform === 'win32' });
fs.copyFileSync(path.join(viewer, 'dist-embed', 'visualization.js'), path.join(resources, 'desktop-map.js'));
fs.copyFileSync(path.join(repo, 'config.yaml'), path.join(build, 'config.yaml'));
console.log(`Prepared ${version} desktop resources for ${process.platform}/${process.arch}`);
