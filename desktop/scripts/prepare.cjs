const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const repo = path.resolve(__dirname, '../..');
const desktop = path.resolve(__dirname, '..');
const build = path.join(desktop, 'build');
const binary = path.join(build, 'bin', process.platform === 'win32' ? 'nib-handler.exe' : 'nib-handler');
const version = `v${require('../package.json').version}`;
const resources = path.join(build, 'resources');
const include = (source) => !source.split(path.sep).some(part =>
  ['.DS_Store', '__pycache__', '.pytest_cache', 'node_modules', 'dist', 'dist-embed', 'output'].includes(part) || part.endsWith('.pyc'));

fs.mkdirSync(path.dirname(binary), { recursive: true });
execFileSync('go', ['build', '-ldflags', `-X github.com/Nowcast-in-a-Box/Nowcast-in-a-box/handler.Version=${version}`, '-o', binary, './handler/cmd/nib-handler'], { cwd: repo, stdio: 'inherit' });
fs.rmSync(resources, { recursive: true, force: true });
for (const folder of ['adapters', 'diagnostics', 'interfaces', 'utils']) {
  fs.cpSync(path.join(repo, folder), path.join(resources, folder), { recursive: true, filter: include });
}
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
