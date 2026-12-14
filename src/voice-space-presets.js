// Voice Space presets shared by the Inspector and the agent bridge.
// Keep built-ins in sync with electron/voice-space.cjs PRESETS.
export const VS_BUILTIN_PRESETS = {
  telephone: { label: '📞 Telephone', params: { env: 'dry', fx: 'phone', distance: 1, azimuth: 0, facing: 0, occlusion: 0 } },
  forest: { label: '🌲 Forest', params: { env: 'forest', fx: 'none', distance: 6, azimuth: 70, facing: 0, occlusion: 0 } },
  office_door: { label: '🚪 Office (behind door)', params: { env: 'office', fx: 'none', distance: 3, azimuth: 0, facing: 0, occlusion: 0.9 } },
};
// settings a preset stores (mic cleanup is about the recording, not the scene, so it is kept)
export const VS_PRESET_KEYS = ['env', 'fx', 'distance', 'azimuth', 'facing', 'occlusion', 'size', 'bright', 'reverbDb', 'width', 'gainDb'];
const RESET = { size: 1, bright: null, reverbDb: 0, width: 0.8, gainDb: 0 };
const LS = 'zaude.voiceSpacePresets';

export function loadUserPresets() {
  try { const o = JSON.parse(localStorage.getItem(LS) || '{}'); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}
export function saveUserPreset(name, voiceSpace) {
  const label = String(name || '').trim().slice(0, 40);
  if (!label) return null;
  const id = 'user_' + label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  const params = {};
  for (const k of VS_PRESET_KEYS) if (voiceSpace && voiceSpace[k] !== undefined) params[k] = voiceSpace[k];
  const all = loadUserPresets();
  all[id] = { label: '⭐ ' + label, params };
  localStorage.setItem(LS, JSON.stringify(all));
  return id;
}
export function deleteUserPreset(id) {
  const all = loadUserPresets();
  delete all[id];
  localStorage.setItem(LS, JSON.stringify(all));
}
export function allPresets() { return { ...VS_BUILTIN_PRESETS, ...loadUserPresets() }; }
// full patch for a clip: preset params on top of neutral room settings, marks which preset is active
export function presetPatch(id) {
  const pr = allPresets()[id];
  if (!pr) return null;
  return { enabled: true, ...RESET, ...pr.params, preset: id };
}
