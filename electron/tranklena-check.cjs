// Read-only connectivity diagnostics. Never acquire a lease or start a service.
const { spawn } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');

function remoteProbe() {
  return new Promise(resolve => {
    const endpoint = process.env.MANNIMMATE_BROKER_COMFY_URL ?? 'http://127.0.0.1:8190';
    if (!/^http:\/\/127\.0\.0\.1:(?:[1-9][0-9]{0,4})$/.test(endpoint) || Number(endpoint.split(':').pop()) > 65535) {
      return resolve({ssh:{ok:null,detail:'Not checked: invalid remote broker Comfy URL.'}, broker:{ok:false,detail:'Invalid MANNIMMATE_BROKER_COMFY_URL; use http://127.0.0.1:<port>.'}});
    }
    const script = `$ErrorActionPreference='Stop'; Write-Output 'ZAUDE_SSH_OK'; try { $r=Invoke-WebRequest -UseBasicParsing -TimeoutSec 4 -Uri '${endpoint}/system_stats'; Write-Output ('ZAUDE_HTTP_STATUS:' + [int]$r.StatusCode) } catch { Write-Output 'ZAUDE_HTTP_FAILED' }`;
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const args = ['-i', path.join(os.homedir(), '.ssh/id_ed25519_tranklena'), '-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','ConnectTimeout=5','witzp@tranklena','powershell.exe','-NoProfile','-NonInteractive','-EncodedCommand',encoded];
    let out = '', done = false;
    let child;
    const finish = result => { if (!done) { done = true; clearTimeout(timer); resolve(result); } };
    try { child = spawn('ssh', args, { stdio:['ignore','pipe','ignore'] }); }
    catch { return resolve({ssh:{ok:false,detail:'Cannot start SSH; check installation.'},broker:{ok:null,detail:'Not checked: SSH unavailable.'}}); }
    const timer = setTimeout(() => { child.kill(); const reached = out.includes('ZAUDE_SSH_OK'); finish({ssh:{ok:reached ? true : null,detail:reached ? 'Connected' : 'Timed out; check Tranklena and SSH access.'},broker:{ok:null,detail:reached ? 'Remote HTTP check timed out; check ComfyUI.' : 'Not checked: SSH timed out.'}}); }, 10000);
    child.stdout.on('data', chunk => { out = (out + chunk).slice(-4096); });
    child.on('error', () => finish({ssh:{ok:false,detail:'SSH could not start; check installation.'},broker:{ok:null,detail:'Not checked: SSH unavailable.'}}));
    child.on('close', () => {
      const ssh = out.includes('ZAUDE_SSH_OK');
      const http = out.includes('ZAUDE_HTTP_STATUS:200');
      finish({ssh:{ok:ssh,detail:ssh?'Connected':'SSH failed; check host, key and network.'},broker:{ok:ssh ? http : null,detail:!ssh?'Not checked: SSH failed.':http?`${endpoint}/system_stats answered`:`${endpoint}/system_stats did not answer; check remote ComfyUI and broker URL.`}});
    });
  });
}
async function tunnelProbe() {
  const url = process.env.ZAUDE_COMFY_URL || require('./comfy-live.cjs').comfyBaseUrl();
  try {
    const response = await fetch(new URL('/system_stats', url), {signal:AbortSignal.timeout(5000), redirect:'error'});
    return {ok:response.ok,detail:response.ok?`${url} answered`:`${url} returned HTTP ${response.status}; check tunnel and ComfyUI.`};
  } catch { return {ok:false,detail:`${url} unreachable; check tunnel and ComfyUI.`}; }
}
async function checkConnection(probes = {}) {
  const remotePromise = probes.ssh && probes.broker ? Promise.all([probes.ssh(), probes.broker()]).then(([ssh,broker])=>({ssh,broker})) : remoteProbe();
  const [remote,tunnel] = await Promise.all([remotePromise, (probes.tunnel || tunnelProbe)()]);
  return {...remote,tunnel,notice:'GPU availability, broker controls, queue and render readiness are not checked.'};
}
module.exports = {checkConnection};
