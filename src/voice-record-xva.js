// Top-bar Microphone Record (Ctrl+Shift+R with 3-2-1 countdown into highlighted audio channel)
// + Microphone Device Picker + xVASynth Voice Profile Conversion & Mic Voice Cloning dialog.
import { refmodsList } from './project-refmods.js';

const $ = (id) => document.getElementById(id);

export const MIC_STORAGE_KEY = 'zaude.selectedMicDeviceId';

export function buildAudioConstraints(deviceId) {
  const id = typeof deviceId === 'string' ? deviceId.trim() : '';
  const rawAudio = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  };
  if (!id || id === 'default') return { audio: rawAudio };
  return { audio: { ...rawAudio, deviceId: { exact: id } } };
}

export function formatMicDevices(devices = []) {
  const seen = new Set();
  const list = [];
  let idx = 1;
  for (const d of devices || []) {
    if (!d || d.kind !== 'audioinput') continue;
    const id = String(d.deviceId || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const rawLabel = String(d.label || '').trim();
    const label = rawLabel || (id === 'default' ? 'System Default Microphone' : `Microphone ${idx}`);
    list.push({ deviceId: id, label });
    idx += 1;
  }
  return list;
}

export async function openSelectedMicStream(deviceId, mediaDevices = (typeof navigator !== 'undefined' ? navigator.mediaDevices : null)) {
  if (!mediaDevices || !mediaDevices.getUserMedia) {
    throw new Error('Microphone capture is unavailable in this environment.');
  }
  const constraints = buildAudioConstraints(deviceId);
  try {
    return await mediaDevices.getUserMedia(constraints);
  } catch (err) {
    // If a previously saved USB/Bluetooth mic was unplugged, fall back gracefully to default mic
    if (deviceId && err && (err.name === 'OverconstrainedError' || err.name === 'NotFoundError')) {
      return await mediaDevices.getUserMedia({ audio: true });
    }
    throw err;
  }
}

export function mergeVoiceCharacters(refmods = [], xvaChars = []) {
  const cards = [];
  const seen = new Set();
  for (const m of refmods || []) {
    if (!m) continue;
    const refmodFile = String(m.file || m.id || '').trim();
    if (!refmodFile) continue;
    const key = `refmod:${refmodFile}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const name = String(m.name || m.firstName || refmodFile).trim();
    const category = String(m.category || '').trim();
    // Skip pure location/environment refmods when character voices exist
    if (category.toLowerCase() === 'location' && !m.hasVoice) continue;
    cards.push({
      id: key,
      kind: 'refmod',
      name,
      sub: m.hasVoice ? 'Character Voice' : (category || 'RefMod'),
      imageUrl: m.headshotUrl || null,
      voiceUrl: (m.hasVoice && m.voiceUrl) ? m.voiceUrl : null,
      refmodFile,
      searchText: `${name} ${category} ${refmodFile}`.toLowerCase(),
      rank: (m.hasVoice && m.headshotUrl ? 0 : (m.headshotUrl ? 1 : (m.hasVoice ? 2 : 3))),
      raw: m,
    });
  }
  for (const c of xvaChars || []) {
    if (!c || !c.id) continue;
    const key = `xva:${c.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    cards.push({
      id: key,
      kind: 'xva',
      name: String(c.name || c.voiceId || c.id).trim(),
      sub: c.isRvc ? 'Qwen3 Voice' : (c.isClone ? 'Mic Clone' : String(c.game || 'xVASynth')),
      imageUrl: c.imageUrl || null,
      voiceUrl: c.voiceUrl || null,
      refmodFile: null,
      searchText: `${c.name || ''} ${c.game || ''} ${c.voiceId || ''}`.toLowerCase(),
      rank: c.isRvc ? 0 : (c.isClone ? 1 : 4),
      raw: c,
    });
  }
  cards.sort((a, b) => (a.rank - b.rank) || a.name.localeCompare(b.name));
  return cards;
}

function getSavedMicId() {
  try { return localStorage.getItem(MIC_STORAGE_KEY) || ''; } catch { return ''; }
}

function saveMicId(deviceId) {
  try {
    if (deviceId) localStorage.setItem(MIC_STORAGE_KEY, deviceId);
    else localStorage.removeItem(MIC_STORAGE_KEY);
  } catch { /* ignore storage restrictions */ }
}

function playCountdownBeep(finalBeep = false) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = finalBeep ? 880 : 520;
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + (finalBeep ? 0.22 : 0.12));
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (finalBeep ? 0.24 : 0.14));
    setTimeout(() => { try { ctx.close(); } catch { /* ignore */ } }, 350);
  } catch { /* non-fatal */ }
}

export function initVoiceRecordAndXva({ store, actions, engine = null }) {
  const recBtn = $('record-top');
  const micSelectTop = $('mic-device-select');
  const micSelectXva = $('xva-mic-select');
  const micRefreshXva = $('xva-mic-refresh');
  const countdownEl = $('record-countdown');
  const countdownNum = $('record-countdown-num');
  const countdownSub = $('record-countdown-sub');

  let state = 'idle'; // idle | countdown | recording
  let mediaRecorder = null;
  let mediaStream = null;
  let chunks = [];
  let recTimer = null;
  let recStartMs = 0;
  let recordTargetTrack = 'A1';
  let recordStartPlayhead = 0;
  let countdownCancel = false;
  let meterCtx = null;
  let meterTimer = null;
  let liveRecPeaks = [];
  let selectedMicId = getSavedMicId();
  let availableMics = [];
  let micLabelsUnlocked = false;

  function selectedMicLabel() {
    const found = availableMics.find((m) => m.deviceId === selectedMicId);
    return found ? found.label : 'Default Mic';
  }

  function renderMicSelects() {
    const selects = [micSelectTop, micSelectXva].filter(Boolean);
    for (const sel of selects) {
      sel.replaceChildren();
      const defOpt = document.createElement('option');
      defOpt.value = '';
      defOpt.textContent = sel === micSelectTop ? '🎙️ Default Mic' : '🎙️ System Default Microphone';
      sel.append(defOpt);
      for (const m of availableMics) {
        if (m.deviceId === 'default') continue;
        const opt = document.createElement('option');
        opt.value = m.deviceId;
        opt.textContent = `🎙️ ${m.label}`;
        sel.append(opt);
      }
      const stillPresent = availableMics.some((m) => m.deviceId === selectedMicId);
      sel.value = stillPresent ? selectedMicId : '';
    }
    if (selectedMicId && !availableMics.some((m) => m.deviceId === selectedMicId)) {
      selectedMicId = '';
      saveMicId('');
    }
  }

  async function refreshMicDevices({ requestPermission = false } = {}) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    try {
      let raw = await navigator.mediaDevices.enumerateDevices();
      const hasLabels = raw.some((d) => d.kind === 'audioinput' && d.label);
      if (!hasLabels && requestPermission && !micLabelsUnlocked && navigator.mediaDevices.getUserMedia) {
        try {
          const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
          probe.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
          micLabelsUnlocked = true;
          raw = await navigator.mediaDevices.enumerateDevices();
        } catch { /* user declined permission — keep generic names */ }
      }
      availableMics = formatMicDevices(raw);
      renderMicSelects();
    } catch { /* non-fatal */ }
  }

  function onMicSelectionChanged(newId) {
    selectedMicId = String(newId || '').trim();
    saveMicId(selectedMicId);
    renderMicSelects();
    actions.log(`🎙️ Microphone set to: ${selectedMicLabel()}`);
  }

  for (const sel of [micSelectTop, micSelectXva].filter(Boolean)) {
    sel.addEventListener('change', (e) => onMicSelectionChanged(e.target.value));
    sel.addEventListener('pointerdown', () => {
      if (!availableMics.some((m) => m.label && !/^Microphone \d+$/.test(m.label))) {
        refreshMicDevices({ requestPermission: true });
      }
    });
  }
  micRefreshXva?.addEventListener('click', () => { refreshMicDevices({ requestPermission: true }); });
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', () => { refreshMicDevices(); });
  }
  refreshMicDevices();

  function fmtElapsed(ms) {
    const sec = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(sec / 60);
    const s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  function stopLiveMeter() {
    if (meterTimer) { clearInterval(meterTimer); meterTimer = null; }
    if (meterCtx) { try { meterCtx.close(); } catch { /* ignore */ } meterCtx = null; }
    liveRecPeaks = [];
  }

  function startLiveMeter(stream) {
    stopLiveMeter();
    liveRecPeaks = [];
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx || !stream) return;
      meterCtx = new AudioCtx();
      const src = meterCtx.createMediaStreamSource(stream);
      const analyser = meterCtx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser); // intentionally NOT connected to destination (zero feedback!)
      const data = new Uint8Array(analyser.fftSize);
      meterTimer = setInterval(() => {
        if (state !== 'recording') return;
        analyser.getByteTimeDomainData(data);
        let maxDev = 0;
        for (let i = 0; i < data.length; i++) {
          const dev = Math.abs(data[i] - 128) / 128;
          if (dev > maxDev) maxDev = dev;
        }
        // Boost low mic signals slightly for clear visual feedback on the timeline
        liveRecPeaks.push(Math.min(1, Math.pow(maxDev * 2.4, 0.72)));
      }, 65);
    } catch { /* non-fatal: visual waveform fallback still draws flat bar */ }
  }

  function resetRecordUi() {
    state = 'idle';
    if (recTimer) { clearInterval(recTimer); recTimer = null; }
    stopLiveMeter();
    if (countdownEl) countdownEl.hidden = true;
    if (recBtn) {
      recBtn.classList.remove('recording');
      recBtn.textContent = '⏺ Record';
    }
    if (engine && typeof engine.pause === 'function') engine.pause();
    if (store.get().recordingMic || store.get().liveRecording) {
      store.set({ recordingMic: false, liveRecording: null });
    }
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
      mediaStream = null;
    }
    mediaRecorder = null;
    chunks = [];
  }

  async function stopAndSaveRecording() {
    if (state === 'countdown') {
      countdownCancel = true;
      resetRecordUi();
      actions.log('Recording cancelled.');
      return;
    }
    if (state !== 'recording' || !mediaRecorder) return;
    if (recBtn) recBtn.textContent = '⏳ Saving…';

    if (engine && typeof engine.pause === 'function') engine.pause();
    stopLiveMeter();
    if (store.get().recordingMic || store.get().liveRecording) {
      store.set({ recordingMic: false, liveRecording: null });
    }
    const rec = mediaRecorder;
    await new Promise((resolve) => {
      rec.onstop = resolve;
      try { if (rec.state === 'recording' && typeof rec.requestData === 'function') rec.requestData(); } catch { /* ignore */ }
      try { rec.stop(); } catch { resolve(); }
    });

    const elapsedSec = Math.max(0.5, (Date.now() - recStartMs) / 1000);
    const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
    const targetTrack = recordTargetTrack;
    const startAt = recordStartPlayhead;
    resetRecordUi();

    if (!blob.size) {
      actions.log('Recording failed: no audio data received from the selected microphone.');
      return;
    }

    try {
      const buf = await blob.arrayBuffer();
      const bytes = Array.from(new Uint8Array(buf));
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(11, 19);
      const name = `mic_${targetTrack}_${stamp}`;
      const saveMic = window.zaudeAI && (window.zaudeAI.saveMicRecording || window.zaudeAI.saveAudioRecording);
      if (saveMic) {
        const saved = await saveMic({ bytes, name });
        if (!saved || !saved.ok) {
          actions.log(`Recording save failed: ${(saved && saved.error) || 'unknown error'}`);
          return;
        }
        actions.insertAudioClip({
          path: saved.path,
          url: saved.url,
          name: saved.name || `${name}.wav`,
          dur: saved.dur || elapsedSec,
          track: targetTrack,
          start: startAt,
        });
      } else {
        // Browser preview fallback
        const url = URL.createObjectURL(blob);
        actions.insertAudioClip({ path: null, url, name: `${name}.webm`, dur: elapsedSec, track: targetTrack, start: startAt });
      }
    } catch (err) {
      actions.log(`Recording failed: ${err.message || err}`);
    }
  }

  async function startCountdownAndRecord() {
    if (state === 'recording' || state === 'countdown') {
      return stopAndSaveRecording();
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return actions.log('Microphone capture is unavailable in this environment.');
    }

    const s = store.get();
    recordTargetTrack = s.armedAudioTrack || 'A1';
    recordStartPlayhead = Math.max(0, Number(s.playhead) || 0);
    countdownCancel = false;
    if (engine && typeof engine.pause === 'function') engine.pause();

    try {
      mediaStream = await openSelectedMicStream(selectedMicId);
      if (!micLabelsUnlocked) { micLabelsUnlocked = true; refreshMicDevices(); }
    } catch (err) {
      return actions.log(`Microphone permission denied: ${err.message || err}`);
    }

    // Pre-buffer/cache video frames at the starting playhead in parallel with the 3-2-1 countdown
    // so rolling playback during lip-sync/ADR recording has zero stutter or seek lag.
    const prebufferPromise = (engine && typeof engine.prebufferAt === 'function')
      ? engine.prebufferAt(recordStartPlayhead, 2400).catch(() => {})
      : Promise.resolve();

    state = 'countdown';
    if (recBtn) {
      recBtn.classList.add('recording');
      recBtn.textContent = '⏹ Cancel';
    }
    if (countdownSub) countdownSub.textContent = `Caching video · Recording into ${recordTargetTrack} · ${selectedMicLabel()}…`;
    if (countdownEl) countdownEl.hidden = false;

    for (const n of [3, 2, 1]) {
      if (countdownCancel) return;
      if (countdownNum) countdownNum.textContent = String(n);
      playCountdownBeep(false);
      await new Promise((r) => setTimeout(r, 850));
    }
    if (countdownCancel) return;
    if (countdownEl) countdownEl.hidden = true;
    // Wait for video pre-buffer and ensure total silence before opening the mic recorder (no beep bleed)
    await Promise.all([prebufferPromise, new Promise((r) => setTimeout(r, 120))]);
    if (countdownCancel) return;

    // Mute video track audio (keeping separate audio tracks audible), start live waveform meter,
    // and roll the playhead smoothly while the live clip grows on the timeline!
    startLiveMeter(mediaStream);
    store.set({
      recordingMic: true,
      liveRecording: { track: recordTargetTrack, start: recordStartPlayhead, peaks: liveRecPeaks },
    });
    if (engine && typeof engine.seekTo === 'function') engine.seekTo(recordStartPlayhead);

    chunks = [];
    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
    mediaRecorder = new MediaRecorder(mediaStream, mime ? { mimeType: mime } : undefined);
    mediaRecorder.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) chunks.push(ev.data); };
    mediaRecorder.start(250);
    if (engine && typeof engine.play === 'function') engine.play();

    state = 'recording';
    recStartMs = Date.now();
    if (recBtn) recBtn.textContent = '⏹ Stop 0:00';
    recTimer = setInterval(() => {
      if (recBtn && state === 'recording') {
        recBtn.textContent = `⏹ Stop ${fmtElapsed(Date.now() - recStartMs)}`;
      }
    }, 250);
    actions.log(`🎙️ Recording into ${recordTargetTrack} (video muted, playhead rolling) — press Ctrl+Shift+R or Stop to finish.`);
  }

  if (recBtn) recBtn.addEventListener('click', () => { startCountdownAndRecord(); });

  // Global shortcut: Ctrl+Shift+R (Cmd+Shift+R on macOS)
  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod || !e.shiftKey || e.key.toLowerCase() !== 'r') return;
    if (e.target && e.target.matches && e.target.matches('input, textarea, select')) return;
    e.preventDefault();
    if (!e.repeat) startCountdownAndRecord();
  });

  // ---------- Change Voice Character Face Picker + xVASynth & Mic Voice Cloning ----------
  const xvaApi = window.zaudeXva || null;
  const aiApi = window.zaudeAI || null;
  const xvaDialog = $('xvasynth-dialog');
  const vcGrid = $('vc-char-grid');
  const xvaSearch = $('xva-char-search');
  const xvaStatus = $('xva-status');
  const xvaCloneStatus = $('xva-clone-status');

  let activeClip = null;
  let allCharacters = [];
  let selectedCharId = '';
  let previewAudio = null;
  let previewCharId = null;
  let createWavPath = '';
  let createImgPath = '';
  let cloneRecorder = null;
  let cloneStream = null;
  let cloneChunks = [];

  const createPanel = $('vc-create-panel');
  function openCreatePanel() {
    if (createPanel) createPanel.hidden = false;
    $('vc-create-name')?.focus();
  }
  function closeCreatePanel() {
    if (createPanel) createPanel.hidden = true;
  }
  function resetCreatePanel() {
    createWavPath = '';
    createImgPath = '';
    if ($('vc-create-name')) $('vc-create-name').value = '';
    if ($('vc-create-pitch')) $('vc-create-pitch').value = '0';
    if ($('vc-create-wav-label')) $('vc-create-wav-label').textContent = 'No .wav selected';
    if ($('vc-create-img-preview')) { $('vc-create-img-preview').hidden = true; $('vc-create-img-preview').src = ''; }
    if ($('vc-create-img-placeholder')) $('vc-create-img-placeholder').hidden = false;
  }

  function setXvaStatus(msg) { if (xvaStatus) xvaStatus.textContent = msg; }

  function stopVoicePreview() {
    if (previewAudio) {
      try { previewAudio.pause(); } catch { /* ignore */ }
      previewAudio = null;
    }
    previewCharId = null;
    if (vcGrid) {
      vcGrid.querySelectorAll('.vc-play-btn.playing').forEach((b) => {
        b.classList.remove('playing');
        b.textContent = '🔊';
      });
    }
  }

  function toggleVoicePreview(ch, btn) {
    if (!ch || !ch.voiceUrl) {
      setXvaStatus(`No voice preview audio found for "${ch ? ch.name : 'this character'}".`);
      return;
    }
    if (previewCharId === ch.id && previewAudio) {
      stopVoicePreview();
      return;
    }
    stopVoicePreview();
    previewCharId = ch.id;
    if (btn) {
      btn.classList.add('playing');
      btn.textContent = '⏹';
    }
    previewAudio = new Audio(ch.voiceUrl);
    previewAudio.addEventListener('ended', () => stopVoicePreview(), { once: true });
    previewAudio.addEventListener('error', () => {
      stopVoicePreview();
      setXvaStatus(`Could not play voice preview for "${ch.name}".`);
    }, { once: true });
    previewAudio.play().catch(() => stopVoicePreview());
  }

  function renderCharacterGrid() {
    if (!vcGrid) return;
    const q = (xvaSearch ? xvaSearch.value : '').trim().toLowerCase();
    const filtered = allCharacters.filter((c) => !q || c.searchText.includes(q));
    vcGrid.replaceChildren();
    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'muted';
      empty.style.cssText = 'grid-column:1/-1;padding:18px;text-align:center';
      empty.textContent = allCharacters.length
        ? 'No matching characters.'
        : 'No character voices found yet — create a Character RefMod or clone from your mic below.';
      vcGrid.append(empty);
      return;
    }
    if (!selectedCharId || !allCharacters.some((c) => c.id === selectedCharId)) {
      selectedCharId = filtered[0].id;
    }
    for (const c of filtered) {
      const card = document.createElement('div');
      const isSelected = c.id === selectedCharId;
      card.className = `vc-card${isSelected ? ' selected' : ''}`;
      card.setAttribute('role', 'option');
      card.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      card.tabIndex = 0;
      card.title = `${c.name} (${c.sub})`;

      if (c.imageUrl) {
        const img = document.createElement('img');
        img.className = 'vc-card-img';
        img.src = c.imageUrl;
        img.alt = c.name;
        img.loading = 'lazy';
        card.append(img);
      } else {
        const fb = document.createElement('div');
        fb.className = 'vc-card-fallback';
        fb.textContent = (c.name || '?').slice(0, 2).toUpperCase();
        card.append(fb);
      }

      if (isSelected) {
        const badge = document.createElement('span');
        badge.className = 'vc-selected-badge';
        badge.textContent = '✓';
        badge.setAttribute('aria-hidden', 'true');
        card.append(badge);
      }

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = `vc-play-btn${previewCharId === c.id ? ' playing' : ''}`;
      playBtn.textContent = previewCharId === c.id ? '⏹' : '🔊';
      playBtn.disabled = !c.voiceUrl;
      playBtn.title = c.voiceUrl ? `Hear ${c.name}'s voice` : `No preview audio for ${c.name}`;
      playBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        toggleVoicePreview(c, playBtn);
      });
      card.append(playBtn);

      const lbl = document.createElement('div');
      lbl.className = 'vc-card-label';
      lbl.textContent = c.name;
      const sub = document.createElement('span');
      sub.className = 'vc-card-sub';
      sub.textContent = c.sub;
      lbl.append(sub);
      card.append(lbl);

      const selectThis = () => {
        selectedCharId = c.id;
        renderCharacterGrid();
      };
      card.addEventListener('click', selectThis);
      card.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); selectThis(); }
      });
      vcGrid.append(card);
    }

    // Last square is always the empty "+ Create Character" tile
    const addCard = document.createElement('div');
    addCard.className = 'vc-card vc-card-add';
    addCard.setAttribute('role', 'button');
    addCard.tabIndex = 0;
    addCard.title = 'Create a new character voice from a .wav file and face picture (Qwen3-TTS)';
    addCard.innerHTML = '<span class="vc-card-add-plus">＋</span><span class="vc-card-add-text">Create Character</span>';
    addCard.addEventListener('click', () => openCreatePanel());
    addCard.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openCreatePanel(); }
    });
    vcGrid.append(addCard);
  }

  async function loadXvaData() {
    if (!xvaApi && !aiApi) {
      setXvaStatus('Change Voice is available in the desktop app.');
      return;
    }
    const [refRes, sRes, cRes] = await Promise.all([
      aiApi && aiApi.refmodsList ? refmodsList(aiApi).catch(() => null) : Promise.resolve(null),
      xvaApi && xvaApi.getSettings ? xvaApi.getSettings().catch(() => null) : Promise.resolve(null),
      xvaApi && xvaApi.listCharacters ? xvaApi.listCharacters().catch(() => null) : Promise.resolve(null),
    ]);
    if (sRes && sRes.ok && sRes.settings) {
      const cfg = sRes.settings;
      if ($('xva-server-url')) $('xva-server-url').value = cfg.serverUrl || 'http://127.0.0.1:8008';
      if ($('xva-install-dir')) $('xva-install-dir').value = cfg.installDir || '';
      if ($('xva-pace')) $('xva-pace').value = cfg.pace ?? 1.0;
      if ($('xva-pitch')) $('xva-pitch').value = cfg.pitch ?? 0;
      if ($('xva-energy')) $('xva-energy').value = cfg.energy ?? 1.0;
      if ($('xva-lang')) $('xva-lang').value = cfg.baseLang || 'en';
      if ($('xva-device')) $('xva-device').value = cfg.device || 'cuda';
      if ($('xva-use-sr')) $('xva-use-sr').checked = Boolean(cfg.useSR);
      if ($('xva-use-cleanup')) $('xva-use-cleanup').checked = Boolean(cfg.useCleanup);
    }
    const refmods = (refRes && refRes.ok && Array.isArray(refRes.refmods)) ? refRes.refmods : [];
    const xvaChars = (cRes && cRes.ok && Array.isArray(cRes.characters)) ? cRes.characters : [];
    allCharacters = mergeVoiceCharacters(refmods, xvaChars);
    renderCharacterGrid();
    setXvaStatus(`Loaded ${allCharacters.length} character(s). Click a face, hit 🔊 to preview, then click Convert.`);
  }

  async function saveCurrentXvaSettings() {
    if (!xvaApi) return;
    await xvaApi.saveSettings({
      serverUrl: ($('xva-server-url') && $('xva-server-url').value.trim()) || 'http://127.0.0.1:8008',
      installDir: ($('xva-install-dir') && $('xva-install-dir').value.trim()) || '',
      pace: Number($('xva-pace') && $('xva-pace').value) || 1.0,
      pitch: Number($('xva-pitch') && $('xva-pitch').value) || 0,
      energy: Number($('xva-energy') && $('xva-energy').value) || 1.0,
      baseLang: ($('xva-lang') && $('xva-lang').value) || 'en',
      device: ($('xva-device') && $('xva-device').value) || 'cuda',
      useSR: Boolean($('xva-use-sr') && $('xva-use-sr').checked),
      useCleanup: Boolean($('xva-use-cleanup') && $('xva-use-cleanup').checked),
    });
  }

  async function runConvert(replaceExisting) {
    if (!activeClip || !activeClip.path) return setXvaStatus('Right-click an audio clip on the timeline first.');
    const character = allCharacters.find((c) => c.id === selectedCharId);
    if (!character) return setXvaStatus('Click a character square first.');

    stopVoicePreview();
    const transcript = ($('xva-transcript') && $('xva-transcript').value.trim()) || '';
    const convertBtn = $('xva-convert-replace');
    const newBtn = $('xva-convert-new');
    const loadOverlay = $('vc-loading-overlay');
    const loadTitle = $('vc-loading-title');
    const loadSub = $('vc-loading-sub');
    const loadTimer = $('vc-loading-timer');
    if (convertBtn) convertBtn.disabled = true;
    if (newBtn) newBtn.disabled = true;

    let loadInterval = null;
    const loadStart = Date.now();
    if (loadTitle) loadTitle.textContent = `🎙️ Generating ${character.name}'s voice…`;
    if (loadSub) loadSub.textContent = transcript
      ? 'Cloning voice with Qwen3-TTS on remote GPU…'
      : 'Transcribing your audio & cloning voice with Qwen3-TTS…';
    if (loadTimer) loadTimer.textContent = '0:00';
    if (loadOverlay) loadOverlay.hidden = false;
    loadInterval = setInterval(() => {
      if (loadTimer) loadTimer.textContent = fmtElapsed(Date.now() - loadStart);
    }, 250);

    try {
      let res = null;
      const hasRefWav = Boolean(
        (character.kind === 'xva' && character.raw && (character.raw.audioPath || character.raw.isClone || character.raw.isRvc)) ||
        (character.kind === 'refmod' && character.raw && character.raw.hasVoice && character.raw.voicePath)
      );
      if (hasRefWav && xvaApi && xvaApi.convertAudio) {
        const qChar = character.kind === 'refmod'
          ? { name: character.name, voiceId: character.refmodFile, audioPath: character.raw.voicePath, isClone: true, isRvc: true, pitchShift: 0 }
          : character.raw;
        setXvaStatus(`Converting "${activeClip.name}" to ${character.name}'s voice with Qwen3-TTS…`);
        res = await xvaApi.convertAudio({
          audioPath: activeClip.path,
          character: qChar,
          transcript,
        });
      } else if (character.kind === 'refmod') {
        if (!aiApi || !aiApi.voiceChangeAudio) return setXvaStatus('Character voice conversion is unavailable.');
        setXvaStatus(`Converting "${activeClip.name}" to ${character.name}'s voice…`);
        res = await aiApi.voiceChangeAudio({
          sourceAudioPath: activeClip.path,
          refmod: character.refmodFile,
          refmodName: character.name,
          transcript,
        });
      } else {
        if (!xvaApi) return setXvaStatus('Voice conversion is unavailable.');
        await saveCurrentXvaSettings();
        setXvaStatus(`Converting "${activeClip.name}" to ${character.name} via xVASynth…`);
        res = await xvaApi.convertAudio({
          audioPath: activeClip.path,
          character: character.raw,
          transcript,
        });
      }
      if (!res || !res.ok || !res.path) return setXvaStatus((res && res.error) || 'Voice conversion failed.');
      actions.insertAudioClip({
        path: res.path,
        url: res.url,
        name: res.name || `${character.name}_voice.wav`,
        dur: res.dur || activeClip.dur,
        track: replaceExisting ? activeClip.track : (store.get().armedAudioTrack || activeClip.track),
        start: activeClip.start,
        replaceClipId: replaceExisting ? activeClip.id : null,
      });
      setXvaStatus(`✅ Converted to ${character.name} and ${replaceExisting ? 'replaced' : 'added to'} timeline.`);
    } finally {
      if (loadInterval) clearInterval(loadInterval);
      if (loadOverlay) loadOverlay.hidden = true;
      if (convertBtn) convertBtn.disabled = false;
      if (newBtn) newBtn.disabled = false;
    }
  }

  function closeChangeVoiceDialog() {
    stopVoicePreview();
    if (xvaDialog) xvaDialog.hidden = true;
  }

  window.__zaudeOpenXvaSynth = async (clip) => {
    activeClip = clip || null;
    stopVoicePreview();
    if ($('xva-clip-info')) {
      $('xva-clip-info').textContent = clip
        ? `Audio clip: ${clip.name} · ${(Number(clip.dur) || 0).toFixed(2)}s (${clip.track})`
        : 'Select an audio clip on the timeline.';
    }
    if (xvaDialog) xvaDialog.hidden = false;
    refreshMicDevices();
    await loadXvaData();
  };

  $('xva-close')?.addEventListener('click', closeChangeVoiceDialog);
  xvaDialog?.addEventListener('click', (e) => { if (e.target === xvaDialog) closeChangeVoiceDialog(); });
  xvaSearch?.addEventListener('input', renderCharacterGrid);
  $('xva-refresh-chars')?.addEventListener('click', () => { loadXvaData(); });
  $('xva-convert-replace')?.addEventListener('click', () => { runConvert(true); });
  $('xva-convert-new')?.addEventListener('click', () => { runConvert(false); });

  // Create Character Voice (Qwen3-TTS: .wav + face picture)
  $('vc-create-cancel')?.addEventListener('click', () => { closeCreatePanel(); });
  $('vc-create-wav-btn')?.addEventListener('click', async () => {
    if (!xvaApi || !xvaApi.pickVoiceWav) return;
    const r = await xvaApi.pickVoiceWav();
    if (r && r.ok && r.path) {
      createWavPath = r.path;
      if ($('vc-create-wav-label')) $('vc-create-wav-label').textContent = `🎵 ${r.name}`;
      if ($('vc-create-name') && !$('vc-create-name').value.trim()) {
        $('vc-create-name').value = r.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
      }
    }
  });
  const pickFaceImg = async () => {
    if (!xvaApi || !xvaApi.pickVoiceImage) return;
    const r = await xvaApi.pickVoiceImage();
    if (r && r.ok && r.path) {
      createImgPath = r.path;
      if ($('vc-create-img-preview') && r.url) {
        $('vc-create-img-preview').src = r.url;
        $('vc-create-img-preview').hidden = false;
      }
      if ($('vc-create-img-placeholder')) $('vc-create-img-placeholder').hidden = true;
    }
  };
  $('vc-create-img-btn')?.addEventListener('click', pickFaceImg);
  $('vc-create-img-wrap')?.addEventListener('click', pickFaceImg);
  $('vc-create-save')?.addEventListener('click', async () => {
    if (!xvaApi || !xvaApi.createCustomVoice) return setXvaStatus('Creating custom voices requires the desktop app.');
    const name = ($('vc-create-name') && $('vc-create-name').value.trim()) || '';
    const pitchShift = Number($('vc-create-pitch') && $('vc-create-pitch').value) || 0;
    if (!name) return setXvaStatus('Enter a character name first.');
    if (!createWavPath) return setXvaStatus('Pick a .wav voice file first.');
    setXvaStatus(`Saving "${name}" voice profile…`);
    const r = await xvaApi.createCustomVoice({
      name,
      game: 'Custom Qwen3 Voices',
      audioPath: createWavPath,
      imagePath: createImgPath,
      pitchShift,
    });
    if (!r || !r.ok) return setXvaStatus((r && r.error) || 'Could not save character voice.');
    resetCreatePanel();
    closeCreatePanel();
    await loadXvaData();
    selectedCharId = `xva:${r.character.id}`;
    renderCharacterGrid();
    setXvaStatus(`✅ Created "${r.character.name}"! Hit 🔊 on their square to preview or click Convert (Qwen3-TTS).`);
  });
  $('xva-save-settings')?.addEventListener('click', async () => {
    await saveCurrentXvaSettings();
    await loadXvaData();
    setXvaStatus('✅ Saved xVASynth settings and refreshed character list.');
  });
  $('xva-pick-dir')?.addEventListener('click', async () => {
    if (!xvaApi) return;
    const r = await xvaApi.pickInstallDir();
    if (r && r.ok && $('xva-install-dir')) {
      $('xva-install-dir').value = r.path;
      await loadXvaData();
    }
  });
  $('xva-test-conn')?.addEventListener('click', async () => {
    if (!xvaApi) return;
    const url = ($('xva-server-url') && $('xva-server-url').value.trim()) || 'http://127.0.0.1:8008';
    const r = await xvaApi.testConnection(url);
    setXvaStatus(r && r.ok ? `🟢 Connected to xVASynth at ${r.serverUrl}` : `❌ ${(r && r.error) || 'Could not connect'}`);
  });

  // Clone voice directly from selected audio clip
  $('xva-clone-from-clip')?.addEventListener('click', async () => {
    if (!xvaApi || !activeClip || !activeClip.path) return setXvaStatus('Right-click an audio clip first.');
    const name = ($('xva-clone-name') && $('xva-clone-name').value.trim()) || activeClip.name.replace(/\.[^.]+$/, '');
    const game = ($('xva-clone-game') && $('xva-clone-game').value.trim()) || 'Mic Clones';
    const r = await xvaApi.cloneFromMic({ name, game, audioPath: activeClip.path });
    if (r && r.ok) {
      if (xvaCloneStatus) xvaCloneStatus.textContent = `✅ Cloned "${r.character.name}" into your character list!`;
      await loadXvaData();
      selectedCharId = `xva:${r.character.id}`;
      renderCharacterGrid();
    } else if (xvaCloneStatus) {
      xvaCloneStatus.textContent = `❌ ${(r && r.error) || 'Voice cloning failed.'}`;
    }
  });

  // Record a fresh microphone sample directly inside the xVASynth dialog and clone it
  $('xva-clone-rec')?.addEventListener('click', async () => {
    const btn = $('xva-clone-rec');
    if (cloneRecorder && cloneRecorder.state === 'recording') {
      const rec = cloneRecorder;
      await new Promise((resolve) => { rec.onstop = resolve; try { rec.stop(); } catch { resolve(); } });
      if (cloneStream) cloneStream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
      cloneRecorder = null;
      cloneStream = null;
      if (btn) { btn.classList.remove('recording'); btn.textContent = '⏺ Record Mic Sample'; }

      const blob = new Blob(cloneChunks, { type: rec.mimeType || 'audio/webm' });
      const bytes = Array.from(new Uint8Array(await blob.arrayBuffer()));
      const name = ($('xva-clone-name') && $('xva-clone-name').value.trim()) || `MicVoice_${Date.now().toString(36).slice(-4)}`;
      const game = ($('xva-clone-game') && $('xva-clone-game').value.trim()) || 'Mic Clones';
      const saveMic = window.zaudeAI && (window.zaudeAI.saveMicRecording || window.zaudeAI.saveAudioRecording);
      if (saveMic && xvaApi) {
        if (xvaCloneStatus) xvaCloneStatus.textContent = '⏳ Saving & cloning microphone voice…';
        const saved = await saveMic({ bytes, name: `clone_src_${name}` });
        if (!saved || !saved.ok) {
          if (xvaCloneStatus) xvaCloneStatus.textContent = `❌ ${(saved && saved.error) || 'Could not save mic recording.'}`;
          return;
        }
        const cloned = await xvaApi.cloneFromMic({ name, game, audioPath: saved.path });
        if (cloned && cloned.ok) {
          if (xvaCloneStatus) xvaCloneStatus.textContent = `✅ Cloned "${cloned.character.name}" from your microphone!`;
          await loadXvaData();
          selectedCharId = `xva:${cloned.character.id}`;
          renderCharacterGrid();
        } else if (xvaCloneStatus) {
          xvaCloneStatus.textContent = `❌ ${(cloned && cloned.error) || 'Cloning failed.'}`;
        }
      }
      return;
    }

    try {
      cloneStream = await openSelectedMicStream(selectedMicId);
      if (!micLabelsUnlocked) { micLabelsUnlocked = true; refreshMicDevices(); }
      cloneChunks = [];
      cloneRecorder = new MediaRecorder(cloneStream);
      cloneRecorder.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) cloneChunks.push(ev.data); };
      cloneRecorder.start(250);
      if (btn) { btn.classList.add('recording'); btn.textContent = '⏹ Stop & Clone Voice'; }
      if (xvaCloneStatus) xvaCloneStatus.textContent = '🎙️ Speak clearly for 5–15 seconds, then click Stop & Clone Voice…';
    } catch (err) {
      if (xvaCloneStatus) xvaCloneStatus.textContent = `❌ Mic error: ${err.message || err}`;
    }
  });
}
