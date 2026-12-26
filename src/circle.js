// The round Claude button in the corner. Write or say what should change; Claude does it with Zaude's tools and tells when it is ready.
import * as T from './timeline.js';
import { findShot, running, watchShots } from './shot-tools.js';
import { openSelectedMicStream, MIC_STORAGE_KEY } from './voice-record-xva.js';
import { wavOf } from './dub-ui.js';

const TALK_MS = 5 * 60e3; // that long somebody can explain a situation in one go
const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const SPARK = '<svg viewBox="0 0 48 48" aria-hidden="true"><g stroke="currentColor" stroke-width="4" stroke-linecap="round">' + Array.from({ length: 11 }, (_, i) => { const a = (i / 11) * 2 * Math.PI - Math.PI / 2; const p = (r) => `${(24 + r * Math.cos(a)).toFixed(1)}" y`; const q = (r) => (24 + r * Math.sin(a)).toFixed(1); const far = i % 2 ? 15.5 : 18; return `<line x1="${p(4)}1="${q(4)}" x2="${p(far)}2="${q(far)}"/>`; }).join('') + '</g></svg>';
// what Claude does, in words for the user
const DOING = { shots: 'Reading the shots', look: 'Looking at the pictures', shot_recipe: 'Reading how the shot was made', redo_shot: 'Making the shot again', new_shot: 'Making a new shot', swap_shot: 'Changing old and new picture', better_shot: 'Improving the picture', cut: 'Cutting', set_line: 'Changing a line', undo: 'Undoing', project_notes: 'Notes of the project', get_state: 'Reading the timeline', read_agent_guide: 'Getting ready', acknowledge_agent_guide: 'Getting ready', move_clip: 'Moving a shot', delete_clips: 'Taking a shot out', seek: 'Going there', set_filters: 'Changing the colours', set_transition: 'Setting a transition' };

export function initCircle({ store, actions, engine }) {
  const api = window.zaudeCircle; if (!api) return;
  const root = document.createElement('div'); root.className = 'circle'; root.innerHTML = `
    <section class="circle-box" hidden role="dialog" aria-label="Talk to Claude">
      <header><b>Claude</b><span class="circle-where"></span><button data-c="new" title="Forget this conversation and start a new one">New</button><button data-c="close" aria-label="Close">✕</button></header>
      <div class="circle-log" aria-live="polite"></div>
      <form><textarea rows="2" aria-label="Your wish" placeholder="For example: From 4:00 to 4:20 the mother stays in her chair"></textarea>
        <div><button type="button" data-c="mic" title="Say it instead of writing. Press again when you are done; it is sent at once.">🎤 Talk</button><span></span><button type="button" data-c="stop" hidden>Stop</button><button class="primary">Send</button></div></form>
    </section>
    <button class="circle-mic" data-c="speak" title="Speak to Claude: press, explain what should change, press again" aria-label="Speak to Claude">🎤</button>
    <button class="circle-btn" data-c="open" title="Talk to Claude about your film" aria-label="Talk to Claude">${SPARK}<i hidden></i></button>`;
  document.body.append(root);
  const $ = (q) => root.querySelector(q); const box = $('.circle-box'); const log = $('.circle-log'); const input = $('textarea'); const badge = $('.circle-btn i');
  let busy = false; let mic = null; let hearing = false; let opening = false; let checks = 0; let folder; let waiting = [];
  const saved = () => store.get().circle || { log: [] };
  const keep = (entry) => { const c = saved(); store.set({ circle: { ...c, log: [...(c.log || []), entry].slice(-80) } }); if (store.get().projectFolder) actions.scheduleSave(); draw(); };

  function draw() {
    log.replaceChildren(...(saved().log || []).map((m) => { const p = document.createElement('p'); p.className = m.who; p.textContent = m.text; return p; }));
    if (!log.childElementCount) { const p = document.createElement('p'); p.className = 'hint'; p.textContent = 'Tell me what you want to change, with the minute or at the playhead. I know Zaude, your shots and their recipes.'; log.append(p); }
    if (busy) { const p = document.createElement('p'); p.className = 'busy'; p.textContent = `${busy} …`; log.append(p); }
    log.scrollTop = log.scrollHeight;
    $('[data-c="stop"]').hidden = !busy; $('form .primary').disabled = Boolean(busy); root.classList.toggle('working', Boolean(busy) || running() > 0);
    badge.hidden = !running(); badge.textContent = running() || '';
  }
  const place = () => { const s = store.get(); const c = findShot(s.clips, s.playhead); return { s, c }; };
  function where() { const { s, c } = place(); $('.circle-where').textContent = c ? `${clock(s.playhead)} · shot ${c.name}` : clock(s.playhead); }
  function about() {
    const { s, c } = place(); const picked = s.selected && T.findClip(s.clips, s.selected);
    return `Project "${s.projectName}"${s.projectFolder ? '' : ' (no folder open)'}. Playhead ${s.playhead.toFixed(2)} s (${clock(s.playhead)})${c ? `, shot ${c.name} (id ${c.id})` : ''}.${picked ? ` Selected: ${picked.name} (id ${picked.id}).` : ''} Film ${clock(T.projectEnd(s.clips))}. Characters: ${(s.cast || []).map((x) => x.name).join(', ') || 'none'}.`;
  }

  async function send(text, own = true) {
    if (!text.trim()) return; if (busy) { if (!own) waiting.push(text); return; }
    if (own) { checks = 0; keep({ who: 'me', text }); }
    busy = 'Thinking'; draw(); const c = saved();
    const recent = (c.log || []).slice(own ? -13 : -12, own ? -1 : undefined).map((m) => `${m.who === 'me' ? 'User' : 'You'}: ${m.text.slice(0, 500)}`).join('\n');
    const res = await api.say({ text, about: about(), folder: store.get().projectFolder, session: c.session, recent }).catch((e) => ({ ok: false, error: e.message }));
    if (!res.ok) { busy = false; keep({ who: 'bad', text: res.error }); }
  }

  api.onEvent((ev) => {
    if (ev.type === 'session' || ev.type === 'done') { const c = saved(); if (ev.session && c.session !== ev.session) store.set({ circle: { ...c, session: ev.session } }); }
    if (ev.type === 'text') keep({ who: 'claude', text: ev.text });
    if (ev.type === 'tool') { busy = DOING[ev.tool] || 'Working'; draw(); }
    if (ev.type === 'toolDone') { busy = busy && 'Thinking'; draw(); }
    if (ev.type === 'done') {
      busy = false; if (ev.stopped) keep({ who: 'hint', text: 'Stopped.' }); else if (!ev.ok) keep({ who: 'bad', text: /log ?in|auth|credential/i.test(ev.error) ? 'Claude is not signed in on this computer. Open a terminal, type "claude" and sign in once.' : `That did not work: ${ev.error}` }); else draw();
      if (waiting.length && !ev.stopped) send(waiting.splice(0).join('\n'), false); else waiting = [];
    }
  });
  watchShots((list) => { // all shots Claude began are ready: it looks at them once
    checks += 1; const good = list.filter((x) => x.ok); const lost = list.filter((x) => !x.ok);
    const text = `[Message from Zaude, not from the user] Ready: ${good.map((x) => `${x.name} (id ${x.clipId}, ${x.at})`).join(', ') || 'none'}.${lost.length ? ` Not made: ${lost.map((x) => `${x.name}: ${x.error}`).join('; ')}.` : ''} Look at every ready shot. ${checks < 2 ? 'If one clearly misses the wish, make it again one time with better words.' : 'Do not make any shot again now.'} Then tell the user the result in short words.`;
    if (checks > 2 || !good.length) keep({ who: lost.length ? 'bad' : 'hint', text: good.length ? 'The shots are ready.' : `The shot could not be made: ${lost[0].error}` }); else send(text, false);
  });

  // ---------- talking: press, explain, press again; the words go to Claude at once ----------
  function micLooks() {
    const s = mic ? Math.floor((Date.now() - mic.since) / 1000) : 0; const small = $('[data-c="speak"]'); const b = $('[data-c="mic"]');
    b.classList.toggle('on', Boolean(mic)); small.classList.toggle('on', Boolean(mic)); b.textContent = mic ? `⏹ Done, send · ${clock(s)}` : '🎤 Talk'; small.textContent = mic ? '⏹' : '🎤';
    small.setAttribute('aria-label', mic ? 'Done, send to Claude' : 'Speak to Claude');
  }
  function drop() { if (!mic) return; const m = mic; mic = null; clearInterval(m.tick); clearTimeout(m.end); m.stream.getTracks().forEach((t) => t.stop()); m.ctx.close(); micLooks(); }
  async function talk() {
    if (hearing || opening) return;
    if (mic) {
      const m = mic; mic = null; clearInterval(m.tick); clearTimeout(m.end); micLooks(); const n = m.chunks.reduce((a, x) => Math.max(a, x.at + x.x.length), 0);
      const from = m.chunks.length ? m.chunks[0].at : 0; m.stream.getTracks().forEach((t) => t.stop()); const rate = m.ctx.sampleRate; m.ctx.close(); if (n - from < rate / 2) return;
      hearing = true; input.placeholder = 'Understanding what you said …'; const res = await window.zaudeDub.transcribe({ bytes: wavOf(m.chunks, rate, from, n) }).catch((e) => ({ ok: false, error: e.message }));
      hearing = false; input.placeholder = 'What should change?';
      if (res.ok) { const words = `${input.value} ${res.text}`.trim(); if (busy) { input.value = words; keep({ who: 'hint', text: 'I am still working. Your words wait in the field; press Send when I am done.' }); } else { input.value = ''; send(words); } } else keep({ who: 'bad', text: `I could not understand it: ${res.error}` });
      return;
    }
    if (store.get().recordingMic) return;
    box.hidden = false; where(); draw(); opening = true;
    try {
      let id = ''; try { id = localStorage.getItem(MIC_STORAGE_KEY) || ''; } catch { /* default */ }
      const stream = await openSelectedMicStream(id); const ctx = new AudioContext(); await ctx.audioWorklet.addModule('src/mic-worklet.js'); const m = { stream, ctx, chunks: [], since: Date.now() };
      const tap = new AudioWorkletNode(ctx, 'mic-tap', { numberOfOutputs: 0 }); ctx.createMediaStreamSource(stream).connect(tap); tap.port.onmessage = ({ data }) => m.chunks.push(data);
      engine.pause(); window.zaudeDub.listen(); mic = m; micLooks(); m.tick = setInterval(micLooks, 1000); m.end = setTimeout(() => { if (mic === m) talk(); }, TALK_MS);
    } catch (e) { keep({ who: 'bad', text: `The microphone could not be opened: ${e.message}` }); } finally { opening = false; }
  }

  const act = {
    open: () => { box.hidden = !box.hidden; if (!box.hidden) { where(); draw(); input.focus(); } }, close: () => { drop(); box.hidden = true; }, stop: () => api.stop(), mic: talk, speak: talk,
    new: async () => { await api.forget(); busy = false; store.set({ circle: { log: [] } }); if (store.get().projectFolder) actions.scheduleSave(); draw(); },
  };
  // the circle can be dragged out of the way; its place is remembered
  const put = (r, b) => { root.style.right = `${Math.max(8, Math.min(innerWidth - 64, r))}px`; root.style.bottom = `${Math.max(8, Math.min(innerHeight - 64, b))}px`; box.classList.toggle('below', b > innerHeight / 2); box.classList.toggle('from-left', r > innerWidth / 2); };
  let spot = [18, 74]; try { spot = JSON.parse(localStorage.getItem('zaude.circle.place')) || spot; } catch { /* default */ } put(...spot); window.addEventListener('resize', () => put(...spot));
  let drag = null; let dragged = false; const button = $('.circle-btn');
  button.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, spot }; dragged = false; button.setPointerCapture(e.pointerId); });
  button.addEventListener('pointermove', (e) => { if (!drag) return; const dx = e.clientX - drag.x; const dy = e.clientY - drag.y; if (!dragged && Math.hypot(dx, dy) < 6) return; dragged = true; spot = [drag.spot[0] - dx, drag.spot[1] - dy]; put(...spot); });
  button.addEventListener('pointerup', () => { drag = null; if (dragged) { try { localStorage.setItem('zaude.circle.place', JSON.stringify(spot)); } catch { /* full */ } } });
  root.addEventListener('click', (e) => { if (dragged) { dragged = false; return; } const b = e.target.closest('[data-c]'); if (b) act[b.dataset.c](); });
  $('form').addEventListener('submit', (e) => { e.preventDefault(); const t = input.value; if (busy || !t.trim()) return; input.value = ''; send(t); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('form').requestSubmit(); } });
  root.addEventListener('keydown', (e) => { if (e.key === 'Escape') { drop(); box.hidden = true; } e.stopPropagation(); });
  store.subscribe((s) => { if (s.projectFolder !== folder) { folder = s.projectFolder; draw(); } });
  store.subscribeTime(() => { if (!box.hidden) where(); });
  draw();
}
