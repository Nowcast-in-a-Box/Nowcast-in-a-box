const fs = require('node:fs');
const path = require('node:path');

// Scope operational windows to packaged Desktop resources. The shared
// archive reader and its CLI keep the original full-window contract.
module.exports = function configureLiveReader(resources) {
  const dir = path.join(resources, 'adapters', 'cma_radar');
  const runtime = path.join(dir, 'runtime.yaml');
  const raw = fs.readFileSync(runtime, 'utf8');
  if (!raw.includes('nib-reader-cma-radar:local-v1')) throw new Error('Check CMA reader version before building Desktop');
  fs.writeFileSync(runtime, raw.replace('nib-reader-cma-radar:local-v1', 'nib-reader-cma-radar:desktop-live-v4'));
  fs.appendFileSync(path.join(dir, 'Dockerfile'), '\nENV NIB_CMA_LIVE=1\n');
};
