import type { ArenaMapId } from './arenaTypes.ts';

export interface ArenaObstacleDef {
  id: string;
  kind: 'crypt_pillar' | 'tombstone' | 'bone_mound' | 'soul_brazier' | 'obsidian_pylon' | 'ice_monolith' | 'pagoda_pillar';
  x: number;
  z: number;
  radius: number;
  height: number;
  rotationY: number;
  tiltX?: number;
  tiltZ?: number;
}

export interface ArenaSkeletonCluster {
  x: number;
  z: number;
  rotationY: number;
  scale: number;
  hasRibcage: boolean;
  hasSkull: boolean;
  hasCrossBones: boolean;
  halfBuriedDepth: number;
}

export interface ArenaSpawnPoint {
  x: number;
  z: number;
  heading: number;
}

export interface ArenaMapDefinition {
  id: ArenaMapId;
  name: string;
  tagline: string;
  description: string;
  arenaRadius: number;
  skyColorHex: number;
  fogColorHex: number;
  fogDensity: number;
  groundPrimaryHex: number;
  groundSecondaryHex: number;
  groundAccentHex: number;
  ambientLightHex: number;
  keyLightHex: number;
  rimLightHex: number;
  particleColorHex: number;
  particleCount: number;
  spawnPoints: readonly ArenaSpawnPoint[];
  obstacles: readonly ArenaObstacleDef[];
  skeletons: readonly ArenaSkeletonCluster[];
}

function createSeededRandom(seed: number): () => number {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function generateCrimsonGraveyardObstacles(): ArenaObstacleDef[] {
  const obstacles: ArenaObstacleDef[] = [];
  const rand = createSeededRandom(44091);

  // Outer ring of ruined crypt pillars & crimson bone mounds framing the vast buried graveyard
  const ringPillars = 12;
  for (let i = 0; i < ringPillars; i += 1) {
    const angle = (i / ringPillars) * Math.PI * 2 + 0.14;
    const dist = 54 + (i % 2 === 0 ? 4 : -3);
    obstacles.push({
      id: `cg-pillar-${i}`,
      kind: i % 3 === 0 ? 'soul_brazier' : 'crypt_pillar',
      x: Number((Math.cos(angle) * dist).toFixed(2)),
      z: Number((Math.sin(angle) * dist).toFixed(2)),
      radius: i % 3 === 0 ? 1.85 : 2.15,
      height: i % 3 === 0 ? 3.8 : 5.4 + rand() * 2.4,
      rotationY: angle + Math.PI * 0.5,
      tiltX: (rand() - 0.5) * 0.12,
      tiltZ: (rand() - 0.5) * 0.12,
    });
  }

  // Mid-field tactical tombstones & sunken ossuary bone mounds (leaving spawn lanes clear)
  const midSpecs: Array<{ x: number; z: number; kind: ArenaObstacleDef['kind']; r: number; h: number }> = [
    { x: -16, z: -14, kind: 'tombstone', r: 1.45, h: 3.1 },
    { x: 16, z: 14, kind: 'tombstone', r: 1.45, h: 3.2 },
    { x: 18, z: -15, kind: 'bone_mound', r: 2.3, h: 1.9 },
    { x: -18, z: 15, kind: 'bone_mound', r: 2.3, h: 1.85 },
    { x: -30, z: 0, kind: 'soul_brazier', r: 1.75, h: 3.6 },
    { x: 30, z: 0, kind: 'soul_brazier', r: 1.75, h: 3.6 },
    { x: 0, z: -32, kind: 'crypt_pillar', r: 2.0, h: 5.0 },
    { x: 0, z: 32, kind: 'crypt_pillar', r: 2.0, h: 5.0 },
    { x: -28, z: -26, kind: 'tombstone', r: 1.5, h: 3.4 },
    { x: 28, z: 26, kind: 'tombstone', r: 1.5, h: 3.3 },
    { x: 26, z: -28, kind: 'tombstone', r: 1.4, h: 2.9 },
    { x: -26, z: 28, kind: 'tombstone', r: 1.4, h: 2.9 },
  ];

  midSpecs.forEach((spec, idx) => {
    obstacles.push({
      id: `cg-mid-${idx}`,
      kind: spec.kind,
      x: spec.x,
      z: spec.z,
      radius: spec.r,
      height: spec.h,
      rotationY: (rand() - 0.5) * 0.9,
      tiltX: spec.kind === 'tombstone' ? (rand() - 0.5) * 0.24 : 0,
      tiltZ: spec.kind === 'tombstone' ? (rand() - 0.5) * 0.2 : 0,
    });
  });

  return obstacles;
}

function generateCrimsonGraveyardSkeletons(): ArenaSkeletonCluster[] {
  const skeletons: ArenaSkeletonCluster[] = [];
  const rand = createSeededRandom(91377);

  // Dense perimeter and burial-trench skeleton rings ("many skeletons are beside" the large buried red crimson field)
  for (let i = 0; i < 128; i += 1) {
    const band = i < 72 ? 42 + rand() * 27 : 12 + rand() * 30;
    const angle = (i / (i < 72 ? 72 : 56)) * Math.PI * 2 + (rand() - 0.5) * 0.28;
    const x = Math.cos(angle) * band;
    const z = Math.sin(angle) * band;
    // Keep central dueling lanes near (0, ±24) uncluttered for smooth combat
    if (Math.hypot(x, z - 24) < 5.5 || Math.hypot(x, z + 24) < 5.5) continue;

    skeletons.push({
      x: Number(x.toFixed(2)),
      z: Number(z.toFixed(2)),
      rotationY: rand() * Math.PI * 2,
      scale: 0.78 + rand() * 0.62,
      hasRibcage: rand() > 0.24,
      hasSkull: rand() > 0.12,
      hasCrossBones: rand() > 0.28,
      halfBuriedDepth: 0.08 + rand() * 0.22,
    });
  }

  return skeletons;
}

function generateRingPillars(
  prefix: string,
  kind: ArenaObstacleDef['kind'],
  count: number,
  dist: number,
  radius: number,
  height: number,
): ArenaObstacleDef[] {
  const out: ArenaObstacleDef[] = [];
  for (let i = 0; i < count; i += 1) {
    const a = (i / count) * Math.PI * 2;
    out.push({
      id: `${prefix}-${i}`,
      kind,
      x: Number((Math.cos(a) * dist).toFixed(2)),
      z: Number((Math.sin(a) * dist).toFixed(2)),
      radius,
      height,
      rotationY: a,
    });
  }
  return out;
}

export const ARENA_MAPS: Record<ArenaMapId, ArenaMapDefinition> = {
  crimson_graveyard: {
    id: 'crimson_graveyard',
    name: 'Crimson Buried Graveyard',
    tagline: 'Vast Blood-Stained Burial Field · 120+ Skeletal Remains',
    description:
      'An expansive crimson-soaked graveyard scarred with sunken burial trenches, crooked tombstones, and hundreds of half-buried skeletons flanking the field.',
    arenaRadius: 72,
    skyColorHex: 0x1c070c,
    fogColorHex: 0x2b0a12,
    fogDensity: 0.0085,
    groundPrimaryHex: 0x7c1522,
    groundSecondaryHex: 0x3b0b12,
    groundAccentHex: 0xb91c1c,
    ambientLightHex: 0x883a44,
    keyLightHex: 0xffb4a2,
    rimLightHex: 0xef4444,
    particleColorHex: 0xf87171,
    particleCount: 220,
    spawnPoints: [
      { x: 0, z: 26, heading: Math.PI },
      { x: 0, z: -26, heading: 0 },
      { x: 22, z: 0, heading: -Math.PI / 2 },
      { x: -22, z: 0, heading: Math.PI / 2 },
      { x: 35, z: 16, heading: Math.atan2(-35, -16) },
      { x: -35, z: -16, heading: Math.atan2(35, 16) },
      { x: -35, z: 16, heading: Math.atan2(35, -16) },
      { x: 35, z: -16, heading: Math.atan2(-35, 16) },
    ],
    obstacles: generateCrimsonGraveyardObstacles(),
    skeletons: generateCrimsonGraveyardSkeletons(),
  },
  soul_foundry: {
    id: 'soul_foundry',
    name: 'Nether Soul Foundry',
    tagline: 'Obsidian Crucible · Soul Conduits & Iron Chains',
    description:
      'The Hall of Soul inner proving ring forged over glowing abyssal conduits and basalt obelisks.',
    arenaRadius: 56,
    skyColorHex: 0x0d0919,
    fogColorHex: 0x160f29,
    fogDensity: 0.0095,
    groundPrimaryHex: 0x1e182e,
    groundSecondaryHex: 0x120e1c,
    groundAccentHex: 0xa855f7,
    ambientLightHex: 0x5c4b8a,
    keyLightHex: 0xe9d5ff,
    rimLightHex: 0xc084fc,
    particleColorHex: 0xc084fc,
    particleCount: 160,
    spawnPoints: [
      { x: 0, z: 22, heading: Math.PI },
      { x: 0, z: -22, heading: 0 },
      { x: 24, z: 0, heading: -Math.PI / 2 },
      { x: -24, z: 0, heading: Math.PI / 2 },
      { x: 16, z: 16, heading: Math.atan2(-16, -16) },
      { x: -16, z: -16, heading: Math.atan2(16, 16) },
      { x: -16, z: 16, heading: Math.atan2(16, -16) },
      { x: 16, z: -16, heading: Math.atan2(-16, 16) },
    ],
    obstacles: [
      ...generateRingPillars('sf-ring', 'obsidian_pylon', 8, 36, 2.1, 6.2),
      { id: 'sf-in-1', kind: 'soul_brazier', x: -16, z: 0, radius: 1.8, height: 3.6, rotationY: 0 },
      { id: 'sf-in-2', kind: 'soul_brazier', x: 16, z: 0, radius: 1.8, height: 3.6, rotationY: 0 },
    ],
    skeletons: [],
  },
  frost_grave_ridge: {
    id: 'frost_grave_ridge',
    name: 'Glacial Bone Ridge',
    tagline: 'Frozen Alpine Summit · Ancient Ice Monoliths',
    description:
      'A high-altitude frost plateau surrounded by shattered glacier monoliths and ancient fallen duelists.',
    arenaRadius: 58,
    skyColorHex: 0x0b1a26,
    fogColorHex: 0x152c3d,
    fogDensity: 0.0085,
    groundPrimaryHex: 0x7ca2b8,
    groundSecondaryHex: 0x2f495c,
    groundAccentHex: 0x38bdf8,
    ambientLightHex: 0x7cb0cc,
    keyLightHex: 0xe0f7ff,
    rimLightHex: 0x38bdf8,
    particleColorHex: 0xbae6fd,
    particleCount: 180,
    spawnPoints: [
      { x: 0, z: 24, heading: Math.PI },
      { x: 0, z: -24, heading: 0 },
      { x: 24, z: 0, heading: -Math.PI / 2 },
      { x: -24, z: 0, heading: Math.PI / 2 },
      { x: 18, z: -18, heading: Math.atan2(-18, 18) },
      { x: -18, z: 18, heading: Math.atan2(18, -18) },
      { x: 24, z: 16, heading: Math.atan2(-24, -16) },
      { x: -24, z: -16, heading: Math.atan2(24, 16) },
    ],
    obstacles: [
      ...generateRingPillars('fg-ice', 'ice_monolith', 8, 38, 2.2, 6.8),
      { id: 'fg-c-1', kind: 'ice_monolith', x: -14, z: -12, radius: 1.7, height: 4.5, rotationY: 0.4 },
      { id: 'fg-c-2', kind: 'ice_monolith', x: 14, z: 12, radius: 1.7, height: 4.5, rotationY: 1.1 },
    ],
    skeletons: [
      { x: -24, z: -18, rotationY: 0.5, scale: 1.0, hasRibcage: true, hasSkull: true, hasCrossBones: true, halfBuriedDepth: 0.14 },
      { x: 24, z: 18, rotationY: 2.2, scale: 1.1, hasRibcage: true, hasSkull: true, hasCrossBones: false, halfBuriedDepth: 0.16 },
      { x: -28, z: 12, rotationY: 1.3, scale: 0.9, hasRibcage: false, hasSkull: true, hasCrossBones: true, halfBuriedDepth: 0.12 },
      { x: 27, z: -14, rotationY: 4.1, scale: 1.0, hasRibcage: true, hasSkull: true, hasCrossBones: true, halfBuriedDepth: 0.15 },
    ],
  },
  bloodstone_ruins: {
    id: 'bloodstone_ruins',
    name: 'Bloodstone Pagoda Gorge',
    tagline: 'Shattered Canyon Sanctuary · Lantern Pillars',
    description:
      'A sunset canyon terrace lined with cracked bloodstone temple columns and ancestral stone lanterns.',
    arenaRadius: 60,
    skyColorHex: 0x22100d,
    fogColorHex: 0x361913,
    fogDensity: 0.008,
    groundPrimaryHex: 0x733a2c,
    groundSecondaryHex: 0x3d1e17,
    groundAccentHex: 0xf59e0b,
    ambientLightHex: 0x9a624a,
    keyLightHex: 0xffd2a6,
    rimLightHex: 0xf59e0b,
    particleColorHex: 0xfbbf24,
    particleCount: 150,
    spawnPoints: [
      { x: 0, z: 24, heading: Math.PI },
      { x: 0, z: -24, heading: 0 },
      { x: 24, z: 0, heading: -Math.PI / 2 },
      { x: -24, z: 0, heading: Math.PI / 2 },
      { x: 18, z: 18, heading: Math.atan2(-18, -18) },
      { x: -18, z: -18, heading: Math.atan2(18, 18) },
      { x: -26, z: 16, heading: Math.atan2(26, -16) },
      { x: 26, z: -16, heading: Math.atan2(-26, 16) },
    ],
    obstacles: [
      ...generateRingPillars('br-pag', 'pagoda_pillar', 10, 40, 1.9, 5.8),
      { id: 'br-in-1', kind: 'tombstone', x: -15, z: 10, radius: 1.5, height: 3.1, rotationY: 0.3 },
      { id: 'br-in-2', kind: 'tombstone', x: 15, z: -10, radius: 1.5, height: 3.1, rotationY: -0.3 },
    ],
    skeletons: [
      { x: -32, z: -20, rotationY: 0.8, scale: 0.95, hasRibcage: true, hasSkull: true, hasCrossBones: true, halfBuriedDepth: 0.12 },
      { x: 31, z: 22, rotationY: 3.4, scale: 1.05, hasRibcage: true, hasSkull: true, hasCrossBones: true, halfBuriedDepth: 0.12 },
    ],
  },
};

export const ARENA_MAP_ORDER: readonly ArenaMapId[] = [
  'crimson_graveyard',
  'soul_foundry',
  'frost_grave_ridge',
  'bloodstone_ruins',
];

/**
 * Deterministic elevation field for each 1v1 battle map so server physics and
 * 3D terrain mesh stay locked in exact vertical alignment.
 */
export function arenaTerrainHeightAt(mapId: ArenaMapId, x: number, z: number): number {
  const r = Math.hypot(x, z);
  switch (mapId) {
    case 'crimson_graveyard': {
      // Sunken central burial basin with low crimson earth mounds and gentle trench undulations
      const mounds =
        Math.sin(x * 0.085) * Math.cos(z * 0.085) * 0.55 +
        Math.sin((x + z) * 0.14) * 0.22;
      const basinBowl = Math.max(0, (r - 22) / 50) * 1.45;
      const edgeBerm = r > 56 ? (r - 56) * 0.22 : 0;
      return Number((mounds + basinBowl + edgeBerm).toFixed(3));
    }
    case 'soul_foundry': {
      const dais = r < 14 ? 0.45 : 0;
      const steps = Math.sin(x * 0.11) * Math.cos(z * 0.11) * 0.18;
      const rim = r > 44 ? (r - 44) * 0.25 : 0;
      return Number((dais + steps + rim).toFixed(3));
    }
    case 'frost_grave_ridge': {
      const ridge = Math.sin(x * 0.09 + 0.5) * Math.cos(z * 0.07) * 0.72;
      const rim = r > 46 ? (r - 46) * 0.3 : 0;
      return Number((ridge + rim).toFixed(3));
    }
    case 'bloodstone_ruins': {
      const terrace = Math.cos(x * 0.08) * Math.sin(z * 0.08) * 0.45;
      const rim = r > 48 ? (r - 48) * 0.26 : 0;
      return Number((terrace + rim).toFixed(3));
    }
  }
}

export function isArenaMapId(val: unknown): val is ArenaMapId {
  return (
    val === 'crimson_graveyard' ||
    val === 'soul_foundry' ||
    val === 'frost_grave_ridge' ||
    val === 'bloodstone_ruins'
  );
}
