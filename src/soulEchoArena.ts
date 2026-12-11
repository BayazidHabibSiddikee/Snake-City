import type { LootRarity } from './loot.ts';
import { WORLD_LAKES, isDeepWater, isInWorldBounds, terrainHeightAt } from './terrain.ts';
import {
  WATER_LEVEL,
  type BeastState,
  type BiomeId,
  type SpeedPreset,
  type WeatherMode,
} from './types.ts';

export const SOUL_ECHO_RUNS_STORAGE_KEY = 'SERPENT_PEAKS_SOUL_ECHO_RUNS_V1';
export const SOUL_ECHO_ARENA_RADIUS = 32;
export const SOUL_ECHO_TRAIL_SEGMENTS = 14;
export const MAX_RECORDED_PLAYER_GHOST_RUNS = 12;

export type GhostRunCombatStyle = 'agile' | 'tempest' | 'sovereign' | 'abyssal';

export interface GhostRunSamplePoint {
  dx: number;
  dz: number;
  heading: number;
  boost: boolean;
}

export interface GhostRunSnapshot {
  id: string;
  title: string;
  recordedAt: number;
  level: number;
  stageTitle: string;
  realmName: string;
  score: number;
  biome: BiomeId;
  weather: WeatherMode;
  speedPreset: SpeedPreset;
  durationSec: number;
  maxCombo: number;
  beastsDefeated: number;
  ghostsDefeated: number;
  altitudeMeters: number;
  combatStyle: GhostRunCombatStyle;
  primaryColorHex: number;
  snakeLength: number;
  wayPoints: GhostRunSamplePoint[];
  originLabel: string;
  isAncestralBaseline?: boolean;
  defeatedCount: number;
  bestClearTimeSec: number | null;
}

export interface SoulEchoComputedStats {
  maxHp: number;
  speed: number;
  meleeDamage: number;
  projectileDamage: number;
  shockwaveDamage: number;
  xpReward: number;
  scoreReward: number;
  minDropRarity: LootRarity;
  echoScale: number;
  accentHex: number;
  accentCssHex: string;
}

export type SoulEchoPhase = 'intro' | 'fighting' | 'victory' | 'defeat';

export type SoulEchoAiMode =
  | 'replay'
  | 'hunt'
  | 'windup'
  | 'lunge'
  | 'shockwave_cast'
  | 'stagger'
  | 'recover';

export interface SoulEchoTrailNode {
  x: number;
  y: number;
  z: number;
  heading: number;
}

export interface SoulEchoOpponentState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  heading: number;
  speed: number;
  hp: number;
  maxHp: number;
  scale: number;
  radius: number;
  aiMode: SoulEchoAiMode;
  aiTimer: number;
  waypointIndex: number;
  attackCooldown: number;
  pendingAttackKind: 'volley' | 'shockwave' | 'lunge';
  hitFlash: number;
  animPhase: number;
  accentHex: number;
  trail: SoulEchoTrailNode[];
}

export interface SoulEchoArenaState {
  active: boolean;
  phase: SoulEchoPhase;
  centerX: number;
  centerZ: number;
  arenaRadius: number;
  ghost: GhostRunSnapshot;
  stats: SoulEchoComputedStats;
  opponent: SoulEchoOpponentState;
  elapsedSec: number;
  battleSec: number;
  phaseTimer: number;
  introDurationSec: number;
  damageDealt: number;
  damageTaken: number;
  rewardClaimed: boolean;
  lastDropSummary: string | null;
}

export type SoulEchoStepEvent =
  | { type: 'battle_started' }
  | { type: 'opponent_windup'; attackKind: 'volley' | 'shockwave' | 'lunge' }
  | { type: 'fire_volley'; x: number; y: number; z: number; heading: number; count: number; damage: number; colorHex: number }
  | { type: 'shockwave_pulse'; x: number; y: number; z: number; maxRadius: number; damage: number; colorHex: number }
  | { type: 'lunge_start'; x: number; y: number; z: number; colorHex: number }
  | { type: 'melee_clash'; damage: number; pushX: number; pushZ: number };

function buildCyclicWaypoints(radius: number, lobes: number, count = 16): GhostRunSamplePoint[] {
  const pts: GhostRunSamplePoint[] = [];
  for (let i = 0; i < count; i++) {
    const t = (i / count) * Math.PI * 2;
    const r = radius * (0.68 + 0.32 * Math.cos(t * lobes));
    const dx = Number((Math.sin(t) * r).toFixed(2));
    const dz = Number((Math.cos(t) * r).toFixed(2));
    const nextT = ((i + 1) / count) * Math.PI * 2;
    const nextR = radius * (0.68 + 0.32 * Math.cos(nextT * lobes));
    const ndx = Math.sin(nextT) * nextR;
    const ndz = Math.cos(nextT) * nextR;
    pts.push({
      dx,
      dz,
      heading: Number(Math.atan2(ndx - dx, ndz - dz).toFixed(3)),
      boost: i % 4 === 0,
    });
  }
  return pts;
}

export const ANCESTRAL_SOUL_ECHO_RUNS: readonly GhostRunSnapshot[] = [
  {
    id: 'ancestral-wraith-fang',
    title: 'Echo of Wraith-Fang Initiate',
    recordedAt: 1700000001000,
    level: 3,
    stageTitle: 'Horned Spirit Viper',
    realmName: 'Dou Zhe',
    score: 1850,
    biome: 'mountain',
    weather: 'mist',
    speedPreset: 'classic',
    durationSec: 165,
    maxCombo: 4,
    beastsDefeated: 6,
    ghostsDefeated: 2,
    altitudeMeters: 180,
    combatStyle: 'agile',
    primaryColorHex: 0x38f2a8,
    snakeLength: 14,
    wayPoints: buildCyclicWaypoints(16, 2, 16),
    originLabel: 'Ancestral Nether Echo · Tier 3',
    isAncestralBaseline: true,
    defeatedCount: 0,
    bestClearTimeSec: null,
  },
  {
    id: 'ancestral-mist-sovereign',
    title: 'Echo of Azure Mist Naga',
    recordedAt: 1700000002000,
    level: 7,
    stageTitle: 'Cloudscale Serpent',
    realmName: 'Dou Wang',
    score: 5400,
    biome: 'mountain',
    weather: 'storm',
    speedPreset: 'classic',
    durationSec: 340,
    maxCombo: 6,
    beastsDefeated: 15,
    ghostsDefeated: 6,
    altitudeMeters: 440,
    combatStyle: 'tempest',
    primaryColorHex: 0x22d3ee,
    snakeLength: 24,
    wayPoints: buildCyclicWaypoints(20, 3, 18),
    originLabel: 'Ancestral Nether Echo · Tier 7',
    isAncestralBaseline: true,
    defeatedCount: 0,
    bestClearTimeSec: null,
  },
  {
    id: 'ancestral-void-emperor',
    title: 'Echo of Nether-Void Dou Di',
    recordedAt: 1700000003000,
    level: 11,
    stageTitle: 'Half-Human Avatar',
    realmName: 'Dou Sheng',
    score: 12800,
    biome: 'mountain',
    weather: 'blizzard',
    speedPreset: 'turbo',
    durationSec: 620,
    maxCombo: 8,
    beastsDefeated: 32,
    ghostsDefeated: 14,
    altitudeMeters: 780,
    combatStyle: 'abyssal',
    primaryColorHex: 0xc084fc,
    snakeLength: 38,
    wayPoints: buildCyclicWaypoints(22, 4, 20),
    originLabel: 'Ancestral Nether Echo · Tier 11',
    isAncestralBaseline: true,
    defeatedCount: 0,
    bestClearTimeSec: null,
  },
];

export function formatAccentCssHex(hex: number): string {
  return `#${Math.max(0, Math.min(0xffffff, Math.floor(hex))).toString(16).padStart(6, '0')}`;
}

export function normalizeGhostWaypoints(
  rawPoints: ReadonlyArray<{ x: number; z: number; heading: number; boost?: boolean }>,
  maxRadius = SOUL_ECHO_ARENA_RADIUS - 7,
): GhostRunSamplePoint[] {
  if (rawPoints.length === 0) {
    return buildCyclicWaypoints(16, 2, 16);
  }
  let sumX = 0;
  let sumZ = 0;
  for (const pt of rawPoints) {
    sumX += pt.x;
    sumZ += pt.z;
  }
  const cx = sumX / rawPoints.length;
  const cz = sumZ / rawPoints.length;

  let maxSpan = 1;
  for (const pt of rawPoints) {
    const d = Math.hypot(pt.x - cx, pt.z - cz);
    if (d > maxSpan) maxSpan = d;
  }
  const scale = maxSpan > maxRadius ? maxRadius / maxSpan : maxSpan < 10 ? 15 / maxSpan : 1;

  const stride = Math.max(1, Math.floor(rawPoints.length / 20));
  const out: GhostRunSamplePoint[] = [];
  for (let i = 0; i < rawPoints.length && out.length < 24; i += stride) {
    const pt = rawPoints[i];
    out.push({
      dx: Number(((pt.x - cx) * scale).toFixed(2)),
      dz: Number(((pt.z - cz) * scale).toFixed(2)),
      heading: Number(pt.heading.toFixed(3)),
      boost: Boolean(pt.boost),
    });
  }
  return out.length >= 3 ? out : buildCyclicWaypoints(16, 2, 16);
}

export function deriveGhostCombatStyle(input: {
  level: number;
  maxCombo: number;
  ghostsDefeated: number;
  speedPreset: SpeedPreset;
}): GhostRunCombatStyle {
  if (input.level >= 10 || input.ghostsDefeated >= 10) return 'abyssal';
  if (input.level >= 7 || input.speedPreset === 'turbo') return 'sovereign';
  if (input.maxCombo >= 4 || input.level >= 4) return 'tempest';
  return 'agile';
}

export interface CreateGhostRunInput {
  id?: string;
  title?: string;
  level: number;
  stageTitle: string;
  realmName: string;
  score: number;
  biome: BiomeId;
  weather: WeatherMode;
  speedPreset: SpeedPreset;
  durationSec: number;
  maxCombo: number;
  beastsDefeated: number;
  ghostsDefeated: number;
  altitudeMeters: number;
  primaryColorHex: number;
  snakeLength: number;
  trailSamples: ReadonlyArray<{ x: number; z: number; heading: number; boost?: boolean }>;
  originLabel: string;
}

export function createGhostRunSnapshot(input: CreateGhostRunInput): GhostRunSnapshot {
  const level = Math.max(1, Math.min(12, Math.floor(input.level)));
  const combatStyle = deriveGhostCombatStyle({
    level,
    maxCombo: input.maxCombo,
    ghostsDefeated: input.ghostsDefeated,
    speedPreset: input.speedPreset,
  });
  const defaultTitle = `Echo · ${input.stageTitle} (Lv ${level})`;
  return {
    id: input.id ?? `echo-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`,
    title: (input.title || defaultTitle).slice(0, 48),
    recordedAt: Date.now(),
    level,
    stageTitle: input.stageTitle,
    realmName: input.realmName,
    score: Math.max(0, Math.round(input.score)),
    biome: input.biome,
    weather: input.weather,
    speedPreset: input.speedPreset,
    durationSec: Math.max(1, Math.round(input.durationSec)),
    maxCombo: Math.max(0, Math.floor(input.maxCombo)),
    beastsDefeated: Math.max(0, Math.floor(input.beastsDefeated)),
    ghostsDefeated: Math.max(0, Math.floor(input.ghostsDefeated)),
    altitudeMeters: Math.max(0, Math.round(input.altitudeMeters)),
    combatStyle,
    primaryColorHex: input.primaryColorHex,
    snakeLength: Math.max(8, Math.min(64, Math.floor(input.snakeLength))),
    wayPoints: normalizeGhostWaypoints(input.trailSamples),
    originLabel: input.originLabel,
    isAncestralBaseline: false,
    defeatedCount: 0,
    bestClearTimeSec: null,
  };
}

function sanitizeLoadedGhostRun(raw: unknown): GhostRunSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<GhostRunSnapshot>;
  if (typeof r.id !== 'string' || !r.id) return null;
  const level = typeof r.level === 'number' && Number.isFinite(r.level)
    ? Math.max(1, Math.min(12, Math.floor(r.level)))
    : 1;
  const style: GhostRunCombatStyle =
    r.combatStyle === 'abyssal' ||
    r.combatStyle === 'sovereign' ||
    r.combatStyle === 'tempest' ||
    r.combatStyle === 'agile'
      ? r.combatStyle
      : deriveGhostCombatStyle({
          level,
          maxCombo: Number(r.maxCombo) || 0,
          ghostsDefeated: Number(r.ghostsDefeated) || 0,
          speedPreset: r.speedPreset === 'turbo' ? 'turbo' : 'classic',
        });

  const cleanWaypoints = Array.isArray(r.wayPoints)
    ? r.wayPoints
        .filter(
          (p): p is GhostRunSamplePoint =>
            Boolean(p) &&
            typeof p.dx === 'number' &&
            Number.isFinite(p.dx) &&
            typeof p.dz === 'number' &&
            Number.isFinite(p.dz) &&
            typeof p.heading === 'number' &&
            Number.isFinite(p.heading),
        )
        .slice(0, 24)
    : [];

  return {
    id: r.id,
    title: typeof r.title === 'string' && r.title ? r.title.slice(0, 48) : `Echo Lv ${level}`,
    recordedAt: typeof r.recordedAt === 'number' && Number.isFinite(r.recordedAt) ? r.recordedAt : Date.now(),
    level,
    stageTitle: typeof r.stageTitle === 'string' && r.stageTitle ? r.stageTitle : 'Mountain Serpent',
    realmName: typeof r.realmName === 'string' && r.realmName ? r.realmName : 'Dou Zhi Li',
    score: typeof r.score === 'number' && Number.isFinite(r.score) ? Math.max(0, Math.round(r.score)) : 0,
    biome: r.biome === 'jungle' ? 'jungle' : 'mountain',
    weather:
      r.weather === 'clear' ||
      r.weather === 'mist' ||
      r.weather === 'fog' ||
      r.weather === 'rain' ||
      r.weather === 'storm' ||
      r.weather === 'blizzard' ||
      r.weather === 'ashstorm'
        ? r.weather
        : 'mist',
    speedPreset: r.speedPreset === 'chill' || r.speedPreset === 'turbo' ? r.speedPreset : 'classic',
    durationSec: typeof r.durationSec === 'number' && Number.isFinite(r.durationSec) ? Math.max(1, Math.round(r.durationSec)) : 60,
    maxCombo: typeof r.maxCombo === 'number' && Number.isFinite(r.maxCombo) ? Math.max(0, Math.floor(r.maxCombo)) : 0,
    beastsDefeated: typeof r.beastsDefeated === 'number' && Number.isFinite(r.beastsDefeated) ? Math.max(0, Math.floor(r.beastsDefeated)) : 0,
    ghostsDefeated: typeof r.ghostsDefeated === 'number' && Number.isFinite(r.ghostsDefeated) ? Math.max(0, Math.floor(r.ghostsDefeated)) : 0,
    altitudeMeters: typeof r.altitudeMeters === 'number' && Number.isFinite(r.altitudeMeters) ? Math.max(0, Math.round(r.altitudeMeters)) : 60,
    combatStyle: style,
    primaryColorHex: typeof r.primaryColorHex === 'number' && Number.isFinite(r.primaryColorHex) ? r.primaryColorHex : 0x22d3ee,
    snakeLength: typeof r.snakeLength === 'number' && Number.isFinite(r.snakeLength) ? Math.max(8, Math.min(64, Math.floor(r.snakeLength))) : 12,
    wayPoints: cleanWaypoints.length >= 3 ? cleanWaypoints : buildCyclicWaypoints(16, 2, 16),
    originLabel: typeof r.originLabel === 'string' && r.originLabel ? r.originLabel : 'Recorded Past Run',
    isAncestralBaseline: Boolean(r.isAncestralBaseline),
    defeatedCount: typeof r.defeatedCount === 'number' && Number.isFinite(r.defeatedCount) ? Math.max(0, Math.floor(r.defeatedCount)) : 0,
    bestClearTimeSec:
      typeof r.bestClearTimeSec === 'number' && Number.isFinite(r.bestClearTimeSec) && r.bestClearTimeSec > 0
        ? Number(r.bestClearTimeSec.toFixed(1))
        : null,
  };
}

export function mergeWithAncestralEchoes(runs: readonly GhostRunSnapshot[]): GhostRunSnapshot[] {
  const byId = new Map<string, GhostRunSnapshot>();
  for (const base of ANCESTRAL_SOUL_ECHO_RUNS) {
    byId.set(base.id, { ...base, wayPoints: base.wayPoints.map((p) => ({ ...p })) });
  }
  const playerRuns: GhostRunSnapshot[] = [];
  for (const r of runs) {
    if (r.isAncestralBaseline && byId.has(r.id)) {
      const base = byId.get(r.id)!;
      byId.set(r.id, {
        ...base,
        defeatedCount: Math.max(base.defeatedCount, r.defeatedCount),
        bestClearTimeSec:
          r.bestClearTimeSec !== null
            ? base.bestClearTimeSec !== null
              ? Math.min(base.bestClearTimeSec, r.bestClearTimeSec)
              : r.bestClearTimeSec
            : base.bestClearTimeSec,
      });
    } else if (!r.isAncestralBaseline) {
      playerRuns.push(r);
    }
  }
  playerRuns.sort((a, b) => b.recordedAt - a.recordedAt);
  const cappedPlayer = playerRuns.slice(0, MAX_RECORDED_PLAYER_GHOST_RUNS);
  return [...cappedPlayer, ...Array.from(byId.values())];
}

export function loadSoulEchoRuns(): GhostRunSnapshot[] {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(SOUL_ECHO_RUNS_STORAGE_KEY) : null;
    if (!raw) return mergeWithAncestralEchoes([]);
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return mergeWithAncestralEchoes([]);
    const sanitized = parsed
      .map(sanitizeLoadedGhostRun)
      .filter((x): x is GhostRunSnapshot => x !== null);
    return mergeWithAncestralEchoes(sanitized);
  } catch {
    return mergeWithAncestralEchoes([]);
  }
}

export function persistSoulEchoRuns(runs: readonly GhostRunSnapshot[]): GhostRunSnapshot[] {
  const merged = mergeWithAncestralEchoes(runs);
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(SOUL_ECHO_RUNS_STORAGE_KEY, JSON.stringify(merged));
    }
  } catch {
    // ignore storage errors
  }
  return merged;
}

export function saveSoulEchoRun(
  run: GhostRunSnapshot,
  existingRuns: readonly GhostRunSnapshot[] = loadSoulEchoRuns(),
): GhostRunSnapshot[] {
  const filtered = existingRuns.filter((r) => r.id !== run.id);
  return persistSoulEchoRuns([run, ...filtered]);
}

export function recordSoulEchoVictory(
  runs: readonly GhostRunSnapshot[],
  echoId: string,
  clearTimeSec: number,
): GhostRunSnapshot[] {
  const cleanTime = Number(Math.max(1, clearTimeSec).toFixed(1));
  const updated = runs.map((r) => {
    if (r.id !== echoId) return r;
    return {
      ...r,
      defeatedCount: r.defeatedCount + 1,
      bestClearTimeSec:
        r.bestClearTimeSec === null ? cleanTime : Math.min(r.bestClearTimeSec, cleanTime),
    };
  });
  return persistSoulEchoRuns(updated);
}

export function computeSoulEchoArenaStats(
  ghost: GhostRunSnapshot,
  playerLevel: number,
  speedPreset: SpeedPreset,
): SoulEchoComputedStats {
  const effectiveTier = Math.max(ghost.level, Math.round((ghost.level + playerLevel) * 0.5));
  const tierFactor = 1 + (effectiveTier - 1) * 0.24;
  const presetFactor = speedPreset === 'turbo' ? 1.16 : speedPreset === 'chill' ? 0.88 : 1.0;
  const styleBonus =
    ghost.combatStyle === 'abyssal'
      ? 1.24
      : ghost.combatStyle === 'sovereign'
        ? 1.14
        : ghost.combatStyle === 'tempest'
          ? 1.06
          : 0.96;

  const maxHp = Math.round(420 * tierFactor * presetFactor * styleBonus);
  const speed = Number((6.2 + Math.min(5.2, effectiveTier * 0.36) * (ghost.combatStyle === 'agile' ? 1.12 : 1.0)).toFixed(2));
  const meleeDamage = Math.round(18 * (1 + (effectiveTier - 1) * 0.14) * presetFactor);
  const projectileDamage = Math.round(15 * (1 + (effectiveTier - 1) * 0.14) * presetFactor);
  const shockwaveDamage = Math.round(23 * (1 + (effectiveTier - 1) * 0.14) * presetFactor);
  const xpReward = Math.round(320 + ghost.level * 65 + Math.min(450, ghost.score * 0.035));
  const scoreReward = Math.round(480 + ghost.level * 90);

  const minDropRarity: LootRarity =
    ghost.level >= 9 || ghost.combatStyle === 'abyssal'
      ? 'mythic'
      : ghost.level >= 5 || ghost.combatStyle === 'sovereign'
        ? 'epic'
        : 'rare';

  const echoScale = Number((1.08 + Math.min(0.42, (ghost.level - 1) * 0.038)).toFixed(2));
  const accentHex =
    minDropRarity === 'mythic'
      ? 0xe879f9
      : minDropRarity === 'epic'
        ? 0xa855f7
        : ghost.primaryColorHex || 0x22d3ee;

  return {
    maxHp,
    speed,
    meleeDamage,
    projectileDamage,
    shockwaveDamage,
    xpReward,
    scoreReward,
    minDropRarity,
    echoScale,
    accentHex,
    accentCssHex: formatAccentCssHex(accentHex),
  };
}

export function resolveNetherArenaArtifactRarity(
  ghost: GhostRunSnapshot,
  playerLevel: number,
  clearTimeSec: number,
): LootRarity {
  if (ghost.level >= 9 || ghost.combatStyle === 'abyssal' || (ghost.level >= 6 && clearTimeSec <= 30)) {
    return 'mythic';
  }
  if (ghost.level >= 5 || ghost.combatStyle === 'sovereign' || playerLevel >= 7 || clearTimeSec <= 25) {
    return 'epic';
  }
  return 'rare';
}

/**
 * Picks a clean, dry, gently sloped arena coordinate away from alpine lakes.
 */
export function findSoulEchoArenaSpot(biome: BiomeId): { x: number; z: number } {
  const candidates = [
    { x: -18, z: 4 },
    { x: -24, z: -8 },
    { x: 0, z: 4 },
    { x: -32, z: 16 },
  ];
  for (const c of candidates) {
    if (!isInWorldBounds(c.x, c.z)) continue;
    let nearLake = false;
    for (const lake of WORLD_LAKES) {
      if (Math.hypot(c.x - lake.x, c.z - lake.z) < lake.radius + SOUL_ECHO_ARENA_RADIUS + 1) {
        nearLake = true;
        break;
      }
    }
    if (!nearLake && !isDeepWater(c.x, c.z, biome)) {
      const h = terrainHeightAt(c.x, c.z, biome);
      if (h > WATER_LEVEL + 1.0) return c;
    }
  }
  return { x: -18, z: 4 };
}

export function createSoulEchoArenaState(
  ghost: GhostRunSnapshot,
  centerX: number,
  centerZ: number,
  playerLevel: number,
  speedPreset: SpeedPreset,
  getGroundY: (x: number, z: number) => number,
): SoulEchoArenaState {
  const stats = computeSoulEchoArenaStats(ghost, playerLevel, speedPreset);
  const startX = centerX;
  const startZ = centerZ - 14;
  const startY = getGroundY(startX, startZ);
  const heading = 0; // faces South (+Z) toward entering player

  const trail: SoulEchoTrailNode[] = [];
  for (let i = 0; i < SOUL_ECHO_TRAIL_SEGMENTS; i++) {
    const tz = startZ - (i + 1) * 0.88;
    trail.push({
      x: startX,
      y: getGroundY(startX, tz),
      z: tz,
      heading,
    });
  }

  return {
    active: true,
    phase: 'intro',
    centerX,
    centerZ,
    arenaRadius: SOUL_ECHO_ARENA_RADIUS,
    ghost,
    stats,
    opponent: {
      x: startX,
      y: startY,
      z: startZ,
      vx: 0,
      vz: 0,
      heading,
      speed: stats.speed,
      hp: stats.maxHp,
      maxHp: stats.maxHp,
      scale: stats.echoScale,
      radius: 1.55 * Math.min(1.25, stats.echoScale),
      aiMode: 'replay',
      aiTimer: 1.4,
      waypointIndex: 0,
      attackCooldown: 1.4,
      pendingAttackKind: 'volley',
      hitFlash: 0,
      animPhase: 0,
      accentHex: stats.accentHex,
      trail,
    },
    elapsedSec: 0,
    battleSec: 0,
    phaseTimer: 1.4,
    introDurationSec: 1.4,
    damageDealt: 0,
    damageTaken: 0,
    rewardClaimed: false,
    lastDropSummary: null,
  };
}

function wrapAngleDiff(target: number, current: number): number {
  return ((target - current + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
}

export function stepSoulEchoArena(
  arena: SoulEchoArenaState,
  dt: number,
  player: { x: number; y: number; z: number; heading: number },
  getGroundY: (x: number, z: number) => number,
): {
  events: SoulEchoStepEvent[];
  clampedPlayerPos: { x: number; z: number; inwardHeading: number } | null;
} {
  const events: SoulEchoStepEvent[] = [];
  arena.elapsedSec += dt;

  const op = arena.opponent;
  if (op.hitFlash > 0) op.hitFlash = Math.max(0, op.hitFlash - dt);

  // Enforce circular spectral arena containment for the player
  let clampedPlayerPos: { x: number; z: number; inwardHeading: number } | null = null;
  const pDx = player.x - arena.centerX;
  const pDz = player.z - arena.centerZ;
  const pRadial = Math.hypot(pDx, pDz);
  const maxPlayerR = arena.arenaRadius - 1.1;
  if (pRadial > maxPlayerR && pRadial > 0.001) {
    const nx = pDx / pRadial;
    const nz = pDz / pRadial;
    clampedPlayerPos = {
      x: arena.centerX + nx * maxPlayerR,
      z: arena.centerZ + nz * maxPlayerR,
      inwardHeading: Math.atan2(-nx, -nz),
    };
  }

  if (arena.phase === 'intro') {
    arena.phaseTimer = Math.max(0, arena.phaseTimer - dt);
    op.heading = Math.atan2(player.x - op.x, player.z - op.z);
    op.animPhase += dt * 3.4;
    if (arena.phaseTimer <= 0) {
      arena.phase = 'fighting';
      op.aiMode = 'replay';
      op.aiTimer = 2.0;
      events.push({ type: 'battle_started' });
    }
    return { events, clampedPlayerPos };
  }

  if (arena.phase !== 'fighting') {
    op.animPhase += dt * 1.4;
    return { events, clampedPlayerPos };
  }

  arena.battleSec += dt;
  if (op.attackCooldown > 0) {
    op.attackCooldown = Math.max(0, op.attackCooldown - dt);
  }

  const dxToPlayer = player.x - op.x;
  const dzToPlayer = player.z - op.z;
  const distToPlayer = Math.hypot(dxToPlayer, dzToPlayer);
  const angleToPlayer = Math.atan2(dxToPlayer, dzToPlayer);

  if (op.aiMode === 'replay' || op.aiMode === 'hunt') {
    if (op.attackCooldown <= 0 && distToPlayer < 29) {
      op.aiMode = 'windup';
      op.aiTimer = arena.ghost.combatStyle === 'abyssal' ? 0.78 : 0.9;
      if (distToPlayer < 10.5) {
        op.pendingAttackKind = 'shockwave';
      } else if (distToPlayer < 17 && op.aiMode !== 'windup') {
        op.pendingAttackKind = 'lunge';
      } else {
        op.pendingAttackKind = distToPlayer < 16 && (Math.floor(arena.battleSec) % 2 === 0)
          ? 'lunge'
          : 'volley';
      }
      events.push({ type: 'opponent_windup', attackKind: op.pendingAttackKind });
    } else {
      op.aiTimer -= dt;
      if (op.aiMode === 'replay') {
        const wp = arena.ghost.wayPoints[op.waypointIndex % arena.ghost.wayPoints.length];
        const targetX = arena.centerX + wp.dx * 0.7 + (player.x - arena.centerX) * 0.3;
        const targetZ = arena.centerZ + wp.dz * 0.7 + (player.z - arena.centerZ) * 0.3;
        const wx = targetX - op.x;
        const wz = targetZ - op.z;
        const wDist = Math.hypot(wx, wz);
        if (wDist < 4.5) {
          op.waypointIndex = (op.waypointIndex + 1) % arena.ghost.wayPoints.length;
        }
        const desired = Math.atan2(wx, wz);
        const diff = wrapAngleDiff(desired, op.heading);
        op.heading += Math.max(-3.6 * dt, Math.min(3.6 * dt, diff));
        const spd = op.speed * (wp.boost ? 1.24 : 0.94);
        op.vx = Math.sin(op.heading) * spd;
        op.vz = Math.cos(op.heading) * spd;
        if (op.aiTimer <= 0) {
          op.aiMode = 'hunt';
          op.aiTimer = 2.4;
        }
      } else {
        const diff = wrapAngleDiff(angleToPlayer, op.heading);
        op.heading += Math.max(-4.1 * dt, Math.min(4.1 * dt, diff));
        const spd = op.speed * (distToPlayer > 14 ? 1.12 : 0.85);
        op.vx = Math.sin(op.heading) * spd;
        op.vz = Math.cos(op.heading) * spd;
        if (op.aiTimer <= 0) {
          op.aiMode = 'replay';
          op.aiTimer = 2.6;
        }
      }
    }
  } else if (op.aiMode === 'windup') {
    const diff = wrapAngleDiff(angleToPlayer, op.heading);
    op.heading += Math.max(-2.8 * dt, Math.min(2.8 * dt, diff));
    op.vx *= Math.exp(-7 * dt);
    op.vz *= Math.exp(-7 * dt);
    op.aiTimer -= dt;
    if (op.aiTimer <= 0) {
      if (op.pendingAttackKind === 'shockwave') {
        op.aiMode = 'shockwave_cast';
        op.aiTimer = 0.55;
        op.attackCooldown = 2.4;
        events.push({
          type: 'shockwave_pulse',
          x: op.x,
          y: op.y,
          z: op.z,
          maxRadius: 11.8,
          damage: arena.stats.shockwaveDamage,
          colorHex: op.accentHex,
        });
      } else if (op.pendingAttackKind === 'lunge') {
        op.aiMode = 'lunge';
        op.aiTimer = 0.58;
        op.attackCooldown = 2.1;
        op.vx = Math.sin(op.heading) * (op.speed * 2.05);
        op.vz = Math.cos(op.heading) * (op.speed * 2.05);
        events.push({
          type: 'lunge_start',
          x: op.x,
          y: op.y,
          z: op.z,
          colorHex: op.accentHex,
        });
      } else {
        op.aiMode = 'recover';
        op.aiTimer = 0.65;
        op.attackCooldown = arena.ghost.combatStyle === 'abyssal' ? 1.85 : 2.15;
        const volleyCount =
          arena.ghost.combatStyle === 'abyssal' || arena.ghost.combatStyle === 'sovereign' ? 5 : 3;
        events.push({
          type: 'fire_volley',
          x: op.x,
          y: op.y + 1.5,
          z: op.z,
          heading: angleToPlayer,
          count: volleyCount,
          damage: arena.stats.projectileDamage,
          colorHex: op.accentHex,
        });
      }
    }
  } else if (op.aiMode === 'lunge' || op.aiMode === 'shockwave_cast') {
    op.aiTimer -= dt;
    if (op.aiMode === 'shockwave_cast') {
      op.vx *= Math.exp(-5 * dt);
      op.vz *= Math.exp(-5 * dt);
    }
    if (op.aiTimer <= 0) {
      op.aiMode = 'recover';
      op.aiTimer = 0.52;
    }
  } else if (op.aiMode === 'stagger' || op.aiMode === 'recover') {
    op.vx *= Math.exp(-6.2 * dt);
    op.vz *= Math.exp(-6.2 * dt);
    op.aiTimer -= dt;
    if (op.aiTimer <= 0) {
      op.aiMode = 'replay';
      op.aiTimer = 2.2;
    }
  }

  // Integrate opponent position & softly keep inside spectral arena ring
  op.x += op.vx * dt;
  op.z += op.vz * dt;
  const oDx = op.x - arena.centerX;
  const oDz = op.z - arena.centerZ;
  const oRadial = Math.hypot(oDx, oDz);
  const maxOpR = arena.arenaRadius - 2.4;
  if (oRadial > maxOpR && oRadial > 0.001) {
    op.x = arena.centerX + (oDx / oRadial) * maxOpR;
    op.z = arena.centerZ + (oDz / oRadial) * maxOpR;
    op.heading = Math.atan2(-oDx, -oDz);
  }
  op.y = getGroundY(op.x, op.z);
  op.animPhase += dt * (2.6 + Math.hypot(op.vx, op.vz) * 0.36);

  // Follow-the-leader trailing spectral body segments
  let prevX = op.x;
  let prevZ = op.z;
  let prevHeading = op.heading;
  const segDist = 0.85 * Math.min(1.25, op.scale);
  for (let i = 0; i < op.trail.length; i++) {
    const node = op.trail[i];
    const tx = prevX - node.x;
    const tz = prevZ - node.z;
    const dist = Math.hypot(tx, tz) || 0.001;
    if (dist > segDist) {
      const pull = (dist - segDist) / dist;
      node.x += tx * pull;
      node.z += tz * pull;
      node.heading = Math.atan2(tx, tz);
    } else {
      node.heading = prevHeading;
    }
    node.y = getGroundY(node.x, node.z);
    prevX = node.x;
    prevZ = node.z;
    prevHeading = node.heading;
  }

  // Melee collision with player during active duel
  if (op.aiMode !== 'stagger' && distToPlayer < op.radius + 0.95 && Math.abs(player.y - op.y) < 3.0) {
    events.push({
      type: 'melee_clash',
      damage: arena.stats.meleeDamage,
      pushX: dxToPlayer,
      pushZ: dzToPlayer,
    });
  }

  return { events, clampedPlayerPos };
}

export function mapSoulEchoAiModeToBeastState(mode: SoulEchoAiMode): BeastState {
  if (mode === 'windup') return 'windup';
  if (mode === 'lunge') return 'lunge';
  if (mode === 'stagger') return 'stagger';
  if (mode === 'recover' || mode === 'shockwave_cast') return 'recover';
  return 'chase';
}

export function applyDamageToSoulEcho(
  arena: SoulEchoArenaState,
  amount: number,
  options: { isCounterClash?: boolean; pushX?: number; pushZ?: number; pushForce?: number } = {},
): { defeated: boolean; triggeredStagger: boolean; appliedDamage: number } {
  if (!arena.active || arena.phase !== 'fighting') {
    return { defeated: false, triggeredStagger: false, appliedDamage: 0 };
  }
  const op = arena.opponent;
  const applied = Math.max(1, Math.round(amount));
  op.hp = Math.max(0, op.hp - applied);
  op.hitFlash = 0.25;
  arena.damageDealt += applied;

  if (options.pushX !== undefined && options.pushZ !== undefined && options.pushForce) {
    const len = Math.hypot(options.pushX, options.pushZ) || 1;
    op.vx = (options.pushX / len) * options.pushForce;
    op.vz = (options.pushZ / len) * options.pushForce;
  }

  let triggeredStagger = false;
  if (options.isCounterClash && (op.aiMode === 'windup' || op.aiMode === 'lunge')) {
    op.aiMode = 'stagger';
    op.aiTimer = 1.45;
    op.attackCooldown = Math.max(op.attackCooldown, 1.6);
    triggeredStagger = true;
  }

  if (op.hp <= 0) {
    arena.phase = 'victory';
    arena.phaseTimer = 3.2;
    return { defeated: true, triggeredStagger, appliedDamage: applied };
  }
  return { defeated: false, triggeredStagger, appliedDamage: applied };
}
