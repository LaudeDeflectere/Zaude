// Voice Space playback proxies: the timeline player cannot run the ffmpeg Voice Space graph in real
// time, so each clip with Voice Space enabled gets a processed copy of exactly its source range,
// rendered with the SAME renderVoiceSpace() the export uses (what you hear = what you export).
// Proxies are cached on disk by (file identity, range, normalized params); identical requests are
// coalesced and at most MAX_PARALLEL ffmpeg jobs run at once, newest request first.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const voiceSpace = require('./voice-space.cjs');

const MAX_PARALLEL = 2;
const MAX_CACHE_FILES = 600;

function proxyKey({ filePath, srcIn, dur, params }) {
  const st = fs.statSync(filePath);
  const norm = voiceSpace.normalizeParams(params || {});
  const id = JSON.stringify([path.resolve(filePath), st.size, Math.round(st.mtimeMs), +(+srcIn || 0).toFixed(3), +(+dur || 0).toFixed(3), norm]);
  return crypto.createHash('sha1').update(id).digest('hex').slice(0, 20);
}

function createProxyCache(cacheDir, { render = voiceSpace.renderVoiceSpace } = {}) {
  const inflight = new Map(); // key -> Promise
  const queue = []; // { key, run, resolve }
  let running = 0;

  function pump() {
    while (running < MAX_PARALLEL && queue.length) {
      const job = queue.pop(); // LIFO: the clip under the playhead was requested last
      running += 1;
      job.run().then(job.resolve, (e) => job.resolve({ ok: false, error: e.message || String(e) }))
        .finally(() => { running -= 1; pump(); });
    }
  }

  function prune() {
    let files;
    try { files = fs.readdirSync(cacheDir).filter((f) => f.endsWith('.wav')); } catch { return; }
    if (files.length <= MAX_CACHE_FILES) return;
    const withTime = files.map((f) => {
      const p = path.join(cacheDir, f);
      try { return { p, t: fs.statSync(p).mtimeMs }; } catch { return { p, t: 0 }; }
    }).sort((a, b) => a.t - b.t);
    for (const { p } of withTime.slice(0, files.length - MAX_CACHE_FILES)) { try { fs.unlinkSync(p); } catch { /* ignore */ } }
  }

  // Resolves { ok, path, key, cached } — never rejects.
  function get({ filePath, srcIn = 0, dur, params }) {
    let key;
    try {
      if (!filePath || !fs.existsSync(filePath)) return Promise.resolve({ ok: false, error: 'Clip media not found.' });
      if (!(dur > 0)) return Promise.resolve({ ok: false, error: 'Clip has no duration.' });
      key = proxyKey({ filePath, srcIn, dur, params });
    } catch (e) {
      return Promise.resolve({ ok: false, error: e.message });
    }
    const out = path.join(cacheDir, `${key}.wav`);
    if (fs.existsSync(out) && fs.statSync(out).size > 44) {
      try { const now = new Date(); fs.utimesSync(out, now, now); } catch { /* ignore */ }
      return Promise.resolve({ ok: true, path: out, key, cached: true });
    }
    if (inflight.has(key)) return inflight.get(key);
    const p = new Promise((resolve) => {
      queue.push({
        key,
        resolve,
        run: async () => {
          fs.mkdirSync(cacheDir, { recursive: true });
          const tmp = `${out}.${process.pid}.tmp.wav`;
          const res = await render({ input: filePath, output: tmp, params, startSec: Math.max(0, +srcIn || 0), durationSec: dur });
          if (!res || !res.ok) { try { fs.unlinkSync(tmp); } catch { /* ignore */ } return { ok: false, error: (res && res.error) || 'render failed', key }; }
          fs.renameSync(tmp, out);
          prune();
          return { ok: true, path: out, key, cached: false };
        },
      });
      pump();
    }).finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }

  return { get, stats: () => ({ running, queued: queue.length, inflight: inflight.size }) };
}

module.exports = { createProxyCache, proxyKey };
