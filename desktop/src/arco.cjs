const fs = require('node:fs/promises');
const path = require('node:path');
const endpoint = 'https://api.arcodatahub.com/S3/opera-plus-it-vmi.zarr';
async function check(home, pasted, request = fetch) {
  const dir = path.join(home, '.nib');
  const file = path.join(dir, 'arcodatahub.json');
  let credentials;
  if (pasted !== undefined) {
    try {
      const url = new URL(pasted);
      const username = decodeURIComponent(url.username);
      const access_key = decodeURIComponent(url.password);
      if (url.origin + url.pathname.replace(/\/$/, '') !== endpoint || !username || !access_key || username.includes(':')) throw Error();
      credentials = {username, access_key};
    } catch { return 'Copy the complete opera-plus-it-vmi Access URL from My datasets.'; }
  } else {
    try { credentials = JSON.parse(await fs.readFile(file, 'utf8')); }
    catch { return 'No readable credentials. Import an Access URL first.'; }
  }
  if (!credentials?.username || !credentials.access_key) return 'Invalid credentials file.';
  try {
    const token = Buffer.from(credentials.username + ':' + credentials.access_key).toString('base64');
    const response = await request(endpoint + '/zarr.json', {
      headers: {Authorization: 'Basic ' + token}, redirect: 'error', signal: AbortSignal.timeout(20000)
    });
    if (!response.ok) return 'Access check failed (HTTP ' + response.status + '). Check the dataset subscription and access key.';
    const data = await response.json();
    if (data.zarr_format !== 3 || !data.consolidated_metadata?.metadata?.vmi) return 'Unexpected Zarr metadata. Credentials unchanged.';
  } catch { return 'Cannot read ArcoDataHub metadata. Check your connection and retry.'; }
  if (pasted !== undefined) {
    try {
      await fs.mkdir(dir, {recursive:true,mode:0o700});
      const temp = file + '.' + require('node:crypto').randomUUID();
      await fs.writeFile(temp, JSON.stringify(credentials), {mode:0o600,flag:'wx'});
      await fs.rename(temp,file);
    } catch { return 'Access verified, but credentials could not be saved.'; }
  }
  return 'Dataset metadata verified. Credentials saved locally.';
}
module.exports = {check};
