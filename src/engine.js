// Playback engine: one video element for the picture and sound of the topmost video clip,
// one audio element per audio clip, and a clock that moves the playhead while playing.
// Media files are played through the desktop app's media route (window.zaudeAI.mediaUrl).
import { voiceOffGain } from './dub.js';
import * as T from './timeline.js';
import { hasSelectiveHsl, rgbToHex } from './color.js';
import { createHslRenderer } from './hsl-gl.js';
import { effectsAt } from './dance-fx.js';
import { hasRamp, rampSource, rampSpeed } from './time-ramp.js';

const EPS_SEEK_PAUSED = 0.04;      // precision when scrubbing/paused
const EPS_SEEK_VIDEO_PLAY = 0.75;  // generous drift tolerance during video playback to avoid GOP seek thrashing
const EPS_SEEK_AUDIO_PLAY = 0.25;  // audio sync tolerance during playback

export function createEngine(store) {
  const video = document.createElement('video');
  video.className = 'program-video';
  video.playsInline = true;
  video.preload = 'auto';
  video.hidden = true;
  video.addEventListener('loadedmetadata', () => sync());
  // Re-render GPU frame on seeked/loadeddata without re-seeking (prevents infinite seek loops).
  const refreshGpuFrame = () => {
    const s = store.get();
    const vc = T.clipAt(s.clips.filter((c) => c.path && c.kind === 'video'), s.playhead);
    if (vc && (hasSelectiveHsl(vc) || T.hasColorFilters(vc))) {
      if (hslGl.render(video, vc)) {
        hslGl.canvas.hidden = false;
        video.style.visibility = 'hidden';
      }
    }
  };
  video.addEventListener('seeked', refreshGpuFrame);
  video.addEventListener('loadeddata', refreshGpuFrame);

  const hslGl = createHslRenderer();
  const sampleCanvas = document.createElement('canvas');
  sampleCanvas.width = 1;
  sampleCanvas.height = 1;
  const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });

  // Overlay for vignette and fade-to-black / fade-to-white transitions.
  const fxOverlay = document.createElement('div');
  fxOverlay.className = 'viewer-fx-overlay';
  fxOverlay.setAttribute('aria-hidden', 'true');

  // Container for upper video/image overlay tracks (V2, V3, ...) composited transparently over V1.
  const overlayLayer = document.createElement('div');
  overlayLayer.className = 'viewer-overlays';
  overlayLayer.setAttribute('aria-hidden', 'true');

  // Loading / buffering / codec-error indicator for the Program Monitor.
  const statusOverlay = document.createElement('div');
  statusOverlay.className = 'viewer-status-overlay';
  statusOverlay.hidden = true;
  const statusSpinner = document.createElement('span');
  statusSpinner.className = 'viewer-spinner';
  const statusText = document.createElement('span');
  statusText.className = 'viewer-status-text';
  const statusBar = document.createElement('span');
  statusBar.className = 'viewer-progress';
  statusBar.hidden = true;
  const statusBarFill = document.createElement('i');
  statusBar.append(statusBarFill);
  statusOverlay.append(statusSpinner, statusText, statusBar);

  let externalLoadingMsg = null;
  let externalProgress = null; // 0..1 while a long task reports progress, else null
  let videoStatusMsg = null;
  let videoStatusError = false;
  let statusTimer = 0;

  function renderStatus() {
    if (externalLoadingMsg) {
      statusOverlay.classList.remove('is-error');
      statusSpinner.hidden = false;
      statusText.textContent = externalLoadingMsg;
      statusBar.hidden = externalProgress == null;
      if (externalProgress != null) statusBarFill.style.width = `${Math.round(externalProgress * 1000) / 10}%`;
      statusOverlay.hidden = false;
      return;
    }
    statusBar.hidden = true;
    if (videoStatusMsg) {
      statusOverlay.classList.toggle('is-error', videoStatusError);
      statusSpinner.hidden = videoStatusError;
      statusText.textContent = videoStatusMsg;
      statusOverlay.hidden = false;
      return;
    }
    statusOverlay.hidden = true;
  }

  // setLoading(msg) shows a spinner pill; setLoading(msg, 0..1) adds a determinate progress bar.
  function setLoading(msg, progress = null) {
    externalLoadingMsg = msg ? String(msg) : null;
    externalProgress = msg && Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : null;
    renderStatus();
  }

  function setVideoStatus(msg, isError = false, delayMs = 0) {
    clearTimeout(statusTimer);
    if (!msg) {
      videoStatusMsg = null;
      videoStatusError = false;
      renderStatus();
      return;
    }
    if (delayMs > 0) {
      statusTimer = setTimeout(() => {
        videoStatusMsg = msg;
        videoStatusError = isError;
        renderStatus();
      }, delayMs);
    } else {
      videoStatusMsg = msg;
      videoStatusError = isError;
      renderStatus();
    }
  }

  video.addEventListener('loadstart', () => {
    if (videoClipId) setVideoStatus('Loading video…', false, 150);
  });
  video.addEventListener('waiting', () => {
    if (videoClipId) setVideoStatus('Buffering video…', false, 200);
  });
  video.addEventListener('canplay', () => setVideoStatus(null));
  video.addEventListener('playing', () => setVideoStatus(null));
  video.addEventListener('loadeddata', () => setVideoStatus(null));
  video.addEventListener('seeked', () => setVideoStatus(null));
  video.addEventListener('error', () => {
    if (!videoClipId) return;
    const code = video.error ? video.error.code : 0;
    const msg = (code === 3 || code === 4)
      ? 'Unsupported video codec in preview (e.g. HEVC/H.265) — transcode to H.264 MP4'
      : 'Failed to load video file';
    setVideoStatus(msg, true, 0);
  });

  const urlCache = new Map();
  let videoClipId = null;
  let loadedVideoPath = null;
  let videoClipNeedsSeek = false;
  let videoToken = 0;
  let audioCtx = null;
  const videoGain = { node: null, tried: false };
  const overlayEls = new Map(); // track -> { videoEl, imgEl, clipId, loadedPath, token, needsSeek, gain }
  const audioEls = new Map(); // clip id -> { el, gain, path, token }
  let rafId = 0;
  let lastTs = 0;
  const styleCache = { vOp: '', vTf: '', vFlt: '', gOp: '', gTf: '', gFlt: '', fxBg: '' };

  const isImageClip = (c) => c && (c.kind === 'image' || /\.(png|webp|jpg|jpeg)$/i.test(String(c.path || '')));
  const trackOrder = (tr) => parseInt(String(tr || 'V1').slice(1), 10) || 1;
  // Returns all active visual clips at time t, sorted bottom-to-top (V1, V2, ...).
  function activeVisualClips(clips, t) {
    const byTrack = new Map();
    for (const c of clips) {
      if (!c.path || (c.kind !== 'video' && c.kind !== 'image')) continue;
      if (!isActive(c, t)) continue;
      const tr = c.track || 'V1';
      if (!byTrack.has(tr)) byTrack.set(tr, c);
    }
    return [...byTrack.entries()]
      .sort((a, b) => trackOrder(a[0]) - trackOrder(b[0]))
      .map(([, c]) => c);
  }

  const zaudioApi = () => window.zaudeAI || null;

  async function urlFor(filePath) {
    if (urlCache.has(filePath)) return urlCache.get(filePath);
    const api = zaudioApi();
    if (!api || !api.mediaUrl) return null;
    const res = await api.mediaUrl(filePath);
    const url = res && res.ok ? res.url : null;
    if (url) urlCache.set(filePath, url);
    return url;
  }

  function context() {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    return audioCtx;
  }

  // Routes an element through a gain node so volume can go above 100%.
  function gainFor(el) {
    const ctx = context();
    const source = ctx.createMediaElementSource(el);
    const gain = ctx.createGain();
    source.connect(gain).connect(ctx.destination);
    return gain;
  }

  const srcTime = (c, t) => c.srcIn + rampSource(c, t - c.start);

  // ---- Voice Space during playback -------------------------------------------------------------
  // The export runs Voice Space inside its ffmpeg graph; the live player cannot, so it plays a
  // processed copy of the clip's exact source range rendered by the same engine (main process,
  // cached on disk). Until that copy exists the raw file plays; settings changes are debounced.
  const vsProxy = new Map(); // clip id -> { key, url, timer }
  const vsOn = (c) => Boolean(c && c.path && c.voiceSpace && c.voiceSpace.enabled);
  function vsProxyUrl(c) {
    if (!vsOn(c)) return null;
    const api = window.zaudeAudio;
    if (!api || !api.voiceSpaceProxy) return null;
    const srcDur = (Number(c.dur) || 0) * (c.speed || 1);
    const key = JSON.stringify([c.path, Number(c.srcIn) || 0, +srcDur.toFixed(3), c.voiceSpace]);
    let entry = vsProxy.get(c.id);
    if (entry && entry.key === key) return entry.url;
    if (entry) clearTimeout(entry.timer);
    entry = { key, url: null, timer: 0 };
    vsProxy.set(c.id, entry);
    const mine = entry;
    entry.timer = setTimeout(() => {
      api.voiceSpaceProxy({ path: c.path, srcIn: Number(c.srcIn) || 0, dur: srcDur, params: c.voiceSpace })
        .then((res) => {
          if (vsProxy.get(c.id) !== mine) return;
          if (res && res.ok && res.url) { mine.url = res.url; sync(); }
          else console.warn('Voice Space playback render failed', c.name, res && res.error);
        })
        .catch((err) => console.warn('Voice Space playback render failed', c.name, err));
    }, 250);
    return null;
  }
  // Mutes a video element's own sound while its processed Voice Space copy plays on an audio element,
  // or while the user is recording ADR/lip-sync microphone audio over the video.
  const mustBeSilent = (c, recordingMic) => Boolean(recordingMic || (vsOn(c) && vsProxyUrl(c)));
  const isActive = (c, t) => t >= c.start - 1e-6 && t < c.start + c.dur - 1e-6;

  // `silent` is decided before anything is set: switching mute off and on again with every picture disturbs the clock of the video.
  function setGain(gainHolder, el, clip, timelineTime, silent = false) {
    if (silent) {
      if (!el.muted) el.muted = true;
      if (gainHolder.node) gainHolder.node.gain.value = 0;
      return;
    }
    let vol = T.volumeAt(clip, timelineTime);
    // words that were recorded anew are silent in the original; so is the line that is being recorded right now
    const over = store.get().recordingOver;
    const off = over && over.path === clip.path ? [...(clip.voiceOff || []), [over.in, over.out]] : clip.voiceOff;
    if (off && off.length) vol *= voiceOffGain({ voiceOff: off }, srcTime(clip, timelineTime));
    // Only route through WebAudio GainNode when boosting above 100% volume.
    // Keeping normal 0..100% playback on native <video>/<audio> avoids Chromium's
    // suspended-AudioContext silence trap on Linux PipeWire/ALSA.
    if (vol > 1.01 && !gainHolder.node && !gainHolder.tried) {
      gainHolder.tried = true;
      try { gainHolder.node = gainFor(el); } catch { gainHolder.node = null; }
    }
    if (gainHolder.node) {
      if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      gainHolder.node.gain.value = vol;
      el.muted = false;
      el.volume = 1;
    } else {
      el.muted = Boolean(clip.muted) || vol <= 0.001;
      el.volume = Math.min(1, Math.max(0, vol));
    }
  }

  function setRate(el, clip, t) {
    // Chromium accepts 0.0625x to 16x
    const rate = hasRamp(clip) ? Math.max(0.0625, Math.min(16, rampSpeed(clip, t - clip.start))) : (clip.speed || 1);
    if (el.playbackRate !== rate) {
      try { el.playbackRate = rate; } catch { /* unsupported rate */ }
    }
  }

  function seek(el, want, playing = false, isVideo = false, force = false) {
    if (el.readyState < 1 || el.seeking) return false;
    const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : Infinity;
    const clamped = Math.min(Math.max(0, want), Math.max(0, dur - 0.02));
    const eps = force
      ? EPS_SEEK_PAUSED
      : (playing && !el.paused ? (isVideo ? EPS_SEEK_VIDEO_PLAY : EPS_SEEK_AUDIO_PLAY) : EPS_SEEK_PAUSED);
    if (Math.abs(el.currentTime - clamped) > eps) {
      try {
        el.currentTime = clamped;
        return true;
      } catch { /* not loaded yet */ }
    }
    return false;
  }

  function sync() {
    const s = store.get();
    const t = s.playhead;
    const playing = !!s.playing;

    // Base visual layer (lowest active video track, normally V1) + upper overlay tracks (V2, ...).
    const activeVis = activeVisualClips(s.clips, t);
    const vc = activeVis.find((c) => !isImageClip(c)) || null;
    const overlays = activeVis.filter((c) => c !== vc);
    if (!vc) {
      video.hidden = true;
      video.style.visibility = '';
      hslGl.canvas.hidden = true;
      if (!video.paused) video.pause();
      videoClipId = null;
      videoClipNeedsSeek = false;
      setVideoStatus(null);
      if (styleCache.fxBg !== 'none') {
        fxOverlay.style.background = 'none';
        styleCache.fxBg = 'none';
      }
      fxOverlay.style.boxShadow = 'none';
    } else {
      if (videoClipId !== vc.id) {
        videoClipId = vc.id;
        videoClipNeedsSeek = true;
        const cachedUrl = urlCache.get(vc.path);
        if (cachedUrl) {
          if (video.src !== cachedUrl) {
            video.src = cachedUrl;
            video.load();
          }
          loadedVideoPath = vc.path;
        } else {
          loadedVideoPath = null;
          const token = ++videoToken;
          urlFor(vc.path).then((url) => {
            if (token !== videoToken || !url) return;
            if (video.src !== url) {
              video.src = url;
              video.load();
            }
            loadedVideoPath = vc.path;
            sync();
          });
        }
      }
      const tr = T.transitionState(vc, t);
      const danceFx = effectsAt(vc, t);
      const opStr = String(T.propValue(vc, 'opacity') * tr.opacityMul);
      const transformStr = T.buildCssTransform(vc, tr.translateX) +
        (danceFx.punch > 0.001 ? ` scale(${(1 + danceFx.punch).toFixed(4)})` : '');
      const maskStr = T.buildCssMask(vc);
      const blurPx = (T.propValue(vc, 'blur') / 100) * 20 + (T.propValue(vc, 'denoise') / 100) * 0.8;
      const blurOnlyFilter = blurPx > 0.05 ? `blur(${blurPx.toFixed(2)}px)` : 'none';
      const useGpu = hasSelectiveHsl(vc) || T.hasColorFilters(vc);

      if (video.hidden) video.hidden = false;
      if (styleCache.vOp !== opStr) { video.style.opacity = opStr; styleCache.vOp = opStr; }
      if (styleCache.vTf !== transformStr) { video.style.transform = transformStr; styleCache.vTf = transformStr; }
      if (styleCache.vMask !== maskStr) {
        video.style.maskImage = maskStr;
        video.style.webkitMaskImage = maskStr;
        video.style.maskSize = '100% 100%';
        video.style.webkitMaskSize = '100% 100%';
        video.style.maskRepeat = 'no-repeat';
        video.style.webkitMaskRepeat = 'no-repeat';
        styleCache.vMask = maskStr;
      }

      if (useGpu && hslGl.render(video, vc)) {
        if (hslGl.canvas.hidden) hslGl.canvas.hidden = false;
        if (styleCache.gOp !== opStr) { hslGl.canvas.style.opacity = opStr; styleCache.gOp = opStr; }
        if (styleCache.gFlt !== blurOnlyFilter) { hslGl.canvas.style.filter = blurOnlyFilter; styleCache.gFlt = blurOnlyFilter; }
        if (styleCache.gTf !== transformStr) { hslGl.canvas.style.transform = transformStr; styleCache.gTf = transformStr; }
        if (styleCache.gMask !== maskStr) {
          hslGl.canvas.style.maskImage = maskStr;
          hslGl.canvas.style.webkitMaskImage = maskStr;
          hslGl.canvas.style.maskSize = '100% 100%';
          hslGl.canvas.style.webkitMaskSize = '100% 100%';
          hslGl.canvas.style.maskRepeat = 'no-repeat';
          hslGl.canvas.style.webkitMaskRepeat = 'no-repeat';
          styleCache.gMask = maskStr;
        }
        if (styleCache.vFlt !== 'none') { video.style.filter = 'none'; styleCache.vFlt = 'none'; }
        if (video.style.visibility !== 'hidden') video.style.visibility = 'hidden';
      } else {
        if (!hslGl.canvas.hidden) hslGl.canvas.hidden = true;
        const cssFlt = T.buildCssFilter(vc);
        if (styleCache.vFlt !== cssFlt) { video.style.filter = cssFlt; styleCache.vFlt = cssFlt; }
        if (video.style.visibility !== '') video.style.visibility = '';
      }

      // Fade-to-black / fade-to-white transition overlay (vignette runs on GPU when WebGL is active)
      const layers = [];
      if (tr.overlayColor && tr.overlayOpacity > 0.005) {
        const rgb = tr.overlayColor === '#ffffff' ? '255,255,255' : '0,0,0';
        layers.push(`linear-gradient(rgba(${rgb},${tr.overlayOpacity.toFixed(3)}), rgba(${rgb},${tr.overlayOpacity.toFixed(3)}))`);
      }
      if (danceFx.flash) {
        const hex = danceFx.flash.color.slice(1);
        const red = parseInt(hex.slice(0, 2), 16);
        const green = parseInt(hex.slice(2, 4), 16);
        const blue = parseInt(hex.slice(4, 6), 16);
        const alpha = danceFx.flash.opacity.toFixed(3);
        layers.push(`linear-gradient(rgba(${red},${green},${blue},${alpha}), rgba(${red},${green},${blue},${alpha}))`);
      }
      if (hslGl.canvas.hidden) {
        const vig = T.propValue(vc, 'vignette') / 100;
        if (vig > 0.005) {
          const inner = Math.max(25, 65 - vig * 30);
          layers.push(`radial-gradient(ellipse at center, rgba(0,0,0,0) ${inner}%, rgba(0,0,0,${(vig * 0.88).toFixed(3)}) 100%)`);
        }
      }
      const nextFxBg = layers.length ? layers.join(', ') : 'none';
      if (styleCache.fxBg !== nextFxBg) {
        fxOverlay.style.background = nextFxBg;
        styleCache.fxBg = nextFxBg;
      }
      setGain(videoGain, video, vc, t, mustBeSilent(vc, Boolean(s.recordingMic)));
      setRate(video, vc, t);
      if (loadedVideoPath === vc.path && video.readyState >= 1) {
        const want = srcTime(vc, t);
        seek(video, want, playing, true, videoClipNeedsSeek);
        videoClipNeedsSeek = false;
        // Never call play() on an ended element at the tail of its clip (Chromium would rewind & loop it!)
        const nearClipEnd = t >= vc.start + vc.dur - 0.06;
        if (playing && video.paused && !(video.ended && nearClipEnd)) {
          video.play().catch(() => {});
        }
      }
      if (!playing && !video.paused) video.pause();
    }

    // Upper video/image overlay tracks (V2, V3, ...) composited transparently over the base video.
    const activeOverlayTracks = new Set();
    overlays.forEach((oc, orderIdx) => {
      const trKey = oc.track || `ov-${orderIdx}`;
      activeOverlayTracks.add(trKey);
      let entry = overlayEls.get(trKey);
      if (!entry) {
        const videoEl = document.createElement('video');
        videoEl.className = 'program-overlay-video';
        videoEl.playsInline = true;
        videoEl.preload = 'auto';
        videoEl.hidden = true;
        videoEl.addEventListener('loadedmetadata', () => sync());

        const imgEl = document.createElement('img');
        imgEl.className = 'program-overlay-image';
        imgEl.hidden = true;
        imgEl.draggable = false;

        overlayLayer.appendChild(videoEl);
        overlayLayer.appendChild(imgEl);
        entry = { videoEl, imgEl, clipId: null, loadedPath: null, token: 0, needsSeek: false, gain: { node: null, tried: false } };
        overlayEls.set(trKey, entry);
      }

      const zIdx = String(orderIdx + 1);
      const tr = T.transitionState(oc, t);
      const opStr = String(T.propValue(oc, 'opacity') * tr.opacityMul);
      const transformStr = T.buildCssTransform(oc, tr.translateX);
      const cssFlt = T.buildCssFilter(oc);
      const maskStr = T.buildCssMask(oc);

      if (isImageClip(oc)) {
        if (!entry.videoEl.paused) entry.videoEl.pause();
        if (!entry.videoEl.hidden) entry.videoEl.hidden = true;
        if (entry.clipId !== oc.id) {
          entry.clipId = oc.id;
          const cachedUrl = urlCache.get(oc.path);
          if (cachedUrl) {
            if (entry.imgEl.src !== cachedUrl) entry.imgEl.src = cachedUrl;
            entry.loadedPath = oc.path;
          } else {
            entry.loadedPath = null;
            const token = ++entry.token;
            urlFor(oc.path).then((url) => {
              if (token !== entry.token || !url) return;
              if (entry.imgEl.src !== url) entry.imgEl.src = url;
              entry.loadedPath = oc.path;
              sync();
            });
          }
        }
        entry.imgEl.style.zIndex = zIdx;
        entry.imgEl.style.opacity = opStr;
        entry.imgEl.style.transform = transformStr;
        entry.imgEl.style.filter = cssFlt;
        entry.imgEl.style.maskImage = maskStr;
        entry.imgEl.style.webkitMaskImage = maskStr;
        entry.imgEl.style.maskSize = '100% 100%';
        entry.imgEl.style.webkitMaskSize = '100% 100%';
        entry.imgEl.style.maskRepeat = 'no-repeat';
        entry.imgEl.style.webkitMaskRepeat = 'no-repeat';
        if (entry.imgEl.hidden) entry.imgEl.hidden = false;
      } else {
        if (!entry.imgEl.hidden) entry.imgEl.hidden = true;
        if (entry.clipId !== oc.id) {
          entry.clipId = oc.id;
          entry.needsSeek = true;
          const cachedUrl = urlCache.get(oc.path);
          if (cachedUrl) {
            if (entry.videoEl.src !== cachedUrl) {
              entry.videoEl.src = cachedUrl;
              entry.videoEl.load();
            }
            entry.loadedPath = oc.path;
          } else {
            entry.loadedPath = null;
            const token = ++entry.token;
            urlFor(oc.path).then((url) => {
              if (token !== entry.token || !url) return;
              if (entry.videoEl.src !== url) {
                entry.videoEl.src = url;
                entry.videoEl.load();
              }
              entry.loadedPath = oc.path;
              sync();
            });
          }
        }
        entry.videoEl.style.zIndex = zIdx;
        entry.videoEl.style.opacity = opStr;
        entry.videoEl.style.transform = transformStr;
        entry.videoEl.style.filter = cssFlt;
        entry.videoEl.style.maskImage = maskStr;
        entry.videoEl.style.webkitMaskImage = maskStr;
        entry.videoEl.style.maskSize = '100% 100%';
        entry.videoEl.style.webkitMaskSize = '100% 100%';
        entry.videoEl.style.maskRepeat = 'no-repeat';
        entry.videoEl.style.webkitMaskRepeat = 'no-repeat';
        if (entry.videoEl.hidden) entry.videoEl.hidden = false;
        setGain(entry.gain, entry.videoEl, oc, t, mustBeSilent(oc, Boolean(s.recordingMic)));
        setRate(entry.videoEl, oc, t);
        if (entry.loadedPath === oc.path && entry.videoEl.readyState >= 1) {
          seek(entry.videoEl, srcTime(oc, t), playing, true, entry.needsSeek);
          entry.needsSeek = false;
          const nearClipEnd = t >= oc.start + oc.dur - 0.06;
          if (playing && entry.videoEl.paused && !(entry.videoEl.ended && nearClipEnd)) {
            entry.videoEl.play().catch(() => {});
          }
        }
        if (!playing && !entry.videoEl.paused) entry.videoEl.pause();
      }
    });
    for (const [trKey, entry] of overlayEls) {
      if (!activeOverlayTracks.has(trKey)) {
        if (!entry.videoEl.hidden) entry.videoEl.hidden = true;
        if (!entry.videoEl.paused) entry.videoEl.pause();
        if (!entry.imgEl.hidden) entry.imgEl.hidden = true;
        entry.clipId = null;
      }
    }

    // audio clips: reuse one audio element per track (A1, A2, ...) so cuts on the same
    // source file never recreate <audio> elements or re-buffer from scratch.
    // Audio sources: audio clips (processed copy when Voice Space is on) plus the processed sound of
    // video clips with Voice Space on, which plays on its own element while the video is muted.
    const activeTracks = new Set();
    const over = s.recordingOver;
    const sources = [];
    for (const c of s.clips) {
      if (!c.path) continue;
      if (vsOn(c) && c.start > t && c.start - t < 12) vsProxyUrl(c); // prefetch the next clips
      if (!isActive(c, t)) continue;
      if (s.recordingMic === 'silent') continue; // no headphones: nothing may reach the microphone
      if (over && c.dub && c.dub.line === over.line) continue;
      if (c.kind === 'audio') {
        const url = vsProxyUrl(c);
        sources.push({ c, key: c.track || c.id, url });
      } else if (c.kind === 'video' && vsOn(c) && !s.recordingMic) {
        const url = vsProxyUrl(c);
        if (url) sources.push({ c, key: `vs:${c.track || 'V1'}`, url });
      }
    }
    for (const { c, key, url: proxyUrl } of sources) {
      activeTracks.add(key);
      let entry = audioEls.get(key);
      if (!entry) {
        const el = document.createElement('audio');
        el.preload = 'auto';
        el.addEventListener('loadedmetadata', () => sync());
        el.addEventListener('canplay', () => sync());
        entry = { el, gain: { node: null, tried: false }, path: null, token: 0 };
        audioEls.set(key, entry);
      }
      const directUrl = proxyUrl || (!c.path && c.url ? c.url : null);
      const want = proxyUrl ? `vs:${proxyUrl}` : (c.path || c.url || null);
      if (want && entry.path !== want) {
        entry.path = want;
        const token = ++entry.token;
        (directUrl ? Promise.resolve(directUrl) : urlFor(c.path)).then((url) => {
          if (!url || entry.token !== token) return;
          if (entry.el.src !== url) {
            entry.el.src = url;
            entry.el.load();
          }
          sync();
        });
      }
      setGain(entry.gain, entry.el, c, t);
      setRate(entry.el, c);
      // A processed copy starts at the clip's srcIn, so its clock is relative to the clip start.
      const at = proxyUrl ? (t - c.start) * (c.speed || 1) : srcTime(c, t);
      seek(entry.el, at, playing, false, false);
      if (playing && entry.el.paused && entry.el.readyState >= 1) {
        entry.el.play().catch(() => {});
      }
      if (!playing && !entry.el.paused) entry.el.pause();
    }
    for (const [key, entry] of audioEls) {
      if (!activeTracks.has(key) && !entry.el.paused) {
        entry.el.pause();
      }
    }
  }

  function stopClock() {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }

  function tick(ts) {
    const s = store.get();
    if (!s.playing) { stopClock(); return; }
    const dt = Math.min(0.1, Math.max(0, (ts - lastTs) / 1000));
    lastTs = ts;
    const end = T.projectEnd(s.clips);

    // Media-clock-driven playback: track the base (V1) video clip so V2 overlays never interrupt playback.
    const vc = activeVisualClips(s.clips, s.playhead).find((c) => !isImageClip(c)) || null;
    let nextT = s.playhead + dt;
    if (vc && videoClipId === vc.id) {
      if (loadedVideoPath !== vc.path || video.seeking || video.readyState < 2) {
        // Wait for the new clip / seek / buffer to be ready before advancing the playhead.
        rafId = requestAnimationFrame(tick);
        return;
      }
      if (video.ended) {
        // Source file reached EOF at the clip seam: step cleanly across the cut into the next clip.
        nextT = vc.start + vc.dur + 0.005;
      } else if (!video.paused) {
        const rate = vc.speed || 1;
        const mediaT = vc.start + (video.currentTime - vc.srcIn) / rate;
        if (Number.isFinite(mediaT) && mediaT >= vc.start - 0.15 && mediaT <= vc.start + vc.dur + 0.5) {
          nextT = Math.max(s.playhead, mediaT);
          if (nextT >= vc.start + vc.dur - 0.025) {
            nextT = vc.start + vc.dur + 0.005;
          }
        }
      }
    }

    if (nextT >= end) {
      store.setTime(end);
      store.set({ playing: false });
      stopClock();
      return;
    }
    // store.setTime() notifies subscribeTime(() => sync()), so no duplicate sync() call needed.
    store.setTime(nextT);
    rafId = requestAnimationFrame(tick);
  }

  function play() {
    if (store.get().playing) return;
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    lastTs = performance.now();
    store.set({ playing: true });
    rafId = requestAnimationFrame(tick);
  }

  function pause() {
    if (!store.get().playing) return;
    store.set({ playing: false });
    stopClock();
    sync();
  }

  function toggle() {
    if (store.get().playing) pause();
    else play();
  }

  // Changes the playhead without playing: used by the ruler, the scrub bar, and the keyboard.
  function seekTo(t) {
    const end = T.projectEnd(store.get().clips);
    videoClipNeedsSeek = true;
    for (const entry of overlayEls.values()) entry.needsSeek = true;
    store.setTime(Math.min(end, Math.max(0, t)));
  }

  // Pre-buffers/caches video media at `t` (typically during the 3-2-1 mic countdown)
  // so rolling playback starts smoothly with zero seek hitch during ADR/lip-sync recording.
  async function prebufferAt(t, timeoutMs = 2200) {
    seekTo(t);
    const s = store.get();
    const activeVis = activeVisualClips(s.clips, t);
    const vc = activeVis.find((c) => !isImageClip(c)) || null;
    // Also warm URL cache for any upcoming video clip within 15s
    for (const c of s.clips) {
      if (c.kind === 'video' && c.path && c.start >= t - 0.5 && c.start <= t + 15) {
        urlFor(c.path).catch(() => {});
      }
    }
    if (!vc || !vc.path) return;
    const url = await urlFor(vc.path);
    if (!url) return;
    video.preload = 'auto';
    if (video.src !== url) {
      video.src = url;
      video.load();
    }
    loadedVideoPath = vc.path;
    videoClipId = vc.id;
    const target = srcTime(vc, t);
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        video.removeEventListener('canplaythrough', finish);
        video.removeEventListener('canplay', onCanPlay);
        video.removeEventListener('loadeddata', onLoaded);
        resolve();
      };
      const onLoaded = () => {
        try {
          if (Math.abs(video.currentTime - target) > 0.05) video.currentTime = target;
        } catch { /* ignore */ }
        if (video.readyState >= 3) finish();
      };
      const onCanPlay = () => {
        onLoaded();
        if (video.readyState >= 3) finish();
      };
      const timer = setTimeout(finish, timeoutMs);
      video.addEventListener('canplaythrough', finish, { once: true });
      video.addEventListener('canplay', onCanPlay);
      video.addEventListener('loadeddata', onLoaded);
      if (video.readyState >= 1) onLoaded();
    });
  }

  // Samples the exact pixel from the current video frame under (clientX, clientY) inside stageEl.
  function samplePixel(clientX, clientY, stageEl) {
    if (video.hidden || video.readyState < 2 || !video.videoWidth || !video.videoHeight || !stageEl) return null;
    const r = stageEl.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const scale = Math.min(r.width / vw, r.height / vh);
    const drawW = vw * scale;
    const drawH = vh * scale;
    const offX = (r.width - drawW) / 2;
    const offY = (r.height - drawH) / 2;
    let fx = (clientX - r.left - offX) / drawW;
    let fy = (clientY - r.top - offY) / drawH;
    if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return null;
    const s = store.get();
    const vc = T.clipAt(s.clips.filter((c) => c.path && c.kind === 'video'), s.playhead);
    if (vc && vc.flipH) fx = 1 - fx;
    if (vc && vc.flipV) fy = 1 - fy;
    const sx = Math.min(vw - 1, Math.max(0, Math.floor(fx * vw)));
    const sy = Math.min(vh - 1, Math.max(0, Math.floor(fy * vh)));
    try {
      sampleCtx.drawImage(video, sx, sy, 1, 1, 0, 0, 1, 1);
      const [red, green, blue] = sampleCtx.getImageData(0, 0, 1, 1).data;
      return { r: red, g: green, b: blue, hex: rgbToHex(red, green, blue) };
    } catch {
      return null;
    }
  }

  store.subscribe(() => sync());
  store.subscribeTime(() => sync());

  return { video, glCanvas: hslGl.canvas, fxOverlay, overlayLayer, statusOverlay, setLoading, play, pause, toggle, seekTo, prebufferAt, sync, getMediaUrl: urlFor, samplePixel, getGpuInfo: hslGl.getGpuInfo };
}
