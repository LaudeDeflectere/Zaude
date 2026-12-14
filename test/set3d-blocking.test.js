import test from 'node:test';
import assert from 'node:assert/strict';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, Object3D, PlaneGeometry } from '../src/vendor/three/three.module.min.js';
import { inspectBlocking } from '../src/set3d-blocking.js';

test('authored gaze is blocked by an opaque wall and feet require nearby support', () => {
  const environment = new Group();
  const floor = new Mesh(new PlaneGeometry(10, 10), new MeshStandardMaterial());
  floor.rotation.x = -Math.PI / 2;
  environment.add(floor);
  const wall = new Mesh(new BoxGeometry(3, 3, 0.2), new MeshStandardMaterial());
  wall.position.set(0, 1.5, 2);
  environment.add(wall);

  const actor = new Group();
  actor.name = 'Lead';
  actor.userData = { kind: 'character', gaze: [0, 1.65, 4] };
  for (const [name, position] of [['foot-1', [-0.12, 0.04, 0]], ['foot1', [0.12, 0.04, 0]], ['head', [0, 1.65, 0]]]) {
    const joint = new Object3D();
    joint.name = name;
    joint.position.fromArray(position);
    actor.add(joint);
  }

  const placements = new Group();
  placements.add(actor);
  assert.deepEqual(inspectBlocking(environment, placements), [
    { name: 'Lead', reason: 'gaze target is blocked by the set' },
  ]);
  actor.position.y = 1;
  wall.visible = false;
  assert.deepEqual(inspectBlocking(environment, placements), [
    { name: 'Lead', reason: 'foot support is missing' },
  ]);
  actor.position.y = 0;
  assert.deepEqual(inspectBlocking(environment, placements), []);
});
