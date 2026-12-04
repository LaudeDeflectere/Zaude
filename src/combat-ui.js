// Combat & Combat Memory UI controller for Zaude AI Studio.
// Manages clickable Combat Method presets, multi-LoRA toggle pills, Sampler/Scheduler
// controls, the Atomic Move Library, 30s Reference Video Move Discovery Lab, and
// live Auto-Audit / Export-Learning feeds.
(() => {
  const api = window.zaudeCombat || null;
  const $ = (id) => document.getElementById(id);

  let memory = null;
  let activeMethodId = '';
  let activePrefix = '';
  let activeMoveId = '';
  let activeLoras = new Map(); // file -> strength

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function setFormValue(selector, val) {
    const el = document.querySelector(selector);
    if (!el || val == null) return;
    if (el.tagName === 'SELECT') {
      const exists = Array.from(el.options).some((o) => o.value === String(val));
      if (!exists && String(val)) {
        const opt = document.createElement('option');
        opt.value = String(val);
        opt.textContent = String(val).split(/[\\/]/).pop();
        el.appendChild(opt);
      }
    }
    el.value = String(val);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function updateSummary() {
    const el = $('combat-active-summary');
    if (!el) return;
    const sampler = ($('combat-sampler') && $('combat-sampler').value) || '';
    const scheduler = ($('combat-scheduler') && $('combat-scheduler').value) || '';
    if (!activeMethodId && activeLoras.size === 0 && !sampler && !scheduler) {
      el.textContent = 'Standard mode (click a Combat Method or toggle LoRAs above for multi-LoRA MiniMax H3).';
      return;
    }
    const loraList = Array.from(activeLoras.entries())
      .map(([f, w]) => `${f.split(/[\\/]/).pop().replace(/\.safetensors$/i, '')}@${w}`)
      .join(' + ');
    const parts = [];
    if (activeMethodId) parts.push(`Method: ${activeMethodId}`);
    if (sampler || scheduler) parts.push(`Sampler: ${sampler || 'res_multistep'}/${scheduler || 'beta57'}`);
    if (loraList) parts.push(`LoRAs: ${loraList}`);
    if (activePrefix) parts.push(`Prefix: "${activePrefix}"`);
    el.textContent = `🥊 Multi-LoRA H3 Active — ${parts.join(' · ')}`;
  }

  function renderMethodButtons() {
    const box = $('combat-method-btns');
    if (!box || !memory) return;
    box.innerHTML = '';
    for (const m of memory.methods || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `combat-method-btn${activeMethodId === m.id ? ' on' : ''}`;
      btn.title = `${m.description}\nModel: ${m.model}\nSteps: ${m.steps} | ${m.sampler}/${m.scheduler}`;
      btn.innerHTML = `${esc(m.label)} <span class="combat-badge">${esc(m.badge || `${m.steps}s`)}</span>`;
      btn.addEventListener('click', () => applyMethod(m));
      box.appendChild(btn);
    }
  }

  function renderLoraPills() {
    const box = $('combat-lora-pills');
    if (!box || !memory) return;
    box.innerHTML = '';
    for (const l of memory.loras || []) {
      const on = activeLoras.has(l.file);
      const strength = on ? activeLoras.get(l.file) : l.defaultStrength;
      const wrap = document.createElement('span');
      wrap.className = `combat-lora-pill${on ? ' on' : ''}`;
      wrap.title = `${l.role}${l.trigger ? `\nTrigger: ${l.trigger}` : ''}`;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'combat-lora-toggle';
      btn.textContent = l.label;
      btn.addEventListener('click', () => {
        if (activeLoras.has(l.file)) activeLoras.delete(l.file);
        else activeLoras.set(l.file, Number(l.defaultStrength) || 0.6);
        renderLoraPills();
        updateSummary();
      });

      const inp = document.createElement('input');
      inp.type = 'number';
      inp.className = 'combat-lora-str';
      inp.min = '0.05';
      inp.max = '1.5';
      inp.step = '0.05';
      inp.value = String(strength);
      inp.addEventListener('change', () => {
        const v = Math.max(0.05, Math.min(1.5, Number(inp.value) || l.defaultStrength));
        inp.value = String(v);
        activeLoras.set(l.file, v);
        renderLoraPills();
        updateSummary();
      });

      wrap.appendChild(btn);
      wrap.appendChild(inp);
      box.appendChild(wrap);
    }
  }

  function applyMethod(m) {
    activeMethodId = m.id;
    activePrefix = m.promptPrefix || '';
    activeLoras = new Map();
    for (const l of m.loras || []) {
      activeLoras.set(l.name, Number(l.strength));
    }
    setFormValue('#ai-model-select', m.model);
    setFormValue('#t2v-form input[name="steps"]', m.steps);
    setFormValue('#combat-sampler', m.sampler || 'res_multistep');
    setFormValue('#combat-scheduler', m.scheduler || 'beta57');
    renderMethodButtons();
    renderLoraPills();
    updateSummary();
  }

  function clearMethod() {
    activeMethodId = '';
    activePrefix = '';
    activeMoveId = '';
    activeLoras.clear();
    if ($('combat-sampler')) $('combat-sampler').value = '';
    if ($('combat-scheduler')) $('combat-scheduler').value = '';
    renderMethodButtons();
    renderLoraPills();
    updateSummary();
  }

  function insertMoveIntoPrompt(mv) {
    activeMoveId = mv.id;
    const ta = document.querySelector('#t2v-form textarea[name="prompt"]');
    if (ta) {
      const cur = ta.value.trim();
      const snippet = mv.promptTemplate || mv.description || mv.name;
      ta.value = cur ? `${cur}\n${snippet}` : snippet;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (mv.bestMethodId && memory) {
      const m = (memory.methods || []).find((x) => x.id === mv.bestMethodId);
      if (m) applyMethod(m);
    }
    // Switch to RefMod tab so user can immediately edit & generate
    const refTab = document.querySelector('#ai-mode-tabs button[data-ai-mode="refmod"]');
    if (refTab) refTab.click();
  }

  function renderMoves() {
    const list = $('cm-moves-list');
    const countEl = $('cm-moves-count');
    if (!list || !memory) return;
    const q = (($('cm-move-search') && $('cm-move-search').value) || '').trim().toLowerCase();
    const cat = ($('cm-move-cat') && $('cm-move-cat').value) || '';
    const filtered = (memory.moves || []).filter((mv) => {
      if (cat && mv.category !== cat) return false;
      if (!q) return true;
      return `${mv.name} ${mv.description} ${mv.promptTemplate} ${mv.category}`.toLowerCase().includes(q);
    });
    if (countEl) countEl.textContent = `(${filtered.length} moves)`;
    list.innerHTML = '';
    if (!filtered.length) {
      list.innerHTML = '<div class="muted" style="padding:8px">No matching moves yet. Analyze a 30s reference clip above to add one!</div>';
      return;
    }
    for (const mv of filtered) {
      const card = document.createElement('div');
      card.className = 'combat-card';
      const angles = (mv.anglesTested || []).map((a) => `<span class="combat-tag">${esc(a)}</span>`).join('');
      const dirs = (mv.directionsTested || []).map((d) => `<span class="combat-tag dir">${esc(d)}</span>`).join('');
      card.innerHTML = `
        <div class="combat-card-head">
          <strong>${esc(mv.name)}</strong>
          <span class="combat-badge">${esc(mv.category)}</span>
          <span class="muted" style="font-size:11px;margin-left:auto">✓${mv.verifiedCount || 0} · 🏆${mv.exportedCount || 0}</span>
        </div>
        <div class="muted" style="font-size:11.5px;margin:3px 0">${esc(mv.description)}</div>
        <div style="font-size:11px;margin:3px 0"><b>Hit-Feedback:</b> ${esc(mv.hitFeedback || '—')}</div>
        <div style="font-size:11px;margin:3px 0"><b>States:</b> ${esc(mv.entryState)} → ${esc(mv.exitState)} ${angles} ${dirs}</div>
        <div class="combat-card-actions">
          <button type="button" class="cm-use-move">➕ Use in Prompt</button>
          <button type="button" class="danger danger-mini cm-del-move" title="Remove move">✕</button>
        </div>
      `;
      card.querySelector('.cm-use-move').addEventListener('click', () => insertMoveIntoPrompt(mv));
      card.querySelector('.cm-del-move').addEventListener('click', async () => {
        if (!api) return;
        const res = await api.deleteMove(mv.id);
        if (res && res.ok) { memory = res.memory; renderAll(); }
      });
      list.appendChild(card);
    }
  }

  function renderFeed() {
    const list = $('cm-feed-list');
    const countEl = $('cm-feed-count');
    if (!list || !memory) return;
    const wins = (memory.exportWins || []).map((w) => ({ kind: 'export', ts: w.timestamp, data: w }));
    const audits = (memory.auditLog || []).map((a) => ({ kind: 'audit', ts: a.timestamp, data: a }));
    const combined = [...wins, ...audits].sort((a, b) => String(b.ts).localeCompare(String(a.ts))).slice(0, 30);
    if (countEl) countEl.textContent = `(${wins.length} export wins · ${audits.length} audits)`;
    list.innerHTML = '';
    if (!combined.length) {
      list.innerHTML = '<div class="muted" style="padding:8px">No background audits or exported wins recorded yet. Generate or export a video and an available agent (Codex/Claude/Antigravity) will automatically analyze it here!</div>';
      return;
    }
    for (const item of combined) {
      const card = document.createElement('div');
      card.className = 'combat-card';
      if (item.kind === 'export') {
        const w = item.data;
        card.innerHTML = `
          <div class="combat-card-head">
            <strong>🏆 Exported Win</strong>
            <span class="combat-badge">${esc(w.agent || 'auto')}</span>
            <span class="muted" style="font-size:10.5px;margin-left:auto">${esc((w.timestamp || '').slice(0, 16).replace('T', ' '))}</span>
          </div>
          <div style="font-size:11.5px;margin:3px 0">${esc(w.agentAnalysis || '')}</div>
          ${w.learnedRule ? `<div class="muted" style="font-size:11px"><b>Rule:</b> ${esc(w.learnedRule)}</div>` : ''}
        `;
      } else {
        const a = item.data;
        const icon = a.verdict === 'pass' ? '✅' : (a.verdict === 'retry' ? '⚠️' : '❌');
        card.innerHTML = `
          <div class="combat-card-head">
            <strong>${icon} Audit ${a.score}/10</strong>
            <span class="combat-badge">${esc(a.agent || 'agent')}</span>
            <span class="muted" style="font-size:10.5px;margin-left:auto">Hit-Feedback: ${a.hitFeedbackScore || 0}/10</span>
          </div>
          <div style="font-size:11.5px;margin:3px 0">${esc(a.summary || '')}</div>
          ${a.learnedRule ? `<div class="muted" style="font-size:11px"><b>Memory Update:</b> ${esc(a.learnedRule)}</div>` : ''}
        `;
      }
      list.appendChild(card);
    }
  }

  function syncSettingsControls() {
    if (!memory || !memory.settings) return;
    if ($('cm-auto-audit')) $('cm-auto-audit').checked = Boolean(memory.settings.autoAudit);
    if ($('cm-learn-exports')) $('cm-learn-exports').checked = Boolean(memory.settings.learnFromExports);
    if ($('cm-agent-select')) $('cm-agent-select').value = memory.settings.preferredAgent || 'auto';
  }

  function renderAll() {
    renderMethodButtons();
    renderLoraPills();
    renderMoves();
    renderFeed();
    syncSettingsControls();
    updateSummary();
  }

  async function refresh() {
    if (!api) return;
    try {
      const res = await api.getMemory();
      if (res && res.ok) {
        memory = res.memory;
        renderAll();
      }
    } catch { /* ignore */ }
  }

  // Expose config hook for src/ai-ui.js collectRequest()
  window.__zaudeGetCombatConfig = () => {
    const sampler = ($('combat-sampler') && $('combat-sampler').value) || '';
    const scheduler = ($('combat-scheduler') && $('combat-scheduler').value) || '';
    const multiLoras = Array.from(activeLoras.entries()).map(([name, strength]) => ({ name, strength }));
    if (!activeMethodId && multiLoras.length === 0 && !sampler && !scheduler) return {};
    return {
      combatMethod: activeMethodId,
      multiLoras,
      promptPrefix: activePrefix,
      sampler: sampler || undefined,
      scheduler: scheduler || undefined,
      moveId: activeMoveId || undefined,
    };
  };

  function bindEvents() {
    if ($('combat-method-clear')) $('combat-method-clear').addEventListener('click', clearMethod);
    if ($('combat-sampler')) $('combat-sampler').addEventListener('change', updateSummary);
    if ($('combat-scheduler')) $('combat-scheduler').addEventListener('change', updateSummary);
    if ($('cm-refresh')) $('cm-refresh').addEventListener('click', refresh);
    if ($('cm-move-search')) $('cm-move-search').addEventListener('input', renderMoves);
    if ($('cm-move-cat')) $('cm-move-cat').addEventListener('change', renderMoves);

    const savePrefs = async () => {
      if (!api) return;
      const res = await api.saveSettings({
        autoAudit: Boolean($('cm-auto-audit') && $('cm-auto-audit').checked),
        learnFromExports: Boolean($('cm-learn-exports') && $('cm-learn-exports').checked),
        preferredAgent: ($('cm-agent-select') && $('cm-agent-select').value) || 'auto',
      });
      if (res && res.ok) memory = res.memory;
    };
    if ($('cm-auto-audit')) $('cm-auto-audit').addEventListener('change', savePrefs);
    if ($('cm-learn-exports')) $('cm-learn-exports').addEventListener('change', savePrefs);
    if ($('cm-agent-select')) $('cm-agent-select').addEventListener('change', savePrefs);

    if ($('cm-discover-pick')) {
      $('cm-discover-pick').addEventListener('click', async () => {
        if (!api) return;
        const r = await api.pickVideo();
        if (r && r.ok && r.path && $('cm-discover-path')) {
          $('cm-discover-path').value = r.path;
        }
      });
    }

    if ($('cm-discover-run')) {
      $('cm-discover-run').addEventListener('click', async () => {
        if (!api) return;
        const videoPath = ($('cm-discover-path') && $('cm-discover-path').value.trim()) || '';
        const statusEl = $('cm-discover-status');
        if (!videoPath) {
          if (statusEl) statusEl.textContent = 'Please pick a ~30s reference video first.';
          return;
        }
        const btn = $('cm-discover-run');
        btn.disabled = true;
        if (statusEl) statusEl.textContent = 'Running background agent analysis on reference video…';
        try {
          const res = await api.discoverMove({
            videoPath,
            targetName: ($('cm-discover-name') && $('cm-discover-name').value.trim()) || '',
            autoRenderAngles: Boolean($('cm-discover-render') && $('cm-discover-render').checked),
            methodId: activeMethodId || 'm2_denomix_8step_wushu',
          });
          if (res && res.ok) {
            if (statusEl) statusEl.textContent = `✅ Learned move "${res.move.name}" (${(res.angleVariants || []).length} angle templates saved to Combat Memory).`;
            await refresh();
          } else if (statusEl) {
            statusEl.textContent = `❌ ${(res && res.error) || 'Move discovery failed.'}`;
          }
        } catch (err) {
          if (statusEl) statusEl.textContent = `❌ ${err.message || err}`;
        } finally {
          btn.disabled = false;
        }
      });
    }

    if (api && api.onEvent) {
      api.onEvent((ev) => {
        if (!ev) return;
        if (ev.memory) {
          memory = ev.memory;
          renderAll();
        }
        const statusEl = $('cm-discover-status');
        if (ev.type === 'discover_progress' && statusEl) {
          statusEl.textContent = `⏳ ${ev.message}`;
        }
      });
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    refresh();
  });
})();
