// Qwen3 Character Voice card in the Audio studio: one line input, mirrored below as clickable
// words you paint with emotion colours. Painted lines use Qwen3 VoiceDesign with the character's
// voice description + delivery directions; unpainted lines use the exact cloned cast voice.
import * as E from './voice-emotion.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function initQwenVoice({ actions }) {
  const card = $('qv-card');
  const api = window.zaudeAI || null;
  if (!card || !api || !api.qwenSpeak) return;

  const input = $('qv-text');
  const mirror = $('qv-mirror');
  const panel = $('qv-emotion-panel');
  const toggle = $('qv-emotion-toggle');
  const brushes = $('qv-brushes');
  const status = $('qv-status');
  const genBtn = $('qv-generate');
  const takesList = $('qv-takes-list');
  let words = [];
  let colors = {};
  let brush = E.EMOTIONS[0].id;
  let castLoaded = false;
  let player = null;

  brushes.innerHTML = E.EMOTIONS.map((e) => `
    <button type="button" class="qv-brush" role="radio" data-emotion="${e.id}" style="--qv:${e.color}" title="${esc(e.direction)}">
      <span class="qv-dot"></span>${esc(e.label)}
    </button>`).join('');

  const painted = () => Object.keys(colors).length > 0;
  const emotionOn = () => toggle.getAttribute('aria-pressed') === 'true';

  function renderBrushes() {
    brushes.querySelectorAll('.qv-brush').forEach((b) => {
      const on = b.dataset.emotion === brush;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    });
  }

  function renderMirror() {
    mirror.innerHTML = words.length
      ? words.map((w) => {
        const e = E.emotionById(colors[w.index]);
        return `<button type="button" class="qv-word${e ? ' painted' : ''}" data-i="${w.index}"${e ? ` style="--qv:${e.color}" title="${esc(e.label)}"` : ''}>${esc(w.text)}</button>`;
      }).join('')
      : '<span class="muted">Your line appears here.</span>';
    const d = E.buildDelivery(words, colors);
    $('qv-direction').textContent = d || 'Pick an emotion, then click words below. Click a painted word again to clear it.';
    genBtn.textContent = emotionOn() && painted() ? '🎭 Generate with Emotions' : '🎙️ Generate & Add to Timeline';
  }

  function syncFromInput() {
    const next = E.tokenizeWords(input.value);
    colors = E.remapColors(words, next, colors);
    words = next;
    renderMirror();
  }

  async function loadCast() {
    if (castLoaded) return;
    const sel = $('qv-character');
    const res = await api.qwenCast();
    if (!res || !res.ok || !res.characters) {
      sel.innerHTML = '<option value="">Voice server offline</option>';
      status.textContent = (res && res.error) || 'Voice server unreachable.';
      return;
    }
    castLoaded = true;
    sel.innerHTML = Object.entries(res.characters)
      .map(([id, c]) => `<option value="${esc(id)}" title="${esc(c.instruct)}">${esc(c.name)}</option>`).join('');
    status.textContent = '';
  }

  function renderTakes(res) {
    takesList.innerHTML = res.takes.map((t, i) => `
      <div class="qv-take${t.best ? ' best' : ''}">
        <button type="button" data-play="${i}" title="Play">▶</button>
        <span class="qv-take-name">Take ${i + 1}${t.best ? ' · added' : ''} · ${t.dur.toFixed(2)}s</span>
        <span class="qv-take-asr ${t.exact ? 'ok' : 'warn'}" title="What Whisper heard">${t.exact ? '✓' : '≠'} ${esc(t.asr)}</span>
        ${t.best ? '' : `<button type="button" data-add="${i}">Add</button>`}
      </div>`).join('');
    takesList._takes = res.takes;
  }

  toggle.addEventListener('click', () => {
    const on = !emotionOn();
    toggle.setAttribute('aria-pressed', String(on));
    toggle.classList.toggle('on', on);
    panel.hidden = !on;
    renderMirror();
  });

  brushes.addEventListener('click', (e) => {
    const b = e.target.closest('.qv-brush');
    if (!b) return;
    brush = b.dataset.emotion;
    renderBrushes();
  });

  mirror.addEventListener('click', (e) => {
    const w = e.target.closest('.qv-word');
    if (!w) return;
    const i = Number(w.dataset.i);
    if (colors[i] === brush) delete colors[i];
    else colors[i] = brush;
    renderMirror();
  });

  input.addEventListener('input', syncFromInput);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') genBtn.click(); });

  takesList.addEventListener('click', (e) => {
    const takes = takesList._takes || [];
    const p = e.target.closest('[data-play]');
    const a = e.target.closest('[data-add]');
    if (p) {
      const t = takes[Number(p.dataset.play)];
      if (player) player.pause();
      player = new Audio(t.url);
      player.play().catch(() => {});
    } else if (a) {
      const t = takes[Number(a.dataset.add)];
      actions.insertAudioClip({ path: t.local, url: t.url, name: t.name, dur: t.dur });
      a.remove();
    }
  });

  genBtn.addEventListener('click', async () => {
    const character = $('qv-character').value;
    const text = input.value.trim();
    if (!character || !text) {
      status.textContent = !character ? 'Voice server offline or no character picked.' : 'Type a line first.';
      return;
    }
    const mode = emotionOn() && painted() ? 'emotion' : 'clone';
    const delivery = mode === 'emotion' ? E.buildDelivery(words, colors) : '';
    genBtn.disabled = true;
    status.textContent = mode === 'emotion' ? 'Directing the performance on Tranklena…' : 'Speaking in the cast voice on Tranklena…';
    try {
      const res = await api.qwenSpeak({ character, text, mode, delivery, takes: Number($('qv-takes').value) || 3, seed: Math.floor(Math.random() * 1e6) });
      if (!res || !res.ok) {
        status.textContent = `Error: ${(res && res.error) || 'generation failed'}`;
        return;
      }
      const best = res.takes.find((t) => t.best) || res.takes[0];
      actions.insertAudioClip({ path: best.local, url: best.url, name: best.name, dur: best.dur });
      renderTakes(res);
      status.textContent = `✓ ${res.name}: added best take (${res.seconds}s on GPU)${best.exact ? '' : ' — words not exact, check the takes'}`;
    } catch (err) {
      status.textContent = `Error: ${err.message || err}`;
    } finally {
      genBtn.disabled = false;
    }
  });

  $('audio-portal-open')?.addEventListener('click', () => { loadCast(); });
  renderBrushes();
  renderMirror();
}
