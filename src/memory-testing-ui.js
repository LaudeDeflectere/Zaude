// UI controller for Zaude's 🧪 Test & Memory tab:
// - Progressive 3-stage testing runner (6f Framing -> 2s Motion -> Full)
// - Rotating AI Critics (Claude / Codex / OpenCode) with human 👍/👎 calibration & disable
// - Shazam-style Shot Fingerprints with 1-click 🔁 Remake
// - Growing Memory Rules manager (auto-synced to Help Page)
(function () {
  const api = window.zaudeAI;
  if (!api || !api.memoryList) return;

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let loadedShots = [];
  let cachedMem = null;

  async function refreshMemory() {
    const mem = await api.memoryList().catch(() => null);
    if (!mem || !mem.ok) return;
    cachedMem = mem;
    renderRules(mem.rules || []);
    renderAgents(mem.agents || {});
    renderFingerprints(mem.fingerprints || []);
  }

  function renderRules(rules) {
    const el = $('tm-rules-list');
    const cnt = $('tm-rules-count');
    if (cnt) cnt.textContent = `(${rules.filter((r) => r.active !== false).length} active / ${rules.length} total)`;
    if (!el) return;
    if (!rules.length) {
      el.innerHTML = `<div class="muted" style="font-size:11px;padding:6px">No learned rules yet. Run a progressive test to automatically distill rules from real renders!</div>`;
      return;
    }
    el.innerHTML = rules.slice().reverse().map((r) => `
      <div class="tm-item ${r.active === false ? 'off' : ''}">
        <div class="tm-item-top">
          <span class="tm-tag">${esc(r.category)}</span>
          <span class="muted" style="font-size:10px">verified ${r.verifiedCount || 1}× · by ${esc(r.learnedByAgent)}</span>
          <span style="margin-left:auto;display:flex;gap:4px">
            <button type="button" class="ai-mini-btn" data-tm-toggle-rule="${esc(r.id)}" data-tm-active="${r.active === false ? '1' : '0'}">${r.active === false ? 'Enable' : 'Mute'}</button>
            <button type="button" class="ai-mini-btn" data-tm-del-rule="${esc(r.id)}">✕</button>
          </span>
        </div>
        <div class="tm-item-body">${esc(r.fix)}</div>
      </div>`).join('');
  }

  function renderAgents(agentsObj) {
    const el = $('tm-agents-list');
    if (!el) return;
    const ids = ['claude', 'codex', 'opencode'];
    el.innerHTML = ids.map((id) => {
      const a = agentsObj[id] || { agentId: id, totalScored: 0, avgOverall: 0, humanAgreements: 0, humanDisagreements: 0, reliabilityPct: null, disabled: false };
      const rel = a.reliabilityPct != null ? `${a.reliabilityPct}% agree` : 'uncalibrated';
      return `
        <div class="tm-item ${a.disabled ? 'off' : ''}">
          <div class="tm-item-top">
            <strong>🤖 ${esc(id)}</strong>
            <span class="muted" style="font-size:10.5px">${a.totalScored} scored · avg ${a.avgOverall || '—'}/10 · ${rel}</span>
            <button type="button" class="ai-mini-btn" style="margin-left:auto" data-tm-disable-agent="${esc(id)}" data-tm-next="${a.disabled ? '0' : '1'}">${a.disabled ? 'Re-enable' : 'Disable'}</button>
          </div>
        </div>`;
    }).join('');
  }

  function renderFingerprints(fps) {
    const el = $('tm-fp-list');
    const cnt = $('tm-fp-count');
    if (cnt) cnt.textContent = `(${fps.length} saved · compact ~1.5 KB recipes, no heavy videos)`;
    if (!el) return;
    if (!fps.length) {
      el.innerHTML = `<div class="muted" style="font-size:11px;padding:6px">No shot fingerprints yet. Each tested shot saves a Shazam-style fingerprint here.</div>`;
      return;
    }
    el.innerHTML = fps.slice(0, 40).map((fp) => {
      const lastScore = (fp.scores && fp.scores[fp.scores.length - 1]) || null;
      const agentTag = lastScore ? `Scored by ${lastScore.agentId}: ${lastScore.overall}/10` : 'Unscored';
      return `
        <div class="tm-item">
          <div class="tm-item-top">
            <strong>Shot ${fp.shotNumber || '?'} · ${esc((fp.summary || '').slice(0, 48))}</strong>
            <span class="tm-tag">${esc(fp.fingerprintId)}</span>
            ${fp.visualHash ? `<span class="muted" style="font-size:10px">dHash:${esc(fp.visualHash.slice(0, 8))}</span>` : ''}
            <span class="muted" style="font-size:10px">${esc(agentTag)}</span>
            <span style="margin-left:auto;display:flex;gap:4px">
              ${lastScore ? `<button type="button" class="ai-mini-btn" data-tm-vote="${esc(lastScore.agentId)}" data-tm-agree="1" title="Agree with ${esc(lastScore.agentId)}'s score">👍</button><button type="button" class="ai-mini-btn" data-tm-vote="${esc(lastScore.agentId)}" data-tm-agree="0" title="Disagree with ${esc(lastScore.agentId)}'s score">👎</button>` : ''}
              <button type="button" class="ai-btn-purple" style="font-size:10px;padding:2px 7px" data-tm-remake="${esc(fp.fingerprintId)}">🔁 Remake</button>
            </span>
          </div>
          <div class="tm-item-body muted" style="font-size:10.5px">seed=${fp.recipe && fp.recipe.seed} · ${fp.recipe && fp.recipe.resolution}p · ${fp.recipe && fp.recipe.fps}fps · ${fp.recipe && fp.recipe.seconds}s</div>
        </div>`;
    }).join('');
  }

  function appendFeed(html) {
    const feed = $('tm-live-feed');
    if (!feed) return;
    const row = document.createElement('div');
    row.className = 'tm-feed-row';
    row.innerHTML = html;
    feed.prepend(row);
  }

  if (api.onTestingEvent) {
    api.onTestingEvent((ev) => {
      if (!ev) return;
      const st = $('tm-status');
      if (ev.type === 'shot_start') {
        if (st) st.textContent = `Testing Shot ${ev.shotNumber}/${ev.total}: ${ev.summary} (seed ${ev.seed}, ${ev.injectedRules} memory rules injected)`;
      } else if (ev.type === 'stage_start') {
        if (st) st.textContent = `Shot ${ev.shotNumber} · ${ev.label} (attempt ${ev.attempt}, critic: ${ev.agentId})…`;
      } else if (ev.type === 'critic_scored') {
        appendFeed(`
          <div style="display:flex;gap:8px;align-items:center">
            ${ev.sheetUrl ? `<img src="${esc(ev.sheetUrl)}" style="width:120px;height:42px;object-fit:cover;border-radius:4px">` : ''}
            <div>
              <b>Shot ${ev.shotNumber} [${esc(ev.stage)} #${ev.attempt}]</b> · Critic: <b>${esc(ev.agentId)}</b> → <b>${ev.overall}/10</b> (${esc(ev.verdict)})
              ${ev.issues && ev.issues.length ? `<div class="muted" style="font-size:10.5px">${esc(ev.issues.join(' · '))}</div>` : ''}
            </div>
          </div>`);
      } else if (ev.type === 'rule_learned' && ev.rule) {
        appendFeed(`🧠 <b>New Rule Learned (${esc(ev.rule.category)}):</b> ${esc(ev.rule.fix)}`);
        refreshMemory();
      } else if (ev.type === 'shot_complete') {
        refreshMemory();
      } else if (ev.type === 'batch_complete') {
        if (st) st.textContent = `✅ Testing batch finished: ${ev.completed}/${ev.total} shots fingerprinted & memory updated!`;
        if ($('tm-run-btn')) $('tm-run-btn').disabled = false;
        if ($('tm-cancel-btn')) $('tm-cancel-btn').hidden = true;
        refreshMemory();
      }
    });
  }

  document.addEventListener('click', async (e) => {
    if (e.target.closest('#ai-mode-tabs button[data-ai-mode="testing"]') || e.target.closest('#tm-refresh-mem')) {
      refreshMemory();
      return;
    }
    if (e.target.closest('#tm-load-salabin')) {
      const res = await api.testingLoadSalabin();
      const st = $('tm-status');
      if (res && res.ok && res.parsed && res.parsed.shots) {
        loadedShots = res.parsed.shots;
        if (st) st.textContent = `📖 Loaded Salabin Story (${loadedShots.length} shots, ${res.parsed.cast.length} RefMods mapped). Ready to run progressive test!`;
      } else if (st) {
        st.textContent = `Could not load Salabin script: ${(res && res.error) || 'unknown error'}`;
      }
      return;
    }
    if (e.target.closest('#tm-run-btn')) {
      if (!loadedShots.length) {
        const res = await api.testingLoadSalabin();
        if (res && res.ok && res.parsed && res.parsed.shots) loadedShots = res.parsed.shots;
      }
      if (!loadedShots.length) return;
      $('tm-run-btn').disabled = true;
      $('tm-cancel-btn').hidden = false;
      const form = $('t2v-form');
      await api.testingRun({
        shots: loadedShots,
        criticMode: ($('tm-critic-mode') && $('tm-critic-mode').value) || 'rotate',
        passThreshold: Number(($('tm-threshold') && $('tm-threshold').value) || 7.5),
        maxRetries: Number(($('tm-retries') && $('tm-retries').value) ?? 2),
        enableStage1: Boolean($('tm-stage1') && $('tm-stage1').checked),
        enableStage2: Boolean($('tm-stage2') && $('tm-stage2').checked),
        mannimmateDir: form && form.elements.mannimmateDir ? form.elements.mannimmateDir.value.trim() : '',
      });
      return;
    }
    if (e.target.closest('#tm-cancel-btn')) {
      await api.testingCancel();
      $('tm-run-btn').disabled = false;
      $('tm-cancel-btn').hidden = true;
      if ($('tm-status')) $('tm-status').textContent = '⏹ Testing batch stopped.';
      return;
    }
    const tog = e.target.closest('[data-tm-toggle-rule]');
    if (tog) {
      await api.memoryToggleRule({ ruleId: tog.dataset.tmToggleRule, active: tog.dataset.tmActive === '1' });
      refreshMemory();
      return;
    }
    const del = e.target.closest('[data-tm-del-rule]');
    if (del) {
      await api.memoryDeleteRule({ ruleId: del.dataset.tmDelRule });
      refreshMemory();
      return;
    }
    const dis = e.target.closest('[data-tm-disable-agent]');
    if (dis) {
      await api.memorySetAgentDisabled({ agentId: dis.dataset.tmDisableAgent, disabled: dis.dataset.tmNext === '1' });
      refreshMemory();
      return;
    }
    const vote = e.target.closest('[data-tm-vote]');
    if (vote) {
      await api.memoryVoteAgent({ agentId: vote.dataset.tmVote, agree: vote.dataset.tmAgree === '1' });
      refreshMemory();
      return;
    }
    const remake = e.target.closest('[data-tm-remake]');
    if (remake && cachedMem && cachedMem.fingerprints) {
      const fp = cachedMem.fingerprints.find((x) => x.fingerprintId === remake.dataset.tmRemake);
      if (!fp) return;
      const res = await api.memoryRemake({ fingerprint: fp });
      if (res && res.ok && res.request) {
        const form = $('t2v-form');
        if (form) {
          if (form.elements.prompt) form.elements.prompt.value = res.request.prompt || '';
          if (form.elements.seed && res.request.seed != null) form.elements.seed.value = String(res.request.seed);
          if (form.elements.seconds) form.elements.seconds.value = String(res.request.seconds || 5);
          if (form.elements.resolution) form.elements.resolution.value = String(res.request.resolution || 640);
          if (form.elements.fps) form.elements.fps.value = String(res.request.fps || 24);
        }
        const tabBtn = document.querySelector('#ai-mode-tabs button[data-ai-mode="refmod"]');
        if (tabBtn) tabBtn.click();
      }
    }
  });
})();
