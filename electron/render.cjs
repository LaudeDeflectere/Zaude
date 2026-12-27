// Renders the timeline to an MP4 with ffmpeg. Uses NVIDIA NVENC for encoding when ffmpeg has it,
// and CUDA decoding for the inputs, otherwise libx264 on the CPU.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const roomAcoustics = require('./room-acoustics.cjs');
const voiceSpace = require('./voice-space.cjs');

const PRESETS = {
  '1280 × 720': { w: 1280, h: 720 },
  '1920 × 1080': { w: 1920, h: 1080 },
  '3840 × 2160': { w: 3840, h: 2160 },
  '1080 × 1920': { w: 1080, h: 1920 },
  '1080 × 1080': { w: 1080, h: 1080 },
  '1080 × 1350': { w: 1080, h: 1350 },
};
const FPS = 24;

function resolveSize(resolution, width, height) {
  const wNum = Number(width);
  const hNum = Number(height);
  if (Number.isFinite(wNum) && Number.isFinite(hNum) && wNum >= 64 && hNum >= 64) {
    return { w: Math.round(wNum / 2) * 2, h: Math.round(hNum / 2) * 2 };
  }
  if (PRESETS[resolution]) return PRESETS[resolution];
  const m = /^(\d+)\s*[×x]\s*(\d+)$/i.exec(String(resolution || '').trim());
  if (m) return { w: Math.round(Number(m[1]) / 2) * 2, h: Math.round(Number(m[2]) / 2) * 2 };
  return PRESETS['1920 × 1080'];
}

function qualityArgs(encoder, quality) {
  const q = String(quality || 'high').toLowerCase();
  if (encoder === 'h264_nvenc') {
    const map = {
      draft: ['-c:v', 'h264_nvenc', '-preset', 'p3', '-rc', 'vbr', '-cq', '28', '-b:v', '0'],
      standard: ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '23', '-b:v', '0'],
      high: ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '19', '-b:v', '0'],
      ultra: ['-c:v', 'h264_nvenc', '-preset', 'p6', '-rc', 'vbr', '-cq', '15', '-b:v', '0'],
    };
    return map[q] || map.high;
  }
  const map = {
    draft: ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26'],
    standard: ['-c:v', 'libx264', '-preset', 'medium', '-crf', '21'],
    high: ['-c:v', 'libx264', '-preset', 'medium', '-crf', '18'],
    ultra: ['-c:v', 'libx264', '-preset', 'slow', '-crf', '15'],
  };
  return map[q] || map.high;
}

let encoderCache = null;
// Returns { encoder: 'h264_nvenc' | 'libx264', cuda: boolean }. Result is cached for the session.
function detectEncoder(run = spawnSync) {
  if (encoderCache) return encoderCache;
  let encoders = '';
  try {
    encoders = String(run('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout || '');
  } catch {
    encoders = '';
  }
  let nvenc = /\bh264_nvenc\b/.test(encoders);
  if (nvenc) {
    try {
      const probe = run('ffmpeg', [
        '-hide_banner', '-loglevel', 'error',
        '-f', 'lavfi', '-i', 'color=c=black:s=128x128:d=0.05:r=24',
        '-frames:v', '1', '-c:v', 'h264_nvenc', '-f', 'null', '-',
      ], { encoding: 'utf8', timeout: 5000 });
      nvenc = probe && probe.status === 0;
    } catch {
      nvenc = false;
    }
  }
  encoderCache = { encoder: nvenc ? 'h264_nvenc' : 'libx264', cuda: false };
  return encoderCache;
}

// ffmpeg's atempo only accepts 0.5 to 2 per filter, so larger changes are chained.
function atempoChain(speed) {
  const parts = [];
  let s = speed;
  while (s > 2) { parts.push(2); s /= 2; }
  while (s < 0.5) { parts.push(0.5); s /= 0.5; }
  parts.push(s);
  return parts.map((p) => `atempo=${Number(p.toFixed(6))}`).join(',');
}

const r3 = (n) => Number(Number(n).toFixed(3));
// Cut times get 0.4 ms of air: rounded up to 0.001 s, the first picture of a shot fell out and one black picture flashed at the cut.
const cutTime = (n) => r3(Math.max(0, (Number(n) || 0) - 0.0004));
const isWebmPath = (p) => /\.webm$/i.test(String(p || ''));
const isImagePath = (p) => /\.(png|webp|jpg|jpeg)$/i.test(String(p || ''));

// Non-destructive shape mask filter (rect / ellipse with feather and optional invert).
// Runs in RGBA before scale/rotate so the mask moves with the clip and multiplies any existing alpha.
function maskFilter(c) {
  if (!c || (c.maskShape !== 'rect' && c.maskShape !== 'ellipse')) return null;
  const cx = r3((50 + (Number(c.maskX) || 0)) / 100);
  const cy = r3((50 + (Number(c.maskY) || 0)) / 100);
  const rx = r3(Math.max(0.025, ((typeof c.maskW === 'number' ? c.maskW : 60) / 2) / 100));
  const ry = r3(Math.max(0.025, ((typeof c.maskH === 'number' ? c.maskH : 80) / 2) / 100));
  const feather = typeof c.maskFeather === 'number' ? Math.max(0, Math.min(50, c.maskFeather)) : 4;
  const f = r3(Math.max(0.002, (feather / 100) * 0.35));
  const dist = c.maskShape === 'ellipse'
    ? `hypot((X/W-${cx})/${rx},(Y/H-${cy})/${ry})`
    : `max(abs(X/W-${cx})/${rx},abs(Y/H-${cy})/${ry})`;
  const inside = `clip((${r3(1 + f)}-${dist})/${r3(2 * f)},0,1)`;
  const factor = c.maskInvert ? `(1-${inside})` : inside;
  return `format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*${factor}'`;
}

// Scales one clip into the W×H frame. Default: fit inside with black bars (as before).
// fill: cover the frame and crop the edges. zoom > 1 enlarges further; panX/panY (-100…100)
// pick which part stays in view (0 = centre, ±100 = the edge).
// When preserveAlpha is true (e.g. V2+ overlays, VP9 .webm, or PNG/WebP), keeps RGBA alpha
// and pads with transparent pixels (black@0) instead of opaque black.
function framingFilter(c, size, preserveAlpha = false) {
  const z = typeof c.zoom === 'number' && c.zoom > 1 ? Math.min(4, c.zoom) : 1;
  const alphaPrefix = preserveAlpha ? 'format=rgba,' : '';
  if (!c.fill && z === 1) {
    const padColor = preserveAlpha ? 'color=black@0' : 'black';
    return `${alphaPrefix}scale=${size.w}:${size.h}:force_original_aspect_ratio=decrease:flags=lanczos+accurate_rnd+full_chroma_int,pad=${size.w}:${size.h}:(ow-iw)/2:(oh-ih)/2:${padColor}`;
  }
  const sw = Math.round((size.w * z) / 2) * 2;
  const sh = Math.round((size.h * z) / 2) * 2;
  const fx = r3(0.5 + Math.max(-100, Math.min(100, Number(c.panX) || 0)) / 200);
  const fy = r3(0.5 + Math.max(-100, Math.min(100, Number(c.panY) || 0)) / 200);
  // Cover-scale to at least the zoomed box, then crop to the frame. Zoom always covers
  // (so the box is never smaller than the frame and no padding is needed).
  return `${alphaPrefix}scale=${sw}:${sh}:force_original_aspect_ratio=increase:flags=lanczos+accurate_rnd+full_chroma_int,` +
    `crop=${size.w}:${size.h}:(iw-${size.w})*${fx}:(ih-${size.h})*${fy}`;
}

// Speed ramps (clip.ramp, see src/time-ramp.js) as an ffmpeg setpts expression: the inverse map,
// from source seconds to timeline seconds. Returns null for clips with a constant speed.
function rampPoints(c) {
  if (!Array.isArray(c.ramp) || c.ramp.length < 2) return null;
  const pts = [c.ramp[0]];
  for (const p of c.ramp.slice(1)) {
    const last = pts[pts.length - 1];
    if (p.t > last.t && p.s > last.s) pts.push(p);
  }
  return pts.length >= 2 ? pts : null;
}

function rampExpr(pts) {
  const piece = (a, b) => `${a.t.toFixed(5)}+(T-${a.s.toFixed(5)})*${((b.t - a.t) / (b.s - a.s)).toFixed(6)}`;
  let expr = piece(pts[pts.length - 2], pts[pts.length - 1]);
  for (let i = pts.length - 2; i >= 1; i--) expr = `if(lt(T,${pts[i].s.toFixed(5)}),${piece(pts[i - 1], pts[i])},${expr})`;
  return expr;
}

// Part of a ramp between two local times, for export ranges.
function rampCut(c, from, to) {
  const at = (t) => {
    let i = 1;
    while (i < c.ramp.length - 1 && t >= c.ramp[i].t) i += 1;
    const [a, b] = [c.ramp[i - 1], c.ramp[i]];
    return a.s + ((t - a.t) * (b.s - a.s)) / Math.max(1e-6, b.t - a.t);
  };
  const s0 = at(from);
  return {
    srcIn: (c.srcIn || 0) + s0,
    speed: (at(to) - s0) / Math.max(1e-6, to - from),
    ramp: [{ t: 0, s: 0 }, ...c.ramp.filter((p) => p.t > from && p.t < to).map((p) => ({ t: p.t - from, s: p.s - s0 })), { t: to - from, s: at(to) - s0 }],
  };
}

// Builds the ffmpeg arguments for the timeline. Pure: no files are read.
// Clips without a file (titles, placeholders still generating) are skipped.
function buildRenderArgs({ clips, resolution, width, height, fps = FPS, quality = 'high', rangeStart = null, rangeEnd = null, subtitles = null, output, encoder = 'libx264', cuda = false, piece = false }) {
  const size = resolveSize(resolution, width, height);
  const outFps = Math.max(1, Math.min(120, Math.round(Number(fps) || FPS)));
  let media = clips.filter((c) => c.path && !c.generating && (c.kind === 'video' || c.kind === 'audio' || c.kind === 'image'));
  if (!media.length) return { error: 'The timeline has no media clips to render.' };

  const fullEnd = Math.max(...media.map((c) => c.start + c.dur));
  const hasRange = rangeStart !== null && rangeEnd !== null && Number.isFinite(Number(rangeStart)) && Number.isFinite(Number(rangeEnd));
  const winStart = hasRange ? Math.max(0, Number(rangeStart)) : 0;
  const winEnd = hasRange ? Math.max(winStart, Number(rangeEnd)) : fullEnd;
  if (winEnd - winStart < 0.05) return { error: 'Export range must be at least 0.05 seconds long.' };

  if (hasRange) {
    media = media
      .map((c) => {
        const cStart = c.start;
        const cEnd = c.start + c.dur;
        const ovStart = Math.max(cStart, winStart);
        const ovEnd = Math.min(cEnd, winEnd);
        if (ovEnd - ovStart < 0.01) return null;
        const trimLeft = ovStart - cStart;
        const speed = c.speed || 1;
        return {
          ...c,
          start: ovStart - winStart,
          dur: ovEnd - ovStart,
          srcIn: (c.srcIn || 0) + trimLeft * speed,
          ...(rampPoints(c) ? rampCut(c, trimLeft, trimLeft + ovEnd - ovStart) : {}),
        };
      })
      .filter(Boolean);
    if (!media.length) return { error: 'No media clips fall inside the selected export range.' };
  }

  const total = hasRange ? (winEnd - winStart) : Math.max(...media.map((c) => c.start + c.dur));

  const inputs = [];
  const graph = [];
  const trackNum = (tr) => parseInt(String(tr || 'V1').slice(1), 10) || 1;
  const videoClips = media.filter((c) => c.kind === 'video' || c.kind === 'image').sort((a, b) => trackNum(a.track) - trackNum(b.track));
  const audioClips = media.filter((c) => c.hasAudio !== false && !c.muted && (c.kind === 'audio' || c.hasAudio === true));
  const danceEvents = videoClips.flatMap((clip) => (Array.isArray(clip.danceFx) ? clip.danceFx : []).map((fx) => {
    const sourceTime = Number(fx.sourceTime);
    const offset = sourceTime - (Number(clip.srcIn) || 0);
    const pts = rampPoints(clip);
    let local = offset / (Number(clip.speed) || 1);
    if (pts) {
      let i = 1;
      while (i < pts.length - 1 && offset >= pts[i].s) i += 1;
      local = pts[i - 1].t + ((offset - pts[i - 1].s) * (pts[i].t - pts[i - 1].t)) / (pts[i].s - pts[i - 1].s);
    }
    const time = clip.start + local;
    return { kind: fx.kind, time, strength: Math.max(0, Math.min(1, Number(fx.strength) || 0)), color: fx.color };
  }).filter((fx) => Number.isFinite(fx.time) && fx.time >= clip.start && fx.time < clip.start + clip.dur && fx.time >= 0 && fx.time < total)).slice(0, 100);

  // one input per clip, so each clip uses its own streams
  const inputIndex = new Map();
  let count = 0;
  const addInput = (c) => {
    const key = c.id;
    if (!inputIndex.has(key)) {
      inputIndex.set(key, count++);
      if (isImagePath(c.path) || c.kind === 'image') {
        inputs.push('-loop', '1', '-framerate', String(outFps), '-i', c.path);
      } else if (isWebmPath(c.path)) {
        // libvpx-vp9 is required for ffmpeg to decode the VP9 alpha plane (yuva420p).
        inputs.push('-c:v', 'libvpx-vp9', '-i', c.path);
      } else {
        if (cuda) inputs.push('-hwaccel', 'cuda');
        inputs.push('-i', c.path);
      }
    }
    return inputIndex.get(key);
  };

  let base = `color=c=black:s=${size.w}x${size.h}:r=${outFps}:d=${piece ? (total + 0.5).toFixed(3) : r3(total)}[base0]`;
  graph.push(base);
  let last = 'base0';
  videoClips.forEach((c, k) => {
    const idx = addInput(c);
    const used = r3(c.dur * (c.speed || 1));
    const opacity = typeof c.opacity === 'number' ? c.opacity : 1;
    const fx = [];
    if (c.flipH) fx.push('hflip');
    if (c.flipV) fx.push('vflip');

    const brightInt = typeof c.brightness === 'number' ? c.brightness : 50;
    const contrastInt = typeof c.contrast === 'number' ? c.contrast : 50;
    const satInt = typeof c.saturation === 'number' ? c.saturation : 50;
    const brightness = (brightInt / 50) + ((Number(c.exposure) || 0) / 100) * 0.5 - 1;
    const contrast = (contrastInt / 50) + ((Number(c.dynamics) || 0) / 100) * 0.35;
    const saturation = (satInt / 50) + ((Number(c.dynamics) || 0) / 100) * 0.25;
    if (Math.abs(brightness) > 0.01 || Math.abs(contrast - 1) > 0.01 || Math.abs(saturation - 1) > 0.01) {
      fx.push(`eq=brightness=${r3(Math.max(-1, Math.min(1, brightness)))}:contrast=${r3(Math.max(0.1, Math.min(3, contrast)))}:saturation=${r3(Math.max(0, Math.min(3, saturation)))}`);
    }
    const hueDeg = (Number(c.hue) || 0) + ((Number(c.tint) || 0) / 100) * 45 - ((Number(c.temperature) || 0) / 100) * 12;
    if (Math.abs(hueDeg) > 0.5) fx.push(`hue=h=${r3(hueDeg)}`);
    if (Number(c.denoise) > 0) {
      const d = r3((Number(c.denoise) / 100) * 6);
      fx.push(`hqdn3d=${d}:${d}:${d}:${d}`);
    }
    if (Number(c.sharpen) > 0) {
      fx.push(`unsharp=5:5:${r3((Number(c.sharpen) / 100) * 1.5)}:5:5:0`);
    }
    if (Number(c.blur) > 0) {
      fx.push(`gblur=sigma=${r3((Number(c.blur) / 100) * 20)}`);
    }
    if (Number(c.vignette) > 0) {
      fx.push(`vignette=angle=${r3(0.2 + (Number(c.vignette) / 100) * 1.1)}`);
    }
    const trDur = Number(c.transition) || 0;
    const trType = c.transitionType || (trDur > 0 ? 'dissolve' : 'none');
    if (trDur > 0 && (trType === 'fade-black' || trType === 'fade-white')) {
      const col = trType === 'fade-white' ? 'white' : 'black';
      fx.push(`fade=t=in:st=${r3(c.start)}:d=${r3(trDur)}:color=${col}`);
      fx.push(`fade=t=out:st=${r3(Math.max(c.start, c.start + c.dur - trDur))}:d=${r3(trDur)}:color=${col}`);
    }

    if (trDur > 0 && trType === 'fade-in-black') fx.push(`fade=t=in:st=${r3(c.start)}:d=${r3(trDur)}`);
    if (trDur > 0 && trType === 'fade-out-black') fx.push(`fade=t=out:st=${r3(Math.max(c.start, c.start + c.dur - trDur))}:d=${r3(trDur)}`);

    const shapeMask = maskFilter(c);
    if (shapeMask) fx.push(shapeMask);

    const scalePct = typeof c.scale === 'number' ? c.scale : 100;
    const rotDeg = typeof c.rotation === 'number' ? c.rotation : 0;
    const posX = typeof c.posX === 'number' ? c.posX : 0;
    const posY = typeof c.posY === 'number' ? c.posY : 0;
    const hasTransform = Math.abs(scalePct - 100) > 0.1 || Math.abs(rotDeg) > 0.1 || Math.abs(posX) > 0.1 || Math.abs(posY) > 0.1;

    if (Math.abs(scalePct - 100) > 0.1) {
      const sw = Math.max(2, Math.round((size.w * scalePct / 100) / 2) * 2);
      const sh = Math.max(2, Math.round((size.h * scalePct / 100) / 2) * 2);
      fx.push(`scale=${sw}:${sh}`);
    }
    if (Math.abs(rotDeg) > 0.1) {
      const rad = r3((rotDeg * Math.PI) / 180);
      fx.push(`format=rgba,rotate=${rad}:c=black@0:ow=rotw(${rad}):oh=roth(${rad})`);
    }

    const preserveAlpha = trackNum(c.track) > 1 || Boolean(shapeMask) || isWebmPath(c.path) || isImagePath(c.path) || c.kind === 'image';
    const trimStart = (isImagePath(c.path) || c.kind === 'image') ? 0 : cutTime(c.srcIn);
    const fxChain = fx.length ? ',' + fx.join(',') : '';
    const ramp = c.kind === 'video' ? rampPoints(c) : null;
    // Ramped clips are laid on the output frame grid here, so back-to-back cuts never leave a gap
    // frame and a slow tail holds its last picture until the clip ends.
    const timing = ramp
      ? `trim=start=${Math.max(0, (c.srcIn || 0) - 0.004).toFixed(6)}:duration=${r3(used + 0.1)},setpts=PTS-${(c.srcIn || 0).toFixed(6)}/TB,setpts='(${rampExpr(ramp)})/TB',` +
        `fps=${outFps}:start_time=0,tpad=stop_mode=clone:stop_duration=1,trim=end_frame=${Math.max(1, Math.round((c.start + c.dur) * outFps) - Math.round(c.start * outFps))},` +
        `setpts=PTS-STARTPTS+${Math.round(c.start * outFps)}/${outFps}/TB,`
      : `trim=start=${trimStart}:duration=${used},setpts=(PTS-STARTPTS)/${c.speed || 1}+${cutTime(c.start)}/TB,`;
    graph.push(
      `[${idx}:v]${timing}` +
      `${framingFilter(c, size, preserveAlpha)}${fxChain},` +
      `format=yuva420p,colorchannelmixer=aa=${r3(opacity)}[v${k}]`);
    if (hasTransform) {
      const dx = Math.round((size.w * posX) / 100);
      const dy = Math.round((size.h * posY) / 100);
      graph.push(`[${last}][v${k}]overlay=x=(W-w)/2+(${dx}):y=(H-h)/2+(${dy}):eof_action=pass:shortest=0[base${k + 1}]`);
    } else {
      graph.push(`[${last}][v${k}]overlay=eof_action=pass:shortest=0[base${k + 1}]`);
    }
    last = `base${k + 1}`;
  });
  // Dance hits are composited after all visual tracks, so a punch affects the whole frame.
  const punchHits = danceEvents.filter((fx) => fx.kind === 'punch' && fx.strength > 0);
  if (punchHits.length) {
    const pulses = punchHits.map((fx) => `${r3(0.14 * fx.strength)}*max(0,1-abs(on/${outFps}-${r3(fx.time)})/0.18)`);
    const zoom = `min(1.18,1+${pulses.join('+')})`;
    graph.push(`[${last}]zoompan=z='${zoom}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${size.w}x${size.h}:fps=${outFps}[dancezoom]`);
    last = 'dancezoom';
  }
  danceEvents.filter((fx) => fx.kind === 'flash' && fx.strength > 0).forEach((fx, index) => {
    const color = /^#[0-9a-f]{6}$/i.test(fx.color) ? `0x${fx.color.slice(1)}` : '0xFFFFFF';
    const alpha = r3(0.30 * fx.strength);
    const label = `danceflash${index}`;
    graph.push(`[${last}]drawbox=x=0:y=0:w=iw:h=ih:color=${color}@${alpha}:t=fill:enable='between(t,${r3(Math.max(0, fx.time - 0.045))},${r3(fx.time + 0.09)})'[${label}]`);
    last = label;
  });
  // burned-in captions; with an export range the subtitle times shift with it
  const subs = subtitles
    ? `setpts=PTS+${r3(winStart)}/TB,subtitles='${String(subtitles).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")}',setpts=PTS-${r3(winStart)}/TB,`
    : '';
  graph.push(`[${last}]${subs}format=yuv420p[vout]`);

  // Builds an FFmpeg volume filter supporting both static volume and piecewise-linear volume keyframes.
  function volumeFilterFor(c) {
    const kfs = Array.isArray(c.volumeKeyframes)
      ? [...c.volumeKeyframes].filter((k) => Number.isFinite(k.t) && Number.isFinite(k.value)).sort((a, b) => a.t - b.t)
      : [];
    if (!kfs.length) {
      const vol = typeof c.volume === 'number' ? c.volume : 1;
      return `volume=${r3(vol)}`;
    }
    if (kfs.length === 1) {
      return `volume=${r3(kfs[0].value)}`;
    }
    // Nested if(lt(t, ti), ..., ...) piecewise linear expression evaluated per frame.
    let expr = String(r3(kfs[kfs.length - 1].value));
    for (let i = kfs.length - 2; i >= 0; i--) {
      const a = kfs[i];
      const b = kfs[i + 1];
      const dt = Math.max(0.001, b.t - a.t);
      const seg = `${r3(a.value)}+(${r3(b.value - a.value)})*(t-${r3(a.t)})/${r3(dt)}`;
      expr = `if(lt(t,${r3(b.t)}),${seg},${expr})`;
    }
    expr = `if(lt(t,${r3(kfs[0].t)}),${r3(kfs[0].value)},${expr})`;
    return `volume='${expr}':eval=frame`;
  }

  // Words that were recorded anew are silent in the original (clip.voiceOff, seconds in the file), with 40 ms soft edges.
  function voiceOffFilter(c) {
    const speed = c.speed || 1;
    const parts = (Array.isArray(c.voiceOff) ? c.voiceOff : []).map(([a, b]) => [(a - (c.srcIn || 0)) / speed, (b - (c.srcIn || 0)) / speed])
      .filter(([a, b]) => b > -0.04 && a < c.dur + 0.04).map(([a, b]) => `clip(max((${r3(a)}-t)/0.04,(t-${r3(b)})/0.04),0,1)`);
    return parts.length ? `asetnsamples=256,volume='${parts.join('*')}':eval=frame,` : '';
  }

  const audioLabels = [];
  audioClips.forEach((c, k) => {
    const idx = addInput(c);
    const used = r3(c.dur * (c.speed || 1));
    const tempo = (c.speed || 1) !== 1 ? atempoChain(c.speed) + ',' : '';
    const fadeIn = Math.max(0, Math.min(c.dur, Number(c.fadeIn) || 0));
    const fadeOut = Math.max(0, Math.min(c.dur, Number(c.fadeOut) || 0));
    const fades = [];
    if (fadeIn > 0.005) fades.push(`afade=t=in:st=0:d=${r3(fadeIn)}`);
    if (fadeOut > 0.005) fades.push(`afade=t=out:st=${r3(Math.max(0, c.dur - fadeOut))}:d=${r3(fadeOut)}`);
    const fadeChain = fades.length ? ',' + fades.join(',') : '';
    const roomIntensity = c.roomIntensity != null ? c.roomIntensity : 1.0;
    const irPath = c.roomIrPath || roomAcoustics.resolveIrPath(c.roomPreset);
    const vsp = c.voiceSpace && c.voiceSpace.enabled ? c.voiceSpace : null;
    if (vsp) {
      // Voice Space (environment + distance + direction + facing) replaces the room preset.
      const vsIr = voiceSpace.ensureIR(vsp);
      let irLbl = '[vsnoir]';
      if (vsIr) { const irIdx = count++; inputs.push('-i', vsIr); irLbl = `[${irIdx}:a]`; }
      const preLbl = `[vspre${k}]`;
      const outLbl = `[vsout${k}]`;
      graph.push(
        `[${idx}:a]atrim=start=${r3(c.srcIn || 0)}:duration=${used},asetpts=PTS-STARTPTS,${tempo}` +
        `${voiceOffFilter(c)}${volumeFilterFor(c)}${fadeChain}${preLbl}`);
      graph.push(voiceSpace.buildVoiceSpaceGraph({ params: vsp, inputLabel: preLbl, irInputLabel: irLbl, outputLabel: outLbl, tag: `vs${k}` }));
      graph.push(`${outLbl}adelay=${Math.round(c.start * 1000)}:all=1[a${k}]`);
    } else if (irPath && c.roomPreset && c.roomPreset !== 'none') {
      const irIdx = count++;
      inputs.push('-i', irPath);
      const preLbl = `[apre${k}]`;
      const convLbl = `[aconv${k}]`;
      graph.push(
        `[${idx}:a]atrim=start=${r3(c.srcIn || 0)}:duration=${used},asetpts=PTS-STARTPTS,${tempo}` +
        `${voiceOffFilter(c)}${volumeFilterFor(c)}${fadeChain}${preLbl}`);
      graph.push(roomAcoustics.buildRoomFilterComplex({
        presetId: c.roomPreset,
        intensity: roomIntensity,
        irPath,
        inputLabel: preLbl,
        irInputLabel: `[${irIdx}:a]`,
        outputLabel: convLbl,
        tag: `rm${k}`,
      }));
      graph.push(`${convLbl}adelay=${Math.round(c.start * 1000)}:all=1[a${k}]`);
    } else {
      const roomFx = roomAcoustics.buildRoomFilter(c.roomPreset, roomIntensity);
      const roomChain = roomFx ? ',' + roomFx : '';
      graph.push(
        `[${idx}:a]atrim=start=${r3(c.srcIn || 0)}:duration=${used},asetpts=PTS-STARTPTS,${tempo}` +
        `${voiceOffFilter(c)}${volumeFilterFor(c)}${roomChain}${fadeChain},adelay=${Math.round(c.start * 1000)}:all=1[a${k}]`);
    }
    audioLabels.push(`[a${k}]`);
  });
  let audioArgs = [];
  // a piece of a long export: as many samples and pictures as its place needs, uncompressed sound
  const exact = piece ? `,apad,atrim=end_sample=${Math.round(total * 48000)}` : '';
  if (piece && !audioLabels.length) { graph.push('anullsrc=r=48000:cl=stereo[quiet]'); audioLabels.push('[quiet]'); }
  if (audioLabels.length) {
    graph.push(`${audioLabels.join('')}amix=inputs=${audioLabels.length}:duration=longest:normalize=0${piece ? ',aresample=48000,aformat=channel_layouts=stereo' : ''}${exact}[aout]`);
    audioArgs = piece ? ['-map', '[aout]', '-c:a', 'pcm_s16le', '-frames:v', String(Math.round(total * outFps))] : ['-map', '[aout]', '-c:a', 'aac', '-b:a', '192k'];
  }

  const encodeArgs = qualityArgs(encoder, quality);

  return {
    args: [
      '-hide_banner', '-y', '-progress', 'pipe:1', '-nostats',
      ...inputs,
      '-filter_complex', graph.join(';'),
      '-map', '[vout]', ...audioArgs,
      ...encodeArgs,
      '-pix_fmt', 'yuv420p', '-r', String(outFps),
      ...(piece ? [] : ['-t', String(r3(total))]),
      '-movflags', '+faststart',
      output,
    ],
    total,
    size,
    fps: outFps,
  };
}

// Long timelines are rendered in pieces and joined: one ffmpeg run with hundreds of clips needs too much memory and time.
// A piece ends at a cut of the main track where no recorded voice (with its room echo) is sounding.
function pieces(clips, from, to, fps = 24, most = 14) {
  const media = clips.filter((c) => c.path && !c.generating && c.start < to && c.start + c.dur > from);
  const video = media.filter((c) => c.kind !== 'audio').sort((a, b) => a.start - b.start);
  if (video.length <= most * 1.5) return [[from, to]];
  const grid = (t) => Math.round(t * fps) / fps;
  const slack = fps % 24 ? 0.004 : 0.022; // other picture rates: only where a cut falls exactly on a picture
  const quiet = (t) => !media.some((c) => (c.kind === 'audio' ? c.voiceSpace && c.voiceSpace.enabled : (c.track || 'V1') !== 'V1') && c.start < t - 1e-3 && c.start + c.dur + (c.kind === 'audio' ? 0.8 : 0) > t + 1e-3);
  const out = []; let start = from; let n = 0;
  for (const c of video) {
    const t = grid(c.start);
    if (n >= most && t > start + 1 && Math.abs(t - c.start) < slack && quiet(c.start)) { out.push([start, t]); start = t; n = 0; }
    n += 1;
  }
  out.push([start, to]);
  return out;
}

async function renderTimeline(job) {
  const media = (job.clips || []).filter((c) => c.path && !c.generating && ['video', 'audio', 'image'].includes(c.kind));
  const ranged = Number.isFinite(job.rangeStart) && Number.isFinite(job.rangeEnd) && job.rangeStart !== null && job.rangeEnd !== null;
  const from = ranged ? Math.max(0, job.rangeStart) : 0; const to = ranged ? job.rangeEnd : Math.max(0, ...media.map((c) => c.start + c.dur));
  const list = pieces(media, from, to, Math.max(1, Math.min(120, Math.round(Number(job.fps) || FPS))));
  if (list.length < 2 || job.subtitles) return renderPiece(job);
  const { onProgress = () => {}, ffmpeg = 'ffmpeg' } = job;
  const dir = fs.mkdtempSync(path.join(path.dirname(job.output), '.export-'));
  const shares = list.map(() => 0); let encoder = ''; let next = 0; let failed = null;
  const report = () => onProgress(0.98 * shares.reduce((sum, s, i) => sum + s * (list[i][1] - list[i][0]), 0) / (to - from));
  const work = async () => {
    while (next < list.length && !failed) {
      const i = next; next += 1; const [a, b] = list[i];
      const res = await renderPiece({ ...job, rangeStart: a, rangeEnd: b, piece: true, output: path.join(dir, `${String(i).padStart(3, '0')}.mov`), onProgress: (p) => { shares[i] = p; report(); } });
      if (!res.ok) failed = res; else { encoder = res.encoder; shares[i] = 1; report(); }
    }
  };
  try {
    await Promise.all([work(), work(), work()]);
    if (failed) return failed;
    const names = path.join(dir, 'list.txt'); const files = list.map((_, i) => path.join(dir, `${String(i).padStart(3, '0')}.mov`));
    fs.writeFileSync(names, files.map((f) => `file '${f.replace(/'/g, "'\\''")}'\n`).join(''));
    // picture is joined without a new encoding; the sound is one stream of samples, so nothing drifts
    return await new Promise((resolve) => {
      const c = spawn(ffmpeg, ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', names, '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', job.output], { windowsHide: true });
      let tail = ''; c.stderr.on('data', (x) => { tail = (tail + x).slice(-400); });
      c.on('error', (e) => resolve({ ok: false, error: e.message })); c.on('close', (code) => { onProgress(1); resolve(code === 0 ? { ok: true, path: job.output, encoder } : { ok: false, error: tail || `ffmpeg exited with code ${code}.` }); });
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// Runs one render. onProgress receives a fraction from 0 to 1. Resolves to { ok, path } or { ok: false, error }.
function renderPiece({ clips, resolution, width, height, fps, quality, rangeStart, rangeEnd, subtitles, output, piece = false, onProgress = () => {}, ffmpeg = 'ffmpeg' }) {
  const enc = detectEncoder();
  const built = buildRenderArgs({ clips, resolution, width, height, fps, quality, rangeStart, rangeEnd, subtitles, output, encoder: enc.encoder, cuda: enc.cuda, piece });
  if (built.error) return Promise.resolve({ ok: false, error: built.error });
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(ffmpeg, built.args, { windowsHide: true });
    } catch (e) {
      return resolve({ ok: false, error: 'Could not start ffmpeg: ' + e.message });
    }
    let errTail = [];
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        const m = /^out_time_us=(\d+)/.exec(line);
        if (m && built.total > 0) onProgress(Math.min(1, Number(m[1]) / 1e6 / built.total));
      }
    });
    child.stderr.on('data', (chunk) => {
      errTail = errTail.concat(String(chunk).split(/\r?\n/).filter(Boolean)).slice(-8);
    });
    child.on('error', (e) => resolve({ ok: false, error: 'Could not start ffmpeg: ' + e.message }));
    child.on('close', (code) => {
      if (code === 0) return resolve({ ok: true, path: output, encoder: enc.encoder });
      resolve({ ok: false, error: errTail.slice(-2).join(' ') || `ffmpeg exited with code ${code}.` });
    });
  });
}

module.exports = { pieces, PRESETS, detectEncoder, atempoChain, maskFilter, buildRenderArgs, renderTimeline };
