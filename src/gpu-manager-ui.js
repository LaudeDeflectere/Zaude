// GPU Management UI: local host device, Tranklena RTX 3090, and registered remote workers.
// Pure DOM module; uses window.zaudeWorker IPC exposed by preload.cjs.
const $ = (id) => document.getElementById(id);

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (value, digits = 0) => (value === null || value === undefined || !Number.isFinite(Number(value)) ? '—' : Number(value).toFixed(digits));
const mbToGb = (mb) => (mb === null || mb === undefined || !Number.isFinite(Number(mb)) ? '—' : `${(Number(mb) / 1024).toFixed(1)} GB`);
const watts = (w) => (w === null || w === undefined || !Number.isFinite(Number(w)) ? '—' : `${Math.round(Number(w))} W`);

let api = null;
let pollTimer = null;
let lastData = null;
let configOpenFor = '';
let testResults = new Map(); // workerId -> test result
let routeStatus = '';
let busy = false;

function bar(label, used, total, extra = '') {
  const pct = total > 0 && used !== null && used !== undefined ? Math.max(0, Math.min(100, (Number(used) / Number(total)) * 100)) : 0;
  return `
    <div class="gpu-mgr-bar-row">
      <span class="gpu-mgr-bar-label">${esc(label)}</span>
      <div class="gpu-mgr-bar"><div class="gpu-mgr-bar-fill" style="width:${pct.toFixed(1)}%"></div></div>
      <span class="gpu-mgr-bar-val">${esc(used === null || used === undefined ? '—' : mbToGb(used))} / ${esc(total ? mbToGb(total) : '—')}${extra ? ` ${esc(extra)}` : ''}</span>
    </div>`;
}

function statusPill(online, text) {
  return `<span class="gpu-mgr-pill ${online ? 'is-online' : 'is-offline'}"><span class="gpu-mgr-dot"></span>${esc(text)}</span>`;
}

function sparkline(history) {
  const points = Array.isArray(history) ? history.slice(-60) : [];
  if (points.length < 2) return '<span class="muted gpu-mgr-spark-empty">No utilization history yet</span>';
  const width = 220;
  const height = 38;
  const maxV = 100;
  const step = width / (points.length - 1);
  const path = points.map((p, i) => {
    const v = Math.max(0, Math.min(maxV, Number(p.utilization_pct) || 0));
    return `${i === 0 ? 'M' : 'L'}${(i * step).toFixed(1)},${(height - (v / maxV) * (height - 4) - 2).toFixed(1)}`;
  }).join(' ');
  const last = points[points.length - 1];
  return `<svg class="gpu-mgr-spark" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="GPU utilization history">
    <path d="${path}" fill="none" stroke="var(--accent)" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"></path>
    <title>GPU utilization (last ${points.length} samples) · latest ${fmt(last.utilization_pct)}% · VRAM ${fmt(last.vram_used_mb)} MB · ${fmt(last.temperature_c)}°C</title>
  </svg>`;
}

function workerCard(snapshot) {
  const cfg = snapshot.config || snapshot;
  const h = snapshot.health || null;
  const sys = snapshot.system || null;
  const caps = snapshot.capabilities || null;
  const gpu = (sys && sys.gpu) || (h && h.gpu) || {};
  const ram = (sys && (sys.ram || sys.system)) || (h && h.ram) || {};
  const online = Boolean(snapshot.online);
  const enabled = snapshot.enabled !== false;
  const levels = h && h.levels ? h.levels : {};
  const active = h && h.active_job ? h.active_job : null;
  const prog = active && active.progress ? active.progress : (h && h.generation) || null;
  const errors = (h && Array.isArray(h.errors) ? h.errors : []).filter(Boolean);
  const gpuName = snapshot.gpu_label || gpu.name || 'NVIDIA GPU';
  const backendLabel = caps ? `MiniMax H3 · ${caps.quantization.diffusion || ''}${caps.quantization.text_encoder ? ` + TE ${caps.quantization.text_encoder}` : ''}` : 'MiniMax H3 Q3_K_M';
  const capabilities = caps ? [
    caps.conditioning && caps.conditioning.fl2va ? 'FL2VA' : null,
    caps.geometry && caps.geometry.max_pixels ? '320p' : null,
    caps.sampling && caps.sampling.sampling_profile !== '' && caps.quantization && caps.quantization.turbo_lora_4step_installed ? '4-step Turbo LoRA' : null,
    caps.conditioning && caps.conditioning.first_frame ? 'First/Last frame' : null,
    caps.features && caps.features.audio_32khz_stereo ? 'Audio 32 kHz' : null,
    caps.conditioning && caps.conditioning.ref2va === false ? 'No Ref2VA' : null,
  ].filter(Boolean) : [];
  const test = testResults.get(snapshot.id);
  const progressPct = prog && typeof prog.fraction === 'number' ? Math.max(0, Math.min(100, prog.fraction * 100)) : null;
  const currentModel = (h && h.current_model) || (sys && sys.current_model) || null;
  const queueLen = h ? Number(h.queue_length || 0) : 0;
  const temp = gpu.temperature_c !== undefined ? gpu.temperature_c : (gpu.temp_c);
  const power = gpu.power_draw_w;
  const powerCap = gpu.power_limit_w;
  const lastJob = h && h.last_job ? h.last_job : null;
  const configuredModel = h && h.current_model_configured ? h.current_model_configured : null;
  const isOpen = configOpenFor === snapshot.id;
  const progressLabel = `${active ? `${active.id ? String(active.id).slice(0, 6) : 'job'} · ` : ''}${prog ? (prog.label || 'Generating') : ''}`;
  return `
  <article class="gpu-mgr-card" data-worker-id="${esc(snapshot.id)}">
    <div class="gpu-mgr-card-head">
      <div class="gpu-mgr-card-title">
        <strong>${esc(snapshot.name || snapshot.id)}</strong>
        ${statusPill(online, online ? 'ONLINE' : 'OFFLINE')}
        ${!enabled ? '<span class="gpu-mgr-pill is-offline"><span class="gpu-mgr-dot"></span>DISABLED</span>' : ''}
      </div>
      <div class="gpu-mgr-card-sub">${esc(gpuName)} <span class="muted">· ${esc(snapshot.url)}</span>${snapshot.latency_ms != null ? ` <span class="muted">· ${fmt(snapshot.latency_ms)} ms</span>` : ''}</div>
    </div>
    ${online ? `
      <div class="gpu-mgr-grid">
        ${bar('VRAM', gpu.vram_used_mb, gpu.vram_total_mb)}
        ${bar('RAM', ram.used_mb ?? (ram.total_mb != null && ram.available_mb != null ? ram.total_mb - ram.available_mb : (ram.ram_used_mb ?? (sys && sys.system ? sys.system.ram_used_mb : null))), ram.total_mb ?? (sys && sys.system ? sys.system.ram_total_mb : null))}
      </div>
      <div class="gpu-mgr-stats">
        <div><span class="muted">Temp</span><b>${esc(fmt(temp))}°C</b></div>
        <div><span class="muted">GPU util</span><b>${esc(fmt(gpu.utilization_pct))}%</b></div>
        <div><span class="muted">Power</span><b>${esc(watts(power))}${powerCap ? `<span class="muted"> / ${esc(watts(powerCap))}</span>` : ''}</b></div>
        <div><span class="muted">Jobs</span><b>${active ? '1 active' : 'Idle'}${queueLen ? ` · ${queueLen} queued` : ''}</b></div>
      </div>
      <div class="gpu-mgr-lines">
        <div><span class="muted">Backend</span> ${esc(backendLabel)} <span class="muted">· ComfyUI ${esc((h && h.checks && h.checks.comfyui && h.checks.comfyui.version) || 'not running')}</span></div>
        <div><span class="muted">Model</span> ${currentModel ? `${esc(currentModel.checkpoint || '')} <span class="pill-soft">LOADED</span>` : `<span class="muted">Not loaded</span>${configuredModel ? ` <span class="muted">· ready: ${esc(configuredModel.checkpoint || '')}</span>` : ''}`}</div>
        <div><span class="muted">Flags</span> ${esc([
          levels.service_online ? 'service' : null,
          levels.gpu_available ? 'GPU' : null,
          levels.backend_ready ? 'backend ready' : (h && h.checks && h.checks.comfyui && h.checks.comfyui.auto_start ? 'backend cold (auto-start)' : 'backend not ready'),
          levels.model_loaded ? 'model loaded' : null,
          levels.ready_for_generation ? 'ready' : null,
        ].filter(Boolean).join(' · ') || '—')}</div>
        ${capabilities.length ? `<div class="gpu-mgr-cap">${capabilities.map((c) => `<span class="gpu-mgr-chip">${esc(c)}</span>`).join('')}</div>` : ''}
      </div>
      ${prog ? `
        <div class="gpu-mgr-progress">
          <div class="gpu-mgr-progress-head"><span>${esc(progressLabel)}</span><span>${progressPct !== null ? `${fmt(progressPct)}%` : ''}${prog.eta_sec != null ? ` · ~${Math.ceil(prog.eta_sec / 60)} min left (measured)` : ''}</span></div>
          <div class="gpu-mgr-bar"><div class="gpu-mgr-bar-fill" style="width:${progressPct !== null ? progressPct.toFixed(1) : '8'}%"></div></div>
        </div>` : ''}
      <div class="gpu-mgr-history">
        <span class="muted">GPU utilization history</span>
        ${sparkline((sys && sys.gpu_history) || (h && h.gpu_history) || [])}
      </div>
      ${errors.length ? `<div class="gpu-mgr-errors">${errors.slice(0, 4).map((e) => `<div>⚠ ${esc(e)}</div>`).join('')}</div>` : ''}
      ${lastJob ? `<div class="gpu-mgr-last muted" title="Most recent job">Last job: ${esc(lastJob.status || '')} · ${esc(lastJob.id ? String(lastJob.id).slice(0, 8) : '')} · ${esc((lastJob.result && lastJob.result.generation_seconds != null) ? `${fmt(lastJob.result.generation_seconds, 1)} s gen` : (lastJob.error && lastJob.error.message) || '')}</div>` : ''}
    ` : `
      <div class="gpu-mgr-offline-msg">⚠ ${esc(snapshot.error || 'Worker unreachable')}</div>
      <div class="gpu-mgr-lines"><div class="muted">Start the worker on the laptop: <code>~/AI/zaude-worker/scripts/start-worker</code></div></div>
    `}
    ${test ? `
      <div class="gpu-mgr-test ${test.ok ? 'is-ok' : 'is-fail'}">
        <div class="gpu-mgr-test-head"><strong>${test.ok ? '✓ Test passed' : '✗ Test found problems'}</strong> <span class="muted">${fmt(test.latency_ms)} ms</span></div>
        ${(test.steps || []).map((s) => `<div class="gpu-mgr-test-row"><span class="${s.ok ? 'ok' : 'bad'}">${s.ok ? '✓' : '✗'}</span> <b>${esc(s.name)}</b> <span class="muted">${esc(s.detail || '')}</span></div>`).join('')}
      </div>` : ''}
    <div class="gpu-mgr-card-actions">
      <button type="button" data-gpu-action="configure" data-id="${esc(snapshot.id)}">${isOpen ? 'Close' : 'Configure'}</button>
      <button type="button" data-gpu-action="test" data-id="${esc(snapshot.id)}" ${busy || !online ? 'disabled' : ''}>${test ? 'Test again' : 'Test'}</button>
      <button type="button" class="danger" data-gpu-action="toggle" data-id="${esc(snapshot.id)}" ${busy ? 'disabled' : ''}>${enabled ? 'Disable' : 'Enable'}</button>
      <span class="gpu-mgr-priority"><label>Priority <input type="number" min="0" max="100" step="1" value="${esc(snapshot.priority ?? 50)}" data-gpu-priority="${esc(snapshot.id)}" title="Worker priority (0–100)"></label></span>
    </div>
    ${isOpen ? `
    <div class="gpu-mgr-config" data-config-for="${esc(snapshot.id)}">
      <label>Name <input type="text" data-cfg="name" value="${esc(cfg.name || '')}" autocomplete="off"></label>
      <label>URL <input type="url" data-cfg="url" value="${esc(cfg.url || snapshot.url || '')}" autocomplete="off"></label>
      <label>Token file <input type="text" data-cfg="token_file" value="${esc(cfg.token_file || '')}" placeholder="~/.config/zaude/worker-token" autocomplete="off"></label>
      <label>GPU label <input type="text" data-cfg="gpu_label" value="${esc(cfg.gpu_label || snapshot.gpu_label || '')}" placeholder="RTX 2070 Super Max-Q" autocomplete="off"></label>
      <div class="gpu-mgr-config-actions">
        <button type="button" class="primary" data-gpu-action="save-config" data-id="${esc(snapshot.id)}">Save</button>
        <button type="button" data-gpu-action="reload" data-id="${esc(snapshot.id)}">Refresh telemetry</button>
      </div>
      <div class="muted gpu-mgr-config-note">Token stays on this computer (${esc(cfg.token_set ? 'token loaded' : 'no token found')}). Model files never leave the laptop.</div>
    </div>` : ''}
  </article>`;
}

function tranklenaCard(t) {
  if (!t) return '';
  const gpu = t.gpu || {};
  const ram = t.ram || {};
  const online = Boolean(t.online);
  return `
  <article class="gpu-mgr-card gpu-mgr-card-remote" data-device-id="tranklena">
    <div class="gpu-mgr-card-head">
      <div class="gpu-mgr-card-title"><strong>${esc(t.name || 'Tranklena')}</strong> ${statusPill(online, online ? 'ONLINE' : 'OFFLINE')}</div>
      <div class="gpu-mgr-card-sub">${esc(gpu.name || t.gpu_label || 'RTX 3090')} <span class="muted">· ${esc(t.url || '')}</span></div>
    </div>
    ${online ? `
      <div class="gpu-mgr-grid">
        ${bar('VRAM', gpu.vram_used_mb, gpu.vram_total_mb)}
        ${bar('RAM', ram.total_mb != null && ram.free_mb != null ? ram.total_mb - ram.free_mb : null, ram.total_mb)}
      </div>
      <div class="gpu-mgr-stats">
        <div><span class="muted">Temp</span><b>${esc(fmt(gpu.temperature_c))}°C</b></div>
        <div><span class="muted">GPU util</span><b>${esc(fmt(gpu.utilization_pct))}%</b></div>
        <div><span class="muted">Power</span><b>${esc(watts(gpu.power_draw_w))}</b></div>
        <div><span class="muted">Role</span><b>Desktop final pass</b></div>
      </div>
      <div class="gpu-mgr-lines">
        <div><span class="muted">Backend</span> ${esc(t.backend_label || 'MiniMax H3 (Tranklena · Draft)')} <span class="muted">· ComfyUI ${esc((t.comfy && t.comfy.version) || '—')}</span></div>
        <div class="muted">Managed by the existing Tranklena Draft tunnel + GPU spooler. Use Remote machines for SSH setup, or the AI Studio backend switch to select it.</div>
      </div>
    ` : `<div class="gpu-mgr-offline-msg">⚠ ${esc(t.error || 'Tranklena tunnel unreachable')}</div>`}
    <div class="gpu-mgr-card-actions">
      <button type="button" data-gpu-action="route-ai-remote">Use in AI Studio</button>
      <button type="button" data-gpu-action="refresh-gpu">Refresh</button>
    </div>
  </article>`;
}

function localCard(local) {
  if (!local) return '';
  const gpu = local.gpu;
  const ram = local.ram || {};
  return `
  <article class="gpu-mgr-card" data-device-id="local">
    <div class="gpu-mgr-card-head">
      <div class="gpu-mgr-card-title"><strong>${esc(local.name || 'This computer')}</strong> ${statusPill(true, 'ONLINE')}</div>
      <div class="gpu-mgr-card-sub">${esc(gpu ? gpu.name : (local.gpu_error || 'No NVIDIA GPU'))}</div>
    </div>
    ${gpu ? `
      <div class="gpu-mgr-grid">
        ${bar('VRAM', gpu.vram_used_mb, gpu.vram_total_mb)}
        ${bar('RAM', ram.ram_used_mb, ram.ram_total_mb)}
      </div>
      <div class="gpu-mgr-stats">
        <div><span class="muted">Temp</span><b>${esc(fmt(gpu.temperature_c))}°C</b></div>
        <div><span class="muted">GPU util</span><b>${esc(fmt(gpu.utilization_pct))}%</b></div>
        <div><span class="muted">Power</span><b>${esc(watts(gpu.power_draw_w))}${gpu.power_limit_w ? `<span class="muted"> / ${esc(watts(gpu.power_limit_w))}</span>` : ''}</b></div>
        <div><span class="muted">Jobs</span><b>${local.active_job ? '1 active' : 'Idle'}</b></div>
      </div>
      <div class="gpu-mgr-lines">
        <div><span class="muted">Backend</span> ${esc(local.backend_label || 'Zaude host')}</div>
        <div><span class="muted">Host</span> ${esc(local.ram ? local.ram.platform : '')} · ${esc(local.ram ? `${local.ram.cores} cores · ${local.ram.cpu}` : '')}</div>
      </div>` : `<div class="gpu-mgr-offline-msg">⚠ ${esc(local.gpu_error || 'GPU unavailable')}</div>`}
  </article>`;
}

function render(data) {
  lastData = data;
  const root = $('gpu-mgr-body');
  if (!root) return;
  if (!data || !data.ok) {
    root.innerHTML = `<div class="gpu-mgr-offline-msg">Could not load GPU Management data: ${esc((data && data.error) || 'unavailable')}</div>`;
    return;
  }
  const routing = data.routing || {};
  const remoteWorkers = (data.workers || []).filter((w) => w.kind !== 'tranklena');
  const routingHtml = `
    <section class="gpu-mgr-section gpu-mgr-routing">
      <h3>Routing</h3>
      <div class="gpu-mgr-routing-row">
        <label class="tm-chk"><input type="checkbox" id="gpu-mgr-prefer" ${routing.prefer_worker_for_preview ? 'checked' : ''}> Prefer the laptop worker for eligible low-res previews</label>
        <label class="tm-chk"><input type="checkbox" id="gpu-mgr-auto" ${routing.auto_route_preview ? 'checked' : ''}> Auto-route eligible previews when engine is Tranklena</label>
        <span class="muted">Limits: ≤ ${esc(routing.auto_max_resolution || 320)}p · ≤ ${esc(routing.auto_max_seconds || 4)}s · FL2VA only · never changes steps/workflow</span>
      </div>
      <div class="muted gpu-mgr-routing-note">The laptop is used only when the job matches its verified 320p / 4-step FL2VA profile. Otherwise Zaude keeps the desktop GPU or offers an explicit fallback — it never silently swaps the model or conditioning.</div>
    </section>`;
  root.innerHTML = `
    ${routingHtml}
    <section class="gpu-mgr-section">
      <h3>Local device</h3>
      <div class="gpu-mgr-cards">${localCard(data.local)}</div>
    </section>
    <section class="gpu-mgr-section">
      <h3>Remote devices</h3>
      <div class="gpu-mgr-cards">
        ${tranklenaCard(data.tranklena)}
        ${remoteWorkers.map(workerCard).join('') || '<div class="muted gpu-mgr-empty">No remote workers registered. Use + Add worker below.</div>'}
      </div>
    </section>
    <section class="gpu-mgr-section gpu-mgr-add">
      <details id="gpu-mgr-add-details">
        <summary>+ Add remote worker (manual registration)</summary>
        <div class="gpu-mgr-add-grid">
          <label>Name <input type="text" id="gpu-add-name" placeholder="Razer Blade 15" autocomplete="off"></label>
          <label>URL <input type="url" id="gpu-add-url" placeholder="http://192.168.178.49:8788" autocomplete="off"></label>
          <label>Token file <input type="text" id="gpu-add-token-file" placeholder="~/.config/zaude/worker-token" autocomplete="off"></label>
          <button type="button" class="ai" id="gpu-add-save">Add worker</button>
        </div>
        <div class="muted" id="gpu-add-status"></div>
      </details>
      <div class="muted gpu-mgr-foot">Workers store model files locally; only prompts, settings and result media cross the network. All worker requests require the bearer token. Config: <code>${esc(data.config_file || '~/.config/zaude/workers.json')}</code></div>
    </section>`;
}

async function refresh({ quiet = false } = {}) {
  if (!api || busy) return;
  if (!quiet) {
    const status = $('gpu-mgr-status');
    if (status) status.textContent = 'Refreshing telemetry…';
  }
  try {
    const data = await api.list();
    render(data);
    const status = $('gpu-mgr-status');
    if (status) status.textContent = `Updated ${new Date().toLocaleTimeString()} · auto-refresh 2 s`;
  } catch (error) {
    const status = $('gpu-mgr-status');
    if (status) status.textContent = `Refresh error: ${error.message || error}`;
  }
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(() => { if (!$('gpu-manager-dialog')?.hidden && !busy) refresh({ quiet: true }); }, 2000);
}
function stopPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}

async function open() {
  const dialog = $('gpu-manager-dialog');
  if (!dialog) return;
  dialog.hidden = false;
  api = window.zaudeWorker || null;
  if (!api) {
    const root = $('gpu-mgr-body');
    if (root) root.innerHTML = '<div class="gpu-mgr-offline-msg">Worker management requires the desktop app (preload API missing).</div>';
    return;
  }
  await refresh();
  startPolling();
}

function close() {
  stopPolling();
  const dialog = $('gpu-manager-dialog');
  if (dialog) dialog.hidden = true;
}

async function handleClick(e) {
  if (!api) return;
  const btn = e.target.closest('[data-gpu-action]');
  if (!btn) return;
  const action = btn.dataset.gpuAction;
  const id = btn.dataset.id || '';
  if (action === 'refresh-gpu') { await refresh(); return; }
  if (action === 'route-ai-remote') {
    if (window.__zaudeSetAiBackend) window.__zaudeSetAiBackend('remote');
    close();
    return;
  }
  if (action === 'configure') {
    configOpenFor = configOpenFor === id ? '' : id;
    render(lastData);
    return;
  }
  if (!id) return;
  const cfg = (lastData && lastData.workers || []).find((w) => w.id === id);
  if (action === 'toggle') {
    busy = true;
    try {
      const enabled = !(cfg && cfg.enabled !== false);
      const res = await api.configUpdate({ id, patch: { enabled } });
      if (res && res.control && res.control.warning) {
        const status = $('gpu-mgr-status');
        if (status) status.textContent = res.control.warning;
      }
    } finally { busy = false; }
    await refresh({ quiet: true });
    return;
  }
  if (action === 'test') {
    busy = true;
    const status = $('gpu-mgr-status');
    if (status) status.textContent = `Testing ${cfg ? cfg.name : id}…`;
    try {
      const res = await api.test({ id });
      testResults.set(id, res);
      if (status) status.textContent = res && res.ok ? `${cfg ? cfg.name : id}: all checks passed (${fmt(res.latency_ms)} ms)` : `${cfg ? cfg.name : id}: test found problems`;
    } catch (error) {
      testResults.set(id, { ok: false, steps: [{ name: 'test', ok: false, detail: error.message || String(error) }], latency_ms: 0 });
      if (status) status.textContent = `Test failed: ${error.message || error}`;
    } finally { busy = false; }
    render(lastData);
    return;
  }
  if (action === 'save-config') {
    const box = document.querySelector(`[data-config-for="${CSS.escape(id)}"]`);
    if (!box) return;
    const patch = {};
    for (const input of box.querySelectorAll('[data-cfg]')) patch[input.dataset.cfg] = input.value.trim();
    busy = true;
    try {
      const res = await api.configUpdate({ id, patch });
      const status = $('gpu-mgr-status');
      if (status) status.textContent = res && res.ok ? `Saved ${patch.name || id}${res.control && res.control.warning ? ` · ${res.control.warning}` : ''}` : `Save failed: ${(res && res.error) || 'unknown'}`;
      configOpenFor = '';
    } finally { busy = false; }
    await refresh({ quiet: true });
  }
}

async function handleChange(e) {
  if (!api) return;
  const target = e.target;
  if (target.id === 'gpu-mgr-prefer' || target.id === 'gpu-mgr-auto') {
    await api.routingSet({ [target.id === 'gpu-mgr-prefer' ? 'prefer_worker_for_preview' : 'auto_route_preview']: target.checked });
    await refresh({ quiet: true });
    return;
  }
  if (target.dataset && target.dataset.gpuPriority) {
    const priority = Math.max(0, Math.min(100, Math.round(Number(target.value) || 50)));
    const res = await api.configUpdate({ id: target.dataset.gpuPriority, patch: { priority } });
    const status = $('gpu-mgr-status');
    if (status) status.textContent = res && res.ok ? `Priority saved (${priority})` : `Priority failed: ${(res && res.error) || 'unknown'}`;
    return;
  }
}

async function handleClickAdd(e) {
  if (!api) return;
  if (e.target.id !== 'gpu-add-save') return;
  const status = $('gpu-add-status');
  const body = {
    name: $('gpu-add-name')?.value.trim() || '',
    url: $('gpu-add-url')?.value.trim() || '',
    token_file: $('gpu-add-token-file')?.value.trim() || '',
  };
  if (status) status.textContent = 'Adding…';
  const res = await api.configAdd(body);
  if (res && res.ok) {
    if (status) status.textContent = 'Worker added.';
    await refresh({ quiet: true });
  } else if (status) {
    status.textContent = `Add failed: ${(res && res.error) || 'unknown'}`;
  }
}

export function initGpuManager() {
  const openBtn = $('gpu-manager-open');
  const dialog = $('gpu-manager-dialog');
  if (!openBtn || !dialog) return;
  openBtn.addEventListener('click', open);
  $('gpu-mgr-close')?.addEventListener('click', close);
  $('gpu-mgr-refresh')?.addEventListener('click', () => refresh());
  const body = $('gpu-mgr-body');
  if (body) {
    body.addEventListener('click', handleClick);
    body.addEventListener('change', handleChange);
    body.addEventListener('click', handleClickAdd);
  }
  dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !dialog.hidden) close();
  });
}
