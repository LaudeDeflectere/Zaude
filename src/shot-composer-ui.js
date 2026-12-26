// Inline Shot Composer UI — single cohesive composition + varied sequence planner.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function initShotComposerUi() {
  const api = window.zaudeComposition;
  const form = $('t2v-form');
  const panel = $('sc-panel');
  const openBtn = $('ai-shot-compose-btn');
  if (!api || !form || !panel || !openBtn) return;

  let compositions = [];
  let lastResult = null;
  let lastPlan = [];

  function selectedRefmods() {
    const refs = [];
    document.querySelectorAll('#ai-refmod-grid .refmod-tile.selected .refmod-name').forEach((el) => {
      const t = el.textContent.trim();
      if (t) refs.push(t);
    });
    return refs;
  }

  function setStatus(text, isErr = false) {
    const el = $('sc-status');
    if (!el) return;
    el.textContent = text || '';
    el.style.color = isErr ? '#f87171' : '';
  }

  function sceneFromFields() {
    return {
      location: $('sc-location').value.trim(),
      timeOfDay: $('sc-time').value.trim(),
      weather: $('sc-weather').value.trim(),
      props: $('sc-props').value.trim(),
      lighting: $('sc-lighting').value.trim(),
      practical: $('sc-practical').value.trim(),
      palette: $('sc-palette').value.trim(),
    };
  }

  function baseInput() {
    const refs = selectedRefmods();
    const duration = Math.max(1, Number($('sc-duration').value) || 2);
    return {
      style: $('sc-style').value || 'preferred_anime',
      mode: refs.length ? 'refmod' : 'text-render',
      subjects: refs,
      duration,
      scene: sceneFromFields(),
    };
  }

  async function loadCatalog() {
    try {
      const res = await api.list();
      if (!res || !res.ok) return;
      compositions = Array.isArray(res.compositions) ? res.compositions : [];
      $('sc-composition').innerHTML = '<option value="">✨ Auto (pick from action/mood)</option>' + compositions.map((c) =>
        `<option value="${esc(c.id)}">${esc(c.name)} · ${esc(c.lens)} · ${esc(c.minSubjects || 1)}–${esc(c.maxSubjects)} cast</option>`
      ).join('');
      $('sc-style').innerHTML = (res.styles || []).map((st) =>
        `<option value="${esc(st.id)}">${esc(st.label || st.id)}</option>`
      ).join('');
    } catch { /* ignore */ }
  }
  loadCatalog();

  function syncDuration() {
    const formSec = Number(form.elements.seconds && form.elements.seconds.value);
    if (formSec > 0) $('sc-duration').value = String(Math.min(60, Math.round(formSec)));
  }

  function showResult(res) {
    lastResult = res;
    const box = $('sc-result');
    const meta = $('sc-result-meta');
    const out = $('sc-result-prompt');
    if (!res || !res.ok) {
      box.hidden = false;
      $('sc-use-btn').hidden = true;
      $('sc-remember-btn').hidden = true;
      meta.textContent = `Composition failed: ${(res && (res.error || (res.validation && res.validation.errors && res.validation.errors.join(' ')))) || 'unknown error'}`;
      meta.style.color = '#f87171';
      out.value = (res && res.prompt) || '';
      setStatus('Composition needs fixes', true);
      return;
    }
    box.hidden = false;
    $('sc-use-btn').hidden = false;
    $('sc-remember-btn').hidden = false;
    const validation = res.validation || { ok: true, errors: [], warnings: [] };
    meta.style.color = validation.warnings && validation.warnings.length ? '#fbbf24' : '';
    meta.textContent = `${res.compositionName} · ${res.lens} · ${res.styleAnchorId} · ${res.prompt.length} chars · validation ${validation.ok ? 'OK' : 'FAILED'}${validation.warnings && validation.warnings.length ? ' · ' + validation.warnings.join(' ') : ''}`;
    out.value = res.prompt;
    setStatus('Composed — review and apply');
  }

  function applyPrompt(text) {
    const ta = form.elements.prompt;
    if (!ta || !text) return;
    ta.value = text;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.focus();
  }

  function composerInput() {
    const action = $('sc-action').value.trim();
    if (!action) {
      setStatus('Describe what happens in the Action / physical beat first.', true);
      return null;
    }
    const input = { ...baseInput(), action };
    const cid = $('sc-composition').value;
    if (cid) input.compositionId = cid;
    return input;
  }

  openBtn.addEventListener('click', () => {
    const opening = panel.hidden;
    panel.hidden = !opening;
    if (opening) {
      syncDuration();
      const cur = String((form.elements.prompt && form.elements.prompt.value) || '').trim();
      if ($('sc-action') && !$('sc-action').value.trim() && cur && !cur.startsWith('[STYLE LOCK]')) {
        $('sc-action').value = cur;
      }
      setStatus('Pick a composition (or Auto) and click Compose Prompt');
    }
  });
  $('sc-close').addEventListener('click', () => { panel.hidden = true; });
  $('sc-mode').addEventListener('change', () => {
    const seq = $('sc-mode').value === 'sequence';
    $('sc-single').hidden = seq;
    $('sc-sequence').hidden = !seq;
    setStatus(seq ? 'Write one action per line and plan the sequence' : 'Ready');
  });
  $('sc-clear-btn').addEventListener('click', () => {
    ['sc-action', 'sc-location', 'sc-time', 'sc-weather', 'sc-props', 'sc-lighting', 'sc-practical', 'sc-palette'].forEach((id) => { $(id).value = ''; });
    lastResult = null;
    $('sc-result').hidden = true;
    $('sc-use-btn').hidden = true;
    $('sc-remember-btn').hidden = true;
    setStatus('Cleared');
  });
  $('sc-seq-clear-btn').addEventListener('click', () => {
    $('sc-seq-actions').value = '';
    lastPlan = [];
    $('sc-seq-results').innerHTML = '';
    setStatus('Cleared sequence lines');
  });

  $('sc-compose-btn').addEventListener('click', async () => {
    const input = composerInput();
    if (!input) return;
    setStatus('Composing…');
    try {
      const res = await api.compose(input);
      showResult(res);
    } catch (e) {
      showResult({ ok: false, error: e.message || String(e) });
    }
  });

  $('sc-use-btn').addEventListener('click', () => {
    if (!lastResult || !lastResult.ok) return;
    applyPrompt(lastResult.prompt);
    setStatus(`Applied "${lastResult.compositionName}" to the shot prompt`);
  });

  $('sc-remember-btn').addEventListener('click', async () => {
    if (!lastResult || !lastResult.ok) return;
    applyPrompt(lastResult.prompt);
    setStatus('Saving composition to Prompt DB & memory rules…');
    try {
      const res = await api.remember({
        compositionId: lastResult.compositionId,
        title: `Composition — ${lastResult.compositionName}`,
        originalDraft: lastResult.originalDraft || '',
        prompt: lastResult.prompt,
        notes: 'Composed in Zaude Shot Composer UI.',
        rating: 5,
        tags: lastResult.tags || [],
        mode: lastResult.metadata && lastResult.metadata.subjects && lastResult.metadata.subjects.length && selectedRefmods().length ? 'refmod' : 'text-render',
      });
      if (res && res.ok) setStatus(`Applied & remembered (${res.example && res.example.id ? res.example.id : 'saved'})`);
      else setStatus((res && res.error) || 'Could not save to memory', true);
    } catch (e) {
      setStatus(e.message || String(e), true);
    }
  });

  function renderPlan(plan) {
    const box = $('sc-seq-results');
    if (!plan || !plan.ok) {
      box.innerHTML = `<div class="muted" style="color:#f87171">${esc((plan && plan.error) || 'Plan failed')}</div>`;
      return;
    }
    lastPlan = plan.shots || [];
    box.innerHTML = lastPlan.map((s, idx) => `
      <div class="pa-rule-card" style="gap:4px">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          <strong>${idx + 1}. ${esc(s.compositionName || s.compositionId)}</strong>
          <span class="muted" style="font-size:10px">${esc(s.lens || '')} · ${esc(s.prompt ? s.prompt.length : 0)} chars</span>
          <span style="margin-left:auto;display:flex;gap:4px">
            <button type="button" class="pdb-use" data-sc-plan-use="${idx}">Use</button>
            <button type="button" class="pdb-use" data-sc-plan-remember="${idx}">Use &amp; Remember</button>
          </span>
        </div>
        <div style="color:#cbd5e1;font-size:10.5px;line-height:1.35">${esc(s.originalDraft || '')}</div>
        ${s.validation && s.validation.ok === false ? `<div style="color:#f87171;font-size:10.5px">${esc(s.validation.errors.join(' '))}</div>` : ''}
      </div>
    `).join('');
    setStatus(`Planned ${lastPlan.length} varied shot(s) — click Use on any shot`);
  }

  $('sc-plan-btn').addEventListener('click', async () => {
    const lines = $('sc-seq-actions').value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    if (!lines.length) {
      setStatus('Write at least one action line to plan a sequence.', true);
      return;
    }
    const base = baseInput();
    setStatus(`Planning ${lines.length} shot(s)…`);
    try {
      const plan = await api.plan({ ...base, shots: lines.map((action) => ({ action })) });
      renderPlan(plan);
    } catch (e) {
      renderPlan({ ok: false, error: e.message || String(e) });
    }
  });

  $('sc-seq-results').addEventListener('click', async (e) => {
    const useBtn = e.target.closest('[data-sc-plan-use], [data-sc-plan-remember]');
    if (!useBtn) return;
    const idx = Number(useBtn.dataset.scPlanUse ?? useBtn.dataset.scPlanRemember);
    const shot = lastPlan[idx];
    if (!shot || !shot.ok) return;
    applyPrompt(shot.prompt);
    if (useBtn.dataset.scPlanRemember != null) {
      try {
        const res = await api.remember({
          compositionId: shot.compositionId,
          title: `Composition — ${shot.compositionName}`,
          originalDraft: shot.originalDraft || '',
          prompt: shot.prompt,
          notes: 'Composed in Zaude Shot Composer Sequence Planner.',
          rating: 5,
          tags: shot.tags || [],
          mode: baseInput().mode,
        });
        setStatus(res && res.ok ? `Applied shot ${idx + 1} & remembered` : 'Applied, but could not save to memory');
      } catch { setStatus(`Applied shot ${idx + 1} (save failed)`); }
    } else {
      setStatus(`Applied sequence shot ${idx + 1} to the prompt`);
    }
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initShotComposerUi);
else initShotComposerUi();
