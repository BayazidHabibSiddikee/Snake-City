import type { MountainLandmark } from './terrain.ts';
import type { MinimapSnapshot } from './types.ts';

export type TempleIconStatus = 'next' | 'visited' | 'guarded' | 'unvisited';

export interface TempleIconStyle {
  status: TempleIconStatus;
  scale: number;
  roofFill: string;
  pillarFill: string;
  strokeColor: string;
  crystalFill: string;
  haloColor: string | null;
  isCrownSummit: boolean;
  hasActiveGuardian: boolean;
}

export interface PortalIconStyle {
  variant: 'A' | 'B';
  archStroke: string;
  archFill: string;
  vortexCore: string;
  vortexGlow: string;
  crestColor: string | null;
  isOpen: boolean;
  isUnlocked: boolean;
  isSoulGuarded: boolean;
  isSoulLocked: boolean;
  scale: number;
}

export interface SoulRiftIconStyle {
  isBoss: boolean;
  bladeFill: string;
  rimStroke: string;
  coreVoid: string;
  corePupil: string;
  points: 4 | 6;
  baseRadius: number;
}

export const PEAK_GUARDIAN_TEMPLE_RADIUS_PX = 28;

function hexNumberToCss(hex: number): string {
  return `#${Math.max(0, Math.min(0xffffff, Math.round(hex)))
    .toString(16)
    .padStart(6, '0')}`;
}

/**
 * Returns true if any active Mythic Peak Guardian in the minimap beast snapshot
 * is currently stationed near the given Trial Peak landmark.
 */
export function hasNearbyPeakGuardian(
  landmark: Pick<MountainLandmark, 'x' | 'z'>,
  beasts: ReadonlyArray<Pick<MinimapSnapshot['beasts'][number], 'x' | 'z' | 'kind'>>,
  maxDistance = PEAK_GUARDIAN_TEMPLE_RADIUS_PX,
): boolean {
  for (const b of beasts) {
    if (b.kind !== 'guardian') continue;
    if (Math.hypot(b.x - landmark.x, b.z - landmark.z) <= maxDistance) {
      return true;
    }
  }
  return false;
}

/**
 * Computes distinct visual styling for a Peak Guardian Temple landmark on the minimap.
 */
export function resolveTempleIconStyle(
  landmark: Pick<MountainLandmark, 'id' | 'tier' | 'accentHex'>,
  options: {
    isNext: boolean;
    visited: boolean;
    hasActiveGuardian: boolean;
  },
): TempleIconStyle {
  const { isNext, visited, hasActiveGuardian } = options;
  const isCrownSummit = landmark.tier >= 12 || landmark.id === 'crown-of-humanity';
  const accentCss = hexNumberToCss(landmark.accentHex);

  if (isNext) {
    return {
      status: 'next',
      scale: isCrownSummit ? 1.24 : 1.16,
      roofFill: '#ffe46b',
      pillarFill: '#241b08',
      strokeColor: '#ffffff',
      crystalFill: hasActiveGuardian ? '#ff8b3d' : '#fff8d1',
      haloColor: hasActiveGuardian ? 'rgba(255, 168, 76, 0.72)' : 'rgba(255, 228, 107, 0.65)',
      isCrownSummit,
      hasActiveGuardian,
    };
  }

  if (visited) {
    return {
      status: 'visited',
      scale: isCrownSummit ? 1.04 : 0.9,
      roofFill: '#3de095',
      pillarFill: '#0e291f',
      strokeColor: '#071410',
      crystalFill: '#a7ffda',
      haloColor: null,
      isCrownSummit,
      hasActiveGuardian,
    };
  }

  if (hasActiveGuardian) {
    return {
      status: 'guarded',
      scale: isCrownSummit ? 1.12 : 1.0,
      roofFill: '#f5b841',
      pillarFill: '#261409',
      strokeColor: '#120b05',
      crystalFill: '#ff7b47',
      haloColor: 'rgba(245, 158, 11, 0.48)',
      isCrownSummit,
      hasActiveGuardian: true,
    };
  }

  return {
    status: 'unvisited',
    scale: isCrownSummit ? 1.06 : 0.92,
    roofFill: '#e8b949',
    pillarFill: '#1a1a1d',
    strokeColor: '#091015',
    crystalFill: accentCss,
    haloColor: null,
    isCrownSummit,
    hasActiveGuardian: false,
  };
}

/**
 * Computes visual styling for mountain dimensional gateways & Soul-Clan-warded portals.
 */
export function resolvePortalIconStyle(
  portal: MinimapSnapshot['portals'][number],
): PortalIconStyle {
  const variant = portal.variant;
  const isUnlocked = portal.unlocked !== false;
  const isOpen = portal.phase === 'open' || portal.phase === 'igniting';
  const isSoulGuarded = Boolean(portal.soulGuarded);
  const isSoulLocked = Boolean(portal.soulLocked);

  if (isSoulLocked) {
    return {
      variant,
      archStroke: '#fb7185',
      archFill: '#260815',
      vortexCore: '#f43f5e',
      vortexGlow: 'rgba(244, 63, 94, 0.55)',
      crestColor: '#fda4af',
      isOpen,
      isUnlocked,
      isSoulGuarded: true,
      isSoulLocked: true,
      scale: 1.08,
    };
  }

  if (!isUnlocked) {
    return {
      variant,
      archStroke: isSoulGuarded ? '#a855f7' : '#64748b',
      archFill: '#101820',
      vortexCore: '#475569',
      vortexGlow: 'rgba(100, 116, 139, 0.25)',
      crestColor: isSoulGuarded ? '#c084fc' : null,
      isOpen: false,
      isUnlocked: false,
      isSoulGuarded,
      isSoulLocked: false,
      scale: 0.9,
    };
  }

  const isA = variant === 'A';
  return {
    variant,
    archStroke: isSoulGuarded ? '#c084fc' : isA ? '#58e1ff' : '#f472b6',
    archFill: '#0b1620',
    vortexCore: isA ? '#2de3ff' : '#ff6be0',
    vortexGlow: isA ? 'rgba(45, 227, 255, 0.45)' : 'rgba(255, 107, 224, 0.45)',
    crestColor: isSoulGuarded ? '#d8b4fe' : isOpen ? '#ffe066' : null,
    isOpen,
    isUnlocked: true,
    isSoulGuarded,
    isSoulLocked: false,
    scale: isOpen ? 1.08 : 0.98,
  };
}

/**
 * Computes visual styling for active Soul Clan eruption portals / rifts (`snap.fissures`).
 */
export function resolveSoulRiftStyle(isBoss: boolean): SoulRiftIconStyle {
  if (isBoss) {
    return {
      isBoss: true,
      bladeFill: '#e879f9',
      rimStroke: '#ff3b6b',
      coreVoid: '#120318',
      corePupil: '#fde047',
      points: 6,
      baseRadius: 6.4,
    };
  }
  return {
    isBoss: false,
    bladeFill: '#38f2a8',
    rimStroke: '#a855f7',
    coreVoid: '#09040d',
    corePupil: '#d8b4fe',
    points: 4,
    baseRadius: 5.0,
  };
}
