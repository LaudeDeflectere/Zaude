// Voice Lines: every spoken line of the episode in one list. Pick a line, 3-2-1, speak while the picture plays, and the recording
// becomes the voice of the character. Below: cutting a shot without gaps, slow shots for thoughts, better picture quality.
import * as D from './dub.js';
import * as T from './timeline.js';
import { openCharacters, convertAll } from './characters-ui.js';
import { mouthFrame } from './mouth-frame.js';
import { openSelectedMicStream, MIC_STORAGE_KEY } from './voice-record-xva.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const LEAD = 1; // seconds of picture before the line, to get into it
const hue = (name) => [...String(name)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
const SLOW = 'Slow quiet shot, almost still. The same person in the same place, lost in thought, the mouth stays closed, nobody speaks. Calm breathing, one slow blink, hair and clothes move a little. The camera glides in very slowly. Same light, same colours, same anime style.';

// 16 bit mono WAV of the samples between two frames
export function wavOf(chunks, rate, from, to) {
  const n = Math.max(0, to - from); const out = new DataView(new ArrayBuffer(44 + n * 2)); const txt = (o, s) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
  txt(0, 'RIFF'); out.setUint32(4, 36 + n * 2, true); txt(8, 'WAVEfmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true); out.setUint32(24, rate, true); out.setUint32(28, rate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); txt(36, 'data'); out.setUint32(40, n * 2, true);
  for (const { at, x } of chunks) for (let i = Math.max(0, from - at); i < x.length && at + i < to; i += 1) out.setInt16(44 + (at + i - from) * 2, Math.max(-1, Math.min(1, x[i])) * 32767, true);
  return new Uint8Array(out.buffer);
}

export function dubPanel(ctx) {
  const { store, actions, engine } = ctx;
  const root = document.createElement('div');
  root.className = 'panel dub-panel';
  root.innerHTML = `
    <div class="dub-bar">
      <select data-f="who" aria-label="Character"><option value="">Everyone</option></select>
      <label><input type="checkbox" data-f="open"> not recorded yet</label>
      <span class="dub-count"></span>
    </div>
    <div class="dub-bar dub-voices"><button data-do="people" title="Who speaks in this project, and with which voice">👥 Characters &amp; voices</button><button data-do="convertall" class="primary" title="Turns all new recordings into the voices of their characters">Convert voices</button></div>
    <div class="dub-list" role="listbox" aria-label="Lines"></div>
    <div class="dub-line" hidden>
      <div class="dub-keys" title="These keys work while this window is open and you are not typing">
        <button data-do="record"><kbd>Space</kbd><span>Record</span></button><button data-do="play"><kbd>R</kbd><span>Hear it</span></button><button data-do="accept"><kbd>N</kbd><span>Good, next</span></button><button data-do="prev"><kbd>B</kbd><span>Back</span></button></div>
      <div class="dub-row"><select data-f="speaker" class="dub-who" aria-label="Who says it"></select><span class="dub-time"></span><span class="grow"></span>
        <label title="Off: Space plays the film as usual"><input type="checkbox" data-f="keys" checked> keys on</label></div>
      <textarea data-f="text" rows="2" aria-label="Words"></textarea>
      <div class="dub-row">
        <span class="dub-kind" role="group" aria-label="How it is spoken">
          <button data-do="spoken" title="Said out loud, with the sound of the room">🗣 Spoken</button><button data-do="inner" title="Only heard in the head">💭 Inner</button></span>
      </div>
      <div class="dub-row"><span>Voice</span><select data-f="voice" aria-label="Voice"></select><button data-do="convert">Change to this voice</button><button data-do="file" title="Use another sound file as the voice">＋</button></div>
      <div class="dub-row"><label title="Turn every new recording into the chosen voice right away"><input type="checkbox" data-f="auto"> change right after recording</label>
        <label title="Without headphones the scene stays silent while you record, so that only your voice gets on the recording"><input type="checkbox" data-f="phones"> I wear headphones</label></div>
      <div class="dub-takes"></div>
      <details><summary>Start and end of the line</summary><div class="dub-row">
        <button data-do="from">Starts at the playhead</button><button data-do="to">Ends at the playhead</button><button data-do="unline" class="danger">Remove line</button></div></details>
    </div>
    <div class="dub-shot">
      <div class="dub-row"><b class="dub-shotname">Shot</b><span class="grow"></span><button data-do="addline">＋ Line here</button></div>
      <div class="dub-row">
        <button data-do="cutstart" title="The shot begins at the playhead; everything behind moves up">⇤ Begin here</button>
        <button data-do="cutend" title="The shot ends at the playhead; everything behind moves up">End here ⇥</button>
        <button data-do="tighten" title="Cuts the waiting time before the first and after the last word">Cut waiting time</button></div>
      <div class="dub-row"><button data-do="slow" class="ai">＋ Slow shot after this</button><button data-do="better" class="ai">✨ Better picture</button><button data-do="lips" class="ai" title="Draws only the mouth again, so that it moves with your new voice">👄 Move the lips</button><button data-do="other" title="Changes between the better and the old picture of this shot">⇄ Old / new</button></div>
      <div class="dub-slow" hidden>
        <textarea data-f="slowtext" rows="4" aria-label="What happens in the slow shot"></textarea>
        <div class="dub-row"><label>Seconds <input type="number" data-f="slowsec" min="3" max="10" step="1" value="5"></label><button data-do="slowgo" class="primary">Make it</button><button data-do="slowoff">Close</button></div></div>
      <div class="dub-better" hidden><div class="dub-row"></div></div>
      <div class="dub-lips" hidden><p>Pull a frame around <b>mouth and chin</b> in the big picture. It must be large enough for every movement of the head.</p>
        <div class="dub-row"><button data-do="lipslook">▶ Check with the shot</button><button data-do="lipsgo" class="primary" disabled>Move the lips</button><button data-do="lipsoff">Close</button></div></div>
    </div>
    <div class="dub-status" role="status"></div>`;
  const $ = (q) => root.querySelector(q);
  const f = (n) => $(`[data-f="${n}"]`);
  const box = $('.dub-list'); const status = $('.dub-status');
  let lines = []; let current = null; let rec = null; let busy = false; let listKey = ''; let stopAt = null; let lastClips = null; let slowJob = null; let afterSave = null; let lipsFor = null; let mouth = null;
  f('slowtext').value = SLOW;

  const say = (text, bad = false) => { status.textContent = text; status.classList.toggle('bad', bad); };
  const now = () => lines.find((l) => l.line.id === current) || null;
  const fresh = (id) => D.linesOf(store.get().clips).find((l) => l.line.id === id) || null;
  const cast = () => store.get().cast || [];
  const voiceOf = (line) => D.voiceOf(cast(), line) || cast().find((c) => c.id === line.who) || null;
  const spoken = (line) => { const take = D.takeOnTimeline(store.get().clips, line); return Boolean(take && take.voice && D.isConverted(take, voiceOf(line))); };
  const mark = (line) => (!(line.takes || []).length ? '' : spoken(line) ? '<i title="in the voice of the character">🗣</i>' : line.ok ? '<i title="recorded and accepted">✓</i>' : '<i class="new" title="recorded, not accepted yet">●</i>');
  const shotNow = () => { const s = store.get(); return s.clips.filter((c) => c.kind === 'video' && c.path && !c.generating && s.playhead >= c.start - 1e-6 && s.playhead < T.clipEnd(c) - 1e-6).sort((a, b) => (a.track < b.track ? -1 : 1))[0] || null; };
  const patch = (id, p, message) => actions.commitClips(D.setLine(store.get().clips, id, p), message);

  // ---------- list ----------
  function shown() { const who = f('who').value; return lines.filter((l) => (!who || l.line.speaker === who) && (!f('open').checked || !(l.line.takes || []).length)); }
  function drawList() {
    const names = [...new Set(lines.map((l) => l.line.speaker))].sort();
    const who = f('who').value; const key = JSON.stringify([names, who, f('open').checked, lines.map((l) => [l.line.id, l.line.text, l.line.speaker, l.line.inner, mark(l.line), clock(l.start)])]);
    if (key !== listKey) {
      listKey = key;
      f('who').innerHTML = `<option value="">Everyone</option>${names.map((n) => `<option ${n === who ? 'selected' : ''}>${esc(n)}</option>`).join('')}`;
      box.innerHTML = shown().map((l) => `<button role="option" data-line="${esc(l.line.id)}"><time>${clock(l.start)}</time><b style="color:hsl(${hue(l.line.speaker)} 80% 74%)">${esc(l.line.speaker)}</b><span>${l.line.inner ? '💭 ' : ''}${esc(l.line.text)}</span>${mark(l.line)}</button>`).join('')
        || '<p class="dub-empty">No lines here. Move the playhead to a shot and press "＋ Line here".</p>';
      $('.dub-count').textContent = lines.length ? `${lines.filter((l) => (l.line.takes || []).length).length} of ${lines.length} recorded · ${lines.filter((l) => l.line.ok).length} accepted` : '';
    }
    box.querySelectorAll('[data-line]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.line === current)));
  }

  function drawLine() {
    const l = now(); $('.dub-line').hidden = !l; if (!l) return;
    const { line } = l; const takes = line.takes || []; const dub = D.dubsOf(store.get().clips, line.id)[0];
    const names = [...new Set([...cast().map((c) => c.name), ...lines.map((x) => x.line.speaker)])]; const people = names.map((n) => `<option>${esc(n)}</option>`).join('') + '<option value="+">＋ New character…</option>';
    if (f('speaker').dataset.html !== people) { f('speaker').innerHTML = people; f('speaker').dataset.html = people; }
    f('speaker').value = line.speaker; $('.dub-time').textContent = `${clock(l.start)} · ${(l.end - l.start).toFixed(1)} s`;
    if (document.activeElement !== f('text')) f('text').value = line.text;
    $('[data-do="spoken"]').classList.toggle('on', !line.inner); $('[data-do="inner"]').classList.toggle('on', Boolean(line.inner));
    const v = voiceOf(line); const html = `<option value="">my own voice</option>${cast().map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}`;
    if (f('voice').dataset.html !== html) { f('voice').innerHTML = html; f('voice').dataset.html = html; }
    f('voice').value = line.voice === '' ? '' : (v ? v.id : '');
    $('[data-do="convert"]').disabled = busy || !takes.length || !f('voice').value;
    $('[data-do="record"] span').textContent = rec ? 'Stop' : takes.length ? 'Record again' : 'Record'; $('[data-do="record"]').disabled = busy && !rec; $('[data-do="record"]').classList.toggle('on', Boolean(rec));
    $('[data-do="accept"] span').textContent = takes.length ? 'Good, next' : 'Next';
    $('.dub-takes').innerHTML = [`<label><input type="radio" name="dub-take" value="" ${dub ? '' : 'checked'}> original</label>`, ...takes.flatMap((t, i) => {
      const on = (voice) => (dub && dub.dub.take === t.id && (t.voice || '') === voice ? 'checked' : '');
      return [`<label><input type="radio" name="dub-take" value="${t.id}|" ${on('')}> take ${i + 1}: me</label>`, ...Object.keys(t.voices || {}).map((id) => `<label><input type="radio" name="dub-take" value="${t.id}|${esc(id)}" ${on(id)}> take ${i + 1}: ${esc((cast().find((c) => c.id === id) || { name: id }).name)}</label>`)];
    })].join('');
  }

  function drawShot() {
    const c = shotNow(); $('.dub-shotname').textContent = c ? `Shot ${c.name}` : 'No shot at the playhead';
    if (lipsFor && (!c || c.id !== lipsFor)) closeLips();
    for (const b of ['cutstart', 'cutend', 'tighten', 'slow', 'better', 'lips', 'addline']) $(`[data-do="${b}"]`).disabled = !c || Boolean(rec);
    $('[data-do="tighten"]').disabled = !c || !(c.lines || []).length || Boolean(rec);
    $('[data-do="slowgo"]').disabled = !c || Boolean(slowJob);
    $('[data-do="other"]').hidden = !c || !c.other;
  }

  function pick(id, seek = true) {
    current = id; const l = now();
    if (l && seek) { engine.pause(); stopAt = null; engine.seekTo(Math.max(0, l.start)); }
    if (l && seek) { const sc = document.querySelector('.timeline-panel .scroller, .scroller'); if (sc) sc.scrollLeft = Math.max(0, l.start * store.get().pps - sc.clientWidth / 3); }
    drawList(); drawLine(); drawShot();
    box.querySelector(`[data-line="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  // ---------- recording ----------
  const beep = (high) => { try { const a = new AudioContext(); const o = a.createOscillator(); const g = a.createGain(); o.frequency.value = high ? 880 : 520; g.gain.setValueAtTime(0.08, a.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + 0.15); o.connect(g).connect(a.destination); o.start(); o.stop(a.currentTime + 0.16); setTimeout(() => a.close(), 300); } catch { /* no sound */ } };

  async function record() {
    if (rec) return finish();
    const l = now(); if (!l || busy) return undefined;
    if (store.get().recordingMic) return say('Another recording is running.', true);
    const over = document.getElementById('record-countdown'); const num = document.getElementById('record-countdown-num'); const sub = document.getElementById('record-countdown-sub');
    const me = rec = { line: l.line.id, cancelled: false, chunks: [], speak: l.start, from: Math.max(0, l.start - LEAD) };
    engine.pause(); stopAt = null; drawLine(); drawShot();
    try {
      const phones = f('phones').checked;
      let micId = ''; try { micId = localStorage.getItem(MIC_STORAGE_KEY) || ''; } catch { /* default microphone */ }
      me.stream = await openSelectedMicStream(micId);
      store.set({ recordingMic: phones ? false : 'silent', recordingOver: { line: l.line.id, path: l.clip.path, in: l.line.in - 0.1, out: l.line.out + 0.2 } });
      if (f('auto').checked && voiceOf(l.line)) window.zaudeDub.warm(); // the voice changer loads during the countdown
      me.ctx = new AudioContext(); await me.ctx.audioWorklet.addModule('src/mic-worklet.js');
      const tap = new AudioWorkletNode(me.ctx, 'mic-tap', { numberOfOutputs: 0 }); me.ctx.createMediaStreamSource(me.stream).connect(tap);
      tap.port.onmessage = ({ data }) => { me.chunks.push(data); let top = 0; for (const v of data.x) top = Math.max(top, Math.abs(v)); me.level = Math.max(top, (me.level || 0) * 0.985); if (me.playing) num.style.transform = `scale(${(1 + me.level * 2).toFixed(2)})`; };
      me.late = Math.min(0.2, Number(me.stream.getAudioTracks()[0].getSettings().latency) || 0); // the microphone hears a little late
      const loaded = engine.prebufferAt(me.from);
      sub.textContent = l.line.text; over.hidden = false; over.classList.add('dub-count-line');
      for (const n of [3, 2, 1]) { num.textContent = n; beep(false); await wait(800); if (me.cancelled) return undefined; }
      await loaded; if (me.cancelled) return undefined;
      num.textContent = '●'; me.level = 0;
      // which second of the recording belongs to the first picture? Taken from the pictures of the line itself, so a slow start of the player does not matter
      const pairs = []; const middle = (list) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)];
      me.off = store.subscribeTime((s) => { if (!me.playing || s.playhead <= me.from + 0.02) return; pairs.push([s.playhead, me.ctx.currentTime - s.playhead]); });
      me.zeroAt = () => { const own = pairs.filter(([t]) => t >= l.start - 0.2 && t <= l.end); const use = own.length ? own : pairs; return use.length ? middle(use.map((x) => x[1])) + me.from + me.late : undefined; };
      me.playing = true;
      over.classList.add('dub-rolling'); engine.play();
      me.end = l.end + 1.2; say('Recording … speak when the line comes. Space or Stop ends it.');
      drawLine();
    } catch (e) { cleanup(); say(`The microphone could not be opened: ${e.message}`, true); }
    return undefined;
  }

  function cleanup() {
    const me = rec; rec = null; if (!me) return;
    me.cancelled = true; me.off?.(); me.stream?.getTracks().forEach((t) => t.stop());
    const over = document.getElementById('record-countdown'); over.hidden = true; document.getElementById('record-countdown-num').style.transform = ''; me.ctx?.close(); over.classList.remove('dub-count-line', 'dub-rolling', 'dub-now');
    engine.pause(); store.set({ recordingMic: false, recordingOver: null }); drawLine(); drawShot();
  }

  async function finish() {
    const me = rec; if (!me || me.stopping) return;
    const zero = me.zeroAt ? me.zeroAt() : undefined;
    if (zero === undefined) { cleanup(); say('Recording cancelled.'); return; }
    me.stopping = true; busy = true;
    const rate = me.ctx.sampleRate; const first = Math.round(zero * rate); const last = Math.round(me.ctx.currentTime * rate); await wait(120); // the last samples are still on their way
    const bytes = wavOf(me.chunks, rate, first, last); cleanup();
    say('Saving the take …');
    try {
      const saved = await window.zaudeDub.saveTake({ bytes, name: `${me.line}_take`, folder: store.get().projectFolder || '' });
      if (!saved.ok) { say(saved.error, true); return; }
      const l = fresh(me.line); if (!l) return;
      const take = { id: `t${Date.now().toString(36)}`, raw: saved.path, dur: saved.dur, skip: 0, at: D.toSource(l.clip, me.from), voices: {}, voice: '' };
      const clips = D.setLine(store.get().clips, me.line, { takes: [...(l.line.takes || []), take], ok: false });
      actions.commitClips(D.placeDub(clips, D.linesOf(clips).find((x) => x.line.id === me.line), take).clips, `Recorded: ${l.line.text}`);
      say('Recorded. R = hear it, N = good and next, Space = once more.');
      if (f('auto').checked && voiceOf(l.line) && l.line.voice !== '') await convert(me.line, take.id);
    } catch (e) { say(`Saving failed: ${e.message}`, true); } finally { busy = false; drawLine(); const go = afterSave; afterSave = null; if (go) go(); }
  }

  // ---------- voice ----------
  async function convert(lineId, takeId) {
    const l = fresh(lineId); const voice = l && voiceOf(l.line); if (!voice) return;
    const take = (l.line.takes || []).find((t) => t.id === takeId); if (!take) return;
    busy = true; drawLine(); say(`Changing the take to ${voice.name} … about 3 seconds, the first one up to half a minute.`);
    try {
      const res = await window.zaudeDub.convert({ source: take.raw, voice: voice.voice, voiceName: voice.id });
      if (!res.ok) { say(res.error, true); return; }
      const again = fresh(lineId); if (!again) return;
      use(lineId, takeId, voice.id, withVoice(again.line, takeId, voice, res.path));
      say(`${voice.name} says it like you did${res.device === 'cpu' ? ' (slow, because the graphics card is busy)' : ''}. Press "Play line".`);
    } catch (e) { say(`Changing the voice failed: ${e.message}`, true); } finally { busy = false; drawLine(); }
  }

  const withVoice = (line, takeId, voice, file) => (line.takes || []).map((t) => (t.id === takeId ? { ...t, voices: { ...t.voices, [voice.id]: file }, made: { ...t.made, [voice.id]: voice.voice } } : t));
  const people = { apply: (lineId, takeId, voice, file) => { const l = fresh(lineId); if (l) use(lineId, takeId, voice.id, withVoice(l.line, takeId, voice, file)); }, say };

  // Puts one version of a line on the timeline: a take in one of its voices, or the original again.
  function use(lineId, takeId, voiceId = '', takes = null) {
    const l = fresh(lineId); if (!l) return;
    let clips = store.get().clips;
    if (!takeId) { actions.commitClips(clips.filter((c) => !(c.dub && c.dub.line === lineId)), 'Original voice'); return; }
    const list = (takes || l.line.takes || []).map((t) => (t.id === takeId ? { ...t, voice: voiceId } : t));
    clips = D.setLine(clips, lineId, { takes: list });
    const old = D.dubsOf(clips, lineId)[0]; const take = list.find((t) => t.id === takeId);
    const put = D.placeDub(clips, D.linesOf(clips).find((x) => x.line.id === lineId), take);
    // a take that was moved, trimmed or made louder by hand keeps that
    const keep = old && old.dub.take === takeId ? { start: old.start, dur: old.dur, srcIn: old.srcIn, volume: old.volume, fadeIn: old.fadeIn, fadeOut: old.fadeOut, volumeKeyframes: old.volumeKeyframes, track: old.track } : null;
    actions.commitClips(keep ? put.clips.map((c) => (c.id === put.id ? { ...c, ...keep, dub: { ...c.dub, at: old.dub.at } } : c)) : put.clips, 'Take on the timeline');
  }

  function setInner(inner) {
    const l = now(); if (!l || Boolean(l.line.inner) === inner) return;
    const clips = D.setLine(store.get().clips, l.line.id, { inner }).map((c) => (c.dub && c.dub.line === l.line.id
      ? { ...c, name: `${inner ? '💭 ' : ''}${l.line.speaker}: ${l.line.text}`.slice(0, 60), voiceSpace: inner ? D.INNER_SOUND : (l.clip.room || { enabled: false }) } : c));
    actions.commitClips(clips, inner ? 'Inner monologue' : 'Spoken out loud');
  }

  // ---------- shots ----------
  function cut(side) {
    const c = shotNow(); if (!c) return; const t = store.get().playhead; const next = D.trimAndClose(store.get().clips, c.id, side, t);
    if (!next) return say('Move the playhead into the shot first.', true);
    actions.commitClips(next, side === 'start' ? `${c.name} begins here` : `${c.name} ends here`); if (side === 'start') engine.seekTo(c.start); return undefined;
  }

  async function slowShot() {
    const c = shotNow(); const sec = Math.max(3, Math.min(10, Number(f('slowsec').value) || 5)); if (!c || slowJob) return;
    slowJob = { id: null }; drawShot(); say('Taking the last picture of the shot …');
    try {
      const frame = await window.zaudeAI.extractFrame({ filePath: c.path, timeSec: Math.max(0, (c.srcIn || 0) + c.dur * (c.speed || 1) - 0.08), tag: 'slow_first' });
      if (!frame.ok) throw new Error(frame.error || 'no picture');
      const early = []; let done; const result = new Promise((r) => { done = r; });
      const onJob = (p) => { if (!slowJob.id) { early.push(p); return; } if (p.id !== slowJob.id) return; if (p.label && p.type === 'progress') say(`Slow shot: ${p.label}`); if (['done', 'error', 'cancelled'].includes(p.type)) done(p); };
      const off = window.zaudeAI.onJob(onJob);
      const res = await window.zaudeAI.mannimmateStart({ backend: 'remote', mode: 'refmod', refmodMode: 'generate', prompt: f('slowtext').value.trim(), firstFrame: frame.path, seconds: sec, quality: '480', aspect: '16:9', steps: 8, seed: Math.floor(Math.random() * 1e6) });
      if (!res || !res.ok) { off?.(); throw new Error((res && res.error) || 'could not start'); }
      slowJob.id = res.id; early.forEach(onJob); say('The slow shot is being made. You can go on working.');
      const end = await result; off?.();
      if (end.type !== 'done' || !end.path) throw new Error(end.message || end.type);
      const host = store.get().clips.find((x) => x.id === c.id); if (!host) throw new Error('the shot is gone; the new clip is in the output folder');
      const dur = Math.max(1, Math.floor((Number(end.duration) || sec) * 24) / 24); const at = T.clipEnd(host); const id = `slow${Date.now().toString(36)}`;
      const clip = { ...['room', 'brightness', 'contrast', 'saturation', 'exposure', 'dynamics', 'hue', 'tint', 'temperature'].reduce((o, k) => (host[k] === undefined ? o : { ...o, [k]: host[k] }), {}),
        id, kind: 'video', track: host.track, name: `${host.name} slow`, path: end.path, start: at, dur, srcIn: 0, srcDur: dur, speed: 1, volume: 0, muted: true, hasAudio: true, lines: [], latent: end.latent || undefined };
      actions.commitClips([...D.openGap(store.get().clips, at, dur), clip], 'Slow shot added'); engine.seekTo(at);
      say('The slow shot is in. Press "＋ Line here" for the thought.');
    } catch (e) { say(`Slow shot: ${e.message}`, true); } finally { slowJob = null; drawShot(); }
  }

  // ---------- H3 Image and lips ----------
  const whole = (c) => { const { srcIn, dur } = D.lipVoices(store.get().clips, c); return { clipId: c.id, path: c.path, srcIn, dur, fileDur: Number(c.srcDur) || srcIn + dur, name: c.name, folder: store.get().projectFolder }; };
  const begun = (res, c, label) => { if (!res || !res.ok) return void say((res && res.error) || 'It could not start.', true); actions.generationEvent({ type: 'start', id: res.id, replaceClipId: c.id, queuePos: res.queuePos, progress: 0.02, label }); return true; };
  async function redraw(go) {
    const c = shotNow(); if (!c) return; const row = $('.dub-better').firstElementChild;
    if (go) { $('.dub-better').hidden = true; if (begun(await window.zaudeAI.finishShot({ ...whole(c), kind: 'redraw' }), c, 'H3 Image …')) say('H3 Image draws the shot again. You can go on working; "Old / new" brings the old picture back.'); return; }
    row.textContent = 'Counting the drawings…'; const res = await window.zaudeAI.finishShot({ ...whole(c), kind: 'redraw', look: true }); if (!res.ok) { $('.dub-better').hidden = true; return void say(res.error, true); }
    row.innerHTML = `<span>${res.drawings} different drawings, about ${Math.max(1, Math.round((res.drawings * 28 + 30) / 60))} minutes.</span><button data-better="h3image-go" class="primary">Draw them</button>`;
  }
  function closeLips() { lipsFor = null; if (mouth) mouth.remove(); mouth = null; $('.dub-lips').hidden = true; }
  function openLips() {
    if (lipsFor) return closeLips(); const c = shotNow(); if (!c) return;
    if (!D.lipVoices(store.get().clips, c).voices.length) return say((c.lines || []).some((l) => !l.inner) ? 'Record the line of this shot first. The lips then follow your voice.' : 'Nobody speaks out loud in this shot.', true);
    engine.pause(); mouth = mouthFrame({ start: c.mouth || null, onChange: (b) => { $('[data-do="lipsgo"]').disabled = !b; } }); if (!mouth) return say('Open the viewer first.', true);
    lipsFor = c.id; $('.dub-lips').hidden = false; $('[data-do="lipsgo"]').disabled = !c.mouth; $('.dub-lips').scrollIntoView({ block: 'nearest' }); say('');
  }
  async function moveLips() {
    const c = shotNow(); const b = mouth && mouth.box(); if (!c || !b) return; const { voices, words } = D.lipVoices(store.get().clips, c); closeLips();
    store.set({ clips: store.get().clips.map((x) => (x.path === c.path ? { ...x, mouth: b } : x)) }); // the next time the frame is already there
    if (begun(await window.zaudeAI.finishShot({ ...whole(c), kind: 'lips', voices, words, box: b }), c, 'Moving the lips …')) say('The lips are being drawn, about two minutes. "Old / new" brings the old picture back.');
  }
  async function better(method) {
    if (/^h3image/.test(method)) return redraw(method === 'h3image-go');
    const c = shotNow(); if (!c) return; $('.dub-better').hidden = true;
    if (method === 'deno') { const { openDenoUpscaleModal } = await import('./deno-upscale-ui.js'); await openDenoUpscaleModal({ clip: c, actions, replace: true }); return; }
    const res = await window.zaudeAI.upscaleClips({ clips: [{ clipId: c.id, path: c.path, start: 0, end: Number(c.srcDur) || c.dur }], method, quality: method === 'seedvr2-1080p' ? '1080' : '640' });
    if (!res || !res.ok) return void say(`Better picture: ${(res && res.error) || 'could not start'}`, true);
    for (const j of res.jobs) actions.generationEvent({ type: 'start', id: j.id, replaceClipId: j.clipId, queuePos: j.queuePos, progress: 0.05, label: 'Better picture …' });
    say('The whole shot gets better, your cuts stay as they are.');
  }

  function addLine() {
    const c = shotNow(); if (!c) return; const from = D.toSource(c, store.get().playhead); const id = `l${Date.now().toString(36)}`;
    const last = now(); const quiet = c.muted || c.volume === 0;
    const near = lines.filter((l) => l.start <= store.get().playhead).slice(-1)[0];
    const who = (last || near || { line: { speaker: (cast()[0] || { name: 'Voice' }).name, who: (cast()[0] || {}).id } }).line;
    actions.commitClips(D.addLine(store.get().clips, c.id, { id, speaker: who.speaker, who: who.who, text: 'New line', in: from, out: Math.min(from + 3, (c.srcIn || 0) + c.dur * (c.speed || 1)), inner: quiet }), 'Line added');
    refresh(store.get()); pick(id, false); f('text').focus(); f('text').select();
  }

  const doing = {
    record, prev: () => step(-1), accept, people: () => openCharacters(ctx, people), convertall: () => convertAll(ctx, people), spoken: () => setInner(false), inner: () => setInner(true), cutstart: () => cut('start'), cutend: () => cut('end'), addline: addLine, slowgo: slowShot,
    play: () => { const l = now(); if (!l) return; if (store.get().playing && stopAt !== null) { engine.pause(); stopAt = null; } engine.seekTo(Math.max(0, l.start - 0.8)); stopAt = Math.max(l.end, ...D.dubsOf(store.get().clips, l.line.id).map((c) => Math.min(T.clipEnd(c), l.end + 1.2))) + 0.4; engine.play(); },
    convert: () => { const l = now(); const d = l && D.dubsOf(store.get().clips, l.line.id)[0]; const takes = l ? l.line.takes || [] : []; const id = d ? d.dub.take : (takes[takes.length - 1] || {}).id; if (id) convert(l.line.id, id); },
    file: async () => { const l = now(); const p = await window.zaudeAI.pickAudioFile(); if (!l || !p || !p.path) return; const id = `own_${Date.now().toString(36)}`; store.set({ cast: [...cast(), { id, name: p.name.replace(/\.[^.]+$/, ''), voice: p.path }] }); patch(l.line.id, { voice: id }, 'Voice chosen'); },
    from: () => { const l = now(); const t = l && D.toSource(l.clip, store.get().playhead); if (l && t < l.line.out - 0.2) patch(l.line.id, { in: t }, 'Start of the line'); },
    to: () => { const l = now(); const t = l && D.toSource(l.clip, store.get().playhead); if (l && t > l.line.in + 0.2) patch(l.line.id, { out: t }, 'End of the line'); },
    unline: () => { const l = now(); if (l) actions.commitClips(D.removeLine(store.get().clips, l.line.id), 'Line removed (Ctrl+Z brings it back)'); },
    tighten: () => { const c = shotNow(); const n = c && D.tighten(store.get().clips, c.id); if (n) actions.commitClips(n, 'Waiting time cut'); else say('There is no waiting time to cut in this shot.'); },
    other: () => { const c = shotNow(); if (c && c.other) actions.commitClips(D.swapPicture(store.get().clips, c), 'Other version of the shot'); }, // compare old and new
    lips: openLips, lipsoff: closeLips, lipsgo: moveLips, lipslook: () => { const c = shotNow(); if (!c) return; engine.seekTo(c.start); stopAt = T.clipEnd(c) - 0.08; engine.play(); },
    slow: () => { $('.dub-slow').hidden = !$('.dub-slow').hidden; }, slowoff: () => { $('.dub-slow').hidden = true; },
    better: async () => {
      const b = $('.dub-better'); b.hidden = !b.hidden; if (b.hidden) return;
      const row = b.firstElementChild; row.innerHTML = '<button data-better="deno" title="Draws the shot again from its saved data, larger and finer">Finer and larger</button><button data-better="h3image" title="Every drawing of the shot is drawn again by H3 Image: the sharpest lines, but it takes longest. Best for quiet shots and close-ups">H3 Image, sharpest</button><button data-better="esrgan-2x" title="Only sharper and twice as large, the drawing stays">Sharper, fast</button>';
      const caps = await window.zaudeAI.upscaleCapabilities().catch(() => null); // asks tranklena, which can take a moment
      if (caps && caps.hasSeedVR2 && !row.querySelector('[data-better="seedvr2-1080p"]')) row.insertAdjacentHTML('beforeend', '<button data-better="seedvr2-1080p">1080p, slow</button>');
    },
  };
  function step(d) {
    const list = shown(); if (!list.length) return say('No more lines here.'); const l = now(); if (!l) return pick(list[0].line.id);
    const others = list.filter((x) => (d > 0 ? x.start > l.start || (x.start === l.start && lines.indexOf(x) > lines.indexOf(l)) : x.start < l.start || (x.start === l.start && lines.indexOf(x) < lines.indexOf(l))));
    const to = d > 0 ? others[0] : others[others.length - 1]; if (!to) return say(d > 0 ? 'That was the last line. "Convert voices" turns your recordings into the characters.' : 'This is the first line.');
    say(''); return pick(to.line.id);
  }
  // N: what is recorded is good, on to the next line
  function accept() { const l = now(); if (l && (l.line.takes || []).length && !l.line.ok) patch(l.line.id, { ok: true }, `Accepted: ${l.line.text}`); step(1); }

  root.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || b.disabled) return;
    if (b.dataset.line) { if (!rec) pick(b.dataset.line); } else if (b.dataset.better) better(b.dataset.better); else if (b.dataset.do && (!rec || b.dataset.do === 'record')) doing[b.dataset.do]?.();
  });
  root.addEventListener('change', (e) => {
    const l = now(); const n = e.target.dataset.f;
    if (e.target.name === 'dub-take' && l) { const [take, voice] = e.target.value.split('|'); use(l.line.id, take, voice || ''); }
    else if (n === 'who' || n === 'open') { listKey = ''; drawList(); }
    else if (n === 'keys' || n === 'phones' || n === 'auto') { try { localStorage.setItem(`zaude.dub.${n}`, e.target.checked ? '1' : '0'); } catch { /* full */ } }
    else if (n === 'speaker' && l) {
      const c = cast().find((x) => x.name === e.target.value);
      if (e.target.value === '+') { drawLine(); openCharacters(ctx, { ...people, add: true, done: (p) => patch(l.line.id, { speaker: p.name, who: p.id, voice: undefined }, `${p.name} says it`) }); } else patch(l.line.id, { speaker: e.target.value, who: c ? c.id : undefined, voice: undefined }, `${e.target.value} says it`);
    } else if (n === 'text' && l) patch(l.line.id, { text: e.target.value.trim() || '…' }, 'Words changed');
    else if (n === 'voice' && l) { const v = cast().find((c) => c.id === e.target.value); patch(l.line.id, v ? { voice: v.id } : { voice: '' }, 'Voice chosen'); }
    if (e.target.matches('select, input, [data-f="text"]')) e.target.blur(); // so that the keys work again at once
  });
  for (const n of ['keys', 'phones', 'auto']) { try { const v = localStorage.getItem(`zaude.dub.${n}`); if (v !== null) f(n).checked = v === '1'; } catch { /* default */ } }
  // The keys for recording one line after the other. main.js asks here first; true = the key is used up.
  const KEYS = { Space: record, KeyR: () => doing.play(), KeyN: accept, KeyB: () => step(-1) };
  ctx.dubKeys = (e) => {
    if (rec) {
      if (e.code === 'Escape') { cleanup(); say('Recording cancelled.'); return true; }
      if (e.code === 'Space' && !e.repeat) finish();
      return e.code in KEYS;
    }
    if (!root.isConnected || !root.offsetParent || !f('keys').checked || !now() || !(e.code in KEYS) || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('.modal:not([hidden])')) return false;
    if (e.target.closest?.('textarea, select, [contenteditable="true"], input:not([type="checkbox"]):not([type="radio"])')) return false;
    if (e.repeat) return true;
    if (busy) { if (e.code !== 'Space') afterSave = KEYS[e.code]; return true; } // the recording is being saved: do it right after
    KEYS[e.code](); return true;
  };

  function refresh(s) { if (s.clips !== lastClips) { lastClips = s.clips; lines = D.linesOf(s.clips); if (current && !now()) current = null; } }
  function update(s) { refresh(s); drawList(); drawLine(); drawShot(); }
  function updateTime(s) {
    // stops by itself behind the line, but never while somebody is still speaking
    if (rec && rec.end && ((s.playhead >= rec.end && (rec.level || 0) < 0.05) || s.playhead >= rec.end + 8)) finish();
    if (rec && rec.playing) document.getElementById('record-countdown').classList.toggle('dub-now', s.playhead >= rec.speak - 0.08);
    if (stopAt !== null && s.playhead >= stopAt) { stopAt = null; engine.pause(); }
    drawShot();
  }
  return { el: root, update, updateTime };
}
