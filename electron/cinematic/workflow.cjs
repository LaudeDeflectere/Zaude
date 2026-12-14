'use strict';

const { createHash } = require('node:crypto');
const registry = require('./registry.json');
const { buildFl2vGraph } = require('../frame-to-frame.cjs');

const canonical = value => {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
};
const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
const failure = (code, reason) => ({ ok: false, code, reason });

function indexRegistry(components) {
  const index = new Map(components.map(component => [component.id, component]));
  if (index.size !== components.length) throw new Error('Duplicate cinematic component ID.');
  const resolved = new Map();
  const visiting = new Set();
  function visit(id) {
    if (resolved.has(id)) return resolved.get(id);
    if (!index.has(id)) throw new Error('Unknown cinematic dependency: ' + id);
    if (visiting.has(id)) throw new Error('Cyclic cinematic dependency: ' + id);
    visiting.add(id);
    const dependencies = new Set();
    for (const required of index.get(id).requires || []) {
      for (const nested of visit(required)) dependencies.add(nested);
      dependencies.add(required);
    }
    visiting.delete(id);
    resolved.set(id, [...dependencies]);
    return resolved.get(id);
  }
  for (const id of index.keys()) visit(id);
  return { index, resolved };
}

const { index, resolved } = indexRegistry(registry.components);
const registryDigest = digest(registry);
const normalize = text => ' ' + text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
const exactKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

function retrieve({ query, kind, limit = 5 } = {}) {
  if (typeof query !== 'string' || !query.trim() || query.length > 1000 ||
      !Number.isInteger(limit) || limit < 1 || limit > 20 ||
      (kind !== undefined && !['framing', 'orientation', 'action', 'prop'].includes(kind))) {
    return failure('INVALID_QUERY', 'Provide a query, optional component kind and a limit from 1 to 20.');
  }
  const normalized = normalize(query);
  const hits = [];
  for (const component of index.values()) {
    if (kind && component.kind !== kind) continue;
    const matches = [...new Set([component.id, ...component.terms])].filter(term => normalized.includes(normalize(term)));
    if (!matches.length) continue;
    const score = Math.max(...matches.map(term => normalize(term).trim().split(' ').length));
    hits.push({ id: component.id, kind: component.kind, description: component.text, score, matches,
      dependencies: resolved.get(component.id), status: 'provisional' });
  }
  hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return { ok: true, method: 'curated-concepts', registryDigest, hits: hits.slice(0, limit) };
}

function compile(ir) {
  if (!exactKeys(ir, ['version', 'model', 'scene', 'shots']) || ir.version !== 1 ||
      !exactKeys(ir.scene, ['props', 'initial']) || !exactKeys(ir.scene.initial, ['pose', 'position']) ||
      !Array.isArray(ir.scene.props) || ir.scene.props.length > 16 ||
      new Set(ir.scene.props).size !== ir.scene.props.length || !ir.scene.props.every(id => index.get(id)?.kind === 'prop') ||
      !['standing', 'seated'].includes(ir.scene.initial.pose) ||
      !['chair', 'left-mark', 'right-mark'].includes(ir.scene.initial.position) ||
      !Array.isArray(ir.shots) || !ir.shots.length || ir.shots.length > 24) {
    return failure('INVALID_IR', 'Expected a version 1 scene, initial pose and position, and 1 to 24 shots.');
  }
  if (ir.model !== registry.model) return failure('UNSUPPORTED_MODEL', 'Select ' + registry.model);
  const available = new Set(ir.scene.props);
  const state = { ...ir.scene.initial };
  if ((state.pose === 'seated' && state.position !== 'chair') ||
      !available.has(state.position === 'chair' ? 'chair' : 'room-marks')) {
    return failure('INVALID_INITIAL_STATE', 'Initial position needs its corresponding scene prop and a compatible pose.');
  }
  const shots = [];
  for (const spec of ir.shots) {
    if (!exactKeys(spec, ['framing', 'orientation', 'action', 'focus']) ||
        !['subject', 'chair', 'room-marks'].includes(spec.focus)) {
      return failure('INVALID_SHOT', 'A shot needs framing, orientation, action and an explicit focus.');
    }
    const framing = index.get(spec.framing);
    const orientation = index.get(spec.orientation);
    const action = index.get(spec.action);
    if (framing?.kind !== 'framing' || orientation?.kind !== 'orientation' || action?.kind !== 'action') {
      return failure('UNKNOWN_COMPONENT', 'A shot component is missing or has the wrong kind.');
    }
    const dependencies = [...new Set([framing.id, orientation.id, action.id].flatMap(id => resolved.get(id)))];
    if (spec.focus !== 'subject') dependencies.push(spec.focus);
    if (dependencies.some(id => !available.has(id))) {
      return failure('MISSING_DEPENDENCY', 'Shot ' + (shots.length + 1) + ' needs ' + dependencies.filter(id => !available.has(id)).join(', '));
    }
    if (Object.entries(action.before).some(([key, value]) => state[key] !== value)) {
      return failure('CONTINUITY_MISMATCH', 'Shot ' + (shots.length + 1) + ' cannot begin from the previous pose and position.');
    }
    const entry = { ...state };
    Object.assign(state, action.after);
    const focus = spec.focus === 'subject' ? 'the performer' : 'the ' + index.get(spec.focus).text;
    shots.push({ ...spec, prompt: framing.text + ' focused on ' + focus +
      '. A person, ' + orientation.text + ', ' + action.text + '.',
      entry, exit: { ...state }, dependencies: [...new Set(dependencies)] });
  }
  return { ok: true, status: 'provisional', model: ir.model, registryDigest, irDigest: digest(ir), shots };
}

function experiment({ ir, shot, variable, variant, seed } = {}) {
  const control = compile(ir);
  if (!control.ok) return control;
  if (!Number.isInteger(shot) || !control.shots[shot] || !['framing', 'orientation'].includes(variable) ||
      !Number.isSafeInteger(seed) || seed < 0 || seed > 2147483647 || variant === ir.shots[shot][variable]) {
    return failure('INVALID_EXPERIMENT', 'Choose one shot, a distinct framing or orientation, and an integer seed.');
  }
  const variantIR = structuredClone(ir);
  variantIR.shots[shot][variable] = variant;
  const treatment = compile(variantIR);
  if (!treatment.ok) return treatment;
  const arms = [control, treatment].map((compiled, arm) => {
    const target = compiled.shots[shot];
    const settings = { prompt: target.prompt, seed, width: 864, height: 480, frames: 73, steps: 8,
      prefix: 'Zaude/cinematic/' + compiled.irDigest.slice(0, 16) + '-' + arm };
    const graph = buildFl2vGraph(settings);
    const continuity = target.action === control.shots[shot].action &&
      digest([target.entry, target.exit]) === digest([control.shots[shot].entry, control.shots[shot].exit]);
    const graphWiring = graph['5']?.inputs.prompt === target.prompt && graph['7']?.inputs.seed === seed;
    return { role: arm ? 'treatment' : 'control', shot: target, settings, graph,
      critics: { continuity, graphWiring, renderedVisuals: 'pending-human-review' } };
  });
  const result = { version: 1, registryDigest, controlIR: structuredClone(ir), shot, variable, variant, seed, arms };
  return { ok: true, status: 'planned', id: digest(result), ...result };
}

function getRegistry() {
  return structuredClone({ ...registry, digest: registryDigest });
}

module.exports = { compile, digest, experiment, getRegistry, indexRegistry, retrieve };
