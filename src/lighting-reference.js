// Lighting presets for rendered reference frames. All coordinates are Y-up.
export const LIGHTING_SETUPS = Object.freeze({
  practicals: { worldStrength: 0.02, sun: null },
  daylight: {
    worldStrength: 0.22,
    sun: { kind: 'sun', position: [-4, 4, -12], target: [0, 0.8, 0], power: 3, kelvin: 5600, radius: 0.53 },
  },
  overcast: { worldStrength: 0.65, sun: null },
  night: { worldStrength: 0.008, sun: null },
});

const MAX_VERTICES = 100000;
const MAX_TRIANGLES = 120000;

export function buildLightingReference({ groups, camera, lighting }) {
  const setup = LIGHTING_SETUPS[lighting.setup];
  const lights = setup.sun ? [setup.sun] : [];
  const meshes = [];
  let totalVertices = 0;
  let totalTriangles = 0;

  for (const group of groups) {
    group.updateWorldMatrix(true, true);
    group.traverseVisible((object) => {
      if (object.userData.previewOnly) return;
      if (object.isPointLight) {
        lights.push({
          kind: 'point',
          position: object.getWorldPosition(object.position.clone()).toArray(),
          // The quick-preview lights are artistic Three.js units. Assign a
          // documented wattage equivalent for the reference renderer.
          power: object.userData.referenceWatts ?? object.intensity * 12,
          kelvin: object.userData.kelvin ?? 3000,
          radius: 0.12,
        });
        return;
      }
      if (!object.isMesh) return;
      if (object.isSkinnedMesh || object.isInstancedMesh || object.morphTargetInfluences) {
        throw new Error('Lighting references require static, non-instanced set geometry.');
      }
      const positions = object.geometry.getAttribute('position');
      if (!positions) return;
      const index = object.geometry.getIndex();
      const indexCount = index?.count ?? positions.count;
      totalVertices += positions.count;
      totalTriangles += Math.floor(indexCount / 3);
      if (totalVertices > MAX_VERTICES || totalTriangles > MAX_TRIANGLES) {
        throw new Error('This set exceeds the geometry limit for lighting references.');
      }

      const vertex = object.position.clone();
      const vertices = Array.from({ length: positions.count }, (_, i) =>
        vertex.fromBufferAttribute(positions, i).applyMatrix4(object.matrixWorld).toArray());
      const triangles = [];
      const reverse = object.matrixWorld.determinant() < 0;
      const vertexIndex = (i) => index ? index.getX(i) : i;
      for (let i = 0; i + 2 < indexCount; i += 3) {
        triangles.push([vertexIndex(i), vertexIndex(i + (reverse ? 2 : 1)), vertexIndex(i + (reverse ? 1 : 2))]);
      }
      const material = Array.isArray(object.material) ? object.material[0] : object.material;
      meshes.push({
        vertices, triangles,
        color: material?.color?.toArray() ?? [0.45, 0.45, 0.45],
        roughness: material?.roughness ?? 0.7,
        emissive: material?.emissive?.toArray() ?? [0, 0, 0],
        emission: material?.emissiveIntensity ?? 0,
      });
    });
  }
  return { version: 1, camera, exposureEV: lighting.exposureEV, worldStrength: setup.worldStrength, meshes, lights };
}
