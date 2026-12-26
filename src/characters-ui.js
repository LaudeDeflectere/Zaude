// The window "Characters & voices" of the open project: who speaks, with which voice, a test of the voice, and changing all recordings.
import * as D from './dub.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const newId = (name, cast) => { const base = String(name).toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'character'; let id = base; for (let n = 2; cast.some((c) => c.id === id); n += 1) id = `${base}_${n}`; return id; };

let box = null; let working = null; // working = { stop } while recordings are being changed
let sound = null; const tests = new Map();

async function hear(engine, path) {
  if (sound) { sound.pause(); if (sound.dataset.path === path) { sound = null; return; } }
  sound = new Audio(await engine.getMediaUrl(path)); sound.dataset.path = path; sound.onended = () => { sound = null; }; sound.play().catch(() => {});
}

const plan = async (store) => { const s = store.get(); return D.conversionPlan(s.clips, s.cast || [], await window.zaudeDub.voices(s.cast || [])); };

// Changes every new recording. A character without a voice opens the window and says so.
export async function convertAll(ctx, how) {
  const { store } = ctx;
  if (working) { working.stop = true; return; }
  const p = await plan(store);
  if (p.missing.length) { openCharacters(ctx, { ...how, missing: true }); return; }
  if (!p.jobs.length) { how.say(p.done ? 'All recordings already have the voices of their characters.' : 'There is no recording yet. Pick a line and press Space.'); return; }
  const me = working = { stop: false }; let ok = 0; let bad = ''; const news = (text, isBad) => { how.say(text, isBad); const el = box && box.querySelector('.ch-status'); if (el) el.textContent = text; };
  draw();
  for (const [i, job] of p.jobs.entries()) {
    if (me.stop) break;
    const s = store.get(); const who = (s.cast || []).find((c) => c.id === job.character);
    const line = D.linesOf(s.clips).map((l) => l.line).find((l) => l.id === job.line); const take = line && (line.takes || []).find((t) => t.id === job.take);
    if (!who || !take) continue;
    news(`Changing recording ${i + 1} of ${p.jobs.length}: ${who.name} …`);
    try {
      const res = await window.zaudeDub.convert({ source: take.raw, voice: who.voice, voiceName: who.id });
      if (!res.ok) { bad = res.error; if (!ok && i === 0) break; continue; }
      how.apply(job.line, job.take, who, res.path); ok += 1;
    } catch (e) { bad = e.message; }
  }
  working = null; const left = p.jobs.length - ok;
  news(left ? `${count(ok, 'recording')} changed, ${left} not${me.stop ? ' (stopped)' : bad ? `: ${bad}` : ''}. Press "Convert voices" to go on.` : `Done: ${count(ok, 'recording')} now ${ok === 1 ? 'has' : 'have'} the voice of the character.`, Boolean(left && !me.stop));
  draw();
}

let draw = () => {};

export function openCharacters(ctx, how) {
  const { store, engine } = ctx;
  if (box) box.remove();
  box = document.createElement('div'); box.className = 'modal ch-modal'; let note = ''; let adding = Boolean(how.add); let busy = '';
  document.body.append(box);
  const cast = () => store.get().cast || []; const folder = () => store.get().projectFolder || '';
  const save = (next) => { store.set({ cast: next }); ctx.actions.scheduleSave(); };
  const close = () => { if (sound) { sound.pause(); sound = null; } box.remove(); box = null; draw = () => {}; };

  draw = async () => {
    const p = await plan(store); if (!box) return;
    const known = cast().map((c) => ({ c, stats: p.people.find((x) => x.id === c.id) || { name: c.name, lines: 0, recorded: 0, open: 0, takes: [], ready: false } }));
    const strangers = p.people.filter((x) => !x.id); const ready = await window.zaudeDub.voices(cast()); if (!box) return;
    const row = (c, st) => {
      const has = Boolean(c && ready.includes(c.id)); const key = c ? c.id : `?${st.name}`; const test = tests.get(`${key}|${c && c.voice}`);
      return `<li class="${!has && st.open ? 'need' : ''}" data-who="${esc(key)}">
        <span class="ch-face" data-face="${esc((c && c.picture) || '')}" style="--h:${[...st.name].reduce((h, x) => (h * 31 + x.charCodeAt(0)) % 360, 7)}">${esc(st.name.slice(0, 1))}</span>
        <div class="ch-name">${c ? `<input type="text" value="${esc(c.name)}" aria-label="Name" data-f="name">` : `<b>${esc(st.name)}</b>`}<small>${count(st.lines, 'line')} · ${st.recorded} recorded${st.open ? ` · ${st.open} to change` : ''}</small></div>
        <div class="ch-voice">${has ? '<button data-a="hear" title="Hear the voice sample">▷ Voice</button>' : `<span class="ch-none">${st.open ? 'Needs a voice' : 'No voice yet'}</span>`}<button data-a="import" class="${!has && st.open ? 'primary' : ''}">${has ? 'Other voice…' : 'Import voice…'}</button></div>
        <div class="ch-test"><button data-a="test" ${has && st.recorded && !busy ? '' : 'disabled'} title="${st.recorded ? 'Changes one of your recordings, picked at random' : 'Record a line of this character first'}">${busy === key ? 'Testing …' : 'Test render'}</button>${test ? `<button data-a="me" title="Your recording">▷ Me</button><button data-a="as" class="on" title="The same recording in the new voice">▷ ${esc(st.name)}</button>` : ''}</div>
        ${c ? '<button data-a="drop" class="ch-drop" title="Take this character out of the project" aria-label="Remove">✕</button>' : '<span></span>'}</li>`;
    };
    box.innerHTML = `<div class="modal-card compact-card ch-card" role="dialog" aria-modal="true" aria-label="Characters and voices"><div class="modal-head"><h2>Characters &amp; voices</h2><button data-a="close" aria-label="Close">✕</button></div>
      <p class="muted">Only the characters of this project. A voice is about 15 seconds of clean speech.</p>
      ${how.missing && p.missing.length ? `<p class="ch-missing" role="alert">Please put in a voice for ${esc(p.missing.map((m) => m.name).join(', '))}.</p>` : ''}
      <ul class="ch-list">${known.map(({ c, stats }) => row(c, { ...stats, name: c.name })).join('')}${strangers.map((st) => row(null, st)).join('') || (known.length ? '' : '<li class="ch-empty">No characters yet. Add the first one, or take them from another project.</li>')}</ul>
      ${adding ? '<form class="ch-add"><input type="text" data-f="new" placeholder="Name of the character" aria-label="Name of the new character" required><button class="primary">Add</button></form>' : ''}
      <div class="ch-foot"><button data-a="add">＋ Character</button><button data-a="other">From another project…</button><span class="grow"></span><button data-a="go" class="primary" ${p.jobs.length || p.missing.length || working ? '' : 'disabled'}>${working ? 'Stop' : p.jobs.length ? `Convert ${count(p.jobs.length, 'recording')}` : 'Convert voices'}</button></div>
      <div class="ch-status" role="status">${esc(note)}</div></div>`;
    if (adding) box.querySelector('[data-f="new"]').focus();
    for (const el of box.querySelectorAll('[data-face]')) if (el.dataset.face) engine.getMediaUrl(el.dataset.face).then((url) => { if (url) { el.style.backgroundImage = `url("${url}")`; el.textContent = ''; } }).catch(() => {});
  };

  // The character of a row; somebody who only stands in the lines becomes a character of the project first.
  function person(key) {
    const c = cast().find((x) => x.id === key); if (c) return c;
    const name = key.replace(/^\?/, ''); const made = { id: newId(name, cast()), name, voice: '' }; save([...cast(), made]); return made;
  }
  const change = (id, patch) => save(cast().map((c) => (c.id === id ? { ...c, ...patch } : c)));

  const act = {
    close,
    add: () => { adding = true; draw(); },
    hear: (key) => hear(engine, person(key).voice),
    import: async (key) => {
      const res = await window.zaudeDub.importVoice({ id: key.replace(/^\?/, ''), folder: folder() }); if (res.cancelled) return;
      if (!res.ok) { note = res.error; draw(); return; }
      const c = person(key); change(c.id, { voice: res.path }); note = `${c.name} has a voice now (${res.seconds.toFixed(0)} s). ${res.note || 'Try it with "Test render".'}`; draw();
    },
    test: async (key) => {
      const c = person(key); const p = await plan(store); const st = p.people.find((x) => x.id === c.id); if (!st || !st.takes.length || busy) return;
      const take = st.takes[Math.floor(Math.random() * st.takes.length)]; busy = key; note = 'One of your recordings is being changed. The first time takes about half a minute, and one to two minutes while pictures are being drawn.'; draw();
      const res = await window.zaudeDub.convert({ source: take.raw, voice: c.voice, voiceName: c.id, test: true }).catch((e) => ({ ok: false, error: e.message }));
      busy = ''; if (res.ok) { tests.set(`${key}|${c.voice}`, { me: take.raw, as: res.path }); note = `Compare "Me" with "${c.name}". Not right? Choose another voice sample.`; } else note = res.error;
      await draw(); if (res.ok && box) hear(engine, res.path);
    },
    me: (key) => hear(engine, tests.get(`${key}|${person(key).voice}`).me),
    as: (key) => hear(engine, tests.get(`${key}|${person(key).voice}`).as),
    drop: (key) => { const c = person(key); save(cast().filter((x) => x.id !== c.id)); note = `${c.name} was taken out. The recordings and the voice file are still in the project folder.`; draw(); },
    other: async () => {
      const res = await window.zaudeDub.importCharacters({ folder: folder() }); if (res.cancelled) return;
      if (!res.ok) { note = res.error; draw(); return; }
      const fresh = res.cast.filter((c) => !cast().some((x) => x.name === c.name && x.voice)); const names = new Set(fresh.map((c) => c.name));
      save([...cast().filter((x) => !names.has(x.name)), ...fresh.map((c) => ({ ...c, id: (cast().find((x) => x.name === c.name) || {}).id || newId(c.id || c.name, cast()) }))]);
      note = `${count(fresh.length, 'character')} came from ${res.name}.`; draw();
    },
    go: () => convertAll(ctx, how),
  };
  box.addEventListener('click', (e) => {
    if (e.target === box) { close(); return; }
    const b = e.target.closest('[data-a]'); if (b && !b.disabled) act[b.dataset.a](b.closest('[data-who]')?.dataset.who);
  });
  box.addEventListener('submit', (e) => {
    e.preventDefault(); const name = box.querySelector('[data-f="new"]').value.trim(); if (!name) return;
    const old = cast().find((c) => c.name.toLowerCase() === name.toLowerCase()); const c = old || { id: newId(name, cast()), name, voice: '' }; if (!old) save([...cast(), c]);
    adding = false; note = `${c.name} belongs to the project now.`; if (how.done) how.done(c); draw();
  });
  box.addEventListener('change', (e) => { // a new name also stands in the lines
    if (e.target.dataset.f !== 'name') return; const c = person(e.target.closest('[data-who]').dataset.who); const name = e.target.value.trim(); if (!name || name === c.name) { draw(); return; }
    change(c.id, { name }); ctx.actions.commitClips(store.get().clips.map((x) => (x.lines ? { ...x, lines: x.lines.map((l) => (l.who === c.id || l.speaker === c.name ? { ...l, who: c.id, speaker: name } : l)) } : x)), `${c.name} is called ${name} now`); draw();
  });
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  draw();
}
