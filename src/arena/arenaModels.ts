import * as THREE from 'three';
import { QiAuraParticleSystem } from '../avatarQiParticles.ts';
import { applyVfxConfigToAuraParams, getActiveVfxConfig } from '../vfxConfig.ts';
import { ARENA_MAPS, arenaTerrainHeightAt, type ArenaObstacleDef } from './arenaMaps.ts';
import type { ArenaFactionId, ArenaFighterState, ArenaMapId } from './arenaTypes.ts';

const ZERO_LOCAL_ANCHOR = [new THREE.Vector3(0, 0.08, 0)] as const;

export interface ArenaDuelistRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  auraRing: THREE.Mesh;
  guardDome: THREE.Mesh;
  muzzleFlash: THREE.Mesh;
  haloOrCape: THREE.Object3D;
  qiAura: QiAuraParticleSystem;
  bodyMaterials: THREE.MeshStandardMaterial[];
  faction: ArenaFactionId;
  walkPhase: number;
}

export interface ArenaMapSceneHandle {
  group: THREE.Group;
  particles: THREE.Points;
  brazierFlames: THREE.Mesh[];
  textures: THREE.Texture[];
  dispose: () => void;
}

function seededRand(seed: number): () => number {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

export function createArenaGroundTexture(mapId: ArenaMapId): THREE.CanvasTexture {
  const map = ARENA_MAPS[mapId];
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rand = seededRand(mapId === 'crimson_graveyard' ? 77123 : 33911);

  const primary = new THREE.Color(map.groundPrimaryHex);
  const secondary = new THREE.Color(map.groundSecondaryHex);
  const accent = new THREE.Color(map.groundAccentHex);

  ctx.fillStyle = `#${primary.getHexString()}`;
  ctx.fillRect(0, 0, size, size);

  // Organic soil / buried earth mottling
  for (let i = 0; i < 650; i += 1) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 6 + rand() * 34;
    const c = rand() > 0.35 ? secondary : accent;
    ctx.fillStyle = `rgba(${Math.round(c.r * 255)}, ${Math.round(c.g * 255)}, ${Math.round(c.b * 255)}, ${0.08 + rand() * 0.16})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Cracked buried mineral / bone flecks for crimson graveyard & other maps
  for (let i = 0; i < 1400; i += 1) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 1 + rand() * 3.5;
    const h = 1 + rand() * 2.5;
    ctx.fillStyle =
      mapId === 'crimson_graveyard' && rand() > 0.85
        ? 'rgba(235, 224, 210, 0.22)'
        : rand() > 0.5
          ? 'rgba(0, 0, 0, 0.22)'
          : 'rgba(255, 210, 200, 0.09)';
    ctx.fillRect(x, y, w, h);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(20, 20);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Composite 12+ part Human Cultivator warrior rig with Runic Hand Cannon,
 * Dou Qi blade gauntlet, flowing crimson cloak, and Jade Aegis shield dome.
 */
export function createHumanDuelistRig(pixelRatio = 1): ArenaDuelistRig {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const skinMat = new THREE.MeshStandardMaterial({ color: 0xe6b992, roughness: 0.6, metalness: 0.04 });
  const tunicMat = new THREE.MeshStandardMaterial({ color: 0x164e44, roughness: 0.72, metalness: 0.12 });
  const armorGoldMat = new THREE.MeshStandardMaterial({ color: 0xf2c14e, roughness: 0.24, metalness: 0.88 });
  const cloakMat = new THREE.MeshStandardMaterial({
    color: 0xb91c1c,
    roughness: 0.8,
    metalness: 0.05,
    side: THREE.DoubleSide,
  });
  const bootMat = new THREE.MeshStandardMaterial({ color: 0x2b221e, roughness: 0.76, metalness: 0.1 });
  const steelMat = new THREE.MeshStandardMaterial({ color: 0x3b4859, roughness: 0.28, metalness: 0.86 });
  const qiGlowMat = new THREE.MeshStandardMaterial({
    color: 0x5eead4,
    emissive: 0x14b8a6,
    emissiveIntensity: 1.5,
    roughness: 0.2,
  });

  // Legs
  const buildLeg = (side: -1 | 1) => {
    const leg = new THREE.Group();
    leg.position.set(side * 0.2, 1.05, 0);
    const thigh = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.11, 0.56, 8), bootMat);
    thigh.position.y = -0.28;
    const shin = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.09, 0.52, 8), tunicMat);
    shin.position.y = -0.76;
    const boot = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.16, 0.34), armorGoldMat);
    boot.position.set(0, -0.97, 0.05);
    leg.add(thigh, shin, boot);
    return leg;
  };
  const leftLeg = buildLeg(-1);
  const rightLeg = buildLeg(1);
  bodyGroup.add(leftLeg, rightLeg);

  // Torso & Chestplate
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.24, 0.86, 10), tunicMat);
  torso.scale.set(1.15, 1, 0.8);
  torso.position.y = 1.48;
  bodyGroup.add(torso);

  const breastPlate = new THREE.Mesh(new THREE.OctahedronGeometry(0.18, 0), armorGoldMat);
  breastPlate.scale.set(1.3, 1.15, 0.55);
  breastPlate.position.set(0, 1.62, 0.24);
  bodyGroup.add(breastPlate);

  // Head + Topknot Crown
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 10), skinMat);
  head.position.set(0, 2.16, 0.02);
  const hair = new THREE.Mesh(new THREE.SphereGeometry(0.255, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.62), bootMat);
  hair.position.set(0, 2.2, -0.02);
  const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.11, 0.16, 6), armorGoldMat);
  crown.position.set(0, 2.46, -0.02);
  bodyGroup.add(head, hair, crown);

  // Flowing Expedition Cloak
  const cloakShape = new THREE.Shape();
  cloakShape.moveTo(-0.3, 0);
  cloakShape.lineTo(0.3, 0);
  cloakShape.lineTo(0.48, -1.32);
  cloakShape.quadraticCurveTo(0, -1.48, -0.48, -1.32);
  cloakShape.closePath();
  const cloak = new THREE.Mesh(new THREE.ExtrudeGeometry(cloakShape, { depth: 0.03, bevelEnabled: false }), cloakMat);
  cloak.position.set(0, 1.88, -0.22);
  cloak.rotation.x = 0.18;
  bodyGroup.add(cloak);

  // Left Arm + Jade Spirit Blade
  const leftArm = new THREE.Group();
  leftArm.position.set(-0.44, 1.82, 0);
  const lPauldron = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 8), armorGoldMat);
  const lLimb = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.075, 0.72, 8), tunicMat);
  lLimb.position.y = -0.36;
  const qiBlade = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.78, 0.16), qiGlowMat);
  qiBlade.position.set(0, -0.78, 0.25);
  qiBlade.rotation.x = 0.85;
  leftArm.add(lPauldron, lLimb, qiBlade);
  bodyGroup.add(leftArm);

  // Right Arm + Runic Hand Cannon
  const rightArm = new THREE.Group();
  rightArm.position.set(0.44, 1.82, 0);
  const rPauldron = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 8), armorGoldMat);
  const rLimb = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.075, 0.72, 8), tunicMat);
  rLimb.position.y = -0.36;
  const cannonBody = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.14, 0.64), steelMat);
  cannonBody.position.set(0, -0.68, 0.28);
  const cannonTrim = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.24, 8), armorGoldMat);
  cannonTrim.rotation.x = Math.PI / 2;
  cannonTrim.position.set(0, -0.68, 0.56);
  const muzzleFlash = new THREE.Mesh(
    new THREE.ConeGeometry(0.15, 0.42, 6),
    new THREE.MeshBasicMaterial({
      color: 0xffd166,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  muzzleFlash.rotation.x = Math.PI / 2;
  muzzleFlash.position.set(0, -0.68, 0.82);
  muzzleFlash.visible = false;
  rightArm.rotation.x = -Math.PI * 0.34;
  rightArm.add(rPauldron, rLimb, cannonBody, cannonTrim, muzzleFlash);
  bodyGroup.add(rightArm);

  // Ground Aura Ring & Guard Dome
  const auraRing = new THREE.Mesh(
    new THREE.RingGeometry(0.95, 1.22, 32),
    new THREE.MeshBasicMaterial({
      color: 0xf2c14e,
      transparent: true,
      opacity: 0.65,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  auraRing.rotation.x = -Math.PI / 2;
  auraRing.position.y = 0.06;
  root.add(auraRing);

  const guardDome = new THREE.Mesh(
    new THREE.SphereGeometry(1.42, 16, 12),
    new THREE.MeshBasicMaterial({
      color: 0x38e8ff,
      transparent: true,
      opacity: 0.28,
      wireframe: true,
      depthWrite: false,
    }),
  );
  guardDome.position.y = 1.3;
  guardDome.visible = false;
  root.add(guardDome);

  root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh && obj !== auraRing && obj !== guardDome && obj !== muzzleFlash) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });

  const qiAura = new QiAuraParticleSystem(104, pixelRatio, 7103);
  root.add(qiAura.points);

  return {
    root,
    bodyGroup,
    leftArm,
    rightArm,
    leftLeg,
    rightLeg,
    auraRing,
    guardDome,
    muzzleFlash,
    haloOrCape: cloak,
    qiAura,
    bodyMaterials: [skinMat, tunicMat, armorGoldMat, cloakMat, bootMat, steelMat, qiGlowMat],
    faction: 'human',
    walkPhase: 0,
  };
}

/**
 * Composite 12+ part Hall of Soul Protector rig with horned porcelain spirit mask,
 * tattered void cloak, rotating runic bone halo, chained soul-bell lantern, and spectral scythe.
 */
export function createSoulHallDuelistRig(pixelRatio = 1): ArenaDuelistRig {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const cloakMat = new THREE.MeshStandardMaterial({
    color: 0x181028,
    roughness: 0.82,
    metalness: 0.18,
    transparent: true,
    opacity: 0.96,
    side: THREE.DoubleSide,
  });
  const boneMat = new THREE.MeshStandardMaterial({ color: 0xe5e7eb, roughness: 0.36, metalness: 0.16 });
  const ironMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.4, metalness: 0.84 });
  const crimsonMat = new THREE.MeshStandardMaterial({
    color: 0xf43f5e,
    emissive: 0xe11d48,
    emissiveIntensity: 1.8,
    roughness: 0.18,
  });
  const violetMat = new THREE.MeshStandardMaterial({
    color: 0xc084fc,
    emissive: 0x9333ea,
    emissiveIntensity: 1.5,
    roughness: 0.22,
  });

  // Spectral Legs / Lower Cloak Stride
  const buildLeg = (side: -1 | 1) => {
    const leg = new THREE.Group();
    leg.position.set(side * 0.2, 1.0, 0);
    const shin = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.96, 6), cloakMat);
    shin.position.y = -0.48;
    leg.add(shin);
    return leg;
  };
  const leftLeg = buildLeg(-1);
  const rightLeg = buildLeg(1);
  bodyGroup.add(leftLeg, rightLeg);

  // Tattered Mantle & Glowing Soul Core
  const robe = new THREE.Mesh(new THREE.ConeGeometry(0.66, 1.65, 8, 1, true), cloakMat);
  robe.position.y = 1.05;
  bodyGroup.add(robe);

  const chest = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.44, 0.82, 6), cloakMat);
  chest.position.y = 1.68;
  bodyGroup.add(chest);

  const soulCore = new THREE.Mesh(new THREE.OctahedronGeometry(0.22, 0), crimsonMat);
  soulCore.position.set(0, 1.66, 0.3);
  bodyGroup.add(soulCore);

  // Hood, Horned Porcelain Mask & Crimson Eyes
  const hood = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.78, 6), cloakMat);
  hood.position.set(0, 2.38, -0.05);
  hood.rotation.x = 0.2;
  const mask = new THREE.Mesh(new THREE.OctahedronGeometry(0.24, 0), boneMat);
  mask.scale.set(0.84, 1.15, 0.72);
  mask.position.set(0, 2.24, 0.22);
  bodyGroup.add(hood, mask);

  for (const side of [-1, 1]) {
    const horn = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.46, 5), ironMat);
    horn.position.set(side * 0.2, 2.66, 0.1);
    horn.rotation.z = side * -0.35;
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), crimsonMat);
    eye.position.set(side * 0.09, 2.27, 0.37);
    const pauldron = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.22, 0.42), boneMat);
    pauldron.position.set(side * 0.46, 1.98, 0);
    pauldron.rotation.z = side * -0.26;
    bodyGroup.add(horn, eye, pauldron);
  }

  // Orbiting Bone Halo behind back
  const haloRing = new THREE.Mesh(new THREE.TorusGeometry(0.68, 0.045, 8, 24), violetMat);
  haloRing.position.set(0, 2.18, -0.3);
  bodyGroup.add(haloRing);

  // Left Arm + Chained Soul Lantern
  const leftArm = new THREE.Group();
  leftArm.position.set(-0.48, 1.92, 0);
  const lLimb = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.06, 0.65, 7), cloakMat);
  lLimb.position.y = -0.32;
  const lanternCap = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.22, 6), ironMat);
  lanternCap.position.set(0, -0.74, 0.18);
  const lanternFlame = new THREE.Mesh(new THREE.OctahedronGeometry(0.12, 0), violetMat);
  lanternFlame.position.set(0, -0.9, 0.18);
  leftArm.add(lLimb, lanternCap, lanternFlame);
  bodyGroup.add(leftArm);

  // Right Arm + Crimson Soul Reaper Scythe
  const rightArm = new THREE.Group();
  rightArm.position.set(0.48, 1.92, 0);
  const rLimb = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.06, 0.65, 7), cloakMat);
  rLimb.position.y = -0.32;
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 1.85, 8), ironMat);
  shaft.rotation.x = Math.PI * 0.42;
  shaft.position.set(0, -0.62, 0.42);
  const scytheBlade = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.78, 5), crimsonMat);
  scytheBlade.rotation.z = Math.PI * 0.56;
  scytheBlade.position.set(-0.28, -0.45, 1.18);
  const muzzleFlash = new THREE.Mesh(
    new THREE.SphereGeometry(0.22, 8, 8),
    new THREE.MeshBasicMaterial({
      color: 0xe11d48,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  muzzleFlash.position.set(0, -0.6, 0.95);
  muzzleFlash.visible = false;
  rightArm.rotation.x = -Math.PI * 0.25;
  rightArm.add(rLimb, shaft, scytheBlade, muzzleFlash);
  bodyGroup.add(rightArm);

  const auraRing = new THREE.Mesh(
    new THREE.RingGeometry(1.0, 1.32, 32),
    new THREE.MeshBasicMaterial({
      color: 0xe11d48,
      transparent: true,
      opacity: 0.65,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  auraRing.rotation.x = -Math.PI / 2;
  auraRing.position.y = 0.06;
  root.add(auraRing);

  const guardDome = new THREE.Mesh(
    new THREE.IcosahedronGeometry(1.48, 1),
    new THREE.MeshBasicMaterial({
      color: 0xc084fc,
      transparent: true,
      opacity: 0.3,
      wireframe: true,
      depthWrite: false,
    }),
  );
  guardDome.position.y = 1.35;
  guardDome.visible = false;
  root.add(guardDome);

  root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh && obj !== auraRing && obj !== guardDome && obj !== muzzleFlash) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });

  const qiAura = new QiAuraParticleSystem(112, pixelRatio, 8821);
  root.add(qiAura.points);

  return {
    root,
    bodyGroup,
    leftArm,
    rightArm,
    leftLeg,
    rightLeg,
    auraRing,
    guardDome,
    muzzleFlash,
    haloOrCape: haloRing,
    qiAura,
    bodyMaterials: [cloakMat, boneMat, ironMat, crimsonMat, violetMat],
    faction: 'soul_hall',
    walkPhase: 0,
  };
}

export function updateDuelistRigFromState(
  rig: ArenaDuelistRig,
  state: ArenaFighterState,
  dt: number,
  timeSec: number,
): void {
  rig.root.position.set(state.x, state.y, state.z);
  rig.root.rotation.y = state.heading;

  const speed = Math.hypot(state.vx, state.vz);
  if (speed > 0.6) {
    rig.walkPhase += dt * (4.5 + speed * 0.45);
  }
  const stride = speed > 0.6 ? Math.sin(rig.walkPhase) * 0.55 : 0;

  rig.leftLeg.rotation.x = stride;
  rig.rightLeg.rotation.x = -stride;
  rig.leftArm.rotation.x = -stride * 0.65;

  const baseRightArmX = rig.faction === 'human' ? -Math.PI * 0.34 : -Math.PI * 0.25;
  const attackSwing = state.attackAnimTimer > 0 ? Math.sin((state.attackAnimTimer / 0.32) * Math.PI) * 0.65 : 0;
  rig.rightArm.rotation.x = baseRightArmX - attackSwing;
  rig.muzzleFlash.visible = state.attackAnimTimer > 0.2;

  if (rig.faction === 'soul_hall') {
    rig.haloOrCape.rotation.z = timeSec * 1.4;
    rig.bodyGroup.position.y = Math.sin(timeSec * 2.8) * 0.08;
  } else {
    rig.haloOrCape.rotation.x = 0.18 + Math.min(0.42, speed * 0.025);
    rig.bodyGroup.position.y = Math.abs(stride) * 0.06;
  }

  rig.guardDome.visible = state.guardActiveTimer > 0;
  if (rig.guardDome.visible) {
    rig.guardDome.rotation.y += dt * 2.4;
  }

  rig.auraRing.visible = state.alive;
  rig.bodyGroup.visible = state.alive;

  // Dynamic GPU Qi Aura particles around Human Cultivator / Hall of Soul Protector
  const isHuman = rig.faction === 'human';
  rig.qiAura.update(
    applyVfxConfigToAuraParams(
      {
        dt,
        timeSec,
        trailAnchors: ZERO_LOCAL_ANCHOR,
        trailCount: 1,
        primaryColorHex: isHuman
          ? (state.guardActiveTimer > 0 ? 0x38e8ff : 0xf2c14e)
          : 0xe11d48,
        secondaryColorHex: isHuman ? 0x3de095 : 0xc084fc,
        humanBlend: 1.0,
        density: state.alive
          ? Math.min(1, 0.62 + (state.resource / Math.max(1, state.maxResource)) * 0.38)
          : 0.15,
        boostAmount: state.stealthTimer > 0 ? 1.25 : Math.min(1.0, speed / 14),
        castSurge:
          state.attackAnimTimer > 0
            ? 1.25
            : state.guardActiveTimer > 0
              ? 0.95
              : 0,
        auraScale: isHuman ? 1.04 : 1.15,
        opacity: !state.alive ? 0 : state.stealthTimer > 0 ? 0.34 : 0.94,
      },
      getActiveVfxConfig(),
    ),
  );

  // Stealth & hit flash feedback
  const isStealthed = state.stealthTimer > 0;
  for (const mat of rig.bodyMaterials) {
    if (state.hitFlashTimer > 0) {
      mat.emissive.setHex(0xffffff);
      mat.emissiveIntensity = 0.85;
    } else if (mat.color.getHex() === 0xf43f5e || mat.color.getHex() === 0xc084fc || mat.color.getHex() === 0x5eead4) {
      mat.emissiveIntensity = 1.5;
    } else {
      mat.emissive.setHex(0x000000);
      mat.emissiveIntensity = 0;
    }
    if (isStealthed) {
      mat.transparent = true;
      mat.opacity = 0.26;
    } else if (rig.faction === 'soul_hall' && mat === rig.bodyMaterials[0]) {
      mat.transparent = true;
      mat.opacity = 0.96;
    } else {
      mat.transparent = false;
      mat.opacity = 1;
    }
  }
}

function createObstacleMesh(
  obs: ArenaObstacleDef,
  mapId: ArenaMapId,
  materials: {
    stoneMat: THREE.MeshStandardMaterial;
    darkStoneMat: THREE.MeshStandardMaterial;
    boneMat: THREE.MeshStandardMaterial;
    crimsonDirtMat: THREE.MeshStandardMaterial;
    accentGlowMat: THREE.MeshStandardMaterial;
  },
  brazierFlames: THREE.Mesh[],
): THREE.Group {
  const g = new THREE.Group();
  const baseY = arenaTerrainHeightAt(mapId, obs.x, obs.z);
  g.position.set(obs.x, baseY, obs.z);
  g.rotation.y = obs.rotationY;
  g.rotation.x = obs.tiltX ?? 0;
  g.rotation.z = obs.tiltZ ?? 0;

  switch (obs.kind) {
    case 'tombstone': {
      const plinth = new THREE.Mesh(
        new THREE.BoxGeometry(obs.radius * 1.45, 0.55, obs.radius * 0.95),
        materials.darkStoneMat,
      );
      plinth.position.y = 0.25;
      const slab = new THREE.Mesh(
        new THREE.BoxGeometry(obs.radius * 1.15, obs.height, obs.radius * 0.5),
        materials.stoneMat,
      );
      slab.position.y = obs.height * 0.5 + 0.25;
      const arch = new THREE.Mesh(
        new THREE.CylinderGeometry(obs.radius * 0.57, obs.radius * 0.57, obs.radius * 0.5, 10),
        materials.stoneMat,
      );
      arch.rotation.x = Math.PI / 2;
      arch.position.y = obs.height + 0.25;
      const runeStrip = new THREE.Mesh(
        new THREE.BoxGeometry(obs.radius * 0.22, obs.height * 0.52, obs.radius * 0.54),
        materials.accentGlowMat,
      );
      runeStrip.position.y = obs.height * 0.55;
      g.add(plinth, slab, arch, runeStrip);
      break;
    }

    case 'crypt_pillar':
    case 'obsidian_pylon':
    case 'pagoda_pillar': {
      const base = new THREE.Mesh(
        new THREE.CylinderGeometry(obs.radius * 0.95, obs.radius * 1.1, 0.85, 8),
        materials.darkStoneMat,
      );
      base.position.y = 0.4;
      const shaft = new THREE.Mesh(
        new THREE.CylinderGeometry(obs.radius * 0.7, obs.radius * 0.82, obs.height, 8),
        materials.stoneMat,
      );
      shaft.position.y = obs.height * 0.5 + 0.5;
      const band = new THREE.Mesh(
        new THREE.TorusGeometry(obs.radius * 0.78, 0.1, 6, 16),
        materials.accentGlowMat,
      );
      band.rotation.x = Math.PI / 2;
      band.position.y = obs.height * 0.72;
      g.add(base, shaft, band);
      break;
    }

    case 'ice_monolith': {
      const spire = new THREE.Mesh(
        new THREE.ConeGeometry(obs.radius * 0.92, obs.height, 6),
        materials.stoneMat,
      );
      spire.position.y = obs.height * 0.48;
      const shard = new THREE.Mesh(
        new THREE.ConeGeometry(obs.radius * 0.48, obs.height * 0.65, 5),
        materials.accentGlowMat,
      );
      shard.position.set(obs.radius * 0.4, obs.height * 0.3, 0.2);
      shard.rotation.z = -0.25;
      g.add(spire, shard);
      break;
    }

    case 'bone_mound': {
      const mound = new THREE.Mesh(
        new THREE.SphereGeometry(obs.radius, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.55),
        materials.crimsonDirtMat,
      );
      mound.scale.set(1.05, 0.62, 1.0);
      g.add(mound);
      // Jutting skulls & ribs embedded on top of the crimson burial mound
      for (let k = 0; k < 4; k += 1) {
        const a = (k / 4) * Math.PI * 2 + 0.4;
        const skull = new THREE.Mesh(new THREE.SphereGeometry(0.28, 8, 8), materials.boneMat);
        skull.position.set(Math.cos(a) * obs.radius * 0.55, 0.72, Math.sin(a) * obs.radius * 0.55);
        g.add(skull);
      }
      const rib = new THREE.Mesh(new THREE.TorusGeometry(0.65, 0.08, 6, 12, Math.PI), materials.boneMat);
      rib.position.set(0, 0.85, 0);
      rib.rotation.z = 0.2;
      g.add(rib);
      break;
    }

    case 'soul_brazier': {
      const ped = new THREE.Mesh(
        new THREE.CylinderGeometry(obs.radius * 0.58, obs.radius * 0.88, 2.2, 8),
        materials.darkStoneMat,
      );
      ped.position.y = 1.1;
      const bowl = new THREE.Mesh(
        new THREE.CylinderGeometry(obs.radius * 0.95, obs.radius * 0.45, 0.68, 8),
        materials.stoneMat,
      );
      bowl.position.y = 2.4;
      const flame = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.58, 0),
        materials.accentGlowMat,
      );
      flame.scale.set(0.9, 1.45, 0.9);
      flame.position.y = 3.05;
      brazierFlames.push(flame);
      g.add(ped, bowl, flame);
      break;
    }
  }

  g.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
  return g;
}

/**
 * Builds the selected 3D Arena Map including displaced crimson/themed terrain,
 * instanced skeleton graveyards (skulls, ribcages, crossed femurs), tombstones,
 * perimeter crypt markers, and atmospheric motes.
 */
export function buildArenaMapScene(mapId: ArenaMapId): ArenaMapSceneHandle {
  const map = ARENA_MAPS[mapId];
  const group = new THREE.Group();
  const textures: THREE.Texture[] = [];
  const brazierFlames: THREE.Mesh[] = [];

  // 1. Displaced Arena Terrain Field
  const groundTex = createArenaGroundTexture(mapId);
  textures.push(groundTex);
  const terrainSize = map.arenaRadius * 2.55;
  const segs = 112;
  const terrainGeo = new THREE.PlaneGeometry(terrainSize, terrainSize, segs, segs);
  terrainGeo.rotateX(-Math.PI / 2);

  const posAttr = terrainGeo.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(posAttr.count * 3);
  const cPrimary = new THREE.Color(map.groundPrimaryHex);
  const cSecondary = new THREE.Color(map.groundSecondaryHex);
  const cAccent = new THREE.Color(map.groundAccentHex);
  const tmpColor = new THREE.Color();

  for (let i = 0; i < posAttr.count; i += 1) {
    const x = posAttr.getX(i);
    const z = posAttr.getZ(i);
    const y = arenaTerrainHeightAt(mapId, x, z);
    posAttr.setY(i, y);

    const radial = Math.hypot(x, z);
    const trenchMix = 0.5 + 0.5 * Math.sin(x * 0.14 + z * 0.11);
    tmpColor.copy(cPrimary).lerp(cSecondary, trenchMix * 0.68);
    if (radial > map.arenaRadius - 6) {
      tmpColor.lerp(cAccent, Math.min(0.65, (radial - (map.arenaRadius - 6)) / 18));
    }
    colors[i * 3] = tmpColor.r;
    colors[i * 3 + 1] = tmpColor.g;
    colors[i * 3 + 2] = tmpColor.b;
  }
  terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  terrainGeo.computeVertexNormals();

  const terrainMat = new THREE.MeshStandardMaterial({
    map: groundTex,
    vertexColors: true,
    roughness: mapId === 'frost_grave_ridge' ? 0.55 : 0.9,
    metalness: 0.06,
  });
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  group.add(terrainMesh);

  // 2. Arena Boundary Ring & Cemetery Perimeter Posts
  const ringGeo = new THREE.RingGeometry(map.arenaRadius - 0.55, map.arenaRadius + 0.35, 72);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: map.groundAccentHex,
    transparent: true,
    opacity: 0.65,
    side: THREE.DoubleSide,
  });
  const boundaryRing = new THREE.Mesh(ringGeo, ringMat);
  boundaryRing.position.y = 0.4;
  group.add(boundaryRing);

  // 3. Shared Obstacle & Skeleton Materials
  const stoneMat = new THREE.MeshStandardMaterial({
    color: mapId === 'frost_grave_ridge' ? 0x93c5fd : mapId === 'crimson_graveyard' ? 0x4b3f44 : 0x3b354a,
    roughness: mapId === 'frost_grave_ridge' ? 0.25 : 0.85,
    metalness: mapId === 'frost_grave_ridge' ? 0.2 : 0.12,
  });
  const darkStoneMat = new THREE.MeshStandardMaterial({
    color: mapId === 'crimson_graveyard' ? 0x2a181c : 0x1c1926,
    roughness: 0.88,
    metalness: 0.15,
  });
  const boneMat = new THREE.MeshStandardMaterial({
    color: 0xe7dfd1,
    roughness: 0.62,
    metalness: 0.05,
  });
  const crimsonDirtMat = new THREE.MeshStandardMaterial({
    color: 0x6b141e,
    roughness: 0.95,
    metalness: 0.02,
  });
  const accentGlowMat = new THREE.MeshStandardMaterial({
    color: map.groundAccentHex,
    emissive: map.groundAccentHex,
    emissiveIntensity: 1.55,
    roughness: 0.25,
  });

  // 4. Tactical Cover Obstacles (Tombstones, Crypt Pillars, Braziers, Bone Mounds)
  for (const obs of map.obstacles) {
    group.add(
      createObstacleMesh(
        obs,
        mapId,
        { stoneMat, darkStoneMat, boneMat, crimsonDirtMat, accentGlowMat },
        brazierFlames,
      ),
    );
  }

  // 5. Instanced Skeleton Fields (Skulls, Half-Buried Ribcages, Femur Bones beside & around the graveyard!)
  if (map.skeletons.length > 0) {
    const dummy = new THREE.Object3D();

    const skullCount = map.skeletons.filter((s) => s.hasSkull).length;
    if (skullCount > 0) {
      const skullGeo = new THREE.SphereGeometry(0.32, 9, 8);
      skullGeo.scale(0.92, 1.05, 1.12);
      const skullInst = new THREE.InstancedMesh(skullGeo, boneMat, skullCount);
      skullInst.castShadow = true;
      skullInst.receiveShadow = true;
      let idx = 0;
      for (const sk of map.skeletons) {
        if (!sk.hasSkull) continue;
        const gy = arenaTerrainHeightAt(mapId, sk.x, sk.z);
        dummy.position.set(sk.x, gy + 0.22 * sk.scale - sk.halfBuriedDepth, sk.z);
        dummy.rotation.set((sk.scale - 1) * 0.4, sk.rotationY, 0.14);
        dummy.scale.setScalar(sk.scale);
        dummy.updateMatrix();
        skullInst.setMatrixAt(idx++, dummy.matrix);
      }
      skullInst.instanceMatrix.needsUpdate = true;
      skullInst.computeBoundingSphere();
      group.add(skullInst);
    }

    const ribCount = map.skeletons.filter((s) => s.hasRibcage).length * 3;
    if (ribCount > 0) {
      const ribGeo = new THREE.TorusGeometry(0.42, 0.055, 6, 10, Math.PI * 1.08);
      const ribInst = new THREE.InstancedMesh(ribGeo, boneMat, ribCount);
      ribInst.castShadow = true;
      ribInst.receiveShadow = true;
      let idx = 0;
      for (const sk of map.skeletons) {
        if (!sk.hasRibcage) continue;
        const dirX = Math.sin(sk.rotationY);
        const dirZ = Math.cos(sk.rotationY);
        for (let r = 0; r < 3; r += 1) {
          const rx = sk.x + dirX * (0.45 + r * 0.34) * sk.scale;
          const rz = sk.z + dirZ * (0.45 + r * 0.34) * sk.scale;
          const gy = arenaTerrainHeightAt(mapId, rx, rz);
          dummy.position.set(rx, gy + 0.1 * sk.scale - sk.halfBuriedDepth * 0.6, rz);
          dummy.rotation.set(0.28, sk.rotationY + Math.PI * 0.5, 0.12);
          dummy.scale.setScalar(sk.scale * (1 - r * 0.08));
          dummy.updateMatrix();
          ribInst.setMatrixAt(idx++, dummy.matrix);
        }
      }
      ribInst.instanceMatrix.needsUpdate = true;
      ribInst.computeBoundingSphere();
      group.add(ribInst);
    }

    const bonePairCount = map.skeletons.filter((s) => s.hasCrossBones).length * 2;
    if (bonePairCount > 0) {
      const femurGeo = new THREE.CylinderGeometry(0.06, 0.065, 1.15, 6);
      const femurInst = new THREE.InstancedMesh(femurGeo, boneMat, bonePairCount);
      femurInst.castShadow = true;
      femurInst.receiveShadow = true;
      let idx = 0;
      for (const sk of map.skeletons) {
        if (!sk.hasCrossBones) continue;
        for (const side of [-1, 1]) {
          const bx = sk.x + Math.cos(sk.rotationY + side * 0.7) * 0.85 * sk.scale;
          const bz = sk.z + Math.sin(sk.rotationY + side * 0.7) * 0.85 * sk.scale;
          const gy = arenaTerrainHeightAt(mapId, bx, bz);
          dummy.position.set(bx, gy + 0.09 * sk.scale, bz);
          dummy.rotation.set(Math.PI * 0.42, sk.rotationY + side * 0.65, 0.2 * side);
          dummy.scale.setScalar(sk.scale);
          dummy.updateMatrix();
          femurInst.setMatrixAt(idx++, dummy.matrix);
        }
      }
      femurInst.instanceMatrix.needsUpdate = true;
      femurInst.computeBoundingSphere();
      group.add(femurInst);
    }
  }

  // 6. Floating Atmospheric Embers / Soul Wisps
  const pRand = seededRand(55129);
  const pPositions = new Float32Array(map.particleCount * 3);
  for (let i = 0; i < map.particleCount; i += 1) {
    const a = pRand() * Math.PI * 2;
    const rad = Math.sqrt(pRand()) * map.arenaRadius;
    pPositions[i * 3] = Math.cos(a) * rad;
    pPositions[i * 3 + 1] = 0.6 + pRand() * 9.5;
    pPositions[i * 3 + 2] = Math.sin(a) * rad;
  }
  const particleGeo = new THREE.BufferGeometry();
  particleGeo.setAttribute('position', new THREE.BufferAttribute(pPositions, 3));
  const particleMat = new THREE.PointsMaterial({
    color: map.particleColorHex,
    size: 0.42,
    transparent: true,
    opacity: 0.72,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const particles = new THREE.Points(particleGeo, particleMat);
  group.add(particles);

  const dispose = () => {
    group.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      if (m.material) {
        if (Array.isArray(m.material)) {
          m.material.forEach((mat) => mat.dispose());
        } else {
          m.material.dispose();
        }
      }
    });
    for (const tex of textures) {
      tex.dispose();
    }
  };

  return { group, particles, brazierFlames, textures, dispose };
}
