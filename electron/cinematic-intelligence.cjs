'use strict';
// CPU-only exploratory compiler. Does not load or mutate combat memory or render.
// Prompt target: the ordinary MiniMax H3 FL2VA prompt string consumed by
// buildFl2vGraph in frame-to-frame.cjs; Subject 1 requires an actual first RefMod.
const seed = require('../memory/cinematic-components.seed.json');

function compilePlan(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, code: 'INVALID_IR', reason: 'Expected an input object.' };
  const { plan, model } = input;
  if (model !== 'minimax-h3-fl2va') return { ok: false, code: 'UNSUPPORTED_MODEL', reason: 'Only the MiniMax H3 FL2VA prompt path in electron/frame-to-frame.cjs is supported.' };
  if (plan !== undefined && input.shots !== undefined) return { ok: false, code: 'INVALID_IR', reason: 'Choose a plan or shots, not both.' };
  const selected = plan === undefined ? null : seed.plans.find(p => p.id === plan);
  if (plan !== undefined && !selected) return { ok: false, code: 'UNKNOWN_PLAN', reason: `Unknown plan: ${String(plan)}` };
  const specs = selected ? selected.shots : input.shots;
  if (!Array.isArray(specs) || !specs.length || specs.length > 100 || specs.some(s => !s || typeof s !== 'object' || Array.isArray(s) || Object.keys(s).some(k => !['framing', 'orientation', 'action'].includes(k)) || ['framing', 'orientation', 'action'].some(k => typeof s[k] !== 'string'))) return { ok: false, code: 'INVALID_IR', reason: 'Shots must be a nonempty array of at most 100 framing/orientation/action ID objects with no extra fields.' };
  const shots = [];
  for (const spec of specs) {
    const framing = seed.framing.find(c => c.id === spec.framing);
    const orientation = seed.orientation.find(c => c.id === spec.orientation);
    const action = seed.actions.find(c => c.id === spec.action);
    if (!framing || !orientation || !action) return { ok: false, code: 'UNKNOWN_COMPONENT', reason: 'Plan references a missing component.' };
    if (shots.length && JSON.stringify(shots.at(-1).exit) !== JSON.stringify(action.entry)) return { ok: false, code: 'CONTINUITY_MISMATCH', reason: 'Adjacent action states do not match.' };
    shots.push({ framing: framing.id, orientation: orientation.id, action: action.id,
      prompt: `${framing.text}: a person, ${orientation.text}, ${action.text}.`,
      entry: structuredClone(action.entry), exit: structuredClone(action.exit),
      evidence: [], status: 'provisional' });
  }
  return { ok: true, model, status: 'provisional', evidence: [], shots,
    requirements: ['Text-only subject; identity binding is not implemented by this compiler.', 'Adjacent state equality is symbolic only; it does not prove reachability, screen direction, motion or physical continuity.', 'Inspect rendered frames for action and continuity; prompts are not evidence.'] };
}

function getRegistry() { return structuredClone(seed); }
module.exports = { compilePlan, getRegistry };
