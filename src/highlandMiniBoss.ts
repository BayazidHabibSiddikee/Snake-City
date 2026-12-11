import type { LootRarity } from './loot.ts';
import { isDeepWater, isInWorldBounds, terrainHeightAt } from './terrain.ts';
import {
  WATER_LEVEL,
  WORLD_PLAY_RADIUS,
  type BeastKind,
  type BiomeId,
  type SpeedPreset,
  type WeatherMode,
} from './types.ts';

export const ALPINE_HIGHLAND_MIN_ELEVATION = 14;
export const ALPINE_HIGHLAND_MIN_RADIAL = 46;
export const ALPINE_HIGHLAND_MAX_RADIAL = WORLD_PLAY_RADIUS - 14;
export const HIGHLAND_MINI_BOSS_RECYCLE_DISTANCE = 195;
export const HIGHLAND_MINI_BOSS_PATROL_RADIUS = 38;

export type HighlandMiniBossArchetypeId =
  | 'frostmane_alpha'
  | 'glacierback_colossus'
  | 'stormcrest_roc';

export interface HighlandMiniBossArchetype {
  id: HighlandMiniBossArchetypeId;
  name: string;
  title: string;
  baseKind: Extract<BeastKind, 'wolf' | 'boar' | 'eagle'>;
  minElevation: number;
  minRadial: number;
  minLevel: number;
  hpMultiplier: number;
  speedMultiplier: number;
  xpMultiplier: number;
  scaleMultiplier: number;
  radiusMultiplier: number;
  aggroBonus: number;
  auraColorHex: number;
  minDropRarity: LootRarity;
  bonusMaterialRolls: number;
}

export const HIGHLAND_MINI_BOSS_ARCHETYPES: readonly HighlandMiniBossArchetype[] = [
  {
    id: 'frostmane_alpha',
    name: 'Frostmane Pack Sovereign',
    title: 'HIGHLAND ALPHA',
    baseKind: 'wolf',
    minElevation: ALPINE_HIGHLAND_MIN_ELEVATION,
    minRadial: ALPINE_HIGHLAND_MIN_RADIAL,
    minLevel: 1,
    hpMultiplier: 1.65,
    speedMultiplier: 1.08,
    xpMultiplier: 2.2,
    scaleMultiplier: 1.46,
    radiusMultiplier: 1.38,
    aggroBonus: 12,
    auraColorHex: 0x38bdf8,
    minDropRarity: 'rare',
    bonusMaterialRolls: 0,
  },
  {
    id: 'glacierback_colossus',
    name: 'Glacierback Iron Colossus',
    title: 'RIDGE JUGGERNAUT',
    baseKind: 'boar',
    minElevation: 19,
    minRadial: 70,
    minLevel: 2,
    hpMultiplier: 1.88,
    speedMultiplier: 1.02,
    xpMultiplier: 2.45,
    scaleMultiplier: 1.5,
    radiusMultiplier: 1.42,
    aggroBonus: 10,
    auraColorHex: 0x60a5fa,
    minDropRarity: 'epic',
    bonusMaterialRolls: 0,
  },
  {
    id: 'stormcrest_roc',
    name: 'Stormcrest Sky Tyrant',
    title: 'APEX SKYWALKER',
    baseKind: 'eagle',
    minElevation: 24,
    minRadial: 102,
    minLevel: 4,
    hpMultiplier: 1.82,
    speedMultiplier: 1.12,
    xpMultiplier: 2.65,
    scaleMultiplier: 1.52,
    radiusMultiplier: 1.36,
    aggroBonus: 16,
    auraColorHex: 0xc084fc,
    minDropRarity: 'epic',
    bonusMaterialRolls: 1,
  },
];

export function isAlpineHighlandLocation(
  biome: BiomeId,
  x: number,
  z: number,
  elevation: number,
): boolean {
  if (biome !== 'mountain') return false;
  if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(elevation)) return false;
  const radial = Math.hypot(x, z);
  return (
    radial >= ALPINE_HIGHLAND_MIN_RADIAL &&
    radial <= ALPINE_HIGHLAND_MAX_RADIAL &&
    elevation >= ALPINE_HIGHLAND_MIN_ELEVATION
  );
}

export function getTargetHighlandMiniBossCount(
  biome: BiomeId,
  level: number,
  speedPreset: SpeedPreset,
): number {
  if (biome !== 'mountain') return 0;
  if (level >= 6 || speedPreset === 'turbo') return 3;
  return 2;
}

export function getHighlandMiniBossArchetypeById(
  id: string | undefined,
): HighlandMiniBossArchetype {
  return (
    HIGHLAND_MINI_BOSS_ARCHETYPES.find((a) => a.id === id) ?? HIGHLAND_MINI_BOSS_ARCHETYPES[0]
  );
}

export function pickHighlandMiniBossArchetype(
  elevation: number,
  radial: number,
  level: number,
  rng: () => number = Math.random,
): HighlandMiniBossArchetype {
  const eligible = HIGHLAND_MINI_BOSS_ARCHETYPES.filter(
    (a) => elevation >= a.minElevation && radial >= a.minRadial && level >= a.minLevel,
  );
  const pool = eligible.length > 0 ? eligible : [HIGHLAND_MINI_BOSS_ARCHETYPES[0]];
  // Bias slightly toward higher-tier alpine threats at higher elevations
  if (pool.length > 1 && rng() < 0.62) {
    return pool[pool.length - 1];
  }
  const idx = Math.floor(Math.max(0, Math.min(0.9999, rng())) * pool.length);
  return pool[idx] ?? HIGHLAND_MINI_BOSS_ARCHETYPES[0];
}

export function resolveMiniBossArtifactRarity(
  archetype: HighlandMiniBossArchetype,
  level: number,
  weather: WeatherMode,
  speedPreset: SpeedPreset,
): LootRarity {
  const harshClimate = weather === 'blizzard' || weather === 'storm' || weather === 'ashstorm';
  if (
    (archetype.id === 'stormcrest_roc' && (level >= 7 || harshClimate || speedPreset === 'turbo')) ||
    (level >= 9 && harshClimate)
  ) {
    return 'mythic';
  }
  if (archetype.minDropRarity === 'epic' || level >= 6 || harshClimate) {
    return 'epic';
  }
  return archetype.minDropRarity;
}

export interface MiniBossComputedStats {
  maxHp: number;
  speed: number;
  xpReward: number;
  scale: number;
  radius: number;
  aggroRadius: number;
}

export function computeMiniBossStats(
  baseNormalHp: number,
  baseSpeed: number,
  baseXp: number,
  baseScale: number,
  baseRadius: number,
  baseAggro: number,
  archetype: HighlandMiniBossArchetype,
): MiniBossComputedStats {
  return {
    maxHp: Math.max(1, Math.round(baseNormalHp * archetype.hpMultiplier)),
    speed: Number((baseSpeed * archetype.speedMultiplier).toFixed(2)),
    xpReward: Math.max(1, Math.round(baseXp * archetype.xpMultiplier)),
    scale: Number((baseScale * archetype.scaleMultiplier).toFixed(2)),
    radius: Number((baseRadius * archetype.radiusMultiplier).toFixed(2)),
    aggroRadius: baseAggro + archetype.aggroBonus,
  };
}

export interface HighlandSpawnSpot {
  x: number;
  z: number;
  elevation: number;
}

/**
 * Searches radial rings around an anchor coordinate (typically the player's current
 * position) for valid, dry alpine highland terrain above ALPINE_HIGHLAND_MIN_ELEVATION.
 */
export function findAlpineHighlandSpawnSpot(
  biome: BiomeId,
  anchorX: number,
  anchorZ: number,
  options: {
    minDist?: number;
    maxDist?: number;
    attempts?: number;
    isBlocked?: (x: number, z: number) => boolean;
    rng?: () => number;
  } = {},
): HighlandSpawnSpot | null {
  if (biome !== 'mountain') return null;
  const minDist = options.minDist ?? 50;
  const maxDist = options.maxDist ?? 138;
  const attempts = options.attempts ?? 56;
  const rng = options.rng ?? Math.random;

  for (let i = 0; i < attempts; i++) {
    const ang = rng() * Math.PI * 2;
    const dist = minDist + rng() * Math.max(1, maxDist - minDist);
    const x = anchorX + Math.cos(ang) * dist;
    const z = anchorZ + Math.sin(ang) * dist;

    if (!isInWorldBounds(x, z) || isDeepWater(x, z, biome)) continue;
    const elevation = terrainHeightAt(x, z, biome);
    if (elevation < WATER_LEVEL + 0.6) continue;
    if (!isAlpineHighlandLocation(biome, x, z, elevation)) continue;
    if (options.isBlocked && options.isBlocked(x, z)) continue;

    return { x, z, elevation };
  }
  return null;
}

/**
 * Computes a ridge-hugging patrol heading so alpine mini-bosses roam smoothly across
 * high mountain sectors without drifting down into the low valley floor.
 */
export function computeMiniBossPatrolHeading(
  x: number,
  z: number,
  homeX: number,
  homeZ: number,
  currentHeading: number,
  biome: BiomeId,
  rng: () => number = Math.random,
): number {
  const homeDx = homeX - x;
  const homeDz = homeZ - z;
  if (Math.hypot(homeDx, homeDz) > HIGHLAND_MINI_BOSS_PATROL_RADIUS) {
    return Math.atan2(homeDx, homeDz);
  }

  const probeDist = 8;
  const aheadX = x + Math.sin(currentHeading) * probeDist;
  const aheadZ = z + Math.cos(currentHeading) * probeDist;
  const aheadElevation = terrainHeightAt(aheadX, aheadZ, biome);

  if (aheadElevation < ALPINE_HIGHLAND_MIN_ELEVATION - 2 || !isInWorldBounds(aheadX, aheadZ)) {
    // Sample 4 cardinal/diagonal highland probes and turn toward highest nearby ridge
    let bestAngle = currentHeading + Math.PI * 0.75;
    let bestH = -Infinity;
    for (let k = 1; k < 6; k++) {
      const candAng = currentHeading + (k * Math.PI) / 3;
      const px = x + Math.sin(candAng) * probeDist;
      const pz = z + Math.cos(candAng) * probeDist;
      if (!isInWorldBounds(px, pz) || isDeepWater(px, pz, biome)) continue;
      const ph = terrainHeightAt(px, pz, biome);
      if (ph > bestH) {
        bestH = ph;
        bestAngle = candAng;
      }
    }
    return bestAngle;
  }

  return currentHeading + (rng() - 0.5) * 1.35;
}
