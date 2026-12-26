// The job queue on tranklena may be switched off while ComfyUI itself runs. Then a render goes straight to ComfyUI,
// with a place on the shared graphics card from tranklena's resource broker, instead of waiting for the queue forever.
'use strict';
const { execFile } = require('node:child_process');

const tranklena = require('./on-tranklena.cjs');

const JOB = 'zaude-direct';
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });

function sshBroker(words) {
  return new Promise((resolve) => {
    const local = tranklena.here();
    const program = local ? tranklena.VOICE_PYTHON : 'ssh';
    const args = local ? ['broker.py', ...words.split(' ')] : ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', 'tranklena', `cd ${tranklena.BROKER}; python broker.py ${words}`];
    execFile(program, args, { timeout: 40000, windowsHide: true, ...(local ? { cwd: tranklena.BROKER } : {}) }, (err, out) => {
      try { resolve(JSON.parse(String(out).slice(String(out).indexOf('{')))); } catch { resolve({ error: err ? err.message : 'no answer' }); }
    });
  });
}

// Several tries: right after the start Zaude itself can be too busy to notice an answer in time.
async function answers(url, tries = 1) {
  for (let i = 0; i < tries; i += 1) {
    try { if ((await fetch(url, { signal: AbortSignal.timeout(4000) })).ok) return true; } catch { /* next try */ }
    if (i < tries - 1) await pause(700);
  }
  return false;
}

// ComfyUI keeps its models on the card after a picture. When it has nothing to do, it may put them away.
async function putModelsAway(comfyUrl) {
  try {
    const q = await (await fetch(`${comfyUrl}/queue`, { signal: AbortSignal.timeout(5000) })).json();
    if (q.queue_running.length || q.queue_pending.length) return;
    await fetch(`${comfyUrl}/free`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(5000) });
    await pause(3000);
  } catch { /* the broker decides */ }
}

// Same shape as every other render job: { promise, cancel }
function route({ runnerUrls, comfyUrl, viaRunner, direct, onEvent = () => {}, broker = sshBroker, alive = answers, free = putModelsAway, askAgainMs = 5000, beatMs = 60000 }) {
  let inner = null; let cancelled = false;
  const promise = (async () => {
    const online = (await Promise.all(runnerUrls.map((u) => alive(`${u}/health`)))).some(Boolean);
    if (cancelled) return { ok: false, cancelled: true, error: 'Cancelled' };
    if (online || !(await alive(`${comfyUrl}/queue`, 4))) { inner = viaRunner(); return inner.promise; }
    let lease = null; let beat = null;
    try {
      onEvent({ type: 'progress', label: 'Asking for the graphics card…' });
      while (!lease && !cancelled) {
        const a = await broker(`request --agent SAUDE --job ${JOB} --vram 20000 --priority 20 --minutes 20 --no-wait`);
        if (a.decision === 'granted') lease = a.lease.lease_id;
        else if (a.error) return { ok: false, error: `The graphics card on tranklena did not answer: ${a.error}` };
        else {
          if (a.reason === 'insufficient_vram' && a.capacity && !a.capacity.active_leases) await free(comfyUrl); // nobody renders, only old models lie there
          onEvent({ type: 'progress', label: 'Another job is on the graphics card, waiting…' }); if (!cancelled) await pause(askAgainMs);
        }
      }
      if (cancelled) return { ok: false, cancelled: true, error: 'Cancelled' };
      beat = setInterval(() => broker(`heartbeat --lease ${lease} --agent SAUDE --extend-minutes 20`), beatMs);
      inner = direct();
      return await inner.promise;
    } finally {
      clearInterval(beat);
      if (lease) await free(comfyUrl);
      if (lease) await broker(`release --lease ${lease} --agent SAUDE`);
    }
  })();
  return { promise, cancel() { cancelled = true; if (inner && inner.cancel) inner.cancel(); } };
}

module.exports = { route };
