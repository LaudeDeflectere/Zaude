import { Raycaster, Vector3 } from './vendor/three/three.module.min.js';

const UP = new Vector3(0, 1, 0);
const DOWN = new Vector3(0, -1, 0);
const SUPPORT_TOLERANCE = 0.12;
const GAZE_TOLERANCE = 0.08;

// Inspect geometry before spending a render. The checks use the authored
// gaze target and the stand-in's feet, so changing cameras cannot change them.
export function inspectBlocking(environment, placements) {
  environment.updateWorldMatrix(true, true);
  placements.updateWorldMatrix(true, true);
  const solids = [];
  const collect = (root) => root.traverseVisible((object) => {
    if (!object.isMesh || object.userData.previewOnly) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    if (!materials.every((material) => material?.transparent && material.opacity < 0.95)) {
      solids.push(object);
    }
  });
  collect(environment);
  for (const item of placements.children) {
    if (item.userData.kind === 'prop') collect(item);
  }

  const ray = new Raycaster();
  const found = [];
  for (const actor of placements.children.filter((item) => item.userData.kind === 'character')) {
    const feet = [-1, 1].map((side) => actor.getObjectByName(`foot${side}`));
    const supported = feet.every((foot) => {
      const position = foot.getWorldPosition(new Vector3()).addScaledVector(UP, 0.04);
      ray.set(position, DOWN);
      ray.far = SUPPORT_TOLERANCE + 0.08;
      return ray.intersectObjects(solids, false).length > 0;
    });
    if (!supported) found.push({ name: actor.name, reason: 'foot support is missing' });

    if (actor.userData.gaze) {
      const eye = actor.getObjectByName('head').getWorldPosition(new Vector3());
      const direction = new Vector3(...actor.userData.gaze).sub(eye);
      const distance = direction.length();
      if (distance <= GAZE_TOLERANCE) continue;
      ray.set(eye, direction.normalize());
      ray.far = distance - GAZE_TOLERANCE;
      if (ray.intersectObjects(solids, false).length) {
        found.push({ name: actor.name, reason: 'gaze target is blocked by the set' });
      }
    }
  }
  return found;
}
