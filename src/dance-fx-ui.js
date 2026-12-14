import * as T from './timeline.js';

const $ = (id) => document.getElementById(id);

const RECIPES = {
  cat: {
    mode: 'object',
    prompt: 'Preserve the exact dancer, face, outfit, body proportions, choreography, camera framing, and original timing. Add one playful cat in the background near the floor. The cat enters from the side on the first strong musical hit, pauses, and reacts to the next beat. Keep it behind the dancer and clear of the feet. Match the room lighting and contact shadows. Do not change the dancer or the music.',
  },
  crows: {
    mode: 'object',
    prompt: 'Preserve the exact dancer, face, outfit, body proportions, choreography, camera framing, and original timing. On the strongest beat, a small group of crows crosses the far background behind the dancer, then exits. Keep the dancer fully visible throughout. Match shadows, depth, and motion blur. Do not change the dancer or the music.',
  },
  petals: {
    mode: 'object',
    prompt: 'Preserve the exact dancer, face, outfit, body proportions, choreography, camera framing, and original timing. A brief burst of dark red rose petals appears behind the dancer on a hand gesture and drifts away before the next phrase. Keep the face and body clear. Match light, depth, and motion blur. Do not change the dancer or the music.',
  },
  club: {
    mode: 'background',
    prompt: 'Preserve the exact dancer, face, outfit, body proportions, choreography, camera framing, and original timing. Replace only the background with a warm retro dance club: amber practical lights, subtle disco reflections, and a clean floor plane. Keep the dancer full body and the feet visible, with matching contact shadows. No extra people and no changes to the music.',
  },
};

export function initDanceFx({ store, actions, engine }) {
  const dialog = $('dance-fx-dialog');
  if (!dialog) return;
  const status = $('dance-fx-status');

  function selectedVideo() {
    const s = store.get();
    const selected = (s.selectedIds || []).map((id) => T.findClip(s.clips, id)).find((clip) => clip?.kind === 'video' && clip.path)
      || T.findClip(s.clips, s.selected);
    if (selected?.kind === 'video' && selected.path) return selected;
    return T.clipAt(s.clips.filter((clip) => clip.kind === 'video' && clip.path), s.playhead)
      || s.clips.find((clip) => clip.kind === 'video' && clip.path) || null;
  }

  function refresh() {
    const clip = selectedVideo();
    $('dance-fx-video').textContent = clip ? `Video: ${clip.name}` : 'Select a dance video clip on the timeline.';
    const list = clip?.danceFx || [];
    const flashes = list.filter((effect) => effect.kind === 'flash').length;
    const punches = list.filter((effect) => effect.kind === 'punch').length;
    $('dance-fx-count').textContent = clip ? `${flashes} color flashes · ${punches} punch zooms on this clip` : '';
  }

  function add(kind) {
    const clip = selectedVideo();
    if (!clip) return (status.textContent = 'Select a video clip first.');
    const scope = $('dance-fx-scope').value;
    if (scope !== 'hit' && !store.get().beats?.enabled) {
      status.textContent = 'Detect beats from the music track first, or choose One hit at playhead.';
      return;
    }
    const added = actions.addDanceEffect({
      videoId: clip.id, kind, scope,
      strength: Number($('dance-fx-strength').value) / 100,
      color: $('dance-fx-color').value,
    });
    refresh();
    status.textContent = added
      ? `${added} ${kind === 'flash' ? 'color flash' : 'punch zoom'} hit${added === 1 ? '' : 's'} added. Scrub or play to preview; they will appear in the export.`
      : 'Move the playhead inside the selected clip, or detect beats that fall inside it.';
  }

  $('dance-fx-open')?.addEventListener('click', () => { refresh(); dialog.hidden = false; });
  $('dance-fx-close')?.addEventListener('click', () => { dialog.hidden = true; });
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.hidden = true; });
  $('dance-fx-strength')?.addEventListener('input', (event) => { $('dance-fx-strength-label').textContent = `${event.target.value}%`; });
  $('dance-fx-flash')?.addEventListener('click', () => add('flash'));
  $('dance-fx-punch')?.addEventListener('click', () => add('punch'));
  $('dance-fx-clear')?.addEventListener('click', () => {
    const clip = selectedVideo();
    if (!clip) return (status.textContent = 'Select a video clip first.');
    actions.clearDanceEffects(clip.id);
    refresh();
    status.textContent = 'Dance effects cleared from this clip.';
  });

  dialog.querySelectorAll('[data-dance-ai]').forEach((button) => button.addEventListener('click', async () => {
    const recipe = RECIPES[button.dataset.danceAi];
    const clip = selectedVideo();
    if (!recipe || !clip) return (status.textContent = 'Select a video clip first.');
    if (!window.__zaudeOpenStylize) return (status.textContent = 'AI Stylize is not ready yet. Open AI Studio once and try again.');
    const speed = Number(clip.speed) || 1;
    const sourceStart = Number(clip.srcIn) || 0;
    const sourceEnd = Math.min(Number(clip.srcDur) || sourceStart + clip.dur * speed, sourceStart + clip.dur * speed);
    const desired = sourceStart + Math.max(0, Math.min(clip.dur, store.get().playhead - clip.start)) * speed;
    const start = Math.max(sourceStart, Math.min(desired, sourceEnd - 0.6));
    const end = Math.min(sourceEnd, start + 5);
    if (end - start < 0.5) return (status.textContent = 'The selected video section is too short for Stylize.');
    button.disabled = true;
    try {
      const url = await engine.getMediaUrl(clip.path);
      await window.__zaudeOpenStylize({ clipId: clip.id, name: clip.name, path: clip.path, url,
        srcDur: Number(clip.srcDur) || sourceEnd, start, end });
      document.querySelector(`#ai-stylize-pills [data-stylize-act="${recipe.mode}"]`)?.click();
      const field = $('t2v-form')?.elements?.objectPrompt;
      if (field) { field.value = recipe.prompt; field.dispatchEvent(new Event('input', { bubbles: true })); }
      dialog.hidden = true;
    } catch (error) { status.textContent = `Could not open AI Stylize: ${error.message || error}`; }
    finally { button.disabled = false; }
  }));
  store.subscribe(() => { if (!dialog.hidden) refresh(); });
}
