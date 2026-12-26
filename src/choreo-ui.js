// Choreo Edit dialog: pick a song and clips, build a dance-style edit, and see the song's 3D path.

// Neighbouring levels with the same name are one word: "slow → building → fast".
export const storyOf = (plan) => (plan.levels || []).map((l) => l.feel).filter((f, i, all) => f !== all[i - 1]).join(' → ');

const LEAD_COLORS = { drums: '#ff7a45', hats: '#ffd34d', vocals: '#5cc8ff', chords: '#7ee0a1', suspended: '#b58cff' };
const STAGES = { music: 'Listening to the song', clips: 'Measuring how the clips move', labels: 'AI is looking at each shot', views: 'AI is checking eyelines and framing' };

// Used by the dialog and by the agent bridge.
export async function buildChoreo({ actions }, input, onProgress = () => {}) {
  const api = window.zaudeChoreo;
  if (!api) return { ok: false, error: 'Choreo Edit needs the desktop app.' };
  const stop = api.onProgress(onProgress);
  let plan;
  try { plan = await api.build(input); } finally { stop(); }
  if (!plan || !plan.ok) return plan || { ok: false, error: 'No answer from Zaude.' };
  const placed = actions.applyChoreo(plan);
  return placed.ok ? plan : placed;
}

// Simple 3D view: song time runs left to right, drums and hats swing the line, the voice lifts it.
function createPathView(canvas) {
  let plan = null;
  let yaw = -0.55;
  let pitch = 0.42;
  const draw = () => {
    const ratio = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    canvas.width = w * ratio;
    canvas.height = h * ratio;
    const g = canvas.getContext('2d');
    g.scale(ratio, ratio);
    g.clearRect(0, 0, w, h);
    if (!plan) return;
    const { path, duration } = plan;
    const project = (t, x, y, z) => {
      const along = (t / duration - 0.5) * 9;
      const X = along * Math.cos(yaw) + x * 0.7 * Math.sin(yaw);
      const D = -along * Math.sin(yaw) + x * 0.7 * Math.cos(yaw);
      const Y = (z * 1.5 + y * 0.5) * Math.cos(pitch) - D * Math.sin(pitch) * 0.6;
      const k = 1 / (1 + (D * Math.cos(pitch)) / 16);
      return [w / 2 + X * k * (w / 10), h * 0.58 - Y * k * (h / 5.2)];
    };
    const line = (points, color, width) => {
      g.beginPath();
      points.forEach(([px, py], i) => (i ? g.lineTo(px, py) : g.moveTo(px, py)));
      g.strokeStyle = color;
      g.lineWidth = width;
      g.stroke();
    };
    line([project(0, 0, 0, 0), project(duration, 0, 0, 0)], 'rgba(255,255,255,.22)', 1);
    const at = (arr, t) => arr[Math.max(0, Math.min(arr.length - 1, Math.round(t * path.rate)))] || 0;
    const point = (t) => project(t, at(path.x, t), at(path.y, t), at(path.z, t));
    for (const seg of plan.segments) {
      const pts = [];
      for (let t = seg.start; t <= seg.start + seg.dur + 1e-6; t += 1 / path.rate) pts.push(point(t));
      line(pts, LEAD_COLORS[seg.lead], 1 + 2.4 * (seg.pace ?? 0.4)); // thicker = more intense
    }
    g.font = '11px sans-serif';
    for (const l of plan.levels || []) {
      const [px, py] = project(l.start, 0, 0, 1.1);
      if (l.start > 0.1) line([project(l.start, 0, 0, -0.6), [px, py]], 'rgba(255,255,255,.4)', 1);
      g.fillStyle = 'rgba(255,255,255,.75)';
      g.fillText(l.feel, px + 4, py + 4);
    }
    for (const seg of plan.segments) {
      const [px, py] = point(seg.start);
      g.beginPath();
      g.arc(px, py, 3.2, 0, 7);
      g.fillStyle = '#fff';
      g.fill();
    }
  };
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    let [px, py] = [e.clientX, e.clientY];
    const move = (ev) => {
      yaw += (ev.clientX - px) * 0.008;
      pitch = Math.max(0, Math.min(1.3, pitch + (ev.clientY - py) * 0.006));
      [px, py] = [ev.clientX, ev.clientY];
      draw();
    };
    const up = () => { canvas.removeEventListener('pointermove', move); canvas.removeEventListener('pointerup', up); };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
  });
  return { show(next) { plan = next; canvas.hidden = !plan; draw(); } };
}

export function initChoreo({ store, actions }) {
  const $ = (id) => document.getElementById(id);
  const dialog = $('choreo-dialog');
  if (!dialog) return;
  const status = $('choreo-status');
  const view = createPathView($('choreo-path'));
  const unchecked = new Set();
  let busy = false;

  const media = (kind) => (store.get().media || []).filter((m) => m.path && m.kind === kind);

  function refresh() {
    const song = $('choreo-song');
    const before = song.value;
    song.replaceChildren(...media('audio').map((m) => new Option(m.name, m.path)));
    if (!song.options.length) song.append(new Option('Add a song first', ''));
    if (before && [...song.options].some((o) => o.value === before)) song.value = before;
    const videos = media('video');
    $('choreo-clips').replaceChildren(...videos.map((m) => {
      const row = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = m.path;
      box.checked = !unchecked.has(m.path);
      box.addEventListener('change', () => { if (box.checked) unchecked.delete(m.path); else unchecked.add(m.path); count(); });
      row.append(box, ` ${m.name}`);
      row.title = m.path;
      return row;
    }));
    count();
  }

  function count() {
    const all = media('video');
    $('choreo-count').textContent = all.length
      ? `${all.filter((m) => !unchecked.has(m.path)).length} of ${all.length} clips used`
      : 'No video clips in the Bin yet.';
  }

  async function add(paths) {
    const list = paths.filter(Boolean);
    if (!list.length) return;
    await actions.importDroppedFiles(list);
    refresh();
  }

  function setBusy(next) {
    busy = next;
    for (const id of ['choreo-build', 'choreo-add-song', 'choreo-add-clips']) $(id).disabled = next;
  }

  $('choreo-open')?.addEventListener('click', () => { refresh(); dialog.hidden = false; });
  $('choreo-close').addEventListener('click', () => { dialog.hidden = true; });
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.hidden = true; });
  $('choreo-add-song').addEventListener('click', async () => {
    const picked = await window.zaudeMusic?.pickLocalAudio();
    if (!picked?.ok) return;
    await add([picked.path]);
    $('choreo-song').value = picked.path;
  });
  $('choreo-add-clips').addEventListener('click', async () => { await add([await window.zaudeProject?.pickFolder()]); });
  $('choreo-toggle').addEventListener('click', () => {
    const videos = media('video');
    const allOn = videos.every((m) => !unchecked.has(m.path));
    for (const m of videos) { if (allOn) unchecked.add(m.path); else unchecked.delete(m.path); }
    refresh();
  });

  $('choreo-build').addEventListener('click', async () => {
    if (busy) return;
    const startText = $('choreo-start').value.trim();
    setBusy(true);
    status.textContent = 'Starting…';
    try {
      const plan = await buildChoreo({ actions }, {
        musicPath: $('choreo-song').value,
        clipPaths: media('video').map((m) => m.path).filter((p) => !unchecked.has(p)),
        duration: Number($('choreo-duration').value) || 30,
        start: startText === '' ? null : Number(startText),
        lead: $('choreo-lead').value,
        delayMs: Number($('choreo-delay').value),
        useAi: $('choreo-ai').checked,
      }, (p) => { status.textContent = `${STAGES[p.stage] || 'Working'}${p.total > 1 ? ` · ${p.done} of ${p.total}` : '…'}`; });
      if (!plan.ok) { status.textContent = plan.error; return; }
      view.show(plan);
      $('choreo-legend').hidden = false;
      const skipped = plan.skipped.length ? ` ${plan.skipped.length} clip(s) could not be used.` : '';
      const ai = plan.ai.labelled ? `Shots sorted by ${plan.ai.model}.` : 'Shots sorted by movement only (no local vision model answered).';
      status.textContent = `${plan.segments.length} shots placed on the timeline, from ${plan.from.toFixed(1)} s into the song at ${Math.round(plan.bpm)} BPM. Energy: ${storyOf(plan)}. ${ai}${skipped}`;
    } catch (e) {
      status.textContent = e.message || String(e);
    } finally {
      setBusy(false);
    }
  });
}
