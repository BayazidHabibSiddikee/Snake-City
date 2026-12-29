export type ArenaGraphicsPreference = 'auto' | 'smooth' | 'cinematic';
export type ArenaGraphicsProfile = 'smooth' | 'cinematic';
export const ARENA_GRAPHICS_STORAGE_KEY = 'snakecity.arena.graphics.v1';

export function parseArenaGraphicsPreference(value: unknown): ArenaGraphicsPreference {
  return value === 'smooth' || value === 'cinematic' ? value : 'auto';
}

export function resolveArenaGraphicsProfile(preference: ArenaGraphicsPreference, software: boolean, touch: boolean): ArenaGraphicsProfile {
  return preference === 'auto' ? (software || touch ? 'smooth' : 'cinematic') : preference;
}

export function arenaGraphicsBudget(profile: ArenaGraphicsProfile, software: boolean, width: number, height: number, deviceDpr: number) {
  const smooth = profile === 'smooth';
  const maxPixels = smooth ? 800_000 : 2_500_000;
  const maxDpr = smooth ? (software ? .75 : 1) : (software ? 1 : 2);
  return {
    pixelRatio: Math.min(Math.max(.1,deviceDpr),maxDpr,Math.sqrt(maxPixels / Math.max(1,width*height))),
    terrainSegments: smooth ? 56 : 112,
    particleFraction: smooth ? .4 : 1,
    shadows: !smooth && !software,
    environment: !smooth,
    minRenderIntervalMs: software ? 48 : 0,
  };
}
