// Project data for the built-in sets. The Three objects are regenerated from
// the versioned preset and these placements when the project is reopened.
export const SET_PRESETS = ['bar', 'classroom', 'apartment', 'empty', 'window-room'];

const point = (value) => Array.isArray(value) && value.length === 3 &&
  value.every((n) => Number.isFinite(n) && Math.abs(n) <= 1000);
const samePoint = (a, b) => a.every((n, i) => Math.abs(n - b[i]) < 0.001);
const shortName = (value) => typeof value === 'string' && value.length > 0 && value.length <= 80;
const asList = (value, count) => Array.isArray(value) && value.length <= count;

export function validCamera(camera) {
  return Boolean(camera && point(camera.position) && point(camera.target) &&
    !samePoint(camera.position, camera.target) &&
    [28, 35, 50, 85].includes(camera.focalMm) && ['16:9', '9:16'].includes(camera.aspect));
}

export function validSetState(state) {
  if (!state || state.version !== 1 || !SET_PRESETS.includes(state.preset) ||
      !validCamera(state.camera) || !asList(state.placements, 100) || !asList(state.bookmarks, 50)) return false;
  if (!state.lighting || !['practicals', 'daylight', 'overcast', 'night'].includes(state.lighting.setup) ||
      !Number.isFinite(state.lighting.exposureEV) || Math.abs(state.lighting.exposureEV) > 4) return false;
  return state.placements.every((item) => item && shortName(item.name) &&
    ['character', 'prop', 'light'].includes(item.kind) && point(item.position) &&
    Number.isFinite(item.yaw) && Math.abs(item.yaw) <= 360 &&
    (item.kind !== 'light' || (item.watts == null && item.kelvin == null) ||
      (Number.isFinite(item.watts) && item.watts >= 0 && item.watts <= 2500 &&
        Number.isFinite(item.kelvin) && item.kelvin >= 1800 && item.kelvin <= 10000)) &&
    (item.kind !== 'character' || (['standing', 'sitting'].includes(item.pose) &&
      Number.isInteger(item.palette) && item.palette >= 0 && item.palette < 6 &&
      (item.gaze === null || point(item.gaze))))) &&
    state.bookmarks.every((item) => item && shortName(item.name) && validCamera(item));
}
