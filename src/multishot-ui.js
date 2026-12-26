// Multi-Shot panel — upload a .zidf episode definition, recast characters / attach RefMods or reference
// images, generate fast storyboard first frames, then render every shot, apply edits and assemble the episode
// through the Python ZIDF engine (timing_engine/zidf).

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function el(html) {
  const wrap = document.createElement('div');
  wrap.innerHTML = html.trim();
  return wrap.firstElementChild;
}

// Pure helpers (unit tested): parse a ZIDF render progress line and suggest the output folder.
export function multishotJobLine(text) {
  const m = /^\[(\d+)\/(\d+)\]\s+(\S+)\s+(\S+)(?:\s+seed=(\d+))?(?:\s+tier=(\S+))?/.exec(String(text ?? '').trim());
  if (!m) return null;
  return { index: Number(m[1]), total: Number(m[2]), key: m[3], mode: m[4], seed: m[5] ? Number(m[5]) : null, tier: m[6] || null };
}

export function multishotDefaultOutDir(videosDir, zidfPath) {
  const vd = String(videosDir || '').replace(/[\\/]+$/, '');
  const sep = String(videosDir || '').includes('\\') && !String(videosDir || '').includes('/') ? '\\' : '/';
  const base = String(zidfPath || 'episode').split(/[\\/]/).pop().replace(/\.(zidf|zdif)$/i, '') || 'episode';
  return [vd, 'Zaude Multi-Shot', base].filter(Boolean).join(sep);
}

export function multishotCountsText(counts) {
  if (!counts || typeof counts !== 'object') return '';
  return Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ');
}

export function multishotAcceptFile(name) {
  return /\.(zidf|zdif)$/i.test(String(name || '').trim());
}

export function multishotCheckText(c) {
  if (!c) return '';
  if (c.error) return `Server check failed: ${c.error}`;
  const models = Array.isArray(c.models) ? c.models : [];
  const okModels = models.filter((m) => m && (m.status === 'ok' || m.status === 'present_unverified')).length;
  const builder = c.builder && c.builder.status ? c.builder.status : 'unknown';
  const refs = c.refmods && typeof c.refmods === 'object' ? Object.entries(c.refmods).map(([k, v]) => `${v} ${k}`).join(', ') : '';
  const miss = Array.isArray(c.nodes_missing) && c.nodes_missing.length ? ` · missing nodes: ${c.nodes_missing.slice(0, 6).join(', ')}` : '';
  return `Server ${c.ok ? 'ready' : 'NOT READY'}${c.verified ? ' (verified)' : ''} · builder ${builder} · models ${okModels}/${models.length} · nodes ${c.nodes_ok ?? 0}/${c.nodes_total ?? 0}${refs ? ` · refmods ${refs}` : ''}${miss}`;
}

export function multishotStoryboardMeta(settings) {
  const s = settings || {};
  const parts = [];
  if (s.width && s.height) parts.push(`${s.width}×${s.height}`);
  if (s.steps) parts.push(`${s.steps} steps`);
  if (s.frames) parts.push(`${s.frames} frames${s.duration ? ` (${Number(s.duration).toFixed(2)}s)` : ''}`);
  parts.push('fresh · compact prompt · fast speed');
  return parts.join(' · ');
}

export function multiShotPanel({ store, actions }) {
  void store; void actions;
  const api = typeof window !== 'undefined' ? window.zaudeMultishot || null : null;
  const root = el('<div class="panel multishot-panel"></div>');
  const S = {
    file: '', info: null, infoLoading: false, infoError: '',
    tier: '', url: '', urlTouched: false, outDir: '', outDirAuto: true,
    assemble: true, skipCheck: false, dryRun: false,
    busy: false, checking: false, jobKind: '', status: '', logs: [], progress: { index: 0, total: 0 },
    counts: null, checkInfo: null, checkError: '', result: null, error: '', defaults: null,
    characters: [], charDrafts: {}, library: [], libraryLoaded: false,
    recastBusy: false, recastStatus: '', recastError: '', recastOut: '',
    storyboard: null, storyboardSettings: null, storyboardLoading: false, selectedClip: null,
  };
  let offEvent = null;
  let unmounted = false;
  let storyboardReqId = 0;

  function pushLog(text, stream) {
    const line = String(text ?? '');
    if (!line.trim()) return;
    S.logs.push({ text: line, stream: stream || 'stdout' });
    if (S.logs.length > 400) S.logs.splice(0, S.logs.length - 400);
    const logEl = root.querySelector('.ms-log');
    if (logEl) {
      logEl.hidden = false;
      const row = document.createElement('div');
      row.className = `ms-log-row${stream === 'stderr' ? ' ms-log-err' : ''}`;
      row.textContent = line;
      logEl.appendChild(row);
      logEl.scrollTop = logEl.scrollHeight;
    }
  }

  function renderLogsInto(logEl) {
    logEl.innerHTML = S.logs.map((l) => `<div class="ms-log-row${l.stream === 'stderr' ? ' ms-log-err' : ''}">${esc(l.text)}</div>`).join('');
    logEl.scrollTop = logEl.scrollHeight;
  }

  function initCharacterDrafts(info) {
    const drafts = {};
    for (const c of (info && info.characters) || []) {
      drafts[c.name] = {
        display_name: c.display_name || '',
        first_name: c.first_name || '',
        last_name: c.last_name || '',
        refChoice: '', refPath: '', refLabel: '', resolvedPath: '', resolving: false, resolveError: '',
        refImagePath: '', refImageName: '', stripAppearance: true,
      };
    }
    S.characters = (info && info.characters) || [];
    S.charDrafts = drafts;
  }

  function normalizePath(p) {
    return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
  }

  async function loadStoryboard() {
    if (!api || !api.storyboardList || !S.file || !S.outDir) { S.storyboard = null; return; }
    const req = ++storyboardReqId;
    const fileAtReq = S.file;
    const outAtReq = S.outDir;
    S.storyboardLoading = true;
    try {
      const res = await api.storyboardList({ file: fileAtReq, outDir: outAtReq });
      if (unmounted || req !== storyboardReqId) return;
      if (S.file !== fileAtReq || S.outDir !== outAtReq) return;
      if (res && res.ok && res.exists) {
        const src = normalizePath(res.sourceFile);
        const cur = normalizePath(fileAtReq);
        if (src && cur && src !== cur) {
          S.storyboard = null;
        } else {
          S.storyboard = { ...res, frames: Array.isArray(res.frames) ? res.frames : [] };
          if (res.settings) S.storyboardSettings = res.settings;
          if (S.selectedClip != null && S.selectedClip >= (S.storyboard.frames || []).length) S.selectedClip = null;
        }
      } else {
        S.storyboard = null;
      }
    } catch { /* ignore */ }
    S.storyboardLoading = false;
    render();
  }

  async function loadLibrary() {
    if (!api || !api.refmodLibrary || S.libraryLoaded) return;
    try {
      const res = await api.refmodLibrary();
      if (unmounted) return;
      if (res && res.ok) {
        S.library = Array.isArray(res.refmods) ? res.refmods : [];
        S.libraryLoaded = true;
      }
    } catch { /* ignore */ }
    render();
  }

  function issuesHtml(info) {
    if (!info) return '';
    const errs = (info.issues || []).filter((i) => i.level === 'error');
    const warns = (info.issues || []).filter((i) => i.level !== 'error');
    let html = '';
    if (info.error_count) {
      html += `<div class="ms-error">⚠️ ${info.error_count} validation error(s): ${esc(errs.slice(0, 3).map((i) => `${i.where}: ${i.message}`).join(' · '))}</div>`;
    }
    if (info.warning_count) {
      html += `<details class="ms-issues"><summary>${info.warning_count} validation warning(s)</summary><ul>${warns.slice(0, 20).map((i) => `<li><code>${esc(i.where || '')}</code> ${esc(i.message || '')}</li>`).join('')}${info.warning_count > warns.length ? `<li>… and ${info.warning_count - warns.length} more</li>` : ''}</ul></details>`;
    }
    return html;
  }

  function summaryHtml() {
    if (S.infoLoading) return '<div class="ms-summary muted">Reading .zidf definition…</div>';
    if (S.infoError) return `<div class="ms-error">⚠️ ${esc(S.infoError)}</div>`;
    const i = S.info;
    if (!i) return '';
    const qa = Object.entries(i.qa_classes || {}).filter(([k]) => k && k !== '-').map(([k, v]) => `${k} ${v}`).join(' · ');
    return `<div class="ms-summary">
      <div class="ms-title"><strong>${esc(i.title || i.project || i.fileName)}</strong>${i.episode ? ` <span class="muted">· episode ${esc(i.episode)}</span>` : ''} <span class="ms-badge">ZIDF ${esc(i.zidf_version || '?')}</span></div>
      <div class="ms-badges">
        <span><b>${i.shots}</b> shots</span><span><b>${i.chained ?? 0}</b> chained</span><span><b>${(i.characters || []).length}</b> characters</span><span><b>${i.recorded_takes ?? 0}</b> recorded takes</span><span><b>${i.edit_ops ?? 0}</b> edit ops</span><span>${esc(i.fps)} fps</span><span>default tier <b>${esc(i.default_tier || '?')}</b></span>
      </div>
      ${qa ? `<div class="ms-qa muted">QA classes: ${esc(qa)}</div>` : ''}
      <div class="ms-path muted" title="${esc(i.filePath || '')}">${esc(i.filePath || '')}</div>
      ${issuesHtml(i)}
    </div>`;
  }

  function checkHtml() {
    if (S.checkError && !S.checkInfo) return `<div class="ms-check ms-check-bad">⚠️ ${esc(S.checkError)}</div>`;
    if (!S.checkInfo) return '';
    const okCls = S.checkInfo.ok ? 'ms-check-ok' : 'ms-check-bad';
    return `<div class="ms-check ${okCls}">${esc(multishotCheckText(S.checkInfo))}</div>`;
  }

  function characterRowHtml(c, refmodsTable, library) {
    const d = S.charDrafts[c.name] || {};
    const curPacks = [...new Set(Object.values(c.refmods || {}))];
    const curLabel = curPacks.length ? `RefMod: ${curPacks.join(', ')}` : 'prompt-only';
    let opts = '<option value="">— keep current —</option>';
    if (refmodsTable.length) {
      opts += '<optgroup label="Embedded in this .zidf">' + refmodsTable.map((r) =>
        `<option value="embed:${esc(r.name)}"${d.refChoice === `embed:${r.name}` ? ' selected' : ''}>${esc(r.name)}${r.display_name && r.display_name !== r.name ? ` · ${esc(r.display_name)}` : ''}</option>`).join('') + '</optgroup>';
    }
    if (library.length) {
      opts += '<optgroup label="Zaude RefMod library (fetched on Apply)">' + library.map((r) => {
        const val = `lib:${r.slug}`;
        const label = r.name && r.name !== r.slug ? `${r.name} · ${r.slug}` : r.slug;
        return `<option value="${esc(val)}"${d.refChoice === val ? ' selected' : ''}>${esc(label)}</option>`;
      }).join('') + '</optgroup>';
    }
    if (d.refChoice === 'file') {
      opts += `<optgroup label="Picked file"><option value="file" selected>${esc(d.refLabel || d.refPath || 'picked .safetensors')}</option></optgroup>`;
    }
    const chips = [];
    if (d.refChoice === 'file' && d.refPath) chips.push(`<span class="ms-chip">🧬 ${esc(d.refLabel || 'pack')} <button type="button" class="ms-chip-x" data-ms="char-clear-ref" data-char="${esc(c.name)}" title="Clear RefMod">×</button></span>`);
    if (d.refChoice.startsWith('lib:')) {
      const lib = library.find((x) => x.slug === d.refChoice.slice(4));
      const status = d.resolving ? ' · resolving pack…' : (d.resolveError ? ` · ${d.resolveError}` : (d.resolvedPath ? ' · pack ready' : ' · fetched on Apply'));
      chips.push(`<span class="ms-chip ${d.resolveError ? 'ms-chip-err' : ''}">🧬 ${esc((lib && lib.name) || d.refChoice.slice(4))}${esc(status)} <button type="button" class="ms-chip-x" data-ms="char-clear-ref" data-char="${esc(c.name)}" title="Clear RefMod">×</button></span>`);
    }
    if (d.refChoice.startsWith('embed:')) chips.push(`<span class="ms-chip">🧬 embedded ${esc(d.refChoice.slice(6))} <button type="button" class="ms-chip-x" data-ms="char-clear-ref" data-char="${esc(c.name)}" title="Clear RefMod">×</button></span>`);
    if (d.refImagePath) chips.push(`<span class="ms-chip ms-chip-img">🖼️ ${esc(d.refImageName || d.refImagePath.split(/[\\/]/).pop())} <button type="button" class="ms-chip-x" data-ms="char-clear-image" data-char="${esc(c.name)}" title="Clear reference image">×</button></span>`);
    return `<div class="ms-char-card" data-char="${esc(c.name)}">
      <div class="ms-char-head">
        <b>${esc(c.display_name || c.name)}</b>
        <span class="muted">slug ${esc(c.name)} · appears in ${Number(c.shot_count) || 0}/${Number(S.info && S.info.shots) || 0} shots</span>
        <span class="ms-badge ms-char-cur">${esc(curLabel)}</span>
      </div>
      <div class="ms-char-fields">
        <label>Display name<input type="text" data-msf="char-display" data-char="${esc(c.name)}" value="${esc(d.display_name ?? '')}"${S.busy || S.recastBusy ? ' disabled' : ''}></label>
        <label>First name<input type="text" data-msf="char-first" data-char="${esc(c.name)}" value="${esc(d.first_name ?? '')}"${S.busy || S.recastBusy ? ' disabled' : ''}></label>
        <label>Last name<input type="text" data-msf="char-last" data-char="${esc(c.name)}" value="${esc(d.last_name ?? '')}"${S.busy || S.recastBusy ? ' disabled' : ''}></label>
      </div>
      <div class="ms-char-refrow">
        <label class="ms-grow">RefMod source<select data-msf="char-ref" data-char="${esc(c.name)}"${S.busy || S.recastBusy ? ' disabled' : ''}>${opts}</select></label>
        <button type="button" class="ms-small" data-ms="char-pick-ref" data-char="${esc(c.name)}"${S.busy || S.recastBusy ? ' disabled' : ''} title="Choose a .safetensors RefMod identity pack to embed">📂 .safetensors</button>
        <button type="button" class="ms-small" data-ms="char-pick-image" data-char="${esc(c.name)}"${S.busy || S.recastBusy ? ' disabled' : ''} title="Choose an image as a visual identity reference">🖼️ Ref image</button>
      </div>
      <label class="ms-check ms-char-strip" title="When a RefMod is attached, rewrite the old subject-definition appearance text so it no longer fights the new identity pack (explicit NOT-in-default-outfit clauses are kept)."><input type="checkbox" data-msf="char-strip" data-char="${esc(c.name)}"${d.stripAppearance !== false ? ' checked' : ''}${S.busy || S.recastBusy ? ' disabled' : ''}> Replace old look description with RefMod identity (when set)</label>
      ${chips.length ? `<div class="ms-char-chips">${chips.join('')}</div>` : ''}
    </div>`;
  }

  function charactersHtml() {
    if (!S.info) return '';
    const chars = S.info.characters || [];
    if (!chars.length) return '';
    const refmodsTable = S.info.refmods_table || [];
    const rows = chars.map((c) => characterRowHtml(c, refmodsTable, S.library || [])).join('');
    const hint = S.libraryLoaded ? '' : '<span class="muted">Loading RefMod library…</span>';
    return `<div class="ms-card ms-recast-card">
      <div class="ms-card-head"><strong>🧬 Characters &amp; RefMods</strong><span class="muted">Rename “every Tanya → Nadia”, attach a RefMod pack or reference image across all shots, then save a recast .zidf.</span>${hint}</div>
      ${rows}
      <div class="ms-row ms-recast-actions">
        <button type="button" class="ai" data-ms="recast"${(!api || S.recastBusy || S.busy) ? ' disabled' : ''}>${S.recastBusy ? 'Applying recast…' : '💾 Apply Recast → Save .zidf'}</button>
        <button type="button" class="ms-small" data-ms="recast-reset"${(S.recastBusy || S.busy) ? ' disabled' : ''}>↺ Reset changes</button>
        <span class="muted">Names, RefMods and image references are embedded in the new file; the original stays untouched.</span>
      </div>
      ${S.recastStatus ? `<div class="ms-recast-status muted">${esc(S.recastStatus)}</div>` : ''}
      ${S.recastError ? `<div class="ms-error">⚠️ ${esc(S.recastError)}</div>` : ''}
    </div>`;
  }

  function storyboardHtml() {
    if (!S.info) return '';
    const hasApi = Boolean(api);
    const frames = S.storyboard && Array.isArray(S.storyboard.frames) ? S.storyboard.frames : [];
    const canRun = Boolean(hasApi && S.file && S.info && !S.info.error_count && !S.busy && !S.checking && !S.infoLoading && !S.recastBusy && S.outDir);
    const isSbBusy = S.busy && S.jobKind === 'storyboard';
    const btnLabel = isSbBusy ? '🎞️ Generating storyboard…' : (frames.length ? '🎞️ Regenerate Storyboard' : '🎞️ Generate Storyboard');
    let grid = '';
    if (frames.length) {
      grid = `<div class="ms-sb-grid">${frames.map((f, i) => `
        <div class="ms-sb-card">
          <button type="button" class="ms-sb-imgbtn" data-ms="sb-play" data-idx="${i}" title="${esc(f.key)}">
            <img src="${esc(f.frameUrl || '')}" alt="${esc(f.key)}" loading="lazy">
            <span class="ms-sb-play">▶</span>
          </button>
        </div>`).join('')}</div>`;
    } else {
      grid = `<div class="ms-sb-empty muted">No storyboard yet. Press <b>🎞️ Generate Storyboard</b> to create one thumbnail per shot.</div>`;
    }
    let modal = '';
    if (S.selectedClip != null && frames[S.selectedClip]) {
      const f = frames[S.selectedClip];
      modal = `<div class="ms-sb-modal" data-ms="sb-close-bg">
        <div class="ms-sb-modal-box">
          <div class="ms-sb-modal-head"><b>${esc(f.key)}</b><button type="button" class="ms-small" data-ms="sb-close">✕</button></div>
          ${f.clipUrl ? `<video src="${esc(f.clipUrl)}" controls autoplay loop muted playsinline></video>` : '<div class="ms-error">Preview clip is missing.</div>'}
          <div class="ms-row">
            <button type="button" class="ms-small" data-ms="sb-open-clip" data-idx="${S.selectedClip}">▶ Open clip externally</button>
            <button type="button" class="ms-small" data-ms="sb-reveal-frame" data-idx="${S.selectedClip}">📂 Show first frame in folder</button>
          </div>
        </div>
      </div>`;
    }
    const sbActions = frames.length ? `<button type="button" class="ms-small" data-ms="sb-open-sheet"${S.storyboard && S.storyboard.contactSheetPath ? '' : ' disabled'}>🖼️ Open contact sheet</button>
      <button type="button" class="ms-small" data-ms="sb-reveal-dir">📂 Show folder</button>` : '';
    return `<div class="ms-card ms-sb-wrap">
      <div class="ms-card-head"><strong>🎞️ Storyboard</strong></div>
      <div class="ms-row ms-sb-actions">
        <button type="button" class="ai ms-sb-run" data-ms="storyboard"${canRun ? '' : ' disabled'}>${btnLabel}</button>
        ${sbActions}
        ${isSbBusy ? `<span class="ms-status muted">${esc(S.status || 'Storyboarding…')}</span>` : ''}
      </div>
      ${grid}
      ${modal}
    </div>`;
  }

  function resultHtml() {
    if (!S.result || !S.result.out) return '';
    const out = S.result.out;
    const name = String(out).split(/[\\/]/).pop();
    return `<div class="ms-result">
      <div class="ms-result-title">🎞️ <strong>${esc(name)}</strong>${S.result.parts ? ` <span class="muted">· ${S.result.parts} shots</span>` : ''}</div>
      <div class="ms-path muted" title="${esc(out)}">${esc(out)}</div>
      <div class="ms-row">
        <button type="button" class="ai" data-ms="open">▶ Play</button>
        <button type="button" data-ms="reveal">📂 Show in folder</button>
      </div>
    </div>`;
  }

  function render() {
    if (unmounted) return;
    const hasApi = Boolean(api);
    const canGenerate = Boolean(hasApi && S.file && S.info && !S.info.error_count && !S.busy && !S.checking && !S.infoLoading && !S.recastBusy && S.outDir);
    const tiers = (S.info && S.info.tiers && S.info.tiers.length) ? S.info.tiers
      : [{ name: S.tier || (S.info && S.info.default_tier) || '', width: '', height: '', steps: null }];
    const tierOpts = tiers.map((t) => {
      const label = t.width ? `${t.name} · ${t.width}×${t.height}${t.steps ? ` · ${t.steps} steps` : ''}${t.name === (S.info && S.info.default_tier) ? ' (default)' : ''}` : `${t.name}`;
      return `<option value="${esc(t.name)}"${String(t.name) === String(S.tier) ? ' selected' : ''}>${esc(label)}</option>`;
    }).join('');
    const pct = S.progress.total ? Math.min(100, Math.round((S.progress.index / S.progress.total) * 100)) : 0;
    const isSb = S.jobKind === 'storyboard';
    const progressHtml = S.busy
      ? `<div class="ms-progress"><div class="ms-progress-fill${S.progress.total ? '' : ' ms-indeterminate'}" style="width:${S.progress.total ? pct : 35}%"></div></div>
         <div class="ms-progress-text muted">${S.progress.total ? `${S.progress.index}/${S.progress.total} shots · ${pct}%` : 'Starting…'}${S.counts ? ` · ${esc(multishotCountsText(S.counts))}` : ''}</div>`
      : (S.counts ? `<div class="ms-progress-text muted">${isSb ? 'Storyboard' : 'Render'}: ${esc(multishotCountsText(S.counts))}</div>` : '');
    const genLabel = S.busy ? (isSb ? '🎞️ Storyboarding…' : '🎬 Rendering full clips…') : (S.checking ? 'Checking server…' : `🎬 Generate Full Episode (${S.tier || (S.info && S.info.default_tier) || '640'}p)`);
    root.innerHTML = `<div class="ms-body">
      <div class="ms-head">
        <strong>🎬 Multi-Shot · ZIDF</strong>
        <span class="muted">Upload a .zidf, recast cast, make a storyboard, or Generate the full episode clips at the chosen tier</span>
        <button type="button" class="ms-small ms-head-btn" data-ms="zidf-help" title="Open the copy-ready ZIDF authoring prompt for AI agents in Help">📖 ZIDF prompt</button>
      </div>
      ${!hasApi ? '<div class="ms-error">Multi-Shot needs the Zaude desktop app (Python ZIDF engine + ComfyUI).</div>' : ''}
      <div class="ms-file-row">
        <input type="text" class="ms-file" data-msf="file" readonly placeholder="No .zidf file selected — upload or drop a .zidf here" value="${esc(S.file)}" title="${esc(S.file)}">
        <button type="button" class="ai" data-ms="pick"${!hasApi || S.busy ? ' disabled' : ''}>📂 Upload .zidf</button>
        ${S.file ? `<button type="button" class="ms-small" data-ms="clear"${S.busy ? ' disabled' : ''}>Clear</button>` : ''}
      </div>
      ${summaryHtml()}
      ${checkHtml()}
      ${storyboardHtml()}
      ${charactersHtml()}
      <div class="ms-options">
        <div class="ms-options-title muted"><b>🎬 Full episode render</b> — every shot at the selected tier, edits applied, assembled into &lt;project&gt;_&lt;tier&gt;.mp4 (this is the long full-clip render, not the storyboard)</div>
        <div class="ms-row">
          <label>Tier <select data-msf="tier"${!hasApi || S.busy || S.checking || !S.info ? ' disabled' : ''}>${tierOpts}</select></label>
          <label class="ms-grow">ComfyUI URL <input type="text" data-msf="url" placeholder="http://127.0.0.1:8189" value="${esc(S.url)}"${!hasApi || S.busy ? ' disabled' : ''}></label>
        </div>
        <div class="ms-row">
          <label class="ms-grow">Output folder <input type="text" data-msf="outDir" placeholder="Choose an output folder…" value="${esc(S.outDir)}"${!hasApi || S.busy ? ' disabled' : ''}></label>
          <button type="button" class="ms-small" data-ms="pickOut"${!hasApi || S.busy ? ' disabled' : ''} title="Choose output folder">📂</button>
        </div>
        <div class="ms-row ms-checks">
          <label class="ms-check"><input type="checkbox" data-msf="assemble"${S.assemble ? ' checked' : ''}${S.busy ? ' disabled' : ''}> Assemble episode MP4 at the end</label>
          <label class="ms-check" title="Skip the ComfyUI model/node check (useful if the server is still loading models)"><input type="checkbox" data-msf="skipCheck"${S.skipCheck ? ' checked' : ''}${S.busy ? ' disabled' : ''}> Skip server check</label>
          <label class="ms-check" title="Validate and compile graphs for every shot without using the GPU"><input type="checkbox" data-msf="dryRun"${S.dryRun ? ' checked' : ''}${S.busy ? ' disabled' : ''}> Dry run (no GPU)</label>
        </div>
      </div>
      <div class="ms-row ms-actions">
        <button type="button" class="ai ms-generate" data-ms="generate"${canGenerate ? '' : ' disabled'}>${genLabel}</button>
        <button type="button" class="ms-small" data-ms="check"${!hasApi || !S.file || S.busy || S.checking ? ' disabled' : ''}>${S.checking ? 'Checking…' : 'Check server'}</button>
        ${S.busy ? '<button type="button" class="danger ms-small" data-ms="cancel">⏹ Cancel</button>' : ''}
        <span class="ms-status muted">${esc(S.status || (S.file ? 'Press Generate to render all shots.' : 'Upload a .zidf file, then press Generate.'))}</span>
      </div>
      ${progressHtml}
      ${S.error ? `<div class="ms-error">⚠️ ${esc(S.error)}</div>` : ''}
      ${resultHtml()}
      <pre class="ms-log"${S.logs.length ? '' : ' hidden'}></pre>
    </div>`;
    const logEl = root.querySelector('.ms-log');
    if (logEl) renderLogsInto(logEl);
  }

  async function loadFile(filePath) {
    if (!filePath || !api) return;
    S.file = String(filePath).trim();
    S.info = null; S.infoError = ''; S.checkInfo = null; S.checkError = ''; S.error = '';
    S.logs = []; S.result = null; S.counts = null; S.progress = { index: 0, total: 0 };
    S.busy = false; S.checking = false; S.jobKind = ''; S.infoLoading = true;
    S.storyboard = null; S.storyboardSettings = null; S.selectedClip = null;
    S.recastStatus = ''; S.recastError = ''; S.recastOut = '';
    S.characters = []; S.charDrafts = {};
    if (S.outDirAuto || !S.outDir) {
      const vd = (S.defaults && S.defaults.videosDir) || '';
      S.outDir = vd ? multishotDefaultOutDir(vd, S.file) : '';
    }
    render();
    try {
      const res = await api.inspect(S.file);
      if (unmounted) return;
      S.infoLoading = false;
      if (res && typeof res.shots === 'number') {
        S.info = res;
        S.tier = res.default_tier || (res.tiers && res.tiers[0] && res.tiers[0].name) || '';
        S.infoError = '';
        initCharacterDrafts(res);
        S.status = res.error_count ? `${res.error_count} validation error(s) — fix the .zidf before rendering.` : 'Ready. Storyboard or Generate all shots.';
        if (!S.tier) S.tier = '';
        loadLibrary();
        await loadStoryboard();
      } else {
        S.infoError = (res && res.error) || 'Could not read this .zidf file.';
        S.status = '';
      }
    } catch (err) {
      S.infoLoading = false;
      S.infoError = err && err.message ? err.message : String(err);
    }
    render();
  }

  function applyStatus(st) {
    if (!st || typeof st !== 'object') return;
    if (!st.active && !st.file && !st.done) return;
    S.file = st.file || S.file;
    S.outDir = st.outDir || S.outDir;
    S.tier = st.tier || S.tier;
    S.url = st.url || S.url;
    S.busy = Boolean(st.busy);
    S.jobKind = st.kind || '';
    S.logs = Array.isArray(st.logs) ? st.logs.map((l) => (typeof l === 'string' ? { text: l, stream: 'stdout' } : l)) : [];
    S.progress = { index: Number(st.index) || 0, total: Number(st.planned) || 0 };
    S.counts = st.counts || null;
    S.checkInfo = st.check || null;
    S.result = st.result || null;
    if (st.storyboard && st.storyboard.settings) S.storyboardSettings = st.storyboard.settings;
    S.error = st.error || '';
    S.outDirAuto = false;
    if (S.busy) S.status = st.current ? `${st.kind === 'storyboard' ? 'Storyboard shot' : 'Rendering shot'} ${st.index}/${st.planned}: ${st.current}` : (st.kind === 'storyboard' ? 'Storyboarding…' : 'Rendering…');
    else if (S.error) S.status = 'Error';
    else if (st.kind === 'storyboard') S.status = st.done ? 'Storyboard finished.' : (st.result && st.result.out ? 'Storyboard finished.' : '');
    else if (S.result && S.result.out) S.status = 'Multi-Shot finished.';
    else if (st.done) S.status = st.dryRun ? 'Dry run finished.' : 'Done.';
    else S.status = '';
  }

  async function runCheck() {
    if (!api || !S.file || S.busy || S.checking) return;
    S.checking = true; S.checkError = ''; S.checkInfo = null; S.status = 'Checking ComfyUI server…';
    render();
    try {
      const res = await api.check({ file: S.file, url: S.url || undefined, tier: S.tier || undefined });
      if (unmounted) return;
      if (res && typeof res.nodes_total === 'number') {
        S.checkInfo = res;
        S.status = res.ok ? 'Server check passed. Ready to Generate.' : 'Server check: NOT READY (missing dependencies on the server).';
      } else {
        S.checkError = (res && res.error) || 'Server check failed.';
        S.status = '';
      }
    } catch (err) {
      S.checkError = err && err.message ? err.message : String(err);
      S.status = '';
    }
    S.checking = false;
    render();
  }

  async function startJob() {
    if (!api || S.busy || S.checking) return;
    if (!S.file || !S.outDir) { S.error = 'Choose a .zidf file and an output folder first.'; render(); return; }
    S.error = ''; S.result = null; S.logs = []; S.checkInfo = null; S.checkError = ''; S.counts = null;
    S.progress = { index: 0, total: 0 }; S.jobKind = 'render'; S.selectedClip = null;
    S.busy = true; S.status = S.dryRun ? 'Starting dry run…' : 'Starting Multi-Shot render…';
    render();
    try {
      const res = await api.start({
        file: S.file, outDir: S.outDir, tier: S.tier || undefined, url: S.url || undefined,
        assemble: S.assemble, skipCheck: S.skipCheck, dryRun: S.dryRun,
      });
      if (unmounted) return;
      if (!res || !res.ok) {
        S.busy = false; S.jobKind = '';
        S.error = (res && res.error) || 'Could not start the Multi-Shot render.';
        S.status = 'Not started.';
        render();
      }
    } catch (err) {
      S.busy = false; S.jobKind = '';
      S.error = err && err.message ? err.message : String(err);
      S.status = 'Not started.';
      render();
    }
  }

  async function startStoryboard() {
    if (!api || S.busy || S.checking || S.recastBusy) return;
    if (!S.file || !S.outDir) { S.error = 'Choose a .zidf file and an output folder first.'; render(); return; }
    if (!S.info || S.info.error_count) { S.error = 'Fix the validation errors in the .zidf before storyboarding.'; render(); return; }
    S.error = ''; S.result = null; S.logs = []; S.checkInfo = null; S.checkError = ''; S.counts = null;
    S.progress = { index: 0, total: Number(S.info.shots) || 0 }; S.jobKind = 'storyboard'; S.selectedClip = null;
    S.busy = true;
    S.status = 'Starting storyboard…';
    render();
    try {
      const res = await api.start({
        mode: 'storyboard', file: S.file, outDir: S.outDir, url: S.url || undefined,
        skipCheck: S.skipCheck, steps: 4, seconds: 0.2,
      });
      if (unmounted) return;
      if (!res || !res.ok) {
        S.busy = false; S.jobKind = '';
        S.error = (res && res.error) || 'Could not start the storyboard.';
        S.status = 'Not started.';
        render();
      }
    } catch (err) {
      S.busy = false; S.jobKind = '';
      S.error = err && err.message ? err.message : String(err);
      S.status = 'Not started.';
      render();
    }
  }

  function refreshStoryboardSoon() {
    setTimeout(() => { if (!unmounted) loadStoryboard(); }, 60);
  }

  async function resolveLibraryChoice(slug, charName) {
    const d = S.charDrafts[charName];
    if (!d) return;
    d.resolving = true; d.resolveError = ''; d.resolvedPath = '';
    render();
    try {
      const res = await api.resolveRefmod({ name: slug });
      if (unmounted) return;
      const cur = S.charDrafts[charName];
      if (!cur || cur.refChoice !== `lib:${slug}`) return;
      cur.resolving = false;
      if (res && res.ok) cur.resolvedPath = res.path || '';
      else cur.resolveError = (res && res.error) || 'Could not resolve RefMod pack.';
    } catch (err) {
      const cur = S.charDrafts[charName];
      if (cur) { cur.resolving = false; cur.resolveError = err && err.message ? err.message : String(err); }
    }
    render();
  }

  function draftEdits() {
    const info = S.info;
    const edits = [];
    if (!info || !Array.isArray(info.characters)) return edits;
    for (const c of info.characters) {
      const d = S.charDrafts[c.name];
      if (!d) continue;
      const ed = { character: c.name };
      let changed = false;
      const pairs = [['display_name', c.display_name || ''], ['first_name', c.first_name || ''], ['last_name', c.last_name || '']];
      for (const [field, orig] of pairs) {
        const val = String(d[field] ?? '').trim();
        if (val !== String(orig || '').trim()) {
          if (field === 'display_name' && !val) continue;
          ed[field] = val;
          changed = true;
        }
      }
      if (d.refChoice === 'file' && d.refPath) {
        ed.refmod_file = d.refPath; changed = true;
      } else if (d.refChoice.startsWith('embed:')) {
        ed.refmod_pack = d.refChoice.slice(6); changed = true;
      } else if (d.refChoice.startsWith('lib:')) {
        ed.refmodName = d.refChoice.slice(4); changed = true;
      }
      if (ed.refmod_file || ed.refmod_pack || ed.refmodName) {
        ed.replace_appearance = d.stripAppearance !== false;
      }
      if (d.refImagePath) {
        ed.ref_image = d.refImagePath; changed = true;
      }
      if (changed) edits.push(ed);
    }
    return edits;
  }

  async function applyRecast() {
    if (!api || S.recastBusy || S.busy) return;
    if (!api.recast || !api.pickRecastOut) { S.recastError = 'Recast needs the Zaude desktop app.'; render(); return; }
    const edits = draftEdits();
    if (!edits.length) {
      S.recastError = 'Change a name, choose a RefMod source or add a reference image first.';
      S.recastStatus = '';
      render();
      return;
    }
    S.recastError = ''; S.recastStatus = 'Choose where to save the recast .zidf…'; S.recastBusy = true;
    render();
    try {
      const picked = await api.pickRecastOut({ file: S.file });
      if (unmounted) return;
      if (!picked || !picked.ok) {
        S.recastBusy = false; S.recastStatus = ''; render(); return;
      }
      S.recastStatus = `Resolving references and saving ${picked.name}…`;
      render();
      const res = await api.recast({ file: S.file, out: picked.path, edits });
      if (unmounted) return;
      S.recastBusy = false;
      if (!res || !res.ok) {
        S.recastError = (res && res.error) || 'Recast failed.';
        S.recastStatus = '';
        render();
        return;
      }
      S.file = res.out || picked.path;
      if (res.info) {
        S.info = res.info;
        S.infoError = '';
        initCharacterDrafts(res.info);
        if (res.info.default_tier && !S.tier) S.tier = res.info.default_tier;
      }
      S.recastOut = S.file;
      S.recastError = '';
      const parts = (res.changed || []).map((x) => `${x.character}→${(x.after && x.after.display_name) || x.character}${x.refmod ? ` [${x.refmod}]` : ''}${x.ref_image ? ' +image' : ''}`).join(', ');
      S.recastStatus = `Saved ${String(S.file).split(/[\\/]/).pop()} · ${parts || 'updated'} · replaced ${(res.changed || []).reduce((n, x) => n + (Number(x.replaced_shots) || 0), 0)} shot prompt(s)`;
      S.result = null; S.counts = null; S.logs = []; S.checkInfo = null; S.checkError = ''; S.selectedClip = null;
      S.storyboard = null; S.storyboardSettings = null;
      S.outDirAuto = false;
      S.status = 'Recast saved. Generate its storyboard or press Generate for the full render.';
      render();
      await loadStoryboard();
    } catch (err) {
      S.recastBusy = false;
      S.recastError = err && err.message ? err.message : String(err);
      S.recastStatus = '';
      render();
    }
  }

  function onEvent(ev) {
    if (!ev || unmounted) return;
    switch (ev.type) {
      case 'log':
        pushLog(ev.text, ev.stream);
        break;
      case 'check':
        S.checkInfo = ev;
        S.checkError = '';
        pushLog(multishotCheckText(ev));
        render();
        break;
      case 'doc':
        S.busy = true;
        if (ev.storyboard || S.jobKind === 'storyboard') {
          S.jobKind = 'storyboard';
          if (ev.settings) S.storyboardSettings = ev.settings;
          S.status = `Storyboard: ${ev.title || ev.project || 'episode'}`;
        } else {
          S.jobKind = 'render';
          S.status = `Rendering ${ev.title || ev.project || 'episode'} · tier ${ev.tier}`;
        }
        render();
        break;
      case 'planned':
        S.progress.total = Number(ev.total) || S.progress.total;
        if (S.jobKind === 'storyboard') {
          S.status = ev.dry_run ? `Storyboard dry run: compiling ${S.progress.total} preview graph(s)…` : `Planned ${S.progress.total} storyboard preview(s). Starting…`;
        } else {
          S.status = ev.dry_run ? `Dry run: compiling ${S.progress.total} shot graphs…` : `Planned ${S.progress.total} shot(s). Starting…`;
        }
        render();
        break;
      case 'line': {
        const text = String(ev.text || '');
        pushLog(text);
        const job = multishotJobLine(text);
        if (job) {
          S.busy = true;
          S.progress = { index: job.index, total: job.total };
          S.status = S.jobKind === 'storyboard'
            ? `Storyboard shot ${job.index}/${job.total}: ${job.key} (fresh 5f)`
            : `Rendering shot ${job.index}/${job.total}: ${job.key} (${job.mode})`;
          render();
        }
        break;
      }
      case 'job':
        S.busy = true;
        S.progress = { index: Number(ev.index) || S.progress.index, total: Number(ev.total) || S.progress.total };
        S.status = S.jobKind === 'storyboard'
          ? `Storyboard shot ${ev.index}/${ev.total}: ${ev.key} (fresh 5f)`
          : `Rendering shot ${ev.index}/${ev.total}: ${ev.key} (${ev.mode})`;
        render();
        break;
      case 'render_done': {
        S.counts = ev.counts || null;
        const text = `Render done: ${multishotCountsText(ev.counts) || `${ev.total} shot(s)`}`;
        pushLog(text);
        if (S.jobKind === 'storyboard') {
          S.status = ev.dry_run ? `Storyboard dry run finished: ${multishotCountsText(ev.counts)}` : 'Storyboard clips done — extracting first frames & contact sheet…';
        } else {
          S.status = S.assemble && !ev.dry_run ? 'Rendering done — assembling episode…' : text;
          if (ev.dry_run) S.status = `Dry run finished: ${multishotCountsText(ev.counts)}`;
        }
        render();
        break;
      }
      case 'storyboard_done':
        if (ev.settings) S.storyboardSettings = ev.settings;
        S.result = ev.contact_sheet ? { out: ev.contact_sheet, parts: Number(ev.count) || 0 } : S.result;
        S.status = `Storyboard done: ${ev.count} frame(s) — loading previews…`;
        pushLog(`Storyboard: ${ev.count} first frames${ev.contact_sheet ? ` → ${ev.contact_sheet}` : ''}`);
        render();
        refreshStoryboardSoon();
        break;
      case 'assemble_start':
        S.status = 'Assembling episode MP4…';
        pushLog(`Assembling ${ev.out || ''}`);
        render();
        break;
      case 'assembled':
        S.result = { out: ev.out || null, parts: Number(ev.parts) || 0 };
        S.status = 'Episode assembled.';
        pushLog(`Assembled ${ev.parts} shots → ${ev.out}`);
        render();
        break;
      case 'done':
        if (ev.out && S.jobKind !== 'storyboard') S.result = { ...(S.result || {}), out: ev.out };
        if (ev.dry_run && !S.progress.total) S.status = 'Dry run finished.';
        render();
        break;
      case 'error':
        S.error = ev.message || 'Unknown error.';
        S.status = 'Error';
        pushLog(`ERROR: ${S.error}`, 'stderr');
        render();
        break;
      case 'exit': {
        const wasSb = S.jobKind === 'storyboard';
        S.busy = false;
        S.checking = false;
        if (ev.code !== 0 && !S.error) S.error = `Multi-Shot process exited with code ${ev.code}${ev.signal ? ` (${ev.signal})` : ''}.`;
        if (ev.code === 0 && !S.error) {
          if (wasSb) S.status = 'Storyboard finished.';
          else S.status = S.result && S.result.out ? 'Multi-Shot finished.' : (S.dryRun ? 'Dry run finished.' : 'Done.');
        }
        S.jobKind = '';
        render();
        if (wasSb && ev.code === 0 && !S.error) refreshStoryboardSoon();
        break;
      }
      default:
        break;
    }
  }

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-ms]');
    if (b && b.dataset.ms === 'zidf-help') {
      window.dispatchEvent(new CustomEvent('zaude:open-help', { detail: { tab: 'zidf' } }));
      return;
    }
    if (!b || !api) return;
    const act = b.dataset.ms;
    const charName = b.dataset.char || '';
    const draft = charName ? S.charDrafts[charName] : null;
    if (act === 'pick') {
      try {
        const r = await api.pick();
        if (r && r.ok && r.path) await loadFile(r.path);
      } catch (err) { S.infoError = err && err.message ? err.message : String(err); render(); }
    } else if (act === 'pickOut') {
      try {
        const r = await api.pickOutDir(S.outDir || (S.defaults && S.defaults.outRoot) || '');
        if (r && r.ok && r.path) { S.outDir = r.path; S.outDirAuto = false; render(); loadStoryboard(); }
      } catch { /* ignore */ }
    } else if (act === 'clear') {
      if (S.busy) return;
      S.file = ''; S.info = null; S.infoError = ''; S.checkInfo = null; S.checkError = '';
      S.error = ''; S.result = null; S.counts = null; S.logs = []; S.status = '';
      S.progress = { index: 0, total: 0 };
      S.characters = []; S.charDrafts = {}; S.recastStatus = ''; S.recastError = ''; S.recastOut = '';
      S.storyboard = null; S.storyboardSettings = null; S.selectedClip = null;
      render();
    } else if (act === 'check') {
      await runCheck();
    } else if (act === 'generate') {
      await startJob();
    } else if (act === 'storyboard') {
      await startStoryboard();
    } else if (act === 'cancel') {
      try { await api.cancel(); } catch { /* ignore */ }
      S.status = 'Cancelling…';
      render();
    } else if (act === 'open' && S.result && S.result.out) {
      try { await api.open(S.result.out); } catch { /* ignore */ }
    } else if (act === 'reveal' && S.result && S.result.out) {
      try { await api.reveal(S.result.out); } catch { /* ignore */ }
    } else if (act === 'recast') {
      await applyRecast();
    } else if (act === 'recast-reset') {
      if (S.info) initCharacterDrafts(S.info);
      S.recastError = ''; S.recastStatus = '';
      render();
    } else if (act === 'char-pick-ref' && draft) {
      try {
        const r = await api.pickRefMod();
        if (r && r.ok && r.path) {
          draft.refChoice = 'file'; draft.refPath = r.path;
          draft.refLabel = r.name || r.stem || 'picked .safetensors';
          draft.resolvedPath = r.path; draft.resolveError = '';
        }
      } catch { /* ignore */ }
      render();
    } else if (act === 'char-pick-image' && draft) {
      try {
        const r = await api.pickRefImage();
        if (r && r.ok && r.path) {
          draft.refImagePath = r.path; draft.refImageName = r.name || r.path.split(/[\\/]/).pop();
        }
      } catch { /* ignore */ }
      render();
    } else if (act === 'char-clear-ref' && draft) {
      draft.refChoice = ''; draft.refPath = ''; draft.refLabel = '';
      draft.resolvedPath = ''; draft.resolveError = ''; draft.resolving = false;
      render();
    } else if (act === 'char-clear-image' && draft) {
      draft.refImagePath = ''; draft.refImageName = '';
      render();
    } else if (act === 'sb-play') {
      const idx = Number(b.dataset.idx);
      if (Number.isInteger(idx) && S.storyboard && S.storyboard.frames && S.storyboard.frames[idx]) {
        S.selectedClip = idx;
        render();
      }
    } else if (act === 'sb-close' || (act === 'sb-close-bg' && e.target === b)) {
      S.selectedClip = null;
      render();
    } else if (act === 'sb-open-clip') {
      const idx = Number(b.dataset.idx);
      const f = S.storyboard && S.storyboard.frames && S.storyboard.frames[idx];
      if (f && f.clipPath) { try { await api.open(f.clipPath); } catch { /* ignore */ } }
    } else if (act === 'sb-reveal-frame') {
      const idx = Number(b.dataset.idx);
      const f = S.storyboard && S.storyboard.frames && S.storyboard.frames[idx];
      if (f && f.framePath) { try { await api.reveal(f.framePath); } catch { /* ignore */ } }
    } else if (act === 'sb-open-sheet') {
      if (S.storyboard && S.storyboard.contactSheetPath) { try { await api.open(S.storyboard.contactSheetPath); } catch { /* ignore */ } }
    } else if (act === 'sb-reveal-dir') {
      const target = (S.storyboard && (S.storyboard.contactSheetPath || (S.storyboard.frames && S.storyboard.frames[0] && S.storyboard.frames[0].framePath))) || S.outDir;
      if (target) { try { await api.reveal(target); } catch { /* ignore */ } }
    }
  });

  root.addEventListener('input', (e) => {
    const t = e.target;
    if (!t || !t.dataset) return;
    const f = t.dataset.msf;
    if (f === 'url') { S.url = t.value; S.urlTouched = true; }
    else if (f === 'outDir') { S.outDir = t.value; S.outDirAuto = false; }
    else if (f && f.startsWith('char-') && t.dataset.char) {
      const d = S.charDrafts[t.dataset.char];
      if (!d) return;
      if (f === 'char-display') d.display_name = t.value;
      else if (f === 'char-first') d.first_name = t.value;
      else if (f === 'char-last') d.last_name = t.value;
    }
  });

  root.addEventListener('change', (e) => {
    const t = e.target;
    if (!t || !t.dataset) return;
    const f = t.dataset.msf;
    if (f === 'tier') { S.tier = t.value; render(); }
    else if (f === 'assemble') S.assemble = Boolean(t.checked);
    else if (f === 'skipCheck') S.skipCheck = Boolean(t.checked);
    else if (f === 'dryRun') S.dryRun = Boolean(t.checked);
    else if (f === 'char-strip' && t.dataset.char) {
      const d = S.charDrafts[t.dataset.char];
      if (d) d.stripAppearance = Boolean(t.checked);
    }
    else if (f === 'outDir') { loadStoryboard(); }
    else if (f === 'char-ref' && t.dataset.char) {
      const d = S.charDrafts[t.dataset.char];
      if (!d) return;
      const val = t.value;
      d.refChoice = val;
      if (!val.startsWith('lib:')) { d.resolvedPath = ''; d.resolveError = ''; d.resolving = false; }
      if (val.startsWith('lib:')) resolveLibraryChoice(val.slice(4), t.dataset.char);
      else render();
    }
  });

  // Drop a .zidf anywhere on the panel to load it (stop the editor's global bin drop).
  root.addEventListener('dragover', (e) => {
    if (!api || S.busy) return;
    e.preventDefault();
    e.stopPropagation();
    root.classList.add('ms-drag');
  });
  root.addEventListener('dragleave', (e) => {
    if (!root.contains(e.relatedTarget)) root.classList.remove('ms-drag');
  });
  root.addEventListener('drop', (e) => {
    if (!api || S.busy) return;
    e.preventDefault();
    e.stopPropagation();
    root.classList.remove('ms-drag');
    try { document.body.classList.remove('file-drag'); document.querySelectorAll('.file-drop-hint').forEach((n) => n.remove()); } catch { /* ignore */ }
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f) return;
    let p = '';
    try { p = (window.zaudeProject && window.zaudeProject.pathForFile) ? window.zaudeProject.pathForFile(f) : (f.path || ''); } catch { p = f.path || ''; }
    if (!p) { S.error = 'Could not read the dropped file path. Use “Upload .zidf” instead.'; render(); return; }
    if (!multishotAcceptFile(p) && !f.name.match(/\.(zidf|zdif)$/i)) { S.error = 'Drop a .zidf file (or use Upload .zidf).'; render(); return; }
    loadFile(p);
  });

  if (api) {
    offEvent = api.onEvent(onEvent);
    Promise.resolve().then(async () => {
      try {
        const d = await api.defaults();
        if (unmounted) return;
        S.defaults = d || null;
        if (!S.url && d && d.comfyUrl) S.url = d.comfyUrl;
        render();
      } catch { /* ignore */ }
      try { await loadLibrary(); } catch { /* ignore */ }
      try {
        const st = await api.status();
        if (unmounted || !st) return;
        applyStatus(st);
        if (S.file && !S.info) {
          try {
            const res = await api.inspect(S.file);
            if (!unmounted && res && typeof res.shots === 'number') {
              S.info = res;
              initCharacterDrafts(res);
              if (!S.tier) S.tier = res.default_tier || '';
              if (!S.outDir) S.outDir = (S.defaults && S.defaults.videosDir) ? multishotDefaultOutDir(S.defaults.videosDir, S.file) : '';
            }
          } catch { /* ignore */ }
        }
        if (S.file && S.outDir) await loadStoryboard();
        render();
      } catch { /* ignore */ }
    });
  }
  render();

  return {
    el: root,
    update() { /* self-contained: events drive the UI */ },
    destroy() {
      unmounted = true;
      if (offEvent) { try { offEvent(); } catch { /* ignore */ } }
    },
  };
}
