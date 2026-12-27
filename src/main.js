// Starts the editor: state, playback, the window layout, panels, and keyboard shortcuts.
import * as T from './timeline.js';
import { createStore } from './store.js';
import { createEngine } from './engine.js';
import { createActions, initialState } from './actions.js';
import { createWorkspace } from './workspace.js';
import { PANEL_BUILDERS } from './panels.js';
import { installDialogFocus } from './dialog-focus.js';
import { installScrub } from './scrub.js';
import { createThumbCache } from './thumbs.js';
import { createWaveformCache } from './waveform.js';
import { initCircle } from './circle.js';
import { installAgentBridge } from './agent-bridge.js';
import { initAudioPortal } from './audio-portal.js';
import { initQwenVoice } from './qwen-voice-ui.js';
import { initMusicSync } from './music-sync.js';
import { initDanceFx } from './dance-fx-ui.js';
import { initChoreo } from './choreo-ui.js';
import { initVoiceRecordAndXva } from './voice-record-xva.js';
import { initGpuManager } from './gpu-manager-ui.js';
import { validSetState } from './set3d-state.js';

const store = createStore(initialState());
const engine = createEngine(store);
const actions = createActions(store, engine);
if (window.zaudeQA && window.zaudeQA.enabled) window.__zaudeQA = { store, actions, T };
window.__zaudeGetProjectSet = () => store.get().set3d;
window.__zaudeSaveProjectSet = (definition) => {
  if (!validSetState(definition)) return;
  store.set({ set3d: structuredClone(definition) });
  actions.scheduleSave();
};
const thumbs = createThumbCache({
  getMediaUrl: engine.getMediaUrl,
  isPaused: () => Boolean(store.get().playing),
});
store.subscribe((s) => {
  if (!s.playing) thumbs.resume();
});
const waveforms = createWaveformCache({
  fetchWaveform: (filePath) => (window.zaudeProject && window.zaudeProject.waveform ? window.zaudeProject.waveform(filePath) : Promise.resolve(null)),
});

const ctx = {
  store,
  actions,
  engine,
  thumbs,
  waveforms,
  openRemote: () => document.getElementById('remote-open').click(),
};

const workspaceEl = document.getElementById('workspace');
const workspace = createWorkspace(workspaceEl, {
  store,
  createPanel: (type) => PANEL_BUILDERS[type](ctx),
  onLayoutChange: () => engine.sync(),
});
ctx.workspace = workspace;
workspace.init();
installDialogFocus();
installScrub(workspaceEl, { store, actions });
installAgentBridge({ store, actions, workspace });
initAudioPortal({ store, actions });
initQwenVoice({ actions });
initMusicSync({ store, actions });
initDanceFx({ store, actions, engine });
initChoreo({ store, actions });
initVoiceRecordAndXva({ store, actions, engine });
initGpuManager();
initCircle({ store, actions, engine });

// Recording lines has its own keys (Space, R, N, B) while the Voice Lines window is open. It is asked before all other shortcuts.
window.addEventListener('keydown', (e) => {
  if (!ctx.dubKeys || !ctx.dubKeys(e)) return;
  e.preventDefault(); e.stopImmediatePropagation();
}, true);

const appMenu = document.getElementById('app-menu');
const menuTrigger = document.getElementById('menu-trigger');
appMenu.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (button && button.id !== 'modal-usage-btn') appMenu.hidePopover();
}, true);
for (const el of [menuTrigger, appMenu]) {
  el.addEventListener('keydown', (event) => {
    if ([' ', 'Enter', 'Escape'].includes(event.key)) event.stopPropagation();
  });
}
document.getElementById('windows-open').addEventListener('click', () => {
  workspace.openWindowsMenu(menuTrigger);
});
document.getElementById('dub-open').addEventListener('click', () => workspace.ensurePanel('dub'));
document.getElementById('new-project').addEventListener('click', () => actions.newProject());
document.getElementById('open-folder').addEventListener('click', () => actions.importFolder());
// The project that was open last is one click away.
const recentBtn = document.getElementById('open-recent');
const lastProject = () => { try { return localStorage.getItem('zaude.lastProject') || ''; } catch { return ''; } };
const showRecent = () => { const p = lastProject(); recentBtn.hidden = !p; recentBtn.textContent = `Open again: ${p.split(/[\\/]/).filter(Boolean).slice(-2).join(' / ')}`; };
recentBtn.addEventListener('click', () => actions.openFolder(lastProject()));
showRecent();
store.subscribe((s) => { if (s.projectFolder && s.projectFolder !== lastProject()) { try { localStorage.setItem('zaude.lastProject', s.projectFolder); } catch { /* full */ } showRecent(); } });
document.getElementById('open-zd').addEventListener('click', () => actions.openZd());
document.getElementById('save-zd').addEventListener('click', (e) => actions.saveZd(e.shiftKey));
// Floating AI Chat window (draggable, resizable, toggleable from top bar)
let floatingChatPanel = null;
const chatFloat = document.getElementById('aichat-float');
const chatFloatBody = document.getElementById('aichat-float-body');
const chatFloatHead = document.getElementById('aichat-float-head');
document.getElementById('aichat-open').addEventListener('click', () => {
  if (!chatFloat || !chatFloatBody) return workspace.ensurePanel('aichat');
  if (!floatingChatPanel) {
    floatingChatPanel = PANEL_BUILDERS.aichat(ctx);
    chatFloatBody.appendChild(floatingChatPanel.el);
    if (floatingChatPanel.update) floatingChatPanel.update(store.get());
  }
  chatFloat.hidden = !chatFloat.hidden;
});
document.getElementById('aichat-float-close')?.addEventListener('click', () => { if (chatFloat) chatFloat.hidden = true; });
document.getElementById('aichat-float-dock')?.addEventListener('click', () => {
  if (chatFloat) chatFloat.hidden = true;
  workspace.ensurePanel('aichat');
});
if (chatFloatHead && chatFloat) {
  chatFloatHead.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    e.preventDefault();
    const r = chatFloat.getBoundingClientRect();
    const ox = e.clientX - r.left;
    const oy = e.clientY - r.top;
    chatFloat.style.right = 'auto';
    chatFloat.style.bottom = 'auto';
    chatFloat.style.left = r.left + 'px';
    chatFloat.style.top = r.top + 'px';
    const onMove = (ev) => {
      chatFloat.style.left = Math.max(8, Math.min(window.innerWidth - 120, ev.clientX - ox)) + 'px';
      chatFloat.style.top = Math.max(8, Math.min(window.innerHeight - 60, ev.clientY - oy)) + 'px';
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
}
document.getElementById('help-open').addEventListener('click', () => workspace.ensurePanel('help'));
window.addEventListener('zaude:open-help', (e) => {
  workspace.ensurePanel('help');
  window.dispatchEvent(new CustomEvent('zaude:help-tab', { detail: { tab: (e.detail && e.detail.tab) || 'guide' } }));
});
document.getElementById('imagegen-open').addEventListener('click', () => workspace.ensurePanel('imagegen'));
document.getElementById('multishot-open').addEventListener('click', () => workspace.ensurePanel('multishot'));
document.getElementById('export-top').addEventListener('click', () => {
  workspace.ensurePanel('inspector');
  actions.toggleExport();
});

// Expose active timeline clip info for AI Studio's Stylize segment picker
window.__zaudeGetStylizeSource = async () => {
  const s = store.get();
  const sel = s.selected ? T.findClip(s.clips, s.selected) : null;
  const atHead = T.clipAt(s.clips.filter((c) => c.kind === 'video' && c.path), s.playhead);
  const clip = (sel && sel.kind === 'video' && sel.path) ? sel : (atHead || s.clips.find((c) => c.kind === 'video' && c.path));
  if (!clip) return null;
  const url = await engine.getMediaUrl(clip.path);
  const srcDur = Number(clip.srcDur) || Number(clip.dur) || 10;
  const segStart = Math.max(0, Math.round((Number(clip.srcIn) || 0) * 100) / 100);
  const segEnd = Math.min(srcDur, Math.round((segStart + Math.min(clip.dur || 5, 7)) * 100) / 100);
  return {
    clipId: clip.id,
    name: clip.name,
    path: clip.path,
    url,
    srcDur,
    clipStart: clip.start,
    start: segStart,
    end: Math.max(segStart + 0.5, segEnd),
  };
};

// AI render events come from the text to video dialog (ai-ui.js)
window.addEventListener('zaude:t2v', (e) => actions.generationEvent(e.detail));

// Check real audio streams of video clips whenever the clip list changes (cached per file).
let lastClipsRef = null;
let audioCheckTimer = null;
store.subscribe((s) => {
  if (s.clips === lastClipsRef) return;
  lastClipsRef = s.clips;
  clearTimeout(audioCheckTimer);
  audioCheckTimer = setTimeout(() => actions.verifyAudioFlags(), 400);
});

// Drag & drop from the file manager. Dropping on the timeline places the files at the drop point
// (on the track under the pointer); dropping anywhere else adds them to the Bin.
const hasFiles = (e) => Array.from((e.dataTransfer && e.dataTransfer.types) || []).includes('Files');
const dropTargetOf = (e) => {
  if (e.target.closest && e.target.closest('.modal:not([hidden])')) return 'modal';
  return e.target.closest && e.target.closest('.timeline') ? 'timeline' : 'app';
};
let dropHint = null;
const clearDropHint = () => { document.body.classList.remove('file-drag'); dropHint?.remove(); dropHint = null; };
window.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault(); // without this Electron would navigate to the dropped file
  const where = dropTargetOf(e);
  if (where === 'modal') { if (!e.defaultPrevented) e.dataTransfer.dropEffect = 'none'; return; }
  e.dataTransfer.dropEffect = 'copy';
  document.body.classList.add('file-drag');
  if (!dropHint) {
    dropHint = document.createElement('div');
    dropHint.className = 'file-drop-hint';
    document.body.appendChild(dropHint);
  }
  dropHint.textContent = where === 'timeline' ? 'Drop to place on the timeline here' : 'Drop to add to the Bin — or drop on the timeline to place it';
}, false);
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) clearDropHint(); });
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  clearDropHint();
  if (dropTargetOf(e) === 'modal') return; // dialogs (e.g. AI Studio frame slots) handle their own drops
  const api = window.zaudeProject;
  const paths = Array.from(e.dataTransfer.files || [])
    .map((f) => (api && api.pathForFile ? api.pathForFile(f) : f.path) || '')
    .filter(Boolean);
  let at = null;
  if (dropTargetOf(e) === 'timeline') {
    const s = store.get();
    const row = Array.from(document.querySelectorAll('.timeline .trk[data-track]'))
      .find((r) => { const b = r.getBoundingClientRect(); return e.clientY >= b.top && e.clientY <= b.bottom; });
    const canvasEl = document.querySelector('.timeline .canvas');
    const rect = canvasEl ? canvasEl.getBoundingClientRect() : { left: 0 };
    const raw = Math.round(Math.max(0, (e.clientX - rect.left) / (s.pps || 100)) * T.FPS) / T.FPS; // whole frames
    at = { track: row ? row.dataset.track : null, time: actions.snapTime(raw, s.pps || 100) };
  }
  actions.importDroppedFiles(paths, at);
});

// Global Space = play / pause. Works everywhere (open dialogs, focused buttons,
// sliders, checkboxes) except where Space types text or flies the 3D set camera.
const typesText = (el) => {
  if (!el || !el.closest) return false;
  if (el.isContentEditable || el.closest('textarea, select, [contenteditable=""], [contenteditable="true"]')) return true;
  const input = el.closest('input');
  return Boolean(input) && !['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'color', 'file', 'image'].includes(input.type);
};
const isSpace = (e) => e.code === 'Space' || e.key === ' ';
window.addEventListener('keydown', (e) => {
  if (!isSpace(e) || e.ctrlKey || e.metaKey || e.altKey || typesText(e.target) || document.pointerLockElement) return;
  e.preventDefault();
  e.stopPropagation();
  if (!e.repeat) actions.togglePlay();
}, true);
// Chromium activates a focused button on Space keyup; swallow it so Space never also clicks.
window.addEventListener('keyup', (e) => {
  if (isSpace(e) && !typesText(e.target) && !document.pointerLockElement) e.preventDefault();
}, true);

// keyboard shortcuts, ignored while typing or in a dialog
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.target.matches('input, textarea, select') || document.querySelector('.modal:not([hidden])')) return;
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod && key === 'z') { e.preventDefault(); return e.shiftKey ? actions.redo() : actions.undo(); }
  if (mod && key === 'y') { e.preventDefault(); return actions.redo(); }
  if (mod && key === 's') { e.preventDefault(); return actions.saveZd(e.shiftKey); }
  if (mod && key === 'o') { e.preventDefault(); return actions.openZd(); }
  if (mod) return;
  if (e.key === 'Escape' && store.get().eyedropper) { e.preventDefault(); return actions.setEyedropper(false); }
  if (key === 's') { e.preventDefault(); return actions.split(); }
  if (key === 'a') { e.preventDefault(); return actions.selectForward(e.shiftKey); }
  if (key === 'l') { e.preventDefault(); return actions.toggleLock(); }
  if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    e.preventDefault();
    const step = e.shiftKey ? 1 : 1 / T.FPS;
    return actions.nudgeSelection(e.key === 'ArrowLeft' ? -step : step);
  }
  if (key === 'm') { e.preventDefault(); return actions.addBeatMarker(); }
  if (e.key === 'ArrowLeft') { e.preventDefault(); return actions.stepBy(e.shiftKey ? -1 : -1 / T.FPS); }
  if (e.key === 'ArrowRight') { e.preventDefault(); return actions.stepBy(e.shiftKey ? 1 : 1 / T.FPS); }
  if (e.key === 'Home') { e.preventDefault(); return actions.seekTo(0); }
  if (e.key === 'End') { e.preventDefault(); return actions.seekTo(T.projectEnd(store.get().clips)); }
  if (e.key === '=' || e.key === '+') return actions.zoomIn();
  if (e.key === '-' || e.key === '_') return actions.zoomOut();
  if (e.key === 'Delete' || e.key === 'Backspace') { if (store.get().selected) { if (e.shiftKey) actions.ripple(); else actions.deleteSelected(); } } // Shift: ripple delete
});

// the wheel and drag gestures are installed by installScrub; the Windows menu closes itself on outside clicks
window.zaudeEditor = { store, actions, engine, workspace };
