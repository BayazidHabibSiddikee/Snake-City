import type {
  MinimapStrongholdMarker,
  SoulStrongholdDef,
  SoulStrongholdThreatLevel,
} from './types.ts';

export interface StrongholdThreatVisualStyle {
  threatLevel: SoulStrongholdThreatLevel;
  badgeLabel: string;
  rimStroke: string;
  bodyFill: string;
  coreFill: string;
  pulseStroke: string;
  zoneFillInner: string;
  zoneStroke: string;
  iconScale: number;
  chevronCount: 1 | 2 | 3;
}

export interface StrongholdMinimapCaption {
  text: string;
  severity: 'none' | 'nearby' | 'danger';
}

export interface StrongholdRadarPingWave {
  /** Normalized progress through this wave's expansion cycle (0..1). */
  phase01: number;
  /** Multiplier applied to dangerRadius / radar ping ring radius. */
  radiusMult: number;
  /** Stroke opacity for this wave (0..1). */
  alpha: number;
  /** Stroke thickness in canvas CSS pixels. */
  strokeWidth: number;
}

export interface StrongholdRadarPingState {
  active: boolean;
  /** Combined proximity + threat escalation factor (0..1). */
  intensity01: number;
  /** Ping emission frequency in pulses per second (Hz). */
  cadenceHz: number;
  /** Peak expansion multiplier reached by each sonar wave. */
  maxRadiusMult: number;
  /** Number of staggered concentric waves currently emitted (1..3). */
  waveCount: 1 | 2 | 3;
  /** Active concentric sonar ping waves. */
  waves: StrongholdRadarPingWave[];
  /** Sharp flash factor (0..1) peaking on each pulse beat and decaying quickly. */
  beatFlash01: number;
  /** Radar bezel warning pulse alpha (0..1) intensifying as the snake nears center. */
  rimPulseAlpha: number;
  /** Sweeping reticle angle in radians for danger-zone telemetry. */
  sweepAngleRad: number;
}

/**
 * Six fortified Soul Clan strongholds positioned across the continent's high-difficulty outer
 * mountain domains (Tiers 7–12). Each stronghold reveals its custom fortress sigil on the
 * Continent Radar only once the player enters its proximity revealRange.
 */
export const SOUL_CLAN_STRONGHOLDS: readonly SoulStrongholdDef[] = [
  {
    id: 'soul-outer-bastion',
    name: 'Ashen Censer Redoubt',
    hallTitle: 'Third Outer Hall',
    region: 'Eastern Escarpment',
    x: 152,
    z: -36,
    difficultyTier: 7,
    threatLevel: 'high',
    dangerRadius: 34,
    revealRange: 130,
  },
  {
    id: 'soul-crimson-saddle',
    name: 'Blood-Jade Soul Sanctum',
    hallTitle: 'Fifth Soul Hall',
    region: 'Southern Abyss',
    x: 78,
    z: 212,
    difficultyTier: 8,
    threatLevel: 'high',
    dangerRadius: 38,
    revealRange: 140,
  },
  {
    id: 'soul-thunder-keep',
    name: 'Thunder-Wraith Bastion',
    hallTitle: 'Sixth Soul Hall',
    region: 'Eastern Colossi',
    x: 248,
    z: 72,
    difficultyTier: 9,
    threatLevel: 'extreme',
    dangerRadius: 42,
    revealRange: 150,
  },
  {
    id: 'soul-frost-crypt',
    name: 'Rime-Lantern Citadel',
    hallTitle: 'Seventh Soul Hall',
    region: 'SW Frozen Peaks',
    x: -186,
    z: 184,
    difficultyTier: 10,
    threatLevel: 'extreme',
    dangerRadius: 44,
    revealRange: 155,
  },
  {
    id: 'soul-stormwall-hold',
    name: 'Ninth Hall Stronghold',
    hallTitle: 'Ninth Soul Hall',
    region: 'NW Stormwall',
    x: -242,
    z: -96,
    difficultyTier: 11,
    threatLevel: 'tribulation',
    dangerRadius: 48,
    revealRange: 165,
  },
  {
    id: 'soul-crown-altar',
    name: 'Abyssal Crown Stronghold',
    hallTitle: 'Sovereign Soul Hall',
    region: 'Roof of the World',
    x: -68,
    z: -262,
    difficultyTier: 12,
    threatLevel: 'tribulation',
    dangerRadius: 50,
    revealRange: 170,
  },
] as const;

const THREAT_STYLES: Record<SoulStrongholdThreatLevel, StrongholdThreatVisualStyle> = {
  high: {
    threatLevel: 'high',
    badgeLabel: 'HIGH THREAT',
    rimStroke: '#e879f9',
    bodyFill: '#1a0b28',
    coreFill: '#38f2a8',
    pulseStroke: 'rgba(232, 121, 249, 0.72)',
    zoneFillInner: 'rgba(192, 132, 252, 0.22)',
    zoneStroke: 'rgba(232, 121, 249, 0.58)',
    iconScale: 1.0,
    chevronCount: 1,
  },
  extreme: {
    threatLevel: 'extreme',
    badgeLabel: 'EXTREME ZONE',
    rimStroke: '#fb7185',
    bodyFill: '#24081e',
    coreFill: '#f43f5e',
    pulseStroke: 'rgba(251, 113, 133, 0.80)',
    zoneFillInner: 'rgba(244, 63, 94, 0.24)',
    zoneStroke: 'rgba(251, 113, 133, 0.68)',
    iconScale: 1.08,
    chevronCount: 2,
  },
  tribulation: {
    threatLevel: 'tribulation',
    badgeLabel: 'TRIBULATION',
    rimStroke: '#ff3b6b',
    bodyFill: '#1c0412',
    coreFill: '#fde047',
    pulseStroke: 'rgba(255, 59, 107, 0.90)',
    zoneFillInner: 'rgba(225, 29, 72, 0.30)',
    zoneStroke: 'rgba(255, 59, 107, 0.82)',
    iconScale: 1.16,
    chevronCount: 3,
  },
};

export function getStrongholdThreatStyle(
  threatLevel: SoulStrongholdThreatLevel,
): StrongholdThreatVisualStyle {
  return THREAT_STYLES[threatLevel];
}

/**
 * Returns only the Soul Clan strongholds currently within detection range of the player.
 * Sorted farthest-to-nearest so that sequential canvas rendering draws the closest stronghold on top.
 */
export function getVisibleSoulStrongholds(
  playerX: number,
  playerZ: number,
  strongholds: readonly SoulStrongholdDef[] = SOUL_CLAN_STRONGHOLDS,
): MinimapStrongholdMarker[] {
  const visible: MinimapStrongholdMarker[] = [];

  for (const s of strongholds) {
    const distance = Math.hypot(s.x - playerX, s.z - playerZ);
    if (distance > s.revealRange) continue;

    const proximity01 =
      s.revealRange > 0 ? Math.max(0, Math.min(1, 1 - distance / s.revealRange)) : 1;

    visible.push({
      id: s.id,
      name: s.name,
      hallTitle: s.hallTitle,
      x: s.x,
      z: s.z,
      difficultyTier: s.difficultyTier,
      threatLevel: s.threatLevel,
      dangerRadius: s.dangerRadius,
      revealRange: s.revealRange,
      distance,
      proximity01,
      inDangerZone: distance <= s.dangerRadius,
    });
  }

  visible.sort((a, b) => b.distance - a.distance);
  return visible;
}

/**
 * Computes a concise minimap caption banner when the player is near or inside a Soul Clan stronghold.
 */
export function getStrongholdMinimapCaption(
  visible: readonly MinimapStrongholdMarker[] | undefined,
): StrongholdMinimapCaption {
  if (!visible || visible.length === 0) {
    return { text: 'CONTINENT RADAR', severity: 'none' };
  }

  // `visible` is sorted farthest-to-nearest, so scan for the nearest stronghold.
  let nearest = visible[0];
  for (let i = 1; i < visible.length; i++) {
    if (visible[i].distance < nearest.distance) {
      nearest = visible[i];
    }
  }

  const distM = Math.max(0, Math.round(nearest.distance));
  if (nearest.inDangerZone) {
    return {
      text: `☠ SOUL STRONGHOLD · T${nearest.difficultyTier}`,
      severity: 'danger',
    };
  }
  return {
    text: `☠ STRONGHOLD · ${distM}m`,
    severity: 'nearby',
  };
}

const THREAT_INTENSITY_BONUS: Record<SoulStrongholdThreatLevel, number> = {
  high: 0,
  extreme: 0.06,
  tribulation: 0.12,
};

/**
 * Computes normalized high-difficulty zone escalation (0..1) from distance to stronghold center.
 * Returns 0 outside revealRange, rises smoothly across the outer warning zone, and climbs sharply
 * inside dangerRadius toward the stronghold core.
 */
export function computeStrongholdZoneIntensity(
  distance: number,
  dangerRadius: number,
  revealRange: number,
  threatLevel: SoulStrongholdThreatLevel,
): number {
  if (!Number.isFinite(distance) || revealRange <= 0 || distance > revealRange) {
    return 0;
  }

  const clampedDist = Math.max(0, distance);
  const safeDanger = Math.max(1, Math.min(revealRange * 0.9, dangerRadius));
  const outerSpan = Math.max(1, revealRange - safeDanger);

  let spatialScore: number;
  if (clampedDist > safeDanger) {
    // 0 at revealRange edge -> 0.50 at dangerRadius perimeter
    const outerFrac = 1 - (clampedDist - safeDanger) / outerSpan;
    spatialScore = 0.06 + Math.pow(Math.max(0, Math.min(1, outerFrac)), 1.15) * 0.44;
  } else {
    // 0.50 at dangerRadius perimeter -> 0.88 at center (reserving 0.12 for threat-level boost)
    const innerFrac = 1 - clampedDist / safeDanger;
    spatialScore = 0.50 + Math.pow(Math.max(0, Math.min(1, innerFrac)), 0.85) * 0.38;
  }

  const bonus = THREAT_INTENSITY_BONUS[threatLevel] ?? 0;
  return Math.max(0, Math.min(1, spatialScore + bonus));
}

export interface ComputeStrongholdRadarPingInput {
  distance: number;
  dangerRadius: number;
  revealRange: number;
  threatLevel: SoulStrongholdThreatLevel;
  inDangerZone: boolean;
}

/**
 * Computes deterministic rhythmic sonar / radar pulse parameters for a Soul Clan stronghold.
 * As the serpent draws nearer to the stronghold center, cadence, wave count, sweep reach,
 * beat flash, and bezel warning glow intensify smoothly.
 */
export function computeStrongholdRadarPing(
  input: ComputeStrongholdRadarPingInput,
  nowSec: number,
): StrongholdRadarPingState {
  const { distance, dangerRadius, revealRange, threatLevel, inDangerZone } = input;
  const intensity01 = computeStrongholdZoneIntensity(
    distance,
    dangerRadius,
    revealRange,
    threatLevel,
  );

  if (intensity01 <= 0) {
    return {
      active: false,
      intensity01: 0,
      cadenceHz: 0,
      maxRadiusMult: 0,
      waveCount: 1,
      waves: [],
      beatFlash01: 0,
      rimPulseAlpha: 0,
      sweepAngleRad: 0,
    };
  }

  const cadenceHz = 0.65 + intensity01 * 1.65;
  const maxRadiusMult = 0.92 + intensity01 * 1.24;
  const waveCount: 1 | 2 | 3 =
    intensity01 >= 0.68 || (inDangerZone && intensity01 >= 0.62)
      ? 3
      : intensity01 >= 0.32
        ? 2
        : 1;

  const safeNow = Number.isFinite(nowSec) ? Math.max(0, nowSec) : 0;
  const rawCycle = (safeNow * cadenceHz) % 1;
  const cycle = rawCycle < 0 ? rawCycle + 1 : rawCycle;

  // Sharp flash on each beat emission (phase ~0) that decays smoothly across the pulse interval
  const beatFlash01 = Math.pow(Math.max(0, 1 - cycle), 2.5);

  const waves: StrongholdRadarPingWave[] = [];
  for (let i = 0; i < waveCount; i++) {
    const phase01 = (cycle + i / waveCount) % 1;
    // Ease-out expansion so waves burst outward briskly then linger softly at edge
    const eased = 1 - Math.pow(1 - phase01, 1.75);
    const radiusMult = 0.22 + eased * (maxRadiusMult - 0.22);
    const fade = Math.pow(1 - phase01, 1.35);
    const alpha = Math.max(0.04, fade * (0.34 + intensity01 * 0.58));
    const strokeWidth = 1.0 + intensity01 * 1.35 * (1 - phase01 * 0.45);
    waves.push({
      phase01,
      radiusMult,
      alpha,
      strokeWidth,
    });
  }

  const rimPulseAlpha = Math.max(
    0,
    Math.min(0.95, intensity01 * (0.22 + 0.56 * (0.32 + 0.68 * beatFlash01))),
  );
  const sweepAngleRad = (safeNow * (1.1 + intensity01 * 2.4)) % (Math.PI * 2);

  return {
    active: true,
    intensity01,
    cadenceHz,
    maxRadiusMult,
    waveCount,
    waves,
    beatFlash01,
    rimPulseAlpha,
    sweepAngleRad,
  };
}
