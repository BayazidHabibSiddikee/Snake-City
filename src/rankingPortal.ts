import { isDeepWater, isInWorldBounds, WORLD_LANDMARKS } from './terrain';
import { WORLD_PLAY_RADIUS, type BiomeId, type FormationProp } from './types';

export const GLOBAL_RANKING_PORTAL_CONFIG = {
  firstSpawnDelaySec: 18,
  activeDurationSec: 75,
  cooldownMinSec: 55,
  cooldownMaxSec: 85,
  triggerRadius: 6.2,
  minSpawnDistFromPlayer: 52,
  maxSpawnDistFromPlayer: 132,
  portalSubmissionBonusXp: 150,
} as const;

/** Pick a reachable, collision-free world position for a timed ranking portal. */
export function pickGlobalRankingPortalLocation(
  playerX: number,
  playerZ: number,
  biome: BiomeId,
  existingProps: readonly FormationProp[],
  wave: number,
  rng: () => number = Math.random,
): { x: number; z: number } {
  const maxR = WORLD_PLAY_RADIUS - 32;
  const minDist = GLOBAL_RANKING_PORTAL_CONFIG.minSpawnDistFromPlayer;
  const maxDist = GLOBAL_RANKING_PORTAL_CONFIG.maxSpawnDistFromPlayer;

  const isSpotSafe = (x: number, z: number, minPropClearance: number): boolean => {
    if (!isInWorldBounds(x, z) || Math.hypot(x, z) > maxR || isDeepWater(x, z, biome)) return false;
    for (const landmark of WORLD_LANDMARKS) {
      if (Math.hypot(x - landmark.x, z - landmark.z) < 17) return false;
    }
    for (const prop of existingProps) {
      if (Math.hypot(x - prop.x, z - prop.z) < minPropClearance) return false;
    }
    return true;
  };

  for (let attempt = 0; attempt < 96; attempt += 1) {
    const waveBias = (wave * 2.3999632) % (Math.PI * 2);
    const angle = waveBias + (rng() - 0.5) * Math.PI * 1.65;
    const distance = minDist + rng() * (maxDist - minDist);
    const x = Math.round((playerX + Math.sin(angle) * distance) * 10) / 10;
    const z = Math.round((playerZ + Math.cos(angle) * distance) * 10) / 10;
    if (isSpotSafe(x, z, 13)) return { x, z };
  }

  const towardCenter = Math.atan2(-playerX, -playerZ);
  for (let step = 0; step < 24; step += 1) {
    const angle = towardCenter + (step * Math.PI) / 12;
    const x = Math.round((playerX + Math.sin(angle) * 64) * 10) / 10;
    const z = Math.round((playerZ + Math.cos(angle) * 64) * 10) / 10;
    if (isSpotSafe(x, z, 7)) return { x, z };
  }

  return { x: 0, z: -64 };
}
