// Interactive 3D Set Builder & Camera Snapper
// - Story/Location room presets + .glb/.gltf loader + Blank Room Bounds
// - Click-to-select + XYZ / Rot Y movement for Props, Lights, and Directional Character Stand-In boxes (Standing/Sitting)
// - Double-click Minecraft PointerLock WASD Fly Mode (W/A/S/D + Space/Shift + Mouse Look + Esc)
// - Merged 8-View Coverage from Photo drawer + Zero-Training Location RefMod builder
import * as THREE from './vendor/three/three.module.min.js';
import { OrbitControls } from './vendor/three/OrbitControls.js';
import { GLTFLoader } from './vendor/three/GLTFLoader.js';
import { validSetState } from './set3d-state.js';
import { buildLightingReference } from './lighting-reference.js';
import { inspectBlocking } from './set3d-blocking.js';

const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function focalToVfov(mm) {
  return 2 * Math.atan(24 / (2 * Math.max(12, Number(mm) || 35))) * (180 / Math.PI);
}

const STANDIN_PALETTE = [
  { name: 'Blue', hex: 0x3b82f6 },
  { name: 'Red', hex: 0xef4444 },
  { name: 'Emerald', hex: 0x10b981 },
  { name: 'Amber', hex: 0xf59e0b },
  { name: 'Purple', hex: 0x8b5cf6 },
  { name: 'Cyan', hex: 0x06b6d4 },
];

function buildRoomShell(w, h, d, wallColor = 0x261d19, floorColor = 0x2b1d14) {
  const g = new THREE.Group();
  const matFloor = new THREE.MeshStandardMaterial({ color: floorColor, roughness: 0.75 });
  const matWall = new THREE.MeshStandardMaterial({ color: wallColor, roughness: 0.88 });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(w, d), matFloor);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  g.add(floor);
  const backWall = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.2), matWall);
  backWall.position.set(0, h / 2, -d / 2);
  g.add(backWall);
  const leftWall = new THREE.Mesh(new THREE.BoxGeometry(0.2, h, d), matWall);
  leftWall.position.set(-w / 2, h / 2, 0);
  g.add(leftWall);
  const rightWall = new THREE.Mesh(new THREE.BoxGeometry(0.2, h, d), matWall);
  rightWall.position.set(w / 2, h / 2, 0);
  g.add(rightWall);
  return g;
}

function buildStarterBilliardBarScene() {
  const group = buildRoomShell(14, 4.2, 12, 0x261d19, 0x2b1d14);
  group.name = 'StarterBilliardBar';

  const matWoodDark = new THREE.MeshStandardMaterial({ color: 0x3b2416, roughness: 0.65, metalness: 0.08 });
  const matFelt = new THREE.MeshStandardMaterial({ color: 0x165b36, roughness: 0.9 });
  const matBeige = new THREE.MeshStandardMaterial({ color: 0xd6cfc2, roughness: 0.55 });
  const matMetal = new THREE.MeshStandardMaterial({ color: 0x22252b, roughness: 0.35, metalness: 0.65 });
  const matScreen = new THREE.MeshStandardMaterial({ color: 0x5da9ff, emissive: 0x2d78e6, emissiveIntensity: 1.4, roughness: 0.2 });
  const matBottleAmber = new THREE.MeshStandardMaterial({ color: 0xd98a2b, emissive: 0x4a2406, emissiveIntensity: 0.45, roughness: 0.25 });

  const barTop = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.14, 0.95), matWoodDark);
  barTop.position.set(2.2, 1.08, -1.6);
  group.add(barTop);
  const barBase = new THREE.Mesh(new THREE.BoxGeometry(5.4, 1.04, 0.78), matWoodDark);
  barBase.position.set(2.2, 0.52, -1.6);
  group.add(barBase);
  for (let i = 0; i < 4; i++) {
    const stool = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.72, 16), matMetal);
    stool.position.set(0.3 + i * 1.25, 0.36, -0.75);
    group.add(stool);
  }
  const shelf = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.08, 0.35), matWoodDark);
  shelf.position.set(2.2, 1.75, -5.2);
  group.add(shelf);
  for (let i = 0; i < 10; i++) {
    const b = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.06, 0.34, 10), matBottleAmber);
    b.position.set(0.2 + i * 0.44, 1.96, -5.18);
    group.add(b);
  }
  const poolBase = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.72, 1.45), matWoodDark);
  poolBase.position.set(-3.1, 0.36, 0.5);
  group.add(poolBase);
  const poolFelt = new THREE.Mesh(new THREE.BoxGeometry(2.36, 0.06, 1.22), matFelt);
  poolFelt.position.set(-3.1, 0.75, 0.5);
  group.add(poolFelt);
  const desk = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.78, 0.85), matWoodDark);
  desk.position.set(4.9, 0.39, -3.7);
  group.add(desk);
  const monitor = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.44, 0.05), matScreen);
  monitor.position.set(4.35, 1.18, -3.85);
  group.add(monitor);
  const printer = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.3, 0.46), matBeige);
  printer.position.set(5.35, 0.93, -3.65);
  group.add(printer);

  const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffc670 });
  [[-3.1, 2.7, 0.5], [2.2, 2.6, -1.6], [4.9, 2.5, -3.7]].forEach(([x, y, z]) => {
    const shade = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.22, 16), matMetal);
    shade.position.set(x, y, z);
    group.add(shade);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.08, 12, 12), bulbMat);
    bulb.position.set(x, y - 0.1, z);
    bulb.userData.previewOnly = true;
    group.add(bulb);
    const pt = new THREE.PointLight(0xffb45c, 4.5, 9.5, 1.4);
    pt.position.set(x, y - 0.22, z);
    group.add(pt);
  });
  return group;
}

function buildClassroomScene() {
  const group = buildRoomShell(12, 3.8, 10, 0x2c333f, 0x3b352d);
  group.name = 'Classroom';
  const board = new THREE.Mesh(new THREE.BoxGeometry(4.8, 1.5, 0.08), new THREE.MeshStandardMaterial({ color: 0x16422b, roughness: 0.85 }));
  board.position.set(0, 1.8, -4.85);
  group.add(board);
  const wood = new THREE.MeshStandardMaterial({ color: 0x8b623f, roughness: 0.7 });
  const teacherDesk = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.78, 0.8), wood);
  teacherDesk.position.set(0, 0.39, -3.4);
  group.add(teacherDesk);
  for (let r = 0; r < 3; r++) {
    for (let c = -1; c <= 1; c++) {
      const d = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.72, 0.65), wood);
      d.position.set(c * 2.2, 0.36, -1.2 + r * 1.9);
      group.add(d);
    }
  }
  const pt = new THREE.PointLight(0xeef5ff, 6.0, 14, 1.2);
  pt.position.set(0, 3.4, -0.5);
  group.add(pt);
  return group;
}

function buildApartmentScene() {
  const group = buildRoomShell(10, 3.4, 9, 0x302b28, 0x3a2c20);
  group.name = 'ApartmentLivingRoom';
  const sofaMat = new THREE.MeshStandardMaterial({ color: 0x3b4d63, roughness: 0.85 });
  const sofa = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.85, 1.0), sofaMat);
  sofa.position.set(0, 0.42, -2.5);
  group.add(sofa);
  const table = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.42, 0.75), new THREE.MeshStandardMaterial({ color: 0x4e3524, roughness: 0.6 }));
  table.position.set(0, 0.21, -0.8);
  group.add(table);
  const tv = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.9, 0.08), new THREE.MeshStandardMaterial({ color: 0x161922, emissive: 0x1f3a66, emissiveIntensity: 0.7 }));
  tv.position.set(0, 1.25, 2.8);
  group.add(tv);
  const pt = new THREE.PointLight(0xffdfb8, 5.2, 12, 1.3);
  pt.position.set(0, 3.0, -0.5);
  group.add(pt);
  return group;
}

function buildEmptyRoomScene() {
  const group = buildRoomShell(12, 4.0, 12, 0x22252e, 0x1c1e26);
  group.name = 'BlankRoomBounds';
  const pt = new THREE.PointLight(0xffffff, 5.0, 15, 1.2);
  pt.position.set(0, 3.5, 0);
  group.add(pt);
  return group;
}

// Complete architectural 3D set of the Zuse Family House at night:
// Porch + Front Door -> Entry Foyer & Stairs (solid warm hallway wall behind Konrad, NO impossible window!)
// -> Warm Kitchen -> Dining Room (table + angled wall mirror + pitch-dark night window)
// -> Upstairs Hallway & Sarah's Bedroom (anime poster frames + vanity desk + bed)
function buildZuseFamilyHouseScene() {
  const group = new THREE.Group();
  group.name = 'ZuseFamilyHouse_Night';

  const matFloorWood = new THREE.MeshStandardMaterial({ color: 0x3b281c, roughness: 0.72 });
  const matPorch = new THREE.MeshStandardMaterial({ color: 0x2a2625, roughness: 0.88 });
  const matWallWarm = new THREE.MeshStandardMaterial({ color: 0x42362e, roughness: 0.85 });
  const matWallBed = new THREE.MeshStandardMaterial({ color: 0x282d3b, roughness: 0.85 });
  const matWoodDark = new THREE.MeshStandardMaterial({ color: 0x3a2315, roughness: 0.65 });
  const matWoodMid = new THREE.MeshStandardMaterial({ color: 0x6b472b, roughness: 0.68 });
  const matNightGlass = new THREE.MeshStandardMaterial({ color: 0x050812, emissive: 0x060b18, emissiveIntensity: 0.4, roughness: 0.12, metalness: 0.6 });
  const matMirror = new THREE.MeshStandardMaterial({ color: 0x8ea6c4, roughness: 0.08, metalness: 0.92 });
  const matDoorbell = new THREE.MeshStandardMaterial({ color: 0xffd166, emissive: 0xffb703, emissiveIntensity: 2.2 });
  const matLamp = new THREE.MeshBasicMaterial({ color: 0xffcf86 });

  // Ground floor slab (Porch z: +4..+7, Foyer/Kitchen/Dining z: -5..+4)
  const mainFloor = new THREE.Mesh(new THREE.BoxGeometry(16, 0.16, 10), matFloorWood);
  mainFloor.position.set(0, -0.08, -0.5);
  group.add(mainFloor);

  const porchDeck = new THREE.Mesh(new THREE.BoxGeometry(6, 0.16, 3.2), matPorch);
  porchDeck.position.set(-4, -0.1, 6.0);
  group.add(porchDeck);

  // Exterior front wall (z = +4.4) with wooden front door opening at x = -4
  const frontWallLeft = new THREE.Mesh(new THREE.BoxGeometry(3.2, 3.6, 0.22), matWallWarm);
  frontWallLeft.position.set(-6.4, 1.8, 4.4);
  group.add(frontWallLeft);
  const frontWallRight = new THREE.Mesh(new THREE.BoxGeometry(11.0, 3.6, 0.22), matWallWarm);
  frontWallRight.position.set(2.5, 1.8, 4.4);
  group.add(frontWallRight);
  const doorHeader = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.1, 0.22), matWallWarm);
  doorHeader.position.set(-4.0, 3.05, 4.4);
  group.add(doorHeader);

  // Open wooden front door (hinged inward so foyer is visible, warm solid hallway wall behind Konrad!)
  const frontDoor = new THREE.Mesh(new THREE.BoxGeometry(1.05, 2.35, 0.08), matWoodDark);
  frontDoor.position.set(-4.65, 1.18, 3.85);
  frontDoor.rotation.y = 1.05;
  group.add(frontDoor);

  // Glowing porch doorbell + warm amber porch sconce
  const bell = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.14, 0.04), matDoorbell);
  bell.position.set(-3.25, 1.32, 4.54);
  group.add(bell);
  const sconceBulb = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 12), matLamp);
  sconceBulb.position.set(-3.25, 2.15, 4.65);
  group.add(sconceBulb);
  const porchLight = new THREE.PointLight(0xffb45c, 4.5, 8.5, 1.4);
  porchLight.position.set(-3.25, 2.1, 4.85);
  group.add(porchLight);

  // Solid warm interior back wall (z = -5.4) — NO impossible daylight window behind Konrad!
  const backWall = new THREE.Mesh(new THREE.BoxGeometry(16, 3.6, 0.22), matWallWarm);
  backWall.position.set(0, 1.8, -5.4);
  group.add(backWall);
  const leftWall = new THREE.Mesh(new THREE.BoxGeometry(0.22, 3.6, 10), matWallWarm);
  leftWall.position.set(-8.0, 1.8, -0.5);
  group.add(leftWall);
  const rightWall = new THREE.Mesh(new THREE.BoxGeometry(0.22, 3.6, 10), matWallWarm);
  rightWall.position.set(8.0, 1.8, -0.5);
  group.add(rightWall);

  // Entry Foyer Wooden Staircase (left-back, climbing up to 2nd floor)
  for (let i = 0; i < 10; i++) {
    const step = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.22, 0.36), matWoodMid);
    step.position.set(-6.5, 0.11 + i * 0.24, 1.6 - i * 0.38);
    group.add(step);
  }
  const foyerLight = new THREE.PointLight(0xffcb8c, 4.0, 9.0, 1.3);
  foyerLight.position.set(-4.0, 3.1, 2.0);
  group.add(foyerLight);

  // Warm Kitchen (center-back, x: -2.2..+2.2, z: -5.2..-1.8)
  const kitchenCounter = new THREE.Mesh(new THREE.BoxGeometry(4.0, 0.92, 0.78), matWoodMid);
  kitchenCounter.position.set(0.0, 0.46, -4.8);
  group.add(kitchenCounter);
  const upperCab = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.75, 0.42), matWoodDark);
  upperCab.position.set(0.0, 2.35, -5.05);
  group.add(upperCab);
  const kitchenLight = new THREE.PointLight(0xffd299, 4.5, 9.5, 1.3);
  kitchenLight.position.set(0.0, 3.1, -3.2);
  group.add(kitchenLight);

  // Dining Room (right side, x: +3.0..+7.5, z: -4.2..+2.8)
  const diningTable = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.78, 1.25), matWoodDark);
  diningTable.position.set(4.8, 0.39, -0.6);
  group.add(diningTable);
  // Framed wall mirror on back wall (x = 4.8, z = -5.22) reflecting the pitch-dark night window on right wall
  const mirrorFrame = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.1, 0.08), matWoodDark);
  mirrorFrame.position.set(4.8, 1.75, -5.24);
  group.add(mirrorFrame);
  const mirrorGlass = new THREE.Mesh(new THREE.PlaneGeometry(1.34, 0.94), matMirror);
  mirrorGlass.position.set(4.8, 1.75, -5.19);
  group.add(mirrorGlass);
  // Pitch-dark Night Window on right exterior wall (x = 7.86, z = -0.6) — NO daylight!
  const nightWindow = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.6, 2.2), matNightGlass);
  nightWindow.position.set(7.86, 1.7, -0.6);
  group.add(nightWindow);
  const diningLight = new THREE.PointLight(0xffc985, 4.8, 10.0, 1.3);
  diningLight.position.set(4.8, 2.95, -0.6);
  group.add(diningLight);

  // Second-Floor Bedroom Nook (Sarah's Bedroom, elevated at y = 3.6, x: -7.5..-1.5, z: -5.2..+0.5)
  const bedFloor = new THREE.Mesh(new THREE.BoxGeometry(6.5, 0.16, 6.0), matFloorWood);
  bedFloor.position.set(-4.5, 3.6, -2.2);
  group.add(bedFloor);
  const bedBackWall = new THREE.Mesh(new THREE.BoxGeometry(6.5, 3.0, 0.2), matWallBed);
  bedBackWall.position.set(-4.5, 5.1, -5.2);
  group.add(bedBackWall);
  const bedLeftWall = new THREE.Mesh(new THREE.BoxGeometry(0.2, 3.0, 6.0), matWallBed);
  bedLeftWall.position.set(-7.7, 5.1, -2.2);
  group.add(bedLeftWall);
  const bed = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.55, 2.1), new THREE.MeshStandardMaterial({ color: 0x3b4d71, roughness: 0.85 }));
  bed.position.set(-6.5, 3.95, -3.5);
  group.add(bed);
  // Vanity desk with makeup drawer + cool evening bedroom glow
  const vanity = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.78, 0.6), matWoodMid);
  vanity.position.set(-3.2, 4.05, -4.7);
  group.add(vanity);
  // Colored poster rectangles (no garbled text)
  [0xe11d48, 0x3b82f6, 0x8b5cf6].forEach((hex, idx) => {
    const poster = new THREE.Mesh(new THREE.PlaneGeometry(0.65, 0.9), new THREE.MeshStandardMaterial({ color: hex, roughness: 0.7 }));
    poster.position.set(-5.8 + idx * 1.1, 5.4, -5.08);
    group.add(poster);
  });
  const bedLight = new THREE.PointLight(0x9ec5ff, 3.4, 8.0, 1.3);
  bedLight.position.set(-4.2, 6.2, -2.6);
  group.add(bedLight);

  return group;
}

const ZUSE_HOUSE_BOOKMARKS = [
  { name: '1. Porch Doorbell', pos: [-2.2, 1.65, 7.3], target: [-3.9, 1.4, 4.4], focal: 35 },
  { name: '2. Foyer Doorway (Konrad)', pos: [-3.6, 1.6, 6.1], target: [-4.1, 1.45, 2.2], focal: 50 },
  { name: '3. Foyer Handshake', pos: [-2.5, 1.55, 3.8], target: [-4.3, 1.45, 2.6], focal: 50 },
  { name: '4. Kitchen Welcome', pos: [-1.4, 1.6, -1.6], target: [0.2, 1.4, -4.6], focal: 35 },
  { name: '5. Stairs Leap', pos: [-3.1, 1.5, 2.9], target: [-6.1, 1.6, 0.6], focal: 35 },
  { name: '6. Dining Table Group', pos: [2.2, 1.7, 2.3], target: [4.9, 1.2, -0.8], focal: 28 },
  { name: '7. Mirror & Night Window', pos: [4.6, 1.65, -2.2], target: [5.0, 1.72, -5.2], focal: 50 },
  { name: '8. Sarah Bedroom Vanity', pos: [-2.8, 5.15, -2.5], target: [-3.3, 4.55, -4.8], focal: 50 },
];

// Creates a directional colored Character Stand-In box with a bright Front Face indicator & Standing/Sitting pose
function createCharacterStandIn(idx) {
  const palette = idx % STANDIN_PALETTE.length;
  const pal = STANDIN_PALETTE[palette];
  const group = new THREE.Group();
  group.name = `Char ${idx + 1} (${pal.name})`;
  group.userData = { selectable: true, kind: 'character', pose: 'standing', palette, gaze: null };

  const body = new THREE.MeshStandardMaterial({ color: pal.hex, roughness: 0.65 });
  const face = new THREE.MeshStandardMaterial({ color: 0xdbeafe, roughness: 0.55 });
  const box = (name, size, parent, material = body) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
    mesh.name = name;
    parent.add(mesh);
    return mesh;
  };

  box('torso', [0.46, 0.57, 0.28], group);
  const head = new THREE.Group();
  head.name = 'head';
  group.add(head);
  box('skull', [0.24, 0.29, 0.24], head);
  box('visor', [0.20, 0.065, 0.03], head, face).position.set(0, 0.035, 0.125);

  for (const side of [-1, 1]) {
    box(`arm${side}`, [0.13, 0.55, 0.15], group);
    box(`thigh${side}`, [0.16, 0.43, 0.18], group);
    box(`shin${side}`, [0.14, 0.42, 0.15], group);
    box(`foot${side}`, [0.16, 0.08, 0.26], group);
  }
  group.position.set((idx - 1) * 1.1, 0, 0.5);
  setCharacterPose(group, 'standing');
  return group;
}

function updateCharacterGaze(group) {
  const head = group.getObjectByName('head');
  head.rotation.set(0, 0, 0);
  if (!group.userData.gaze) return;
  const target = group.worldToLocal(new THREE.Vector3(...group.userData.gaze)).sub(head.position);
  const horizontal = Math.hypot(target.x, target.z);
  if (target.lengthSq() < 1e-6) return;
  head.rotation.y = THREE.MathUtils.clamp(Math.atan2(target.x, target.z), -1.2, 1.2);
  head.rotation.x = THREE.MathUtils.clamp(-Math.atan2(target.y, horizontal), -0.55, 0.55);
}

function setCharacterPose(group, pose) {
  group.userData.pose = pose;
  const sitting = pose === 'sitting';
  group.getObjectByName('torso').position.y = sitting ? 0.86 : 1.18;
  group.getObjectByName('head').position.y = sitting ? 1.31 : 1.63;
  for (const side of [-1, 1]) {
    const arm = group.getObjectByName(`arm${side}`);
    arm.position.set(side * 0.31, sitting ? 0.80 : 1.16, sitting ? 0.14 : 0);
    arm.rotation.x = sitting ? -0.86 : 0;
    const thigh = group.getObjectByName(`thigh${side}`);
    thigh.position.set(side * 0.12, sitting ? 0.50 : 0.70, sitting ? 0.21 : 0);
    thigh.rotation.x = sitting ? Math.PI / 2 : 0;
    group.getObjectByName(`shin${side}`).position.set(side * 0.12, 0.27, sitting ? 0.40 : 0);
    group.getObjectByName(`foot${side}`).position.set(side * 0.12, 0.04, sitting ? 0.46 : 0.06);
  }
  updateCharacterGaze(group);
}

function createEditableProp() {
  const prop = new THREE.Mesh(
    new THREE.BoxGeometry(0.9, 0.75, 0.9),
    new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.65 }),
  );
  prop.position.set(0, 0.375, 0);
  prop.userData = { selectable: true, kind: 'prop' };
  return prop;
}

function createEditableLight() {
  const group = new THREE.Group();
  group.userData = { selectable: true, kind: 'light' };
  const marker = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 12), new THREE.MeshBasicMaterial({ color: 0xffe082 }));
  marker.userData.previewOnly = true;
  const bulb = new THREE.PointLight(0xffdca8, 5, 10, 1.3);
  bulb.userData = { referenceWatts: 60, kelvin: 3000 };
  group.add(marker, bulb);
  group.position.set(0, 2.5, 0);
  return group;
}

function buildWindowRoom() {
  const group = buildRoomShell(8, 3.4, 8, 0x54504a, 0x483a2f);
  group.name = 'Window Room';
  const backWall = group.children[1];
  const material = backWall.material;
  group.remove(backWall);
  const wall = (w, h, d, x, y, z) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    mesh.position.set(x, y, z);
    group.add(mesh);
  };
  wall(2.8, 3.4, 0.2, -2.6, 1.7, -4);
  wall(2.8, 3.4, 0.2, 2.6, 1.7, -4);
  wall(2.4, 0.8, 0.2, 0, 0.4, -4);
  wall(2.4, 1, 0.2, 0, 2.9, -4);
  wall(8, 3.4, 0.2, 0, 1.7, 4);
  wall(8, 0.2, 8, 0, 3.4, 0);
  return group;
}

const SET_BUILDERS = {
  zuse_house: buildZuseFamilyHouseScene,
  bar: buildStarterBilliardBarScene, classroom: buildClassroomScene,
  apartment: buildApartmentScene, empty: buildEmptyRoomScene, 'window-room': buildWindowRoom,
};

function initSet3dUi() {
  const host = $('ai-set3d-canvas-wrap');
  const panel = $('ai-set3d-panel');
  if (!host || !panel) return;

  let renderer = null;
  let scene = null;
  let camera = null;
  let controls = null;
  let activeModelGroup = null;
  let editableGroup = null;
  let selectedObj = null;
  let selectionHelper = null;
  let rafId = 0;
  let aspectMode = '16:9';
  let focalMm = 35;
  let charCounter = 0;
  let propCounter = 0;
  let preset = 'zuse_house';
  let lighting = { setup: 'practicals', exposureEV: 0 };

  // Minecraft PointerLock WASD Fly Mode state
  let flyActive = false;
  let flyYaw = 0;
  let flyPitch = 0;
  const flyKeys = new Set();
  let flyHud = null;

  const defaultBookmarks = [
    { name: 'Wide Billiard Bar', pos: [-4.6, 2.0, 4.2], target: [0.6, 1.1, -1.4], focal: 35 },
    { name: 'Bar Counter Two-Shot', pos: [1.8, 1.55, 1.3], target: [2.2, 1.25, -2.0], focal: 50 },
    { name: 'OTS Behind Bar', pos: [0.6, 1.55, -0.6], target: [2.9, 1.3, -2.8], focal: 50 },
    { name: 'Back-Bar Printer Nook', pos: [3.2, 1.55, -2.1], target: [4.85, 1.05, -3.75], focal: 35 },
  ];

  let bookmarks = defaultBookmarks.map(({ name, pos, target, focal }) => ({
    name, position: pos, target, focalMm: focal, aspect: '16:9',
  }));

  function currentCamera() {
    const position = camera.position.toArray();
    const target = flyActive
      ? camera.getWorldDirection(new THREE.Vector3()).add(camera.position).toArray()
      : controls.target.toArray();
    return { position, target, focalMm, aspect: aspectMode };
  }

  function applyCamera(view) {
    focalMm = view.focalMm;
    aspectMode = view.aspect;
    $('ai-set3d-focal').value = String(focalMm);
    $('ai-set3d-aspect').value = aspectMode;
    camera.position.fromArray(view.position);
    controls.target.fromArray(view.target);
    resizeViewport();
    controls.update();
  }

  function applyPreset(key) {
    scene.remove(activeModelGroup);
    preset = key;
    activeModelGroup = SET_BUILDERS[preset]();
    scene.add(activeModelGroup);
    $('ai-set3d-preset').value = key;
  }

  function applyLightingControls() {
    $('ai-set3d-lighting').value = lighting.setup;
    $('ai-set3d-exposure').value = String(lighting.exposureEV);
  }

  function setDefinition() {
    const placements = editableGroup.children.map((obj) => {
      const { kind, pose, palette, gaze } = obj.userData;
      const item = {
        kind, name: obj.name, position: obj.position.toArray(),
        yaw: THREE.MathUtils.euclideanModulo(THREE.MathUtils.radToDeg(obj.rotation.y) + 180, 360) - 180,
      };
      if (kind === 'character') return { ...item, pose, palette, gaze };
      if (kind !== 'light') return item;
      const { referenceWatts, kelvin } = obj.children.find((child) => child.isPointLight).userData;
      return { ...item, watts: referenceWatts, kelvin };
    });
    return { version: 1, preset, camera: currentCamera(), lighting, placements, bookmarks };
  }

  function restoreSet(saved) {
    applyPreset(saved.preset);
    selectedObj = null;
    editableGroup.clear();
    for (const item of saved.placements) {
      const obj = item.kind === 'character' ? createCharacterStandIn(item.palette)
        : item.kind === 'light' ? createEditableLight() : createEditableProp();
      obj.name = item.name;
      obj.position.fromArray(item.position);
      obj.rotation.y = THREE.MathUtils.degToRad(item.yaw);
      editableGroup.add(obj);
      if (item.kind === 'character') {
        obj.userData.gaze = item.gaze;
        setCharacterPose(obj, item.pose);
      } else if (item.kind === 'light' && item.watts != null) {
        const bulb = obj.children.find((child) => child.isPointLight);
        bulb.userData = { referenceWatts: item.watts, kelvin: item.kelvin };
        bulb.intensity = item.watts / 12;
      }
    }
    charCounter = saved.placements.length;
    propCounter = saved.placements.length;
    bookmarks = saved.bookmarks.map((bookmark) => ({ ...bookmark }));
    lighting = { ...saved.lighting };
    applyLightingControls();
    applyCamera(saved.camera);
    renderBookmarks();
    updateSelectionBar();
  }

  function updateSelectionBar() {
    const bar = $('ai-set3d-sel-bar');
    if (!bar) return;
    if (!selectedObj) {
      bar.hidden = true;
      if (selectionHelper && scene) { scene.remove(selectionHelper); selectionHelper = null; }
      return;
    }
    bar.hidden = false;
    $('ai-set3d-sel-name').value = selectedObj.name || 'Object';
    const isChar = selectedObj.userData.kind === 'character';
    $('ai-set3d-look').hidden = !isChar;
    $('ai-set3d-clear-gaze').hidden = !isChar || !selectedObj.userData.gaze;
    const isLight = selectedObj.userData.kind === 'light';
    $('ai-set3d-light-settings').hidden = !isLight;
    if (isLight) {
      const bulb = selectedObj.children.find((child) => child.isPointLight);
      $('ai-set3d-light-watts').value = String(bulb.userData.referenceWatts);
      $('ai-set3d-light-kelvin').value = String(bulb.userData.kelvin);
    }
    $('ai-set3d-pos-x').value = selectedObj.position.x.toFixed(2);
    $('ai-set3d-pos-y').value = selectedObj.position.y.toFixed(2);
    $('ai-set3d-pos-z').value = selectedObj.position.z.toFixed(2);
    $('ai-set3d-rot-y').value = Math.round(THREE.MathUtils.radToDeg(selectedObj.rotation.y));
    const poseBtn = $('ai-set3d-pose-toggle');
    if (poseBtn) {
      poseBtn.hidden = !isChar;
      if (isChar) {
        poseBtn.textContent = selectedObj.userData.pose === 'sitting' ? '🪑 Sitting' : '🧍 Standing';
      }
    }
    if (selectionHelper && scene) scene.remove(selectionHelper);
    selectionHelper = new THREE.BoxHelper(selectedObj, 0x60a5fa);
    scene.add(selectionHelper);
  }

  function enterFlyMode() {
    ensureRenderer();
    if (!renderer || !renderer.domElement.requestPointerLock) return;
    const euler = new THREE.Euler().setFromQuaternion(camera.quaternion, 'YXZ');
    flyYaw = euler.y;
    flyPitch = euler.x;
    renderer.domElement.requestPointerLock();
  }

  function ensureRenderer() {
    if (renderer) return;
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x110e15);
    scene.fog = new THREE.FogExp2(0x110e15, 0.032);

    scene.add(new THREE.AmbientLight(0xffe0c2, 0.6));
    const dir = new THREE.DirectionalLight(0xfff1de, 0.9);
    dir.position.set(3, 6, 4);
    scene.add(dir);

    const grid = new THREE.GridHelper(16, 16, 0x3b3556, 0x221f30);
    grid.position.y = 0.005;
    scene.add(grid);

    activeModelGroup = buildZuseFamilyHouseScene();
    scene.add(activeModelGroup);
    if (Array.isArray(ZUSE_HOUSE_BOOKMARKS)) {
      bookmarks.splice(0, bookmarks.length, ...ZUSE_HOUSE_BOOKMARKS.map((b) => ({ ...b })));
    }

    editableGroup = new THREE.Group();
    editableGroup.name = 'EditablePropsAndCharacters';
    scene.add(editableGroup);

    camera = new THREE.PerspectiveCamera(focalToVfov(focalMm), 16 / 9, 0.1, 120);
    camera.position.set(-4.6, 2.0, 4.2);

    renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    host.innerHTML = '';
    host.appendChild(renderer.domElement);

    flyHud = document.createElement('div');
    flyHud.className = 'set3d-fly-hud';
    flyHud.hidden = true;
    flyHud.textContent = '🎮 Fly Mode: WASD move · Space up · Shift down · Mouse look · Esc exit';
    host.appendChild(flyHud);

    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.target.set(0.6, 1.1, -1.4);
    controls.update();

    // Double-click canvas -> Minecraft WASD Fly Mode
    renderer.domElement.addEventListener('dblclick', () => enterFlyMode());

    // Raycast click-to-select editable objects (Character Stand-Ins, Props, Lights)
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downPos = null;
    renderer.domElement.addEventListener('pointerdown', (ev) => {
      if (flyActive) return;
      downPos = { x: ev.clientX, y: ev.clientY };
    });
    renderer.domElement.addEventListener('pointerup', (ev) => {
      if (flyActive || !downPos) return;
      if (Math.hypot(ev.clientX - downPos.x, ev.clientY - downPos.y) > 5) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(editableGroup.children, true);
      if (hits.length) {
        let obj = hits[0].object;
        while (obj && obj.parent && obj.parent !== editableGroup) obj = obj.parent;
        selectedObj = obj;
      } else {
        selectedObj = null;
      }
      updateSelectionBar();
    });

    document.addEventListener('pointerlockchange', () => {
      flyActive = document.pointerLockElement === renderer.domElement;
      controls.enabled = !flyActive;
      if (flyHud) flyHud.hidden = !flyActive;
      if (!flyActive) {
        flyKeys.clear();
        // Sync OrbitControls target 3m ahead of camera so orbit resumes seamlessly
        const forward = new THREE.Vector3(0, 0, -3).applyQuaternion(camera.quaternion);
        controls.target.copy(camera.position).add(forward);
        controls.update();
      }
    });

    document.addEventListener('mousemove', (ev) => {
      if (!flyActive) return;
      flyYaw -= ev.movementX * 0.0022;
      flyPitch = Math.max(-Math.PI / 2 + 0.05, Math.min(Math.PI / 2 - 0.05, flyPitch - ev.movementY * 0.0022));
      camera.quaternion.setFromEuler(new THREE.Euler(flyPitch, flyYaw, 0, 'YXZ'));
    });

    window.addEventListener('keydown', (ev) => {
      if (!flyActive) return;
      flyKeys.add(ev.code);
      if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'ShiftLeft', 'ShiftRight'].includes(ev.code)) {
        ev.preventDefault();
      }
    });
    window.addEventListener('keyup', (ev) => { flyKeys.delete(ev.code); });

    resizeViewport();
    renderBookmarks();

    let lastTs = performance.now();
    const tick = (now) => {
      rafId = requestAnimationFrame(tick);
      const dt = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;
      if (panel.hidden) return;
      if (flyActive) {
        const speed = 4.2 * dt;
        const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
        fwd.y = 0;
        if (fwd.lengthSq() > 1e-6) fwd.normalize();
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
        right.y = 0;
        if (right.lengthSq() > 1e-6) right.normalize();
        if (flyKeys.has('KeyW')) camera.position.addScaledVector(fwd, speed);
        if (flyKeys.has('KeyS')) camera.position.addScaledVector(fwd, -speed);
        if (flyKeys.has('KeyD')) camera.position.addScaledVector(right, speed);
        if (flyKeys.has('KeyA')) camera.position.addScaledVector(right, -speed);
        if (flyKeys.has('Space')) camera.position.y += speed;
        if (flyKeys.has('ShiftLeft') || flyKeys.has('ShiftRight')) camera.position.y = Math.max(0.2, camera.position.y - speed);
      } else {
        controls.update();
      }
      if (selectionHelper) selectionHelper.update();
      renderer.render(scene, camera);
    };
    tick(performance.now());
  }

  function resizeViewport() {
    if (!renderer || !camera) return;
    const w = Math.max(320, host.clientWidth || 720);
    const h = aspectMode === '9:16'
      ? Math.min(440, Math.round(w * 0.72))
      : (aspectMode === '1:1' ? Math.min(440, Math.round(w * 0.62)) : Math.round(w * 9 / 16));
    const targetAspect = aspectMode === '9:16' ? 9 / 16 : (aspectMode === '1:1' ? 1 : 16 / 9);
    const cw = aspectMode === '16:9' ? w : Math.round(h * targetAspect);
    renderer.setSize(cw, h, false);
    renderer.domElement.style.width = `${cw}px`;
    renderer.domElement.style.height = `${h}px`;
    camera.aspect = targetAspect;
    camera.fov = focalToVfov(focalMm);
    camera.updateProjectionMatrix();
  }

  function renderBookmarks() {
    const el = $('ai-set3d-cams');
    if (!el) return;
    el.innerHTML = bookmarks.map((b, idx) => `
      <button type="button" class="pa-master-pill" data-set3d-cam="${idx}" title="${b.focalMm}mm">🎥 ${esc(b.name)}</button>
    `).join('');
  }

  function applyBookmark(idx) {
    const b = bookmarks[idx];
    if (!b || !camera || !controls) return;
    applyCamera(b);
  }

  function loadGlbFile(file) {
    if (!file) return;
    ensureRenderer();
    const url = URL.createObjectURL(file);
    const loader = new GLTFLoader();
    const status = $('ai-set3d-status');
    if (status) status.textContent = `Loading 3D set "${file.name}"…`;
    loader.load(url, (gltf) => {
      URL.revokeObjectURL(url);
      if (activeModelGroup) scene.remove(activeModelGroup);
      preset = null;
      activeModelGroup = gltf.scene || gltf.scenes[0];
      activeModelGroup.name = file.name.replace(/\.[^.]+$/, '');
      const box = new THREE.Box3().setFromObject(activeModelGroup);
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z, 0.001);
      const scale = 10 / maxDim;
      activeModelGroup.scale.setScalar(scale);
      activeModelGroup.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
      scene.add(activeModelGroup);
      camera.position.set(0, 2.2, 6.5);
      controls.target.set(0, 1.2, 0);
      controls.update();
      if (status) status.textContent = `Loaded 3D set "${file.name}" — double-click to fly or click 📸 Snap → BG.`;
    }, undefined, (err) => {
      URL.revokeObjectURL(url);
      if (status) status.textContent = `Failed to load 3D file: ${err?.message || err}`;
    });
  }

  async function refreshCoverageAngles() {
    const grid = $('ai-set3d-angles');
    const api = window.zaudeAI;
    if (!grid || !api || !api.listCoverageAngles) return;
    const res = await api.listCoverageAngles();
    const list = (res && Array.isArray(res.angles)) ? res.angles : [];
    if (!list.length) {
      grid.innerHTML = `<div class="muted" style="font-size:11px">No saved 3D snapshots or Coverage angles yet. Snap an angle above or run 8-View Coverage.</div>`;
      return;
    }
    grid.innerHTML = list.slice(0, 16).map((a) => `
      <button type="button" class="set3d-angle-card" data-angle-path="${esc(a.path)}" data-angle-url="${esc(a.url || '')}" title="Click to set as BG Picture (${esc(a.name)})">
        <img src="${esc(a.url || '')}" alt="${esc(a.name)}" loading="lazy">
        <span>${esc(a.name.replace(/\.[^.]+$/, '').slice(0, 22))}</span>
      </button>
    `).join('');
  }

  async function snapToSlot(slotName) {
    ensureRenderer();
    if (selectionHelper) selectionHelper.visible = false;
    renderer.render(scene, camera);
    const dataUrl = renderer.domElement.toDataURL('image/png');
    if (selectionHelper) selectionHelper.visible = true;
    const api = window.zaudeAI;
    const status = $('ai-set3d-status');
    if (!api || !api.saveSetSnapshot) return;
    const res = await api.saveSetSnapshot({ dataUrl, label: `set3d_${focalMm}mm` });
    if (!res || !res.ok) {
      if (status) status.textContent = `Snapshot failed: ${res?.error || 'unknown error'}`;
      return;
    }
    if (window.__zaudeSetMediaSlot) {
      window.__zaudeSetMediaSlot(slotName, res.path, res.url);
    }
    if (status) status.textContent = `📸 Snapped ${focalMm}mm angle -> ${slotName === 'firstFrame' ? 'First Frame' : 'BG Picture'} (${res.name})`;
    refreshCoverageAngles();
  }

  // Bind controls
  const fileIn = $('ai-set3d-file');
  if (fileIn) fileIn.addEventListener('change', () => loadGlbFile(fileIn.files && fileIn.files[0]));
  $('ai-set3d-lighting').addEventListener('change', (e) => {
    lighting = { ...lighting, setup: e.target.value };
  });
  $('ai-set3d-exposure').addEventListener('change', (e) => {
    lighting = { ...lighting, exposureEV: THREE.MathUtils.clamp(Number(e.target.value) || 0, -4, 4) };
    applyLightingControls();
  });
  $('ai-set3d-sel-name').addEventListener('change', (e) => {
    if (!selectedObj) return;
    selectedObj.name = e.target.value.trim() || selectedObj.name;
    e.target.value = selectedObj.name;
  });
  for (const [id, key] of [['ai-set3d-light-watts', 'referenceWatts'], ['ai-set3d-light-kelvin', 'kelvin']]) {
    $(id).addEventListener('change', (e) => {
      if (selectedObj?.userData.kind !== 'light') return;
      const bulb = selectedObj.children.find((child) => child.isPointLight);
      const field = e.target;
      const value = field.valueAsNumber;
      if (Number.isFinite(value)) bulb.userData[key] = THREE.MathUtils.clamp(value, Number(field.min), Number(field.max));
      bulb.intensity = bulb.userData.referenceWatts / 12;
      field.value = String(bulb.userData[key]);
    });
  }

  const presetSel = $('ai-set3d-preset');
  if (presetSel) {
    presetSel.addEventListener('change', () => {
      ensureRenderer();
      applyPreset(presetSel.value);
      if (preset === 'window-room') {
        applyCamera({ position: [2.7, 1.6, 3.3], target: [0, 1.1, -1.7], focalMm: 28, aspect: aspectMode });
        lighting = { setup: 'daylight', exposureEV: 0 };
        applyLightingControls();
      }
      const status = $('ai-set3d-status');
      if (status) status.textContent = `Loaded 3D Set preset: ${activeModelGroup.name}`;
    });
  }

  const focalSel = $('ai-set3d-focal');
  if (focalSel) {
    focalSel.addEventListener('change', () => {
      focalMm = Number(focalSel.value) || 35;
      resizeViewport();
    });
  }
  const aspSel = $('ai-set3d-aspect');
  if (aspSel) {
    aspSel.addEventListener('change', () => {
      aspectMode = ['16:9', '1:1', '9:16'].includes(aspSel.value) ? aspSel.value : '16:9';
      resizeViewport();
    });
  }

  // Selected object XYZ & Rot inputs
  ['ai-set3d-pos-x', 'ai-set3d-pos-y', 'ai-set3d-pos-z', 'ai-set3d-rot-y'].forEach((id) => {
    const inp = $(id);
    if (!inp) return;
    inp.addEventListener('input', () => {
      if (!selectedObj) return;
      selectedObj.position.set(
        Number($('ai-set3d-pos-x').value) || 0,
        Number($('ai-set3d-pos-y').value) || 0,
        Number($('ai-set3d-pos-z').value) || 0,
      );
      selectedObj.rotation.y = THREE.MathUtils.degToRad(Number($('ai-set3d-rot-y').value) || 0);
      if (selectedObj.userData.kind === 'character') updateCharacterGaze(selectedObj);
      if (selectionHelper) selectionHelper.update();
    });
  });

  panel.addEventListener('click', (e) => {
    const camBtn = e.target.closest('[data-set3d-cam]');
    if (camBtn) { applyBookmark(Number(camBtn.dataset.set3dCam)); return; }

    const status = $('ai-set3d-status');
    if (e.target.closest('#ai-set3d-check-blocking')) {
      ensureRenderer();
      const count = editableGroup.children.filter((item) => item.userData.kind === 'character').length;
      if (!count) {
        status.textContent = 'Add a character stand-in to check blocking.';
        return;
      }
      const issues = inspectBlocking(activeModelGroup, editableGroup);
      status.textContent = issues.length
        ? issues.map(({ name, reason }) => `${name} · ${reason}`).join(' · ')
        : 'Foot support and assigned gaze paths cleared the geometry check.';
      return;
    }
    if (e.target.closest('#ai-set3d-save-set')) {
      ensureRenderer();
      const definition = setDefinition();
      if (!validSetState(definition)) {
        status.textContent = preset
          ? 'This set has an invalid camera or exceeds the supported placement limits.'
          : 'Project set storage supports built-in presets. Imported geometry remains available for snapshots.';
        return;
      }
      window.__zaudeSaveProjectSet?.(definition);
      status.textContent = 'Set stored in this project. Save the .zd file to carry it with the timeline.';
      return;
    }
    if (e.target.closest('#ai-set3d-load-set')) {
      const definition = window.__zaudeGetProjectSet?.();
      if (!validSetState(definition)) {
        status.textContent = 'This project has no saved set.';
        return;
      }
      ensureRenderer();
      restoreSet(definition);
      status.textContent = 'Loaded the project set, placements, lighting and camera bookmarks.';
      return;
    }
    const lightingButton = e.target.closest('#ai-set3d-render-lighting');
    if (lightingButton) {
      if (!window.zaudeAI?.renderLightingReference) {
        status.textContent = 'Rendering lighting references requires the desktop app.';
        return;
      }
      ensureRenderer();
      const slot = $('ai-set3d-lighting-slot').value;
      lightingButton.disabled = true;
      status.textContent = 'Rendering a Blender lighting reference…';
      (async () => {
        try {
          const definition = buildLightingReference({
            groups: [activeModelGroup, editableGroup], camera: currentCamera(), lighting,
          });
          const result = await window.zaudeAI.renderLightingReference(definition);
          if (!result?.ok) throw new Error(result?.error || 'The reference render failed.');
          window.__zaudeSetMediaSlot?.(slot, result.path, result.url);
          status.textContent = `Blender lighting reference set as the ${slot === 'firstFrame' ? 'first frame' : 'background picture'}.`;
          refreshCoverageAngles();
        } catch (error) {
          status.textContent = error.message;
        } finally {
          lightingButton.disabled = false;
        }
      })();
      return;
    }

    if (e.target.closest('#ai-set3d-add-char')) {
      ensureRenderer();
      const ch = createCharacterStandIn(charCounter++);
      editableGroup.add(ch);
      selectedObj = ch;
      updateSelectionBar();
      const status = $('ai-set3d-status');
      if (status) status.textContent = `Added ${ch.name} (white visor = Front Face). Adjust XYZ / Rot° or toggle Standing/Sitting.`;
      return;
    }
    if (e.target.closest('#ai-set3d-add-prop')) {
      ensureRenderer();
      const prop = createEditableProp();
      prop.name = `Prop ${++propCounter}`;
      editableGroup.add(prop);
      selectedObj = prop;
      updateSelectionBar();
      return;
    }
    if (e.target.closest('#ai-set3d-add-light')) {
      ensureRenderer();
      const g = createEditableLight();
      g.name = `Light ${++propCounter}`;
      editableGroup.add(g);
      selectedObj = g;
      updateSelectionBar();
      return;
    }
    if (e.target.closest('#ai-set3d-pose-toggle') && selectedObj) {
      const nextPose = selectedObj.userData.pose === 'sitting' ? 'standing' : 'sitting';
      setCharacterPose(selectedObj, nextPose);
      updateSelectionBar();
      return;
    }
    const gazeButton = e.target.closest('#ai-set3d-look, #ai-set3d-clear-gaze');
    if (gazeButton && selectedObj?.userData.kind === 'character') {
      selectedObj.userData.gaze = gazeButton.id === 'ai-set3d-look' ? currentCamera().target : null;
      updateCharacterGaze(selectedObj);
      updateSelectionBar();
      return;
    }
    if (e.target.closest('#ai-set3d-del-obj') && selectedObj && editableGroup) {
      editableGroup.remove(selectedObj);
      selectedObj = null;
      updateSelectionBar();
      return;
    }
    if (e.target.closest('#ai-set3d-fly-btn')) {
      enterFlyMode();
      return;
    }
    if (e.target.closest('#ai-set3d-save-cam')) {
      ensureRenderer();
      const idx = bookmarks.length + 1;
      bookmarks.push({
        name: `Cam ${idx} (${focalMm}mm)`,
        ...currentCamera(),
      });
      renderBookmarks();
      return;
    }
    if (e.target.closest('#ai-set3d-snap-bg')) { snapToSlot('backgroundImage'); return; }
    if (e.target.closest('#ai-set3d-snap-first')) { snapToSlot('firstFrame'); return; }

    // Merged 8-View Coverage from a single photo
    if (e.target.closest('#ai-set3d-run-coverage')) {
      (async () => {
        const api = window.zaudeAI;
        const status = $('ai-set3d-status');
        if (!api || !api.mannimmatePickFile || !api.mannimmateRun) return;
        const chosen = await api.mannimmatePickFile('image');
        if (!chosen || !chosen.path) return;
        if (status) status.textContent = `📷 Generating 8 Coverage angles from "${chosen.path.split(/[\\/]/).pop()}"…`;
        const form = $('t2v-form');
        await api.mannimmateRun({
          mode: 'coverage',
          image: chosen.path,
          mannimmateDir: form && form.elements.mannimmateDir ? form.elements.mannimmateDir.value.trim() : '',
        });
      })();
      return;
    }

    if (e.target.closest('#ai-set3d-build-locref')) {
      (async () => {
        const api = window.zaudeAI;
        const status = $('ai-set3d-status');
        if (!api || !api.saveSetSnapshot || !api.buildLocationRefMod) return;
        ensureRenderer();
        const setName = (activeModelGroup && activeModelGroup.name) ? activeModelGroup.name : 'set3d_room';
        if (status) status.textContent = `📸 Capturing 8 orbit views of "${setName}" for zero-training Location RefMod…`;
        const savedPos = camera.position.clone();
        const savedTarget = controls.target.clone();
        const radius = Math.max(2.5, savedPos.distanceTo(savedTarget));
        const elevY = Math.max(1.3, savedPos.y);
        const imagePaths = [];
        for (let i = 0; i < 8; i++) {
          const theta = (i / 8) * Math.PI * 2;
          camera.position.set(savedTarget.x + Math.cos(theta) * radius, elevY, savedTarget.z + Math.sin(theta) * radius);
          camera.lookAt(savedTarget);
          renderer.render(scene, camera);
          const dataUrl = renderer.domElement.toDataURL('image/png');
          const snap = await api.saveSetSnapshot({ dataUrl, label: `${setName}_v${i + 1}` });
          if (snap && snap.ok && snap.path) imagePaths.push(snap.path);
        }
        camera.position.copy(savedPos);
        controls.target.copy(savedTarget);
        controls.update();
        renderer.render(scene, camera);

        if (status) status.textContent = `🧬 Encoding Location RefMod from ${imagePaths.length} views on ComfyUI…`;
        const res = await api.buildLocationRefMod({ name: setName, imagePaths });
        if (!res || !res.ok) {
          if (status) status.textContent = `Location RefMod failed: ${(res && res.error) || 'unknown error'}`;
          return;
        }
        const bgSel = $('ai-bg-refmod');
        if (bgSel && res.refmodFile) {
          const opt = document.createElement('option');
          opt.value = res.refmodFile;
          opt.textContent = `🏛️ ${res.modName} (Location RefMod)`;
          bgSel.appendChild(opt);
          bgSel.value = res.refmodFile;
        }
        if (status) status.textContent = `✅ Built Location RefMod "${res.refmodFile}" (${res.viewsUsed} views)!`;
        refreshCoverageAngles();
      })();
      return;
    }
    if (e.target.closest('#ai-set3d-refresh-angles')) { refreshCoverageAngles(); return; }
    const angleCard = e.target.closest('.set3d-angle-card');
    if (angleCard && window.__zaudeSetMediaSlot) {
      window.__zaudeSetMediaSlot('backgroundImage', angleCard.dataset.anglePath, angleCard.dataset.angleUrl);
      const status = $('ai-set3d-status');
      if (status) status.textContent = `🌆 Set BG Picture to "${angleCard.textContent.trim()}" — switch to RefMod / Stylize to render!`;
    }
  });

  document.addEventListener('click', (e) => {
    const tabBtn = e.target.closest('#ai-mode-tabs button[data-ai-mode="set3d"]');
    if (tabBtn) {
      setTimeout(() => {
        ensureRenderer();
        resizeViewport();
        refreshCoverageAngles();
      }, 40);
    }
  });
  window.addEventListener('resize', () => { if (!panel.hidden) resizeViewport(); });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initSet3dUi);
} else {
  initSet3dUi();
}
