// Printer-Style GPU Waitlist & Auto-Idle Spooler for Zaude (Tranklena RTX 3090).
// - Accepts render jobs from agents/UI at any time without requiring manual GPU leasing.
// - Monitors GPU utilization on Tranklena: when GPU is idle (< idleUtilPct) for idleMinutes
//   (default 10 min) and user has not claimed the GPU, automatically drains the waitlist.
// - When the user takes over the GPU (manual claim or detected external GPU load), immediately
//   cancels the in-flight shot and re-queues it at the FRONT of the waitlist (status: paused_preempted)
//   so it resumes automatically next time the GPU is idle — preserving latent continuation chains.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const DEFAULT_SPOOL_FILE = path.join(os.homedir(), '.config', 'zaude', 'gpu-spooler.json');

function createGpuSpooler({
  spoolFile = DEFAULT_SPOOL_FILE,
  idleMinutes = 10,
  idleUtilPct = 5,
  pollIntervalMs = 30_000,
  probeGpu = null,          // async () => { ok, utilPct, vramUsedMb, vramTotalMb, externalBusy }
  executeJob = null,        // (job) => { promise, cancel }
  onEvent = () => {},
} = {}) {
  const state = {
    version: 1,
    mode: 'auto_idle',       // auto_idle | paused | user_active
    idleMinutes: Math.max(0, Number(idleMinutes) || 10),
    idleUtilPct: Math.max(1, Number(idleUtilPct) || 5),
    userClaimed: false,
    idleSinceMs: null,
    lastGpuSample: null,
    activeJobId: null,
    lastCompletedByStory: {}, // storyKey -> { shotNumber, jobId, latent, path }
    jobs: [],                 // ordered waitlist + history
  };

  let activeHandle = null;   // { id, cancel }
  let timer = null;
  let pumping = false;

  function persist() {
    try {
      fs.mkdirSync(path.dirname(spoolFile), { recursive: true });
      const snapshot = {
        version: state.version,
        mode: state.mode,
        idleMinutes: state.idleMinutes,
        idleUtilPct: state.idleUtilPct,
        userClaimed: state.userClaimed,
        lastCompletedByStory: state.lastCompletedByStory,
        // Keep active/queued/paused jobs + last 60 finished jobs
        // Never drop active/queued jobs when capping history size: preserve all non-terminal jobs plus the newest 200 finished jobs.
        jobs: (() => {
          const active = state.jobs.filter((j) => !['completed', 'failed', 'cancelled'].includes(j.status));
          const finished = state.jobs.filter((j) => ['completed', 'failed', 'cancelled'].includes(j.status)).slice(-200);
          return [...finished, ...active];
        })(),
        updatedAt: new Date().toISOString(),
      };
      fs.writeFileSync(spoolFile, JSON.stringify(snapshot, null, 2), 'utf8');
    } catch { /* non-fatal */ }
  }

  function load() {
    try {
      if (!fs.existsSync(spoolFile)) return;
      const saved = JSON.parse(fs.readFileSync(spoolFile, 'utf8'));
      if (!saved || typeof saved !== 'object') return;
      if (Number.isFinite(Number(saved.idleMinutes))) state.idleMinutes = Math.max(0, Number(saved.idleMinutes));
      if (Number.isFinite(Number(saved.idleUtilPct))) state.idleUtilPct = Math.max(1, Number(saved.idleUtilPct));
      state.userClaimed = Boolean(saved.userClaimed);
      state.mode = saved.mode || (state.userClaimed ? 'user_active' : 'auto_idle');
      state.lastCompletedByStory = saved.lastCompletedByStory || {};
      if (Array.isArray(saved.jobs)) {
        // Any job that was 'running' when the app closed becomes 'paused_preempted' so it resumes cleanly
        state.jobs = saved.jobs.map((j) => (j.status === 'running' ? { ...j, status: 'paused_preempted', note: 'Interrupted by restart; queued to resume' } : j));
      }
    } catch { /* start fresh */ }
  }

  function emit(type, extra = {}) {
    onEvent({ type, ...extra, status: getStatus() });
  }

  function pendingJobs() {
    return state.jobs.filter((j) => j.status === 'paused_preempted' || j.status === 'queued');
  }

  function isGpuReadyToRun(nowMs = Date.now()) {
    if (state.userClaimed || state.mode === 'paused' || state.mode === 'user_active') return false;
    if (state.idleMinutes === 0) return true;
    if (!state.idleSinceMs) return false;
    return (nowMs - state.idleSinceMs) >= state.idleMinutes * 60_000;
  }

  function recordGpuSample(sample, nowMs = Date.now()) {
    state.lastGpuSample = { ...sample, sampledAt: new Date(nowMs).toISOString() };
    const util = Number(sample?.utilPct ?? 100);
    const externalBusy = Boolean(sample?.externalBusy);
    const isIdle = Boolean(sample?.ok) && !externalBusy && util < state.idleUtilPct;

    if (externalBusy && activeHandle) {
      // User started a heavy GPU workload externally -> preempt cleanly!
      preemptActive('External GPU workload detected; paused shot and moved to front of waitlist');
      state.idleSinceMs = null;
      return;
    }

    if (isIdle && !state.userClaimed) {
      if (!state.idleSinceMs) state.idleSinceMs = nowMs;
    } else if (!activeHandle) {
      state.idleSinceMs = null;
    }
  }

  function enqueue(request, { storyKey = '', shotNumber = null, front = false } = {}) {
    const job = {
      id: `sp_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
      createdAt: new Date().toISOString(),
      status: 'queued',
      storyKey: String(storyKey || ''),
      shotNumber: Number.isSafeInteger(shotNumber) ? shotNumber : null,
      attempts: 0,
      request: { ...(request || {}) },
      result: null,
      note: state.userClaimed ? 'Waitlisted (user is currently using GPU)' : 'Waitlisted',
    };
    if (front) state.jobs.unshift(job);
    else state.jobs.push(job);
    persist();
    emit('enqueued', { job });
    // If GPU is already ready, start immediately; otherwise probe immediately if we have no idle timestamp yet
    if (isGpuReadyToRun()) pump();
    else if (!state.idleSinceMs && !state.userClaimed && state.mode === 'auto_idle' && typeof probeGpu === 'function') {
      pollOnce().catch(() => {});
    }
    return {
      ok: true,
      jobId: job.id,
      status: job.status,
      waitlistPosition: pendingJobs().findIndex((j) => j.id === job.id) + 1,
      gpuMode: state.mode,
      message: state.userClaimed
        ? 'GPU is currently claimed by user; job added to waitlist and will run automatically when GPU is free.'
        : (isGpuReadyToRun()
          ? 'Job queued and starting on GPU.'
          : `Job added to GPU waitlist (will auto-start once GPU is idle for ${state.idleMinutes} min).`),
    };
  }

  function preemptActive(reason = 'Preempted by user GPU takeover; will resume next time GPU is free') {
    if (!activeHandle) return false;
    const job = state.jobs.find((j) => j.id === activeHandle.id);
    try { activeHandle.cancel(); } catch { /* ignore */ }
    activeHandle = null;
    state.activeJobId = null;
    if (job) {
      job.status = 'paused_preempted';
      job.note = reason;
      // Move to the very front of the waitlist so it resumes first
      state.jobs = [job, ...state.jobs.filter((j) => j.id !== job.id)];
    }
    persist();
    emit('preempted', { jobId: job ? job.id : null, reason });
    return true;
  }

  function claimGpuForUser(reason = 'User claimed GPU') {
    state.userClaimed = true;
    state.mode = 'user_active';
    state.idleSinceMs = null;
    const preempted = preemptActive(`${reason} — cancelled active shot and queued to resume next`);
    persist();
    emit('user_claimed', { preempted });
    return { ok: true, mode: state.mode, preempted, waitlistCount: pendingJobs().length };
  }

  function releaseGpuFromUser({ startImmediately = false, nowMs = Date.now() } = {}) {
    state.userClaimed = false;
    state.mode = 'auto_idle';
    state.idleSinceMs = startImmediately ? (nowMs - state.idleMinutes * 60_000) : null;
    persist();
    emit('user_released', { startImmediately });
    if (startImmediately) pump();
    return { ok: true, mode: state.mode, waitlistCount: pendingJobs().length };
  }

  function pause() {
    state.mode = 'paused';
    const preempted = preemptActive('Spooler paused; active shot queued to resume');
    persist();
    emit('paused', { preempted });
    return { ok: true, mode: state.mode, preempted };
  }

  function resume({ forceNow = false, nowMs = Date.now() } = {}) {
    state.userClaimed = false;
    state.mode = 'auto_idle';
    if (forceNow) state.idleSinceMs = nowMs - state.idleMinutes * 60_000;
    persist();
    emit('resumed', { forceNow });
    if (isGpuReadyToRun(nowMs)) pump();
    return { ok: true, mode: state.mode, waitlistCount: pendingJobs().length };
  }

  function cancelJob(jobId) {
    if (activeHandle && (!jobId || activeHandle.id === jobId)) {
      const id = activeHandle.id;
      try { activeHandle.cancel(); } catch { /* ignore */ }
      activeHandle = null;
      state.activeJobId = null;
      const j = state.jobs.find((x) => x.id === id);
      if (j) { j.status = 'cancelled'; j.note = 'Cancelled by request'; }
      persist();
      emit('cancelled', { jobId: id });
      pump();
      return { ok: true, cancelledId: id };
    }
    const target = state.jobs.find((j) => j.id === jobId);
    if (!target) return { ok: false, error: `Job not found: ${jobId}` };
    target.status = 'cancelled';
    target.note = 'Cancelled by request';
    persist();
    emit('cancelled', { jobId });
    return { ok: true, cancelledId: jobId };
  }

  function retryJob(jobId) {
    const target = state.jobs.find((j) => j.id === jobId);
    if (!target) return { ok: false, error: `Job not found: ${jobId}` };
    target.status = 'paused_preempted';
    target.note = 'Manually re-queued to front of waitlist';
    state.jobs = [target, ...state.jobs.filter((j) => j.id !== jobId)];
    persist();
    emit('retried', { jobId });
    if (isGpuReadyToRun()) pump();
    return { ok: true, jobId };
  }

  function setIdleMinutes(mins) {
    const n = Number(mins);
    if (!Number.isFinite(n) || n < 0 || n > 240) return { ok: false, error: 'idleMinutes must be between 0 and 240.' };
    state.idleMinutes = n;
    persist();
    return { ok: true, idleMinutes: state.idleMinutes };
  }

  async function pump(nowMs = Date.now()) {
    if (pumping || activeHandle || typeof executeJob !== 'function') return;
    if (!isGpuReadyToRun(nowMs)) return;

    // Prioritize paused_preempted jobs first (resume interrupted shot!), then FIFO queued jobs
    const next = state.jobs.find((j) => j.status === 'paused_preempted')
      || state.jobs.find((j) => j.status === 'queued');
    if (!next) return;

    pumping = true;
    try {
      // Auto-attach latent (or seedVideo fallback) from previous completed shot of the same story when continuing.
      // Only reuse a saved .h3latent when the RefMod slot signature matches — ComfyUI rejects latent
      // continuation when cast RefMod count/identity changes (e.g. two-shot -> solo close-up), in which
      // case seedVideo bridges cleanly without failing.
      const req = { ...next.request };
      const refmodKeyOf = (r) => (Array.isArray(r && r.refmods) ? r.refmods.map((x) => String((x && x.file) || '').trim()).filter(Boolean).join('|') : '');
      const curRefmodKey = refmodKeyOf(req);
      if (req.refmodMode === 'continue' && !req.latent && !req.seedVideo && next.storyKey) {
        const prev = state.lastCompletedByStory[next.storyKey];
        const refmodsMatch = !prev || !prev.refmodKey || prev.refmodKey === curRefmodKey;
        if (prev && prev.latent && refmodsMatch) {
          req.latent = prev.latent;
        } else if (prev && prev.path) {
          req.seedVideo = prev.path;
        } else {
          // No prior latent or video exists yet (e.g. first shot or prior failed): degrade cleanly to fresh generate
          req.refmodMode = 'generate';
          delete req.continuationFrom;
        }
      }

      next.status = 'running';
      next.attempts = (next.attempts || 0) + 1;
      next.startedAt = new Date().toISOString();
      next.note = `Running (attempt ${next.attempts})`;
      state.activeJobId = next.id;
      persist();
      emit('job_started', { job: next });

      const handle = executeJob({ ...next, request: req });
      const runToken = { id: next.id, cancel: handle.cancel || (() => {}) };
      activeHandle = runToken;
      pumping = false;

      const res = await handle.promise;
      // Ignore completion if this attempt was already preempted, cancelled, or superseded
      if (activeHandle !== runToken || next.status !== 'running') return;

      activeHandle = null;
      state.activeJobId = null;

      if (res && res.ok) {
        next.status = 'completed';
        next.completedAt = new Date().toISOString();
        next.result = { path: res.path || null, latent: res.latent || null, dryRun: Boolean(res.dryRun) };
        next.note = 'Completed';
        if (next.storyKey && (res.latent || res.path)) {
          state.lastCompletedByStory[next.storyKey] = {
            shotNumber: next.shotNumber,
            jobId: next.id,
            latent: res.latent || null,
            path: res.path || null,
            refmodKey: curRefmodKey,
          };
        }
        persist();
        emit('job_completed', { job: next });
      } else if (res && res.cancelled) {
        if (next.status === 'running') {
          next.status = 'paused_preempted';
          next.note = 'Cancelled mid-render; queued to resume';
        }
        persist();
      } else {
        next.status = 'failed';
        next.note = (res && res.error) || 'Render failed';
        persist();
        emit('job_failed', { job: next, error: next.note });
      }

      // Continue draining the waitlist if GPU is still free
      if (isGpuReadyToRun()) pump();
    } catch (err) {
      pumping = false;
      activeHandle = null;
      state.activeJobId = null;
      if (next.status === 'running') {
        next.status = 'failed';
        next.note = err.message || String(err);
        persist();
        emit('job_failed', { job: next, error: next.note });
      }
    }
  }

  async function pollOnce(nowMs = Date.now()) {
    if (typeof probeGpu === 'function') {
      try {
        const sample = await probeGpu();
        recordGpuSample(sample, nowMs);
      } catch { /* ignore transient SSH error */ }
    }
    if (isGpuReadyToRun(nowMs)) {
      await pump(nowMs);
    }
    return getStatus(nowMs);
  }

  function startMonitor() {
    if (timer) return;
    // Probe immediately so idle tracking begins right away instead of waiting a full poll interval
    pollOnce().catch(() => {});
    timer = setInterval(() => { pollOnce().catch(() => {}); }, pollIntervalMs);
    if (timer.unref) timer.unref();
  }

  function stopMonitor() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  function getStatus(nowMs = Date.now()) {
    const idleSec = state.idleSinceMs ? Math.max(0, Math.round((nowMs - state.idleSinceMs) / 1000)) : 0;
    const waitlist = pendingJobs();
    const active = state.jobs.find((j) => j.id === state.activeJobId) || null;
    return {
      ok: true,
      mode: state.mode,
      userClaimed: state.userClaimed,
      idleMinutesRequired: state.idleMinutes,
      idleSecondsObserved: idleSec,
      readyToRun: isGpuReadyToRun(nowMs),
      lastGpuSample: state.lastGpuSample,
      activeJob: active ? { id: active.id, storyKey: active.storyKey, shotNumber: active.shotNumber, attempts: active.attempts, note: active.note } : null,
      waitlistCount: waitlist.length,
      waitlist: waitlist.slice(0, 20).map((j, i) => ({
        pos: i + 1,
        id: j.id,
        status: j.status,
        storyKey: j.storyKey,
        shotNumber: j.shotNumber,
        note: j.note,
      })),
      recentCompleted: state.jobs.filter((j) => j.status === 'completed').slice(-10).map((j) => ({
        id: j.id,
        storyKey: j.storyKey,
        shotNumber: j.shotNumber,
        path: j.result && j.result.path,
        hasLatent: Boolean(j.result && j.result.latent),
      })),
    };
  }

  load();

  return {
    enqueue,
    claimGpuForUser,
    releaseGpuFromUser,
    pause,
    resume,
    cancelJob,
    retryJob,
    setIdleMinutes,
    recordGpuSample,
    pollOnce,
    pump,
    startMonitor,
    stopMonitor,
    getStatus,
    isGpuReadyToRun,
  };
}

module.exports = { createGpuSpooler, DEFAULT_SPOOL_FILE };
