// Progressive Fast Testing Phase Runner for Zaude.
// Escalates each shot through fast gates on Tranklena RTX 3090 ($0 cloud):
//   Stage 1 (Framing): ~6 frames (1s @ 6fps · 360p · 4 steps)
//   Stage 2 (Motion):  2s @ 12fps · 480p · 4 steps (skipped for <=2s shots)
//   Stage 3 (Full):    Full target length (24fps · 640p · 6 steps)
// Rotates across enabled AI Critics (claude / codex / opencode), saves Shazam-style
// fingerprints + learned rules immediately after each shot so Shot N+1 benefits live.
const shotMemory = require('./shot-memory.cjs');
const shotCritic = require('./shot-critic.cjs');
const fs = require('node:fs');
const path = require('node:path');
const knowledgeRetrieval = require('./knowledge-retrieval.cjs');

function shotHasDialogue(prompt = '') {
  const txt = String(prompt || '');
  return (
    /\b(says|dialogue|speaks|whispers|shouts|yells|asks|replies|mumbles)\b/i.test(txt)
    || /"[^"\n]{3,}"/.test(txt)
  );
}

function buildStagePlan(targetSeconds = 5, { enableStage1 = true, enableStage2 = true, enableAudioPass1 = false, hasDialogue = false } = {}) {
  const secs = Math.max(1, Number(targetSeconds) || 5);
  const stages = [];
  if (enableStage1) {
    stages.push({
      id: 'framing',
      label: 'Stage 1 · Framing (~6 frames)',
      seconds: 1,
      fps: 6,
      resolution: 360,
      steps: 4,
    });
  }
  if (enableStage2 && secs > 2) {
    stages.push({
      id: 'motion',
      label: 'Stage 2 · Motion (2s @ 12fps)',
      seconds: 2,
      fps: 12,
      resolution: 480,
      steps: 4,
    });
  }
  if (enableAudioPass1 && hasDialogue && secs > 2) {
    stages.push({
      id: 'audio_pass1',
      label: `Pass 1 · Audio Tail Check (${secs}s @ 360p · 4 steps)`,
      seconds: secs,
      fps: 24,
      resolution: 360,
      steps: 4,
    });
  }
  stages.push({
    id: 'final',
    label: `Stage 3 · Full (${secs}s @ 24fps)`,
    seconds: secs,
    fps: 24,
    resolution: 640,
    steps: 6,
  });
  return stages;
}

function injectMemoryIntoPrompt(prompt, rules = []) {
  if (!rules.length) return prompt;
  const note = rules.slice(0, 4).map((r) => r.fix).join(' ');
  if (prompt.includes('MEMORY GUARDRAILS:')) return prompt;
  return `${prompt.trim()}\n\nMEMORY GUARDRAILS: ${note}`;
}

async function runProgressiveTestBatch({
  appRoot,
  shots = [],
  criticMode = 'rotate', // 'rotate' | 'claude' | 'codex' | 'opencode'
  passThreshold = 7.5,
  maxRetries = 2,
  enableStage1 = true,
  enableStage2 = true,
  enableAudioPass1 = false,
  renderShotFn, // async (stageRequest) => { ok, videoPath, renderSec, error? }
  critiqueStageFn = shotCritic.critiqueStage,
  audioCheckFn = shotCritic.detectAudioHardCut,
  onEvent = () => {},
  signal = null,
  shadowKnowledge = null, // { enabled: true, tags?: string[], knowledgePath?: string }
}) {
  const enabledCritics = shotMemory.getEnabledCriticOrder(appRoot, ['claude', 'codex', 'opencode']);
  let criticCursor = 0;

  const pickCritic = () => {
    if (criticMode && criticMode !== 'rotate' && enabledCritics.includes(criticMode)) {
      return criticMode;
    }
    const chosen = enabledCritics[criticCursor % enabledCritics.length];
    criticCursor += 1;
    return chosen;
  };

  const results = [];

  for (let i = 0; i < shots.length; i++) {
    if (signal && signal.aborted) break;
    const baseShot = shots[i];
    const shotNum = baseShot.shotNumber || (i + 1);
    const lockedSeed = baseShot.seed != null ? Number(baseShot.seed) : (100000 + shotNum * 7919);

    // Query live growing memory rules BEFORE starting this shot
    const relevantRules = shotMemory.retrieveRelevantRules(appRoot, {
      prompt: baseShot.prompt,
      mode: baseShot.mode,
      castCount: (baseShot.refmods || []).length,
      limit: 4,
    });

    if (shadowKnowledge && shadowKnowledge.enabled === true) {
      // Observation only: draft mappings are not equivalent to verified rules.
      try {
        const tags = shadowKnowledge.tags === undefined
          ? (shotHasDialogue(baseShot.prompt) ? ['dialogue'] : [])
          : shadowKnowledge.tags;
        const knowledge = JSON.parse(fs.readFileSync(shadowKnowledge.knowledgePath || path.join(appRoot, 'memory', 'consolidated-knowledge-draft.json'), 'utf8'));
        const shadow = knowledgeRetrieval.retrieve({ knowledge, rules: shotMemory.loadRules(appRoot), tags });
        if (!shadow.ok) throw new Error(shadow.error);
        const entryIds = shadow.entries.map(entry => entry.id);
        const selected = new Set(entryIds);
        const mappedIds = new Set(knowledge.mapping.filter(item => item.consolidated_entries.some(id => selected.has(id))).map(item => item.source_id));
        const legacyRuleIds = relevantRules.map(rule => rule.id);
        const legacyIds = new Set(legacyRuleIds);
        onEvent({ type: 'knowledge_shadow', shotNumber: shotNum, ok: true, tags, entryIds,
          unresolvedCount: shadow.unresolved.length, legacyRuleIds,
          matchedLegacyRuleIds: legacyRuleIds.filter(id => mappedIds.has(id)),
          legacyOnlyRuleIds: legacyRuleIds.filter(id => !mappedIds.has(id)),
          shadowOnlySourceIds: [...mappedIds].filter(id => !legacyIds.has(id)),
        });
      } catch (error) {
        // Even a throwing observer must never affect the legacy render path.
        try { onEvent({ type: 'knowledge_shadow', shotNumber: shotNum, ok: false, error: String(error && error.message || error) }); } catch (_) { /* observation is best-effort */ }
      }
    }

    let workingShot = {
      ...baseShot,
      seed: lockedSeed,
      prompt: injectMemoryIntoPrompt(baseShot.prompt || '', relevantRules),
    };

    const hasDialogue = shotHasDialogue(baseShot.prompt);
    const stages = buildStagePlan(baseShot.seconds || 5, { enableStage1, enableStage2, enableAudioPass1, hasDialogue });
    const stageHistory = [];
    const shotScores = [];
    const learnedRuleIds = [];
    let finalVideoPath = null;
    let candidatePath = null;
    let finalVisualHash = null;

    onEvent({ type: 'shot_start', index: i, total: shots.length, shotNumber: shotNum, summary: baseShot.summary, seed: lockedSeed, injectedRules: relevantRules.length });

    for (const st of stages) {
      if (signal && signal.aborted) break;
      let passed = false;
      let attempt = 0;

      while (!passed && attempt <= maxRetries) {
        if (signal && signal.aborted) break;
        attempt += 1;
        const agentId = pickCritic();
        const stageReq = {
          ...workingShot,
          seconds: st.seconds,
          fps: st.fps,
          resolution: st.resolution,
          quality: String(st.resolution),
          steps: st.steps,
          seed: lockedSeed,
          backend: workingShot.backend || 'tranklena',
        };

        onEvent({ type: 'stage_start', shotNumber: shotNum, stage: st.id, label: st.label, attempt, agentId });
        const rendered = await renderShotFn(stageReq);
        if (!rendered || !rendered.ok || !rendered.videoPath) {
          stageHistory.push({ stage: st.id, attempt, ok: false, error: (rendered && rendered.error) || 'Render failed' });
          onEvent({ type: 'stage_error', shotNumber: shotNum, stage: st.id, attempt, error: (rendered && rendered.error) || 'Render failed' });
          break;
        }

        candidatePath = rendered.videoPath;
        onEvent({ type: 'stage_rendered', shotNumber: shotNum, stage: st.id, attempt, videoPath: rendered.videoPath, renderSec: rendered.renderSec });

        // Fast Pass-1 / full-length audio hard-cut gate ($0 LLM cost):
        // Catch truncated speech immediately before wasting later passes/upscales.
        if (hasDialogue && audioCheckFn && (st.id === 'audio_pass1' || st.id === 'final')) {
          const audioCheck = await audioCheckFn(rendered.videoPath);
          if (!audioCheck || audioCheck.ok === false || audioCheck.hasAudio === false) {
            stageHistory.push({stage:st.id, attempt, ok:false, error:'Dialogue audio unavailable'});
            break;
          }
          if (audioCheck.hardCut) {
            const extraSec = Number(audioCheck.recommendedExtraSec || 0.5);
            stageHistory.push({ stage: st.id, attempt, ok: true, renderSec: rendered.renderSec || null, overall: 5.0, verdict: 'tweak_retry', agentId: 'audio-gate', audioCheck });
            onEvent({ type: 'audio_hard_cut', shotNumber: shotNum, stage: st.id, attempt, ...audioCheck });
            if (attempt <= maxRetries) {
              const bumped = Number((st.seconds + extraSec).toFixed(1));
              st.seconds = bumped;
              workingShot.seconds = bumped;
              for (const later of stages) {
                if (later.id === 'final' && later.seconds < bumped) later.seconds = bumped;
              }
              if (!/trailing silent reaction beat/i.test(workingShot.prompt || '')) {
                workingShot.prompt = `${(workingShot.prompt || '').trim()}\nAUDIO TIMING: Finish the spoken line completely with at least 0.4s of trailing silent reaction beat before the cut.`;
              }
              continue;
            }
            break;
          } else if (st.id === 'audio_pass1') {
            stageHistory.push({ stage: st.id, attempt, ok: true, renderSec: rendered.renderSec || null, overall: 10.0, verdict: 'pass', agentId: 'audio-gate', audioCheck });
            passed = true;
            continue;
          }
        }

        const critique = await critiqueStageFn({
          appRoot,
          agentId,
          stage: st.id,
          shot: stageReq,
          videoPath: rendered.videoPath,
          passThreshold,
        });

        const overall = critique && critique.scores ? critique.scores.overall : 0;
        const accepted = critique && critique.ok !== false && critique.verdict === 'pass'
          && Number.isFinite(overall) && overall >= passThreshold && overall <= 10
          && !critique.criticalFailure && critique.severity !== 'critical';
        const verdict = accepted ? 'pass' : (critique?.verdict === 'tweak_retry' ? 'tweak_retry' : 'fail');
        if (critique && critique.visualHash) finalVisualHash = critique.visualHash;

        shotMemory.recordAgentScore(appRoot, { agentId, overall, verdict });

        const scoreRec = {
          stage: st.id,
          attempt,
          agentId,
          overall,
          scores: (critique && critique.scores) || {},
          verdict,
          issues: (critique && critique.issues) || [],
          sheetPath: (critique && critique.sheetPath) || null,
        };
        shotScores.push(scoreRec);
        stageHistory.push({ stage: st.id, attempt, ok: true, renderSec: rendered.renderSec || null, overall, verdict, agentId });

        onEvent({ type: 'critic_scored', shotNumber: shotNum, ...scoreRec });

        // Capture any generalizable lesson immediately into Zaude's growing memory
        if (critique && critique.learnedRule && critique.learnedRule.fix) {
          const savedRule = shotMemory.upsertRule(appRoot, {
            category: critique.learnedRule.category || 'Framing',
            pattern: critique.learnedRule.pattern || (critique.issues && critique.issues[0]) || '',
            fix: critique.learnedRule.fix,
            learnedByAgent: agentId,
          });
          if (savedRule) {
            learnedRuleIds.push(savedRule.id);
            onEvent({ type: 'rule_learned', shotNumber: shotNum, rule: savedRule });
          }
        }

        if (accepted) {
          passed = true;
        } else if (attempt <= maxRetries) {
          // Apply critic's prompt/settings patch before retrying the same fast stage
          if (critique && critique.promptPatch) {
            workingShot.prompt = critique.promptPatch;
          }
          if (critique && critique.settingsPatch) {
            if (critique.settingsPatch.identityStrength != null) {
              workingShot.identityStrength = Number(critique.settingsPatch.identityStrength);
              if (Array.isArray(workingShot.refmods)) {
                workingShot.refmods = workingShot.refmods.map((r) => ({ ...r, identityStrength: Number(critique.settingsPatch.identityStrength) }));
              }
            }
          }
        }
      }
      if (!passed) break;
      if (st.id === 'final') finalVideoPath = candidatePath;
    }

    const fp = shotMemory.createFingerprint({
      shot: workingShot,
      shotNumber: shotNum,
      summary: baseShot.summary || `Shot ${shotNum}`,
      visualHash: finalVisualHash,
      stages: stageHistory,
      scores: shotScores,
      learnedRuleIds,
    });
    shotMemory.saveFingerprint(appRoot, fp);

    const shotResult = { shotNumber: shotNum, fingerprint: fp, finalVideoPath, candidatePath, status:finalVideoPath?'screened':'held', stages: stageHistory, scores: shotScores };
    results.push(shotResult);
    onEvent({ type: finalVideoPath ? 'shot_complete' : 'shot_held', shotNumber: shotNum, fingerprint: fp, finalVideoPath });
  }

  const completed = results.length;
  const screened = results.filter(r=>r.finalVideoPath).length;
  onEvent({ type: 'batch_complete', completed, screened, held:completed-screened, total: shots.length });
  return { ok: screened === shots.length, completed, screened, held:completed-screened, total: shots.length, results };
}

module.exports = {
  shotHasDialogue,
  buildStagePlan,
  injectMemoryIntoPrompt,
  runProgressiveTestBatch,
};
