// Image Gen panel — Krea 2 (Turbo / Raw) on the tranklena RTX 3090 via electron/krea2_cli.py.
// Simple by default (prompt, shape, look, Generate); everything else lives under "More options".

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function el(html) {
  const wrap = document.createElement('div');
  wrap.innerHTML = html.trim();
  return wrap.firstElementChild;
}

export const IMAGEGEN_STYLES = [
  ['darkbrush', 'Ink wash'], ['dotmatrix', 'Stippling'], ['kidsdrawing', 'Kids drawing'], ['neondrip', 'Neon drip'],
  ['rainywindow', 'Rainy window'], ['retroanime', 'Retro anime'], ['softwatercolor', 'Watercolor'],
  ['sunsetblur', 'Sunset blur'], ['vintagetarot', 'Vintage tarot'],
];
const SHAPES = [['1:1', 'Square'], ['16:9', 'Wide 16:9'], ['9:16', 'Tall 9:16'], ['3:2', 'Photo 3:2'], ['2:3', 'Portrait 2:3'], ['4:5', 'Social 4:5'], ['21:9', 'Cinema 21:9']];
const QUALITY = [['', 'Standard (1024 short side)'], ['2.25', 'High (~2.25 MP)'], ['4', 'Max (~4 MP, 2048²)'], ['1', 'Draft (1 MP)']];

// Pure helper (unit-tested): panel form state -> generate options for window.zaudeKrea2.generate.
export function imageGenOptions(f) {
  const o = { prompt: String(f.prompt || '').trim(), model: f.model || 'turbo', aspect: f.aspect || '1:1' };
  if (f.mp) o.megapixels = Number(f.mp);
  if (f.styles && f.styles.length) o.styles = f.styles.map((name) => ({ name, strength: Number(f.styleStrength) || 1 }));
  if (f.count && Number(f.count) > 1) o.count = Number(f.count);
  if (f.enhance) o.enhance = true;
  if (f.think) o.think = true;
  if (f.seed !== '' && f.seed !== null && f.seed !== undefined && Number.isFinite(Number(f.seed))) o.seed = Number(f.seed);
  for (const k of ['steps', 'cfg', 'mu']) if (f[k] !== '' && f[k] !== undefined && f[k] !== null && Number.isFinite(Number(f[k]))) o[k] = Number(f[k]);
  if (f.sampler) o.sampler = f.sampler;
  if (f.scheduler) o.scheduler = f.scheduler;
  if (f.negative) o.negative = f.negative;
  if (f.initImage) { o.initImage = f.initImage; o.denoise = Number(f.denoise) || 0.6; }
  if (f.styleRefs && f.styleRefs.length && !f.initImage) { o.styleRefs = f.styleRefs.slice(0, 3); o.refStrength = Number(f.refStrength) || 1; }
  if (f.upscale) o.upscale = f.upscale;
  if (f.noLease) o.noLease = true;
  return o;
}

export function imageGenPanel({ store, actions }) {
  const api = typeof window !== 'undefined' ? window.zaudeKrea2 : null;
  const aiApi = typeof window !== 'undefined' ? window.zaudeAI : null;
  const root = el('<div class="panel imagegen-panel"></div>');
  const f = {
    prompt: '', model: 'turbo', aspect: '1:1', mp: '', styles: [], styleStrength: 1, count: 1, enhance: false, think: false,
    seed: '', steps: '', cfg: '', mu: '', sampler: '', scheduler: '', negative: '', initImage: null, initUrl: null, denoise: 0.6,
    styleRefs: [], refUrls: [], refStrength: 1, upscale: '', noLease: false,
  };
  let busy = false, status = '', results = [], history = [], info = null, more = false, enhancedText = '';

  function addToBin(item) {
    const s = store.get();
    if (!(s.media || []).some((m) => m.path === item.path)) {
      store.set({ media: [...(s.media || []), { path: item.path, name: item.name, kind: 'image', duration: 5, hasVideo: true, hasAudio: false }] });
      if (actions.scheduleSave) actions.scheduleSave();
    }
  }

  function thumb(item, meta = '') {
    return `<figure class="ig-thumb">
      ${item.url ? `<img src="${esc(item.url)}" alt="${esc(item.name)}">` : `<div class="ig-missing">${esc(item.name)}</div>`}
      <figcaption>
        <span class="muted" title="${esc(item.path)}">${esc(meta || item.name)}</span>
        <span class="ig-actions">
          <button type="button" data-ig="timeline" data-path="${esc(item.path)}" data-name="${esc(item.name)}" title="Add to Bin and place at the playhead">＋ Timeline</button>
          <button type="button" data-ig="bin" data-path="${esc(item.path)}" data-name="${esc(item.name)}" title="Add to the Media Bin">Bin</button>
          <button type="button" data-ig="asref" data-path="${esc(item.path)}" data-url="${esc(item.url || '')}" title="Use as style reference">Ref</button>
          <button type="button" data-ig="asinit" data-path="${esc(item.path)}" data-url="${esc(item.url || '')}" title="Use as starting image (img2img)">Init</button>
          <button type="button" data-ig="reveal" data-path="${esc(item.path)}" title="Show in folder">📂</button>
        </span>
      </figcaption>
    </figure>`;
  }

  function render() {
    const missing = info && info.models && Array.isArray(info.models.presets)
      ? info.models.presets.filter((p) => !p.installed).map((p) => p.model) : [];
    const upscalers = (info && info.models && info.models.upscalers) || [];
    root.innerHTML = `
      <div class="ig-body">
        <div class="ig-head">
          <strong>🎨 Image Gen</strong><span class="muted">Krea 2 · tranklena RTX 3090</span>
          <button type="button" class="ig-small" data-ig="doctor" title="Check connection, models and GPU">Check</button>
        </div>
        ${!api ? '<p class="muted">Image generation needs the desktop app.</p>' : ''}
        <textarea data-f="prompt" rows="4" placeholder="Describe the image… (long, detailed prompts work best)">${esc(f.prompt)}</textarea>
        <div class="ig-row">
          <label>Shape <select data-f="aspect">${SHAPES.map(([v, l]) => `<option value="${v}"${f.aspect === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
          <label>Quality <select data-f="mp">${QUALITY.map(([v, l]) => `<option value="${v}"${String(f.mp) === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
          <label>Images <input type="number" data-f="count" min="1" max="16" value="${esc(f.count)}" style="width:4.2em"></label>
        </div>
        <div class="ig-styles" role="group" aria-label="Style">
          ${IMAGEGEN_STYLES.map(([id, label]) => `<button type="button" class="ig-chip${f.styles.includes(id) ? ' on' : ''}" data-style="${id}">${label}</button>`).join('')}
        </div>
        <label class="ig-check"><input type="checkbox" data-f="enhance"${f.enhance ? ' checked' : ''}> ✨ Enhance my prompt first <span class="muted">(Krea's prompt writer, +~10 s)</span></label>
        <div class="ig-row">
          <button type="button" class="ai" data-ig="generate" ${busy || !api ? 'disabled' : ''}>${busy ? 'Generating…' : 'Generate'}</button>
          ${busy ? '<button type="button" data-ig="cancel">Cancel</button>' : ''}
          <button type="button" class="ig-small" data-ig="enhanceonly" ${busy || !api ? 'disabled' : ''} title="Rewrite the prompt with the enhancer without generating">✨ Rewrite prompt</button>
          <button type="button" class="ig-small" data-ig="more">${more ? 'Fewer options' : 'More options'}</button>
        </div>
        ${status ? `<div class="ig-status muted">${esc(status)}</div>` : ''}
        ${missing.length ? `<div class="ig-warn">Not installed on tranklena yet: ${esc(missing.join(', '))}</div>` : ''}
        ${more ? `
        <section class="ig-more">
          <div class="ig-row">
            <label>Model <select data-f="model">
              <option value="turbo"${f.model === 'turbo' ? ' selected' : ''}>Turbo — fast, best quality</option>
              <option value="raw"${f.model === 'raw' ? ' selected' : ''}>Raw — base model, 52 steps</option>
              <option value="raw-turbo"${f.model === 'raw-turbo' ? ' selected' : ''}>Raw + Turbo LoRA — 8 steps</option>
            </select></label>
            <label>Seed <input type="number" data-f="seed" min="0" placeholder="random" value="${esc(f.seed)}" style="width:9em"></label>
          </div>
          <div class="ig-row">
            <label>Style strength <input type="number" data-f="styleStrength" step="0.05" min="0" max="2" value="${esc(f.styleStrength)}" style="width:4.5em"></label>
            <label class="ig-check"><input type="checkbox" data-f="think"${f.think ? ' checked' : ''}> Enhancer thinks first (slower)</label>
          </div>
          <div class="ig-row">
            <label>Steps <input type="number" data-f="steps" min="1" max="150" placeholder="auto" value="${esc(f.steps)}" style="width:4.5em"></label>
            <label>CFG <input type="number" data-f="cfg" step="0.1" min="0" max="20" placeholder="auto" value="${esc(f.cfg)}" style="width:4.5em"></label>
            <label>Shift μ <input type="number" data-f="mu" step="0.05" min="0" max="5" placeholder="auto" value="${esc(f.mu)}" style="width:4.5em"></label>
          </div>
          <div class="ig-row">
            <label>Sampler <input data-f="sampler" placeholder="euler" value="${esc(f.sampler)}" style="width:8em"></label>
            <label>Scheduler <input data-f="scheduler" placeholder="simple" value="${esc(f.scheduler)}" style="width:8em"></label>
            <label>Upscale <select data-f="upscale"><option value="">off</option>${upscalers.map((u) => `<option value="${esc(u)}"${f.upscale === u ? ' selected' : ''}>${esc(u)}</option>`).join('')}</select></label>
          </div>
          <label class="ig-full">Avoid (negative prompt, Raw only) <input data-f="negative" value="${esc(f.negative)}" placeholder="blurry, low quality"></label>
          <div class="ig-imgs">
            <div>
              <div class="ig-label">Starting image (img2img)</div>
              ${f.initImage ? `<img src="${esc(f.initUrl || '')}" alt="init"><button type="button" class="ig-small" data-ig="clearinit">Remove</button>
                <label>Change amount <input type="number" data-f="denoise" step="0.05" min="0.05" max="1" value="${esc(f.denoise)}" style="width:4.5em"></label>`
                : '<button type="button" class="ig-small" data-ig="pickinit">Choose…</button>'}
            </div>
            <div>
              <div class="ig-label">Style references (up to 3)</div>
              <div class="ig-refs">${f.refUrls.map((u, i) => `<span><img src="${esc(u || '')}" alt="ref ${i + 1}"><button type="button" class="ig-small" data-ig="rmref" data-i="${i}">×</button></span>`).join('')}</div>
              ${f.styleRefs.length < 3 ? '<button type="button" class="ig-small" data-ig="pickref">Add…</button>' : ''}
              ${f.styleRefs.length ? `<label>Ref strength <input type="number" data-f="refStrength" step="0.05" min="0" max="2" value="${esc(f.refStrength)}" style="width:4.5em"></label>` : ''}
            </div>
          </div>
          <label class="ig-check"><input type="checkbox" data-f="noLease"${f.noLease ? ' checked' : ''}> Skip GPU lease (faster, but ignores other jobs' reservations)</label>
        </section>` : ''}
        ${enhancedText ? `<div class="ig-enhanced"><div class="ig-label">Enhanced prompt</div><p>${esc(enhancedText)}</p><button type="button" class="ig-small" data-ig="useenhanced">Use as prompt</button></div>` : ''}
        ${results.length ? `<div class="ig-label">Latest</div><div class="ig-grid">${results.map((r) => thumb(r.item, `seed ${r.seed} · ${r.seconds}s`)).join('')}</div>` : ''}
        <details class="ig-history" ${history.length ? '' : 'hidden'}><summary>History (${history.length})</summary>
          <div class="ig-grid">${history.map((h) => thumb(h.item, h.prompt)).join('')}</div>
        </details>
      </div>`;
  }

  function readField(t) {
    const k = t.dataset.f;
    if (!k) return;
    f[k] = t.type === 'checkbox' ? t.checked : t.value;
  }
  root.addEventListener('input', (e) => readField(e.target));
  root.addEventListener('change', (e) => { readField(e.target); if (e.target.dataset.f === 'model' || e.target.dataset.f === 'enhance') render(); });

  async function loadHistory() {
    if (!api) return;
    const res = await api.history(30).catch(() => null);
    if (!res || !res.ok) return;
    history = [];
    for (const h of res.history.slice().reverse()) {
      for (const r of h.results || []) for (const item of r.items || []) history.push({ item, prompt: String(h.params.prompt || '').slice(0, 60) });
    }
    render();
  }

  root.addEventListener('click', async (e) => {
    const chip = e.target.closest('[data-style]');
    if (chip) {
      const id = chip.dataset.style;
      f.styles = f.styles.includes(id) ? f.styles.filter((x) => x !== id) : [...f.styles, id];
      return render();
    }
    const b = e.target.closest('[data-ig]');
    if (!b) return;
    const act = b.dataset.ig;
    if (act === 'more') { more = !more; return render(); }
    if (act === 'timeline' || act === 'bin') {
      addToBin({ path: b.dataset.path, name: b.dataset.name });
      if (act === 'timeline') actions.addBinItem(b.dataset.path);
      status = act === 'timeline' ? `Placed ${b.dataset.name} at the playhead.` : `Added ${b.dataset.name} to the Bin.`;
      return render();
    }
    if (act === 'reveal') return aiApi && aiApi.reveal && aiApi.reveal(b.dataset.path);
    if (act === 'asref' && f.styleRefs.length < 3) { more = true; f.initImage = null; f.styleRefs.push(b.dataset.path); f.refUrls.push(b.dataset.url); return render(); }
    if (act === 'asinit') { more = true; f.styleRefs = []; f.refUrls = []; f.initImage = b.dataset.path; f.initUrl = b.dataset.url; return render(); }
    if (act === 'clearinit') { f.initImage = null; f.initUrl = null; return render(); }
    if (act === 'rmref') { const i = Number(b.dataset.i); f.styleRefs.splice(i, 1); f.refUrls.splice(i, 1); return render(); }
    if (act === 'pickinit' || act === 'pickref') {
      const r = await api.pickImage();
      if (!r || !r.ok) return;
      if (act === 'pickinit') { f.styleRefs = []; f.refUrls = []; f.initImage = r.path; f.initUrl = r.url; } else { f.initImage = null; f.styleRefs.push(r.path); f.refUrls.push(r.url); }
      return render();
    }
    if (act === 'useenhanced') { f.prompt = enhancedText; enhancedText = ''; return render(); }
    if (act === 'cancel') { await api.cancel(); status = 'Cancelling…'; return render(); }
    if (act === 'doctor') {
      status = 'Checking tranklena…'; render();
      const r = await api.doctor();
      status = r && Array.isArray(r.checks) ? r.checks.map((c) => `${c.ok ? '✓' : '✗'} ${c.check}: ${c.detail}`).join(' · ') : (r && r.error) || 'Check failed';
      return render();
    }
    if (act === 'enhanceonly') {
      if (!f.prompt.trim()) { status = 'Write a prompt first.'; return render(); }
      busy = true; status = 'Rewriting prompt on tranklena…'; render();
      const r = await api.enhance({ prompt: f.prompt, think: f.think, noLease: f.noLease });
      busy = false;
      if (r && r.ok) { enhancedText = r.enhanced; status = `Prompt rewritten in ${r.seconds}s.`; } else status = (r && r.error) || 'Enhance failed';
      return render();
    }
    if (act === 'generate') {
      const opts = imageGenOptions(f);
      if (!opts.prompt) { status = 'Write a prompt first.'; return render(); }
      busy = true; status = 'Starting…'; render();
      const r = await api.generate(opts);
      busy = false;
      if (r && r.ok) {
        results = [];
        for (const res of r.results || []) {
          for (const file of res.files || []) {
            const item = (r.items || []).find((x) => x.path === file) || { path: file, name: file.split(/[\\/]/).pop() };
            results.push({ item, seed: res.seed, seconds: res.seconds });
            addToBin(item);
          }
        }
        status = `Done — ${results.length} image${results.length === 1 ? '' : 's'} in ${r.total_seconds}s, added to the Bin.${(r.warnings || []).length ? ' ⚠ ' + r.warnings.join('; ') : ''}`;
        loadHistory();
      } else {
        status = (r && r.error) || 'Generation failed';
      }
      return render();
    }
  });

  let offProgress = null;
  if (api && api.onProgress) {
    offProgress = api.onProgress((p) => {
      if (!busy || !p || !p.message) return;
      status = p.message;
      const s = root.querySelector('.ig-status');
      if (s) s.textContent = status; else render();
    });
  }
  if (api) {
    api.info().then((i) => { info = i; render(); }).catch(() => {});
    loadHistory();
  }
  render();
  return { el: root, update() {}, destroy() { if (offProgress) offProgress(); } };
}
