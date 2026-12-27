// The content of each window type. Every panel builds its DOM once, updates from the store,
// and uses delegated listeners so it can be moved or rebuilt without losing state.
import { allPresets, presetPatch, saveUserPreset, deleteUserPreset } from './voice-space-presets.js';
import * as T from './timeline.js';
import { binItems, binDetail } from './bin-view.js';
import { TOOLS, PAGES, EXPORT_PRESETS, ASPECT_RATIOS, RES_TIERS, exportDimensions } from './actions.js';
import { timelineThumbStages } from './thumbs.js';
import { drawWaveform } from './waveform.js';
import { hexToRgb, rgbToHsl, hslToRgb, rgbToHex, normalizeHex, getHslBands, isBandActive, MAX_HSL_BANDS } from './color.js';
import { buildAgentStateSnapshot, executeAgentTool } from './agent-bridge.js';
import { imageGenPanel } from './imagegen-ui.js';
import { multiShotPanel } from './multishot-ui.js';
import { dubPanel } from './dub-ui.js';
import {
  ZIDF_AUTHORING_PROMPT,
  ZIDF_STARTER_TEMPLATE,
  ZIDF_DENO_PROMPT_EXAMPLE,
  ZIDF_MINIMAL_SAMPLE,
  ZIDF_BACKEND_PROFILES,
  ZIDF_PROMPT_META,
} from './zidf-help.js';
import agentGuide from './agent-guide.json' with { type: 'json' };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const TRACKS = [
  { id: 'V2', label: 'Video 2' }, { id: 'V1', label: 'Video 1' }, { id: 'A1', label: 'Audio 1' }, { id: 'A2', label: 'Audio 2' },
];
const RULER_STEPS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 180, 300, 600];

function el(html) {
  const wrap = document.createElement('div');
  wrap.innerHTML = html.trim();
  return wrap.firstElementChild;
}

// ---------- Bin ----------

// ---------------------------------------------------------------- Voice Space (Inspector)
const VS_ENVS = [
  ['dry', '🎙️ Dry (no room)'], ['studio', '🎧 Studio / Voice Booth'], ['small_room', '🛏️ Small Room / Bedroom'],
  ['office', '🖨️ Office'], ['car', '🚗 Car Interior'], ['tavern', '🍺 Tavern / Guild Hall (wood)'],
  ['corridor', '🏰 Stone Dungeon Corridor'], ['cave', '🪨 Cave'], ['throne_hall', '👑 Throne Hall / Castle'],
  ['cathedral', '⛪ Cathedral / Temple'], ['heaven', '☁️ Heaven / Ethereal Void'], ['town_street', '🏘️ Town Street (outdoor)'],
  ['forest', '🌲 Forest (outdoor)'], ['open_field', '🌾 Open Field (outdoor)'],
];
const VS_FX = [
  ['none', 'None'], ['phone', 'Phone call'], ['radio', 'Walkie-talkie / Radio'], ['helmet', 'Helmet / Mask'],
  ['megaphone', 'Megaphone / PA'], ['inner_voice', 'Inner voice / Thought'], ['monster', 'Monster (pitch down)'],
];
const VS_DEF = { enabled: false, env: 'small_room', distance: 1.5, azimuth: 0, facing: 0, size: 1, bright: null,
  reverbDb: 0, width: 0.8, occlusion: 0, micClean: true, micDistanceCm: 15, fx: 'none', gainDb: 0 };
// top-down pad: listener (camera) in the middle, 0° = straight ahead (up). Log radius so 0.2..40 m fits.
const VS_PAD = { w: 240, h: 170, cx: 120, cy: 85, r: 76, refD: 20, maxD: 40 };
const vsRadius = (d) => VS_PAD.r * Math.log(1 + d) / Math.log(1 + VS_PAD.refD);
const vsDist = (r) => Math.exp((r / VS_PAD.r) * Math.log(1 + VS_PAD.refD)) - 1;
const vsXY = (dist, azDeg) => { const r = vsRadius(dist), a = (azDeg * Math.PI) / 180; return [VS_PAD.cx + r * Math.sin(a), VS_PAD.cy - r * Math.cos(a)]; };
const vsArrow = (x, y, azDeg, facing) => {
  const a = (azDeg * Math.PI) / 180;
  const fa = a + Math.PI - (facing * Math.PI) / 180 * (azDeg < 0 ? -1 : 1); // where the speaker faces
  return [x + 20 * Math.sin(fa), y - 20 * Math.cos(fa)];
};
const vsFmt = {
  distance: (v) => `${Number(v).toFixed(1)} m`,
  azimuth: (v) => (Math.abs(v) < 2 ? 'front' : Math.abs(v) > 178 ? 'behind' : `${Math.abs(Math.round(v))}° ${v < 0 ? 'left' : 'right'}${Math.abs(v) > 90 ? ' (behind)' : ''}`),
  facing: (v) => (v < 20 ? 'toward camera' : v > 160 ? 'turned away' : `${Math.round(v)}° away`),
  size: (v) => `${Math.round(v * 100)}%`, bright: (v) => (v == null ? 'auto' : `${Math.round(v * 100)}%`),
  reverbDb: (v) => `${v > 0 ? '+' : ''}${Number(v).toFixed(0)} dB`, width: (v) => `${Math.round(v * 100)}%`,
  occlusion: (v) => (v < 0.05 ? 'clear' : v > 0.85 ? 'behind wall' : `${Math.round(v * 100)}%`),
  gainDb: (v) => `${v > 0 ? '+' : ''}${Number(v).toFixed(1)} dB`, micDistanceCm: (v) => `${Math.round(v)} cm`,
};
function vsSlider(key, label, v, min, max, step, title = '') {
  const val = v == null ? (key === 'bright' ? 0.5 : 0) : v;
  return `<label class="exp-lbl" title="${title}"><span style="display:flex;justify-content:space-between;gap:6px">${label} <span class="muted" data-vs-out="${key}">${vsFmt[key] ? vsFmt[key](v) : v}</span></span>
    <input type="range" min="${min}" max="${max}" step="${step}" value="${val}" data-vs-field="${key}"></label>`;
}
function voiceSpaceHtml(c) {
  const v = { ...VS_DEF, ...(c.voiceSpace || {}) };
  const [x, y] = vsXY(v.distance, v.azimuth);
  const [fx, fy] = vsArrow(x, y, v.azimuth, v.facing);
  const rings = [1, 3, 10, 20].map((d, i) => `<circle cx="${VS_PAD.cx}" cy="${VS_PAD.cy}" r="${vsRadius(d).toFixed(1)}" class="vs-ring"/><text x="${(VS_PAD.cx + vsRadius(d) + 2).toFixed(1)}" y="${i % 2 ? VS_PAD.cy - 3 : VS_PAD.cy + 9}" class="vs-ringlbl">${d}m</text>`).join('');
  const presets = allPresets();
  const cur = v.preset && presets[v.preset] ? v.preset : '';
  const dis = v.enabled ? '' : ' style="opacity:.55"';
  return `
    <div class="lbl">🎧 Voice Space <span class="muted">(applied on export)</span></div>
    <div class="insp-row">
      <label class="exp-lbl" style="flex-direction:row;gap:6px;align-items:center"><input type="checkbox" data-vs-field="enabled" ${v.enabled ? 'checked' : ''}> Enable for this clip</label>
      <label class="exp-lbl" style="flex-direction:row;gap:6px;align-items:center" title="Cleanup for a large-diaphragm condenser at close distance: rumble cut, proximity-effect de-boom, de-ess, gentle compression"><input type="checkbox" data-vs-field="micClean" ${v.micClean ? 'checked' : ''}> Studio mic cleanup</label>
    </div>
    <div${dis}>
    <div class="exp-two-col">
      <label class="exp-lbl">Environment
        <select data-vs-field="env">${VS_ENVS.map(([id, l]) => `<option value="${id}" ${v.env === id ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
      </label>
      <label class="exp-lbl">Voice FX
        <select data-vs-field="fx">${VS_FX.map(([id, l]) => `<option value="${id}" ${v.fx === id ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
      </label>
    </div>
    <div class="insp-row" style="align-items:flex-end;gap:6px;flex-wrap:wrap">
      <label class="exp-lbl" style="flex:1;min-width:150px">Preset
        <select data-vs-preset="1"><option value="" ${cur ? '' : 'selected'}>Custom</option>${Object.entries(presets).map(([id, pr]) => `<option value="${id}" ${cur === id ? 'selected' : ''}>${esc(pr.label)}</option>`).join('')}</select>
      </label>
      ${cur.startsWith('user_') ? `<button data-act="vs-preset-del" data-preset="${cur}" title="Delete this saved preset">✕</button>` : ''}
      <input type="text" data-vs-preset-name="1" placeholder="Name…" style="width:90px">
      <button data-act="vs-preset-save" title="Save the current room, position and FX as a preset">💾 Save preset</button>
    </div>
    <svg class="vs-pad" data-vs-pad="1" viewBox="0 0 ${VS_PAD.w} ${VS_PAD.h}" width="100%" style="cursor:crosshair;display:block;margin:6px 0;touch-action:none"
      role="img" aria-label="Drag the dot to place the speaker around the listener">
      <defs><marker id="vsArrow" viewBox="0 0 6 6" refX="3" refY="3" markerWidth="4" markerHeight="4" orient="auto"><path d="M0,0 L6,3 L0,6 z" fill="#f5a623"/></marker>
        <clipPath id="vsClip"><rect x="0" y="0" width="${VS_PAD.w}" height="${VS_PAD.h}" rx="8"/></clipPath></defs>
      <rect x="0" y="0" width="${VS_PAD.w}" height="${VS_PAD.h}" rx="8" class="vs-bg"/>
      <g clip-path="url(#vsClip)">${rings}
        <line x1="${VS_PAD.cx}" y1="0" x2="${VS_PAD.cx}" y2="${VS_PAD.h}" class="vs-axis"/>
        <line x1="0" y1="${VS_PAD.cy}" x2="${VS_PAD.w}" y2="${VS_PAD.cy}" class="vs-axis"/></g>
      <text x="6" y="12" class="vs-ringlbl">▲ FRONT</text><text x="6" y="${VS_PAD.h - 5}" class="vs-ringlbl">▼ BEHIND</text>
      <text x="5" y="${VS_PAD.cy - 4}" class="vs-ringlbl">L</text><text x="${VS_PAD.w - 11}" y="${VS_PAD.cy - 4}" class="vs-ringlbl">R</text>
      <circle cx="${VS_PAD.cx}" cy="${VS_PAD.cy}" r="7" class="vs-cam"/>
      <polygon points="${VS_PAD.cx - 4},${VS_PAD.cy - 6} ${VS_PAD.cx + 4},${VS_PAD.cy - 6} ${VS_PAD.cx},${VS_PAD.cy - 12}" class="vs-cam"/>
      <line data-vs-arrow="1" x1="${x.toFixed(1)}" y1="${y.toFixed(1)}" x2="${fx.toFixed(1)}" y2="${fy.toFixed(1)}" class="vs-face" marker-end="url(#vsArrow)"/>
      <circle data-vs-dot="1" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="7" class="vs-dot"/>
    </svg>
    <div class="insp-row" style="gap:6px">
      <button data-act="vs-side" data-side="left" title="Put the speaker on the left at the same distance">◀ Left</button>
      <button data-act="vs-side" data-side="front" title="Straight ahead">● Front</button>
      <button data-act="vs-side" data-side="right" title="Put the speaker on the right at the same distance">Right ▶</button>
      <button data-act="vs-side" data-side="flip" title="Mirror left ↔ right">⇄ Flip</button>
    </div>
    <p class="muted hint" style="margin:0 0 6px">Grey dot = you (camera/listener, nose points to FRONT). Drag the orange dot anywhere around it; rings are metres, the arrow shows where the speaker faces.</p>
    <div class="exp-two-col vs-grid">
      ${vsSlider('distance', 'Distance', v.distance, 0.2, 40, 0.1, 'Metres from the listener: quieter, duller and roomier when far')}
      ${vsSlider('azimuth', 'Direction', v.azimuth, -180, 180, 1, '0 = front, -90 = left, +90 = right, ±180 = behind')}
      ${vsSlider('facing', 'Facing', v.facing, 0, 180, 5, 'Speaker turned away from camera = duller, more room')}
      ${vsSlider('occlusion', 'Occlusion', v.occlusion, 0, 1, 0.05, 'Behind a door / wall / curtain')}
      ${vsSlider('size', 'Room size', v.size, 0.4, 2.5, 0.05, 'Scales decay time and reflection spacing')}
      ${vsSlider('bright', 'Surfaces', v.bright, 0, 1, 0.05, 'Dark (wood, cloth) ↔ bright (stone, tile)')}
      ${vsSlider('reverbDb', 'Room level', v.reverbDb, -24, 12, 1, 'Trim the reverb amount')}
      ${vsSlider('width', 'Room width', v.width, 0, 1, 0.05, 'Stereo spread of the reverb')}
      ${vsSlider('gainDb', 'Output gain', v.gainDb, -24, 24, 0.5)}
      ${vsSlider('micDistanceCm', 'Mic distance', v.micDistanceCm, 3, 60, 1, 'How far you were from the mic (controls proximity-effect cleanup)')}
    </div>
    </div>
    <div class="insp-row">
      <button data-act="vs-preview" title="Render up to 8 s of this clip through Voice Space and play it">▶ Preview</button>
      <button data-act="vs-preview-orig" title="Play the same section untouched (A/B)">▶ Original</button>
      <button data-act="vs-stop" title="Stop preview">■ Stop</button>
      <button data-act="vs-apply-track" title="Copy these settings to every clip on this track">Apply to track</button>
      <button data-act="vs-apply-env" title="Copy only environment settings (room, size, surfaces, level) to all clips">Room → all clips</button>
      <button data-act="vs-reset">Reset</button>
    </div>`;
}
let vsAudio = null;
async function vsPreview(clip, bypass) {
  const api = window.zaudeAudio;
  if (!api || !api.previewVoiceSpace) return;
  if (vsAudio) { vsAudio.pause(); vsAudio = null; }
  const res = await api.previewVoiceSpace({ path: clip.path, srcIn: clip.srcIn || 0, dur: Math.min(8, clip.dur || 8), params: clip.voiceSpace || {}, bypass });
  if (!res || !res.ok) { console.warn('Voice Space preview failed', res && res.error); return; }
  if (res.url) { vsAudio = new Audio(res.url); vsAudio.play(); }
}

export function binPanel({ store, actions, engine, thumbs }) {
  const root = el(`<div class="panel bin">
    <div class="panel-bar">
      <button data-act="import" title="Pick a folder and scrape it + all subfolders for videos, audio and images">Import folder</button>
      <button data-act="save">Save project</button>
    </div>
    <div class="bin-folder muted"></div>
    <div class="bin-filters">
      <select aria-label="Media type" class="bin-kind">
        <option value="all">All media</option>
        <option value="video">Video</option>
        <option value="audio">Audio</option>
        <option value="image">Images</option>
      </select>
      <select aria-label="Sort bin by" class="bin-order">
        <option value="name:asc">Name · A–Z</option>
        <option value="name:desc">Name · Z–A</option>
        <option value="mtimeMs:desc">Modified · Newest first</option>
        <option value="mtimeMs:asc">Modified · Oldest first</option>
        <option value="sizeBytes:desc">Size · Largest first</option>
        <option value="sizeBytes:asc">Size · Smallest first</option>
        <option value="pixels:desc">Resolution · Highest first</option>
        <option value="pixels:asc">Resolution · Lowest first</option>
      </select>
    </div>
    <div class="bin-grid" role="listbox" aria-label="Bin"></div>
    <div class="hint muted">Hover any video to scrub preview. Double-click or click + to add at playhead.</div>
  </div>`);
  const grid = root.querySelector('.bin-grid');

  // Single reusable hover-scrub <video> so even 100+ videos stay fast and light on RAM.
  const hoverVideo = document.createElement('video');
  hoverVideo.className = 'bin-hover-video';
  hoverVideo.muted = true;
  hoverVideo.playsInline = true;
  hoverVideo.preload = 'auto';
  const hoverBar = document.createElement('span');
  hoverBar.className = 'bin-scrub-bar';
  const hoverHead = document.createElement('span');
  hoverHead.className = 'bin-scrub-head';
  hoverBar.appendChild(hoverHead);

  let activeCard = null;
  let activePath = null;
  let hoverToken = 0;
  let pendingFrac = null;
  let lastMediaRef = null;
  let lastSelected = null;
  const kind = root.querySelector('.bin-kind');
  const order = root.querySelector('.bin-order');
  root.querySelector('.bin-filters').addEventListener('change', () => {
    lastMediaRef = null;
    grid.scrollTop = 0;
    update(store.get());
  });

  function applyHoverSeek(f) {
    hoverHead.style.left = (f * 100) + '%';
    if (Number.isFinite(hoverVideo.duration) && hoverVideo.duration > 0) {
      pendingFrac = null;
      try { hoverVideo.currentTime = f * hoverVideo.duration; } catch { /* ignore */ }
    } else {
      pendingFrac = f;
    }
  }

  hoverVideo.addEventListener('loadedmetadata', () => {
    if (pendingFrac !== null) applyHoverSeek(pendingFrac);
  });

  let hoverReleaseTimer = null;
  function stopHover() {
    hoverToken += 1;
    activeCard = null;
    activePath = null;
    pendingFrac = null;
    hoverVideo.pause();
    hoverVideo.remove();
    hoverBar.remove();
    clearTimeout(hoverReleaseTimer);
    hoverReleaseTimer = setTimeout(() => {
      if (activeCard) return;
      hoverVideo.removeAttribute('src');
      try { hoverVideo.load(); } catch { /* ignore */ }
    }, 2000);
  }

  function startHover(card, clientX) {
    const filePath = card.dataset.bin;
    const kind = card.dataset.kind;
    if (kind !== 'video' || !engine || !engine.getMediaUrl) return;
    const stage = card.querySelector('.bin-thumb');
    if (!stage) return;

    const r = stage.getBoundingClientRect();
    const f = r.width > 0 ? Math.min(1, Math.max(0, (clientX - r.left) / r.width)) : 0;

    if (activeCard !== card) {
      activeCard = card;
      activePath = filePath;
      stage.append(hoverVideo, hoverBar);
      const token = ++hoverToken;
      engine.getMediaUrl(filePath).then((url) => {
        if (token !== hoverToken || activePath !== filePath || !url) return;
        if (hoverVideo.src !== url) hoverVideo.src = url;
        applyHoverSeek(f);
      });
    }
    applyHoverSeek(f);
  }

  grid.addEventListener('pointermove', (e) => {
    const card = e.target.closest('.bin-card[data-bin]');
    if (!card || card.dataset.kind !== 'video') {
      if (activeCard) stopHover();
      return;
    }
    startHover(card, e.clientX);
  });
  grid.addEventListener('pointerleave', stopHover);

  root.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]');
    if (act) {
      if (act.dataset.act === 'import') actions.importFolder();
      if (act.dataset.act === 'save') actions.saveProject();
      if (act.dataset.act === 'add') {
        e.stopPropagation();
        actions.addBinItem(act.dataset.path);
      }
      return;
    }
    const item = e.target.closest('[data-bin]');
    if (item) actions.selectBin(item.dataset.bin);
  });
  root.addEventListener('dblclick', (e) => {
    const item = e.target.closest('[data-bin]');
    if (item) actions.addBinItem(item.dataset.bin);
  });

  function formatDur(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return '';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function update(s) {
    const folderEl = root.querySelector('.bin-folder');
    folderEl.textContent = s.zdFilePath
      ? `${s.projectName}.zd · ${s.zdFilePath}`
      : s.projectFolder
        ? `${s.projectName} · ${s.projectFolder}`
        : 'No project folder open';
    folderEl.title = s.zdFilePath || s.projectFolder || '';

    // Avoid rebuilding the grid if media list hasn't changed; just toggle selection class.
    if (lastMediaRef === s.media) {
      if (lastSelected !== s.binSelected) {
        lastSelected = s.binSelected;
        grid.querySelectorAll('.bin-card').forEach((c) => {
          const isSel = c.dataset.bin === s.binSelected;
          c.classList.toggle('sel', isSel);
          c.setAttribute('aria-selected', isSel ? 'true' : 'false');
        });
      }
      return;
    }

    lastMediaRef = s.media;
    lastSelected = s.binSelected;
    stopHover();

    if (!s.media.length) {
      grid.innerHTML = '<div class="bin-empty"><strong>Your bin is empty</strong><span>Import a folder to add media.</span></div>';
      return;
    }

    const visible = binItems(s.media, kind.value, order.value);
    if (!visible.length) {
      grid.innerHTML = '<div class="bin-empty"><strong>No matching files</strong><span>Choose All media to see the full bin.</span></div>';
      return;
    }
    grid.innerHTML = visible.map((m) => {
      const detail = binDetail(m, order.value);
      const sel = s.binSelected === m.path ? ' sel' : '';
      const dur = formatDur(m.duration);
      const posterTime = m.duration ? Math.min(0.5, m.duration * 0.1) : 0;
      const cached = m.kind === 'video' && thumbs ? thumbs.getCached(m.path, posterTime) : null;
      const bgStyle = cached ? ` style="background-image:url('${cached}')"` : '';
      const audioBadge = m.kind === 'audio' ? '<span class="bin-audio-icon" aria-hidden="true">♪</span>' : '';
      return `<div class="bin-card${sel}" role="option" aria-selected="${sel ? 'true' : 'false'}" data-bin="${esc(m.path)}" data-kind="${esc(m.kind)}" title="${esc(m.relPath || m.name)}">
        <div class="bin-thumb${m.kind === 'audio' ? ' is-audio' : ''}"${bgStyle}>
          ${audioBadge}
          ${dur ? `<span class="bin-dur">${dur}</span>` : ''}
          <button type="button" class="bin-quick-add" data-act="add" data-path="${esc(m.path)}" title="Add to timeline at playhead">+</button>
        </div>
        <div class="bin-card-name">${esc(m.name)}</div>
        ${detail ? `<div class="bin-card-name muted">${esc(detail)}</div>` : ''}
      </div>`;
    }).join('');

    // Request poster frames asynchronously for any uncached videos.
    if (thumbs) {
      for (const m of visible) {
        if (m.kind !== 'video') continue;
        const posterTime = m.duration ? Math.min(0.5, m.duration * 0.1) : 0;
        if (thumbs.getCached(m.path, posterTime)) continue;
        thumbs.request(m.path, posterTime).then((url) => {
          if (!url || lastMediaRef !== s.media) return;
          const card = Array.from(grid.querySelectorAll('.bin-card')).find((el_) => el_.dataset.bin === m.path);
          const thumb = card && card.querySelector('.bin-thumb');
          if (thumb) thumb.style.backgroundImage = `url('${url}')`;
        });
      }
    }
    // Still images (e.g. Krea 2 generations) use the image itself as the poster.
    if (engine && engine.getMediaUrl) {
      for (const m of visible) {
        if (m.kind !== 'image') continue;
        Promise.resolve(engine.getMediaUrl(m.path)).then((url) => {
          if (!url || lastMediaRef !== s.media) return;
          const card = Array.from(grid.querySelectorAll('.bin-card')).find((el_) => el_.dataset.bin === m.path);
          const thumb = card && card.querySelector('.bin-thumb');
          if (thumb) { thumb.style.backgroundImage = `url('${url}')`; thumb.style.backgroundSize = 'cover'; thumb.style.backgroundPosition = 'center'; }
        }).catch(() => {});
      }
    }
  }

  return { el: root, update, destroy: stopHover };
}

// ---------- Viewer ----------

export function viewerPanel({ store, actions, engine }) {
  const root = el(`<div class="panel viewer">
    <div class="viewer-stage">
      <div class="viewer-frame">
        <div class="viewer-export-matte" aria-hidden="true">
          <span class="viewer-aspect-tag"></span>
        </div>
      </div>
      <div class="viewer-text muted"></div>
      <div class="viewer-transform-hud" hidden></div>
      <div class="dropper-loupe" hidden><span class="dropper-swatch"></span><span class="dropper-hex">#000000</span></div>
    </div>
    <div class="transport">
      <button data-act="play" aria-label="Play" title="Play / Pause (Space)">▶</button>
      <span class="tc"></span>
      <span class="gpu-pill muted" hidden></span>
      <span class="grow"></span>
      <span class="log" aria-live="polite"></span>
    </div>
    <div class="scrubbar" role="slider" aria-label="Scrub through the timeline" tabindex="0">
      <div class="scrub-fill"></div><div class="scrub-head"></div>
      <div class="scrub-tip" hidden></div>
    </div>
  </div>`);
  const stage = root.querySelector('.viewer-stage');
  const frame = root.querySelector('.viewer-frame');
  const aspectTag = root.querySelector('.viewer-aspect-tag');
  const bar = root.querySelector('.scrubbar');
  const tip = root.querySelector('.scrub-tip');
  const loupe = root.querySelector('.dropper-loupe');
  const loupeSwatch = root.querySelector('.dropper-swatch');
  const loupeHex = root.querySelector('.dropper-hex');
  const transformHud = root.querySelector('.viewer-transform-hud');
  let hudTimer = null;
  const gpuPill = root.querySelector('.gpu-pill');
  if (engine.getGpuInfo) {
    const raw = engine.getGpuInfo();
    if (raw) {
      const short = /NVIDIA|RTX|GTX/i.test(raw)
        ? (raw.match(/(?:RTX|GTX)\s+[0-9A-Za-z ]+/)?.[0]?.trim() || 'NVIDIA GPU')
        : /Intel/i.test(raw) ? 'Intel GPU'
        : /SwiftShader|llvmpipe|Software/i.test(raw) ? 'CPU Software WebGL'
        : raw.slice(0, 24);
      gpuPill.textContent = 'GPU: ' + short;
      gpuPill.title = raw;
      gpuPill.hidden = false;
      gpuPill.classList.toggle('is-sw', /SwiftShader|llvmpipe|Software/i.test(raw));
    }
  }

  function ensureVideoAttached() {
    if (!engine.video.isConnected || engine.video.parentElement !== frame) frame.prepend(engine.video);
    if (engine.glCanvas && (!engine.glCanvas.isConnected || engine.glCanvas.parentElement !== frame)) engine.video.after(engine.glCanvas);
    if (engine.fxOverlay && (!engine.fxOverlay.isConnected || engine.fxOverlay.parentElement !== frame)) (engine.glCanvas || engine.video).after(engine.fxOverlay);
    if (engine.overlayLayer && (!engine.overlayLayer.isConnected || engine.overlayLayer.parentElement !== frame)) (engine.fxOverlay || engine.glCanvas || engine.video).after(engine.overlayLayer);
    if (engine.statusOverlay && (!engine.statusOverlay.isConnected || engine.statusOverlay.parentElement !== frame)) (engine.overlayLayer || engine.fxOverlay || engine.glCanvas || engine.video).after(engine.statusOverlay);
  }
  ensureVideoAttached();

  // Size the white inner export frame to match exportCfg.aspect with darkened pasteboard space around it.
  function layoutExportFrame(s) {
    const cfg = (s || store.get()).exportCfg || { aspect: '16:9', resTier: '1080' };
    const parts = String(cfg.aspect || '16:9').split(':').map(Number);
    const aw = parts[0] > 0 ? parts[0] : 16;
    const ah = parts[1] > 0 ? parts[1] : 9;
    const pad = 0.84; // 16% outer pasteboard margin so clips outside the export box remain visible
    const sw = Math.max(40, stage.clientWidth * pad);
    const sh = Math.max(40, stage.clientHeight * pad);
    let fw = sw;
    let fh = (sw * ah) / aw;
    if (fh > sh) {
      fh = sh;
      fw = (sh * aw) / ah;
    }
    frame.style.width = Math.max(24, Math.round(fw)) + 'px';
    frame.style.height = Math.max(24, Math.round(fh)) + 'px';
    const dims = exportDimensions(cfg.aspect, cfg.resTier);
    aspectTag.textContent = `${cfg.aspect} · ${dims.width}×${dims.height}`;
  }

  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => layoutExportFrame()).observe(stage);
  }

  function showTransformHud(clip) {
    if (!clip) return;
    const sc = T.propValue(clip, 'scale');
    const rot = T.propValue(clip, 'rotation');
    const px = T.propValue(clip, 'posX');
    const py = T.propValue(clip, 'posY');
    transformHud.textContent = `Scale ${sc}% · Rot ${rot > 0 ? '+' : ''}${rot}° · Pos ${px > 0 ? '+' : ''}${px}%, ${py > 0 ? '+' : ''}${py}%`;
    transformHud.hidden = false;
    clearTimeout(hudTimer);
    hudTimer = setTimeout(() => { transformHud.hidden = true; }, 1300);
  }

  function targetVideoClip() {
    const s = store.get();
    const atHead = T.clipAt(s.clips.filter((c) => c.path && c.kind === 'video'), s.playhead);
    if (atHead) {
      if (s.selected !== atHead.id) actions.select(atHead.id);
      return atHead;
    }
    const sel = s.selected ? T.findClip(s.clips, s.selected) : null;
    return sel && sel.kind === 'video' ? sel : null;
  }

  // Apple Maps-style trackpad & touch gestures over the Viewer:
  // - Pinch (ctrlKey wheel, with or without Shift) -> Zoom / Scale
  // - Shift + Two-finger swipe (L/R/U/D) -> Pan Position X / Y
  // - Two-finger twist (native gesturechange / 2-pointer touch) OR Shift+Alt / R + scroll -> Rotate
  let scaleAccum = 100;
  let rotAccum = 0;
  let panXAccum = 0;
  let panYAccum = 0;
  let accumClipId = null;
  let accumTimer = null;
  let rKeyDown = false;
  let shiftKeyDown = false;
  let stageHovered = false;
  let lastScrewRotateAt = 0;

  const onKeyDownMod = (e) => {
    if (e.key === 'r' || e.key === 'R') rKeyDown = true;
    if (e.key === 'Shift') shiftKeyDown = true;
  };
  const onKeyUpMod = (e) => {
    if (e.key === 'r' || e.key === 'R') rKeyDown = false;
    if (e.key === 'Shift') shiftKeyDown = false;
  };
  window.addEventListener('keydown', onKeyDownMod);
  window.addEventListener('keyup', onKeyUpMod);

  stage.addEventListener('pointerenter', () => { stageHovered = true; });
  stage.addEventListener('pointerleave', () => { stageHovered = false; });

  // Native Linux evdev 1-finger-anchored screw rotation (one finger stays still, second orbits)
  const offTouchpadRotate = (window.zaudeTouchpad && window.zaudeTouchpad.onRotate)
    ? window.zaudeTouchpad.onRotate(({ deltaAngle }) => {
        if (!stageHovered || !Number.isFinite(deltaAngle)) return;
        const clip = targetVideoClip();
        if (!clip) return;
        lastScrewRotateAt = performance.now();
        syncAccum(clip);
        const speedMul = shiftKeyDown ? 0.5 : 1;
        rotAccum = Math.min(180, Math.max(-180, rotAccum + deltaAngle * speedMul));
        actions.transformClip(clip.id, { rotation: Math.round(rotAccum) });
        showTransformHud(T.findClip(store.get().clips, clip.id));
      })
    : null;

  function syncAccum(clip) {
    if (accumClipId !== clip.id) {
      accumClipId = clip.id;
      scaleAccum = T.propValue(clip, 'scale');
      rotAccum = T.propValue(clip, 'rotation');
      panXAccum = T.propValue(clip, 'posX');
      panYAccum = T.propValue(clip, 'posY');
    }
    clearTimeout(accumTimer);
    accumTimer = setTimeout(() => { accumClipId = null; }, 350);
  }

  stage.addEventListener('wheel', (e) => {
    // Allow pinch-to-zoom directly (e.ctrlKey) OR any Shift+trackpad gesture
    if (!e.shiftKey && !e.ctrlKey && !rKeyDown) return;
    const clip = targetVideoClip();
    if (!clip) return;
    e.preventDefault();
    const mul = e.deltaMode === 1 ? 16 : 1;
    const dx = e.deltaX * mul;
    const dy = e.deltaY * mul;
    syncAccum(clip);

    if (e.ctrlKey) {
      // Suppress accidental pinch-zoom jitter while a hardware screw-rotation is actively turning
      if (performance.now() - lastScrewRotateAt < 180) return;
      // Pinch-to-zoom: +50% faster by default (0.975), half speed when holding Shift (0.4875)
      const pinchGain = e.shiftKey ? 0.4875 : 0.975;
      scaleAccum = Math.min(400, Math.max(10, scaleAccum - dy * pinchGain));
      actions.transformClip(clip.id, { scale: Math.round(scaleAccum) });
    } else if (rKeyDown || e.altKey) {
      // Screw-rotate fallback on Linux Wayland when /dev/input isn't readable
      const d = Math.abs(dx) >= Math.abs(dy) ? dx : dy;
      const rotGain = e.shiftKey ? 0.125 : 0.25;
      rotAccum = Math.min(180, Math.max(-180, rotAccum + d * rotGain));
      actions.transformClip(clip.id, { rotation: Math.round(rotAccum) });
    } else if (e.shiftKey) {
      // Apple Maps pan: two-finger left/right/up/down moves clip position X/Y
      panXAccum = Math.min(100, Math.max(-100, panXAccum - dx * 0.14));
      panYAccum = Math.min(100, Math.max(-100, panYAccum - dy * 0.14));
      actions.transformClip(clip.id, { posX: Math.round(panXAccum), posY: Math.round(panYAccum) });
    }
    showTransformHud(T.findClip(store.get().clips, clip.id));
  }, { passive: false });

  // Native macOS/WebKit/Wayland gesture events (two-finger pinch + twist rotation like Apple Maps)
  let gestBaseScale = 100;
  let gestBaseRot = 0;
  stage.addEventListener('gesturestart', (e) => {
    const clip = targetVideoClip();
    if (!clip) return;
    e.preventDefault();
    gestBaseScale = T.propValue(clip, 'scale');
    gestBaseRot = T.propValue(clip, 'rotation');
  }, { passive: false });
  stage.addEventListener('gesturechange', (e) => {
    const clip = targetVideoClip();
    if (!clip) return;
    e.preventDefault();
    const nextScale = Math.round(Math.min(400, Math.max(10, gestBaseScale * (e.scale || 1))));
    const nextRot = Math.round(Math.min(180, Math.max(-180, gestBaseRot + (e.rotation || 0))));
    actions.transformClip(clip.id, { scale: nextScale, rotation: nextRot });
    showTransformHud(T.findClip(store.get().clips, clip.id));
  }, { passive: false });

  // Multi-touch 2-finger pinch + twist ("hold like a screw and turn") for touchscreens / raw touchpads
  const activeTouches = new Map();
  let touchStartDist = 0;
  let touchStartAngle = 0;
  let touchBaseScale = 100;
  let touchBaseRot = 0;

  stage.addEventListener('pointermove', (e) => {
    if (activeTouches.has(e.pointerId)) {
      activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activeTouches.size === 2) {
        const [p1, p2] = Array.from(activeTouches.values());
        const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        const angle = (Math.atan2(p2.y - p1.y, p2.x - p1.x) * 180) / Math.PI;
        const clip = targetVideoClip();
        if (clip && touchStartDist > 5) {
          let dAngle = angle - touchStartAngle;
          if (dAngle > 180) dAngle -= 360;
          if (dAngle < -180) dAngle += 360;
          actions.transformClip(clip.id, {
            scale: Math.round(Math.min(400, Math.max(10, touchBaseScale * (dist / touchStartDist)))),
            rotation: Math.round(Math.min(180, Math.max(-180, touchBaseRot + dAngle))),
          });
          showTransformHud(T.findClip(store.get().clips, clip.id));
        }
        return;
      }
    }
    if (!store.get().eyedropper) { loupe.hidden = true; return; }
    const picked = engine.samplePixel ? engine.samplePixel(e.clientX, e.clientY, frame) : null;
    if (!picked) { loupe.hidden = true; return; }
    const r = stage.getBoundingClientRect();
    loupe.hidden = false;
    loupe.style.left = Math.min(r.width - 92, Math.max(8, e.clientX - r.left + 14)) + 'px';
    loupe.style.top = Math.max(8, e.clientY - r.top - 34) + 'px';
    loupeSwatch.style.background = picked.hex;
    loupeHex.textContent = picked.hex.toUpperCase();
  });
  stage.addEventListener('pointerup', (e) => activeTouches.delete(e.pointerId));
  stage.addEventListener('pointercancel', (e) => activeTouches.delete(e.pointerId));
  stage.addEventListener('pointerleave', () => { loupe.hidden = true; });
  stage.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') {
      activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activeTouches.size === 2) {
        const [p1, p2] = Array.from(activeTouches.values());
        touchStartDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        touchStartAngle = (Math.atan2(p2.y - p1.y, p2.x - p1.x) * 180) / Math.PI;
        const clip = targetVideoClip();
        if (clip) {
          touchBaseScale = T.propValue(clip, 'scale');
          touchBaseRot = T.propValue(clip, 'rotation');
        }
        return;
      }
    }
    const mode = store.get().eyedropper;
    if (mode && e.button === 0) {
      e.preventDefault();
      e.stopPropagation();
      const picked = engine.samplePixel ? engine.samplePixel(e.clientX, e.clientY, frame) : null;
      loupe.hidden = true;
      actions.setEyedropper(false);
      if (picked) actions.setHslTarget(picked.hex, mode === 'add');
      return;
    }
    // Shift + drag on Viewer -> pan video X/Y directly (or Shift+Alt+drag to rotate around center)
    if (e.shiftKey && e.button === 0) {
      const clip = targetVideoClip();
      if (!clip) return;
      e.preventDefault();
      const r = frame.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      const baseX = T.propValue(clip, 'posX');
      const baseY = T.propValue(clip, 'posY');
      const baseRot = T.propValue(clip, 'rotation');
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const startAngle = (Math.atan2(startY - cy, startX - cx) * 180) / Math.PI;
      const rotateMode = e.altKey || rKeyDown;
      stage.classList.add('transform-drag');
      const move = (ev) => {
        if (rotateMode) {
          const curAngle = (Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180) / Math.PI;
          let d = curAngle - startAngle;
          if (d > 180) d -= 360;
          if (d < -180) d += 360;
          actions.transformClip(clip.id, { rotation: Math.round(Math.min(180, Math.max(-180, baseRot + d))) });
        } else {
          const dxPct = r.width > 0 ? ((ev.clientX - startX) / r.width) * 100 : 0;
          const dyPct = r.height > 0 ? ((ev.clientY - startY) / r.height) * 100 : 0;
          actions.transformClip(clip.id, {
            posX: Math.round(Math.min(100, Math.max(-100, baseX + dxPct))),
            posY: Math.round(Math.min(100, Math.max(-100, baseY + dyPct))),
          });
        }
        showTransformHud(T.findClip(store.get().clips, clip.id));
      };
      const up = () => {
        stage.classList.remove('transform-drag');
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    }
  });

  function timeFromX(clientX) {
    const r = bar.getBoundingClientRect();
    if (r.width <= 0) return 0;
    const end = T.projectEnd(store.get().clips);
    const f = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    return { t: f * end, f };
  }

  bar.addEventListener('pointermove', (e) => {
    const { t, f } = timeFromX(e.clientX);
    tip.hidden = false;
    tip.textContent = T.timecode(t);
    tip.style.left = (f * 100) + '%';
  });
  bar.addEventListener('pointerleave', () => { tip.hidden = true; });
  bar.addEventListener('pointerdown', (e) => {
    try { bar.setPointerCapture(e.pointerId); } catch { /* synthetic events have no pointer */ }
    actions.seekTo(timeFromX(e.clientX).t);
    const move = (ev) => actions.seekTo(timeFromX(ev.clientX).t);
    const up = () => {
      bar.removeEventListener('pointermove', move);
      bar.removeEventListener('pointerup', up);
      bar.removeEventListener('pointercancel', up);
    };
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', up);
    bar.addEventListener('pointercancel', up);
  });
  bar.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); actions.stepBy(e.shiftKey ? -1 : -1 / T.FPS); }
    if (e.key === 'ArrowRight') { e.preventDefault(); actions.stepBy(e.shiftKey ? 1 : 1 / T.FPS); }
  });
  root.querySelector('[data-act="play"]').addEventListener('click', () => actions.togglePlay());

  function timeText(s) {
    return T.timecode(s.playhead) + ' / ' + T.timecode(T.projectEnd(s.clips));
  }

  function updateTime(s) {
    root.querySelector('.tc').textContent = timeText(s);
    const end = T.projectEnd(s.clips);
    const f = end ? Math.min(1, Math.max(0, s.playhead / end)) : 0;
    root.querySelector('.scrub-fill').style.width = (f * 100) + '%';
    root.querySelector('.scrub-head').style.left = (f * 100) + '%';
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', String(Math.round(end * 100) / 100));
    bar.setAttribute('aria-valuenow', String(Math.round(s.playhead * 100) / 100));
  }

  function update(s) {
    ensureVideoAttached();
    layoutExportFrame(s);
    stage.classList.toggle('eyedropper-on', Boolean(s.eyedropper));
    if (!s.eyedropper) loupe.hidden = true;
    const btn = root.querySelector('[data-act="play"]');
    btn.textContent = s.playing ? '❚❚' : '▶';
    btn.setAttribute('aria-label', s.playing ? 'Pause' : 'Play');
    const c = T.clipAt(s.clips, s.playhead);
    const labelEl = root.querySelector('.viewer-text');
    if (c && c.generating) {
      const stepInfo = c.step >= 1 && c.totalSteps ? `Step ${c.step}/${c.totalSteps}` : (c.progress != null ? `${Math.round(c.progress * 100)}%` : 'Starting…');
      const etaInfo = c.etaSec > 0 ? ` · ~${Math.max(1, Math.round(c.etaSec))}s left` : '';
      const pct = c.progress != null ? Math.max(4, Math.min(100, Math.round(c.progress * 100))) : 12;
      if (c.previewUrl) {
        labelEl.innerHTML = `<img class="viewer-gen-preview" src="${esc(c.previewUrl)}" alt="Live generation preview"><span class="viewer-gen-tag">#${c.queuePos || 1} · ${esc(stepInfo)}${esc(etaInfo)}</span>`;
        labelEl.className = 'viewer-text viewer-gen-wrap';
      } else {
        labelEl.innerHTML = `<div class="viewer-gen-hud"><div class="viewer-gen-hud-title">✨ ${esc(c.name)}</div><div class="viewer-gen-hud-sub">#${c.queuePos || 1} · ${esc(stepInfo)}${esc(etaInfo)}</div><div class="viewer-gen-hud-bar"><span style="width:${pct}%"></span></div></div>`;
        labelEl.className = 'viewer-text viewer-gen-wrap';
      }
    } else if (c && !c.path) {
      labelEl.textContent = c.name;
      labelEl.className = 'viewer-text viewer-badge';
    } else if (!c) {
      labelEl.textContent = 'No clip at playhead';
      labelEl.className = 'viewer-text muted';
    } else {
      labelEl.textContent = '';
      labelEl.className = 'viewer-text';
    }
    const logEl = root.querySelector('.log');
    logEl.textContent = s.log;
    logEl.title = s.log;
    updateTime(s);
  }

  return {
    el: root,
    update,
    updateTime,
    destroy() {
      window.removeEventListener('keydown', onKeyDownMod);
      window.removeEventListener('keyup', onKeyUpMod);
      if (offTouchpadRotate) offTouchpadRotate();
    },
  };
}

// ---------- Timeline ----------

export function timelinePanel({ store, actions, thumbs, waveforms }) {
  const root = el(`<div class="panel timeline">
    <div class="tl-body">
      <div class="scroller">
        <div class="tl-grid">
          <div class="tl-corner"></div>
          <div class="ruler" aria-label="Ruler. Click to move the playhead."></div>
          <div class="labels"></div>
          <div class="canvas">
            <div class="beat-grid" aria-hidden="true"></div>
            <div class="tracks"></div>
            <div class="playhead" aria-hidden="true"></div>
            <div class="marquee" hidden aria-hidden="true"></div>
          </div>
        </div>
      </div>
    </div>
    <div class="tl-bar">
      <button data-act="undo" aria-label="Undo" title="Undo (Ctrl+Z)">↶ Undo</button>
      <button data-act="redo" aria-label="Redo" title="Redo (Ctrl+Y or Ctrl+Shift+Z)">↷ Redo</button>
      <span class="sep"></span>
      <button data-act="split" title="Split at playhead (S)">✂ Split</button>
      <button data-act="trim" title="Trim end to playhead">Trim</button>
      <button data-act="delete" title="Delete (Delete key)">Delete</button>
      <button data-act="duplicate" title="Duplicate">Duplicate</button>
      <button data-act="select-forward" title="Select this clip and everything to its right on all tracks (A) · Shift+click or Shift+A: this track only · then drag, or Alt+←/→ to move them together">⇥ Select →</button>
      <button data-act="lock" title="Lock / unlock the selected clips so they can't be moved, trimmed, split or deleted (L)">🔒 Lock</button>
      <button data-act="snap" class="snap-btn" title="Magnetic snap (clips & beats)">Snap</button>
      <button data-act="add-video-track" title="Add a new Video track row">+V</button>
      <button data-act="add-audio-track" title="Add a new Audio track row">+A</button>
      <span class="sep"></span>
      <button data-act="detect-beats" class="beats-btn" title="Detect tempo, downbeats & beat markers from audio">♫ Beats</button>
      <span class="beat-ctl" hidden>
        <input type="number" class="beat-bpm" min="30" max="300" step="0.5" title="BPM" aria-label="BPM">
        <button data-act="beat-nudge-l" title="Nudge beat grid −10 ms">−10ms</button>
        <button data-act="beat-nudge-r" title="Nudge beat grid +10 ms">+10ms</button>
        <button data-act="beat-sub" class="beat-sub-btn" title="Cycle beat subdivisions (1×, 2×, 4×)">2×</button>
        <button data-act="beat-add-marker" title="Add beat marker at playhead (M)">+M</button>
        <button data-act="beat-clear" title="Clear beat grid & markers">×</button>
      </span>
      <span class="sep"></span>
      <button data-act="zoomOut" aria-label="Zoom out" title="Zoom out (−)">−</button>
      <button data-act="zoomIn" aria-label="Zoom in" title="Zoom in (+)">+</button>
      <button data-act="fit" title="Fit the whole timeline">Fit</button>
      <div class="grow"></div>
      <span class="muted tl-info"></span>
    </div>
  </div>`);
  const scroller = root.querySelector('.scroller');
  const labelsEl = root.querySelector('.labels');
  const canvas = root.querySelector('.canvas');
  const beatGridEl = root.querySelector('.beat-grid');
  const ruler = root.querySelector('.ruler');
  const tracks = root.querySelector('.tracks');
  const playhead = root.querySelector('.playhead');
  const marquee = root.querySelector('.marquee');
  const beatCtl = root.querySelector('.beat-ctl');
  const beatBpmInput = root.querySelector('.beat-bpm');
  const beatSubBtn = root.querySelector('.beat-sub-btn');
  let lastTimelineKey = '';

  beatBpmInput.addEventListener('change', () => {
    const val = Number(beatBpmInput.value);
    if (Number.isFinite(val) && val >= 30 && val <= 300) {
      actions.setBeatGrid({ bpm: val, enabled: true });
    }
  });

  labelsEl.addEventListener('click', (e) => {
    const lbl = e.target.closest('.tlbl[data-arm-track]');
    if (!lbl) return;
    actions.armTrack(lbl.dataset.armTrack);
  });

  root.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]');
    if (act) {
      const a = act.dataset.act;
      if (a === 'zoomIn') return actions.zoomIn();
      if (a === 'zoomOut') return actions.zoomOut();
      if (a === 'fit') return actions.fit(Math.max(200, scroller.clientWidth - 86));
      if (a === 'snap') return actions.toggleSnap();
      if (a === 'undo') return actions.undo();
      if (a === 'redo') return actions.redo();
      if (a === 'split') return actions.split();
      if (a === 'trim') return actions.trim();
      if (a === 'delete') return actions.deleteSelected();
      if (a === 'duplicate') return actions.duplicate();
      if (a === 'select-forward') return actions.selectForward(Boolean(e && e.shiftKey));
      if (a === 'lock') return actions.toggleLock();
      if (a === 'add-video-track') return actions.addTrack('video');
      if (a === 'add-audio-track') return actions.addTrack('audio');
      if (a === 'detect-beats') return actions.detectBeats();
      if (a === 'beat-nudge-l') {
        const b = store.get().beats || T.defaultBeats();
        return actions.setBeatGrid({ offset: Math.max(0, (b.offset || 0) - 0.01) });
      }
      if (a === 'beat-nudge-r') {
        const b = store.get().beats || T.defaultBeats();
        return actions.setBeatGrid({ offset: (b.offset || 0) + 0.01 });
      }
      if (a === 'beat-sub') {
        const b = store.get().beats || T.defaultBeats();
        const order = [1, 2, 4];
        const nextSub = order[(order.indexOf(b.subdivisions || 2) + 1) % order.length];
        return actions.setBeatGrid({ subdivisions: nextSub });
      }
      if (a === 'beat-add-marker') return actions.addBeatMarker();
      if (a === 'beat-clear') return actions.clearBeats();
      return;
    }
  });

  // scrubbing on the ruler and empty track space
  function scrubTo(e) {
    const s = store.get();
    const rect = canvas.getBoundingClientRect();
    const t = (e.clientX - rect.left) / s.pps;
    actions.seekTo(actions.snapTime(t, s.pps));
  }
  function startScrub(e) {
    if (e.button !== 0) return;
    if (e.target.closest('[data-clip]')) return;
    e.preventDefault();
    scrubTo(e);
    const move = (ev) => scrubTo(ev);
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }
  ruler.addEventListener('pointerdown', (e) => {
    const markerEl = e.target.closest('[data-beat-marker]');
    if (markerEl && e.button === 0) {
      e.preventDefault();
      e.stopPropagation();
      const markerId = markerEl.dataset.beatMarker;
      const move = (ev) => {
        const s = store.get();
        const rect = canvas.getBoundingClientRect();
        const t = Math.max(0, (ev.clientX - rect.left) / s.pps);
        actions.moveBeatMarker(markerId, t, true);
      };
      const up = (ev) => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        const s = store.get();
        const rect = canvas.getBoundingClientRect();
        const t = Math.max(0, (ev.clientX - rect.left) / s.pps);
        actions.moveBeatMarker(markerId, t, false);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
      return;
    }
    startScrub(e);
  });
  ruler.addEventListener('dblclick', (e) => {
    const markerEl = e.target.closest('[data-beat-marker]');
    if (markerEl) {
      e.preventDefault();
      actions.removeBeatMarker(markerEl.dataset.beatMarker);
    }
  });
  ruler.addEventListener('contextmenu', (e) => {
    const markerEl = e.target.closest('[data-beat-marker]');
    if (markerEl) {
      e.preventDefault();
      actions.removeBeatMarker(markerEl.dataset.beatMarker);
    }
  });

  // right-click context menu on clips (Separate Audio Track, Mute, Split, Duplicate, Delete)
  let ctxMenu = null;
  function closeCtxMenu() {
    if (ctxMenu) { ctxMenu.remove(); ctxMenu = null; }
    document.removeEventListener('pointerdown', outsideCtxClose, true);
    document.removeEventListener('keydown', escCtxClose);
  }
  function outsideCtxClose(e) {
    if (ctxMenu && !ctxMenu.contains(e.target)) closeCtxMenu();
  }
  function escCtxClose(e) {
    if (e.key === 'Escape') closeCtxMenu();
  }

  tracks.addEventListener('contextmenu', (e) => {
    const blk = e.target.closest('.blk[data-clip]');
    if (!blk) return;
    e.preventDefault();
    closeCtxMenu();
    const clipId = blk.dataset.clip;
    const preSel = store.get().selectedIds || [];
    if (!preSel.includes(clipId)) actions.select(clipId);
    const sNow = store.get();
    const clip = T.findClip(sNow.clips, clipId);
    if (!clip) return;

    const selIds = sNow.selectedIds && sNow.selectedIds.length ? sNow.selectedIds : (sNow.selected ? [sNow.selected] : []);
    const selVideoClips = selIds
      .map((id) => T.findClip(sNow.clips, id))
      .filter((c) => c && c.kind === 'video' && c.path)
      .sort((a, b) => a.start - b.start);
    const selAudioClips = selIds
      .map((id) => T.findClip(sNow.clips, id))
      .filter((c) => c && c.kind === 'audio' && c.path);
    const canPairLipSync = selVideoClips.length === 1 && selAudioClips.length === 1 && Boolean(window.zaudeAI && window.zaudeAI.lipSyncClip);
    const canFrameToFrame = selVideoClips.length === 2 && Boolean(window.zaudeAI && window.zaudeAI.extractFrame);

    const isVideo = clip.kind === 'video';
    const canFrameContinue = isVideo && Boolean(clip.path) && Boolean(window.__zaudeOpenFrameContinue);
    const upscaleTargets = selVideoClips.length ? selVideoClips : (isVideo && clip.path ? [clip] : []);
    const canUpscale = upscaleTargets.length > 0 && Boolean(window.zaudeAI && window.zaudeAI.upscaleClips);
    const upCaps = window.__zaudeUpscaleCaps || { hasSeedVR2: false, hasSpan: false };
    if (canUpscale && !window.__zaudeUpscaleCapsLoaded && window.zaudeAI && window.zaudeAI.upscaleCapabilities) {
      window.__zaudeUpscaleCapsLoaded = true;
      window.zaudeAI.upscaleCapabilities().then((c) => { if (c) window.__zaudeUpscaleCaps = c; }).catch(() => {});
    }
    const fastUpLabel = upCaps.hasSpan ? '⚡ Fast 2× Upscale · SPAN' : '⚡ Fast 2× Upscale · RealESRGAN';
    const upSuffix = upscaleTargets.length > 1 ? ` (${upscaleTargets.length} clips)` : '';
    const isMedia = isVideo || clip.kind === 'audio';
    const isAudioWithPath = clip.kind === 'audio' && Boolean(clip.path);
    const canSeparate = isVideo && clip.hasAudio === true && !clip.muted;
    const sepReason = !isVideo ? '' : clip.hasAudio !== true ? ' (no audio)' : clip.muted ? ' (already separated / muted)' : '';

    ctxMenu = document.createElement('div');
    ctxMenu.className = 'menu clip-ctx-menu';
    ctxMenu.setAttribute('role', 'menu');
    ctxMenu.innerHTML = `
      <div class="menu-title">${esc(selVideoClips.length >= 2 ? `${selVideoClips.length} video clips selected` : clip.name)}</div>
      ${isAudioWithPath ? '<button role="menuitem" data-ctx="change-voice" class="menu-voice-purple">🎙️ Change Voice</button>' : ''}
      ${isAudioWithPath ? '<div class="menu-sep"></div>' : ''}
      ${canFrameToFrame ? '<button role="menuitem" data-ctx="frame-to-frame" class="menu-ai">✨ FrameToFrame</button>' : ''}
      ${canFrameContinue ? `<button role="menuitem" data-ctx="frame-continue" class="menu-ai">✨ FrameContinue${clip.latent ? ' (latent)' : ''}</button>` : ''}
      ${(isVideo && clip.path) ? '<button role="menuitem" data-ctx="stylize-clip" class="menu-ai">🎨 Stylize / Edit Clip</button>' : ''}
      ${(isVideo && clip.path && window.zaudeAI && window.zaudeAI.denoUpscaleTake) ? `<button role="menuitem" data-ctx="upscale-deno" class="menu-ai">🚀 Upscale / Refine (DENO Latent)…${clip.latent ? ' (latent)' : ''}</button>` : ''}
      ${canUpscale ? `<button role="menuitem" data-ctx="upscale-refmod" class="menu-ai">✨ Upscale &amp; Fix Faces · 640p${upSuffix}</button>` : ''}
      ${canUpscale ? `<button role="menuitem" data-ctx="upscale-esrgan" class="menu-ai">${fastUpLabel}${upSuffix}</button>` : ''}
      ${(canUpscale && upCaps.hasSeedVR2) ? `<button role="menuitem" data-ctx="upscale-seedvr2" class="menu-ai">💎 Hero Diffusion Upscale · SeedVR2 1080p${upSuffix}</button>` : ''}
      ${canPairLipSync ? `<button role="menuitem" data-ctx="lipsync-pair" class="menu-ai">🗣️ Lip-Sync "${esc(selVideoClips[0].name)}" to "${esc(selAudioClips[0].name)}"</button>` : ''}
      ${canFrameContinue ? '<button role="menuitem" data-ctx="lipsync-clip" class="menu-ai">🗣️ Reuse &amp; Lip-Sync Clip (pick audio…)</button>' : ''}
      ${(canFrameToFrame || canFrameContinue || canUpscale) ? '<div class="menu-sep"></div>' : ''}
      ${isVideo ? `<button role="menuitem" data-ctx="separate" ${canSeparate ? '' : 'disabled'}>Separate Audio Track${sepReason}</button>` : ''}
      ${isMedia ? `<button role="menuitem" data-ctx="mute">${clip.muted ? 'Unmute audio' : 'Mute audio'}</button>` : ''}
      <button role="menuitem" data-ctx="select-forward">⇥ Select this &amp; everything to the right</button>
      <button role="menuitem" data-ctx="select-forward-track">⇥ …on this track only</button>
      <button role="menuitem" data-ctx="lock">${clip.locked ? '🔓 Unlock clip' : '🔒 Lock clip'}</button>
      <button role="menuitem" data-ctx="split">Split at playhead</button>
      <button role="menuitem" data-ctx="duplicate">Duplicate</button>
      <div class="menu-sep"></div>
      <button role="menuitem" data-ctx="ripple" title="Everything to the right moves left, with its sound">Ripple delete <small>Shift+Del</small></button>
      <button role="menuitem" data-ctx="delete" class="danger">Delete clip</button>
    `;
    document.body.appendChild(ctxMenu);
    const w = ctxMenu.offsetWidth;
    const h = ctxMenu.offsetHeight;
    ctxMenu.style.left = Math.max(8, Math.min(e.clientX, window.innerWidth - w - 8)) + 'px';
    ctxMenu.style.top = Math.max(8, Math.min(e.clientY, window.innerHeight - h - 8)) + 'px';

    ctxMenu.addEventListener('click', async (ev) => {
      const btn = ev.target.closest('[data-ctx]');
      if (!btn || btn.disabled) return;
      const act = btn.dataset.ctx;
      closeCtxMenu();
      if ((act === 'change-voice' || act === 'xvasynth-voice') && clip.kind === 'audio' && clip.path) {
        if (window.__zaudeOpenXvaSynth) window.__zaudeOpenXvaSynth(clip);
        return;
      }
      if (act === 'upscale-deno' && clip.path) {
        const { openDenoUpscaleModal } = await import('./deno-upscale-ui.js');
        await openDenoUpscaleModal({ clip, actions });
        return;
      }
      if ((act === 'upscale-refmod' || act === 'upscale-esrgan' || act === 'upscale-seedvr2') && upscaleTargets.length) {
        const method = act === 'upscale-esrgan' ? 'esrgan-2x' : (act === 'upscale-seedvr2' ? 'seedvr2-1080p' : 'refmod-refine');
        const quality = act === 'upscale-seedvr2' ? '1080' : '640';
        const payloadClips = upscaleTargets.map((c) => ({
          clipId: c.id,
          path: c.path,
          start: 0, // the whole file, so that trimmed ends can still be pulled out again afterwards
          end: Number(c.srcDur) || (Number(c.srcIn) || 0) + (Number(c.dur) || 5) * (c.speed || 1),
        }));
        const modeLabel = method === 'esrgan-2x' ? 'Fast 2× Upscale' : (method === 'seedvr2-1080p' ? 'SeedVR2 1080p Diffusion VSR' : 'RefMod Face-Fix & Upscale (640p)');
        actions.log(`Queueing ${payloadClips.length} clip(s) for ${modeLabel}…`);
        const res = await window.zaudeAI.upscaleClips({ clips: payloadClips, method, quality });
        if (res && res.ok && Array.isArray(res.jobs)) {
          for (const j of res.jobs) {
            actions.generationEvent({
              type: 'start',
              id: j.id,
              replaceClipId: j.clipId,
              queuePos: j.queuePos,
              progress: 0.05,
              label: `Queued #${j.queuePos}: ${method === 'esrgan-2x' ? 'Fast 2× Upscale' : 'RefMod Face-Fix 640p'}…`,
            });
          }
        } else {
          actions.log(`Upscale failed: ${(res && res.error) || 'unknown error'}`);
        }
      } else if (act === 'frame-continue' && clip.path) {
        const srcIn = Math.max(0, Number(clip.srcIn) || 0);
        const clipSpan = (Number(clip.dur) || 1) * (clip.speed || 1);
        const tEnd = Math.max(srcIn + 0.1, srcIn + clipSpan - 0.05);
        const srcDur = Number(clip.srcDur) || 0;
        const isTrimmedEnd = srcDur > 0 && (srcIn + clipSpan < srcDur - 0.18);
        actions.log(isTrimmedEnd
          ? `Trimming ${clip.name} to ${(srcIn + clipSpan).toFixed(2)}s for FrameContinue…`
          : `Preparing FrameContinue from ${clip.name}…`);

        const [lastFrameRes, latentRes, trimmedRes] = await Promise.all([
          window.zaudeAI && window.zaudeAI.extractFrame
            ? window.zaudeAI.extractFrame({ filePath: clip.path, timeSec: tEnd, tag: 'continue_first' })
            : Promise.resolve({ ok: false }),
          window.zaudeAI && window.zaudeAI.clipLatent
            ? window.zaudeAI.clipLatent(clip.path)
            : Promise.resolve({ ok: true, latent: clip.latent || '', label: clip.latentLabel || '', quality: '' }),
          isTrimmedEnd && window.zaudeAI && window.zaudeAI.trimSeedClip
            ? window.zaudeAI.trimSeedClip({ filePath: clip.path, startSec: srcIn, endSec: srcIn + clipSpan })
            : Promise.resolve(null),
        ]);
        if (window.__zaudeOpenFrameContinue) {
          const useTrimmed = Boolean(isTrimmedEnd && trimmedRes && trimmedRes.ok && trimmedRes.path);
          window.__zaudeOpenFrameContinue({
            seedVideo: useTrimmed ? trimmedRes.path : clip.path,
            // If user trimmed off the end of the clip, do NOT use the full untrimmed saved latent
            // (which still contains the cut-off ending) — use the trimmed video tail instead!
            latent: useTrimmed ? '' : ((latentRes && latentRes.latent) || clip.latent || ''),
            latentLabel: useTrimmed
              ? `${clip.name.replace(/\.[^.]+$/, '')} (trimmed @ ${clipSpan.toFixed(1)}s)`
              : ((latentRes && latentRes.label) || clip.latentLabel || ''),
            quality: (latentRes && latentRes.quality) || '',
            clipName: useTrimmed ? `${clip.name.replace(/\.[^.]+$/, '')} (trimmed ${clipSpan.toFixed(1)}s)` : clip.name,
            firstFrame: lastFrameRes && lastFrameRes.ok ? lastFrameRes : null,
            insertAt: T.clipEnd(clip),
          });
        }
      } else if (act === 'stylize-clip' && clip.path) {
        if (window.__zaudeOpenStylize) {
          const url = await engine.getMediaUrl(clip.path);
          const srcDur = Number(clip.srcDur) || Number(clip.dur) || 10;
          const segStart = Math.max(0, Math.round((Number(clip.srcIn) || 0) * 100) / 100);
          const segEnd = Math.min(srcDur, Math.round((segStart + Math.min(clip.dur || 5, 7)) * 100) / 100);
          window.__zaudeOpenStylize({
            clipId: clip.id,
            name: clip.name,
            path: clip.path,
            url,
            srcDur,
            start: segStart,
            end: Math.max(segStart + 0.5, segEnd),
          });
        }
      } else if (act === 'frame-to-frame' && selVideoClips.length === 2) {
        const [c1, c2] = selVideoClips;
        actions.log('Extracting First & Last frames for FrameToFrame…');
        const t1 = Math.max(0, (Number(c1.srcIn) || 0) + (Number(c1.dur) || 1) * (c1.speed || 1) - 0.05);
        const t2 = Math.max(0, Number(c2.srcIn) || 0);
        const [f1, f2] = await Promise.all([
          window.zaudeAI.extractFrame({ filePath: c1.path, timeSec: t1, tag: 'fl2v_first' }),
          window.zaudeAI.extractFrame({ filePath: c2.path, timeSec: t2, tag: 'fl2v_last' }),
        ]);
        if (!f1.ok || !f2.ok) {
          actions.log('Could not extract frames: ' + (f1.error || f2.error || 'unknown error'));
          return;
        }
        const gap = c2.start - T.clipEnd(c1);
        const seconds = gap >= 1 ? Math.min(15, Math.round(gap)) : 4;
        const insertAt = gap >= 0.5 ? T.clipEnd(c1) : T.clipEnd(c1);
        if (window.__zaudeOpenFrameToFrame) {
          window.__zaudeOpenFrameToFrame({ firstFrame: f1, lastFrame: f2, seconds, insertAt });
        }
      } else if (act === 'lipsync-pair' && canPairLipSync) {
        const vClip = selVideoClips[0];
        const aClip = selAudioClips[0];
        actions.log(`🗣️ Lip-syncing "${vClip.name}" (${(vClip.speed || 1).toFixed(2)}×) to "${aClip.name}" (${aClip.dur.toFixed(2)}s) on Tranklena…`);
        const res = await window.zaudeAI.lipSyncClip({
          videoPath: vClip.path,
          videoSrcIn: Number(vClip.srcIn) || 0,
          videoDur: Number(vClip.dur) || 0,
          videoSpeed: Number(vClip.speed) || 1,
          audioPath: aClip.path,
          audioSrcIn: Number(aClip.srcIn) || 0,
          audioDur: Number(aClip.dur) || 0,
          roomPreset: vClip.roomPreset || aClip.roomPreset || 'none',
          roomIntensity: vClip.roomIntensity != null ? vClip.roomIntensity : 1.0,
        });
        if (res && res.ok && res.output) {
          actions.replaceClipWithSynced({ clipId: vClip.id, path: res.output, url: res.url, dur: res.dur || aClip.dur });
        } else {
          actions.log(`Lip-sync failed: ${(res && res.error) || 'unknown error'}`);
        }
      } else if (act === 'lipsync-clip' && window.zaudeAI && window.zaudeAI.pickAudioFile && window.zaudeAI.lipSyncClip) {
        const picked = await window.zaudeAI.pickAudioFile();
        if (!picked || picked.canceled || !picked.path) return;
        actions.log(`🗣️ Lip-syncing "${clip.name}" to "${picked.name}" on Tranklena…`);
        const res = await window.zaudeAI.lipSyncClip({
          videoPath: clip.path,
          audioPath: picked.path,
          loopMode: 'ping-pong',
          roomPreset: clip.roomPreset || 'none',
          roomIntensity: clip.roomIntensity != null ? clip.roomIntensity : 1.0,
        });
        if (!res || !res.ok) {
          actions.log('Lip-Sync failed: ' + ((res && res.error) || 'unknown error'));
          return;
        }
        actions.addBinItem({ name: res.name, path: res.output, url: res.url, kind: 'video', hasAudio: true, hasVideo: true });
        actions.log(`✅ Lip-Sync finished (${res.engine}) -> added "${res.name}" to Bin!`);
      } else if (act === 'separate') actions.detach();
      else if (act === 'mute') {
        const s = store.get();
        const cur = T.findClip(s.clips, clipId);
        if (cur) actions.commitClips(T.setFlag(s.clips, cur.id, 'muted', !cur.muted), (cur.muted ? 'Unmuted ' : 'Muted ') + cur.name);
      } else if (act === 'split') actions.split();
      else if (act === 'select-forward') actions.selectForward(false);
      else if (act === 'select-forward-track') actions.selectForward(true);
      else if (act === 'lock') {
        const s = store.get();
        // Lock the whole selection when the clicked clip is part of it, else just that clip.
        if (!(s.selectedIds || []).includes(clipId)) store.set({ selected: clipId, selectedIds: [clipId] });
        actions.toggleLock();
      }
      else if (act === 'duplicate') actions.duplicate();
      else if (act === 'ripple') actions.ripple();
      else if (act === 'delete') actions.deleteSelected();
    });
    setTimeout(() => {
      document.addEventListener('pointerdown', outsideCtxClose, true);
      document.addEventListener('keydown', escCtxClose);
    }, 0);
  });

  // AutoCAD-style marquee box select on empty track space (L->R blue = window, R->L green = crossing)
  // and direct drag to move a single clip or all selected clips, or drag right edge to trim.
  tracks.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const blk = e.target.closest('[data-clip]');

    if (!blk) {
      e.preventDefault();
      const x0 = e.clientX;
      const y0 = e.clientY;
      const additive = e.shiftKey;
      const baseIds = additive ? [...(store.get().selectedIds || [])] : [];
      let draggingBox = false;
      let matchedIds = [];
      let mode = 'window';

      const updateBox = (ev) => {
        const dx = ev.clientX - x0;
        const dy = ev.clientY - y0;
        if (!draggingBox && Math.hypot(dx, dy) < 4) return;
        draggingBox = true;
        mode = ev.clientX >= x0 ? 'window' : 'crossing';

        const cRect = canvas.getBoundingClientRect();
        const leftPx = Math.min(x0, ev.clientX) - cRect.left;
        const topPx = Math.min(y0, ev.clientY) - cRect.top;
        const widthPx = Math.abs(ev.clientX - x0);
        const heightPx = Math.abs(ev.clientY - y0);

        marquee.hidden = false;
        marquee.className = 'marquee ' + (mode === 'window' ? 'marquee-window' : 'marquee-crossing');
        marquee.style.left = leftPx + 'px';
        marquee.style.top = topPx + 'px';
        marquee.style.width = widthPx + 'px';
        marquee.style.height = heightPx + 'px';

        const blkEls = Array.from(tracks.querySelectorAll('.blk[data-clip]'));
        const rects = blkEls.map((el_) => {
          const r = el_.getBoundingClientRect();
          return { id: el_.dataset.clip, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        });
        const box = { left: x0, right: ev.clientX, top: y0, bottom: ev.clientY };
        const hits = T.selectByBox(rects, box, mode);
        matchedIds = additive ? [...new Set([...baseIds, ...hits])] : hits;
        const hitSet = new Set(matchedIds);
        blkEls.forEach((el_) => el_.classList.toggle('sel', hitSet.has(el_.dataset.clip)));
      };

      const finishBox = () => {
        window.removeEventListener('pointermove', updateBox);
        window.removeEventListener('pointerup', finishBox);
        window.removeEventListener('pointercancel', finishBox);
        marquee.hidden = true;
        if (draggingBox) {
          const label = mode === 'window' ? 'Window' : 'Crossing';
          const msg = matchedIds.length
            ? `Selected ${matchedIds.length} clip${matchedIds.length === 1 ? '' : 's'} (${label})`
            : 'Selection cleared';
          actions.selectMany(matchedIds, msg);
        } else {
          actions.select(null);
          scrubTo(e);
        }
      };

      window.addEventListener('pointermove', updateBox);
      window.addEventListener('pointerup', finishBox);
      window.addEventListener('pointercancel', finishBox);
      return;
    }

    const clipId = blk.dataset.clip;
    const fadeHandle = e.target.closest('.blk-fade');
    if (fadeHandle) {
      e.preventDefault();
      e.stopPropagation();
      const edge = fadeHandle.dataset.fade;
      const rect = blk.getBoundingClientRect();
      const applyFade = (ev, live) => {
        const s = store.get();
        const clip = T.findClip(s.clips, clipId);
        if (!clip) return;
        const px = edge === 'in' ? (ev.clientX - rect.left) : (rect.right - ev.clientX);
        const durSec = Math.max(0, Math.min(clip.dur, px / s.pps));
        actions.setClipFade(clipId, edge, durSec, live);
      };
      applyFade(e, true);
      const move = (ev) => applyFade(ev, true);
      const up = (ev) => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        applyFade(ev, false);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
      return;
    }

    // Alt + Click on a media clip drops a volume keyframe at that exact time and vertical height.
    if (e.altKey) {
      const s = store.get();
      const clip = T.findClip(s.clips, clipId);
      if (clip && (clip.kind === 'audio' || clip.kind === 'video')) {
        e.preventDefault();
        e.stopPropagation();
        const rect = blk.getBoundingClientRect();
        const fracX = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
        const fracY = Math.max(0, Math.min(1, 1 - (e.clientY - rect.top) / Math.max(1, rect.height)));
        actions.select(clipId);
        actions.upsertVolumeKeyframe(clipId, fracX * clip.dur, fracY * 2);
        return;
      }
    }

    const trimHandle = e.target.closest('.blk-handle');
    const isTrim = Boolean(trimHandle);
    const trimSide = trimHandle && trimHandle.dataset.trim === 'left' ? 'left' : 'right';
    const curSel = store.get().selectedIds || [];

    if ((e.shiftKey || e.ctrlKey || e.metaKey) && !isTrim) {
      actions.toggleSelect(clipId);
      return;
    }

    const alreadyInGroup = curSel.length > 1 && curSel.includes(clipId);
    if (!alreadyInGroup) actions.select(clipId);

    const x0 = e.clientX;
    const y0 = e.clientY;
    const initClip = T.findClip(store.get().clips, clipId);
    const start0 = initClip ? initClip.start : 0;
    const end0 = initClip ? T.clipEnd(initClip) : 0;
    const track0 = initClip ? initClip.track : 'V1';
    let lastX = x0;
    let moved = false;
    let airGhosts = null; // floating ("in the air") drag preview nodes
    let pendingDrop = null; // { next, msg, valid }

    const findTrackRow = (trackId) => tracks.querySelector(`.trk[data-track="${CSS.escape(trackId)}"]`);
    const findTrackUnderY = (clientY) => {
      for (const row of tracks.querySelectorAll('.trk[data-track]')) {
        const r = row.getBoundingClientRect();
        if (clientY >= r.top && clientY <= r.bottom) return row.dataset.track;
      }
      return null;
    };

    const cleanupAir = () => {
      if (airGhosts) {
        for (const g of airGhosts) g.el.remove();
        airGhosts = null;
      }
      tracks.querySelectorAll('.blk.drag-origin').forEach((b) => b.classList.remove('drag-origin'));
      pendingDrop = null;
    };

    const move = (ev) => {
      const dx = ev.clientX - lastX;
      if (!moved && Math.abs(ev.clientX - x0) < 3 && Math.abs(ev.clientY - y0) < 6) return;
      moved = true;
      lastX = ev.clientX;
      const s = store.get();
      const clip = T.findClip(s.clips, clipId);
      if (!clip) return;
      const dt = dx / s.pps;
      if (isTrim) {
        // Trim from the un-snapped pointer position, then snap the moving edge to nearby clip edges
        // (same track first) so a trimmed clip meets its neighbour exactly, with no 1-frame gap.
        const totalTrim = (ev.clientX - x0) / s.pps;
        const trimOthers = s.clips.filter((x) => x.id !== clipId);
        const trimThresh = 12 / s.pps;
        const snapEdge = (t) => {
          if (!s.snap) return t;
          const same = T.snapTime(trimOthers.filter((x) => x.track === clip.track), t, true, trimThresh);
          return same !== t ? same : T.snapTime(trimOthers, t, true, trimThresh);
        };
        const next = trimSide === 'left'
          ? T.adjustStart(s.clips, clipId, snapEdge(start0 + totalTrim) - clip.start)
          : T.adjustEnd(s.clips, clipId, snapEdge(end0 + totalTrim) - T.clipEnd(clip));
        if (next) {
          const after = T.findClip(next, clipId);
          actions.liveClips(
            `drag-trim-${trimSide}:${clipId}`,
            next,
            trimSide === 'left'
              ? `${clip.name} in ${after.srcIn.toFixed(2)}s · length ${after.dur.toFixed(2)}s`
              : `${clip.name} length ${after.dur.toFixed(2)}s`
          );
        }
      } else {
        // Hybrid clip drag:
        // - Default: old magnetic flush-slide along track so clips kiss cleanly with ZERO 1-frame gaps!
        // - Hover / Air mode: hold Alt, drag onto another compatible track, or pull >36px past a blocking neighbor
        //   to lift the clip "in the air", fly over blocking clips, and snap flush wherever space is free.
        const ids = s.selectedIds && s.selectedIds.length > 1 && s.selectedIds.includes(clipId)
          ? s.selectedIds
          : [clipId];
        const totalDeltaSec = (ev.clientX - x0) / s.pps;
        const rawStart = Math.max(0, start0 + totalDeltaSec);
        const hoverTrack = findTrackUnderY(ev.clientY);
        const targetTrack = (hoverTrack && T.isTrackCompatible(clip, hoverTrack)) ? hoverTrack : track0;
        const others = s.clips.filter((x) => !ids.includes(x.id));
        const beatPts = (s.beats && s.beats.enabled && s.beats.snap && Array.isArray(s.beats.markers))
          ? s.beats.markers.map((m) => m.time)
          : [];
        const snapThresh = 16 / s.pps; // generous 16px magnetic snap so clips kiss flush with 0.000s gap

        // Same-track neighbours win over other tracks' edges, so releasing near the previous/next
        // clip always closes the gap completely.
        const snapFlush = (candidateStart, dur) => {
          if (!s.snap) return Math.max(0, candidateStart);
          return T.snapClipStart(others, targetTrack, candidateStart, dur, snapThresh, beatPts);
        };

        // Check if we should enter floating "in the air" hover mode
        const wantsAir = Boolean(airGhosts)
          || ev.altKey
          || (ids.length === 1 && targetTrack !== clip.track)
          || (ids.length === 1 && !T.canPlaceClip(s.clips, clipId, clip.track, rawStart) && Math.abs((rawStart - clip.start) * s.pps) > 36);

        if (!wantsAir) {
          // Classic flush magnetic slide along track (zero 1-frame gaps!)
          if (ids.length === 1) {
            const targetStart = snapFlush(rawStart, clip.dur);
            const next = T.moveClip(s.clips, clipId, targetStart - clip.start);
            if (next) {
              const after = T.findClip(next, clipId);
              actions.liveClips('drag-move:' + clipId, next, `${clip.name} on ${after.track} at ${after.start.toFixed(2)} s`);
            }
          } else {
            // Move the group to where the pointer says (not by per-event deltas), then close small gaps.
            let next = T.moveClips(s.clips, ids, rawStart - clip.start);
            if (next && s.snap) next = T.closeGroupGaps(next, ids, snapThresh);
            if (next) {
              const after = T.findClip(next, clipId);
              actions.liveClips('drag-move:' + ids.join(','), next, `Moved ${ids.length} clips (first at ${after.start.toFixed(2)} s)`);
            }
          }
          return;
        }

        // Floating ("in the air") hover mode: flies freely over blocking clips, snaps flush where space is free
        if (!airGhosts) {
          airGhosts = [];
          for (const id of ids) {
            const c = T.findClip(s.clips, id);
            const origEl = tracks.querySelector(`.blk[data-clip="${CSS.escape(id)}"]`);
            if (!c || !origEl) continue;
            origEl.classList.add('drag-origin');
            const g = document.createElement('div');
            g.className = `blk blk-air-ghost ${c.kind}`;
            g.style.width = `${Math.max(8, c.dur * s.pps)}px`;
            g.innerHTML = `<span class="blk-label">${esc(c.name)}</span>`;
            tracks.appendChild(g);
            airGhosts.push({ id, clip: c, el: g });
          }
        }

        if (ids.length === 1) {
          const targetStart = snapFlush(rawStart, clip.dur);
          const valid = T.canPlaceClip(s.clips, clipId, targetTrack, targetStart);
          const rowEl = findTrackRow(targetTrack);
          const ghost = airGhosts[0];
          if (ghost && rowEl) {
            ghost.el.style.left = `${(valid ? targetStart : rawStart) * s.pps}px`;
            ghost.el.style.top = `${rowEl.offsetTop + 4}px`;
            ghost.el.classList.toggle('valid', valid);
            ghost.el.classList.toggle('blocked', !valid);
          }
          if (valid) {
            const next = T.moveClipToTrack(s.clips, clipId, targetTrack, targetStart);
            pendingDrop = next ? { next, msg: `${clip.name} on ${targetTrack} at ${targetStart.toFixed(2)} s`, valid: true } : null;
          } else {
            pendingDrop = { next: null, msg: '', valid: false };
          }
        } else {
          const next = T.placeClips(s.clips, ids, totalDeltaSec);
          const valid = Boolean(next);
          for (const ghost of airGhosts) {
            const rowEl = findTrackRow(ghost.clip.track);
            const drawStart = Math.max(0, ghost.clip.start + totalDeltaSec);
            if (rowEl) {
              ghost.el.style.left = `${drawStart * s.pps}px`;
              ghost.el.style.top = `${rowEl.offsetTop + 4}px`;
            }
            ghost.el.classList.toggle('valid', valid);
            ghost.el.classList.toggle('blocked', !valid);
          }
          pendingDrop = valid
            ? { next, msg: `Moved ${ids.length} clips`, valid: true }
            : { next: null, msg: '', valid: false };
        }
      }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (airGhosts) {
        const drop = pendingDrop;
        cleanupAir();
        if (drop && drop.valid && drop.next) {
          actions.commitClips(drop.next, drop.msg);
        } else {
          actions.log('No free space there — returned clip to original position.');
        }
        return;
      }
      // If user clicked a clip in a multi-selection without dragging, narrow selection to just that clip.
      if (!moved && alreadyInGroup) actions.select(clipId);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });

  function update(s) {
    const selKey = (s.selectedIds && s.selectedIds.length ? s.selectedIds : (s.selected ? [s.selected] : [])).join(',');
    const trackList = T.ensureTracksForClips(s.tracks, s.clips);
    const tracksKey = trackList.map((t) => t.id).join(',');
    const b = s.beats || T.defaultBeats();
    const beatsKey = `${b.enabled}:${b.snap}:${b.bpm}:${b.offset}:${b.beatsPerBar}:${b.subdivisions}:` +
      (Array.isArray(b.markers) ? b.markers.map((m) => `${m.id}@${m.time}`).join(',') : '');
    const armedKey = `${s.armedAudioTrack || 'A1'}:${s.armedVideoTrack || 'V1'}`;
    const timelineKey = `${s.pps}|${s.snap}|${armedKey}|${selKey}|${tracksKey}|${beatsKey}|` + s.clips.map((c) =>
      `${c.id}:${c.track}:${c.start}:${c.dur}:${c.srcIn}:${c.speed}:${c.volume}:${c.muted}:${c.fadeIn || 0}:${c.fadeOut || 0}:${(c.volumeKeyframes || []).map((k) => `${k.t}=${k.value}`).join(',')}:${c.transition}:${c.generating}:${c.upscaling ? 1 : 0}:${c.progress}:${c.queuePos || 0}:${c.etaSec || 0}:${c.step || 0}:${c.previewUrl || ''}:${c.name}:${c.path}:${c.hasAudio}:${c.locked ? 1 : 0}`
    ).join(';');
    if (timelineKey === lastTimelineKey) {
      updateTime(s);
      return;
    }
    lastTimelineKey = timelineKey;

    labelsEl.style.setProperty('--track-count', String(trackList.length));
    tracks.style.setProperty('--track-count', String(trackList.length));
    const armedAudio = s.armedAudioTrack || 'A1';
    const armedVideo = s.armedVideoTrack || 'V1';
    labelsEl.innerHTML = trackList.map((t) => {
      const isArmed = (t.kind === 'audio' && t.id === armedAudio) || (t.kind === 'video' && t.id === armedVideo);
      return `<div class="tlbl${isArmed ? ' armed' : ''}" data-arm-track="${esc(t.id)}" title="Click to highlight/arm ${esc(t.label)}">${isArmed ? '<span class="arm-dot" aria-hidden="true">●</span> ' : ''}${esc(t.label)}</div>`;
    }).join('');

    const end = T.projectEnd(s.clips);
    const pxWidth = Math.max(scroller.clientWidth - 86, end * s.pps);
    canvas.style.width = pxWidth + 'px';
    ruler.style.width = pxWidth + 'px';

    // Beat controls in bottom timeline bar
    root.querySelector('.beats-btn').classList.toggle('on', Boolean(b.enabled));
    beatCtl.hidden = !b.enabled;
    if (b.enabled) {
      if (document.activeElement !== beatBpmInput) beatBpmInput.value = String(b.bpm || 120);
      beatSubBtn.textContent = `${b.subdivisions || 2}×`;
    }

    const step = RULER_STEPS.find((x) => x * s.pps >= 70) || RULER_STEPS[RULER_STEPS.length - 1];
    let ticks = '';
    for (let i = 0; i * step <= end + 1e-9; i++) {
      const t = i * step;
      const m = Math.floor(t / 60);
      const r = t - m * 60;
      const label = step >= 1 ? `${String(m).padStart(2, '0')}:${String(Math.floor(r)).padStart(2, '0')}`
        : `${String(m).padStart(2, '0')}:${r.toFixed(2).padStart(5, '0')}`;
      ticks += `<span style="left:${t * s.pps}px">${label}</span>`;
    }

    // Beat grid lines across tracks + bar labels & editable markers on the ruler
    let gridHtml = '';
    if (b.enabled) {
      const grid = T.generateBeatGrid(b, end);
      const showSubs = s.pps >= 35;
      for (const g of grid) {
        if (g.kind === 'sub' && !showSubs) continue;
        const left = (g.time * s.pps).toFixed(1);
        gridHtml += `<span class="beat-line ${g.kind}" style="left:${left}px"></span>`;
        if (g.kind === 'downbeat' && g.bar) {
          ticks += `<span class="ruler-bar" style="left:${left}px">B${g.bar}</span>`;
        }
      }
      for (const mk of (b.markers || [])) {
        if (mk.time > end + 0.5) continue;
        const left = (mk.time * s.pps).toFixed(1);
        const cls = mk.kind === 'downbeat' ? 'downbeat' : mk.kind === 'custom' ? 'custom' : 'beat';
        ticks += `<span class="beat-marker ${cls}" data-beat-marker="${esc(mk.id)}" style="left:${left}px" title="Beat marker at ${mk.time.toFixed(2)}s (drag to move · double-click to delete)"></span>`;
      }
    }
    beatGridEl.innerHTML = gridHtml;
    ruler.innerHTML = ticks;

    const pendingThumbs = [];
    const waveClips = [];
    const selSet = new Set(s.selectedIds && s.selectedIds.length ? s.selectedIds : (s.selected ? [s.selected] : []));
    tracks.innerHTML = trackList.map((tr) => {
      const blocks = s.clips.filter((c) => c.track === tr.id).map((c) => {
        const kind = c.generating ? 'gen' : (c.kind === 'audio' ? 'audio' : c.kind === 'video' ? 'video' : 'title');
        const sel = selSet.has(c.id) ? ' sel' : '';
        const speed = c.speed && c.speed !== 1 ? ` ${c.ramp ? '⤴' : ''}×${Number(c.speed.toFixed(2))}` : '';
        const vol = c.kind === 'audio' || c.kind === 'video' ? (c.muted ? ' · muted' : ` · ${Math.round(T.propValue(c, 'volume') * 100)}%`) : '';
        const pct = Math.round((c.progress || 0) * 100);
        const clipPx = Math.max(8, c.dur * s.pps);
        const fmtEta = (sec) => {
          if (!Number.isFinite(sec) || sec <= 0) return '';
          if (sec < 60) return `~${Math.round(sec)}s`;
          const m = Math.floor(sec / 60);
          const rem = Math.round(sec % 60);
          return rem ? `~${m}m ${rem}s` : `~${m}m`;
        };
        const genPreview = c.generating && c.previewUrl
          ? `<span class="blk-gen-preview" style="background-image:url('${esc(c.previewUrl)}')" aria-hidden="true"></span>`
          : '';
        let genMeta = '';
        if (c.generating) {
          const qBadge = c.queuePos ? `#${c.queuePos}` : '#1';
          const stepTxt = c.step >= 1 && c.totalSteps ? ` · ${c.step}/${c.totalSteps}` : '';
          const etaTxt = c.etaSec ? ` · ${fmtEta(c.etaSec)}` : '';
          const metaText = clipPx >= 95 ? `${qBadge}${stepTxt}${etaTxt}` : (clipPx >= 46 ? qBadge : '');
          if (metaText) genMeta = `<span class="blk-gen-meta">${esc(metaText)}</span>`;
        } else if (c.upscaling) {
          const metaText = clipPx >= 75 ? `✨ Upscaling ${pct}%` : '✨';
          genMeta = `<span class="blk-gen-meta">${esc(metaText)}</span>`;
        }
        const fill = (c.generating || c.upscaling) ? `<span class="gen-fill${c.progress == null ? ' pulse' : ''}" style="width:${pct}%"></span>` : '';
        const dissolve = c.transition ? '<span class="tr" title="Cross dissolve"></span>' : '';

        let strip = '';
        if (c.kind === 'video' && c.path && !c.generating && thumbs) {
          const stages = timelineThumbStages(c);
          const tiles = stages.map((st, idx) => {
            const leftPct = (st.offset / c.dur) * 100;
            const widthPct = (st.span / c.dur) * 100;
            const cached = thumbs.getCached(c.path, st.srcTime);
            const bg = cached ? `background-image:url('${cached}');` : '';
            if (!cached) pendingThumbs.push({ clipId: c.id, idx, path: c.path, srcTime: st.srcTime });
            return `<span class="blk-frame" data-frame="${idx}" style="left:${leftPct}%;width:${widthPct}%;${bg}"></span>`;
          }).join('');
          strip = `<span class="blk-strip" aria-hidden="true">${tiles}</span>`;
        }

        const hasInternalAudio = c.kind === 'video' && c.path && !c.generating && c.hasAudio === true && !c.muted;
        const isAudioMedia = c.kind === 'audio' && c.path && !c.generating;
        let waveHtml = '';
        if ((hasInternalAudio || isAudioMedia) && waveforms) {
          waveHtml = `<canvas class="blk-wave ${isAudioMedia ? 'blk-wave-audio' : 'blk-wave-internal'}" aria-hidden="true"></canvas>`;
          waveClips.push(c);
        }

        const fadeHandles = (hasInternalAudio || isAudioMedia)
          ? `<span class="blk-fade blk-fade-in" data-fade="in" title="Drag to adjust Audio Fade In${c.fadeIn ? ` (${c.fadeIn.toFixed(2)}s)` : ''}" style="left:${Math.min(Math.max(0, (c.fadeIn || 0) * s.pps), Math.max(8, c.dur * s.pps) - 10)}px"></span>` +
            `<span class="blk-fade blk-fade-out" data-fade="out" title="Drag to adjust Audio Fade Out${c.fadeOut ? ` (${c.fadeOut.toFixed(2)}s)` : ''}" style="right:${Math.min(Math.max(0, (c.fadeOut || 0) * s.pps), Math.max(8, c.dur * s.pps) - 10)}px"></span>`
          : '';

        const isAiClip = Boolean(c.isAi || c.generating || c.latent || /Videos[\\/]Zaude|mannimmate|zaude_lipsync|voice_audio/i.test(c.path || ''));
        return `<div class="blk ${kind}${sel}${c.locked ? ' locked' : ''}${isAiClip ? ' ai-clip' : ''}${strip ? ' has-strip' : ''}${hasInternalAudio ? ' has-wave' : ''}" role="button" tabindex="0" data-clip="${esc(c.id)}"
            aria-label="${esc(c.name)}" style="left:${c.start * s.pps}px;width:${Math.max(8, c.dur * s.pps)}px">
            ${strip}${genPreview}${waveHtml}${fill}${dissolve}${fadeHandles}${genMeta}<span class="blk-handle left" data-trim="left" title="Drag left edge to trim or restore start"></span><span class="blk-label">${c.locked ? '🔒 ' : ''}${esc(c.name + speed + vol)}</span><span class="blk-handle right" data-trim="right" title="Drag right edge to trim length"></span></div>`;
      }).join('');
      return `<div class="trk" data-track="${tr.id}">${blocks}</div>`;
    }).join('');

    // One DOM scan per redraw; per-clip querySelectorAll().find() was O(clips^2).
    const blockById = new Map();
    for (const b of tracks.querySelectorAll('.blk[data-clip]')) blockById.set(b.dataset.clip, b);
    const blockFor = (id) => {
      const b = blockById.get(id);
      return b && b.isConnected ? b : null;
    };

    for (const item of pendingThumbs) {
      thumbs.request(item.path, item.srcTime).then((url) => {
        if (!url) return;
        const blk = blockFor(item.clipId);
        const tile = blk && blk.querySelector(`.blk-frame[data-frame="${item.idx}"]`);
        if (tile) tile.style.backgroundImage = `url('${url}')`;
      });
    }

    for (const c of waveClips) {
      const cached = waveforms.getCached(c.path);
      if (cached) {
        const blk = blockFor(c.id);
        const canvasEl = blk && blk.querySelector('.blk-wave');
        if (canvasEl && cached.peaks.length) drawWaveform(canvasEl, cached, c, b);
      } else {
        waveforms.request(c.path).then((data) => {
          if (!data || !data.peaks.length) return;
          const blk = blockFor(c.id);
          const canvasEl = blk && blk.querySelector('.blk-wave');
          const liveState = store.get();
          const liveClip = T.findClip(liveState.clips, c.id);
          if (canvasEl && liveClip) drawWaveform(canvasEl, data, liveClip, liveState.beats);
        });
      }
    }

    root.querySelector('.snap-btn').classList.toggle('on', s.snap);
    const selInfo = selSet.size > 1 ? ` · ${selSet.size} selected` : '';
    root.querySelector('.tl-info').textContent = `Zoom ${s.pps.toFixed(1)} px/s · ${T.timecode(end)}${selInfo}`;
    updateTime(s);
  }

  function syncLiveRecordingBlock(s) {
    const rec = s.recordingMic && s.liveRecording ? s.liveRecording : null;
    const existing = tracks.querySelector('.blk-live-rec');
    if (!rec) {
      if (existing) existing.remove();
      return;
    }
    const row = tracks.querySelector(`.trk[data-track="${rec.track}"]`);
    if (!row) {
      if (existing) existing.remove();
      return;
    }
    let el = existing;
    if (!el || el.parentElement !== row) {
      if (existing) existing.remove();
      el = document.createElement('div');
      el.className = 'blk audio blk-live-rec';
      el.setAttribute('aria-label', 'Live microphone recording');
      el.innerHTML = '<canvas class="blk-live-wave" aria-hidden="true"></canvas><span class="blk-label"></span>';
      row.appendChild(el);
    }
    const durSec = Math.max(0.05, (Number(s.playhead) || 0) - (Number(rec.start) || 0));
    const leftPx = Math.max(0, (Number(rec.start) || 0) * s.pps);
    const widthPx = Math.max(8, durSec * s.pps);
    el.style.left = `${leftPx}px`;
    el.style.width = `${widthPx}px`;
    const lbl = el.querySelector('.blk-label');
    if (lbl) lbl.textContent = `⏺ Recording… ${durSec.toFixed(1)}s`;

    const cv = el.querySelector('.blk-live-wave');
    const peaks = Array.isArray(rec.peaks) ? rec.peaks : [];
    if (cv) {
      const w = Math.max(8, Math.min(4096, Math.round(widthPx)));
      const h = Math.max(16, Math.round(el.clientHeight || 36));
      if (cv.width !== w || cv.height !== h) {
        cv.width = w;
        cv.height = h;
      }
      const ctx = cv.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, w, h);
        const mid = h / 2;
        const barW = 3;
        const gap = 1;
        const step = barW + gap;
        const count = Math.max(1, Math.floor(w / step));
        ctx.fillStyle = 'rgba(254, 202, 202, 0.85)';
        for (let i = 0; i < count; i++) {
          const pIdx = peaks.length ? Math.min(peaks.length - 1, Math.floor((i / count) * peaks.length)) : 0;
          const amp = peaks.length ? Math.max(0.08, Number(peaks[pIdx]) || 0.08) : 0.12;
          const bh = Math.max(3, amp * (h - 6));
          ctx.fillRect(i * step, mid - bh / 2, barW, bh);
        }
      }
    }
  }

  function updateTime(s) {
    playhead.style.left = s.playhead * s.pps + 'px';
    syncLiveRecordingBlock(s);
    const undoBtn = root.querySelector('[data-act="undo"]');
    const redoBtn = root.querySelector('[data-act="redo"]');
    const pastN = Array.isArray(s.past) ? s.past.length : 0;
    const futureN = Array.isArray(s.future) ? s.future.length : 0;
    if (undoBtn) {
      undoBtn.disabled = pastN === 0;
      undoBtn.title = pastN ? `Undo (${pastN} step${pastN === 1 ? '' : 's'} · Ctrl+Z)` : 'Nothing to undo (Ctrl+Z)';
    }
    if (redoBtn) {
      redoBtn.disabled = futureN === 0;
      redoBtn.title = futureN ? `Redo (${futureN} step${futureN === 1 ? '' : 's'} · Ctrl+Y)` : 'Nothing to redo (Ctrl+Y)';
    }
  }

  return { el: root, update, updateTime, scroller, destroy: closeCtxMenu };
}

// ---------- Inspector ----------

const HSL_SWATCHES = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#06b6d4', '#3b82f6', '#8b5cf6', '#ec4899'];
const HSL_BAND_FIELDS = [
  { key: 'hue', prop: 'hslHue' },
  { key: 'sat', prop: 'hslSat' },
  { key: 'light', prop: 'hslLight' },
  { key: 'range', prop: 'hslRange' },
];

// Pre-render the color wheel disc ONCE into a cached offscreen canvas so redraws take < 0.05ms.
let wheelCache = null;
function getWheelBitmap(w, h) {
  if (wheelCache && wheelCache.width === w && wheelCache.height === h) return wheelCache;
  const off = document.createElement('canvas');
  off.width = w;
  off.height = h;
  const ctx = off.getContext('2d');
  const cx = w / 2;
  const cy = h / 2;
  const radius = Math.min(cx, cy) - 4;
  const img = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);
      if (dist > radius) continue;
      const hue = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
      const sat = Math.min(1, dist / radius);
      const { r, g, b } = hslToRgb(hue, sat, 0.5);
      const idx = (y * w + x) * 4;
      img.data[idx] = r;
      img.data[idx + 1] = g;
      img.data[idx + 2] = b;
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  wheelCache = off;
  return off;
}

function drawColorWheel(canvas, hex, allBands = []) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const cx = w / 2;
  const cy = h / 2;
  const radius = Math.min(cx, cy) - 4;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(getWheelBitmap(w, h), 0, 0);

  // Small dots for other color bands so you can see all targeted colors on the wheel at once
  for (const b of allBands) {
    const rgb = hexToRgb(b.hex);
    if (!rgb) continue;
    const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
    const rad = (hsl.h * Math.PI) / 180;
    const rPos = Math.max(0.15, hsl.s) * (radius - 2);
    ctx.beginPath();
    ctx.arc(cx + Math.cos(rad) * rPos, cy + Math.sin(rad) * rPos, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = b.hex;
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.stroke();
  }

  // Active target reticle
  const rgb = hexToRgb(hex) || { r: 239, g: 68, b: 68 };
  const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
  const rad = (hsl.h * Math.PI) / 180;
  const rPos = Math.max(0.15, hsl.s) * (radius - 2);
  const mx = cx + Math.cos(rad) * rPos;
  const my = cy + Math.sin(rad) * rPos;

  ctx.beginPath();
  ctx.arc(mx, my, 6, 0, Math.PI * 2);
  ctx.fillStyle = hex;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(mx, my, 7.5, 0, Math.PI * 2);
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(0,0,0,0.75)';
  ctx.stroke();
}

export function inspectorPanel({ store, actions }) {
  const root = el(`<div class="panel inspector"></div>`);
  let tab = 'clip'; // 'clip' | 'filters' | 'hsl' | 'transitions'
  let lastStructKey = '';

  function activeBandOf(clip) {
    const bands = getHslBands(clip);
    const active = bands.find((b) => b.id === clip.hslActiveBand) || bands[0];
    return { bands, active };
  }

  function pickWheelColor(canvas, clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const radius = Math.min(r.width, r.height) / 2 - 4;
    const dx = clientX - cx;
    const dy = clientY - cy;
    const hue = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
    const sat = Math.min(1, Math.max(0.15, Math.hypot(dx, dy) / Math.max(1, radius)));
    const rgb = hslToRgb(hue, sat, 0.5);
    return rgbToHex(rgb.r, rgb.g, rgb.b);
  }

  root.addEventListener('pointerdown', (e) => {
    const wheel = e.target.closest('.hsl-wheel');
    if (!wheel || e.button !== 0) return;
    e.preventDefault();
    const apply = (ev) => {
      const hex = pickWheelColor(wheel, ev.clientX, ev.clientY);
      const s = store.get();
      const clip = s.selected ? T.findClip(s.clips, s.selected) : null;
      if (!clip) return;
      const { active } = activeBandOf(clip);
      actions.setHslBandProp(clip.id, active.id, 'hex', hex, true);
    };
    apply(e);
    const move = (ev) => apply(ev);
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });

  root.addEventListener('change', (e) => {
    const hexInput = e.target.closest('[data-hsl-hex]');
    if (hexInput) {
      const norm = normalizeHex(hexInput.value, null);
      if (norm) actions.setHslTarget(norm, false);
      else { lastStructKey = ''; update(store.get()); }
      return;
    }
    const expField = e.target.closest('[data-exp-field]');
    if (expField) {
      const key = expField.dataset.expField;
      const val = expField.type === 'number' ? Number(expField.value) : expField.value;
      if (key === 'fps') actions.setExportCfg({ fps: Number(val) });
      else if (key === 'rangeStart') actions.setExportCfg({ rangeStart: Math.max(0, Number(val) || 0) });
      else if (key === 'rangeEnd') actions.setExportCfg({ rangeEnd: Math.max(0.1, Number(val) || 0.1) });
      else actions.setExportCfg({ [key]: val });
    }
  });

  root.addEventListener('click', (e) => {
    const expPreset = e.target.closest('[data-exp-preset]');
    if (expPreset) return actions.applyExportPreset(expPreset.dataset.expPreset);
    const expAspect = e.target.closest('[data-exp-aspect]');
    if (expAspect) return actions.setExportCfg({ aspect: expAspect.dataset.expAspect });
    const expFps = e.target.closest('[data-exp-fps]');
    if (expFps) return actions.setExportCfg({ fps: Number(expFps.dataset.expFps) });
    const expRange = e.target.closest('[data-exp-range]');
    if (expRange) return actions.setExportCfg({ rangeMode: expRange.dataset.expRange });
    const expAct = e.target.closest('[data-exp-act]');
    if (expAct) {
      const a = expAct.dataset.expAct;
      if (a === 'close') return actions.closeExport();
      if (a === 'start') return actions.exportRender();
      if (a === 'set-in') {
        const s = store.get();
        const t = Number(s.playhead.toFixed(2));
        actions.setExportCfg({ rangeMode: 'custom', rangeStart: t, rangeEnd: Math.max(t + 0.5, s.exportCfg.rangeEnd) });
        return;
      }
      if (a === 'set-out') {
        const s = store.get();
        const t = Number(s.playhead.toFixed(2));
        actions.setExportCfg({ rangeMode: 'custom', rangeStart: Math.min(s.exportCfg.rangeStart, Math.max(0, t - 0.5)), rangeEnd: Math.max(0.5, t) });
        return;
      }
      if (a === 'reveal') {
        const p = store.get().exportStatus.lastPath;
        if (p && window.zaudeAI && window.zaudeAI.reveal) window.zaudeAI.reveal(p);
        return;
      }
      if (a === 'export-script' && window.zaude && window.zaude.exportProjectScript) {
        const s = store.get();
        window.zaude.exportProjectScript({
          name: s.projectName || 'Zaude Project',
          clips: s.clips || [],
        }).then((res) => {
          if (res && res.ok && actions.notify) actions.notify(`Exported AI Script: ${res.filePath}`);
        });
        return;
      }
    }
    const tabBtn = e.target.closest('[data-insp-tab]');
    if (tabBtn) {
      tab = tabBtn.dataset.inspTab;
      lastStructKey = '';
      update(store.get());
      return;
    }
    const rmBand = e.target.closest('[data-hsl-remove]');
    if (rmBand) {
      e.stopPropagation();
      actions.removeHslBand(rmBand.dataset.hslRemove);
      return;
    }
    const selBand = e.target.closest('[data-hsl-band]');
    if (selBand) {
      actions.selectHslBand(selBand.dataset.hslBand);
      return;
    }
    const swatch = e.target.closest('[data-hsl-swatch]');
    if (swatch) {
      actions.setHslTarget(swatch.dataset.hslSwatch, false);
      return;
    }
    const trBtn = e.target.closest('[data-tr-type]');
    if (trBtn) {
      actions.setTransition(trBtn.dataset.trType);
      return;
    }
    const act = e.target.closest('[data-act]');
    if (!act) return;
    if (act.dataset.act === 'detach') actions.detach();
    if (act.dataset.act === 'mirror-h') actions.toggleMirror('h');
    if (act.dataset.act === 'fill') actions.toggleFill();
    if (act.dataset.act === 'mirror-v') actions.toggleMirror('v');
    if (act.dataset.act === 'reset-transform') actions.resetTransform();
    if (act.dataset.act === 'reset-filters') actions.resetFilters();
    if (act.dataset.act === 'reset-hsl') actions.resetHsl();
    if (act.dataset.act === 'add-hsl-band') {
      const s = store.get();
      const clip = s.selected ? T.findClip(s.clips, s.selected) : null;
      const used = clip ? getHslBands(clip).map((b) => b.hex.toLowerCase()) : [];
      const nextHex = HSL_SWATCHES.find((sw) => !used.includes(sw)) || '#3b82f6';
      actions.addHslBand(nextHex);
    }
    if (act.dataset.act === 'eyedropper') {
      actions.setEyedropper(store.get().eyedropper === 'replace' ? false : 'replace');
    }
    if (act.dataset.act === 'eyedropper-add') {
      actions.setEyedropper(store.get().eyedropper === 'add' ? false : 'add');
    }
    if (act.dataset.act === 'mute') {
      const s = store.get();
      const clip = T.findClip(s.clips, s.selected);
      if (clip) actions.commitClips(T.setFlag(s.clips, clip.id, 'muted', !clip.muted), (clip.muted ? 'Unmuted ' : 'Muted ') + clip.name);
    }
    if (act.dataset.act === 'vol-kf-add') {
      const s = store.get();
      const clip = T.findClip(s.clips, s.selected);
      if (clip) actions.upsertVolumeKeyframe(clip.id);
    }
    if (act.dataset.act === 'vol-kf-clear') {
      const s = store.get();
      const clip = T.findClip(s.clips, s.selected);
      if (clip) actions.clearVolumeKeyframes(clip.id);
    }
    if (act.dataset.act === 'vol-kf-del') {
      const s = store.get();
      const clip = T.findClip(s.clips, s.selected);
      if (clip) actions.removeVolumeKeyframe(clip.id, act.dataset.kfId);
    }
    if (act.dataset.act === 'vol-kf-jump') {
      const s = store.get();
      const clip = T.findClip(s.clips, s.selected);
      const t = Number(act.dataset.kfTime);
      if (clip && Number.isFinite(t)) actions.seekTo(clip.start + t);
    }
    if (act.dataset.act && act.dataset.act.startsWith('vs-')) {
      const s = store.get();
      const clip = T.findClip(s.clips, s.selected);
      if (clip) {
        if (act.dataset.act === 'vs-preview') vsPreview(clip, false);
        if (act.dataset.act === 'vs-preview-orig') vsPreview(clip, true);
        if (act.dataset.act === 'vs-stop' && vsAudio) { vsAudio.pause(); vsAudio = null; }
        if (act.dataset.act === 'vs-apply-track') actions.applyVoiceSpaceToAll(clip.id, 'track');
        if (act.dataset.act === 'vs-apply-env') actions.applyVoiceSpaceToAll(clip.id, 'all', ['enabled', 'env', 'size', 'bright', 'reverbDb', 'width', 'micClean', 'micDistanceCm']);
        if (act.dataset.act === 'vs-reset') actions.clearClipVoiceSpace(clip.id);
        if (act.dataset.act === 'vs-side') {
          const v = clip.voiceSpace || {};
          const az = Number(v.azimuth) || 0;
          const side = act.dataset.side;
          const mag = Math.abs(az) < 5 ? 60 : Math.abs(az);
          const next = side === 'front' ? 0 : side === 'flip' ? -az : side === 'left' ? -mag : mag;
          actions.setClipVoiceSpace(clip.id, { enabled: true, azimuth: next, preset: null }, `Voice Space → ${side}`);
        }
        if (act.dataset.act === 'vs-preset-save') {
          const inp = root.querySelector('[data-vs-preset-name]');
          const name = inp && inp.value.trim();
          if (!name) { if (inp) { inp.focus(); inp.placeholder = 'Type a name'; } }
          else {
            const id = saveUserPreset(name, clip.voiceSpace || {});
            if (id) actions.setClipVoiceSpace(clip.id, { preset: id }, `Saved Voice Space preset "${name}"`);
          }
        }
        if (act.dataset.act === 'vs-preset-del') {
          deleteUserPreset(act.dataset.preset);
          actions.setClipVoiceSpace(clip.id, { preset: null }, 'Deleted Voice Space preset');
        }
      }
    }
    if (act.dataset.act === 'room-apply-all') {
      const s = store.get();
      const clip = T.findClip(s.clips, s.selected);
      if (clip) actions.applyRoomAcousticsToAll(clip.roomPreset || 'none', clip.roomIntensity != null ? clip.roomIntensity : 1.0);
    }
    if (act.dataset.act === 'room-add-bed') {
      const s = store.get();
      const clip = T.findClip(s.clips, s.selected);
      const preset = (clip && clip.roomPreset && clip.roomPreset !== 'none') ? clip.roomPreset : 'dim-bar';
      actions.addRoomToneBed(preset);
    }
    if (act.dataset.act === 'timewarp-preset') {
      const sp = Number(act.dataset.speed);
      if (Number.isFinite(sp)) actions.setSpeed(sp, false);
    }
    if (act.dataset.act === 'timewarp-match-audio') {
      actions.matchAudioDuration();
    }
    if (act.dataset.act === 'delete') actions.deleteSelected();
  });

  root.addEventListener('input', (e) => {
    const f = e.target.closest('input[type="range"][data-vs-field]');
    if (!f) return;
    const out = root.querySelector(`[data-vs-out="${f.dataset.vsField}"]`);
    const fmt = vsFmt[f.dataset.vsField];
    if (out) out.textContent = fmt ? fmt(Number(f.value)) : f.value;
  });
  // Voice Space pad: drag the speaker dot around the listener; commit once on release.
  let vsDrag = null;
  const vsPadPos = (pad, e) => {
    const rect = pad.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * VS_PAD.w - VS_PAD.cx;
    const y = VS_PAD.cy - ((e.clientY - rect.top) / rect.height) * VS_PAD.h;
    const az = Math.round((Math.atan2(x, y) * 180) / Math.PI);
    const distance = Math.round(Math.max(0.2, Math.min(VS_PAD.maxD, vsDist(Math.hypot(x, y)))) * 10) / 10;
    return { azimuth: az, distance };
  };
  const vsPadShow = (pad, pos, facing) => {
    const [x, y] = vsXY(pos.distance, pos.azimuth);
    const [fx, fy] = vsArrow(x, y, pos.azimuth, facing);
    const dot = pad.querySelector('[data-vs-dot]'), ar = pad.querySelector('[data-vs-arrow]');
    if (dot) { dot.setAttribute('cx', x.toFixed(1)); dot.setAttribute('cy', y.toFixed(1)); }
    if (ar) { ar.setAttribute('x1', x.toFixed(1)); ar.setAttribute('y1', y.toFixed(1)); ar.setAttribute('x2', fx.toFixed(1)); ar.setAttribute('y2', fy.toFixed(1)); }
    for (const k of ['distance', 'azimuth']) {
      const out = root.querySelector(`[data-vs-out="${k}"]`); if (out) out.textContent = vsFmt[k](pos[k]);
      const inp = root.querySelector(`input[type="range"][data-vs-field="${k}"]`); if (inp) inp.value = pos[k];
    }
  };
  root.addEventListener('pointerdown', (e) => {
    const pad = e.target.closest('[data-vs-pad]');
    if (!pad || e.button !== 0) return;
    const s = store.get();
    const clip = T.findClip(s.clips, s.selected);
    if (!clip) return;
    e.preventDefault();
    pad.setPointerCapture(e.pointerId);
    const facing = (clip.voiceSpace && clip.voiceSpace.facing) || 0;
    vsDrag = { pad, clipId: clip.id, facing, pos: vsPadPos(pad, e) };
    vsPadShow(pad, vsDrag.pos, facing);
  });
  root.addEventListener('pointermove', (e) => {
    if (!vsDrag) return;
    vsDrag.pos = vsPadPos(vsDrag.pad, e);
    vsPadShow(vsDrag.pad, vsDrag.pos, vsDrag.facing);
  });
  const vsDragEnd = () => {
    if (!vsDrag) return;
    const d = vsDrag; vsDrag = null;
    actions.setClipVoiceSpace(d.clipId, { enabled: true, azimuth: d.pos.azimuth, distance: d.pos.distance, preset: null }, 'Voice Space position');
  };
  root.addEventListener('pointerup', vsDragEnd);
  root.addEventListener('pointercancel', vsDragEnd);
  root.addEventListener('change', (e) => {
    const twInput = e.target.closest('[data-timewarp-range],[data-timewarp-num]');
    if (twInput) {
      const sp = Number(twInput.value);
      if (Number.isFinite(sp)) actions.setSpeed(sp, false);
      return;
    }
    const fadeInput = e.target.closest('[data-fade-input]');
    if (fadeInput) {
      const s = store.get();
      const clip = T.findClip(s.clips, s.selected);
      if (clip) actions.setClipFade(clip.id, fadeInput.dataset.fadeInput, Number(fadeInput.value) || 0, false);
      return;
    }
    const vsPre = e.target.closest('[data-vs-preset]');
    if (vsPre) {
      const s = store.get();
      const clip = T.findClip(s.clips, s.selected);
      if (!clip) return;
      const patch = vsPre.value ? presetPatch(vsPre.value) : { preset: null };
      if (patch) actions.setClipVoiceSpace(clip.id, patch, vsPre.value ? `Voice Space preset ${vsPre.value}` : 'Voice Space custom');
      return;
    }
    const vsField = e.target.closest('[data-vs-field]');
    if (vsField) {
      const s = store.get();
      const clip = T.findClip(s.clips, s.selected);
      if (!clip) return;
      const key = vsField.dataset.vsField;
      let val;
      if (vsField.type === 'checkbox') val = vsField.checked;
      else if (vsField.tagName === 'SELECT') val = vsField.value;
      else val = Number(vsField.value);
      const patch = { [key]: val };
      if (key !== 'enabled' && !(clip.voiceSpace && clip.voiceSpace.enabled)) patch.enabled = true; // touching a control turns it on
      if (!['enabled', 'micClean', 'micDistanceCm'].includes(key)) patch.preset = null; // edited -> Custom
      actions.setClipVoiceSpace(clip.id, patch);
      return;
    }
    const roomSel = e.target.closest('[data-room-preset]');
    if (roomSel) {
      const s = store.get();
      const clip = T.findClip(s.clips, s.selected);
      if (clip) actions.setClipRoomAcoustics(clip.id, roomSel.value, null);
      return;
    }
    const roomMix = e.target.closest('[data-room-intensity]');
    if (roomMix) {
      const s = store.get();
      const clip = T.findClip(s.clips, s.selected);
      if (clip) actions.setClipRoomAcoustics(clip.id, null, Number(roomMix.value) / 100);
      return;
    }
    const kfVal = e.target.closest('[data-kf-val]');
    if (kfVal) {
      const s = store.get();
      const clip = T.findClip(s.clips, s.selected);
      const t = Number(kfVal.dataset.kfTime);
      const pct = Number(kfVal.value);
      if (clip && Number.isFinite(t) && Number.isFinite(pct)) {
        actions.upsertVolumeKeyframe(clip.id, t, pct / 100);
      }
    }
  });

  // Double-click any scrub slider to reset it to its default value.
  root.addEventListener('dblclick', (e) => {
    const field = e.target.closest('[data-scrub-prop]');
    if (!field) return;
    const prop = field.dataset.scrubProp;
    const def = T.PROPS[prop];
    if (!def) return;
    if (field.dataset.scrubBand) {
      actions.setHslBandProp(field.dataset.scrubClip, field.dataset.scrubBand, field.dataset.scrubBandKey, def.default, false);
    } else {
      actions.setProp(field.dataset.scrubClip, prop, def.default);
    }
  });

  root.addEventListener('keydown', (e) => {
    const field = e.target.closest('[data-scrub-prop]');
    if (!field) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const s = store.get();
    const clip = T.findClip(s.clips, field.dataset.scrubClip);
    if (!clip) return;
    const prop = field.dataset.scrubProp;
    const def = T.PROPS[prop];
    if (!def) return;
    const dir = (e.key === 'ArrowRight' || e.key === 'ArrowUp') ? 1 : -1;
    const step = (e.shiftKey ? def.step * 5 : def.step) * dir;
    if (field.dataset.scrubBand) {
      const band = getHslBands(clip).find((b) => b.id === field.dataset.scrubBand);
      if (!band) return;
      const key = field.dataset.scrubBandKey;
      const cur = typeof band[key] === 'number' ? band[key] : def.default;
      actions.setHslBandProp(clip.id, band.id, key, cur + step, true);
    } else {
      actions.setProp(clip.id, prop, T.propValue(clip, prop) + step);
    }
  });

  // Fast in-place update while dragging sliders/wheel so the DOM isn't rebuilt 60 times/sec.
  function patchInPlace(c) {
    root.querySelectorAll('.scrub-field[data-scrub-prop]').forEach((field) => {
      const prop = field.dataset.scrubProp;
      const def = T.PROPS[prop];
      if (!def) return;
      let val;
      if (field.dataset.scrubBand) {
        const band = getHslBands(c).find((b) => b.id === field.dataset.scrubBand);
        if (!band) return;
        const key = field.dataset.scrubBandKey;
        val = typeof band[key] === 'number' ? band[key] : def.default;
      } else {
        val = T.propValue(c, prop);
      }
      const pct = Math.min(100, Math.max(0, ((val - def.min) / (def.max - def.min)) * 100));
      field.classList.toggle('changed', Math.abs(val - def.default) > 1e-4);
      field.setAttribute('aria-valuenow', String(val));
      const bar = field.querySelector('.scrub-bar');
      const valEl = field.querySelector('.scrub-value');
      if (bar) bar.style.width = pct + '%';
      if (valEl) valEl.textContent = def.format(val);
    });
    if (tab === 'hsl') {
      const { bands, active } = activeBandOf(c);
      const chip = root.querySelector('.hsl-chip');
      const hexInput = root.querySelector('[data-hsl-hex]');
      if (chip) chip.style.background = active.hex;
      if (hexInput && document.activeElement !== hexInput) hexInput.value = active.hex.toUpperCase();
      root.querySelectorAll('.hsl-band-pill').forEach((pill) => {
        const b = bands.find((x) => x.id === pill.dataset.hslBand);
        if (!b) return;
        const dot = pill.querySelector('.hsl-band-dot');
        if (dot) dot.style.background = b.hex;
        pill.classList.toggle('modified', isBandActive(b));
      });
      drawColorWheel(root.querySelector('.hsl-wheel'), active.hex, bands);
    }
  }

  function renderExportPanel(s) {
    const cfg = s.exportCfg;
    const st = s.exportStatus;
    const dims = exportDimensions(cfg.aspect, cfg.resTier);
    const media = s.clips.filter((c) => c.path && !c.generating && (c.kind === 'video' || c.kind === 'audio'));
    const fullEnd = media.length ? Math.max(...media.map((c) => T.clipEnd(c))) : T.projectEnd(s.clips);
    const dur = cfg.rangeMode === 'custom'
      ? Math.max(0, Number(cfg.rangeEnd) - Number(cfg.rangeStart))
      : fullEnd;

    const expKey = JSON.stringify([cfg, st.busy, Math.round((st.progress || 0) * 100), st.message, st.lastPath, fullEnd.toFixed(2)]);
    if (lastStructKey === 'export|' + expKey) return;
    lastStructKey = 'export|' + expKey;

    root.innerHTML = `
      <div class="exp-head">
        <span class="insp-title">Export Video</span>
        <button class="area-btn" data-exp-act="close" title="Back to Clip &amp; Effects">×</button>
      </div>
      <div class="insp-body exp-body">
        <div class="lbl">Platform presets</div>
        <div class="exp-preset-grid">
          ${EXPORT_PRESETS.map((p) => `<button class="${cfg.preset === p.id ? 'on' : ''}" data-exp-preset="${p.id}">${esc(p.label)}</button>`).join('')}
        </div>

        <div class="lbl">Aspect ratio <span class="muted">(${dims.width} × ${dims.height})</span></div>
        <div class="exp-pill-row">
          ${ASPECT_RATIOS.map((ar) => `<button class="${cfg.aspect === ar ? 'on' : ''}" data-exp-aspect="${ar}">${ar}</button>`).join('')}
        </div>

        <div class="exp-two-col">
          <label class="exp-lbl">Resolution
            <select data-exp-field="resTier">
              ${RES_TIERS.map((r) => `<option value="${r.id}" ${cfg.resTier === r.id ? 'selected' : ''}>${r.label}</option>`).join('')}
            </select>
          </label>
          <label class="exp-lbl">Format
            <select data-exp-field="format">
              <option value="MP4" ${cfg.format === 'MP4' ? 'selected' : ''}>MP4 (H.264)</option>
              <option value="MOV" ${cfg.format === 'MOV' ? 'selected' : ''}>MOV (QuickTime)</option>
            </select>
          </label>
        </div>

        <div class="exp-two-col">
          <div class="exp-lbl">Framerate
            <div class="exp-pill-row">
              ${[24, 30, 60].map((f) => `<button class="${Number(cfg.fps) === f ? 'on' : ''}" data-exp-fps="${f}">${f} fps</button>`).join('')}
            </div>
          </div>
          <label class="exp-lbl">Quality
            <select data-exp-field="quality">
              <option value="draft" ${cfg.quality === 'draft' ? 'selected' : ''}>Draft (fastest)</option>
              <option value="standard" ${cfg.quality === 'standard' ? 'selected' : ''}>Standard</option>
              <option value="high" ${cfg.quality === 'high' ? 'selected' : ''}>High</option>
              <option value="ultra" ${cfg.quality === 'ultra' ? 'selected' : ''}>Ultra</option>
            </select>
          </label>
        </div>

        <div class="lbl">Export range <span class="muted">(${dur.toFixed(1)} s)</span></div>
        <div class="exp-pill-row">
          <button class="${cfg.rangeMode === 'full' ? 'on' : ''}" data-exp-range="full">Full (${fullEnd.toFixed(1)} s)</button>
          <button class="${cfg.rangeMode === 'custom' ? 'on' : ''}" data-exp-range="custom">Custom part</button>
        </div>
        ${cfg.rangeMode === 'custom' ? `
          <div class="exp-two-col">
            <label class="exp-lbl">Start (sec)
              <input type="number" step="0.1" min="0" max="${fullEnd.toFixed(2)}" value="${Number(cfg.rangeStart).toFixed(2)}" data-exp-field="rangeStart">
            </label>
            <label class="exp-lbl">End (sec)
              <input type="number" step="0.1" min="0.1" max="${fullEnd.toFixed(2)}" value="${Number(cfg.rangeEnd).toFixed(2)}" data-exp-field="rangeEnd">
            </label>
          </div>
          <div class="exp-pill-row">
            <button data-exp-act="set-in" title="Set export start to current playhead">In = Playhead</button>
            <button data-exp-act="set-out" title="Set export end to current playhead">Out = Playhead</button>
          </div>` : ''}

        ${st.busy ? `<div class="exp-progress"><div style="width:${Math.round((st.progress || 0) * 100)}%"></div></div>` : ''}
        ${st.message ? `<div class="exp-status muted">${esc(st.message)}</div>` : ''}
        <div class="exp-actions">
          <button class="primary exp-go" data-exp-act="start" ${st.busy ? 'disabled' : ''}>${st.busy ? `Exporting ${Math.round((st.progress || 0) * 100)}%…` : `Export ${cfg.format}`}</button>
          <button class="ai-btn-purple" data-exp-act="export-script" title="Export entire timeline &amp; AI clip recipes as a reproducible Multi-Shot .txt script">📄 Export AI Script (.txt)</button>
          ${st.lastPath ? '<button data-exp-act="reveal">Show in folder</button>' : ''}
        </div>
      </div>`;
  }

  function update(s) {
    if (s.exportOpen) {
      renderExportPanel(s);
      return;
    }
    const c = s.selected ? T.findClip(s.clips, s.selected) : null;
    if (!c) {
      if (lastStructKey !== 'none') {
        lastStructKey = 'none';
        root.innerHTML = '<p class="muted">Select a clip on the timeline to edit its properties, filters, HSL, or transitions. Drag or Ctrl+scroll over any slider (double-click to reset).</p>';
      }
      return;
    }
    const isVideo = c.kind === 'video';
    const isMedia = isVideo || c.kind === 'audio';
    if (!isVideo && tab !== 'clip') tab = 'clip';

    const { bands, active } = isVideo ? activeBandOf(c) : { bands: [], active: null };
    const multiCount = s.selectedIds && s.selectedIds.length > 1 ? s.selectedIds.length : 1;
    const activeTr = c.transition > 0 ? (c.transitionType || 'dissolve') : 'none';
    const kfKey = (c.volumeKeyframes || []).map((k) => `${k.id}:${k.t}:${k.value}`).join(',');
    const structKey = [
      c.id, c.name, c.track, c.start.toFixed(2), c.dur.toFixed(2), c.speed,
      c.muted, c.flipH, c.flipV, c.fill, activeTr, tab, s.eyedropper, multiCount,
      c.fadeIn || 0, c.fadeOut || 0, kfKey,
      c.roomPreset || 'none', c.roomIntensity != null ? c.roomIntensity : 1,
      c.voiceSpace ? JSON.stringify(c.voiceSpace) : '',
      bands.map((b) => b.id).join(','), active ? active.id : '',
    ].join('|');

    if (structKey === lastStructKey) {
      patchInPlace(c);
      return;
    }
    lastStructKey = structKey;

    const scrubField = (prop, band = null, bandKey = null) => {
      const def = T.PROPS[prop];
      const val = band ? (typeof band[bandKey] === 'number' ? band[bandKey] : def.default) : T.propValue(c, prop);
      const pct = Math.min(100, Math.max(0, ((val - def.min) / (def.max - def.min)) * 100));
      const changed = Math.abs(val - def.default) > 1e-4 ? ' changed' : '';
      const bandAttrs = band ? ` data-scrub-band="${esc(band.id)}" data-scrub-band-key="${esc(bandKey)}"` : '';
      return `
      <div class="scrub-field${changed}" tabindex="0" role="slider" aria-label="${def.label}" title="Drag or Ctrl+scroll to adjust · Double-click to reset"
           data-scrub-clip="${esc(c.id)}" data-scrub-prop="${prop}"${bandAttrs}
           aria-valuemin="${def.min}" aria-valuemax="${def.max}" aria-valuenow="${val}">
        <span class="scrub-bar" style="width:${pct}%"></span>
        <span class="scrub-label">${def.label}</span>
        <span class="scrub-value">${def.format(val)}</span>
      </div>`;
    };

    const tabsHtml = isVideo ? `
      <div class="insp-tabs" role="tablist">
        <button class="${tab === 'clip' ? 'on' : ''}" data-insp-tab="clip">Clip</button>
        <button class="${tab === 'filters' ? 'on' : ''}" data-insp-tab="filters">Filters</button>
        <button class="${tab === 'hsl' ? 'on' : ''}" data-insp-tab="hsl">HSL${bands.filter(isBandActive).length ? ` (${bands.filter(isBandActive).length})` : ''}</button>
        <button class="${tab === 'transitions' ? 'on' : ''}" data-insp-tab="transitions">Transitions</button>
      </div>` : '';

    let bodyHtml = '';
    if (tab === 'filters' && isVideo) {
      bodyHtml = `
        <div class="insp-filter-list">
          ${T.FILTER_PROPS.map((p) => scrubField(p)).join('')}
        </div>
        <div class="insp-row">
          <button data-act="reset-filters">Reset all filters</button>
        </div>`;
    } else if (tab === 'hsl' && isVideo && active) {
      const targetHex = normalizeHex(active.hex, '#ef4444');
      const bandPills = bands.map((b, i) => `
        <div class="hsl-band-pill${b.id === active.id ? ' on' : ''}${isBandActive(b) ? ' modified' : ''}" data-hsl-band="${esc(b.id)}" role="button" tabindex="0" title="Edit color #${i + 1} (${esc(b.hex)})">
          <span class="hsl-band-dot" style="background:${esc(b.hex)}"></span>
          <span class="hsl-band-idx">#${i + 1}</span>
          ${bands.length > 1 ? `<button type="button" class="hsl-band-rm" data-hsl-remove="${esc(b.id)}" title="Remove color">×</button>` : ''}
        </div>`).join('');
      const canAdd = bands.length < MAX_HSL_BANDS;

      bodyHtml = `
        <div class="hsl-bands-bar">
          ${bandPills}
          ${canAdd ? '<button type="button" class="hsl-add-band" data-act="add-hsl-band" title="Add another color to control simultaneously">+ Color</button>' : ''}
        </div>
        <div class="hsl-wheel-row">
          <canvas class="hsl-wheel" width="136" height="136" title="Click or drag to pick a target color"></canvas>
          <div class="hsl-controls">
            <div class="lbl">Target color</div>
            <div class="hsl-hex-row">
              <span class="hsl-chip" style="background:${esc(targetHex)}"></span>
              <input class="hsl-hex-input" data-hsl-hex="1" value="${esc(targetHex.toUpperCase())}" maxlength="7" spellcheck="false" aria-label="Hex color code">
            </div>
            <div class="hsl-dropper-row">
              <button class="hsl-dropper-btn${s.eyedropper === 'replace' ? ' on' : ''}" data-act="eyedropper" title="Pick a color from the video for this slot">💧 ${s.eyedropper === 'replace' ? 'Click video…' : 'Pick color'}</button>
              ${canAdd ? `<button class="hsl-dropper-btn${s.eyedropper === 'add' ? ' on' : ''}" data-act="eyedropper-add" title="Pick a new color from the video and add it as a new slot">+💧 New</button>` : ''}
            </div>
            <div class="hsl-swatches">
              ${HSL_SWATCHES.map((sw) => `<button type="button" class="hsl-swatch${targetHex.toLowerCase() === sw ? ' on' : ''}" data-hsl-swatch="${sw}" style="background:${sw}" title="${sw}"></button>`).join('')}
            </div>
          </div>
        </div>
        <div class="insp-filter-list">
          ${HSL_BAND_FIELDS.map((f) => scrubField(f.prop, active, f.key)).join('')}
        </div>
        <div class="insp-row">
          <button data-act="reset-hsl">Reset all HSL</button>
        </div>`;
    } else if (tab === 'transitions' && isVideo) {
      bodyHtml = `
        <div class="lbl">Transition preset</div>
        <div class="insp-tr-grid">
          ${T.TRANSITION_TYPES.map((t) => `<button class="${activeTr === t.id ? 'on' : ''}" data-tr-type="${t.id}">${esc(t.label)}</button>`).join('')}
        </div>
        ${activeTr !== 'none' ? scrubField('transition') : '<p class="muted hint">Pick a transition above to apply it to this clip.</p>'}`;
    } else {
      const kfs = Array.isArray(c.volumeKeyframes) ? c.volumeKeyframes : [];
      const curRoom = c.roomPreset || 'none';
      const curRoomPct = Math.round((c.roomIntensity != null ? c.roomIntensity : 1) * 100);
      const roomOpts = [
        ['none', '— None (Original Audio)'],
        ['dim-bar', '🍺 Dim Wooden Bar / Billiard Hall'],
        ['small-office', '🖨️ Small Office / Back-Bar Nook'],
        ['outdoor-street', '🌳 Outdoor Street / Afternoon Air'],
        ['hallway', '🚪 Tiled Hallway / Corridor'],
        ['podcast-booth', '🎙️ Studio / Podcast Booth'],
      ];
      const audioEnvHtml = isMedia ? `
        <div class="lbl">🔊 Room Acoustics &amp; Continuous Bed <span class="muted">(applied on export)</span></div>
        <div class="exp-two-col">
          <label class="exp-lbl">Room Space
            <select data-room-preset="1">
              ${roomOpts.map(([id, label]) => `<option value="${id}" ${curRoom === id ? 'selected' : ''}>${esc(label)}</option>`).join('')}
            </select>
          </label>
          <label class="exp-lbl">Room Mix (${curRoomPct}%)
            <input type="range" min="0" max="100" step="5" value="${curRoomPct}" data-room-intensity="1">
          </label>
        </div>
        <div class="insp-row">
          <button data-act="room-apply-all" title="Apply this room acoustic profile to every clip in the timeline">Apply to All Clips</button>
          <button data-act="room-add-bed" title="Generate a continuous Opus .ogg room-tone bed on track A2 so audio never snaps between cuts">🎙️ Add Room-Tone Bed (A2)</button>
        </div>
        <div class="lbl">Audio Fades &amp; Volume Keyframes <span class="muted">(Alt+Click clip)</span></div>
        <div class="exp-two-col">
          <label class="exp-lbl">Fade In (s)
            <input type="number" min="0" max="${c.dur.toFixed(2)}" step="0.05" value="${(c.fadeIn || 0).toFixed(2)}" data-fade-input="in">
          </label>
          <label class="exp-lbl">Fade Out (s)
            <input type="number" min="0" max="${c.dur.toFixed(2)}" step="0.05" value="${(c.fadeOut || 0).toFixed(2)}" data-fade-input="out">
          </label>
        </div>
        <div class="insp-row">
          <button data-act="vol-kf-add" title="Add or update a volume keyframe at the playhead">+ Keyframe at playhead</button>
          ${kfs.length ? '<button data-act="vol-kf-clear">Clear</button>' : ''}
        </div>
        ${kfs.length ? `<div class="kf-list">${kfs.map((k) => `
          <div class="kf-row">
            <button class="kf-jump" data-act="vol-kf-jump" data-kf-time="${k.t}" title="Jump playhead to +${k.t.toFixed(2)}s">+${k.t.toFixed(2)}s</button>
            <input type="number" class="kf-val" min="0" max="400" step="5" value="${Math.round(k.value * 100)}" data-kf-val="1" data-kf-time="${k.t}" aria-label="Volume percent">
            <span class="muted">%</span>
            <button class="kf-del" data-act="vol-kf-del" data-kf-id="${esc(k.id)}" title="Delete keyframe">×</button>
          </div>`).join('')}</div>` : ''}` : '';

      const curSpeed = Number(c.speed) || 1;
      const timeWarpHtml = isMedia ? `
        <div class="lbl">⏱️ Time Warp · Speed <span class="muted">(${curSpeed.toFixed(2)}×${c.ramp ? ' average, speed ramp' : ''} · ${c.dur.toFixed(2)}s)</span></div>
        <div class="exp-two-col" style="align-items:center">
          <input type="range" min="0.25" max="4.0" step="0.05" value="${curSpeed.toFixed(2)}" data-timewarp-range="1" title="Drag to slow down (0.25×) or speed up (4.0×) to match dialogue audio">
          <input type="number" min="0.25" max="4.0" step="0.05" value="${curSpeed.toFixed(2)}" data-timewarp-num="1" style="width:72px" title="Exact speed multiplier">
        </div>
        <div class="insp-row" style="flex-wrap:wrap;gap:4px">
          ${[0.5, 0.75, 1.0, 1.25, 1.5, 2.0].map((sp) => `<button type="button" class="${Math.abs(curSpeed - sp) < 0.02 ? 'on' : ''}" data-act="timewarp-preset" data-speed="${sp}">${sp}×</button>`).join('')}
          ${isVideo ? '<button type="button" class="ai" data-act="timewarp-match-audio" title="Auto-warp this video clip speed to match your selected audio clip duration">🎯 Match Audio</button>' : ''}
        </div>` : '';

      bodyHtml = `
        ${timeWarpHtml}
        ${isMedia ? scrubField('volume') : ''}
        ${isMedia ? voiceSpaceHtml(c) : ''}
        ${audioEnvHtml}
        ${isVideo ? scrubField('opacity') : ''}
        ${isVideo ? scrubField('blur') : ''}
        ${isVideo ? `<div class="lbl">Transform <span class="muted">(Shift + trackpad in Viewer)</span></div>
        ${T.TRANSFORM_PROPS.map((p) => scrubField(p)).join('')}
        <div class="insp-row">
          <button class="${c.flipH ? 'on' : ''}" data-act="mirror-h" title="Mirror horizontally">⇄ Mirror H</button>
          <button class="${c.flipV ? 'on' : ''}" data-act="mirror-v" title="Mirror vertically">⇅ Mirror V</button>
          <button data-act="reset-transform" title="Reset scale, rotation, position, and mirror">Reset</button>
        </div>` : ''}
        ${isVideo ? `<div class="lbl">Framing</div>
        <div class="insp-row">
          <button class="${c.fill ? 'on' : ''}" data-act="fill" title="Fill the export frame, cropping the edges (for vertical Shorts from wide clips)">▣ Fill frame</button>
        </div>
        ${scrubField('zoom')}
        ${scrubField('panX')}
        ${scrubField('panY')}` : ''}
        ${isMedia ? `<div class="insp-row"><button data-act="mute">${c.muted ? 'Unmute' : 'Mute'}</button>
          ${isVideo && c.hasAudio === true && !c.muted ? '<button data-act="detach">Separate Audio Track</button>' : ''}</div>` : ''}
        <div class="insp-row"><button data-act="delete">Delete clip</button></div>`;
    }

    const multiNote = multiCount > 1 ? ` · +${multiCount - 1} more selected` : '';
    root.innerHTML = `
      <div class="insp-title" title="${esc(c.name)}">${esc(c.name)}</div>
      <div class="muted insp-meta">${esc(c.track)} · start ${c.start.toFixed(2)} s · length ${c.dur.toFixed(2)} s · speed ×${c.speed || 1}${multiNote}</div>
      ${tabsHtml}
      <div class="insp-body">${bodyHtml}</div>`;

    if (tab === 'hsl' && isVideo && active) {
      drawColorWheel(root.querySelector('.hsl-wheel'), normalizeHex(active.hex, '#ef4444'), bands);
    }
  }

  return { el: root, update };
}

// ---------- Tools ----------

export function toolsPanel({ store, actions }) {
  const root = el(`<div class="panel tools">
    <div class="tabs" role="tablist"></div>
    <div class="tool-list"></div>
    <div class="hint muted">Manual editing works now. Upcoming AI &amp; finishing tools are marked as coming soon.</div>
  </div>`);

  root.addEventListener('click', (e) => {
    const page = e.target.closest('[data-page]');
    if (page) return actions.setPage(page.dataset.page);
    const tool = e.target.closest('[data-tool]');
    if (tool && !tool.disabled) actions.runTool(tool.dataset.tool);
  });

  function update(s) {
    root.querySelector('.tabs').innerHTML = PAGES.map((p) =>
      `<button class="${p.id === s.page ? 'on' : ''}" data-page="${p.id}" aria-pressed="${p.id === s.page}">${p.label}</button>`).join('');
    const sel = s.selected ? T.findClip(s.clips, s.selected) : null;
    const label = (t) => {
      if (t.id === 'format') return 'Format: ' + s.format;
      if (t.id === 'resolution') return 'Resolution: ' + s.resolution;
      return t.label;
    };
    root.querySelector('.tool-list').innerHTML = (TOOLS[s.page] || []).map((t) =>
      `<button class="${t.later ? 'tool-soon' : ''}" data-tool="${t.later ? '' : t.id}" ${t.later ? 'disabled title="Coming in a later step"' : ''}>${esc(label(t))}</button>`).join('')
      + `<div class="muted tool-sel">Selected clip: ${esc(sel ? sel.name : 'none')}</div>`;
  }

  return { el: root, update };
}

// ---------- Placeholder windows ----------

export function placeholderPanel(title, text) {
  const root = el(`<div class="panel placeholder"><h3>${esc(title)}</h3><p class="muted">${esc(text)}</p></div>`);
  return { el: root, update() {} };
}

// ---------- Remote machines ----------

export function remotePanel({ openRemote }) {
  const root = el(`<div class="panel remote"><h3>Remote machines</h3>
    <p class="muted">Add a machine over ssh to check its GPU, RAM, and ComfyUI models.</p>
    <button data-act="open" class="ai">Open Remote machines</button></div>`);
  root.addEventListener('click', (e) => { if (e.target.closest('[data-act="open"]')) openRemote(); });
  return { el: root, update() {} };
}

// ---------- AI Chat (Claude Code, Codex, OpenCode, Antigravity MCP) ----------

const CHAT_STARTERS = [
  'Give the selected clip a warm cinematic grade (+15 temp, 58 contrast, 20 vignette)',
  'Split at the playhead and add a 1s fade to black on the clip',
  'Set up a 9:16 TikTok 1080p 30fps export',
  'Write a useful color grading tip to the Help & Tips page',
];

export function aiChatPanel({ store, actions, workspace }) {
  const api = window.zaudeAgent || null;
  const root = el(`<div class="panel aichat">
    <div class="aichat-head">
      <div class="aichat-providers" role="radiogroup" aria-label="AI Provider"></div>
      <span class="mcp-badge muted" title="External MCP clients (Antigravity, Claude, Codex, OpenCode) can connect directly to Zaude">MCP</span>
    </div>
    <div class="aichat-log" aria-live="polite"></div>
    <div class="aichat-starters">
      ${CHAT_STARTERS.map((q) => `<button type="button" class="aichat-chip" data-starter="${esc(q)}">${esc(q)}</button>`).join('')}
    </div>
    <form class="aichat-form">
      <textarea class="aichat-input" aria-label="Chat message" rows="2" placeholder="Ask Claude, Codex, or OpenCode to edit your video or save a tip… (Enter to send)"></textarea>
      <div class="aichat-actions">
        <button type="submit" class="ai aichat-send">Send</button>
        <button type="button" class="aichat-cancel" hidden>Cancel</button>
        <button type="button" class="aichat-clear">Clear</button>
        <span class="grow"></span>
        <button type="button" class="aichat-help-link" data-open-help="1">MCP Setup &amp; Tips</button>
      </div>
    </form>
  </div>`);

  const provBar = root.querySelector('.aichat-providers');
  const mcpBadge = root.querySelector('.mcp-badge');
  const logEl = root.querySelector('.aichat-log');
  const startersEl = root.querySelector('.aichat-starters');
  const form = root.querySelector('.aichat-form');
  const inputEl = root.querySelector('.aichat-input');
  const sendBtn = root.querySelector('.aichat-send');
  const cancelBtn = root.querySelector('.aichat-cancel');

  let providers = [
    { id: 'claude', label: 'Claude', available: false },
    { id: 'codex', label: 'Codex', available: false },
    { id: 'opencode', label: 'OpenCode', available: false },
  ];
  let selectedProvider = 'claude';
  let busy = false;
  const messages = []; // { role: 'user'|'assistant'|'error', provider?, text, actions?: [{tool, ok, summary}] }

  function renderProviders() {
    provBar.innerHTML = providers.map((p) => `
      <button type="button" class="prov-pill${p.id === selectedProvider ? ' on' : ''}${p.available ? ' ready' : ''}" data-prov="${p.id}" title="${p.available ? `${p.label} detected at ${p.path}` : `${p.label} CLI not found in PATH`}">
        <span class="prov-dot"></span>${esc(p.label)}
      </button>`).join('');
  }

  function renderMessages() {
    startersEl.hidden = messages.length > 0;
    if (!messages.length) {
      logEl.innerHTML = `<div class="aichat-empty muted">
        <p><b>AI Video Assistant</b></p>
        <p>Tell <b>Claude Code</b>, <b>Codex</b>, or <b>OpenCode</b> what edit you want — they read your live timeline and apply filters, HSL, transforms, splits, transitions, exports, or save tips directly to the Help page.</p>
        <p><b>Antigravity</b> and external MCP clients can also connect live via Zaude's MCP server (see <b>MCP Setup &amp; Tips</b>).</p>
      </div>`;
      return;
    }
    logEl.innerHTML = messages.map((m) => {
      const actHtml = m.actions && m.actions.length
        ? `<div class="aichat-tools">${m.actions.map((a) => `<span class="tool-tag ${a.ok ? 'ok' : 'err'}" title="${esc(a.summary || a.error || '')}">${a.ok ? '✓' : '✗'} ${esc(a.tool)}${a.summary ? ': ' + esc(a.summary) : ''}</span>`).join('')}</div>`
        : '';
      const who = m.role === 'user' ? 'You' : m.role === 'error' ? 'Error' : (m.providerLabel || 'AI');
      return `<div class="aichat-msg ${m.role}">
        <div class="aichat-who">${esc(who)}</div>
        <div class="aichat-text">${esc(m.text)}</div>
        ${actHtml}
      </div>`;
    }).join('');
    logEl.scrollTop = logEl.scrollHeight;
  }

  function setBusy(on) {
    busy = on;
    sendBtn.disabled = on;
    sendBtn.textContent = on ? 'Thinking…' : 'Send';
    cancelBtn.hidden = !on;
    inputEl.disabled = on;
  }

  async function sendMessage(text) {
    const clean = String(text || '').trim();
    if (!clean || busy) return;
    if (!api) {
      messages.push({ role: 'error', text: 'AI Chat requires the Zaude desktop app.' });
      renderMessages();
      return;
    }
    const prov = providers.find((p) => p.id === selectedProvider) || providers[0];
    messages.push({ role: 'user', text: clean });
    inputEl.value = '';
    renderMessages();
    setBusy(true);

    try {
      const s = store.get();
      const res = await api.chat({
        provider: selectedProvider,
        message: clean,
        state: buildAgentStateSnapshot(store),
        history: messages.slice(0, -1).map((m) => ({ role: m.role, text: m.text })),
        projectFolder: s.projectFolder,
      });
      if (!res.ok) {
        messages.push({ role: 'error', text: res.error || 'AI request failed.' });
      } else {
        const executed = [];
        for (const call of Array.isArray(res.calls) ? res.calls : []) {
          const out = await executeAgentTool(call, { store, actions, workspace });
          executed.push({ tool: call.tool, ok: Boolean(out && out.ok), summary: (out && (out.summary || out.error)) || '' });
        }
        messages.push({
          role: 'assistant',
          providerLabel: prov ? prov.label : selectedProvider,
          text: res.text || 'Done.',
          actions: executed,
        });
      }
    } catch (err) {
      messages.push({ role: 'error', text: err.message || String(err) });
    } finally {
      setBusy(false);
      renderMessages();
      inputEl.focus();
    }
  }

  root.addEventListener('click', (e) => {
    const provBtn = e.target.closest('[data-prov]');
    if (provBtn) {
      selectedProvider = provBtn.dataset.prov;
      renderProviders();
      return;
    }
    const starter = e.target.closest('[data-starter]');
    if (starter) {
      sendMessage(starter.dataset.starter);
      return;
    }
    if (e.target.closest('.aichat-cancel') && api) {
      api.cancel();
      return;
    }
    if (e.target.closest('.aichat-clear')) {
      messages.length = 0;
      renderMessages();
      return;
    }
    if (e.target.closest('[data-open-help]') && workspace && workspace.ensurePanel) {
      workspace.ensurePanel('help');
    }
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    sendMessage(inputEl.value);
  });

  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage(inputEl.value);
    }
  });

  renderProviders();
  renderMessages();

  if (api && api.info) {
    api.info().then((info) => {
      if (info && Array.isArray(info.providers)) {
        providers = info.providers;
        const firstAvail = providers.find((p) => p.available);
        if (firstAvail && !providers.find((p) => p.id === selectedProvider && p.available)) {
          selectedProvider = firstAvail.id;
        }
        renderProviders();
      }
      if (info && info.bridgePort) {
        mcpBadge.textContent = info.antigravity && info.antigravity.available ? 'MCP · Antigravity Ready' : 'MCP Live';
        mcpBadge.classList.add('live');
        mcpBadge.title = `Zaude MCP bridge listening on 127.0.0.1:${info.bridgePort}`;
      }
    }).catch(() => {});
  }

  return { el: root, update() {} };
}

// ---------- Help, Manual & AI Tips Page ----------

export function helpPanel() {
  const api = window.zaudeAgent || null;
  const aiApi = window.zaudeAI || null;
  const root = el(`<div class="panel help-panel">
    <div class="tabs help-tabs" role="tablist">
      <button class="on" data-help-tab="guide">📖 Guide</button>
      <button data-help-tab="agent-start">🧭 Agent Start Here</button>
      <button data-help-tab="ai">🤖 AI &amp; Prompts</button>
      <button data-help-tab="zidf">📦 ZIDF</button>
      <button data-help-tab="imagegen">🎨 Image Gen</button>
      <button data-help-tab="voice">🎙️ Voice (TTS)</button>
      <button data-help-tab="combat">🥊 Combat &amp; Memory</button>
      <button data-help-tab="perf">⚡ Performance</button>
      <button data-help-tab="folders">📂 Folders</button>
      <button data-help-tab="controls">⌨️ Controls</button>
      <button data-help-tab="tips">💡 Tips</button>
      <button data-help-tab="mcp">🔌 MCP</button>
    </div>
    <div class="help-body"></div>
  </div>`);

  const body = root.querySelector('.help-body');
  let tab = 'guide';
  let tips = [];
  let search = '';
  let agentInfo = null;

  // Other panels (e.g. Multi-Shot) can ask the Help page to open a specific tab.
  function onRequestedHelpTab(e) {
    const next = e && e.detail && e.detail.tab;
    if (typeof next === 'string' && next) { tab = next; render(); }
  }
  window.addEventListener('zaude:help-tab', onRequestedHelpTab);

  function copyText(text, btn) {
    navigator.clipboard?.writeText(text).then(() => {
      const prev = btn.textContent;
      btn.textContent = 'Copied!';
      setTimeout(() => { btn.textContent = prev; }, 1200);
    }).catch(() => {});
  }

  function render() {
    root.querySelectorAll('[data-help-tab]').forEach((b) => b.classList.toggle('on', b.dataset.helpTab === tab));

    if (tab === 'agent-start') {
      body.innerHTML = `<div class="help-section help-manual">
        <div class="help-hero">
          <h3>🧭 ${esc(agentGuide.title)}</h3>
          <p class="muted">${esc(agentGuide.summary)}</p>
          <p class="muted">Guide revision <code>${esc(agentGuide.revision)}</code></p>
        </div>
        <h4>Optimized workflow for a consistent anime series</h4>
        <ol class="help-list">${agentGuide.steps.map((step) => `<li>${esc(step)}</li>`).join('')}</ol>
        <h4>Series continuity playbook</h4>
        <ul class="help-list">${agentGuide.seriesPlaybook.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>
        <h4>Activation checkpoint</h4>
        <div class="help-prompt-card">
          <p><b>Question:</b> ${esc(agentGuide.checkpoint.question)}</p>
          <p><b>Required answer phrase:</b> <code>${esc(agentGuide.checkpoint.answer)}</code></p>
          <p class="muted">MCP: ${esc(agentGuide.access.mcp)}</p>
          <p class="muted">HTTP bridge: ${esc(agentGuide.access.http)}</p>
          <p class="muted">AI Chat: ${esc(agentGuide.access.editor)}</p>
        </div>
      </div>`;
      return;
    }

    if (tab === 'guide') {
      body.innerHTML = `<div class="help-section help-manual">
        <div class="help-hero">
          <h3>🎬 Welcome to Zaude — Complete Editor &amp; AI Studio Guide</h3>
          <p class="muted">Zaude is a fast, GPU-accelerated desktop video editor built for trackpad editing, beat-synced cutting, multi-color selective HSL grading, real convolution room acoustics, 3D set locking, and 1-click AI video generation across <b>Tranklena</b> (RTX 3090), <b>Modal Serverless Cloud</b> (L40S / H100 / H200 · $0/hr idle), and <b>Rizzar</b> (local laptop LTX-Video 2B / Wan 2.1).</p>
        </div>

        <h4>1. Workspace, Theme &amp; Panels</h4>
        <ul class="help-list">
          <li><b>Color System</b>: Dark-gray workspace with <b>Blue</b> &amp; <b>Red</b> accents for standard editing tools — <b>Purple</b> is strictly reserved for AI Studio features and AI-generated timeline clips so you can tell AI vs. live footage apart at a glance.</li>
          <li><b>Windows Menu &amp; Floating AI Chat</b>: Click <b>Windows</b> to toggle open/close (scroll-clamped cleanly even at 125%–150% UI scale). <b>AI Chat</b> opens as a draggable, resizable floating window you can hover anywhere or dock back into the workspace.</li>
          <li><b>Media Bin &amp; Universal Drag-and-Drop</b>: Open any project folder, or drag-and-drop images/videos directly onto any AI Studio media slot (BG Picture, First Frame, Source Video, Ref Image). Clicking BG Picture / First Frame shows a <b>📸 Recent 3D Set Snapshots</b> quick-picker before browsing disk.</li>
          <li><b>Viewer</b>: Hardware-accelerated WebGL preview with Apple Maps-style pinch zoom, Shift+swipe pan, 1-finger screw rotate, live white export-frame overlay, and AI live-render HUD.</li>
          <li><b>Timeline</b>: Hybrid Flush Magnetic Slide + Air Flyover drag (zero accidental 1-frame gaps), Pinch-to-Zoom up to 10-minute intervals, multi-track <code>+V</code> / <code>+A</code> dynamic tracks, AutoCAD Blue/Green box selection, editable beat markers, continuous Time Warp, and piecewise-linear volume keyframes.</li>
          <li><b>✨ Dance FX</b>: Select a video, detect beats from its music, then add a short Color Flash or Punch Zoom at the playhead, on each beat, or on every downbeat. These effects appear in preview and export. AI recipe buttons open Stylize with dancer-preserving object/background prompts for cats, crows, petals, or a retro club; review the generated clip before replacing the original.</li>
          <li><b>Inspector &amp; Export</b>: Transform, Filters, <b>GPU Multi-Color Selective HSL</b>, Transitions, <b>🔊 Room Acoustics</b>, Video Export, and <b>📄 Export AI Script (.txt)</b> to save the entire timeline as a reproducible Multi-Shot script.</li>
          <li><b>Portable <code>.zd</code> Projects</b>: <code>Ctrl+S</code> / <code>Ctrl+O</code> packs your entire timeline + all video &amp; audio bytes into a single self-contained <code>.zd</code> archive.</li>
        </ul>

        <h4>2. Right-Click AI Superpowers on Timeline Clips</h4>
        <ul class="help-list">
          <li><b>✨ FrameToFrame</b> (select <b>2 clips</b> → right-click): Extracts clip 1's last frame and clip 2's first frame, pre-fills the gap duration, and generates a seamless AI bridge between them.</li>
          <li><b>✨ FrameContinue</b> (right-click <b>1 clip</b>): Automatically loads that clip's saved <code>.h3latent.safetensors</code> (locking the exact matching resolution so it never mismatches!), previews its ending frame, and continues the action with your new prompt. For external videos without a latent, automatically uses a 2s tail and trims off the prepended source clip.</li>
          <li><b>🗣️ Lip-Sync Clip</b> (right-click <b>1 clip</b>): Re-drives a clip's mouth movement to any new dialogue audio via <b>LatentSync 1.6</b> (preferred, 25 FPS) or <b>MuseTalk</b> — with optional selective 2-person <code>InpaintCropImproved</code> (512×512) crop-and-stitch and optional acoustic room matching so you can reuse talking shots without re-rendering from scratch.</li>
          <li><b>✨ Upscale &amp; Fix Faces · 640p</b> (select <b>1 or N clips</b> → right-click): Recovers each clip's RefMods + prompt from its sidecar JSON <i>or</i> embedded MP4 metadata (and falls back to an extracted keyframe for external clips), runs a MiniMax-H3 2nd-pass refine at 640p, and swaps the clip in-place.</li>
          <li><b>⚡ Fast 2× Upscale · NomosUni / RealESRGAN</b> (select <b>1 or N clips</b> → right-click): Auto-prefers <code>2x-NomosUni_span_multijpg.pth</code> (falling back to <code>RealESRGAN_x2plus.pth</code>) on Tranklena in seconds per clip while preserving exact original audio.</li>
          <li><b>✨ SeedVR2 Temporal Upscale</b> (when installed on Tranklena): 4-node temporal diffusion upscaler using <code>4n+1</code> batching, <code>temporal_overlap: 2</code>, and SageAttention 2 for flicker-free high-res detail.</li>
          <li><b>🗡️ Anime Action-Shot Restore (CLI · MiniMax H3 Image → RIFE → Real-ESRGAN)</b>: For heavily smeared/blocky fight frames, <code>timing_engine/action_lock/workflows/anime_restore_minimax_rife_esrgan/restore_shot.py</code> redraws only difference-gated keyframes (on 2s/3s) with <code>MiniMax-H3-Image</code> + character ref, runs <code>RIFE v4.6</code> 2× and <code>realesr-animevideov3 -s 2</code>, then desmooths back to even <b>RIFE-midpoint on-2s</b> (1080p/1440p) to remove line-boil and uneven pacing without soap-opera smoothing.</li>
        </ul>

        <h4>3. AI Studio &amp; Production Consistency Tools</h4>
        <ul class="help-list">
          <li><b>🎥 3D Character Camera-Angle Gizmo</b> (Text→Video &amp; RefMod): Orbit a 3D character mannequin with 2-finger Blender-style trackpad gestures (plus pinch zoom) to insert exact camera angles (Close-up/Medium/Wide · front/3/4/side/OTS/rear · low/eye/high/top-down) straight into your prompt.</li>
          <li><b>📊 Model &amp; Settings Quality Showcase &amp; Aspect Toggle</b>: Switch generation format anytime between <b>📺 16:9</b>, <b>⬜ 1:1</b>, and <b>📱 9:16</b>. Hover over <b>Resolution</b>, <b>FPS</b>, <b>Identity</b>, or <b>Voice</b> to compare video previews, or click <b>📊 Guide</b> next to Model/LoRA to open the full showcase and render benchmarks on Tranklena RTX 3090 ($0 cloud).</li>
          <li><b>🧪 Progressive Test, Pareto Rules &amp; GPU Idle Self-Training Watchdog</b>: Rules in <code>memory/rules.json</code> are Pareto-tiered into <b>Tier 1 Core (80–90% quality)</b> and <b>Tier 2 Polish (+10–20%)</b>. When a script hits an unseen beat, <code>adaptScriptToAnime</code> emits fast <code>320p · 4-step · 24fps</code> self-test probes + vision critic scoring. Run <code>python3 scripts/gpu_idle_self_trainer.py</code> to automatically self-train on street/vehicle consistency, exterior→interior lighting carryover, TV dialogue, and combat moves whenever Tranklena's RTX 3090 is idle (immediately yielding if you touch the GPU).</li>
          <li><b>🧬 RefMod Folders, Voice Previews &amp; Creator</b>: Organize RefMods by Story/Style folder (<code>Stories/Salabin</code>, <code>Stories/Changebang</code>, <code>Styles/2D</code>, <code>Styles/Photoreal</code>, <code>Locations</code>, or custom) via <b>📁</b>, filter by category via <b>🏷️</b>, click <b>🔊</b> on any RefMod tile to hear their voice, or click <b>🧬 Create RefMod</b> to extract a new RefMod on Tranklena.</li>
          <li><b>🎨 Stylize &amp; Objects</b>: Embedded scrubbing video preview with live <b>Start/End Frame Dials</b>, per-mode guide cards + 1-click <b>🪄 Make Character Sheet (Codex)</b>, Motion Analysis &amp; Character A/B Recast, <b>📐 Outpaint Aspect (Portrait ↔ Landscape)</b>, and <b>🎥 Camera Pullback</b>.</li>
          <li><b>🏛️ Full 3D Set Builder &amp; Merged Coverage (8 Views)</b>: Load Story/Location room presets or any <code>.glb</code>, add directional colored <b>Character Stand-Ins</b> (with Front Face + Standing/Sitting toggle), click to move objects in XYZ, <b>double-click the viewport for Minecraft WASD Fly Mode</b> (<code>WASD</code> + <code>Space</code>/<code>Shift</code> + mouse look + <code>Esc</code>), run merged <b>8-View Coverage from Photo</b>, or build a zero-training <b>Location RefMod</b>.</li>
          <li><b>📜 Multi-Shot Headless Scripting API (<code>.md</code> / <code>.txt</code>)</b>: Pick your numbered RefMod cast &amp; environment to auto-generate a 124-frame continuation &amp; dialogue-safe Agent Prompt, paste/upload scripts controlling models, LoRAs, RefMods, locks, outfit overrides, outpainting, and local files — or export any timeline via <b>📄 Export AI Script (.txt)</b>.</li>
          <li><b>🎙️ Audio Studio</b>: Voice Changer, Cadence-Controlled TTS (auto-duration + Agent Prompt), Character Voice Previews, LatentSync 1.6 Lip-Sync, and Convolution Room Acoustics.</li>
          <li><b>🏛️ Acoustic Engine (physically based, Xeon CPU)</b>: for finished scenes where you know where everyone stands. Describe the main character (the ears), each speaking character (position, head direction, voice file, whisper…shout) and the place (furnished room, closet, office, stone hall, cave, tavern, corridor, car, forest, open field, street, or your own size and materials), plus doors/walls between rooms and obstacles. It computes distance (1/r), travel time, air absorption, which way the talker faces, early reflections from every wall, the room's reverb time from its materials, binaural direction (left/right, behind, above) and sound through closed doors. Characters can walk and the listener can turn the head (keyframes). Agents: <code>zaude_acoustic_render</code>. Voice Space stays the quick per-clip tool; the engine is the precise one.</li>
<li><b>🎧 Voice Space</b> (Inspector → Audio, any clip with sound): turns a dry studio recording into a voice that sits in the scene. <b>Presets</b>: 📞 Telephone, 🌲 Forest, 🚪 Office (behind door); tweak anything, type a name and <b>💾 Save preset</b> to keep your own (⭐). The <b>map</b> is top-down: the grey dot in the middle is the listener/camera (nose = front); <b>drag the orange dot anywhere around it</b>, in front, beside or behind (behind sounds duller). Rings are metres. <b>◀ Left / ● Front / Right ▶ / ⇄ Flip</b> move the speaker at the same distance; the <b>Distance</b> and <b>Direction</b> sliders do the same thing precisely. <b>Environment</b> picks the room; <b>Facing</b> turns them away, <b>Occlusion</b> puts them behind a door, <b>Room size / Surfaces / Room level / Width</b> shape the reverb (rooms are tuned so the voice stays clearly in front of the reverb; raise <i>Room level</i> if you want more). <b>Voice FX</b>: phone, radio, helmet, megaphone, inner voice, monster. <b>Studio mic cleanup</b> is tuned for a condenser at ~15 cm. <b>▶ Preview / ▶ Original</b> A/B 8 s; <b>Apply to track</b> copies everything, <b>Room → all clips</b> only the room. Record dry. Agents: <code>zaude_set_voice_space</code> (with <code>preset</code>).</li>
          <li><b>🗣️ Cloned Cast Voices (Tranklena Voice Server)</b>: Drop short voice clips (any language) into <code>E:\\AI-Workspace\\zaude-voice\\refs</code>; each character voice is a weighted <b>mix of reference clips</b> (male clips → male cast, female → female) plus pitch / formant / EQ colour, defined as variants A/B/C in <code>cast_clone.yaml</code>. No training needed — Qwen3-TTS clones from the clip. Every line is rendered as several takes, Whisper-checked for the exact words, and the best take is used as the <b>locked dialogue track</b> of the RefMod shot (the model animates to it, the audio stays sample-exact). To fix a line, just regenerate it. Agents: <code>zaude_cast_voices</code>, <code>zaude_voice_line</code>.</li>
          <li><b>🔗 Latent Motion vs. First-Frame Reset Law (<code>docs/LATENT_MOTION_AND_RESET_PLAYBOOK.md</code>)</b>: A saved <code>.h3latent</code> carries <b>temporal motion velocity</b> (walking cadence, camera speed, cloth/action momentum), whereas a static <b>First Frame</b> or fresh shot resets visual quality cleanly <i>but resets motion velocity to zero</i>. However, chaining latents unbroken for <b>~1–2 minutes</b> causes sudden cumulative quality collapse. <b>Rule</b>: use <code>--context-length 5</code> (<code>0.21 s</code>, saving <code>0.71 s</code>/shot vs. default <code>22</code>) for short active-motion sprints (3–6 continuous shots / ~15–30 s with identical RefMod slot list), then proactively <b>reset the latent</b> at natural zero-velocity pauses (sitting, stopping, recovery stance), angle cuts, or location switches using Fresh Generate + verbatim Invariant Anchors &amp; Entry Pose (or First Frame).</li>
          <li><b>🧭 All-fresh renders drift — check before you trust a wave</b> (Remaster review, 154 shots): with chaining off (<code>run_wave.py</code> sets <code>ZAUDE_NO_CHAIN=1</code> by default) every shot is a new generation, and viewers notice: 41 of 154 shots needed a full re-render because strangers replaced the cast in a shot, the crowned goblin chief became a generic goblin, a dark empty crystal came back bright blue, and desk/counter layouts changed between cuts. Fresh shots also <b>still ghost</b>: the model inserts its own internal dissolves (a giant see-through face over the scene, a character melting into a page). Before telling anyone latents were used, read <code>render_log.jsonl</code> → <code>mode</code> (<code>generate</code> = fresh) and <code>renders/&lt;id&gt;_spec.json</code> → <code>continue_latent</code>. Fix: group shots that are one continuous action in one place into a chain with one ordered RefMod slot list, render the first shot fresh and continue the rest from its latent; pilot <b>one</b> chain and check it frame by frame before re-rendering the others. Every render saves its latent, so any existing good shot can anchor a chain. In prompts, state the exact head-count (<code>Only these N people appear</code>) and the state of story props (<code>the crystal is dark, cloudy and cracked, NOT glowing</code>).</li>
          <li><b>🔍 Ghosting QC needs every frame, not a contact sheet</b>: a 4-frames-per-shot review found 1 ghosted shot; scanning every drawing (12 fps) for sharpness dips against the shot's own best frame, then looking at the flagged frames, found 5. Dark night/dungeon shots trip the metric without ghosting — always confirm by eye. When you sample original-episode shots for comparison, seek to the timeline clip's <code>srcIn</code>, not 0, or you compare against the wrong scene. Tools: <code>Remaster_20min/14_production_reports/consistency_review/ghost_scan.py</code> and <code>build_review_pack.py</code>.</li>
        </ul>
      </div>`;
      return;
    }

    if (tab === 'ai') {
      const zaudeCinematicSystemPrompt = `SYSTEM INSTRUCTIONS FOR ZAUDE CINEMATIC MULTI-SHOT PROMPT WRITING (MiniMax-H3 Singularity v2, RefMods, Background Control & Qwen Image):
Write strict physical action chains: Initial Posture -> Trigger -> Action -> Momentum -> Impact -> Final Pose.
Always obey coordinate rules: screen-left/right (viewer frame), camera-left/right (lens axis), subject left/right (anatomy).
Enforce format-specific framing ratios: ~33% face close-ups / 67% medium, wide & environmental/prop shots for long-form narrative anime (prevents uncanny face fatigue), OR 50-60% CU/MCU with 2.5-3s cuts for high-retention Shorts.
SCENE-LOCAL LATENT & NON-LATENT CONSISTENCY: Chain continue_latent: true ONLY inside continuous same-location beats with one identical ordered RefMod slot list (off-screen cast at strength 0); ALWAYS generate FRESH on location cuts or exterior<->interior switches. Repeat verbatim concrete invariant visual tokens for recurring vehicles/props/weather (e.g. exact bus color/stripe/trim, sky/sunlight) so consistency holds EVEN WITHOUT A LATENT. Carry over exterior daylight into interior windows/doorways so going inside never abruptly turns dark. Include an explicit single-shot anti-dissolve guard ("One continuous single shot: no dissolves, no crossfades, no duplicate characters").
For two-person dialogue, enforce the 180° axis rule with paired Over-The-Shoulder (OTS) compositions.
DIALOGUE TIMING & LANGUAGE: one speaker per timed window; plan 2.0–2.5 words per second (never more than 3.0); start the first line 0.2–0.3 s in; finish at least 0.3–0.5 s before the shot ends (zero EOF hard-cuts — verify Pass 1 audio immediately); explicitly declare spoken language (e.g. natural German, NEVER Japanese bleed on anime prompts). Do not add the 0.917 s continuation overlap yourself (Zaude FrameContinue handles latent overlap automatically; only pass --latent when resolutions match, otherwise --seed-video).
CONTINUITY & MOTION: NEVER place the same character twice in one shot; avoid static lingering dialogue poses (use OTS shot-reverse-shot, gestures, and subtle camera motion); render plot-critical phone/text screens as crisp legible graphic inserts held 4.5–6.0 s; extract intermediate age RefMods (e.g. age 14 & 17) for childhood-to-teen arcs.

ZAUDE-SPECIFIC CONTINUITY & TOOLING RULES:
- REFMODS: Bind recurring characters by their exact Zaude RefMod slug (e.g. elias_varga, nadia_krasavica). If a shot changes their clothes from their default RefMod look, ALWAYS negate the default first ("NOT in default outfit, instead wearing ...").
- BACKGROUND CONTROL: Lock recurring sets via either a Background Picture (photo or 3D room render still -> Zaude BG Picture / --background / <Picture 1>) for exact single-angle rooms, OR a visual-only Background/Set RefMod (identity=1.0, voice=0.0) for multi-angle recurring locations.
- SHOT MODES: Choose the optimal Zaude mode per shot:
  * refmod: fresh shot with 1..N RefMod characters (auto-saves .h3latent.safetensors).
  * continue: Zaude FrameContinue chaining seamlessly from the previous shot's saved latent (same camera/room/lighting, no jump).
  * fl2v: Zaude FrameToFrame bridging an exact First Frame and Last Frame.
  * stylize: RV2V edit on an existing clip (replace character | background swap | add object | both).
  * text-render: pure environment/B-roll shot (or local LTX 2B fast draft).
- ENGINE ROUTING: Draft & block on Tranklena (RTX 3090, 480p–640p, 6 steps) or Local Rizzar (LTX 2B, 480p, 8 steps); run final hero passes on Modal (fast L40S / balanced H100 / ultra H200 Full BF16). Never waste cloud credits on rough tests.
- SCREEN LOCK: If any TV, phone, or monitor appears, explicitly state it stays brightly lit and ON the entire shot.

PROMPT TEMPLATE FORMAT TO RETURN:

zaude_cast:
- <Subject 1>: refmod=<slug> | name=<Display Name> | identity=1.0 | voice=1.0
- <Subject 2>: refmod=<slug> | name=<Display Name> | identity=1.0 | voice=1.0
- background_lock: none | picture=<path/to/room_or_3d_still.png> | refmod=<set_slug|Background Set|1.0|0.0>

subject_definitions:
<Subject 1> is <Name> from RefMod (<slug>) [or <Picture 1>]: <keep exact RefMod face/hair/outfit OR "NOT in default outfit, instead wearing: precise hair, top garment, bottom garment, shoes">.
<Subject 2> is <Name> from RefMod (<slug>) [or <Picture 2>]: <keep exact RefMod face/hair/outfit OR outfit override>.

---

zaude_shot_config:
shot: 1
engine: tranklena | local | modal:fast | modal:balanced | modal:ultra
mode: refmod | continue | fl2v | stylize:replace | stylize:background | stylize:object | stylize:both | text-render
cast_in_shot: <Subject 1>, <Subject 2>   # omit any character who does NOT appear in this shot
speaking: <Subject 1>                    # or none
background: keep | picture:<file> | refmod:<slug> | swap:<description>
settings: 640p | 24fps | 5s | 6 steps | 16:9 | seed=<optional fixed seed>
post: none | upscale-640p | nomosuni-2x | realesrgan-2x | seedvr2 | lipsync

style_definitions:
keep same style,
<Style medium, clean linework/film stock, volumetric lighting, Kelvin color palette, zero floating camera>

retention_analysis:
<Subject 1>, <Subject 2>: fully_preserved — maintain identities, hair, and clothing.
RefMod usage: visible=<Name 1>,<Name 2>; speaking=<Name 1>.

detailed_description:
<Lighting direction, Kelvin temperature, camera mount invariant description, verbatim room/prop anchors, screens brightly ON if present>.

[Shot 1] <Framing, camera mount, lens focal length (28mm/35mm/50mm/85mm)> lasting 00:00.000–00:05.000.
summary: <One sentence: only what happens in this shot, never the whole story>.
00:00.000–00:02.500:
<Subject 1> (S1) <Initial Posture -> Trigger -> Action -> Momentum -> Impact -> Final Pose with hand/prop contact>, <d>[Language, e.g. German or English] <2.0-2.5 words/sec dialogue line></d>

00:02.500–00:05.000:
<Subject 2> (S2) <reaction, eye-line shift, physical momentum, final pose>.

overall_soundscape:
<Room tone, concrete foley, footsteps on floor material, cloth rustle, clean dialogue>.

non_diegetic_music:
<Tempo, instrumentation, entrance timestamp — or "None" for pure diegetic realism>.

For a longer script, separate shot blocks with --- and put zaude_shot_config: / style_definitions: / retention_analysis: / detailed_description: / [Shot N] / summary: / timed beats / overall_soundscape: / non_diegetic_music: inside each block.
Only zaude_cast: and subject_definitions: are global. A character whose <Subject N> does not appear in a shot MUST be omitted from cast_in_shot, retention_analysis, and the beats of that shot.`;

      const sampleRefmod = `Medium two-shot in a warm dimly lit study with wooden bookshelves and a glowing green desk lamp. Subject 1 (Elias, NOT in his default coat, instead wearing a rumpled dark olive crewneck sweater) leans forward over an oak desk. Subject 2 (Daniel, NOT in his default jacket, instead wearing a heather grey hoodie) grips a ceramic mug. The desktop monitor stays brightly ON showing a blue spreadsheet. Slow 50mm push-in, shallow depth of field. Dialogue (0.8s–4.8s): Subject 1 whispers, "If we move tonight, nobody catches us."`;
      const sampleFight = `One continuous dark fantasy action shot on a 35mm lens. Open behind the blonde woman in the dim stone corridor. She lunges forward from screen-left and lands two quick blows; the monster barely flinches and swats her aside into the left wall. As it rears back, Subject 1 (Tony) rushes in from screen-right, steps between them, and lands one decisive strike. Camera jolts once on impact then steadies as the creature collapses onto the stone floor. overall_soundscape: Echoing footsteps, muted impact thuds, deep creature growl, sharp crack on Tony's strike, heavy floor thump. non_diegetic_music: Low tense drone builds then cuts out on impact.`;
      const sampleLtx = `Smooth cinematic 35mm dolly-in through a rain-slicked Tokyo alleyway at midnight. Cyan and magenta neon signs shimmer in deep asphalt puddles as light rain falls through mist. A lone silhouette under a clear vinyl umbrella walks steadily down the narrow lane while steam rises from a ramen vent. Consistent moody lighting, natural 24fps motion blur, single continuous shot.`;

      body.innerHTML = `<div class="help-section help-manual">
        <h4>🎬 Long-Form Cinematic Story System Prompt (Full Zaude Syntax)</h4>
        <p class="muted">Paste this system prompt into any AI agent (Claude, Codex, ChatGPT, Antigravity) to convert your story into a multi-shot Zaude script with RefMod casting, Background Picture / Set RefMod locks, FrameContinue / FL2V / Stylize routing, exact 2.0–2.5 wps dialogue timing, and engine selection.</p>
        <div class="help-prompt-card">
          <div class="help-prompt-head"><b>🎬 Zaude Multi-Shot Director System Prompt (RefMods + Backgrounds + FrameContinue + Growing Memory Rules)</b><span class="muted" id="help-memory-badge" style="font-size:11px"></span><button type="button" id="help-copy-sysprompt" data-copy="${esc(zaudeCinematicSystemPrompt)}">📋 Copy System Prompt</button></div>
          <pre class="help-code" id="help-sysprompt-pre" style="max-height:340px;overflow:auto">${esc(zaudeCinematicSystemPrompt)}</pre>
        </div>

        <h4>✨ Prompt Advancer, 30-Shot Library, Multi-Shot Import &amp; RefMod Creator</h4>
        <ul class="help-list">
          <li><b>🎬 Shot Library</b>: Click above any prompt box to browse <b>30 proven character-swappable shots</b> (1-Char, 2-Char, 3-Char, and Background Swap) with visual preview squares — auto-filtered to match how many RefMods you select!</li>
          <li><b>📜 Multi-Shot (<code>.md</code> / <code>.txt</code>)</b>: Drop a script written with the system prompt above into AI Studio's <b>Multi-Shot</b> tab to parse all shots, resolve RefMods + backgrounds, remap dense <code>&lt;Subject 1..K&gt;</code> indices per shot, and batch-queue the full film.</li>
          <li><b>🧬 Create RefMod &amp; 🏛️ 3D Set Location RefMod</b>: Build character RefMods (1–16 images + optional voice + optional video, guided by the Tony Sheen example) or snap <b>8 angles</b> of a <code>.glb</code> set into a consensus <b>Location RefMod</b> (<code>concept_type='background'</code>, <code>merge=true</code>) in seconds on Tranklena with zero training.</li>
          <li><b>Directing Master Prompts</b> (<code>prompts/master-prompts.json</code>): toggle pills like <b>🎥 Cinema Camera Rules</b>, <b>🥊 Better Fights &amp; Action</b>, <b>🎭 Dialogue &amp; Acting</b>, <b>🧬 Strict RefMod Lock</b>, <b>🌆 Change Background</b>, or <b>🎬 Long-Form Cinematic Script</b> before advancing.</li>
          <li><b>📚 Prompt Database</b>: Click <b>⭐ Apply &amp; Save to DB</b> on prompts that rendered well so future Prompt Advancer runs learn from your best shots.</li>
        </ul>

        <h4>Golden Rules for MiniMax-H3 (Tranklena)</h4>
        <ul class="help-list">
          <li><b>RefMod Outfit Override</b>: Always negate default clothes first — <code>NOT in default outfit, instead wearing...</code></li>
          <li><b>Screen Lock</b>: Explicitly state <code>The television/monitor screen stays brightly lit and ON the entire time</code> so screens don't flicker black.</li>
          <li><b>Verbatim Room Anchors</b>: Repeat exact lighting, wall color, and key props across shots for continuity.</li>
          <li><b>Draft → Touchup Workflow</b>: Draft fast at <code>480p</code> (or <code>320p</code> for blocking), then right-click your best takes → <b>✨ Upscale &amp; Fix Faces · 640p</b>!</li>
        </ul>

        <h4>Working Prompt Templates (Click to Copy)</h4>
        <div class="help-prompt-card">
          <div class="help-prompt-head"><b>🧬 RefMod Multi-Char Dialogue + Outfit Override</b><button type="button" data-copy="${esc(sampleRefmod)}">Copy</button></div>
          <pre class="help-code">${esc(sampleRefmod)}</pre>
        </div>
        <div class="help-prompt-card">
          <div class="help-prompt-head"><b>🥊 Action / Fight Choreography + Soundscape</b><button type="button" data-copy="${esc(sampleFight)}">Copy</button></div>
          <pre class="help-code">${esc(sampleFight)}</pre>
        </div>
        <div class="help-prompt-card">
          <div class="help-prompt-head"><b>💻 Local LTX-Video 2B (8-Step Distilled · 8 GB Laptop)</b><button type="button" data-copy="${esc(sampleLtx)}">Copy</button></div>
          <pre class="help-code">${esc(sampleLtx)}</pre>
        </div>
      </div>`;
      if (window.zaudeAI && window.zaudeAI.memoryList) {
        window.zaudeAI.memoryList().then((mem) => {
          if (!mem || !mem.ok) return;
          const activeCount = (mem.rules || []).filter((r) => r.active !== false).length;
          const badge = body.querySelector('#help-memory-badge');
          if (badge) badge.textContent = activeCount ? `🧠 ${activeCount} Learned Memory Rules Auto-Included` : '🧠 0 Memory Rules yet (run 🧪 Test & Memory to grow)';
          if (mem.systemPromptBlock) {
            const combined = `${zaudeCinematicSystemPrompt}\n\n${mem.systemPromptBlock}`;
            const pre = body.querySelector('#help-sysprompt-pre');
            const btn = body.querySelector('#help-copy-sysprompt');
            if (pre) pre.textContent = combined;
            if (btn) {
              btn.dataset.copy = combined;
              btn.textContent = `📋 Copy Prompt (+ ${activeCount} Memory Rules)`;
            }
          }
        }).catch(() => {});
      }
      if (window.zaudeCombat && window.zaudeCombat.getMemory) {
        window.zaudeCombat.getMemory().then((cm) => {
          if (!cm || !cm.ok || !cm.promptBlock) return;
          const pre = body.querySelector('#help-sysprompt-pre');
          const btn = body.querySelector('#help-copy-sysprompt');
          if (pre && !pre.textContent.includes('ZAUDE COMBAT & COMBAT MEMORY')) {
            const next = `${pre.textContent}\n\n${cm.promptBlock}`;
            pre.textContent = next;
            if (btn) btn.dataset.copy = next;
          }
        }).catch(() => {});
      }
      return;
    }

    if (tab === 'zidf') {
      const profileRows = ZIDF_BACKEND_PROFILES.map((p) => (
        `<li><b>${esc(p.label)}</b> — <code>${esc(p.module)}</code><br><span class="muted">${esc(p.notes)}</span></li>`
      )).join('');
      body.innerHTML = `<div class="help-section help-manual">
        <div class="help-hero">
          <h3>📦 ZIDF (.zidf) — Episode Authoring</h3>
          <p class="muted">Copy the short authoring prompt below and give it to an AI coding agent alongside your story, character references, and ETA timing report. The agent focuses on storytelling and DENO-style MiniMax H3 shot prompts; Zaude's Python API, validator, and reference docs handle the technical format.</p>
        </div>
        <div class="help-prompt-card">
          <div class="help-prompt-head"><b>🤖 Canonical ZIDF Authoring Prompt (DENO-style)</b><button type="button" id="help-copy-zidfprompt" data-copy="${esc(ZIDF_AUTHORING_PROMPT)}">📋 Copy ZIDF Authoring Prompt</button></div>
          <pre class="help-code" id="help-zidfprompt-pre" style="max-height:360px;overflow:auto;white-space:pre-wrap;word-break:break-word">${esc(ZIDF_AUTHORING_PROMPT)}</pre>
          <div class="muted" style="font-size:11px">${ZIDF_PROMPT_META.words} words · ${ZIDF_PROMPT_META.lines} lines · ${ZIDF_PROMPT_META.chars} characters · single canonical source</div>
        </div>
        <h4>🚀 Quick workflow</h4>
        <ul class="help-list">
          <li><b>1. Copy &amp; paste</b> the prompt above into your AI coding agent along with your episode story, character references, and ETA timing report.</li>
          <li><b>2. Agent outputs a validated <code>.zidf</code></b> using <code>timing_engine.zidf</code> (with 0 validation errors and a dry-run compile check).</li>
          <li><b>3. Load in Multi-Shot</b> (toolbar <b>🎬 Multi-Shot</b>) to preview storyboards, recast characters, or render the episode.</li>
        </ul>
        <details class="help-prompt-card" style="padding:10px 12px;margin-top:10px">
          <summary style="cursor:pointer;font-weight:600">📖 Technical Specification &amp; Validator Docs</summary>
          <ul class="help-list" style="margin-top:8px">
            <li><b>Full ZIDF Spec (v1.2):</b> <code>docs/ZIDF_SPEC.md</code></li>
            <li><b>Pinned Dependencies, Edit Ops &amp; CLI Reference:</b> <code>docs/ZIDF_AUTHORING_REFERENCE.md</code></li>
            <li><b>DENO Two-Stage Upscaling Profile:</b> <code>docs/DENO_TWO_STAGE.md</code></li>
            <li><b>Reference Document (274 shots):</b> <code>timing_engine/projects/ep01_640p_master/ep01.zidf</code></li>
            <li><b>Python API &amp; Validator:</b> <code>timing_engine/zidf/</code> · CLI <code>python3 -m timing_engine.zidf --help</code></li>
          </ul>
        </details>
        <details class="help-prompt-card" style="padding:10px 12px;margin-top:8px">
          <summary style="cursor:pointer;font-weight:600">⚙️ Generation Backend Profiles</summary>
          <ul class="help-list" style="margin-top:8px">${profileRows}</ul>
        </details>
        <details class="help-prompt-card" style="padding:10px 12px;margin-top:8px">
          <summary style="cursor:pointer;font-weight:600">🎬 DENO Prompting Example</summary>
          <pre class="help-code" style="margin-top:8px;max-height:260px;overflow:auto;white-space:pre-wrap;word-break:break-word">${esc(ZIDF_DENO_PROMPT_EXAMPLE)}</pre>
        </details>
        <details class="help-prompt-card" style="padding:10px 12px;margin-top:8px">
          <summary style="cursor:pointer;font-weight:600">📄 Minimal Sample .zidf</summary>
          <pre class="help-code" style="margin-top:8px;max-height:240px;overflow:auto;white-space:pre-wrap;word-break:break-word">${esc(ZIDF_MINIMAL_SAMPLE)}</pre>
        </details>
        <details class="help-prompt-card" style="padding:10px 12px;margin-top:8px">
          <summary style="cursor:pointer;font-weight:600">🐍 Starter Python Script</summary>
          <div class="help-prompt-head" style="margin-top:8px"><span class="muted">Optional reference script using <code>timing_engine.zidf.Document</code></span><button type="button" id="help-copy-zidfstarter" data-copy="${esc(ZIDF_STARTER_TEMPLATE)}">📋 Copy Starter Script</button></div>
          <pre class="help-code" id="help-zidfstarter-pre" style="max-height:300px;overflow:auto;white-space:pre-wrap;word-break:break-word">${esc(ZIDF_STARTER_TEMPLATE)}</pre>
        </details>
      </div>`;
      return;
    }

    if (tab === 'combat') {
      body.innerHTML = `<div class="help-section help-manual">
        <div class="help-hero">
          <h3>🥊 MiniMax H3 Combat Presets, LoRAs &amp; Combat Memory</h3>
          <p class="muted">Everything here is live-synced with <code>memory/combat-memory.json</code> and exposed to AI agents via MCP (<code>zaude_get_combat_memory</code>, <code>zaude_list_combat_presets</code>, <code>zaude_add_combat_move</code>) and HTTP (<code>/api/combat/memory</code>). Work once — every audited generation and exported video compounds this library.</p>
        </div>
        <div id="help-combat-content" class="muted">Loading live Combat Memory…</div>
      </div>`;
      const container = body.querySelector('#help-combat-content');
      if (window.zaudeCombat && window.zaudeCombat.getMemory) {
        window.zaudeCombat.getMemory().then((res) => {
          if (!res || !res.ok || !res.memory) {
            container.textContent = 'Combat Memory unavailable.';
            return;
          }
          const m = res.memory;
          const methodRows = (m.methods || []).map((x) => {
            const loras = (x.loras || []).map((l) => `${l.name.split(/[\\/]/).pop()} (${l.strength})`).join(' + ');
            return `<tr><td><b>${esc(x.label)}</b><br><span class="muted">${esc(x.badge || '')}</span></td><td><code>${esc(x.steps)}s · ${esc(x.sampler)}/${esc(x.scheduler)}</code></td><td>${esc(loras)}</td><td>${esc(x.description)}</td></tr>`;
          }).join('');
          const loraRows = (m.loras || []).map((l) =>
            `<tr><td><b>${esc(l.label)}</b></td><td><code>${esc(l.file)}</code></td><td>${esc(l.defaultStrength)}</td><td><code>${esc(l.trigger || '—')}</code></td><td>${esc(l.role)}</td></tr>`
          ).join('');
          const moveRows = (m.moves || []).map((mv) =>
            `<tr><td><b>${esc(mv.name)}</b><br><span class="muted">${esc(mv.category)}</span></td><td>${esc(mv.entryState)} → ${esc(mv.exitState)}</td><td>${esc((mv.anglesTested || []).join(', ') || '—')}</td><td>${esc(mv.hitFeedback || '—')}</td><td>✓${mv.verifiedCount || 0} / 🏆${mv.exportedCount || 0}</td></tr>`
          ).join('');
          container.innerHTML = `
            <h4>🎯 Verified Combat Methods (Clickable Buttons in AI Studio)</h4>
            <table class="help-table">
              <thead><tr><th>Method</th><th>Steps / Sampler</th><th>LoRA Stack</th><th>When to Use</th></tr></thead>
              <tbody>${methodRows}</tbody>
            </table>
            <h4>🧩 Installed Combat LoRAs (RTX 3090 Tranklena)</h4>
            <table class="help-table">
              <thead><tr><th>LoRA</th><th>File Path</th><th>Weight</th><th>Trigger</th><th>Role</th></tr></thead>
              <tbody>${loraRows}</tbody>
            </table>
            <h4>🥋 Atomic Move Library (${(m.moves || []).length} Moves in Memory)</h4>
            <table class="help-table">
              <thead><tr><th>Move</th><th>States</th><th>Verified Angles</th><th>Physical Hit-Feedback</th><th>Stats</th></tr></thead>
              <tbody>${moveRows}</tbody>
            </table>
            <h4>🤖 Agent Combat Playbook (Auto-Read by Codex, Claude &amp; Antigravity)</h4>
            <div class="help-prompt-card">
              <div class="help-prompt-head"><b>Copyable Live Combat Memory Block</b><button type="button" id="help-copy-combat-prompt">📋 Copy Combat Prompt</button></div>
              <pre class="help-code">${esc(res.promptBlock || '')}</pre>
            </div>
          `;
          const copyBtn = container.querySelector('#help-copy-combat-prompt');
          if (copyBtn) copyBtn.addEventListener('click', () => copyText(res.promptBlock || '', copyBtn));
        }).catch(() => { container.textContent = 'Failed to load Combat Memory.'; });
      }
      return;
    }

    if (tab === 'imagegen') {
      body.innerHTML = `<div class="help-section help-manual">
        <div class="help-hero">
          <h3>🎨 Image Gen — making pictures with Krea 2</h3>
          <p class="muted">Type what you want to see, press <b>Generate</b>, and a finished picture appears a few seconds later. The picture is made on <b>tranklena</b> (the RTX 3090 PC) with <b>Krea 2</b>, a 12-billion-parameter image model from Krea AI, and lands in your <b>Media Bin</b> ready to drop on the timeline.</p>
        </div>

        <h4>1. Your first picture (30 seconds)</h4>
        <ol class="help-list">
          <li>Click <b>Image Gen</b> in the top bar (purple button). The panel opens next to the Viewer.</li>
          <li>Describe the picture in the big box, in plain English — e.g. <i>“an old fisherman mending a net on a wooden dock at golden hour, photo”</i>. Longer, more detailed descriptions give better pictures.</li>
          <li>Pick a <b>Shape</b> (Square, Wide 16:9 for video, Tall 9:16 for phone…).</li>
          <li>Press <b>Generate</b>. The status line shows what is happening; when it says <i>Done</i> the picture is shown under <b>Latest</b> and is already in the Bin.</li>
          <li>Under the picture: <b>＋ Timeline</b> puts it at the playhead (5 s still), <b>Bin</b> only adds it to the Bin, <b>📂</b> shows the file in its folder.</li>
        </ol>

        <h4>2. The simple controls</h4>
        <ul class="help-list">
          <li><b>Quality</b> — <i>Standard</i> (short side 1024 px) is the sweet spot. <i>High</i> (~2.25 MP, e.g. 2048×1152) is sharper and a bit slower. <i>Max</i> (2048×2048) takes about a minute. <i>Draft</i> is quickest.</li>
          <li><b>Images</b> — how many pictures to make in one go (each gets the next seed).</li>
          <li><b>Style chips</b> — Krea's official looks: Ink wash, Stippling, Kids drawing, Neon drip, Rainy window, Retro anime, Watercolor, Sunset blur, Vintage tarot. Click to turn on (you can combine two). The style's magic words are added to your prompt automatically.</li>
          <li><b>✨ Enhance my prompt first</b> — Krea's own prompt writer turns a short idea (<i>“cabin in the snow”</i>) into a rich description before drawing. Adds ~10 s. <b>✨ Rewrite prompt</b> only shows the rewritten text so you can edit it and press <b>Use as prompt</b>.</li>
        </ul>

        <h4>3. More options (click “More options”)</h4>
        <table class="help-table">
          <thead><tr><th>Option</th><th>What it does</th><th>When to use</th></tr></thead>
          <tbody>
            <tr><td><b>Model</b></td><td><b>Turbo</b> (default): 8 steps, best looking, 1024–2048 px. <b>Raw</b>: the unfinished base model, 52 steps, max 1024 px, more varied but rougher. <b>Raw + Turbo LoRA</b>: Raw at Turbo speed.</td><td>Stay on Turbo unless you are testing a LoRA trained on Raw.</td></tr>
            <tr><td><b>Seed</b></td><td>The random number behind a picture. Same prompt + same seed + same settings = same picture.</td><td>Note the seed of a picture you like (shown under it) to make small prompt changes around it.</td></tr>
            <tr><td><b>Style strength</b></td><td>How strongly the style chips apply (1.0 = normal, 0.5 = subtle).</td><td>Lower it when a style overpowers the subject.</td></tr>
            <tr><td><b>Starting image</b> + <b>Change amount</b></td><td>“Image-to-image”: Krea redraws your picture following the prompt. Change amount 0.3 = small touch-up, 0.6 = restyle, 0.9 = almost new picture.</td><td>Turn a photo into a painting, fix the mood of a frame, restyle a screenshot from the timeline.</td></tr>
            <tr><td><b>Style references</b> (up to 3)</td><td>Show Krea pictures whose <i>look</i> (colours, brushwork, medium) it should copy, while the prompt decides <i>what</i> is shown.</td><td>Keep a whole series of images in one consistent style. Tip: under any result, <b>Ref</b> uses it as a reference and <b>Init</b> as a starting image.</td></tr>
            <tr><td><b>Steps / CFG / Shift μ / Sampler / Scheduler</b></td><td>Expert sampling controls. Empty = the right defaults for the chosen model (Turbo 8 steps, CFG 1).</td><td>Leave empty unless you know why you change them. Krea suggests μ 1.15 for Turbo.</td></tr>
            <tr><td><b>Upscale</b></td><td>Doubles (RealESRGAN 2×) the finished picture.</td><td>When you need a bigger file than 2048 px.</td></tr>
            <tr><td><b>Avoid</b> (negative prompt)</td><td>Things you do not want. Only works with the <b>Raw</b> model (Turbo ignores it by design).</td><td>Raw experiments.</td></tr>
            <tr><td><b>Skip GPU lease</b></td><td>Saves ~7–10 s by not booking the shared GPU first.</td><td>Only when you are sure no video render is running on tranklena.</td></tr>
          </tbody>
        </table>

        <h4>4. How long does it take? (measured on tranklena)</h4>
        <table class="help-table">
          <thead><tr><th>Job</th><th>Size</th><th>Render time</th></tr></thead>
          <tbody>
            <tr><td>Turbo, Standard</td><td>1024×1024</td><td>~10 s (first picture after a while: ~20 s while the model loads)</td></tr>
            <tr><td>Turbo, Standard wide/tall</td><td>1824×1024</td><td>~15 s</td></tr>
            <tr><td>Turbo, High</td><td>2048×1152</td><td>~20 s</td></tr>
            <tr><td>Turbo, Max</td><td>2048×2048</td><td>~75 s</td></tr>
            <tr><td>+ style chip</td><td>1024×1024</td><td>~15 s</td></tr>
            <tr><td>+ enhance prompt</td><td>—</td><td>+8–15 s</td></tr>
            <tr><td>Image-to-image</td><td>1024×1024</td><td>~15 s</td></tr>
            <tr><td>Style reference</td><td>1024×1024</td><td>~33 s</td></tr>
            <tr><td>Upscale 2×</td><td>→ 2048×2048</td><td>~17 s</td></tr>
            <tr><td>Raw (52 steps)</td><td>1024×1024</td><td>~2.5 min (Raw + Turbo LoRA: ~15 s)</td></tr>
          </tbody>
        </table>
        <p class="muted">Add ~7–10 s per click for booking the shared GPU. If a video render is running on tranklena, Image Gen waits politely (up to 15 min) and the status line says so.</p>

        <h4>5. Tips for good pictures</h4>
        <ul class="help-list">
          <li>Write it like a photo caption or a painting description: <b>subject → action → place → light → medium</b>. <i>“A red tram crossing a rainy Lisbon street at night, neon reflections on wet cobblestones, cinematic photo”</i>.</li>
          <li>Name the medium you want (“photo of”, “oil painting”, “3D render”, “ink sketch”) — Krea follows it closely.</li>
          <li>Turbo gives <b>similar pictures for the same prompt</b> even with new seeds — that is how the fast model is built. For real variety, change the wording, use ✨ Enhance (it writes a different description each time), or try Raw.</li>
          <li>Writing letters/words into the picture is unreliable (signs come out garbled). Add text in the editor instead.</li>
          <li>Stay inside the model's size range: Turbo 1024–2048 px per side, Raw up to 1024 px. Outside it the status shows a warning.</li>
        </ul>

        <h4>6. Something went wrong?</h4>
        <ul class="help-list">
          <li>Click <b>Check</b> in the panel header. Every line should show ✓: <i>backend</i> (tranklena reachable), <i>nodes</i>, <i>models</i>, <i>queue</i>, <i>gpu broker</i>.</li>
          <li><b>“ComfyUI not reachable”</b> — the tunnel to tranklena is down: in a terminal run <code>systemctl --user restart tranklena-comfyui-tunnel</code>, and make sure tranklena is on and in Tailscale.</li>
          <li><b>“waiting for GPU”</b> — another render holds the GPU; it continues automatically when the GPU frees up. <b>Cancel</b> stops only your own picture.</li>
          <li><b>“GPU use is paused”</b> — someone switched the GPU stop on in the AI-Workspace controls on tranklena.</li>
          <li><b>“Refused by the Krea 2 license safety filter”</b> — the Krea 2 licence requires a content filter; prompts mixing minors with sexual content are always blocked.</li>
        </ul>

        <h4>7. Same thing from a terminal or an AI agent</h4>
        <pre class="help-code">krea2 gen "a fox walking in the snow" --aspect 16:9
krea2 gen "a lighthouse at dusk" --style softwatercolor --count 4
krea2 gen "a cat astronaut" --enhance
krea2 gen "same scene as an oil painting" --init photo.png --denoise 0.6
krea2 gen "a yeti reading a book" --style-ref look.png
krea2 doctor | styles | models | history | rerun 3 --seed 7
krea2 --help</pre>
        <p class="muted">Pictures from the terminal go to <code>~/Pictures/krea2/&lt;date&gt;/</code> (each with a <code>.json</code> recipe beside it). AI agents use the MCP tools <code>zaude_krea2_generate</code>, <code>zaude_krea2_enhance</code>, <code>zaude_krea2_info</code> and <code>zaude_import_media</code>; their pictures land in the Bin of the open Zaude window.</p>

        <h4>8. Licence</h4>
        <p class="muted">Krea 2 Raw/Turbo are open weights under the <b>Krea 2 Community License</b>: free for individuals and small teams; organisations with more than 50 seats need an enterprise licence from Krea. Krea does not claim the pictures you make, but you are responsible for how you use them.</p>
      </div>`;
      return;
    }

    if (tab === 'perf') {
      body.innerHTML = `<div class="help-section help-manual">
        <h4>⚡ Expected Performance: Tranklena vs. Modal Cloud vs. Rizzar</h4>
        <table class="help-table">
          <thead>
            <tr><th>Engine / Machine</th><th>Model</th><th>Resolution</th><th>Sweet-Spot Length</th><th>Expected Time</th><th>Best Used For</th></tr>
          </thead>
          <tbody>
            <tr><td><b>🌐 Tranklena</b><br><span class="muted">RTX 3090 · 24 GB · Free</span></td><td>MiniMax-H3 (4-step Turbo)</td><td><b>640p</b> (1120×640)</td><td>7s (6 steps, 24fps)</td><td><b>~5–6.5 min</b></td><td>Production shots, RefMod dialogue, synced audio, FrameContinue</td></tr>
            <tr><td><b>🌐 Tranklena</b><br><span class="muted">RTX 3090 · 24 GB · Free</span></td><td>MiniMax-H3</td><td><b>320p–480p</b></td><td>5–7s (6 steps)</td><td><b>~1.5–3.5 min</b></td><td>Fast story blocking &amp; drafts (then right-click Upscale to 640p)</td></tr>
            <tr><td><b>🌐 Tranklena</b><br><span class="muted">RTX 3090 · 24 GB · Free</span></td><td>RefMod Master Extract</td><td>1024px (1–16 imgs)</td><td>Zero training</td><td><b>~10–25 sec</b></td><td>Creating character RefMods &amp; 8-view 3D Location RefMods</td></tr>
            <tr><td><b>🌐 Tranklena</b><br><span class="muted">RTX 3090 · 24 GB · Free</span></td><td>NomosUni 2× / RealESRGAN 2×</td><td>2× source</td><td>Any clip</td><td><b>~15–35 sec</b></td><td>Fast crisp multi-clip upscale preserving original audio (or SeedVR2 temporal upscale)</td></tr>
            <tr><td><b>🌐 Tranklena</b><br><span class="muted">RTX 3090 · 24 GB · Free</span></td><td>MiniMax H3 Image + RIFE v4.6 + Real-ESRGAN</td><td><b>1080p–2720×1536</b></td><td>Difference-gated (on 2s/3s)</td><td><b>~20–30s / frame</b> (1080p)<br><span class="muted">~35–60s (4 MP) · +35s post</span></td><td>Restoring smeared/blocky anime action shots from character refs → even RIFE-midpoint on-2s</td></tr>
            <tr><td><b>☁️ Modal Fast</b><br><span class="muted">L40S · 48 GB · Snapshots</span></td><td>Singularity v2 INT8 + SageAttn</td><td><b>640p–720p</b></td><td>5–7s (6 steps)</td><td><b>~45–90 sec</b></td><td>Cloud drafts when L40S has capacity (note: L40S GPU snapshots can stall past 120s when capacity is tight — prefer Tranklena or Modal H100 if queued)</td></tr>
            <tr><td><b>☁️ Modal Balanced / Ultra</b><br><span class="muted">H100 80 GB / H200 141 GB</span></td><td>Singularity v2 (FP8 / Full BF16)</td><td><b>720p–1080p</b></td><td>5–10s (6–8 steps)</td><td><b>~45–110 sec</b></td><td>Hero shots, multi-character dialogue, max face &amp; texture fidelity</td></tr>
            <tr><td><b>💻 Rizzar (Local)</b><br><span class="muted">RTX 2070S Max-Q · 8 GB</span></td><td>LTX-Video 2B 0.9.8 GGUF</td><td><b>320p–480p</b></td><td>2–4s (8 steps, 24fps)</td><td><b>~35–85 sec</b></td><td>Offline B-roll, quick shot tests, local First/Last Frame (~5 GB VRAM)</td></tr>
            <tr><td><b>💻 Rizzar (Local)</b><br><span class="muted">RTX 2070S Max-Q · 8 GB</span></td><td>Wan 2.1 1.3B GGUF</td><td><b>480p</b> (832×480)</td><td>3–4s (8 steps, CausVid)</td><td><b>~50–110 sec</b></td><td>Sharp local T2V without needing Tranklena online</td></tr>
          </tbody>
        </table>

        <h4>Recommended Production, Cloud &amp; Audio Settings</h4>
        <ul class="help-list">
          <li><b>Tranklena Production Sweet Spot</b>: <code>640p</code> · <code>6 steps</code> (<code>7 steps</code> for FrameContinue) · <code>7s</code> · <code>24 fps</code> · 4-step Turbo LoRA. (Note: TeaCache / FirstBlockCache are intentionally kept <b>off</b> on 4–6 step H3 Turbo schedules.)</li>
          <li><b>Modal Serverless Safety ($0.00/hr Idle)</b>: Status checks use <code>modal container list --json</code> (zero-cost control plane) and never ping sleeping GPUs. Always draft &amp; test on Tranklena first, then run final hero passes on Modal.</li>
          <li><b>Lip-Sync Reuse</b>: Generate one clean talking plate, then right-click → <b>🗣️ Lip-Sync Clip</b> (LatentSync 1.6 at <code>25 fps</code>, optional 2-person 512×512 crop-and-stitch) to reuse the shot for multiple lines.</li>
          <li><b>Final Export &amp; Room Acoustics</b>: <code>30 fps</code> · <b>Ultra</b> · <code>1920×1080</code> (16:9) or <code>1080×1920</code> (9:16) · Fill frame + Sharpen <code>38</code> · NVENC GPU encode. Apply a <b>🔊 Room Acoustics</b> preset (convolution reverb + continuous room-tone bed) to unify AI dialogue across cuts.</li>
          <li><b>Audio Mix Targets</b>: <code>-14.0 LUFS</code> (TP <code>-1.5 dB</code>). Dialogue cut: V1 <code>100%</code> + Music <code>16%</code>. Narrated cut: V1 <code>20%</code> + VO <code>100%</code> + Music <code>16%</code>.</li>
          <li><b>High-Retention Dialogue &amp; Pacing Standard</b>: Use rapid <code>2.5–3s</code> cuts with <code>50–60%</code> close-up/medium-close shots to hook viewers; modulate speaking speed per shot across an emotional arc (nonchalant <code>~1.8 wps</code> → enthusiastic <code>~2.7 wps</code> → demoralized <code>~1.6 wps</code> → aha moment <code>~2.3–2.7 wps</code> → sharp rebuttal <code>~2.2 wps</code> → vain shock stunt finale); end every spoken line <code>≥0.30s</code> before the shot ends plus <code>+0.30s</code> clip tail padding so speech never clips; audit scripts pre-render for logic &amp; word-rate fit (<code>codex exec -m gpt-6-sol</code> / AI critic) and verify zero cutoffs post-render via Whisper ASR; keep dialogue-only cuts at <code>100%</code> character voices (no narrator unless requested).</li>
        </ul>
      </div>`;
      return;
    }

    if (tab === 'folders') {
      const folders = [
        { name: '🧠 Growing Memory & Learned Rules', path: '/home/laude/Projects/Zaude/memory/rules.json', desc: 'Persistent production rules & Shazam shot fingerprints auto-injected into the AI Director System Prompt and future runs.' },
        { name: 'Master Prompts (Shared in App)', path: '/home/laude/Projects/Zaude/prompts/master-prompts.json', desc: 'Directing directives (Cinema Camera, Better Fights, Zaude Multi-Shot Script, etc.) used by ✨ Advance Prompt.' },
        { name: '30-Shot Library & Stylize Presets', path: '/home/laude/Projects/Zaude/prompts/shot-library.json', desc: '30 character-swappable 1/2/3-RefMod shots, Background Recipes, Stylize Before/Afters, and Singularity v2 Playbook.' },
        { name: 'Visual RefMods Library', path: '/home/laude/Projects/Zaude/refmods', desc: 'Character & location folders with headshot.jpg, portrait walk.mp4 hover previews, meta.json (categories), and .deleted.json tombstones.' },
        { name: 'Room Acoustics Impulse Responses (IRs)', path: '/home/laude/Projects/Zaude/assets/irs', desc: 'Real room .wav impulse responses (dim-bar.wav, small-office.wav, hallway.wav, outdoor-street.wav, podcast-booth.wav) for FFmpeg afir convolution reverb.' },
        { name: 'Modal Serverless ComfyUI Server', path: '/home/laude/Projects/Zaude/modal/comfy_server.py', desc: 'Modal GPU Memory Snapshot + SageAttention deployment for Fast (L40S), Balanced (H100), and Ultra (H200) tiers.' },
        { name: 'Rendered AI Clips & Sidecars', path: '/home/laude/Videos/Zaude', desc: 'All generated MP4 clips plus their .json sidecars (storing saved_latent, RefMods, prompt, resolution).' },
        { name: 'Local ComfyUI & Models (Rizzar)', path: '/home/laude/ComfyUI', desc: 'Local ComfyUI install: models/unet/ (LTX 0.9.8 GGUF), models/vae/, models/clip/ (T5-XXL GGUF), custom_nodes/.' },
        { name: 'Zaude User Data & Prompt DB', path: '/home/laude/.config/Zaude', desc: 'Persistent prompt-db.json (learning prompt database), ai-tips.json, latent-names.json, zaude-settings.json, and ai-previews/.' },
        { name: 'Mannimmate Backend CLI', path: '/home/laude/Documents/MeineProgramme/mannimmate', desc: 'mannimmate_cli.py and refmod_graph.py driving Tranklena MiniMax-H3 workflows.' },
        { name: 'Anime Restore Workflow (MiniMax H3 → RIFE → Real-ESRGAN)', path: '/home/laude/Projects/Zaude/timing_engine/action_lock/workflows/anime_restore_minimax_rife_esrgan', desc: 'Resumable restore_shot.py CLI, README, and prompts (deployed on Tranklena at E:\\AI-Workspace\\anime_restore_minimax_rife_esrgan\\).' },
      ];
      body.innerHTML = `<div class="help-section help-manual">
        <h4>📂 Important Folders &amp; Configuration Files</h4>
        <p class="muted">Everything Zaude reads or writes lives in these predictable folders. Click <b>Open</b> to reveal in your file manager or <b>Copy</b> to copy the exact path.</p>
        <div class="help-folder-list">
          ${folders.map((f) => `
            <div class="help-folder-card">
              <div class="help-folder-head">
                <b>${esc(f.name)}</b>
                <div class="help-folder-btns">
                  <button type="button" data-copy="${esc(f.path)}">Copy</button>
                  ${aiApi && aiApi.reveal ? `<button type="button" data-reveal-path="${esc(f.path)}">Open</button>` : ''}
                </div>
              </div>
              <code class="help-path">${esc(f.path)}</code>
              <div class="muted">${esc(f.desc)}</div>
            </div>
          `).join('')}
        </div>
      </div>`;
      return;
    }

    if (tab === 'controls') {
      body.innerHTML = `<div class="help-section">
        <h4>Laptop Trackpad — Viewer</h4>
        <ul class="help-list">
          <li><b>Pinch</b>: Zoom / Scale video (<b>Shift + Pinch</b> = half-speed precision)</li>
          <li><b>Shift + Two-finger swipe</b> (L/R/U/D): Pan video Position X / Y (Apple Maps style)</li>
          <li><b>1-finger anchored screw turn</b> (or <b>R + scroll</b> / <b>Shift + Alt + drag</b>): Rotate video</li>
          <li><b>White inner frame</b>: Exact exported region (adapts to Export aspect ratio); darker outside shows off-frame clip area</li>
        </ul>
        <h4>Laptop Trackpad — Timeline &amp; Inspector</h4>
        <ul class="help-list">
          <li><b>Ctrl + horizontal swipe</b>: Fine-tune selected clip length</li>
          <li><b>Shift + horizontal swipe</b>: Move selected clip(s)</li>
          <li><b>Alt + horizontal swipe</b>: Slip source window</li>
          <li><b>Ctrl + vertical swipe</b> over a clip: Adjust clip volume</li>
          <li><b>Drag empty space Left → Right (Blue)</b>: Select fully enclosed clips (AutoCAD Window)</li>
          <li><b>Drag empty space Right → Left (Green)</b>: Select any touched clips (AutoCAD Crossing)</li>
          <li><b>Right-click 1 or more video clips</b>: ✨ FrameToFrame, ✨ FrameContinue, 🗣️ Lip-Sync Clip, ✨ Upscale &amp; Fix Faces (640p), ⚡ Fast 2× Upscale (NomosUni / RealESRGAN), ✨ SeedVR2 Temporal Upscale, Separate Audio, Mute, Split, Duplicate, Delete</li>
          <li><b>Inspector → 🔊 Room Acoustics</b>: Pick a room preset + reverb intensity + continuous room-tone bed level for unified dialogue/SFX acoustics</li>
        </ul>
        <h4>Keyboard &amp; Projects</h4>
        <ul class="help-list">
          <li><b>Space</b>: Play / Pause · <b>S</b>: Split at playhead · <b>← / →</b>: Step 1 frame (<b>Shift</b> = 1s)</li>
          <li><b>Ctrl+Z / Ctrl+Y</b>: Undo / Redo · <b>+ / −</b>: Zoom timeline</li>
          <li><b>Ctrl+S / Ctrl+O</b>: Save / Open self-contained <code>.zd</code> project archive (bundles all video &amp; audio)</li>
          <li><b>Double-click any Inspector slider</b>: Reset to default</li>
        </ul>
      </div>`;
      return;
    }

    if (tab === 'voice') {
      const cmdBasic = 'vv "Any line of dialogue."';
      const cmdNamed = 'vv -o line_01.wav -v anna "We should not be here."';
      const cmdSmall = 'vv -m 7m -o draft.wav "Scratch take for timing."';
      const cmdHiRes = 'vv -c 48k -o master.wav "Final take at 48 kHz."';
      const cmdStdin = 'echo "Piped line of dialogue." | vv -';
      const cmdClone = 'vv -r refs/karlsten_ref.wav -o line_02.wav "Come with me, quickly."';
      const cmdStream = 'vv --stream -o long_take.wav "A longer narration that streams while it renders."';
      const cmdPresets = 'vv --list-voices';
      const cmdSsh = 'ssh laude@xeon.local \'~/velvetvoice/vv -o /tmp/line.wav "Direct on the Xeon."\'';
      const cmdLogin = 'ssh laude@xeon.local \'~/velvetvoice/login.sh\'';
      const presetList = 'alba · anna · azelma · bill_boerst · caro_davy · charles · cosette · daan · eponine · estelle · eve · fantine · george · giovanni · jane · javert · jean · juergen · lola · marius · mary · michael · paul · peter_yearsley · rafael · stuart_bell · vera';

      body.innerHTML = `<div class="help-section help-manual">
        <div class="help-hero">
          <h3>🎙️ VelvetVoice — Local Text-to-Speech (CLI)</h3>
          <p class="muted">VelvetVoice is a 1-step flow-matching TTS model (18M / 7M) installed on the <b>Xeon</b>. Type a line on this machine, get a ready-to-import <b>WAV</b> back. It runs fully offline on the Xeon's CPU at roughly <b>5.7× realtime</b> in under 1 GB of RAM, so nothing heavy touches the laptop while you edit.</p>
        </div>

        <h4>1. What this is (and is not)</h4>
        <ul class="help-list">
          <li><b>VelvetVoice</b> = plain speech synthesis: text in, a clean mono WAV out. Best for dialogue lines, temp voice-overs, narration scratch tracks, and quick auditions of a scene's timing.</li>
          <li><b>Not the Audio Studio TTS</b>: the in-app <i>Cadence-Controlled TTS</i> goes through the generation pipeline to build timed clips with cadence tags (<code>[fast]</code>, <code>[pause 0.4s]</code>). Use VelvetVoice when you just need the audio file itself.</li>
          <li><b>No automatic lip-sync</b>: after dropping the WAV under a shot, use <b>right-click → 🗣️ Lip-Sync Clip</b> (LatentSync 1.6 / MuseTalk) if the mouth must match.</li>
          <li><b>Two voices families</b>: 27 built-in presets, plus <b>voice cloning</b> from any 3+ second reference clip of your own.</li>
        </ul>

        <h4>2. Basic CLI usage (run in any terminal here)</h4>
        <pre class="help-code">${esc(cmdBasic)}</pre>
        <button type="button" data-copy="${esc(cmdBasic)}">Copy</button>
        <ul class="help-list">
          <li>No <code>-o</code> given → writes <code>./vv-YYYYMMDD-HHMMSS.wav</code> in the current folder (drop it straight into your project folder before running the line).</li>
          <li>The only thing printed on success is the <b>absolute path</b> of the new WAV — safe to use in shell loops.</li>
          <li>Rendering happens on the Xeon over SSH; expect <b>~5–8 s</b> for a short line including transfer.</li>
        </ul>

        <h4>3. Pick a voice + output file</h4>
        <pre class="help-code">${esc(cmdNamed)}</pre>
        <button type="button" data-copy="${esc(cmdNamed)}">Copy</button>
        <pre class="help-code">${esc(cmdPresets)}</pre>
        <button type="button" data-copy="${esc(cmdPresets)}">Copy</button>
        <ul class="help-list">
          <li>Presets: ${esc(presetList)}</li>
          <li>Default voice is <code>alba</code>; set <code>VV_VOICE</code> / <code>VV_MODEL</code> in your environment to change the defaults.</li>
        </ul>

        <h4>4. Speed, quality and duration knobs</h4>
        <pre class="help-code">${esc(cmdSmall)}
${esc(cmdHiRes)}
${esc(cmdStream)}</pre>
        <button type="button" data-copy="${esc(cmdSmall + '\n' + cmdHiRes + '\n' + cmdStream)}">Copy all three</button>
        <ul class="help-list">
          <li><code>-m 7m</code>: smaller/faster model — perfect for scratch takes you will re-render later with the default <code>18m</code>.</li>
          <li><code>-c 24k | 48k | small</code>: output codec quality (24 kHz mono is the default and matches most video dialogue).</li>
          <li><code>--stream</code>: writes the WAV incrementally — one text, one <code>.wav</code> output. Handy for long narration.</li>
          <li>Text can also come from stdin: <code>${esc(cmdStdin)}</code> — use it to pipe scripted lines straight from a file or another tool.</li>
        </ul>

        <h4>5. Voice cloning (your own voice, or a character test)</h4>
        <pre class="help-code">${esc(cmdClone)}</pre>
        <button type="button" data-copy="${esc(cmdClone)}">Copy</button>
        <ul class="help-list">
          <li>The reference clip is uploaded to the Xeon for the render and deleted right after; you get the cloned line back locally.</li>
          <li>Use at least <b>3 seconds</b> of clean, single-speaker speech with no music or room echo.</li>
          <li>Cloning weights are gated on Hugging Face. Access is already configured (account <b>WitzPrinz</b>). If a clone run ever reports it cannot download the weights, re-authenticate:<br><code>${esc(cmdLogin)}</code></li>
        </ul>

        <h4>6. Batching / running directly on the Xeon</h4>
        <pre class="help-code">${esc(cmdSsh)}</pre>
        <button type="button" data-copy="${esc(cmdSsh)}">Copy</button>
        <ul class="help-list">
          <li>The laptop command is a thin wrapper around <code>~/velvetvoice/vv</code> on <code>xeon.local</code> — call that directly for batch renders that should not pay the transfer cost per line.</li>
          <li>Outputs land in <code>~/velvetvoice/out/</code> on the Xeon when you skip <code>-o</code> there.</li>
          <li>Full engine notes: <code>~/velvetvoice/README.md</code> on the Xeon (model versions, measured speed, reinstall steps).</li>
        </ul>

        <h4>7. Edit-friendly workflow</h4>
        <ul class="help-list">
          <li><b>Timing pass first</b>: render every line with <code>-m 7m</code> into the project folder, lay them on the timeline, and fix scene rhythm before spending time on quality.</li>
          <li><b>Final pass</b>: re-render only the lines you kept with the default <code>18m</code> model (<code>-c 48k</code> if the export needs it) and swap the clips in place.</li>
          <li><b>One file per line</b> named after the shot (<code>sh012_line01.wav</code>) keeps re-takes obvious and keeps the media bin readable.</li>
          <li><b>Character consistency</b>: store one reference clip per character in <code>refs/</code> and clone from it for every line of that character.</li>
        </ul>

        <h4>8. Troubleshooting</h4>
        <ul class="help-list">
          <li><b>"vv: no text given"</b>: pass the line as an argument or pipe it in; an empty argument list is rejected on purpose.</li>
          <li><b>"vv: remote render produced no audio"</b>: the Xeon did not answer or the render failed — check it with <code>xeon-status</code>, then retry.</li>
          <li><b>Cloning refuses to download weights</b>: the Hugging Face token expired — run the login helper above.</li>
          <li><b>"post-quantum key exchange" SSH chatter</b>: harmless sshd notice from the Xeon; the wrapper hides it.</li>
          <li><b>Very short or clipped line</b>: VelvetVoice speaks what it is given — add punctuation so it ends a sentence, and keep numbers/symbols spelled out when in doubt.</li>
        </ul>
      </div>`;
      return;
    }

    if (tab === 'mcp') {
      const srvPath = (agentInfo && agentInfo.mcpServerPath) || '/home/laude/Projects/Zaude/electron/mcp-server.cjs';
      const port = agentInfo && agentInfo.bridgePort;
      const mcpJson = JSON.stringify({
        mcpServers: {
          zaude: {
            command: 'node',
            args: [srvPath],
          },
        },
      }, null, 2);
      const claudeCmd = `claude mcp add zaude -- node "${srvPath}"`;
      const codexCmd = `codex mcp add zaude -- node "${srvPath}"`;
      const opencodeJson = JSON.stringify({
        mcp: {
          zaude: {
            type: 'local',
            command: ['node', srvPath],
            enabled: true,
          },
        },
      }, null, 2);

      body.innerHTML = `<div class="help-section">
        <div class="mcp-status-card">
          <span class="prov-dot ${port ? 'on' : ''}"></span>
          <div>
            <b>Zaude MCP Server</b>
            <div class="muted">${port ? `Live bridge active on 127.0.0.1:${port}` : 'Desktop bridge active when running Zaude desktop app'}</div>
          </div>
        </div>
        <p class="muted">Connect <b>Antigravity</b>, <b>Claude Code</b>, <b>Codex</b>, or <b>OpenCode</b> to Zaude's MCP server so any AI can inspect your timeline, perform edits, and write tips to the Help page.</p>

        <h4>Antigravity / Standard MCP JSON</h4>
        <pre class="help-code">${esc(mcpJson)}</pre>
        <button type="button" data-copy="${esc(mcpJson)}">Copy Antigravity / MCP JSON</button>

        <h4>Claude Code CLI</h4>
        <pre class="help-code">${esc(claudeCmd)}</pre>
        <button type="button" data-copy="${esc(claudeCmd)}">Copy Claude command</button>

        <h4>Codex CLI</h4>
        <pre class="help-code">${esc(codexCmd)}</pre>
        <button type="button" data-copy="${esc(codexCmd)}">Copy Codex command</button>

        <h4>OpenCode MCP Config</h4>
        <pre class="help-code">${esc(opencodeJson)}</pre>
        <button type="button" data-copy="${esc(opencodeJson)}">Copy OpenCode JSON</button>
      </div>`;
      return;
    }

    // AI Tips & Tricks tab
    const q = search.trim().toLowerCase();
    const shown = q
      ? tips.filter((t) => `${t.title} ${t.category} ${t.author} ${t.body}`.toLowerCase().includes(q))
      : tips;

    const cards = shown.length
      ? shown.map((t) => `
          <article class="tip-card">
            <div class="tip-head">
              <b>${esc(t.title)}</b>
              <span class="tip-badge">${esc(t.category || 'General')}</span>
              <span class="tip-author muted">by ${esc(t.author || 'AI')}</span>
              <span class="grow"></span>
              <button type="button" class="area-btn" data-tip-rm="${esc(t.id)}" title="Delete tip">×</button>
            </div>
            <div class="tip-body">${esc(t.body)}</div>
          </article>`).join('')
      : '<p class="muted">No matching tips yet. Ask an AI in AI Chat (or via MCP) to add tips here, or write one below!</p>';

    body.innerHTML = `<div class="help-section">
      <div class="tips-toolbar">
        <input class="tips-search" aria-label="Search tips" type="search" placeholder="Search tips…" value="${esc(search)}">
        <span class="muted">${shown.length} tip${shown.length === 1 ? '' : 's'}</span>
      </div>
      <div class="tips-list">${cards}</div>
      <form class="tip-form">
        <div class="lbl">Add a tip or trick</div>
        <div class="tip-form-row">
          <label>Title<input name="title" required maxlength="120"></label>
          <label>Category<input name="category" maxlength="40" value="Workflow"></label>
        </div>
        <label>Tip<textarea name="body" rows="2" required maxlength="4000"></textarea></label>
        <button type="submit" class="primary">Save Tip</button>
      </form>
    </div>`;
  }

  root.addEventListener('click', (e) => {
    const tBtn = e.target.closest('[data-help-tab]');
    if (tBtn) { tab = tBtn.dataset.helpTab; render(); return; }
    const copyBtn = e.target.closest('[data-copy]');
    if (copyBtn) { copyText(copyBtn.dataset.copy, copyBtn); return; }
    const revBtn = e.target.closest('[data-reveal-path]');
    if (revBtn && aiApi && aiApi.reveal) { aiApi.reveal(revBtn.dataset.revealPath); return; }
    const rmBtn = e.target.closest('[data-tip-rm]');
    if (rmBtn && api && api.removeTip) {
      api.removeTip(rmBtn.dataset.tipRm).then((res) => {
        if (res && Array.isArray(res.tips)) { tips = res.tips; render(); }
      });
    }
  });

  root.addEventListener('input', (e) => {
    if (e.target.matches('.tips-search')) {
      search = e.target.value;
      render();
      const inp = root.querySelector('.tips-search');
      if (inp) { inp.focus(); inp.setSelectionRange(search.length, search.length); }
    }
  });

  root.addEventListener('submit', async (e) => {
    const form = e.target.closest('.tip-form');
    if (!form) return;
    e.preventDefault();
    const fd = new FormData(form);
    if (api && api.addTip) {
      const res = await api.addTip({
        title: fd.get('title'),
        category: fd.get('category'),
        author: 'You',
        body: fd.get('body'),
      });
      if (res && res.ok && Array.isArray(res.tips)) {
        tips = res.tips;
        render();
      }
    }
  });

  const offTips = api && api.onTipsUpdated
    ? api.onTipsUpdated((nextTips) => { tips = Array.isArray(nextTips) ? nextTips : tips; if (tab === 'tips') render(); })
    : null;

  if (api && api.listTips) {
    api.listTips().then((list) => { tips = Array.isArray(list) ? list : []; render(); }).catch(() => render());
  } else {
    render();
  }
  if (api && api.info) {
    api.info().then((info) => { agentInfo = info; if (tab === 'mcp') render(); }).catch(() => {});
  }

  return {
    el: root,
    update() {},
    destroy() { if (offTips) offTips(); window.removeEventListener('zaude:help-tab', onRequestedHelpTab); },
  };
}

export function maskingPanel({ store, actions }) {
  const root = el(`<div class="panel inspector masking-panel"></div>`);
  let busy = false;
  let statusMsg = '';
  let progressPct = 0;
  let aiModel = 'birefnet-general';
  let aiFeather = 1;
  let aiErode = 0;
  let capInfo = null;
  let lastStructKey = '';

  const maskApi = typeof window !== 'undefined' ? window.zaudeMask : null;
  const offProgress = maskApi && maskApi.onProgress
    ? maskApi.onProgress((p) => {
        if (!p) return;
        progressPct = Math.round(Math.max(0, Math.min(1, Number(p.progress) || 0)) * 100);
        if (p.message) statusMsg = p.message;
        const bar = root.querySelector('.mask-progress-fill');
        const txt = root.querySelector('.mask-status-text');
        if (bar) bar.style.width = `${progressPct}%`;
        if (txt) txt.textContent = statusMsg || `${progressPct}%`;
      })
    : null;

  if (maskApi && maskApi.info) {
    maskApi.info().then((info) => {
      capInfo = info;
      lastStructKey = '';
      update(store.get());
    }).catch(() => {});
  }

  function sliderHtml(clip, prop) {
    const def = T.PROPS[prop];
    const val = T.propValue(clip, prop);
    return `
      <label class="prop-row">
        <span class="prop-label">${def.label}</span>
        <input type="range" data-mask-prop="${prop}" min="${def.min}" max="${def.max}" step="${def.step}" value="${val}">
        <span class="prop-val" data-mask-val="${prop}">${def.format(val)}</span>
      </label>`;
  }

  function render(s) {
    const clip = s.selected ? T.findClip(s.clips, s.selected) : null;
    if (!clip || (clip.kind !== 'video' && clip.kind !== 'image')) {
      root.innerHTML = `
        <div class="inspector-body" style="padding:12px;">
          <h3 style="margin:0 0 8px 0;font-size:13px;">Masking</h3>
          <p class="muted" style="font-size:12px;line-height:1.45;">
            Select a video or image clip on the timeline (such as a <strong>V2</strong> overlay) to cut out a subject or apply a live shape mask.
          </p>
        </div>`;
      return;
    }

    const shape = clip.maskShape || 'none';
    const invert = Boolean(clip.maskInvert);
    const hasAlphaCutout = Boolean(clip.unmaskedPath) || /\.webm$/i.test(String(clip.path || ''));
    const aiAvailable = capInfo ? capInfo.available : Boolean(maskApi);
    const models = (capInfo && Array.isArray(capInfo.models) && capInfo.models.length)
      ? capInfo.models
      : [
          { id: 'birefnet-general', label: 'BiRefNet HD (Best AI Cutout)' },
          { id: 'bria-rmbg', label: 'BRIA RMBG-2.0 (Clean Edges)' },
          { id: 'birefnet-general-lite', label: 'BiRefNet Fast (Lite)' },
          { id: 'isnet-general-use', label: 'IS-Net General' },
          { id: 'u2net_human_seg', label: 'Human Only (u2net)' },
        ];

    root.innerHTML = `
      <div class="inspector-body" style="padding:10px;display:flex;flex-direction:column;gap:12px;overflow:auto;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <strong style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(clip.name)}</strong>
          <span class="muted" style="font-size:11px;">${escapeHtml(clip.track || 'V1')}${hasAlphaCutout ? ' · Alpha' : ''}</span>
        </div>

        <section style="border:1px solid var(--border,#2b2f3a);border-radius:6px;padding:10px;display:flex;flex-direction:column;gap:8px;">
          <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;opacity:0.8;">AI Subject Cutout</div>
          <label class="prop-row" style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <span class="prop-label">Model</span>
            <select data-mask-ai="model" style="flex:1;max-width:190px;">
              ${models.map((m) => `<option value="${escapeHtml(m.id)}"${m.id === aiModel ? ' selected' : ''}>${escapeHtml(m.label)}</option>`).join('')}
            </select>
          </label>
          <label class="prop-row">
            <span class="prop-label">Edge Softness</span>
            <input type="range" data-mask-ai="feather" min="0" max="8" step="0.5" value="${aiFeather}">
            <span class="prop-val" data-mask-ai-val="feather">${aiFeather}px</span>
          </label>
          <label class="prop-row">
            <span class="prop-label">Shrink / Grow</span>
            <input type="range" data-mask-ai="erode" min="-3" max="3" step="1" value="${aiErode}">
            <span class="prop-val" data-mask-ai-val="erode">${aiErode > 0 ? `+${aiErode}` : aiErode}px</span>
          </label>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn primary" data-mask-action="cutout" ${busy || !aiAvailable ? 'disabled' : ''}>
              ${busy ? 'Cutting out…' : 'Cut Out Subject (AI Mask)'}
            </button>
            ${clip.unmaskedPath ? `<button type="button" class="btn" data-mask-action="restore" ${busy ? 'disabled' : ''}>Restore Original</button>` : ''}
          </div>
          ${!aiAvailable ? `<div class="muted" style="font-size:11px;">rembg Python environment not detected.</div>` : ''}
          ${busy || statusMsg ? `
            <div style="display:flex;flex-direction:column;gap:4px;">
              <div style="height:5px;background:rgba(255,255,255,0.1);border-radius:3px;overflow:hidden;">
                <div class="mask-progress-fill" style="height:100%;width:${progressPct}%;background:var(--accent,#5ea1ff);transition:width 120ms linear;"></div>
              </div>
              <div class="mask-status-text muted" style="font-size:11px;">${escapeHtml(statusMsg || `${progressPct}%`)}</div>
            </div>` : ''}
        </section>

        <section style="border:1px solid var(--border,#2b2f3a);border-radius:6px;padding:10px;display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;align-items:center;justify-content:space-between;">
            <span style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;opacity:0.8;">Live Shape Mask</span>
            <button type="button" class="btn" data-mask-action="reset" style="font-size:11px;padding:2px 8px;">Reset</button>
          </div>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn${shape === 'none' ? ' primary' : ''}" data-mask-shape="none">None</button>
            <button type="button" class="btn${shape === 'rect' ? ' primary' : ''}" data-mask-shape="rect">Rectangle</button>
            <button type="button" class="btn${shape === 'ellipse' ? ' primary' : ''}" data-mask-shape="ellipse">Ellipse</button>
          </div>
          ${shape !== 'none' ? `
            ${sliderHtml(clip, 'maskX')}
            ${sliderHtml(clip, 'maskY')}
            ${sliderHtml(clip, 'maskW')}
            ${sliderHtml(clip, 'maskH')}
            ${sliderHtml(clip, 'maskFeather')}
            <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;">
              <input type="checkbox" data-mask-action="invert"${invert ? ' checked' : ''}>
              <span>Invert Mask</span>
            </label>
          ` : `<p class="muted" style="margin:0;font-size:11px;">Choose Rectangle or Ellipse to add a feathered shape mask on top of the clip.</p>`}
        </section>

        <p class="muted" style="margin:0;font-size:11px;line-height:1.4;">
          Tip: Place masked clips on <strong>V2</strong> and drag directly in the Viewer (or use Inspector → Transform) to move, scale, and rotate the subject over V1.
        </p>
      </div>`;
  }

  root.addEventListener('click', async (e) => {
    const shapeBtn = e.target.closest('[data-mask-shape]');
    if (shapeBtn) {
      actions.setMaskShape(shapeBtn.dataset.maskShape);
      return;
    }
    const actBtn = e.target.closest('[data-mask-action]');
    if (!actBtn) return;
    const act = actBtn.dataset.maskAction;
    if (act === 'reset') {
      actions.resetMask();
      return;
    }
    const s = store.get();
    const clip = s.selected ? T.findClip(s.clips, s.selected) : null;
    if (!clip) return;
    if (act === 'restore') {
      actions.restoreUnmasked(clip.id);
      statusMsg = 'Restored original clip.';
      progressPct = 0;
      lastStructKey = '';
      update(store.get());
      return;
    }
    if (act === 'cutout' && maskApi && maskApi.cutout && !busy) {
      const sourcePath = clip.unmaskedPath || clip.path;
      if (!sourcePath) return;
      busy = true;
      progressPct = 2;
      statusMsg = 'Starting AI subject cutout…';
      lastStructKey = '';
      update(store.get());
      try {
        const res = await maskApi.cutout({
          inputPath: sourcePath,
          model: aiModel,
          feather: aiFeather,
          erode: aiErode,
        });
        if (res && res.ok && res.path) {
          actions.applyCutoutMask(clip.id, res.path);
          progressPct = 100;
          statusMsg = 'Subject cutout applied! Drag in Viewer to reposition.';
        } else {
          statusMsg = (res && res.error) ? `Error: ${res.error}` : 'AI cutout failed.';
        }
      } catch (err) {
        statusMsg = `Error: ${err.message || err}`;
      } finally {
        busy = false;
        lastStructKey = '';
        update(store.get());
      }
    }
  });

  root.addEventListener('input', (e) => {
    const propEl = e.target.closest('[data-mask-prop]');
    if (propEl) {
      const prop = propEl.dataset.maskProp;
      const val = Number(propEl.value);
      const valEl = root.querySelector(`[data-mask-val="${prop}"]`);
      if (valEl && T.PROPS[prop]) valEl.textContent = T.PROPS[prop].format(val);
      actions.setProp(prop, val, true);
      return;
    }
    const aiEl = e.target.closest('[data-mask-ai]');
    if (aiEl) {
      const key = aiEl.dataset.maskAi;
      if (key === 'feather') {
        aiFeather = Number(aiEl.value);
        const v = root.querySelector('[data-mask-ai-val="feather"]');
        if (v) v.textContent = `${aiFeather}px`;
      } else if (key === 'erode') {
        aiErode = Number(aiEl.value);
        const v = root.querySelector('[data-mask-ai-val="erode"]');
        if (v) v.textContent = `${aiErode > 0 ? `+${aiErode}` : aiErode}px`;
      }
    }
  });

  root.addEventListener('change', (e) => {
    const propEl = e.target.closest('[data-mask-prop]');
    if (propEl) {
      actions.setProp(propEl.dataset.maskProp, Number(propEl.value), false);
      return;
    }
    const aiEl = e.target.closest('[data-mask-ai]');
    if (aiEl && aiEl.dataset.maskAi === 'model') {
      aiModel = aiEl.value;
      return;
    }
    const invEl = e.target.closest('[data-mask-action="invert"]');
    if (invEl) {
      actions.toggleMaskInvert();
    }
  });

  function update(s) {
    const clip = s.selected ? T.findClip(s.clips, s.selected) : null;
    const key = clip
      ? `${clip.id}|${clip.path}|${clip.unmaskedPath || ''}|${clip.track}|${clip.maskShape || 'none'}|${Boolean(clip.maskInvert)}|${busy}|${capInfo ? capInfo.available : 'x'}`
      : `none|${busy}`;
    if (key !== lastStructKey) {
      lastStructKey = key;
      render(s);
    } else if (clip && T.hasShapeMask(clip)) {
      for (const prop of T.MASK_PROPS) {
        const inp = root.querySelector(`[data-mask-prop="${prop}"]`);
        const valEl = root.querySelector(`[data-mask-val="${prop}"]`);
        const v = T.propValue(clip, prop);
        if (inp && document.activeElement !== inp) inp.value = String(v);
        if (valEl) valEl.textContent = T.PROPS[prop].format(v);
      }
    }
  }

  update(store.get());
  return {
    el: root,
    update,
    destroy() { if (offProgress) offProgress(); },
  };
}

export const PANEL_BUILDERS = {
  bin: binPanel,
  viewer: viewerPanel,
  timeline: timelinePanel,
  inspector: inspectorPanel,
  tools: toolsPanel,
  aichat: aiChatPanel,
  help: helpPanel,
  masking: maskingPanel,
  imagegen: imageGenPanel,
  multishot: multiShotPanel,
  dub: dubPanel,
  remote: remotePanel,
};
